-- Every export of a conversation to Excel, and who made it.
--
-- The file carries the customer's full WhatsApp number and every word of the chat, and once it is
-- downloaded it lives outside this system. The dashboard masks both; the export deliberately does
-- not (2026-10-19), so the least the system can do is remember who took a copy and when.

CREATE TABLE IF NOT EXISTS conversation_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id),
  -- Null when the request came with the service token rather than an admin login.
  admin_id uuid REFERENCES admin_users(id),
  admin_email text NOT NULL,
  message_count integer NOT NULL,
  exported_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS conversation_exports_conversation_idx ON conversation_exports(conversation_id, exported_at DESC);
CREATE INDEX IF NOT EXISTS conversation_exports_admin_idx ON conversation_exports(admin_email, exported_at DESC);
