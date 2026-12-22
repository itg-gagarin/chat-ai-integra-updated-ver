-- Categories as data (docs/PHASE-2-PLAN.md, item 2).
--
-- A category used to be a word in five CHECK constraints, so adding one meant a release. Its
-- identity now lives here: the code, its name, and whether it was ever published. What a category
-- does (definition, routing, replies, archived or not) stays in the versioned rule policy, so
-- Draft, Publish and Rollback still govern it.
--
-- A row appears when a draft naming the category is saved, so its PIC can be added before it goes
-- live. A code is never renamed, and a row that history points at can never be deleted.

CREATE TABLE IF NOT EXISTS message_categories (
  code text PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$' AND length(code) BETWEEN 2 AND 40),
  label text NOT NULL CHECK (length(btrim(label)) > 0),
  -- Null while the category only exists in a draft.
  first_published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO message_categories (code, label, first_published_at) VALUES
  ('SALES', 'Sales', now()),
  ('HR', 'Human resources', now()),
  ('SUPPLIER', 'Supplier offers', now()),
  ('JOB', 'Jobs and internships', now()),
  ('EXIM', 'Export and import', now()),
  ('OTHERS', 'Others', now())
ON CONFLICT (code) DO NOTHING;

-- Replace each fixed list with a reference. The old constraints are found by what they say, not
-- by name: 005 and 006 left different names on databases of different ages. Only a CHECK that
-- lists all six codes for that one column matches, so the OTHERS-reason, product and routing-key
-- checks stay.
DO $$
DECLARE
  target record;
  old_check record;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('pic_contacts', 'category'),
    ('message_categorizations', 'category'),
    ('label_corrections', 'ai_category'),
    ('label_corrections', 'human_category')
  ) AS t(table_name, column_name) LOOP
    FOR old_check IN
      SELECT con.conname
      FROM pg_constraint con
      JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attname = target.column_name
      WHERE con.conrelid = target.table_name::regclass
        AND con.contype = 'c'
        AND con.conkey = ARRAY[att.attnum]
        AND pg_get_constraintdef(con.oid) LIKE '%SUPPLIER%'
        AND pg_get_constraintdef(con.oid) LIKE '%EXIM%'
    LOOP
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', target.table_name, old_check.conname);
    END LOOP;

    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', target.table_name, target.table_name || '_' || target.column_name || '_fkey');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES message_categories(code)',
      target.table_name, target.table_name || '_' || target.column_name || '_fkey', target.column_name);
  END LOOP;
END $$;

-- An array cannot carry a foreign key, so departments are checked by a trigger. OTHERS stays out:
-- it is seen only by accounts without a limit.
ALTER TABLE admin_users DROP CONSTRAINT IF EXISTS admin_users_departments_check;

CREATE OR REPLACE FUNCTION check_admin_departments() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE unknown text;
BEGIN
  SELECT d INTO unknown FROM unnest(NEW.departments) AS d
  WHERE d IS NULL OR d = 'OTHERS' OR NOT EXISTS (SELECT 1 FROM message_categories WHERE code = d)
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'unknown department: %', COALESCE(unknown, 'null')
      USING ERRCODE = '23514', CONSTRAINT = 'admin_users_departments_check';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS admin_users_departments_known ON admin_users;
CREATE TRIGGER admin_users_departments_known
  BEFORE INSERT OR UPDATE OF departments ON admin_users
  FOR EACH ROW EXECUTE FUNCTION check_admin_departments();
