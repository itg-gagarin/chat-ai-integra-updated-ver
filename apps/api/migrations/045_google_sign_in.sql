-- Signing in with Google, and passwords that belong to their owner (2026-12-28).
--
-- must_change_password: the password was set by a super admin, so two people know it. The account
-- can do nothing with it but choose its own. Accounts from before this keep working as they are.
-- A login without a password (Google only) has '!' as its hash, which no password matches.
--
-- sign_in_events: who signed in or was refused, and how. The email is what was typed or what
-- Google said, so a refused stranger is on record too. Kept 180 days (AuthService.record).
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;

ALTER TABLE admin_user_audit DROP CONSTRAINT IF EXISTS admin_user_audit_action_check;
ALTER TABLE admin_user_audit ADD CONSTRAINT admin_user_audit_action_check
  CHECK (action IN ('CREATE', 'UPDATE', 'DISABLE', 'ENABLE', 'RESET_PASSWORD', 'DELETE', 'CHANGE_PASSWORD'));

CREATE TABLE IF NOT EXISTS sign_in_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text NOT NULL,
  method text NOT NULL CHECK (method IN ('password', 'google')),
  outcome text NOT NULL CHECK (outcome IN ('ok', 'wrong_password', 'not_listed', 'disabled', 'not_verified')),
  address text,
  device text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sign_in_events_created_idx ON sign_in_events(created_at DESC);
