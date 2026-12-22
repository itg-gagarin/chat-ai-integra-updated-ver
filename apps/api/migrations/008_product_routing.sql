-- Stage 11 — product-based Sales routing.
--
-- Why this exists: a Sales enquiry about truck flooring and one about school desks are handled by
-- different people, and until now both landed on the same Sales PIC. The destination is being
-- decoupled from the six message categories so that SALES can narrow to a product desk, while
-- every other category keeps behaving exactly as it did.
--
-- Nothing here deletes a PIC, and nothing here changes where an existing message would go: the
-- new routing_key is backfilled from the category each row already has, so a database that has
-- never seen a product group routes identically before and after this migration.

-- 1. pic_contacts gains its delivery key. -------------------------------------------------
--
-- The column default is a blank placeholder so the backfill below is observable, but a blank key
-- would violate the format CHECK added further down. The trigger closes that gap: any INSERT that
-- does not mention routing_key — a seed script, a fixture, an older tool, anything written before
-- this column existed — is filled in from the row's own category. That is what makes the addition
-- genuinely backward compatible at the database level, not merely inside PicRegistryService.

ALTER TABLE pic_contacts
  ADD COLUMN IF NOT EXISTS routing_key text NOT NULL DEFAULT '';

CREATE OR REPLACE FUNCTION pic_contacts_fill_routing_key() RETURNS trigger AS $$
BEGIN
  IF NEW.routing_key IS NULL OR btrim(NEW.routing_key) = '' THEN
    NEW.routing_key := NEW.category;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS pic_contacts_routing_key_default ON pic_contacts;
CREATE TRIGGER pic_contacts_routing_key_default
  BEFORE INSERT OR UPDATE ON pic_contacts
  FOR EACH ROW EXECUTE FUNCTION pic_contacts_fill_routing_key();

-- Every pre-existing contact keeps its current destination. This is the whole backward-
-- compatibility story: routing_key = category means resolveChain('SALES') and
-- resolveChainByKey('SALES') return the same rows.
UPDATE pic_contacts SET routing_key = category WHERE btrim(routing_key) = '';

-- From here on a key is mandatory and well-formed. UPPER_SNAKE_CASE keeps the key identical in
-- YAML, in the database and in the dashboard. The trigger above runs first, so this constraint
-- only ever sees a filled-in value.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'pic_contacts'::regclass AND conname = 'pic_contacts_routing_key_format'
  ) THEN
    ALTER TABLE pic_contacts
      ADD CONSTRAINT pic_contacts_routing_key_format
      CHECK (routing_key ~ '^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$');
  END IF;
END $$;

-- A product desk is always a narrowing of its own category, so a SALES_* key can only ever sit on
-- a SALES row. This is what stops a "Doors" desk from being attached to the HR category and
-- quietly receiving HR messages.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'pic_contacts'::regclass AND conname = 'pic_contacts_routing_key_within_category'
  ) THEN
    ALTER TABLE pic_contacts
      ADD CONSTRAINT pic_contacts_routing_key_within_category
      CHECK (routing_key = category OR routing_key LIKE category || '\_%');
  END IF;
END $$;

-- 2. Uniqueness moves from (category, wa_number) to (routing_key, wa_number). --------------
--
-- Under the old shape a number could appear once per category. That now has to become once per
-- DESK, because one person legitimately staffs both the general Sales desk and a product desk —
-- the same human, two destinations. The two constraints coincide for every legacy row, since
-- routing_key was just backfilled from category, so this widens what is allowed and forbids
-- nothing that was previously stored.
--
-- To reverse: drop pic_contacts_routing_key_wa_number_unique and recreate a unique index on
-- (category, wa_number). That reversal only succeeds if no product desks have been staffed yet,
-- which is the honest constraint — the old shape genuinely cannot represent them.
DO $$
DECLARE duplicate_count integer;
BEGIN
  SELECT count(*) INTO duplicate_count FROM (
    SELECT routing_key, wa_number FROM pic_contacts GROUP BY routing_key, wa_number HAVING count(*) > 1
  ) AS duplicates;
  IF duplicate_count > 0 THEN
    RAISE EXCEPTION 'pic_contacts holds % duplicate (routing_key, wa_number) pair(s); resolve them before migrating', duplicate_count;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class WHERE relname = 'pic_contacts_routing_key_wa_number_unique'
  ) THEN
    CREATE UNIQUE INDEX pic_contacts_routing_key_wa_number_unique ON pic_contacts(routing_key, wa_number);
  END IF;
