-- Why a message landed in OTHERS, the warning labels it carried, and whether it was a complaint.
--
-- Before this, OTHERS was one pile and "why did nobody answer this?" had no answer in the data:
-- a genuine customer asking for something we do not sell looked exactly like a broadcast. The
-- reason is what decides whether the sender hears anything back, so it has to be recorded next
-- to the decision it drove, not inferred later from the summary text.

ALTER TABLE message_categorizations
  ADD COLUMN IF NOT EXISTS others_reason text,
  ADD COLUMN IF NOT EXISTS flags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS is_complaint boolean NOT NULL DEFAULT false;

-- Mirrors OTHERS_REASONS in packages/shared. A reason belongs to OTHERS and to nothing else:
-- storing one against SALES would mean the router and the record disagree about what happened.
ALTER TABLE message_categorizations
  DROP CONSTRAINT IF EXISTS message_categorizations_others_reason_check;
ALTER TABLE message_categorizations
  ADD CONSTRAINT message_categorizations_others_reason_check CHECK (
    (others_reason IS NULL)
    OR (category = 'OTHERS' AND others_reason IN ('out_of_scope','spam','greeting','media_no_caption','admin','unclear'))
  );

-- "How many people did we turn away last month, and how many were we unsure about?" is the
-- question this feature exists to make answerable.
CREATE INDEX IF NOT EXISTS message_categorizations_others_reason_idx
  ON message_categorizations(others_reason, classified_at DESC) WHERE others_reason IS NOT NULL;

-- Flagged messages are rare and are looked up by label, so a GIN index earns its keep.
CREATE INDEX IF NOT EXISTS message_categorizations_flags_idx
  ON message_categorizations USING gin(flags);

CREATE INDEX IF NOT EXISTS message_categorizations_complaint_idx
  ON message_categorizations(classified_at DESC) WHERE is_complaint;
