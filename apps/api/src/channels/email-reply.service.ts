import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { emailReplyText, replySubject, textToHtml } from '../email/email-text';
import { InboxMailerService } from '../mail/gmail-inbox';

/** What an email message keeps beside its text, under `content.mail`. */
export interface StoredMail {
  message_id: string | null;
  references: string[];
  subject: string;
  from: string;
  from_name: string | null;
  /** Where an answer goes: Reply-To when the sender set one, else the sender. */
  answer_to: string;
}

/** A file of an email, in the shape the forwarding path reads. */
export interface StoredFile { type: string; mime_type: string; media_url: string; filename: string }

export interface CustomerEmail {
  conversation_id: string;
  /** The message being answered; null for the newest one in the conversation. */
  inbound_message_id: string | null;
  text: string;
  key: string;
  /** Written by the assistant: framed as an email in this language, and marked as automatic. */
  automatic?: { language: string | null | undefined };
}

/**
 * The email side of answering a customer, as GatewayClientService is the WhatsApp side. The answer
 * stays in the customer's thread and goes to the person who wrote, never to the others in copy.
 */
@Injectable()
export class EmailReplyService {
  constructor(private readonly database: DatabaseService, private readonly mailer: InboxMailerService) {}

  endpoint(): string { return this.mailer.endpoint(); }

  /** Answers in the gateway's shape, so a delivery is recorded the same way for both channels. */
  async send(input: CustomerEmail): Promise<{ status: number; body: { message_id: string } }> {
    const mail = (await this.database.query<{ mail: StoredMail | null }>(
      `SELECT content->'mail' AS mail FROM conversation_messages
       WHERE conversation_id = $1 AND direction = 'INBOUND' AND content ? 'mail' AND ($2::uuid IS NULL OR id = $2::uuid)
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      [input.conversation_id, input.inbound_message_id],
    )).rows[0]?.mail;
    if (!mail?.answer_to) throw new Error('This conversation has no email to answer');
    const text = input.automatic ? emailReplyText(input.text, input.automatic.language, mail.from_name) : input.text;
    const sent = await this.mailer.send({
      to: mail.answer_to,
      subject: replySubject(mail.subject),
      text,
      html: textToHtml(text),
      message_id: `<integra-${input.key}@${await this.mailer.messageIdDomain()}>`,
      in_reply_to: mail.message_id,
      references: [...mail.references, mail.message_id].filter((id): id is string => Boolean(id)),
      // RFC 3834: tells other machines not to answer this one.
      ...(input.automatic ? { headers: { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All' } } : {}),
    });
    return { status: sent.response_code ?? 250, body: { message_id: sent.message_id } };
  }
}
