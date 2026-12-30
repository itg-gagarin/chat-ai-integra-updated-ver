import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { conversationCategoryJoins } from '../reporting/conversation-category.sql';
import { hiddenContact, identityScrubber, namelessGreeting, scrubDeep } from './hidden-identity';
import { displayNumber, isEmailContact } from './wa-number-mask';
import { DatabaseService } from '../database/database.service';
import { BUYER_REQUEST_LABEL, HANDOVER_LABEL, SALES, SalesIntakeService, handoverLabel, intakeCategory, type BuyerRequest, type IntakeHandoverReason } from '../intake/sales-intake.service';
import { authorOf, safeContent } from './conversation-history.service';

/** Times are written as the business reads them, in Indonesia's time, not the server's UTC. */
const EXPORT_TIMEZONE = 'Asia/Jakarta';
/** Far beyond any real WhatsApp conversation; a guard against building a file nobody can open. */
const MAX_EXPORTED_MESSAGES = 10_000;

export const STATUS_LABEL: Record<string, string> = {
  AI_ACTIVE: 'Aktif',
  INTAKE: 'Mengumpulkan kebutuhan',
  HANDED_OVER: 'Dipegang PIC',
  CONTACT_SENT: 'Kontak PIC terkirim',
  TAKEN_OVER: 'Diambil alih admin',
  CLOSED: 'Ditutup',
};
const LANGUAGE_LABEL: Record<string, string> = { id: 'Indonesia', en: 'Inggris', zh: 'Mandarin' };
export const FLAG_LABEL: Record<string, string> = {
  legal_threat_or_abuse: 'ancaman hukum / kasar',
  repeated_chasing: 'menagih berulang',
  money_dispute: 'sengketa pembayaran',
  human_requested: 'minta bicara dengan staf',
  employee_inquiry: 'menanyakan karyawan',
  misconduct_report: 'laporan pelanggaran',
};

export interface ExportActor { id: string | null; email: string }

export interface ConversationExport { filename: string; buffer: Buffer; message_count: number }

interface ConversationRow {
  id: string; status: string; started_at: Date | string; last_message_at: Date | string;
  conversation_summary: string | null; display_name: string | null; external_id: string | null;
  confidential?: boolean;
  conversation_state: {
    intake?: { category?: string; scope?: string; fields?: Record<string, string>; handover_reason?: string | null; buyer_request?: string | null } | null;
    matter?: { category?: string; routing_key?: string; pic_name?: string | null; handed_over_at?: string; contact_closed?: boolean } | null;
  } | null;
}

export interface MessageRow {
  id: string; conversation_id?: string; created_at: Date | string; direction: string; role: string; message_type: string; content: unknown;
  processed_in_message_id: string | null; delivery_status: string | null;
  category: string | null; label_source: string | null; language: string | null; needs_manual_review: boolean | null;
  is_complaint: boolean | null; flags: string[] | null; routing_key: string | null;
  auto_reply_status: string | null; forward_status: string | null; pic_name: string | null; categorized: boolean;
}

const CONVERSATION_SQL = `
  SELECT c.id, c.status, c.started_at, c.last_message_at, c.conversation_summary, c.conversation_state,
         ct.display_name, ct.external_id,
         EXISTS (SELECT 1 FROM message_categories hidden WHERE hidden.code = labelled.category AND hidden.confidential) AS confidential
  FROM conversations c
  LEFT JOIN contacts ct ON ct.id = c.contact_id
  ${conversationCategoryJoins('c')}
  WHERE c.id = $1`;

// A bot reply is stored under the same key as its delivery, so its send status is a join away.
export const EXPORT_MESSAGES_SELECT = `
  SELECT m.id, m.conversation_id, m.created_at, m.direction, m.role, m.message_type, m.content, m.processed_in_message_id,
         da.status AS delivery_status,
         mc.category, mc.label_source, mc.language, mc.needs_manual_review, mc.is_complaint, mc.flags, mc.routing_key,
         mc.auto_reply_status, mc.forward_status, pic.name AS pic_name, (mc.id IS NOT NULL) AS categorized
  FROM conversation_messages m
  LEFT JOIN message_categorizations mc ON mc.inbound_message_id = m.id AND m.direction = 'INBOUND'
  LEFT JOIN pic_contacts pic ON pic.id = mc.pic_id
  LEFT JOIN delivery_attempts da ON m.direction = 'OUTBOUND' AND da.idempotency_key = m.external_message_id AND da.kind = 'AUTO_REPLY'`;
