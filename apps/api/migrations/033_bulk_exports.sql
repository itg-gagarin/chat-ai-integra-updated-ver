-- Bulk export of conversations to one Excel file (Phase 2, item 11, 2026-12-22).
--
-- One row per request, kept for good: it is the audit record of who took which customers' chats out
-- of the system, with the filters, the counts and the downloads. The file itself is kept for a day
-- (expires_at) and then removed from the row. Each conversation in the file also gets its own
-- conversation_exports row, like an export of that one conversation.

CREATE TABLE IF NOT EXISTS bulk_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'interrupted', 'expired')),
  admin_id uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  admin_email text NOT NULL,
  -- Calendar days in Asia/Jakarta, both included; the day a conversation started.
  date_from date NOT NULL,
  date_to date NOT NULL CHECK (date_to >= date_from),
  -- Null for every category.
  categories text[],
  -- Confidential categories and misconduct reports are left out unless asked for by name.
  include_confidential boolean NOT NULL DEFAULT false,
  conversations_total integer NOT NULL DEFAULT 0,
  conversations_done integer NOT NULL DEFAULT 0,
  message_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  expires_at timestamptz,
  file_name text,
  file_size integer,
  file bytea,
  download_count integer NOT NULL DEFAULT 0,
  last_downloaded_at timestamptz,
  error text
);

-- One export at a time, whoever asked: it runs inside the API process that also answers customers.
CREATE UNIQUE INDEX IF NOT EXISTS bulk_exports_one_active ON bulk_exports ((true)) WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS bulk_exports_created_idx ON bulk_exports(created_at DESC);

-- Reading a conversation's messages had no index of its own, only the partial one for messages still
-- waiting, so every thread and every export scanned the whole table.
CREATE INDEX IF NOT EXISTS conversation_messages_conversation_idx ON conversation_messages(conversation_id, created_at, id);

ALTER TABLE conversation_exports ADD COLUMN IF NOT EXISTS bulk_export_id uuid REFERENCES bulk_exports(id);
