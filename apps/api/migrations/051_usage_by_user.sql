-- Who used the playground (2026-12-30). admin_id is the account signed in when the call was made; empty
-- for work no account asked for and for calls from before this day. No foreign key, as in 022: deleting
-- an account keeps what it spent.
ALTER TABLE llm_calls ADD COLUMN IF NOT EXISTS admin_id uuid;
ALTER TABLE llm_usage_daily ADD COLUMN IF NOT EXISTS admin_id text NOT NULL DEFAULT '';
ALTER TABLE llm_usage_daily DROP CONSTRAINT IF EXISTS llm_usage_daily_pkey;
ALTER TABLE llm_usage_daily ADD PRIMARY KEY (day, purpose, model, long_prompt, source, admin_id);

CREATE OR REPLACE VIEW llm_usage AS
  SELECT created_at AS at, (created_at AT TIME ZONE 'Asia/Jakarta')::date AS day, purpose, model,
    COALESCE(input_tokens, 0)::bigint + COALESCE(cache_read_input_tokens, 0) + COALESCE(cache_creation_input_tokens, 0) > 100000 AS long_prompt,
    1 AS calls, (status = 'error')::int AS failed,
    COALESCE(input_tokens, 0)::bigint AS input_tokens, COALESCE(output_tokens, 0)::bigint AS output_tokens,
    COALESCE(cache_read_input_tokens, 0)::bigint AS cache_read_input_tokens, COALESCE(cache_creation_input_tokens, 0)::bigint AS cache_creation_input_tokens,
    CASE WHEN status = 'ok' THEN latency_ms END AS latency_ms,
    source, COALESCE(admin_id::text, '') AS admin_id
  FROM llm_calls
  UNION ALL
  SELECT day::timestamp AT TIME ZONE 'Asia/Jakarta', day, purpose, NULLIF(model, ''), long_prompt, calls, failed,
    input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, NULL, source, admin_id
  FROM llm_usage_daily;
