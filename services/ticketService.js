const { pool } = require("../config/dbConfig");
const { computeContentHash } = require("../utils/contentHash");
const { encodeCursor } = require("../utils/cursor");

// Columns callers may see. Queue internals (lock_token, locked_until, content_hash)
// and the embedding itself stay private.
const TICKET_COLUMNS = `
  id, subject, body, customer_email, status,
  category, priority, summary, triage_source, triage_model, prompt_version, triaged_at,
  duplicate_of, duplicate_similarity,
  attempts, next_attempt_at, last_error, created_at, updated_at`;

/**
 * Stores a new ticket as 'pending'. The worker picks it up later, so this
 * never waits for the language model.
 */
const createTicket = async ({ subject, body, customerEmail }) => {
  const { rows } = await pool.query(
    `INSERT INTO tickets (subject, body, customer_email, content_hash)
     VALUES ($1, $2, $3, $4)
     RETURNING id, status, created_at`,
    [subject, body, customerEmail, computeContentHash(subject, body)]
  );
  return rows[0];
};

/**
 * One ticket, plus its model usage (calls and tokens, including failed calls)
 * and the later tickets linked to it as likely duplicates.
 */
const getTicketById = async (id) => {
  const { rows } = await pool.query(
    `SELECT ${TICKET_COLUMNS}, usage.model_calls, usage.input_tokens, usage.output_tokens,
            (SELECT coalesce(array_agg(later.id ORDER BY later.created_at), '{}')
             FROM tickets AS later WHERE later.duplicate_of = tickets.id) AS duplicate_ids
     FROM tickets
     LEFT JOIN LATERAL (
       SELECT count(*)::int AS model_calls,
              coalesce(sum(input_tokens), 0)::int AS input_tokens,
              coalesce(sum(output_tokens), 0)::int AS output_tokens
       FROM llm_calls
       WHERE llm_calls.ticket_id = tickets.id
     ) AS usage ON true
     WHERE tickets.id = $1`,
    [id]
  );
  return rows[0] || null;
};

/**
 * Newest first, optionally filtered. Uses keyset pagination on
 * (created_at, id): each page continues after the last row of the previous
 * one, so pages stay fast and stable while new tickets keep arriving.
 */
const listTickets = async ({ status, category, priority, isDuplicate, limit, cursor }) => {
  const conditions = [];
  const params = [];
  // Adds a value to the parameter list and returns its placeholder ($1, $2, ...)
  const param = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (status) conditions.push(`status = ${param(status)}`);
  if (category) conditions.push(`category = ${param(category)}`);
  if (priority) conditions.push(`priority = ${param(priority)}`);
  if (isDuplicate !== undefined) conditions.push(isDuplicate ? "duplicate_of IS NOT NULL" : "duplicate_of IS NULL");
  if (cursor) {
    conditions.push(`(created_at, id) < (${param(cursor.createdAt)}::timestamptz, ${param(cursor.id)}::uuid)`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  // Fetch one extra row to know whether another page exists
  const { rows } = await pool.query(
    `SELECT ${TICKET_COLUMNS},
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at
     FROM tickets
     ${where}
     ORDER BY created_at DESC, id DESC
     LIMIT ${param(limit + 1)}`,
    params
  );

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];

  return {
    items,
    nextCursor: hasMore ? encodeCursor({ createdAt: last.cursor_created_at, id: last.id }) : null,
  };
};

module.exports = {
  createTicket,
  getTicketById,
  listTickets,
};
