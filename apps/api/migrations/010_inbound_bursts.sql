-- Stage 13 — rapid-fire WhatsApp messages are processed as one.
--
-- Customers type "Hi" / "This is Masud from Surabaya" / "I would like to order bed" / "Please
-- guide us" as four bubbles. Classified one by one, three of them were OTHERS and landed on
-- General PIC without context. Intake now waits a short quiet period and the newest message of the
-- burst processes every earlier unprocessed one with it.
--
-- processed_in_message_id records which message's run covered this one:
--   NULL                -> not processed yet (its job, or a later message's job, will pick it up)
--   = own id            -> it anchored a run; its categorization row describes the whole burst
--   = another message   -> merged into that message's run; it has no categorization of its own

ALTER TABLE conversation_messages
  ADD COLUMN IF NOT EXISTS processed_in_message_id uuid REFERENCES conversation_messages(id);

-- Everything categorized before this migration anchored its own one-message run.
UPDATE conversation_messages m SET processed_in_message_id = m.id
WHERE m.processed_in_message_id IS NULL
  AND EXISTS (SELECT 1 FROM message_categorizations mc WHERE mc.inbound_message_id = m.id);

-- The claim asks "which inbound messages in this conversation are still unprocessed" on every job.
CREATE INDEX IF NOT EXISTS conversation_messages_unprocessed_inbound_idx
  ON conversation_messages(conversation_id, created_at, id)
  WHERE direction = 'INBOUND' AND processed_in_message_id IS NULL;

CREATE INDEX IF NOT EXISTS conversation_messages_processed_in_idx
  ON conversation_messages(processed_in_message_id)
  WHERE processed_in_message_id IS NOT NULL;
