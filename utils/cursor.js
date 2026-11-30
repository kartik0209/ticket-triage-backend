// Keyset pagination cursor: an opaque base64url string holding the
// (created_at, id) of the last ticket on the previous page.
//
// created_at is kept as a text timestamp with microseconds (produced by
// Postgres), because a JS Date only has millisecond precision and would make
// rows created in the same millisecond get skipped or repeated.

const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const encodeCursor = ({ createdAt, id }) =>
  Buffer.from(JSON.stringify({ createdAt, id })).toString("base64url");

// Returns { createdAt, id }, or null if the cursor is not one we produced
const decodeCursor = (cursor) => {
  try {
    const { createdAt, id } = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (TIMESTAMP_PATTERN.test(createdAt) && UUID_PATTERN.test(id)) {
      return { createdAt, id };
    }
    return null;
  } catch {
    return null;
  }
};

module.exports = { encodeCursor, decodeCursor };
