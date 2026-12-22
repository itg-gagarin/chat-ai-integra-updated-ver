-- A conversation someone should look at now (docs/PHASE-2-PLAN.md item 1, 2026-12-22).
--
-- The alarms in app_settings are about the system: too many failed forwards, a stuck queue. This
-- is about one customer: a complaint written after the assistant had already given the PIC's
-- contact and gone quiet. One row per conversation per hour (conversation-alerts.service.ts), read
-- by Overview "Needs attention" whether or not alert emails are switched on.
--
-- reason is a code owned by the API, without a CHECK here, so a new kind of alert needs no
-- migration. The row holds no customer text: that stays in conversation_messages.

CREATE TABLE IF NOT EXISTS conversation_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  inbound_message_id uuid REFERENCES conversation_messages(id) ON DELETE SET NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS conversation_alerts_conversation_idx ON conversation_alerts(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS conversation_alerts_created_idx ON conversation_alerts(created_at DESC);
