-- Which of a PIC's contact details the customer is given: the WhatsApp number, the email, or both.
--
-- `both` is the default and is what every existing row did after 016: the number always, the email
-- when there is one. `email` alone needs an email to send, so the database refuses it without
-- one — otherwise a customer would be told "your contact person is" followed by nothing.

ALTER TABLE pic_contacts ADD COLUMN IF NOT EXISTS contact_share text NOT NULL DEFAULT 'both';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'pic_contacts'::regclass AND conname = 'pic_contacts_contact_share_values'
  ) THEN
    ALTER TABLE pic_contacts ADD CONSTRAINT pic_contacts_contact_share_values
      CHECK (contact_share IN ('both', 'whatsapp', 'email'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'pic_contacts'::regclass AND conname = 'pic_contacts_email_share_needs_email'
  ) THEN
    ALTER TABLE pic_contacts ADD CONSTRAINT pic_contacts_email_share_needs_email
      CHECK (contact_share <> 'email' OR email IS NOT NULL);
  END IF;
END $$;
