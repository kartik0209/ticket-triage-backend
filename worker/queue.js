const { pool } = require("../config/dbConfig");

// PostgreSQL is the queue: a ticket's status, next_attempt_at and lease columns
// say whether it is waiting, being worked on, or done.

const MAX_ERROR_LENGTH = 1000;
const shorten = (text) => String(text).slice(0, MAX_ERROR_LENGTH);

/**
 * Claims up to `limit` tickets that are due:
 *   - pending tickets whose retry time has come, and
 *   - processing tickets whose lease expired (their worker crashed or hung).
 *
 * FOR UPDATE SKIP LOCKED makes this safe with any number of workers: while one
 * worker's transaction has a row locked, the others skip that row instead of
 * waiting for it or taking it too. Each claimed ticket gets a fresh lock_token,
 * and only the holder of that token can finish the ticket.
 */
const claimTickets = async (limit, leaseSeconds) => {
  const { rows } = await pool.query(
    `UPDATE tickets AS t
     SET status = 'processing',
         lock_token = gen_random_uuid(),
         locked_until = now() + make_interval(secs => $2),
         attempts = t.attempts + 1
     FROM (
       SELECT id
       FROM tickets
       WHERE (status = 'pending' AND next_attempt_at <= now())
          OR (status = 'processing' AND locked_until < now())
       ORDER BY next_attempt_at, created_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     ) AS due
     WHERE t.id = due.id
     RETURNING t.id, t.subject, t.body, t.content_hash, t.attempts, t.lock_token,
               (t.embedding IS NOT NULL) AS has_embedding`,
    [limit, leaseSeconds]
  );
  return rows;
};

/**
 * Ends a claim. The WHERE clause is the fence: if this worker's lease expired
 * and another worker re-claimed the ticket, the token no longer matches,
 * nothing is written, and this returns false. A slow worker can never
 * overwrite a newer result.
 */
const finishClaim = async (ticket, setClause, values) => {
  const { rowCount } = await pool.query(
    `UPDATE tickets
     SET ${setClause}, lock_token = NULL, locked_until = NULL
     WHERE id = $1 AND lock_token = $2 AND status = 'processing'`,
    [ticket.id, ticket.lock_token, ...values]
  );
  return rowCount === 1;
};

/**
 * A result already produced for the same text by the same model with the same
 * prompt version, or null. Only validated results are ever stored in the cache.
 */
const findCachedResult = async ({ contentHash, model, promptVersion }) => {
  const { rows } = await pool.query(
    `SELECT category, priority, summary
     FROM triage_cache
     WHERE content_hash = $1 AND model = $2 AND prompt_version = $3`,
    [contentHash, model, promptVersion]
  );
  return rows[0] || null;
};

/**
 * Saves a validated result on the ticket (same fence as finishClaim). When the
 * result came from the model (source 'llm'), it is also added to the cache.
 * Both writes are one statement, so they succeed or fail together, and the
 * cache is only written if the ticket was actually saved.
 */
const markTriaged = async (ticket, { result, source, model, promptVersion }) => {
  const { rows } = await pool.query(
    `WITH saved AS (
       UPDATE tickets
       SET status = 'triaged', category = $3, priority = $4, summary = $5,
           triage_source = $6, triage_model = $7, prompt_version = $8,
           triaged_at = now(), last_error = NULL,
           lock_token = NULL, locked_until = NULL
       WHERE id = $1 AND lock_token = $2 AND status = 'processing'
       RETURNING content_hash
     ),
     cached AS (
       INSERT INTO triage_cache (content_hash, model, prompt_version, category, priority, summary)
       SELECT content_hash, $7, $8, $3, $4, $5 FROM saved
       WHERE $6 = 'llm'
       ON CONFLICT (content_hash, model, prompt_version) DO NOTHING
     )
     SELECT count(*)::int AS saved FROM saved`,
    [ticket.id, ticket.lock_token, result.category, result.priority, result.summary, source, model, promptVersion]
  );
  return rows[0].saved === 1;
};

/**
 * The most similar earlier ticket from the same customer within the last
 * `windowDays`, with its cosine similarity (0 to 1), or null. Only embeddings
 * from the same model are compared, and only original tickets (not themselves
 * duplicates) are candidates, so links never form chains.
 */
const findMostSimilarEarlierTicket = async ({ ticketId, embedding, model, windowDays }) => {
  const { rows } = await pool.query(
    `WITH this AS (SELECT customer_email, created_at FROM tickets WHERE id = $1)
     SELECT candidate.id, 1 - (candidate.embedding <=> $2::vector) AS similarity
     FROM tickets AS candidate, this
     WHERE candidate.customer_email = this.customer_email
       AND candidate.id <> $1
       AND candidate.created_at < this.created_at
       AND candidate.created_at >= this.created_at - make_interval(days => $4)
       AND candidate.embedding_model = $3
       AND candidate.embedding IS NOT NULL
       AND candidate.duplicate_of IS NULL
     ORDER BY candidate.embedding <=> $2::vector
     LIMIT 1`,
    [ticketId, JSON.stringify(embedding), model, windowDays]
  );
  return rows[0] ? { id: rows[0].id, similarity: Number(rows[0].similarity) } : null;
};

/**
 * Stores the ticket's embedding and, when a duplicate was found, the link to
 * it. Fenced by the lease like every other write made during a claim.
 */
const saveDuplicateCheck = async (ticket, { embedding, model, duplicateOf = null, similarity = null }) => {
  const { rowCount } = await pool.query(
    `UPDATE tickets
     SET embedding = $3::vector, embedding_model = $4, duplicate_of = $5, duplicate_similarity = $6
     WHERE id = $1 AND lock_token = $2 AND status = 'processing'`,
    [ticket.id, ticket.lock_token, JSON.stringify(embedding), model, duplicateOf, similarity]
  );
  return rowCount === 1;
};

const markNeedsReview = (ticket, reason) =>
  finishClaim(ticket, "status = 'needs_review', last_error = $3", [shorten(reason)]);

const markFailed = (ticket, reason) =>
  finishClaim(ticket, "status = 'failed', last_error = $3", [shorten(reason)]);

// Puts the ticket back in the queue, due again after `delayMs`
const scheduleRetry = (ticket, delayMs, reason) =>
  finishClaim(
    ticket,
    "status = 'pending', next_attempt_at = now() + make_interval(secs => $3), last_error = $4",
    [delayMs / 1000, shorten(reason)]
  );

/** One row per model call, for usage tracking. `purpose` is 'triage' or 'embedding'. */
const recordLlmCall = async ({ ticketId, provider, model, promptVersion = null, purpose = "triage", call }) => {
  await pool.query(
    `INSERT INTO llm_calls
       (ticket_id, provider, model, served_model, prompt_version, outcome,
        input_tokens, output_tokens, latency_ms, error, purpose)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      ticketId,
      provider,
      model,
      call.servedModel ?? null,
      promptVersion,
      call.outcome,
      call.inputTokens ?? null,
      call.outputTokens ?? null,
      call.latencyMs ?? null,
      call.error ? shorten(call.error) : null,
      purpose,
    ]
  );
};

module.exports = {
  claimTickets,
  findCachedResult,
  markTriaged,
  findMostSimilarEarlierTicket,
  saveDuplicateCheck,
  markNeedsReview,
  markFailed,
  scheduleRetry,
  recordLlmCall,
};
