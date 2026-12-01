-- 003_duplicate_detection.sql
-- Duplicate detection: each ticket gets an embedding (a list of numbers that
-- captures its meaning), and a new ticket that is very similar to a recent
-- ticket from the same customer is linked to it.

-- pgvector provides the vector type and the <=> cosine distance operator.
-- Installed in public explicitly, so it never lands in another schema (the
-- integration tests use throwaway schemas) and is shared by the whole database.
CREATE EXTENSION IF NOT EXISTS vector SCHEMA public;

ALTER TABLE tickets
  -- No fixed size: the number of dimensions depends on the embedding model.
  -- Tickets are only ever compared with embeddings from the same model.
  ADD COLUMN embedding            vector,
  ADD COLUMN embedding_model      TEXT,
  -- The earlier ticket this one duplicates, and how similar they are (0 to 1)
  ADD COLUMN duplicate_of         UUID REFERENCES tickets (id) ON DELETE SET NULL,
  ADD COLUMN duplicate_similarity REAL CHECK (duplicate_similarity BETWEEN 0 AND 1),

  ADD CONSTRAINT tickets_embedding_has_model CHECK ((embedding IS NULL) = (embedding_model IS NULL)),
  ADD CONSTRAINT tickets_duplicate_has_similarity CHECK ((duplicate_of IS NULL) = (duplicate_similarity IS NULL)),
  ADD CONSTRAINT tickets_not_own_duplicate CHECK (duplicate_of <> id);

-- Finding candidates: recent tickets from the same customer that have an embedding
CREATE INDEX tickets_customer_recent_idx ON tickets (customer_email, created_at DESC)
  WHERE embedding IS NOT NULL;

-- Showing which tickets were linked to a given one
CREATE INDEX tickets_duplicate_of_idx ON tickets (duplicate_of) WHERE duplicate_of IS NOT NULL;

-- Model calls are now made for two purposes; usage reports count both.
-- Embedding calls use no prompt, so they have no prompt version.
ALTER TABLE llm_calls
  ADD COLUMN purpose TEXT NOT NULL DEFAULT 'triage' CHECK (purpose IN ('triage', 'embedding')),
  ALTER COLUMN prompt_version DROP NOT NULL;
