-- What a message is about within its category (2026-12-23): 'INTERNAL_AUDIT/theft', 'HR/overtime'.
-- The category is part of the value, so a topic stops counting when a person relabels the message to
-- another category and counts again when they undo it. No CHECK: the lists are edited per category.
ALTER TABLE message_categorizations ADD COLUMN IF NOT EXISTS topic text;
