-- Stage 2 — PIC registry + per-message categorization (REBUILD-PLAN §2.5).
-- Additive: no table or column from 001-004 is dropped. The only replacement is the
-- single-column idempotency unique on delivery_attempts, which becomes unique per kind.

CREATE TABLE IF NOT EXISTS pic_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category text NOT NULL CHECK (category IN ('SALES','HR','SUPPLIER','JOB','EXIM','OTHERS')),
  name text NOT NULL,
  wa_number text NOT NULL,
  -- Lower is tried first. A standby PIC is another row in the same category with a
  -- larger priority, not a column: delivery still goes to ONE destination, resolved
  -- by walking the category's active rows in priority order.
  priority integer NOT NULL DEFAULT 100,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- A category may hold several numbers, but never the same number twice.
  UNIQUE (category, wa_number)
);

-- Resolution path: active rows of one category, cheapest priority first.
CREATE INDEX IF NOT EXISTS pic_contacts_resolution_idx
  ON pic_contacts(category, priority) WHERE active;

-- Real PIC numbers are never committed. Seeding happens in Stage 5 from pic.yaml / env.

CREATE TABLE IF NOT EXISTS message_categorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id),
  inbound_message_id uuid NOT NULL REFERENCES conversation_messages(id),
  category text NOT NULL CHECK (category IN ('SALES','HR','SUPPLIER','JOB','EXIM','OTHERS')),
  confidence text NOT NULL CHECK (confidence IN ('high','medium','low')),
  language text NOT NULL CHECK (language IN ('id','en','zh')),
  has_cv boolean NOT NULL DEFAULT false,
  needs_manual_review boolean NOT NULL DEFAULT false,
  summary text NOT NULL DEFAULT '',
  pic_id uuid REFERENCES pic_contacts(id),
  auto_reply_status text NOT NULL DEFAULT 'PENDING' CHECK (auto_reply_status IN ('PENDING','SENT','FAILED','SKIPPED')),
  forward_status text NOT NULL DEFAULT 'PENDING' CHECK (forward_status IN ('PENDING','SENT','FAILED','SKIPPED')),
  classified_at timestamptz NOT NULL DEFAULT now(),
  auto_replied_at timestamptz,
  forwarded_at timestamptz,
  -- One classification per inbound message, so a retried job updates instead of duplicating.
  UNIQUE (inbound_message_id)
);

CREATE INDEX IF NOT EXISTS message_categorizations_conversation_idx
  ON message_categorizations(conversation_id);

-- Reporting (§7 success metrics): category distribution and manual-review rate over time.
CREATE INDEX IF NOT EXISTS message_categorizations_category_idx
  ON message_categorizations(category, classified_at DESC);

CREATE INDEX IF NOT EXISTS message_categorizations_manual_review_idx
  ON message_categorizations(classified_at DESC) WHERE needs_manual_review;

CREATE INDEX IF NOT EXISTS message_categorizations_pic_idx
  ON message_categorizations(pic_id) WHERE pic_id IS NOT NULL;

-- delivery_attempts: one row per kind of outbound send.
-- Existing rows are all auto-replies, so the default backfills them correctly.
ALTER TABLE delivery_attempts
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'AUTO_REPLY';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'delivery_attempts'::regclass AND conname = 'delivery_attempts_kind_check'
  ) THEN
    ALTER TABLE delivery_attempts
      ADD CONSTRAINT delivery_attempts_kind_check CHECK (kind IN ('AUTO_REPLY','PIC_FORWARD','PIC_CONTACT'));
  END IF;
END $$;

-- Replace the single-column idempotency unique from 001 with a per-kind one, so the same
-- inbound message can carry an auto-reply, a PIC forward and a contact card independently.
DO $$
DECLARE old_constraint text;
BEGIN
  SELECT con.conname INTO old_constraint
  FROM pg_constraint con
  WHERE con.conrelid = 'delivery_attempts'::regclass
    AND con.contype = 'u'
    AND con.conkey = ARRAY[(
      SELECT attnum FROM pg_attribute
      WHERE attrelid = 'delivery_attempts'::regclass AND attname = 'idempotency_key'
    )];
  IF old_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE delivery_attempts DROP CONSTRAINT %I', old_constraint);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS delivery_attempts_idempotency_kind_unique
  ON delivery_attempts(idempotency_key, kind);
