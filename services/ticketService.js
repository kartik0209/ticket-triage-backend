const { pool } = require("../config/dbConfig");
const { computeContentHash } = require("../utils/contentHash");
const { encodeCursor } = require("../utils/cursor");

// Columns callers may see. Queue internals (lock_token, locked_until, content_hash) stay private.
const TICKET_COLUMNS = `
  id, subject, body, customer_email, status,
  category, priority, summary, triage_source, triage_model, prompt_version, triaged_at,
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

const getTicketById = async (id) => {
  const { rows } = await pool.query(`SELECT ${TICKET_COLUMNS} FROM tickets WHERE id = $1`, [id]);
  return rows[0] || null;
};

/**
 * Newest first, optionally filtered. Uses keyset pagination on
 * (created_at, id): each page continues after the last row of the previous
 * one, so pages stay fast and stable while new tickets keep arriving.
 */
const listTickets = async ({ status, category, priority, limit, cursor }) => {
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
