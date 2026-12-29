-- What a forward's subject says the conversation is about (2026-12-29): the customer's own email
-- subject, or the product and quantity they gave. Kept with the first email a PIC gets, so every
-- later one about the conversation has the same subject and Gmail keeps them in one thread.
-- Null: nothing to name, a confidential matter, or a forward sent before this.
ALTER TABLE delivery_attempts ADD COLUMN IF NOT EXISTS topic text;
