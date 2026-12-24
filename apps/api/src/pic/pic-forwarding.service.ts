import { Injectable, Logger, Optional } from '@nestjs/common';
import { DELIVERY_KINDS, type MessageCategory } from '@integra/shared';
import { DatabaseService } from '../database/database.service';
import { ForwardRecipientsService } from '../mail/forward-recipients.service';
import { hiddenContact, identityScrubber } from '../channels/hidden-identity';
import { isEmailContact, displayNumber } from '../channels/wa-number-mask';
import { GmailApiService, parseGmailFileUrl } from '../mail/gmail-api.service';
import { GmailInboxConnection } from '../mail/gmail-inbox';
import { MailerService, type OutgoingMail } from '../mail/mailer.service';
import { ConversationAlertsService } from '../observability/conversation-alerts.service';
import { logEvent } from '../observability/structured-log';
import { deviceTokenHosts, downloadMedia, mediaAllowedHosts, mediaHost, type MediaDownload } from './media-download';
import { PicRegistryService, type PicContactRecord } from './pic-registry.service';
import { AUDIT_MISCONDUCT_DESK, MISCONDUCT_SUBJECT_MARKER, isMisconductDesk } from '../orchestrator/misconduct-report';

export type DeliveryKind = (typeof DELIVERY_KINDS)[number];
export type ReplyLanguage = 'id' | 'en' | 'zh';

export interface ForwardSender {
  wa_number: string;
  name?: string | null;
}

export interface ForwardAttachment {
  type?: string | null;
  mime_type?: string | null;
  filename?: string | null;
  media_url?: string | null;
  /** Sent before the conversation was clarified, without a word of explanation (2026-10-30). */
  earlier?: boolean;
}

export interface ForwardMessage {
  inbound_message_id: string;
  /** Threads every forward of one conversation to the same PIC, and links the email to the dashboard. */
  conversation_id?: string | null;
  category: MessageCategory;
  text: string;
  summary?: string | null;
  needs_manual_review?: boolean;
  language?: ReplyLanguage;
  attachment?: ForwardAttachment | null;
  /**
   * Several files, oldest first, in place of `attachment`. Set only when an OTHERS conversation was
   * clarified: the new desk receives what was sent before the customer explained it, as well as
   * this message's own files. What does not fit in one email, or cannot be fetched, is linked.
   */
  attachments?: ForwardAttachment[] | null;
  /** conversation_messages.id, when the caller has persisted an outbound row for this send. */
  conversation_message_id?: string | null;
  /**
   * The desk the orchestrator routed to — `SALES_DOORS` for a narrowed Sales message. Absent means
   * the category's own desk, which is what every non-SALES message gets.
   */
  routing_key?: string | null;
  /** Business name of the product desk, shown to the PIC so they know why it reached them. */
  routing_label?: string | null;
  /** The PIC the orchestrator already named in the auto-reply; tried first when it is still on the desk. */
  preferred_pic_id?: string | null;
  /** The customer says nobody contacted them: marked in the subject, so it starts a mail of its own. */
  urgent?: boolean;
  /** Somebody pressed Resend, so it goes out whoever wrote it. */
  by_person?: boolean;
}

export interface DeliveryOutcome {
  sent: boolean;
  duplicate?: boolean;
  /** No desk in the chain had an active PIC. Retrying cannot help until someone is assigned. */
  unrouted?: boolean;
  /** Written by a colleague (Settings, staff numbers): it stays on the dashboard. */
  withheld?: boolean;
  pic?: PicContactRecord;
  idempotency_key: string;
  kind: DeliveryKind;
  /** The email's Message-ID. The column keeps its gateway-era name. */
  gateway_message_id?: string | null;
  error?: string;
}

/** Idempotency keys, one namespace per kind of send (REBUILD-PLAN §2.5). */
export const deliveryKeys = {
  forward: (inboundMessageId: string, picId: string) => `forward-${inboundMessageId}-${picId}`,
  reply: (inboundMessageId: string) => `reply-${inboundMessageId}`,
  /**
   * The line that closes an intake the buyer went quiet on. It answers the same inbound message
   * the questions did, so it needs a key of its own or the sweeper's message would be taken for
   * a duplicate of the questions and never sent.
   */
  handover: (inboundMessageId: string) => `handover-${inboundMessageId}`,
} as const;

/**
 * Gmail refuses a message over 25 MB, and base64 makes an attachment about a third bigger on the
 * wire, so the file itself must stay under roughly 18 MB. FORWARD_ATTACHMENT_MAX_BYTES lowers it.
 */
