-- Who looked up the sender behind a confidential conversation. Everywhere else the name and number are hidden.
CREATE TABLE IF NOT EXISTS identity_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  admin_id uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  admin_email text NOT NULL,
  viewed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS identity_views_conversation_idx ON identity_views(conversation_id, viewed_at DESC);
