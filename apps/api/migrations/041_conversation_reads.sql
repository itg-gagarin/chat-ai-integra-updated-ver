-- Which conversations an account has opened (2026-12-24), so the inbox can show what is new, as WhatsApp
-- and Gmail do. Each account has its own marks: one person reading a chat leaves it unread for the others.
CREATE TABLE IF NOT EXISTS conversation_reads (
  admin_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  -- When the newest message the account has seen was stored, not when it looked.
  read_at timestamptz NOT NULL,
  PRIMARY KEY (admin_id, conversation_id)
);
-- What came in before this day, or before the account was made, starts as read: nobody begins with
-- thousands of old messages marked new.
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS unread_since timestamptz NOT NULL DEFAULT now();
