-- Human take over (2026-10-23): an admin replies to the customer from the dashboard.
--
-- Each reply is one delivery attempt of its own kind, AGENT_REPLY, keyed `agent-{client_message_id}`
-- so a resubmitted reply finds the attempt already there instead of sending a second WhatsApp
-- message. The conversation status TAKEN_OVER needs no schema change: conversations.status has no
-- CHECK constraint.

ALTER TABLE delivery_attempts
  DROP CONSTRAINT IF EXISTS delivery_attempts_kind_check;
ALTER TABLE delivery_attempts
  ADD CONSTRAINT delivery_attempts_kind_check
  CHECK (kind IN ('AUTO_REPLY','PIC_FORWARD','PIC_CONTACT','AGENT_REPLY'));
