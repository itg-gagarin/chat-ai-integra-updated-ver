-- Email as a second channel (Phase 2, item 3, docs/EMAIL-CHANNEL-PLAN.md, 2026-12-22).
--
-- Email conversations use the tables WhatsApp ones do: contacts.external_id is the address,
-- conversations.external_session_id the Gmail thread, conversation_messages.external_message_id the
-- Gmail message id. Settings and the reading position live in app_settings.

-- What the assistant would have done for an email it was not allowed to answer or forward:
-- {reason, reply, forward_to, at}. Null whenever nothing was held back.
ALTER TABLE message_categorizations ADD COLUMN IF NOT EXISTS held_plan jsonb;

-- An email joins its conversation by thread alone, whoever in the thread wrote it.
CREATE INDEX IF NOT EXISTS conversations_email_thread_idx
  ON conversations (external_session_id, started_at DESC) WHERE channel = 'email';