const MESSAGES_SQL = `${EXPORT_MESSAGES_SELECT}
  WHERE m.conversation_id = $1
  ORDER BY m.created_at ASC, m.id ASC
  LIMIT $2`;

/**
 * One conversation as an Excel workbook: a summary sheet and every message in full.
 *
 * Unlike the dashboard, the file carries the customer's full number and the whole chat (decided
 * 2026-10-19), because it is meant to be worked with outside this system. That is also why every
 * export is recorded with the admin who made it. Customer text goes into plain string cells, which
 * Excel never evaluates, so a message that happens to start with "=" stays a message.
 */
@Injectable()
export class ConversationExportService {
  private readonly logger = new Logger(ConversationExportService.name);

  constructor(
    private readonly database: DatabaseService,
    @Optional() private readonly intake?: SalesIntakeService,
  ) {}

  async export(conversationId: string, actor: ExportActor, now = new Date()): Promise<ConversationExport> {
    const stored = (await this.database.query<ConversationRow>(CONVERSATION_SQL, [conversationId])).rows[0];
    if (!stored) throw new NotFoundException(`Conversation ${conversationId} not found`);
    const rows = (await this.database.query<MessageRow>(MESSAGES_SQL, [conversationId, MAX_EXPORTED_MESSAGES])).rows;
    const conversation = stored.confidential ? { ...scrubDeep(stored, identityScrubber(stored)), ...hiddenContact(stored) } : stored;
    const messages = stored.confidential ? hiddenMessages(rows, stored) : rows;

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Integra AI';
    workbook.created = now;
    this.summarySheet(workbook, conversation, messages, actor, now);
    this.messagesSheet(workbook, messages);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

    await this.database.query(
      `INSERT INTO conversation_exports(conversation_id, admin_id, admin_email, message_count) VALUES ($1, $2, $3, $4)`,
      [conversationId, actor.id, actor.email, messages.length],
    );
    this.logger.log(JSON.stringify({ event: 'conversation_exported', conversation_id: conversationId, admin: actor.email, messages: messages.length }));

    return { filename: this.filename(conversation, now), buffer, message_count: messages.length };
  }

  private summarySheet(workbook: ExcelJS.Workbook, conversation: ConversationRow, messages: MessageRow[], actor: ExportActor, now: Date) {
    const sheet = workbook.addWorksheet('Ringkasan');
    sheet.columns = [{ header: 'Keterangan', key: 'label', width: 32 }, { header: 'Nilai', key: 'value', width: 90 }];
    const matter = conversation.conversation_state?.matter ?? null;
    const intake = conversation.conversation_state?.intake ?? null;
    const categorized = messages.filter((message) => message.categorized);
    const latest = categorized.at(-1) ?? null;
    const flags = [...new Set(categorized.flatMap((message) => message.flags ?? []))];
    const frontend = (process.env.FRONTEND_URL ?? '').replace(/\/+$/, '');

    const rows: Array<[string, string]> = [
      ['ID percakapan', conversation.id],
      ['Link dashboard', frontend ? `${frontend}/conversations/${conversation.id}` : '-'],
      ['Status', STATUS_LABEL[conversation.status] ?? conversation.status],
      ['Mulai (WIB)', exportTime(conversation.started_at)],
      ['Aktivitas terakhir (WIB)', exportTime(conversation.last_message_at)],
      ['Nama pelanggan', conversation.display_name ?? '-'],
      [isEmailContact(conversation.external_id) ? 'Email' : conversation.confidential ? 'Kontak (disembunyikan)' : 'Nomor WhatsApp', displayNumber(conversation.external_id) ?? '-'],
      ['Bahasa', LANGUAGE_LABEL[latest?.language ?? ''] ?? '-'],
      ['Kategori', matter?.category ?? latest?.category ?? '-'],
      ['Desk / produk', matter?.routing_key ?? latest?.routing_key ?? '-'],
      ['PIC', matter?.pic_name ?? latest?.pic_name ?? '-'],
      ['Kontak PIC dikirim', matter?.contact_closed ? 'Ya' : 'Tidak'],
      ['Waktu kontak dikirim (WIB)', matter?.contact_closed && matter.handed_over_at ? exportTime(matter.handed_over_at) : '-'],
      ['Status forward terakhir', latest?.forward_status ?? '-'],
      ...this.intakeRows(intake, conversation.status),
      ['Ringkasan untuk PIC', conversation.conversation_summary ?? '-'],
      ['Perlu tinjauan manual', categorized.some((message) => message.needs_manual_review) ? 'Ya' : 'Tidak'],
      ['Komplain', categorized.some((message) => message.is_complaint) ? 'Ya' : 'Tidak'],
      ['Label peringatan', flags.length ? flags.map((flag) => FLAG_LABEL[flag] ?? flag).join(', ') : '-'],
      ['Jumlah pesan pelanggan', String(messages.filter((message) => message.direction === 'INBOUND').length)],
      ['Jumlah balasan bot', String(messages.filter((message) => message.direction === 'OUTBOUND' && !agentName(message.content)).length)],
      ['Jumlah balasan staf', String(messages.filter((message) => message.direction === 'OUTBOUND' && agentName(message.content)).length)],
      ['Diekspor (WIB)', exportTime(now)],
      ['Diekspor oleh', actor.email],
    ];
    for (const [label, value] of rows) sheet.addRow({ label, value });
    styleHeader(sheet);
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.getColumn('label').font = { bold: true };
    sheet.getColumn('value').alignment = { wrapText: true, vertical: 'top' };
  }

