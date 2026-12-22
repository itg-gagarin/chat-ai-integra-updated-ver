-- An email address per PIC, given to the customer alongside the WhatsApp number.
--
-- Optional: a PIC without one is sent exactly as before. When present it rides in the same
-- contact line the system appends to the auto-reply, so it comes from this table and is never
-- written by the model. The check is deliberately loose — it refuses obvious typos such as a
-- missing @ or domain, not every address the RFC would also refuse.

ALTER TABLE pic_contacts ADD COLUMN IF NOT EXISTS email text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'pic_contacts'::regclass AND conname = 'pic_contacts_email_format'
  ) THEN
    ALTER TABLE pic_contacts ADD CONSTRAINT pic_contacts_email_format
      CHECK (email IS NULL OR email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$');
  END IF;
END $$;
