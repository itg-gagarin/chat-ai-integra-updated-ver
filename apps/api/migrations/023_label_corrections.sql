-- Manual labels (docs/MANUAL-LABELING-PLAN.md, Tahap A, 2026-11-04).
--
-- A super admin can correct the category of a customer message. The correction changes the label
-- only: nothing is forwarded again, nothing is sent, and the conversation's matter, status and
-- routing stay as they were. The message's categorization takes the human label, with
-- label_source = 'manual', and the AI's own label is kept in label_corrections, so undoing the
-- correction puts the AI label back exactly as it was.
--
-- Later stages read the same table: an approved correction becomes an example for the classifier
-- (Tahap B, which fills `embedding`), the approved set becomes an evaluation set (Tahap C), and
-- repeated corrections become rule suggestions (Tahap D).

ALTER TABLE message_categorizations DROP CONSTRAINT IF EXISTS message_categorizations_label_source_values;
ALTER TABLE message_categorizations ADD CONSTRAINT message_categorizations_label_source_values
  CHECK (label_source IN ('classifier', 'conversation', 'manual'));

-- "Manually labelled" in the Conversations list, and the conversation category in the reports,
-- both look for a conversation's manual labels.
CREATE INDEX IF NOT EXISTS message_categorizations_manual_idx
  ON message_categorizations(conversation_id) WHERE label_source = 'manual';

CREATE TABLE IF NOT EXISTS label_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The burst anchor: the message that owns the categorization.
  inbound_message_id uuid NOT NULL REFERENCES conversation_messages(id) ON DELETE CASCADE,
  -- Where the message was when it was labelled. Informational: reports read the categorization.
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  -- What the classifier read (the whole burst, one bubble per line), with phone numbers, email
  -- addresses and links replaced by [phone], [email] and [link] (plan §3.5).
  message_text text NOT NULL DEFAULT '',
  language text,

  -- The AI's label, exactly as the categorization held it before the first correction.
  ai_category text NOT NULL CHECK (ai_category IN ('SALES','HR','SUPPLIER','JOB','EXIM','OTHERS')),
  ai_others_reason text,
  ai_product_category text,
  ai_confidence text NOT NULL CHECK (ai_confidence IN ('high','medium','low')),
  ai_label_source text NOT NULL CHECK (ai_label_source IN ('classifier','conversation')),
  ai_needs_manual_review boolean NOT NULL DEFAULT false,

  human_category text NOT NULL CHECK (human_category IN ('SALES','HR','SUPPLIER','JOB','EXIM','OTHERS')),
  human_others_reason text,
  human_product_category text,
  note text CHECK (note IS NULL OR char_length(note) <= 500),

  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','disabled')),
  -- The id resolves through admin_users (knownAdmin); the email and name are kept as written,
  -- so the author survives an account that is later removed.
  created_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  created_by_email text NOT NULL,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  -- Null until the correction is approved (Tahap B).
  embedding vector,

  -- A newer correction of the same message. Deferred, because the newer row is written in the
  -- same transaction that retires this one.
  superseded_by uuid REFERENCES label_corrections(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
  -- "Undo correction": the AI label was put back.
  undone_at timestamptz,
  undone_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  undone_by_email text,

  -- Mirrors message_categorizations: a reason belongs to OTHERS and OTHERS always has one, and a
  -- product group belongs to SALES.
  CONSTRAINT label_corrections_human_others_reason CHECK (
    (human_category = 'OTHERS' AND human_others_reason IN ('out_of_scope','spam','greeting','media_no_caption','admin','unclear'))
    OR (human_category <> 'OTHERS' AND human_others_reason IS NULL)
  ),
  CONSTRAINT label_corrections_human_product_only_sales CHECK (human_product_category IS NULL OR human_category = 'SALES'),
  CONSTRAINT label_corrections_ai_others_reason CHECK (ai_others_reason IS NULL OR ai_category = 'OTHERS'),
  CONSTRAINT label_corrections_ai_product_only_sales CHECK (ai_product_category IS NULL OR ai_category = 'SALES')
);

CREATE INDEX IF NOT EXISTS label_corrections_inbound_message_idx ON label_corrections(inbound_message_id);
CREATE INDEX IF NOT EXISTS label_corrections_conversation_idx ON label_corrections(conversation_id);
CREATE INDEX IF NOT EXISTS label_corrections_status_idx ON label_corrections(status, created_at DESC);

-- One active correction per message. A new one supersedes the old; an undone one is no longer active.
CREATE UNIQUE INDEX IF NOT EXISTS label_corrections_one_active_idx
  ON label_corrections(inbound_message_id) WHERE superseded_by IS NULL AND undone_at IS NULL;
