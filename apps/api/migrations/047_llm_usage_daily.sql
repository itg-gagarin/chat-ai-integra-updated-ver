-- AI costs from the beginning (2026-12-28). llm_calls keeps each call for LLM_CALLS_RETENTION_DAYS;
-- before the daily purge deletes them their tokens are added up here, per day (Asia/Jakarta),
-- purpose and model, and kept. long_prompt: over 100,000 tokens, which some models charge more for.
CREATE TABLE IF NOT EXISTS llm_usage_daily (
  day date NOT NULL,
  purpose text NOT NULL,
  model text NOT NULL,
  long_prompt boolean NOT NULL,
  calls integer NOT NULL,
  failed integer NOT NULL,
  input_tokens bigint NOT NULL,
  output_tokens bigint NOT NULL,
  cache_read_input_tokens bigint NOT NULL,
  cache_creation_input_tokens bigint NOT NULL,
  PRIMARY KEY (day, purpose, model, long_prompt)
);

-- Both together, for adding up. An empty model in the daily table is a call that never reached one.
CREATE OR REPLACE VIEW llm_usage AS
  SELECT created_at AS at, (created_at AT TIME ZONE 'Asia/Jakarta')::date AS day, purpose, model,
    COALESCE(input_tokens, 0)::bigint + COALESCE(cache_read_input_tokens, 0) + COALESCE(cache_creation_input_tokens, 0) > 100000 AS long_prompt,
    1 AS calls, (status = 'error')::int AS failed,
    COALESCE(input_tokens, 0)::bigint AS input_tokens, COALESCE(output_tokens, 0)::bigint AS output_tokens,
    COALESCE(cache_read_input_tokens, 0)::bigint AS cache_read_input_tokens, COALESCE(cache_creation_input_tokens, 0)::bigint AS cache_creation_input_tokens,
    CASE WHEN status = 'ok' THEN latency_ms END AS latency_ms
  FROM llm_calls
  UNION ALL
  SELECT day::timestamp AT TIME ZONE 'Asia/Jakarta', day, purpose, NULLIF(model, ''), long_prompt, calls, failed,
    input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, NULL
  FROM llm_usage_daily;
