-- Confidential categories and the Resolved button (docs/PHASE-2-PLAN.md, items 8 and 14).
--
-- Both switches are edited and published with the rule policy. They are copied here at publish
-- because two readers cannot ask the policy: the SQL that decides who may see a conversation, and
-- a conversation whose category a rollback took out of the policy. `confidential` is therefore
-- never lowered by a rollback or by falling back to the YAML rules, only by publishing it off.
ALTER TABLE message_categories
  ADD COLUMN IF NOT EXISTS confidential boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS resolvable boolean NOT NULL DEFAULT false;

-- Resolved is a person saying the matter is settled; closed is only the session ending. The name
-- is kept beside the id so the record survives the account.
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolved_by uuid REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resolved_by_name text;

-- A conversation is closed from several places in the API, so the time is stamped here. Ones that
-- closed before this migration keep NULL: when they closed was never recorded, and a guess would
-- show up in the reports as fact.
CREATE OR REPLACE FUNCTION stamp_conversation_closed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'CLOSED' THEN
    NEW.closed_at := NULL;
  ELSIF TG_OP = 'INSERT' OR OLD.status <> 'CLOSED' THEN
    NEW.closed_at := COALESCE(NEW.closed_at, now());
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS conversations_closed_at ON conversations;
CREATE TRIGGER conversations_closed_at
  BEFORE INSERT OR UPDATE OF status ON conversations
  FOR EACH ROW EXECUTE FUNCTION stamp_conversation_closed();

CREATE INDEX IF NOT EXISTS conversations_closed_at_idx ON conversations(closed_at) WHERE closed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS conversations_resolved_at_idx ON conversations(resolved_at) WHERE resolved_at IS NOT NULL;
