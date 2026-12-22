-- Where a message's category came from: the classifier, or the conversation it belongs to.
--
-- After a PIC has a matter, what the customer sends next is part of that matter whatever it says
-- on its own: "baik pak" in a Sales conversation is Sales, not an OTHERS greeting. Those messages
-- now carry the conversation's category (2026-10-19), and this column says so, so a report can
-- count conversations rather than every acknowledgement that followed one, and leave messages
-- that were deliberately not forwarded out of the forward rate.

ALTER TABLE message_categorizations ADD COLUMN IF NOT EXISTS label_source text NOT NULL DEFAULT 'classifier';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'message_categorizations'::regclass AND conname = 'message_categorizations_label_source_values'
  ) THEN
    ALTER TABLE message_categorizations ADD CONSTRAINT message_categorizations_label_source_values
      CHECK (label_source IN ('classifier', 'conversation'));
  END IF;
END $$;

-- A conversation that ended with the PIC's contact used to be CLOSED on the spot, with its quiet
-- window worked out from the matter. It now stays CONTACT_SENT for that window. The ones still
-- inside the default 24 hours are moved across, so a customer writing back right after the
-- release lands in the same conversation, as they did before it.
UPDATE conversations
SET status = 'CONTACT_SENT'
WHERE status = 'CLOSED'
  AND conversation_state->'matter'->>'contact_closed' = 'true'
  AND (conversation_state->'matter'->>'handed_over_at')::timestamptz > now() - interval '24 hours';
