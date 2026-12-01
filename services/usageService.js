const { pool } = require("../config/dbConfig");

/**
 * Model usage per day (UTC) for the last `days` days, newest first. Days with
 * no activity are included with zeros, so the result always has `days` rows.
 *
 * Model calls and tokens come from llm_calls (every call, including failed
 * ones). Tickets triaged, and how many of those came from the cache instead of
 * the model, come from tickets.
 */
const getDailyUsage = async (days) => {
  const { rows } = await pool.query(
    `WITH bounds AS (
       SELECT (now() AT TIME ZONE 'UTC')::date - ($1::int - 1) AS first_day,
              (now() AT TIME ZONE 'UTC')::date AS last_day
     ),
     days AS (
       SELECT generate_series(first_day, last_day, interval '1 day')::date AS day FROM bounds
     ),
     calls AS (
       SELECT (created_at AT TIME ZONE 'UTC')::date AS day,
              count(*) AS model_calls,
              coalesce(sum(input_tokens), 0) AS input_tokens,
              coalesce(sum(output_tokens), 0) AS output_tokens,
              count(*) FILTER (WHERE outcome = 'success') AS success,
              count(*) FILTER (WHERE outcome = 'invalid_output') AS invalid_output,
              count(*) FILTER (WHERE outcome = 'transient_error') AS transient_error,
              count(*) FILTER (WHERE outcome = 'permanent_error') AS permanent_error,
              count(*) FILTER (WHERE purpose = 'embedding') AS embedding_calls
       FROM llm_calls, bounds
       WHERE created_at >= first_day AT TIME ZONE 'UTC'
       GROUP BY 1
     ),
     triaged AS (
       SELECT (triaged_at AT TIME ZONE 'UTC')::date AS day,
              count(*) AS tickets_triaged,
              count(*) FILTER (WHERE triage_source = 'cache') AS from_cache
       FROM tickets, bounds
       WHERE status = 'triaged' AND triaged_at >= first_day AT TIME ZONE 'UTC'
       GROUP BY 1
     ),
     duplicates AS (
       SELECT (created_at AT TIME ZONE 'UTC')::date AS day, count(*) AS duplicates_linked
       FROM tickets, bounds
       WHERE duplicate_of IS NOT NULL AND created_at >= first_day AT TIME ZONE 'UTC'
       GROUP BY 1
     )
     SELECT to_char(d.day, 'YYYY-MM-DD') AS date,
            coalesce(c.model_calls, 0)::bigint AS model_calls,
            coalesce(c.input_tokens, 0)::bigint AS input_tokens,
            coalesce(c.output_tokens, 0)::bigint AS output_tokens,
            coalesce(c.success, 0)::bigint AS success,
            coalesce(c.invalid_output, 0)::bigint AS invalid_output,
            coalesce(c.transient_error, 0)::bigint AS transient_error,
            coalesce(c.permanent_error, 0)::bigint AS permanent_error,
            coalesce(c.embedding_calls, 0)::bigint AS embedding_calls,
            coalesce(t.tickets_triaged, 0)::bigint AS tickets_triaged,
            coalesce(t.from_cache, 0)::bigint AS from_cache,
            coalesce(dup.duplicates_linked, 0)::bigint AS duplicates_linked
     FROM days d
     LEFT JOIN calls c ON c.day = d.day
     LEFT JOIN triaged t ON t.day = d.day
     LEFT JOIN duplicates dup ON dup.day = d.day
     ORDER BY d.day DESC`,
    [days]
  );

  // pg returns bigint as a string (it can exceed JavaScript's safe integers); daily totals never do
  return rows.map((row) => ({
    date: row.date,
    modelCalls: Number(row.model_calls),
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    byOutcome: {
      success: Number(row.success),
      invalidOutput: Number(row.invalid_output),
      transientError: Number(row.transient_error),
      permanentError: Number(row.permanent_error),
    },
    // Of modelCalls, how many were embeddings for duplicate detection
    embeddingCalls: Number(row.embedding_calls),
    ticketsTriaged: Number(row.tickets_triaged),
    fromCache: Number(row.from_cache),
    duplicatesLinked: Number(row.duplicates_linked),
  }));
};

module.exports = { getDailyUsage };