const DEFAULT_ATTACHMENT_MAX_BYTES = 18 * 1024 * 1024;
const ATTACHMENT_DOWNLOAD_TIMEOUT_MS = 20_000;
/**
 * Several files in one email share Gmail's 25 MB, which counts the message as sent: every file
 * base64-encoded in 76-character lines, plus its part headers. A megabyte is kept for the
 * headers and the two bodies.
 */
const GMAIL_MESSAGE_MAX_BYTES = 25_000_000;
const EMAIL_BODY_RESERVE_BYTES = 1_000_000;
const MIME_PART_OVERHEAD_BYTES = 512;
/** Past this many files the rest are linked, so one forward cannot spend minutes downloading. */
const MAX_FORWARD_ATTACHMENTS = 10;
/** A file the PIC cannot be given, attached or linked: the single-file path's wording. */
const UNAVAILABLE = 'file tidak tersedia, minta ulang ke pengirim';
/** An email has room for the whole message; this only stops a runaway paste. */
const MAX_FORWARDED_TEXT = 20_000;
/** The catch-all desk at the end of every forward chain. */
const GENERAL_PIC_ROUTING_KEY: MessageCategory = 'OTHERS';
/** Enough to tell a phone number from a WhatsApp internal id, which WhatsApp Web cannot open. */
const PHONE_DIGITS = /^\d{8,15}$/;

const EXTENSION_BY_MIME: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'audio/aac': 'aac',
  'audio/mp4': 'm4a',
  'audio/amr': 'amr',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
};

/**
 * The desks tried in order, each one wider than the last:
 *   the routed desk (SALES_DOORS) -> the category's desk (SALES) -> General PIC (OTHERS).
 * General PIC is the catch-all that makes "never drop a message" hold even when a whole category
 * is unstaffed.
 *
 * A confidential category stops at its own desk (Phase 2, item 8): the General PIC, or whoever
 * else would get it, may be the person the message is about. It is reported as unrouted instead.
 */
export function forwardDesks(message: Pick<ForwardMessage, 'routing_key' | 'category'>, confidential = false): string[] {
  if (confidential) return [...new Set([message.routing_key?.trim() || message.category, message.category])];
  return [...new Set([message.routing_key?.trim() || message.category, message.category, GENERAL_PIC_ROUTING_KEY])];
}

/**
 * Who a forward goes to, in order, read from the registry and nothing else — so the playground
 * simulation can say who *would* receive it without coming near the mailer.
 *
 * The PIC already named in the auto-reply goes first, so the sender and the desk hear about the
 * same person. Forwards are email, so a PIC without an address is passed over (`skipped`). An
 * empty `chain` means nobody can receive it, and `error` says why.
 */
export async function resolveForwardChain(
  registry: Pick<PicRegistryService, 'resolveChainByKey' | 'isConfidential'>,
  message: Pick<ForwardMessage, 'routing_key' | 'category' | 'preferred_pic_id'>,
): Promise<{ desks: string[]; staffed: PicContactRecord[]; chain: PicContactRecord[]; skipped: PicContactRecord[]; error: string; confidential: boolean }> {
  // A report to Internal Audit stops there even if that category is not marked confidential.
  const confidential = message.routing_key === AUDIT_MISCONDUCT_DESK.routing_key || await registry.isConfidential(message.category);
  const desks = forwardDesks(message, confidential);
  const staffed: PicContactRecord[] = [];
  const seen = new Set<string>();
  for (const desk of desks) {
    for (const pic of await registry.resolveChainByKey(desk)) {
      if (seen.has(pic.id)) continue;
      seen.add(pic.id);
      staffed.push(pic);
    }
  }
  const preferred = staffed.findIndex((pic) => pic.id === message.preferred_pic_id);
  if (preferred > 0) staffed.unshift(...staffed.splice(preferred, 1));
  const chain = staffed.filter((pic) => Boolean(pic.email?.trim()));
  const skipped = staffed.filter((pic) => !chain.includes(pic));
  const path = desks.join(' -> ');
  const error = staffed.length ? `No active PIC with an email address for ${path}` : `No active PIC configured for ${path}`;
  return { desks, staffed, chain, skipped, error, confidential };
}

/**
 * The forward email's subject. A report of misconduct is marked in front (2026-12-11), so the PIC
 * knows before opening it that it is confidential. The mark follows the desk of record, not the
 * message's own labels: a follow-up the conversation relays to the same PIC ("ini fotonya") carries
 * no label of its own, and the subject must stay the same for Gmail to keep the thread together.
 */
export function forwardSubject(message: Pick<ForwardMessage, 'category' | 'routing_key' | 'urgent'>, from: string, byEmail = false): string {
  const subject = `${message.urgent ? '[MENDESAK] ' : ''}[${message.category}] ${byEmail ? 'Email' : 'WhatsApp'} dari ${from}`;
  return isMisconductDesk(message.routing_key) ? `${MISCONDUCT_SUBJECT_MARKER} ${subject}` : subject;
}

