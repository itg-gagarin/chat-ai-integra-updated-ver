-- What a conversation is about, decided for the whole of it when none of its messages said so: the ones
-- from before topics existed, and those whose list was edited since. 'SUPPLIER/services', like a message's.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS topic text;
-- The list it was last checked against, so an edited list is asked about again and an unchanged one is not.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS topic_signature text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS topic_checked_at timestamptz;

-- When the gateway was last asked for the name of a contact without one.
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS name_checked_at timestamptz;