END $$;

-- Drop the old (category, wa_number) uniqueness, whether it arrived as a table constraint or as a
-- bare index. Located by the columns it covers, because the generated names differ between the
-- 005/006 histories.
DO $$
DECLARE target text;
BEGIN
  SELECT con.conname INTO target
  FROM pg_constraint con
  JOIN pg_attribute a1 ON a1.attrelid = con.conrelid AND a1.attname = 'category'
  JOIN pg_attribute a2 ON a2.attrelid = con.conrelid AND a2.attname = 'wa_number'
  WHERE con.conrelid = 'pic_contacts'::regclass
    AND con.contype = 'u'
    AND con.conkey = ARRAY[a1.attnum, a2.attnum];
  IF target IS NOT NULL THEN
    EXECUTE format('ALTER TABLE pic_contacts DROP CONSTRAINT %I', target);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'pic_contacts_category_wa_number_unique') THEN
    DROP INDEX pic_contacts_category_wa_number_unique;
  END IF;
END $$;

-- The resolution path is now keyed by desk: active rows of one key, cheapest priority first.
-- Still a sequential fallback chain, never a fan-out.
CREATE INDEX IF NOT EXISTS pic_contacts_routing_resolution_idx
  ON pic_contacts(routing_key, priority) WHERE active;

-- 3. message_categorizations records what was detected and where it went. ------------------
--
-- Without these columns there is no way to answer "why did this enquiry reach the general desk?"
-- after the fact, which is the first question anyone asks when a product desk looks quiet.

ALTER TABLE message_categorizations
  ADD COLUMN IF NOT EXISTS product_category text,
  ADD COLUMN IF NOT EXISTS product_confidence text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS product_reason text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS routing_key text,
  -- Null for a message that went to a product desk; set when it fell back to the general one.
  ADD COLUMN IF NOT EXISTS product_fallback_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'message_categorizations'::regclass AND conname = 'message_categorizations_product_confidence_check'
  ) THEN
    ALTER TABLE message_categorizations
      ADD CONSTRAINT message_categorizations_product_confidence_check
      CHECK (product_confidence IN ('high', 'medium', 'low', 'unknown'));
  END IF;
END $$;

-- Only SALES may carry a product group. Enforced here as well as in the router, because this is
-- the record other teams will read and it must not be able to lie.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'message_categorizations'::regclass AND conname = 'message_categorizations_product_only_sales'
  ) THEN
    ALTER TABLE message_categorizations
      ADD CONSTRAINT message_categorizations_product_only_sales
      CHECK (product_category IS NULL OR category = 'SALES');
  END IF;
END $$;

-- "How much of Sales is reaching a product desk, and which ones?"
CREATE INDEX IF NOT EXISTS message_categorizations_product_idx
  ON message_categorizations(product_category, classified_at DESC) WHERE product_category IS NOT NULL;

CREATE INDEX IF NOT EXISTS message_categorizations_routing_key_idx
  ON message_categorizations(routing_key, classified_at DESC) WHERE routing_key IS NOT NULL;

-- 4. The published policy snapshot gains its fifth document. -------------------------------
--
-- Nullable on purpose. Versions published before product routing existed have no such document,
-- and rewriting their stored JSON would falsify history — those versions genuinely did not
-- contain one. RulePolicyService fills the gap from the YAML bootstrap when it reads such a row,
-- so an old version stays valid, publishable and roll-back-able.
ALTER TABLE rule_policy_versions
  ADD COLUMN IF NOT EXISTS product_routing jsonb;

COMMENT ON COLUMN rule_policy_versions.product_routing IS
  'Null for versions created before product routing existed; hydrated from rule/product-routing.yaml on read.';
