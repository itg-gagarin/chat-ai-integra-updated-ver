-- Stage 9 — reconcile pic_contacts with its final shape (REBUILD-PLAN §2.5).
--
-- Why this exists: 005 was amended in Stage 3 on the assumption that no database had applied it
-- yet. That assumption expired. The dev database had already applied the ORIGINAL 005, and
-- schema_migrations records versions, not file contents, so the amended 005 will never re-run
-- there. This migration closes the gap and is a NO-OP on a database that received the amended
-- 005, so both histories converge on the same shape.
--
-- Every step is guarded by shape, not by name: constraints are located through pg_constraint /
-- pg_index by the columns they cover, because the auto-generated names differ between the two
-- histories.

-- 1. priority: absent in the original 005, already present in the amended one.
ALTER TABLE pic_contacts
  ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 100;

-- 2. Drop UNIQUE (category). One row per category is exactly what the multi-PIC fallback chain
--    needs to get rid of.
DO $$
DECLARE old_constraint text;
BEGIN
  SELECT con.conname INTO old_constraint
  FROM pg_constraint con
  WHERE con.conrelid = 'pic_contacts'::regclass
    AND con.contype = 'u'
    AND con.conkey = ARRAY[(
      SELECT attnum FROM pg_attribute
      WHERE attrelid = 'pic_contacts'::regclass AND attname = 'category'
    )];
  IF old_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE pic_contacts DROP CONSTRAINT %I', old_constraint);
  END IF;
END $$;

-- 3. A category may hold several numbers, but never the same number twice. Skipped when the
--    amended 005 already created this as a table constraint under its own generated name.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_attribute a1 ON a1.attrelid = i.indrelid AND a1.attname = 'category'
    JOIN pg_attribute a2 ON a2.attrelid = i.indrelid AND a2.attname = 'wa_number'
    WHERE i.indrelid = 'pic_contacts'::regclass
      AND i.indisunique
      AND i.indnkeyatts = 2
      AND i.indkey[0] = a1.attnum
      AND i.indkey[1] = a2.attnum
  ) THEN
    CREATE UNIQUE INDEX pic_contacts_category_wa_number_unique ON pic_contacts(category, wa_number);
  END IF;
END $$;

-- 4. backup_wa_number is replaced by "another row with a larger priority". Promote any standby
--    number that is still stored in the column before the column disappears, so no configured
--    destination is lost.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'pic_contacts' AND column_name = 'backup_wa_number'
  ) THEN
    EXECUTE $promote$
      INSERT INTO pic_contacts (category, name, wa_number, priority, active)
      SELECT category, name || ' (standby)', backup_wa_number, priority + 10, active
      FROM pic_contacts
      WHERE backup_wa_number IS NOT NULL AND btrim(backup_wa_number) <> ''
      ON CONFLICT DO NOTHING
    $promote$;
    ALTER TABLE pic_contacts DROP COLUMN backup_wa_number;
  END IF;
END $$;

-- 5. Resolution path: active rows of one category, cheapest priority first. Same index name as
--    the amended 005, so this is a genuine no-op there.
CREATE INDEX IF NOT EXISTS pic_contacts_resolution_idx
  ON pic_contacts(category, priority) WHERE active;
