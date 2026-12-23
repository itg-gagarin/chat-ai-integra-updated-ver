-- A role for the person who runs one department (docs/DEPARTMENT-SCOPING-PLAN.md, 2026-12-23).
--
-- DEPARTMENT_ADMIN edits the settings of its own departments and sees no others. It is a new role
-- rather than a wider RULE_EDITOR, so no existing account gains a right nobody gave it.
DO $$
DECLARE old_check record;
BEGIN
  -- By what it says, not by name: the inline CHECK of migration 002 was named by Postgres.
  FOR old_check IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'admin_users'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%KNOWLEDGE_EDITOR%'
  LOOP
    EXECUTE format('ALTER TABLE admin_users DROP CONSTRAINT %I', old_check.conname);
  END LOOP;
END $$;

ALTER TABLE admin_users ADD CONSTRAINT admin_users_role_check
  CHECK (role IN ('SUPER_ADMIN','DEPARTMENT_ADMIN','RULE_EDITOR','KNOWLEDGE_EDITOR','ANALYST','VIEWER'));

-- Without a department it would have nothing to manage, and an empty list means "everything" elsewhere.
ALTER TABLE admin_users DROP CONSTRAINT IF EXISTS admin_users_department_admin_check;
ALTER TABLE admin_users ADD CONSTRAINT admin_users_department_admin_check
  CHECK (role <> 'DEPARTMENT_ADMIN' OR cardinality(departments) > 0);
