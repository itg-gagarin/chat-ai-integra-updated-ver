-- Operational settings a person changes from the dashboard, starting with testing mode.
--
-- Rule policy has its own versioned, audited home in `rule_policy_versions` because a wrong
-- word there reaches customers. This table is for the other kind of setting: operational
-- switches that decide whether the pipeline runs at all. They are small, they are read on every
-- inbound message, and they must be changeable in seconds without a deploy.
--
-- One row per setting, value as jsonb so a setting can grow a field without a migration.

CREATE TABLE IF NOT EXISTS app_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Who flipped it. Testing mode silently drops real customers' messages while it is on, so
  -- "who turned this on and when" is not a detail anybody should have to guess at later.
  updated_by uuid REFERENCES admin_users(id) ON DELETE SET NULL
);

-- An inbound message that testing mode refused is recorded here rather than thrown away: the
-- customer wrote to us and nobody answered, and that has to be visible somewhere.
DO $$
BEGIN
  ALTER TABLE channel_webhook_events DROP CONSTRAINT IF EXISTS channel_webhook_events_event_type_check;
  ALTER TABLE channel_webhook_events
    ADD CONSTRAINT channel_webhook_events_event_type_check
    CHECK (event_type IN ('message.ack', 'connection.update', 'message.ignored'));
END $$;
