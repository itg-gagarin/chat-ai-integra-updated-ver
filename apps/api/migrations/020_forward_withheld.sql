-- WITHHELD: an OTHERS message the routing policy keeps from the PIC on purpose (2026-10-20).
--
-- Greetings, spam, OTPs and messages nobody could place no longer reach the General PIC. They are
-- not failures, so FAILED would raise alarms that mean nothing, and not SKIPPED either, which
-- older rows use for desks that had nobody on them. WITHHELD says it was a decision, and it stays
-- resendable from the dashboard.

ALTER TABLE message_categorizations
  DROP CONSTRAINT IF EXISTS message_categorizations_forward_status_check;
ALTER TABLE message_categorizations
  ADD CONSTRAINT message_categorizations_forward_status_check
  CHECK (forward_status IN ('PENDING','SENT','FAILED','SKIPPED','UNROUTED','WITHHELD'));