/** Opens a mail to the customer with the customer mailbox in copy, which is how the platform learns of the answer. */
function answerByEmailLink(address: string, mailbox: string | null): string {
  return `mailto:${encodeURIComponent(address)}${mailbox ? `?cc=${encodeURIComponent(mailbox)}` : ''}`;
}

/** The size a file adds to the email once it is a base64 MIME part. */
export function encodedAttachmentBytes(bytes: number): number {
  return Math.ceil((Math.ceil(bytes / 3) * 4) / 76) * 78 + MIME_PART_OVERHEAD_BYTES;
}

/** The largest file whose encoded part still fits in `room` bytes of email; 0 when none does. */
export function rawBytesFitting(room: number): number {
  return room <= MIME_PART_OVERHEAD_BYTES ? 0 : Math.floor((room - MIME_PART_OVERHEAD_BYTES) / 78) * 57;
}

/** What a PIC of a confidential category can do without knowing who wrote. */
const HIDDEN_NOTE = 'Kategori ini rahasia, jadi nama dan nomor pengirim tidak ditampilkan. Balas pengirim dari dashboard dengan tombol Take over.';

const FILE_KIND: Record<string, string> = { image: 'gambar', video: 'video', document: 'dokumen', audio: 'audio' };

/** "3 video", "2 gambar, 1 dokumen": what the customer sent earlier, as the PIC reads it. */
export function describeFiles(attachments: ReadonlyArray<Pick<ForwardAttachment, 'type'>>): string | null {
  const counts = new Map<string, number>();
  for (const attachment of attachments) {
    const kind = FILE_KIND[attachment.type ?? ''] ?? 'berkas';
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return counts.size ? [...counts].map(([kind, count]) => `${count} ${kind}`).join(', ') : null;
}

interface ForwardFile { filename: string; content: Buffer; contentType: string }
/** One file of a forward with several: attached, or linked when it did not fit or could not be fetched. */
interface AttachmentLine { label: string; kind: string; status: string; link: string | null }
/**
 * What became of the customer's attachments: the files themselves and a note for the PIC. A
 * forward with several files lists each one (`lines`) and says what was sent before (`earlier`).
 */
interface AttachmentResult { files: ForwardFile[]; note: string | null; lines?: AttachmentLine[]; earlier?: string | null }
/** A labelled fact above the message; the third value, when present, is its HTML. */
type DetailRow = [string, string, string?];

@Injectable()
export class PicForwardingService {
  private readonly logger = new Logger(PicForwardingService.name);

  constructor(
    private readonly mailer: MailerService,
    private readonly database: DatabaseService,
    private readonly registry: PicRegistryService,
    private readonly recipients: ForwardRecipientsService,
    @Optional() private readonly alerts?: ConversationAlertsService,
    @Optional() private readonly gmail?: GmailApiService,
    @Optional() private readonly inbox?: GmailInboxConnection,
  ) {}

  /**
   * Walks the category's PIC chain and delivers to the FIRST reachable one — a fallback chain,
   * never a broadcast. A failed send to the primary drops through to the next priority so a
   * single unreachable PIC cannot swallow the message (PRD §8).
   *
   * Forwards are email since 2026-10-22, so a PIC without an email address cannot receive one
   * and is passed over, exactly as an inactive PIC is.
   */
  async forwardToCategory(message: ForwardMessage, sender: ForwardSender): Promise<DeliveryOutcome> {
    const { chain, skipped, error, confidential } = await resolveForwardChain(this.registry, message);
    if (!message.by_person && !confidential && message.category !== 'HR' && !isMisconductDesk(message.routing_key) && await this.fromStaff(message.conversation_id)) {
      return { sent: false, withheld: true, idempotency_key: deliveryKeys.forward(message.inbound_message_id, 'staff'), kind: 'PIC_FORWARD' };
    }
    if (skipped.length) logEvent(this.logger, 'warn', 'forward_pic_skipped', { reason: 'no_email', pics: skipped.map((pic) => `${pic.name} (${pic.routing_key})`) });
    if (!chain.length) {
      // Every desk in the chain is empty, General PIC included. That is a configuration gap, not
      // a mail hiccup: `unrouted` tells the caller not to burn retries on it.
      const key = deliveryKeys.forward(message.inbound_message_id, 'unresolved');
      logEvent(this.logger, 'error', 'forward_chain_empty', { inbound_message_id: message.inbound_message_id, error });
      await this.record(key, 'PIC_FORWARD', 'FAILED', message.conversation_message_id, { error });
      // Nobody else is told, so a person has to be: an ordinary category would have reached the General PIC.
      if (confidential && message.conversation_id) await this.alerts?.raise({
        conversation_id: message.conversation_id, inbound_message_id: message.inbound_message_id, reason: 'confidential_unrouted', category: message.category,
      });
      return { sent: false, unrouted: true, idempotency_key: key, kind: 'PIC_FORWARD', error };
    }
    let last: DeliveryOutcome | null = null;
    for (const pic of chain) {
      last = await this.forwardContent(pic, message, sender, confidential);
      if (last.sent || last.duplicate) return last;
      logEvent(this.logger, 'warn', 'forward_pic_failed', { pic: pic.name, routing_key: pic.routing_key, priority: pic.priority, then: 'next_pic' });
    }
    return last!;
  }


  /** Delivers one message to one PIC's mailbox. */
  async forwardContent(pic: PicContactRecord, message: ForwardMessage, sender: ForwardSender, confidential = false): Promise<DeliveryOutcome> {
    const key = deliveryKeys.forward(message.inbound_message_id, pic.id);
    const kind: DeliveryKind = 'PIC_FORWARD';
    // Checked before the attachment is fetched: a settled forward needs nothing downloaded.
    if (await this.alreadyDelivered(key, kind)) return { sent: false, duplicate: true, pic, idempotency_key: key, kind };

    const attachment = message.attachments ? await this.attachmentSet(message) : await this.attachment(message);
    const messageId = `<${key}@${await this.mailer.messageIdDomain()}>`;
    // The Confidential switch keeps the sender's name and number out of the email as well.
    const hidden = await this.registry.isConfidential(message.category);
    const scrub = hidden ? identityScrubber({ display_name: sender.name ?? null, external_id: sender.wa_number }) : null;
    const mail = this.compose(pic, scrub ? { ...message, text: scrub(message.text ?? ''), summary: message.summary && scrub(message.summary) } : message,
      sender, attachment, messageId, await this.threadRoot(message, pic), confidential, await this.inbox?.senderEmail() ?? null, hidden);
    try {
      const sent = await this.mailer.send(mail);
      await this.record(key, kind, 'SENT', message.conversation_message_id, { responseCode: sent.response_code, gatewayMessageId: sent.message_id });
      return { sent: true, pic, idempotency_key: key, kind, gateway_message_id: sent.message_id };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      // Recorded as FAILED, not swallowed: the row is updated in place on the next attempt so a
      // transient mail outage stays retryable.
      await this.record(key, kind, 'FAILED', message.conversation_message_id, { error: detail });
      logEvent(this.logger, 'error', 'forward_delivery_failed', { kind, idempotency_key: key, error: detail });
      return { sent: false, pic, idempotency_key: key, kind, error: detail };
    }
  }

  private async fromStaff(conversationId: string | null | undefined): Promise<boolean> {
    if (!conversationId) return false;
    const row = (await this.database.query<{ is_staff: boolean }>(
      'SELECT ct.is_staff FROM conversations c JOIN contacts ct ON ct.id = c.contact_id WHERE c.id = $1', [conversationId])).rows[0];
    return row?.is_staff === true;
  }

  // --- delivery bookkeeping ----------------------------------------------------------------

  /** A FAILED attempt is not a duplicate — only a settled delivery blocks a retry. */
  private async alreadyDelivered(key: string, kind: DeliveryKind): Promise<boolean> {
    const result = await this.database.query(
      `SELECT 1 FROM delivery_attempts WHERE idempotency_key = $1 AND kind = $2 AND status <> 'FAILED' LIMIT 1`,
      [key, kind],
    );
    return Boolean(result.rowCount);
  }

  /**
   * The Message-ID of the first email this PIC received about this conversation. Answering it
   * makes every later forward — the follow-ups relayed while the PIC holds the matter — land in
   * the same Gmail thread instead of a fresh email each time.
   */
  private async threadRoot(message: ForwardMessage, pic: PicContactRecord): Promise<string | null> {
    if (!message.conversation_id) return null;
    const result = await this.database.query<{ gateway_message_id: string }>(
      `SELECT da.gateway_message_id
       FROM conversation_messages m
       JOIN delivery_attempts da
         ON da.idempotency_key = 'forward-' || m.id::text || '-' || $2 AND da.kind = 'PIC_FORWARD'
       WHERE m.conversation_id = $1 AND m.id::text <> $3
         AND da.status = 'SENT' AND da.gateway_message_id IS NOT NULL
       ORDER BY m.created_at ASC, m.id ASC
       LIMIT 1`,
      [message.conversation_id, pic.id, message.inbound_message_id],
    );
    return result.rows[0]?.gateway_message_id ?? null;
  }

  private async record(
    key: string, kind: DeliveryKind, status: 'SENT' | 'FAILED',
    conversationMessageId: string | null | undefined,
    detail: { responseCode?: number | null; gatewayMessageId?: string | null; error?: string } = {},
  ) {
    await this.database.query(
      `INSERT INTO delivery_attempts(message_id, idempotency_key, endpoint, status, response_code, error_message, gateway_message_id, kind)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (idempotency_key, kind) DO UPDATE SET
         endpoint = EXCLUDED.endpoint,
         status = EXCLUDED.status,
         response_code = EXCLUDED.response_code,
         error_message = EXCLUDED.error_message,
         gateway_message_id = COALESCE(EXCLUDED.gateway_message_id, delivery_attempts.gateway_message_id),
         attempted_at = now()`,
      [
        conversationMessageId ?? null, key, this.mailer.endpoint(), status,
        detail.responseCode ?? null, detail.error ?? null, detail.gatewayMessageId ?? null, kind,
      ],
    );
  }

  // --- the email -----------------------------------------------------------------------------

  private compose(
    pic: PicContactRecord, message: ForwardMessage, sender: ForwardSender,
    attachment: AttachmentResult, messageId: string, threadRoot: string | null, confidential: boolean, mailbox: string | null = null, hidden = false,
  ): OutgoingMail {
    const number = this.displayNumber(sender.wa_number);
    const alias = hidden ? hiddenContact({ external_id: sender.wa_number }).display_name : null;
    const details = this.details(pic, message, sender, attachment, alias);
    const text = this.truncate(message.text);
    const byEmail = isEmailContact(number);
    const chatLink = hidden ? null : byEmail ? answerByEmailLink(number, mailbox) : this.whatsAppWebLink(number);
    const dashboardLink = this.dashboardLink(message);

    const plain = [
      `[${message.category}] Pesan diteruskan untuk ${pic.name}`,
      ...details.map(([label, value]) => `${label}: ${value}`),
      '---',
      text,
      '---',
      ...(hidden ? [HIDDEN_NOTE] : []),
      ...(chatLink ? [byEmail ? `Balas pelanggan lewat email: ${number}${mailbox ? `, dengan CC ${mailbox}` : ''}` : `Chat pelanggan di WhatsApp Web: ${chatLink}`] : []),
      ...(dashboardLink ? [`Buka di dashboard: ${dashboardLink}`] : []),
    ].join('\n');

    const to = pic.email!.trim();
    return {
      to,
      ...this.copies(to, message, confidential),
      // One subject for the whole conversation: Gmail threads on it together with In-Reply-To.
      subject: forwardSubject(message, alias ?? (sender.name ? `${sender.name} (${number})` : number), byEmail),
      text: plain,
      html: this.html(pic, message, details, text, chatLink, dashboardLink, byEmail ? { mailbox } : null, hidden),
      message_id: messageId,
      in_reply_to: threadRoot,
      attachments: attachment.files,
    };
  }

  /**
   * The CC/BCC copies set in Settings, on every forward except a report of misconduct or a
   * confidential category. The PIC it
   * is addressed to is left out of both, so nobody gets the same email twice.
   *
   * A report of misconduct goes to its dedicated recipient only (2026-12-11): the global copy list
   * may hold people outside the confidential desk, even the person reported. Keyed on the desk of
   * record, not on the message's labels, so the first forward, a relayed follow-up, a resend, the
   * sweeper and the fallback to the HR PIC (still HR_MISCONDUCT on record) all go uncopied.
   */
  private copies(to: string, message: Pick<ForwardMessage, 'routing_key'>, confidential: boolean): Required<Pick<OutgoingMail, 'cc' | 'bcc'>> {
    if (confidential || isMisconductDesk(message.routing_key)) return { cc: [], bcc: [] };
    const { cc, bcc } = this.recipients.current();
    const self = to.toLowerCase();
    return { cc: cc.filter((address) => address !== self), bcc: bcc.filter((address) => address !== self) };
  }

  /** The labelled facts above the message, shared by the plain and the HTML body. */
  private details(pic: PicContactRecord, message: ForwardMessage, sender: ForwardSender, attachment: AttachmentResult, alias: string | null = null): DetailRow[] {
    const rows: DetailRow[] = [
      ['Dari', alias ?? `${this.displayNumber(sender.wa_number)}${sender.name ? ` (${sender.name})` : ''}`],
    ];
    // Only a narrowed desk is worth a line; the category header already names the general one.
    const key = forwardDesks(message)[0]!;
    if (key !== message.category) rows.push(['Tim', message.routing_label ? `${message.routing_label} (${key})` : key]);
    // A PIC from a wider desk must know the message was meant for someone else, or it is ignored.
    // Internal Audit's reports are read by Internal Audit's PIC, so that one is no diversion.
    if (pic.routing_key && pic.routing_key !== key && !(key === AUDIT_MISCONDUCT_DESK.routing_key && pic.routing_key === message.category)) {
      rows.push(['Catatan', `dialihkan dari tim ${key} karena tidak ada PIC yang bisa dihubungi di sana`]);
    }
    if (message.summary) rows.push(['Ringkasan', message.summary]);
    if (message.needs_manual_review) rows.push(['Perlu tinjauan manual', 'ya']);
    if (attachment.note) rows.push(['Lampiran', attachment.note]);
    // The files were already with the General PIC; this desk is hearing of them for the first time.
    if (attachment.earlier) rows.push(['Diperjelas', `Dikirim sebelumnya tanpa keterangan: ${attachment.earlier}. Pengirim kini menjelaskan kebutuhannya.`]);
    if (attachment.lines?.length) {
      const lines = attachment.lines;
      rows.push([
        'Lampiran',
        lines.map((line) => `${line.label} (${line.kind}, ${line.status}${line.link ? `: ${line.link}` : ''})`).join('\n'),
        lines.map((line) => `${escapeHtml(line.label)} (${escapeHtml(line.kind)}, ${escapeHtml(line.status)}${line.link
          ? `: <a href="${escapeHtml(line.link)}" target="_blank" style="color:#1d4ed8">buka file</a>` : ''})`).join('<br>'),
      ]);
    }
    return rows;
  }

  private html(
    pic: PicContactRecord, message: ForwardMessage, details: DetailRow[],
    text: string, chatLink: string | null, dashboardLink: string | null, email: { mailbox: string | null } | null, hidden = false,
  ): string {
    const rows = details.map(([label, value, html]) =>
      `<tr><td style="padding:4px 16px 4px 0;color:#6b7280;vertical-align:top;white-space:nowrap">${escapeHtml(label)}</td>`
      + `<td style="padding:4px 0;white-space:pre-wrap">${html ?? escapeHtml(value)}</td></tr>`).join('');
    const buttons = [
      chatLink && `<td style="border-radius:6px;background:#128c7e"><a href="${escapeHtml(chatLink)}" target="_blank" style="display:inline-block;padding:11px 20px;color:#ffffff;font-weight:bold;text-decoration:none;border-radius:6px">${email ? 'Balas pelanggan lewat email' : 'Chat pelanggan di WhatsApp Web'}</a></td>`,
      dashboardLink && `<td style="border-radius:6px;border:1px solid #d1d5db"><a href="${escapeHtml(dashboardLink)}" target="_blank" style="display:inline-block;padding:10px 18px;color:#374151;text-decoration:none;border-radius:6px">Buka di dashboard</a></td>`,
    ].filter(Boolean).join('<td style="width:10px"></td>');
    return [
      '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2937;max-width:640px">',
      `<p style="margin:0 0 4px;font-size:12px;font-weight:bold;letter-spacing:.06em;color:#6b7280">${escapeHtml(message.category)}</p>`,
      `<h2 style="margin:0 0 16px;font-size:18px;color:#111827">${email ? 'Email pelanggan' : 'Pesan WhatsApp'} diteruskan untuk ${escapeHtml(pic.name)}</h2>`,
      `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 16px">${rows}</table>`,
      `<div style="margin:0 0 20px;padding:12px 16px;background:#f3f4f6;border-left:3px solid #9ca3af;border-radius:4px;white-space:pre-wrap">${escapeHtml(text)}</div>`,
      buttons ? `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:separate"><tr>${buttons}</tr></table>` : '',
      `<p style="margin:24px 0 0;font-size:12px;color:#9ca3af">Email otomatis dari Integra AI Assistant. Balasan ke email ini tidak sampai ke pelanggan. ${hidden ? HIDDEN_NOTE : `${email
        ? `Tulis langsung ke alamat pelanggan${email.mailbox ? ` dan tetap CC ${escapeHtml(email.mailbox)}, supaya asisten tahu Anda sudah menjawab` : ''}`
        : 'Hubungi pelanggan lewat WhatsApp'}.`}</p>`,
      '</div>',
    ].join('');
  }

  /** WhatsApp Web opens a chat with this number, already logged in as the PIC's own account. */
  private whatsAppWebLink(number: string): string | null {
    const digits = number.replace(/\D/g, '');
    return PHONE_DIGITS.test(digits) ? `https://web.whatsapp.com/send?phone=${digits}` : null;
  }

  private dashboardLink(message: ForwardMessage): string | null {
    const frontend = process.env.FRONTEND_URL?.trim().replace(/\/+$/, '');
    return frontend && message.conversation_id ? `${frontend}/conversations/${message.conversation_id}` : null;
  }

  // --- attachments -------------------------------------------------------------------------

  /**
   * FR-05. The customer's file travels inside the email (decided 2026-10-22). It is fetched only
   * from an allowlisted https host, with DEVICE_TOKEN only for the device gateway that issued it
   * (see media-download.ts); a link anywhere else is treated as no file at all.
   *
   * Never fatal: if the download fails or the file is too big for Gmail, the forward still goes
   * out and says so, so the PIC knows to ask the sender for it.
   */
  private async attachment(message: ForwardMessage): Promise<AttachmentResult> {
    const attachment = message.attachment;
    if (!attachment?.type || attachment.type === 'text') return { files: [], note: null };
    if (!attachment.media_url) return { files: [], note: `${attachment.type} (file tidak tersedia, minta ulang ke pengirim)` };

    const label = this.label(attachment);
    const limit = this.attachmentLimit();
    const download = await this.fetchFile(attachment.media_url, { limit, timeoutMs: ATTACHMENT_DOWNLOAD_TIMEOUT_MS });
    if (!download.ok) {
      if (download.reason === 'too_large') return { files: [], note: this.tooLarge(label, limit) };
      if (download.reason === 'not_allowed') {
        logEvent(this.logger, 'warn', 'media_host_not_allowed', {
          inbound_message_id: message.inbound_message_id,
          host: mediaHost(attachment.media_url), detail: download.detail,
        });
        return { files: [], note: `${label} (file tidak tersedia, minta ulang ke pengirim)` };
      }
      logEvent(this.logger, 'error', 'forward_media_unavailable', { inbound_message_id: message.inbound_message_id, error: download.detail });
      return { files: [], note: `${label} gagal disalin, minta ulang ke pengirim` };
    }
    const contentType = attachment.mime_type?.trim() || download.contentType || 'application/octet-stream';
    const filename = this.filename(attachment, contentType);
    return { files: [{ filename, content: download.content, contentType }], note: `${filename} (terlampir)` };
  }

  /**
   * Every file of a clarified OTHERS conversation, oldest first (2026-10-30): the ones sent before
   * the customer explained themselves, then this message's own.
   *
   * Each download keeps the single-file rules — allowlisted https hosts only, DEVICE_TOKEN only to
   * the device gateway, three redirects, the per-file cap — and is capped further by what is left
   * of Gmail's 25 MB once the files before it are encoded. An allowlisted file that does not fit
   * or cannot be fetched is not attached but linked, so the PIC can still open it. A link anywhere
   * else is treated as no file at all, exactly as in the single-file path: not fetched, not shown,
   * and the PIC is told to ask the sender for it. Never fatal, like the single file.
   */
  private async attachmentSet(message: ForwardMessage): Promise<AttachmentResult> {
    const attachments = (message.attachments ?? []).filter((attachment) => attachment.type && attachment.type !== 'text');
    const perFile = this.attachmentLimit();
    let room = GMAIL_MESSAGE_MAX_BYTES - EMAIL_BODY_RESERVE_BYTES;
    const files: ForwardFile[] = [];
    const lines: AttachmentLine[] = [];

    for (const [index, attachment] of attachments.entries()) {
      const source = attachment.media_url?.trim();
      const allowed = Boolean(source && (allowedMediaUrl(source) || this.gmailFile(source)));
      // Name and kind, so a linked file still says what it is: "v2.mp4 (video, tidak muat di email: …)".
      // A link off the allowlist lends it nothing, not even the last segment of its path.
      const label = attachment.filename?.trim() || (allowed && urlFilename(source!)) || attachment.mime_type?.trim() || attachment.type || 'lampiran';
      const kind = FILE_KIND[attachment.type ?? ''] ?? 'berkas';
      if (!source || !allowed) {
        // Never fetched and never shown: the same "no file at all" as the single-file path.
        if (source) logEvent(this.logger, 'warn', 'media_host_not_allowed', { inbound_message_id: message.inbound_message_id, host: mediaHost(source) });
        lines.push({ label, kind, status: UNAVAILABLE, link: null });
        continue;
      }
      const fits = Math.min(perFile, rawBytesFitting(room));
      if (index >= MAX_FORWARD_ATTACHMENTS || fits <= 0) {
        lines.push(this.linked(label, kind, 'tidak muat di email', source));
        continue;
      }
      const download = await this.fetchFile(source, { limit: fits, timeoutMs: ATTACHMENT_DOWNLOAD_TIMEOUT_MS });
      if (!download.ok) {
        if (download.reason === 'not_allowed') {
          // A redirect off the allowlist: as good as no file, and nothing of it goes in the email.
          logEvent(this.logger, 'warn', 'media_host_not_allowed', {
            inbound_message_id: message.inbound_message_id, host: mediaHost(source), detail: download.detail,
          });
          lines.push({ label, kind, status: UNAVAILABLE, link: null });
          continue;
        }
        if (download.reason === 'failed') {
          logEvent(this.logger, 'error', 'forward_media_unavailable', { inbound_message_id: message.inbound_message_id, error: download.detail });
        }
        const why = download.reason === 'failed' ? 'gagal disalin'
          : fits < perFile ? 'tidak muat di email' : `lebih dari ${Math.floor(perFile / (1024 * 1024))} MB`;
        lines.push(this.linked(label, kind, why, source));
        continue;
      }
      const contentType = attachment.mime_type?.trim() || download.contentType || 'application/octet-stream';
      const filename = this.filename({ ...attachment, media_url: source }, contentType);
      files.push({ filename, content: download.content, contentType });
      room -= encodedAttachmentBytes(download.content.length);
      lines.push({ label: filename, kind, status: 'terlampir', link: null });
    }

    logEvent(this.logger, 'info', 'forward_attachments', {
      inbound_message_id: message.inbound_message_id, attached: files.length, linked: lines.filter((line) => line.link).length,
      unavailable: lines.filter((line) => !line.link && line.status !== 'terlampir').length,
    });
    return { files, note: null, lines, earlier: describeFiles(attachments.filter((attachment) => attachment.earlier)) };
  }

  /**
   * An allowlisted file the PIC opens from its link instead. A link only the device gateway opens
   * (it needs DEVICE_TOKEN, which an email must never carry) is no use to them, so they are told to
   * ask; anything off the allowlist never gets this far.
   */
  private linked(label: string, kind: string, why: string, source: string): AttachmentLine {
    const url = allowedMediaUrl(source);
    const link = url && !deviceTokenHosts().has(url.hostname.toLowerCase()) ? url.href : null;
    return { label, kind, status: link ? why : `${why}, minta ulang ke pengirim`, link };
  }

  /** An email's file is read from the customer mailbox; every other file from its link. */
  private fetchFile(source: string, options: { limit: number; timeoutMs: number }): Promise<MediaDownload> {
    return this.gmailFile(source) ? this.gmail!.file(source, options.limit) : downloadMedia(source, options);
  }

  private gmailFile(source: string): boolean {
    return Boolean(this.gmail && parseGmailFileUrl(source));
  }

  private label(attachment: ForwardAttachment): string {
    return [attachment.filename, attachment.mime_type].filter(Boolean).join(', ') || attachment.type || 'lampiran';
  }

  private tooLarge(label: string, limit: number): string {
    return `${label} lebih dari ${Math.floor(limit / (1024 * 1024))} MB, tidak bisa dilampirkan; minta ulang ke pengirim`;
  }

  private attachmentLimit(): number {
    const configured = Number(process.env.FORWARD_ATTACHMENT_MAX_BYTES);
    // Lowers the ceiling, never raises it: past 18 MB Gmail refuses the whole forward.
    return Number.isFinite(configured) && configured > 0 ? Math.min(configured, DEFAULT_ATTACHMENT_MAX_BYTES) : DEFAULT_ATTACHMENT_MAX_BYTES;
  }

  /** A name the PIC's mail client can open: sanitised, and with an extension when the URL had none. */
  private filename(attachment: ForwardAttachment, contentType: string): string {
    const raw = attachment.filename?.trim() || urlFilename(attachment.media_url!);
    const safe = raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(-120) || attachment.type || 'lampiran';
    const extension = EXTENSION_BY_MIME[contentType.split(';')[0]!.trim().toLowerCase()];
    return extension && !/\.[A-Za-z0-9]{2,5}$/.test(safe) ? `${safe}.${extension}` : safe;
  }

  // --- helpers -----------------------------------------------------------------------------

  private displayNumber(waNumber: string): string {
    return displayNumber(waNumber) ?? waNumber;
  }

  private truncate(text: string): string {
    const value = text ?? '';
    return value.length > MAX_FORWARDED_TEXT ? `${value.slice(0, MAX_FORWARDED_TEXT)}… (dipotong)` : value;
  }
}

/** A media link on an allowlisted https host (the hosts downloadMedia fetches from), else null. */
function allowedMediaUrl(source: string): URL | null {
  try {
    const url = new URL(source);
    return url.protocol === 'https:' && mediaAllowedHosts().has(url.hostname.toLowerCase().replace(/\.$/, '')) ? url : null;
  } catch {
    return null;
  }
}

/** The last path segment of a media link, decoded when it can be. */
function urlFilename(url: string): string {
  const segment = url.split(/[?#]/)[0]!.split('/').pop() ?? '';
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}
