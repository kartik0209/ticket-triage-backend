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
     RETURNING t.id, t.subject, t.body, t.content_hash, t.attempts, t.lock_token`,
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

const markTriaged = (ticket, { result, source, model, promptVersion }) =>
  finishClaim(
    ticket,
    `status = 'triaged', category = $3, priority = $4, summary = $5,
     triage_source = $6, triage_model = $7, prompt_version = $8,
     triaged_at = now(), last_error = NULL`,
    [result.category, result.priority, result.summary, source, model, promptVersion]
  );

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

/** One row per model call, for usage tracking. */
const recordLlmCall = async ({ ticketId, provider, model, promptVersion, call }) => {
  await pool.query(
    `INSERT INTO llm_calls
       (ticket_id, provider, model, served_model, prompt_version, outcome,
        input_tokens, output_tokens, latency_ms, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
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
    ]
  );
};

module.exports = {
  claimTickets,
  markTriaged,
  markNeedsReview,
  markFailed,
  scheduleRetry,
  recordLlmCall,
};
