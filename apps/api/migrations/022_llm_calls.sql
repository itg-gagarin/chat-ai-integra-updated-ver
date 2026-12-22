-- Observability (2026-10-29): one row per model call, whatever it was for.
--
-- Until now only the reply that was actually sent kept its tokens (conversation_messages
-- token_input/token_output, still filled as before). The classifier, the product pass, the intake
-- extraction and the RAG calls threw their usage away. LlmService records every call here.
--
-- No prompt and no answer: the conversation tables already hold the customer's words, and a log
-- table is not the place for a second copy.
--
-- No foreign keys on purpose. A Playground call has no conversation row, and deleting a
-- conversation must never fail because of its log. Rows older than LLM_CALLS_RETENTION_DAYS
-- (default 90) are purged by the worker's maintenance queue.

CREATE TABLE IF NOT EXISTS llm_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- One per inbound message, from the webhook through the worker's hops (x-correlation-id).
  correlation_id text,
  purpose text NOT NULL,
  conversation_id uuid,
  inbound_message_id uuid,
  source text NOT NULL CHECK (source IN ('channel', 'playground', 'knowledge', 'system')),
  model text,
  input_tokens integer,
  output_tokens integer,
  cache_read_input_tokens integer,
  cache_creation_input_tokens integer,
  latency_ms integer,
  status text NOT NULL CHECK (status IN ('ok', 'error')),
  error text
);

CREATE INDEX IF NOT EXISTS llm_calls_created_at_idx ON llm_calls (created_at);
CREATE INDEX IF NOT EXISTS llm_calls_conversation_idx ON llm_calls (conversation_id);
CREATE INDEX IF NOT EXISTS llm_calls_correlation_idx ON llm_calls (correlation_id);
-- A message that moves to a new conversation (a change of subject) keeps its calls: the
-- conversation view finds them through the message as well as through the conversation.
CREATE INDEX IF NOT EXISTS llm_calls_inbound_message_idx ON llm_calls (inbound_message_id);
