-- Departments on admin accounts (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 1, 2026-11-19).
--
-- The role says what an account may do; the departments say which data it sees. An empty list
-- means every department, which is what every existing account gets here, so nobody loses access
-- when this ships. The departments are the message categories a conversation can belong to, minus
-- OTHERS: OTHERS and conversations not classified yet are seen only by accounts without a limit.
-- A super admin manages users and global settings, so a super admin is never limited.

ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS departments text[] NOT NULL DEFAULT '{}';

ALTER TABLE admin_users DROP CONSTRAINT IF EXISTS admin_users_departments_check;
ALTER TABLE admin_users ADD CONSTRAINT admin_users_departments_check
  CHECK (departments <@ ARRAY['SALES','HR','SUPPLIER','JOB','EXIM']::text[]);

ALTER TABLE admin_users DROP CONSTRAINT IF EXISTS admin_users_super_admin_unscoped_check;
ALTER TABLE admin_users ADD CONSTRAINT admin_users_super_admin_unscoped_check
  CHECK (role <> 'SUPER_ADMIN' OR cardinality(departments) = 0);
