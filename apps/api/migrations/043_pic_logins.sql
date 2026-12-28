-- A PIC and their login are one person (2026-12-28).
--
-- teams narrows an account within its departments: of a department that has teams named here, only
-- the conversations of those teams; of one that has none, all of them. So an empty list is what
-- every existing account has, and nobody's access changes with this migration.
--
-- pic_contacts.login_id names the login of a PIC, and pic_access how it follows them: `teams` sees
-- the teams the PIC is on, `departments` the whole departments of those teams. NULL is an account
-- whose departments are set by hand.
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS teams text[] NOT NULL DEFAULT '{}';
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS pic_access text CHECK (pic_access IN ('teams', 'departments'));

-- An empty department list means "everything", so teams without departments would limit nobody.
-- A department admin edits the settings of the whole department, so it sees the whole department.
ALTER TABLE admin_users DROP CONSTRAINT IF EXISTS admin_users_teams_check;
ALTER TABLE admin_users ADD CONSTRAINT admin_users_teams_check
  CHECK (cardinality(teams) = 0 OR (cardinality(departments) > 0 AND role NOT IN ('SUPER_ADMIN', 'DEPARTMENT_ADMIN')));

ALTER TABLE pic_contacts ADD COLUMN IF NOT EXISTS login_id uuid REFERENCES admin_users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS pic_contacts_login_idx ON pic_contacts(login_id) WHERE login_id IS NOT NULL;
