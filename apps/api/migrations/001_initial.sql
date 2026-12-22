CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chatbots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text UNIQUE NOT NULL,
  name text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'ACTIVE',
  default_language text NOT NULL DEFAULT 'id',
  model text,
  config jsonb NOT NULL DEFAULT '{}',
  rag_enabled boolean NOT NULL DEFAULT true,
  tool_enabled boolean NOT NULL DEFAULT true,
  auto_reply_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO chatbots (code, name, description)
VALUES ('INTEGRA_DEFAULT', 'Integra Assistant', 'Default Integra Group assistant')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL,
  external_id text NOT NULL,
  display_name text,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(channel, external_id)
);

CREATE TABLE IF NOT EXISTS conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chatbot_id uuid NOT NULL REFERENCES chatbots(id),
  contact_id uuid REFERENCES contacts(id),
  channel text NOT NULL,
  external_session_id text,
  status text NOT NULL DEFAULT 'AI_ACTIVE',
  handoff_status boolean NOT NULL DEFAULT false,
  handoff_reason text,
  assigned_department text,
  assigned_agent_id uuid,
  started_at timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS conversation_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id),
  channel text NOT NULL,
  external_message_id text,
  direction text NOT NULL CHECK (direction IN ('INBOUND','OUTBOUND')),
  role text NOT NULL CHECK (role IN ('USER','ASSISTANT','SYSTEM','TOOL')),
  message_type text NOT NULL DEFAULT 'text',
  content jsonb NOT NULL,
  detected_language text,
  classification jsonb,
  applied_rules jsonb NOT NULL DEFAULT '[]',
  rag_sources jsonb NOT NULL DEFAULT '[]',
  token_input integer,
  token_output integer,
  model text,
  latency_ms integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS conversation_messages_external_unique
  ON conversation_messages(channel, external_message_id) WHERE external_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS rule_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_file text NOT NULL,
  source_hash text NOT NULL,
  rule_version text NOT NULL,
  rule_set text NOT NULL,
  source_kind text NOT NULL,
  raw_yaml text NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE',
  loaded_at timestamptz NOT NULL,
  archived_at timestamptz,
  UNIQUE(source_file, source_hash)
);

CREATE TABLE IF NOT EXISTS compiled_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  logical_id text NOT NULL,
  source_id uuid NOT NULL REFERENCES rule_sources(id),
  source_hash text NOT NULL,
  version text NOT NULL,
  rule_set text NOT NULL,
  rule_type text NOT NULL,
  scope_type text NOT NULL,
  scope_value text,
  phase text NOT NULL,
  priority integer NOT NULL DEFAULT 0,
  stop_on_match boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  definition jsonb NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE',
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE(logical_id, source_hash)
);
CREATE INDEX IF NOT EXISTS compiled_rules_runtime_idx ON compiled_rules(phase, enabled, priority DESC);

CREATE TABLE IF NOT EXISTS rule_execution_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid REFERENCES conversations(id),
  message_id uuid REFERENCES conversation_messages(id),
  phase text NOT NULL,
  evaluated_rule_ids jsonb NOT NULL,
  matched_rule_ids jsonb NOT NULL,
  evaluated_context jsonb,
  action_result jsonb NOT NULL,
  execution_ms integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS knowledge_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chatbot_id uuid NOT NULL REFERENCES chatbots(id),
  title text NOT NULL,
  category text,
  department text,
  language text,
  mime_type text NOT NULL,
  original_filename text NOT NULL,
  bucket text NOT NULL,
  object_key text NOT NULL,
  checksum text NOT NULL,
  file_size bigint NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE',
  processing_status text NOT NULL DEFAULT 'UPLOADED',
  error_message text,
  embedding_model text,
  embedding_dimension integer,
  uploaded_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(chatbot_id, checksum)
);

CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
  chatbot_id uuid NOT NULL REFERENCES chatbots(id),
  chunk_index integer NOT NULL,
  content text NOT NULL,
  embedding vector,
  metadata jsonb NOT NULL DEFAULT '{}',
  token_count integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(document_id, chunk_index)
);
CREATE INDEX IF NOT EXISTS knowledge_chunks_document_idx ON knowledge_chunks(document_id);

CREATE TABLE IF NOT EXISTS langchain_vectors (
  id uuid PRIMARY KEY,
  content text NOT NULL,
  embedding vector NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS langchain_vectors_metadata_idx ON langchain_vectors USING gin(metadata);

CREATE TABLE IF NOT EXISTS delivery_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid REFERENCES conversation_messages(id),
  idempotency_key text UNIQUE NOT NULL,
  endpoint text NOT NULL,
  status text NOT NULL,
  response_code integer,
  error_message text,
  attempted_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO schema_migrations(version) VALUES ('001_initial') ON CONFLICT DO NOTHING;
