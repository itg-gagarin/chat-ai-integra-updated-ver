-- Langfuse (2026-12-24): which model calls have been sent there, so the worker sends each one and an
-- outage on either side only delays them. NULL also marks the calls made before Langfuse was
-- connected; they are sent with their own time, up to LLM_CALLS_RETENTION_DAYS back.
ALTER TABLE llm_calls ADD COLUMN IF NOT EXISTS langfuse_sent_at timestamptz;
CREATE INDEX IF NOT EXISTS llm_calls_langfuse_unsent_idx ON llm_calls (created_at) WHERE langfuse_sent_at IS NULL;