  private intakeRows(intake: NonNullable<ConversationRow['conversation_state']>['intake'], status: string): Array<[string, string]> {
    if (!intake) return [['Intake Sales', '-']];
    const scope = intake.scope === 'full' ? 'full' : 'short';
    const stored = intake.fields ?? {};
    const category = intakeCategory(intake);
    const policyFields = this.intake?.fieldsFor(scope, category) ?? [];
    // Fields the policy no longer asks for (MOQ, before 2026-10-16) are still shown when a
    // conversation answered them: the file is a record of what was said, not of today's checklist.
    const known = new Set(policyFields.map((field) => field.key));
    const extra = Object.keys(stored).filter((key) => !known.has(key) && stored[key]?.trim());
    const reason = intake.handover_reason
      ? (intake.handover_reason in HANDOVER_LABEL ? handoverLabel(intake.handover_reason as IntakeHandoverReason, category) : intake.handover_reason)
      : status === 'INTAKE' ? 'masih berjalan' : '-';
    return [
      ['Checklist intake', category !== SALES ? category : scope === 'full' ? 'Ekspor (lengkap)' : 'Lokal (pendek)'],
      ...policyFields.map((field): [string, string] => [field.label, stored[field.key]?.trim() || 'belum disebutkan']),
      ...extra.map((key): [string, string] => [key, stored[key]!.trim()]),
      ['Alasan intake berakhir', reason],
      ['Pembeli meminta', intake.buyer_request ? BUYER_REQUEST_LABEL[intake.buyer_request as BuyerRequest] ?? intake.buyer_request : '-'],
    ];
  }

  private messagesSheet(workbook: ExcelJS.Workbook, messages: MessageRow[]) {
    const sheet = workbook.addWorksheet('Pesan');
    sheet.columns = MESSAGE_COLUMNS;
    for (const cells of messageRows(messages)) sheet.addRow(cells);
    styleHeader(sheet);
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.getColumn('text').alignment = { wrapText: true, vertical: 'top' };
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columnCount } };
  }

  private filename(conversation: ConversationRow, now: Date): string {
    const who = (conversation.display_name || displayNumber(conversation.external_id) || 'pelanggan')
      .normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'pelanggan';
    return `percakapan_${who}_${exportTime(now).slice(0, 10)}.xlsx`;
  }
}

