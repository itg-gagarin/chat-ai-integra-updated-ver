-- Stage 12 — a forward that nobody could receive is UNROUTED, never silently SKIPPED.
--
-- Before this, a message whose desk had no active PIC was recorded as SKIPPED and forgotten: the
-- job completed, nobody was sent anything, and the row looked the same as an OTHERS message that
-- deliberately gets no auto-reply. The forward now walks product desk -> category desk -> General
-- PIC (OTHERS), and only when all of them are empty is the message UNROUTED — shown on the
-- dashboard as needing action, and resendable once a PIC exists.

ALTER TABLE message_categorizations
  DROP CONSTRAINT IF EXISTS message_categorizations_forward_status_check;

ALTER TABLE message_categorizations
  ADD CONSTRAINT message_categorizations_forward_status_check
  CHECK (forward_status IN ('PENDING','SENT','FAILED','SKIPPED','UNROUTED'));

-- The dashboard asks "what still needs a person" often; keep that cheap.
CREATE INDEX IF NOT EXISTS message_categorizations_forward_attention_idx
  ON message_categorizations(classified_at DESC) WHERE forward_status IN ('FAILED','UNROUTED');
