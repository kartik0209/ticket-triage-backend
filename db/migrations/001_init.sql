-- 001_init.sql
-- Initial schema for the ticket triage service.
--
-- Allowed values are enforced here as well as in the application (Zod), so
-- invalid data cannot be stored even if the application code has a bug.
-- Never edit a migration that has already been applied: add a new file instead.

-- ---------------------------------------------------------------------------
-- Keep updated_at current on every UPDATE
-- ---------------------------------------------------------------------------
CREATE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- tickets: the ticket, its triage result, and its place in the work queue
-- ---------------------------------------------------------------------------
CREATE TABLE tickets (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Submitted by the customer
  subject          TEXT        NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
  body             TEXT        NOT NULL CHECK (char_length(body) BETWEEN 1 AND 10000),
  customer_email   TEXT        NOT NULL CHECK (char_length(customer_email) BETWEEN 3 AND 320),
  content_hash     TEXT        NOT NULL,  -- sha256 of the normalized subject + body, used for the cache

  status           TEXT        NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'processing', 'triaged', 'needs_review', 'failed')),

  -- Triage result: all NULL until the ticket is triaged
  category         TEXT        CHECK (category IN ('billing', 'technical', 'account', 'feedback', 'other')),
  priority         TEXT        CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  summary          TEXT        CHECK (char_length(summary) BETWEEN 1 AND 500),
  triage_source    TEXT        CHECK (triage_source IN ('llm', 'cache')),
  triage_model     TEXT,
  prompt_version   TEXT,
  triaged_at       TIMESTAMPTZ,

  -- Queue bookkeeping, used by the worker
  attempts         INTEGER     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until     TIMESTAMPTZ,
  lock_token       UUID,
  last_error       TEXT,

  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- A triaged ticket has a complete result; any other ticket has none
  CONSTRAINT tickets_result_matches_status CHECK (
    CASE WHEN status = 'triaged' THEN
      category IS NOT NULL AND priority IS NOT NULL AND summary IS NOT NULL
      AND triage_source IS NOT NULL AND triage_model IS NOT NULL
      AND prompt_version IS NOT NULL AND triaged_at IS NOT NULL
    ELSE
      category IS NULL AND priority IS NULL AND summary IS NULL
      AND triage_source IS NULL AND triage_model IS NULL
      AND prompt_version IS NULL AND triaged_at IS NULL
    END
  ),

  -- Only a ticket that is being processed holds a lease
  CONSTRAINT tickets_lease_matches_status CHECK (
    CASE WHEN status = 'processing' THEN
      lock_token IS NOT NULL AND locked_until IS NOT NULL
    ELSE
      lock_token IS NULL AND locked_until IS NULL
    END
  )
);

CREATE TRIGGER tickets_set_updated_at
  BEFORE UPDATE ON tickets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Worker: find tickets that are due, or whose lease has expired.
-- Partial indexes stay small because they only hold rows the worker can pick.
CREATE INDEX tickets_due_idx           ON tickets (next_attempt_at) WHERE status = 'pending';
CREATE INDEX tickets_expired_lease_idx ON tickets (locked_until)    WHERE status = 'processing';

-- Listing: newest first, keyset pagination on (created_at, id), optional filters
CREATE INDEX tickets_created_idx         ON tickets (created_at DESC, id DESC);
CREATE INDEX tickets_status_created_idx  ON tickets (status, created_at DESC, id DESC);
CREATE INDEX tickets_category_priority_idx ON tickets (category, priority, created_at DESC, id DESC);

-- ---------------------------------------------------------------------------
-- triage_cache: reuse a result when the same text was already triaged with the
-- same model and prompt version. Changing the model or the prompt version
-- changes the key, so an old result is never served for a new model or prompt.
-- Only valid results are ever written here.
-- ---------------------------------------------------------------------------
CREATE TABLE triage_cache (
  content_hash    TEXT        NOT NULL,
  model           TEXT        NOT NULL,
  prompt_version  TEXT        NOT NULL,

  category        TEXT        NOT NULL CHECK (category IN ('billing', 'technical', 'account', 'feedback', 'other')),
  priority        TEXT        NOT NULL CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  summary         TEXT        NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 500),

  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (content_hash, model, prompt_version)
);

-- ---------------------------------------------------------------------------
-- llm_calls: one row per model call, for usage tracking (per ticket, per day)
-- ---------------------------------------------------------------------------
CREATE TABLE llm_calls (
  id              BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id       UUID        NOT NULL REFERENCES tickets (id) ON DELETE CASCADE,

  provider        TEXT        NOT NULL,  -- 'fake' or 'openrouter'
  model           TEXT        NOT NULL,  -- model we asked for
  served_model    TEXT,                  -- model that actually answered, as reported by the provider
  prompt_version  TEXT        NOT NULL,

  outcome         TEXT        NOT NULL
                  CHECK (outcome IN ('success', 'invalid_output', 'transient_error', 'permanent_error')),
  input_tokens    INTEGER     CHECK (input_tokens >= 0),
  output_tokens   INTEGER     CHECK (output_tokens >= 0),
  latency_ms      INTEGER     CHECK (latency_ms >= 0),
  error           TEXT,

  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX llm_calls_ticket_idx  ON llm_calls (ticket_id);
CREATE INDEX llm_calls_created_idx ON llm_calls (created_at);