export const MESSAGE_COLUMNS: Array<Partial<ExcelJS.Column>> = [
  { header: 'No', key: 'no', width: 6 },
  { header: 'Waktu (WIB)', key: 'time', width: 20 },
  { header: 'Pengirim', key: 'sender', width: 12 },
  { header: 'Isi pesan', key: 'text', width: 80 },
  { header: 'Tipe', key: 'type', width: 12 },
  { header: 'Kategori', key: 'category', width: 12 },
  { header: 'Sumber label', key: 'label_source', width: 14 },
  { header: 'Status balasan', key: 'reply', width: 15 },
  { header: 'Status forward', key: 'forward', width: 15 },
  { header: 'Status kirim bot', key: 'delivery', width: 16 },
  { header: 'PIC', key: 'pic', width: 20 },
  { header: 'Catatan', key: 'note', width: 36 },
  // Last, so the columns before it keep their letters for anyone who already reads them.
  { header: 'Lampiran', key: 'file', width: 14 },
];

/** The messages of a confidential conversation without its sender's name, number or address. */
export function hiddenMessages(messages: MessageRow[], contact: { display_name: string | null; external_id: string | null }): MessageRow[] {
  const scrub = identityScrubber(contact);
  return messages.map((message) => {
    const { text } = safeContent(message.content, message.message_type);
    const content = typeof message.content === 'object' && message.content ? message.content as Record<string, unknown> : { text: message.content };
    // The link to a file is left as it was stored, or it would no longer open.
    return { ...message, content: {
      ...scrubDeep(content, scrub), media_url: content.media_url, sent: undefined, mail: undefined,
      text: text && scrub(message.direction === 'OUTBOUND' ? namelessGreeting(text) : text),
    } };
  });
}

/** One conversation's messages, oldest first, as the cells of MESSAGE_COLUMNS. */
export function messageRows(messages: MessageRow[]): Array<Record<string, ExcelJS.CellValue>> {
  const position = new Map(messages.map((message, index) => [message.id, index + 1]));
  return messages.map((message, index) => {
    const content = safeContent(message.content, message.message_type);
    const inbound = message.direction === 'INBOUND';
    const detail = [content.filename, content.mime_type].filter(Boolean).join(', ');
    const media = content.type && content.type !== 'text' ? `[${content.type}${detail ? `: ${detail}` : ''}]` : '';
    const mergedInto = inbound && message.processed_in_message_id && message.processed_in_message_id !== message.id
      ? position.get(message.processed_in_message_id) : undefined;
    return {
      no: index + 1,
      time: exportTime(message.created_at),
      sender: inbound ? 'Pelanggan' : agentName(message.content) ?? (message.role === 'ASSISTANT' ? 'Bot' : message.role),
      text: [media, content.text ?? ''].filter(Boolean).join(' '),
      type: content.type ?? message.message_type,
      category: message.category ?? '',
      label_source: message.label_source === 'conversation' ? 'Percakapan' : message.label_source === 'manual' ? 'Manual' : message.label_source === 'recheck' ? 'Dibaca ulang' : message.categorized ? 'Classifier' : '',
      reply: message.auto_reply_status ?? '',
      forward: message.forward_status ?? '',
      delivery: inbound ? '' : message.delivery_status ?? '',
      pic: message.pic_name ?? '',
      note: mergedInto ? `Diproses bersama pesan no. ${mergedInto}`
        : inbound && !message.categorized ? 'Belum diproses' : '',
      // Only a link safeContent cleared: https, allowlisted, opens without a credential.
      file: content.file_link ? { text: 'Open file', hyperlink: content.file_link } : '',
    };
  });
}

/** The header row's look. */
export function styleHeader(sheet: ExcelJS.Worksheet) {
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
}

/** "2026-10-19 13:45:12", in WIB. */
export function exportTime(value: Date | string | null | undefined): string {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : EXPORT_CLOCK.format(date);
}

const EXPORT_CLOCK = new Intl.DateTimeFormat('sv-SE', {
  timeZone: EXPORT_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

/** A reply an admin sent from the dashboard is shown as "Name (agent)", not as the bot. */
function agentName(content: unknown): string | null {
  const author = authorOf(content);
  if (author?.via) return author.via === 'whatsapp' ? 'Staf (dari WhatsApp)' : 'Sistem lain';
  return author ? `${author.name ?? author.email ?? 'Admin'} (agent)` : null;
}
