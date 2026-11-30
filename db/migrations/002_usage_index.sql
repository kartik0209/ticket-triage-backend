-- 002_usage_index.sql
-- Supports GET /api/usage/daily, which counts tickets triaged per day.
-- Partial: only triaged tickets have a triaged_at, so only they are indexed.
CREATE INDEX tickets_triaged_at_idx ON tickets (triaged_at) WHERE status = 'triaged';
