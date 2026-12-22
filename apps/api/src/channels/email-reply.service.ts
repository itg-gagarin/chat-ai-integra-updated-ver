import { Injectable, Optional } from '@nestjs/common';
import type { MessageCategory } from '@integra/shared';
import { DatabaseService } from '../database/database.service';
import { emailTeam, replyCopies } from '../email/email-rules';
import { emailReplyText, replySubject, withQuote } from '../email/email-text';
import { InboxMailerService } from '../mail/gmail-inbox';
import { isMisconductDesk } from '../orchestrator/misconduct-report';
import { PicRegistryService } from '../pic/pic-registry.service';

/** What an email message keeps beside its text, under `content.mail`. */
export interface StoredMail {
  message_id: string | null;
  references: string[];
  subject: string;
  from: string;
  from_name: string | null;
  /** Where an answer goes: Reply-To when the sender set one, else the sender. */
  answer_to: string;
  /** Absent on mail taken in before 2026-12-22. */
  date?: string;
  to?: string[];
  cc?: string[];
  /** A colleague wrote in this thread before the platform knew it. */
  staff_in_thread?: boolean;
}

/** What actually left, kept beside an answer's text under `content.sent`. */
export interface SentEnvelope { to: string; cc: string[]; subject: string; text: string }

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
 * stays in the customer's thread and goes to the person who wrote, never to the others in copy. The
 * colleagues set in Email rules are copied in, where the customer sees them.
 */
@Injectable()
export class EmailReplyService {
  constructor(
    private readonly database: DatabaseService,
    private readonly mailer: InboxMailerService,
    @Optional() private readonly registry?: PicRegistryService,
  ) {}

  endpoint(): string { return this.mailer.endpoint(); }

  /** Answers in the gateway's shape, so a delivery is recorded the same way for both channels. */
  async send(input: CustomerEmail): Promise<{ status: number; body: { message_id: string }; sent: SentEnvelope }> {
    const answered = (await this.database.query<{ mail: StoredMail | null; text: string | null }>(
      `SELECT content->'mail' AS mail, content->>'text' AS text FROM conversation_messages
       WHERE conversation_id = $1 AND direction = 'INBOUND' AND content ? 'mail' AND ($2::uuid IS NULL OR id = $2::uuid)
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      [input.conversation_id, input.inbound_message_id],
    )).rows[0];
    const mail = answered?.mail;
    if (!mail?.answer_to) throw new Error('This conversation has no email to answer');
    const { category, copies } = await this.copies(input.conversation_id, mail);
    const text = input.automatic ? emailReplyText(input.text, input.automatic.language, mail.from_name, category ? emailTeam(category).signature : '') : input.text;
    // The first message of a conversation is stored with its subject in front.
    const original = (answered?.text ?? '').replace(`Subject: ${mail.subject.trim()}\n\n`, '');
    const body = withQuote(text, { from: mail.from, from_name: mail.from_name, date: mail.date ?? null, text: original }, input.automatic?.language);
    const envelope: SentEnvelope = { to: mail.answer_to, cc: copies, subject: replySubject(mail.subject), text };
    const sent = await this.mailer.send({
      to: envelope.to,
      ...(copies.length ? { cc: copies } : {}),
      subject: envelope.subject,
      ...body,
      message_id: `<integra-${input.key}@${await this.mailer.messageIdDomain()}>`,
      in_reply_to: mail.message_id,
      references: [...mail.references, mail.message_id].filter((id): id is string => Boolean(id)),
      // RFC 3834: tells other machines not to answer this one.
      ...(input.automatic ? { headers: { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All' } } : {}),
    });
    return { status: sent.response_code ?? 250, body: { message_id: sent.message_id }, sent: envelope };
  }

  /** Where a reply written now would go, and who would be copied in; null when there is no mail to answer. */
  async envelope(conversationId: string): Promise<{ to: string; cc: string[] } | null> {
    const mail = (await this.database.query<{ mail: StoredMail | null }>(
      `SELECT content->'mail' AS mail FROM conversation_messages
       WHERE conversation_id = $1 AND channel = 'email' AND direction = 'INBOUND' ORDER BY created_at DESC, id DESC LIMIT 1`, [conversationId],
    )).rows[0]?.mail;
    return mail?.answer_to ? { to: mail.answer_to, cc: (await this.copies(conversationId, mail)).copies } : null;
  }

  /** The conversation's category as last recorded, and who is copied in for it. */
  private async copies(conversationId: string, mail: StoredMail): Promise<{ category: string | null; copies: string[] }> {
    const row = (await this.database.query<{ category: string; routing_key: string | null; flags: string[] | null; pic_email: string | null }>(
      `SELECT mc.category, mc.routing_key, mc.flags, pic.email AS pic_email FROM message_categorizations mc
       LEFT JOIN pic_contacts pic ON pic.id = mc.pic_id AND pic.active
       WHERE mc.conversation_id = $1 ORDER BY mc.classified_at DESC LIMIT 1`,
      [conversationId],
    )).rows[0];
    // Nothing recorded yet: nobody knows who may read it.
    if (!row) return { category: null, copies: [] };
    const confidential = await isConfidentialReply(this.registry, row);
    return {
      category: row.category,
      copies: replyCopies({ ...row, confidential, except: [mail.answer_to, mail.from, await this.mailer.address()] }),
    };
  }
}

/** An answer nobody may be copied in on: a report, a question about an employee, a confidential category. */
export async function isConfidentialReply(
  registry: PicRegistryService | undefined, row: { category: string; routing_key: string | null; flags: readonly string[] | null },
): Promise<boolean> {
  return isMisconductDesk(row.routing_key) || (row.flags ?? []).some((flag) => flag === 'misconduct_report' || flag === 'employee_inquiry')
    || Boolean(await registry?.isConfidential(row.category as MessageCategory));
}
