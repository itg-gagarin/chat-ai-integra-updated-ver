ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS conversation_state jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS conversation_summary text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS conversations_state_updated_idx
  ON conversations ((conversation_state->>'updated_at'));
