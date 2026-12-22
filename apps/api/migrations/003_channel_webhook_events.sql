ALTER TABLE delivery_attempts
  ADD COLUMN IF NOT EXISTS gateway_message_id text;

CREATE INDEX IF NOT EXISTS delivery_attempts_gateway_message_idx
  ON delivery_attempts(gateway_message_id) WHERE gateway_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS channel_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL,
  event_key text UNIQUE NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('message.ack','connection.update')),
  external_session_id text NOT NULL,
  external_message_id text,
  status text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS channel_webhook_events_session_idx
  ON channel_webhook_events(channel,external_session_id,occurred_at DESC);

CREATE INDEX IF NOT EXISTS channel_webhook_events_message_idx
  ON channel_webhook_events(channel,external_message_id) WHERE external_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS channel_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL,
  external_session_id text NOT NULL,
  connection_status text NOT NULL CHECK (connection_status IN ('connecting','qr_required','open','close','logged_out')),
  last_event_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(channel,external_session_id)
);
