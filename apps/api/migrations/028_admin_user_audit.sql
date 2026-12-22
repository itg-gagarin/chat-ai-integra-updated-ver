-- Managing admin accounts from the dashboard (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 5, 2026-11-20).
--
-- admin_user_audit records every change a super admin makes to an account: who, when, and the
-- account before and after. It never holds a password or its hash; a password reset is recorded
-- as the action alone. Rows are kept when the actor's own account is later changed, so the
-- actor's email is stored next to the id.
--
-- password_changed_at lets a password reset end the sessions signed in with the old password:
-- AdminGuard refuses a token issued before it.
--
-- Emails are compared without case everywhere (login lowercases them), so two accounts that
-- differ only in case are refused here too.

CREATE TABLE IF NOT EXISTS admin_user_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid,
  actor_email text,
  target_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('CREATE', 'UPDATE', 'DISABLE', 'ENABLE', 'RESET_PASSWORD')),
  before jsonb,
  after jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_user_audit_target_idx ON admin_user_audit(target_id, created_at DESC);

ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS password_changed_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS admin_users_email_lower_idx ON admin_users(lower(email));
