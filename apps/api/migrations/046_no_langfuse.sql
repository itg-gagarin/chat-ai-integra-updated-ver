-- AI costs are worked out here from llm_calls and a price list (2026-12-28), so which calls were
-- sent to Langfuse no longer matters. Tokens and calls are untouched.
DROP INDEX IF EXISTS llm_calls_langfuse_unsent_idx;
ALTER TABLE llm_calls DROP COLUMN IF EXISTS langfuse_sent_at;
