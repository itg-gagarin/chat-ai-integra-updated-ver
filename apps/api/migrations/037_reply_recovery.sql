-- Answer quality, step 1 and 2 (docs/AI-QUALITY-PLAN.md).
--
-- A turn whose reply or forward could not be delivered: what was going to be sent, kept so the sweep
-- can send it once the gateway is back. Cleared as soon as it is delivered or handed to a person.
ALTER TABLE message_categorizations ADD COLUMN IF NOT EXISTS pending_turn jsonb;
ALTER TABLE message_categorizations ADD COLUMN IF NOT EXISTS pending_since timestamptz;
ALTER TABLE message_categorizations ADD COLUMN IF NOT EXISTS pending_tried_at timestamptz;
CREATE INDEX IF NOT EXISTS message_categorizations_pending_idx ON message_categorizations (pending_tried_at) WHERE pending_turn IS NOT NULL;

-- Staff testing the assistant from their own phone (Settings): answered as usual, never forwarded,
-- and left out of the reports.
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS is_staff boolean NOT NULL DEFAULT false;

-- One reminder of each kind per open enquiry.
CREATE TABLE IF NOT EXISTS conversation_reminders (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('pic', 'department')),
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, kind)
);
