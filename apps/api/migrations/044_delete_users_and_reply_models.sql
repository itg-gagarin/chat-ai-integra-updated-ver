-- Deleting an account, and a model of its own for email replies (2026-12-28).
--
-- A deleted account stays in admin_user_audit, and every record of what it did keeps its row. The
-- export log already names the person by email, so it lets go of the account like the other tables.
ALTER TABLE admin_user_audit DROP CONSTRAINT IF EXISTS admin_user_audit_action_check;
ALTER TABLE admin_user_audit ADD CONSTRAINT admin_user_audit_action_check
  CHECK (action IN ('CREATE', 'UPDATE', 'DISABLE', 'ENABLE', 'RESET_PASSWORD', 'DELETE'));

ALTER TABLE conversation_exports DROP CONSTRAINT IF EXISTS conversation_exports_admin_id_fkey;
ALTER TABLE conversation_exports ADD CONSTRAINT conversation_exports_admin_id_fkey
  FOREIGN KEY (admin_id) REFERENCES admin_users(id) ON DELETE SET NULL;

-- The model that writes replies, by channel; one without an entry uses the server's ANTHROPIC_MODEL.
INSERT INTO app_settings(key, value) VALUES ('reply_models', '{"email": "claude-sonnet-5-6"}') ON CONFLICT (key) DO NOTHING;
