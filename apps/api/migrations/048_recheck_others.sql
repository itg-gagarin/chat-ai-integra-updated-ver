-- Reading OTHERS conversations again (2026-12-28).
--
-- A message is sorted once, when it arrives. What the rules at that time left in OTHERS stayed there,
-- however the rules improved and whatever the customer wrote afterwards. OthersRecheckService now
-- reads such a conversation again as a whole and, when it fits a department, moves the label there
-- with label_source = 'recheck'. Labels only: nothing is sent, and a person's label is never touched.
--
-- before_recheck keeps the label the message had. others_checked_at and others_signature say when a
-- conversation was last read and under which rules, so it is read once per version of the rules.
ALTER TABLE message_categorizations ADD COLUMN IF NOT EXISTS before_recheck jsonb;
ALTER TABLE message_categorizations DROP CONSTRAINT IF EXISTS message_categorizations_label_source_values;
ALTER TABLE message_categorizations ADD CONSTRAINT message_categorizations_label_source_values
  CHECK (label_source IN ('classifier', 'conversation', 'manual', 'recheck'));

ALTER TABLE label_corrections DROP CONSTRAINT IF EXISTS label_corrections_ai_label_source_check;
ALTER TABLE label_corrections ADD CONSTRAINT label_corrections_ai_label_source_check
  CHECK (ai_label_source IN ('classifier', 'conversation', 'recheck'));

ALTER TABLE conversations ADD COLUMN IF NOT EXISTS others_checked_at timestamptz;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS others_signature text;
