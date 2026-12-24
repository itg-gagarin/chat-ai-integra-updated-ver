import { Writable } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';
import {
  BadRequestException, ConflictException, ForbiddenException, GoneException, Injectable, Logger, NotFoundException, type OnApplicationBootstrap,
} from '@nestjs/common';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { hiddenContact, identityScrubber } from './hidden-identity';
import { displayNumber } from './wa-number-mask';
import { DatabaseService } from '../database/database.service';
import { runWithContext } from '../observability/request-context';
import { errorText, logEvent } from '../observability/structured-log';
import { conversationCategoryJoins } from '../reporting/conversation-category.sql';
import {
  EXPORT_MESSAGES_SELECT, FLAG_LABEL, MESSAGE_COLUMNS, STATUS_LABEL, exportTime, messageRows, hiddenMessages, styleHeader, type MessageRow,
} from './conversation-export.service';

/**
 * Many conversations in one Excel file (Phase 2, item 11), super admin only.
 *
 * Runs in the API process, in the background of the request that asked for it, like the label
 * evaluation: one at a time, held by a unique index, and marked interrupted if the process restarts.
 * The same process answers customers, so the file is streamed batch by batch and gives the event loop
 * a turn between batches, instead of being built in memory and written in one go.
 *
 * Over a limit the request is refused with the counts. A file that silently misses conversations
 * would be read as complete.
 */
export const BULK_EXPORT_MAX_CONVERSATIONS = 5_000;
export const BULK_EXPORT_MAX_MESSAGES = 50_000;
/** How long the file can be downloaded. The record of the export stays. */
export const BULK_EXPORT_HOURS = 24;
const BATCH = 100;
const HISTORY = 50;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01')
  .refine((value) => { const date = new Date(`${value}T00:00:00Z`); return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value); }, 'This date does not exist');

export const BulkExportSchema = z.object({
  date_from: day,
  date_to: day,
  /** Empty or absent for every category. */
  categories: z.array(z.string().trim().min(1).max(64)).max(100).optional().default([]),
  include_confidential: z.boolean().optional().default(false),
}).strict().refine((value) => value.date_to >= value.date_from, { path: ['date_to'], message: 'The last day is before the first' });
export type BulkExportInput = z.infer<typeof BulkExportSchema>;

export interface BulkExportActor { id: string; email: string }

/**
 * The conversations a request covers: by the day they started in Jakarta and by the one category the
 * list and the reports count them under. Confidential: the category is, or a message in it is a
 * misconduct report.
 */
const PICKED_SQL = `
  SELECT picked.* FROM (
    SELECT c.id, c.started_at, labelled.category,
           (EXISTS (SELECT 1 FROM message_categories mc WHERE mc.code = labelled.category AND mc.confidential)
            OR EXISTS (SELECT 1 FROM message_categorizations f WHERE f.conversation_id = c.id AND 'misconduct_report' = ANY(f.flags))) AS confidential
    FROM conversations c
    ${conversationCategoryJoins('c')}
    WHERE c.started_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Jakarta')
      AND c.started_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Jakarta')
  ) picked
  WHERE ($3::text[] IS NULL OR picked.category = ANY($3::text[]))`;

const COLUMNS = `id, status, admin_id, admin_email, date_from::text, date_to::text, categories, include_confidential, conversations_total,
  conversations_done, message_count, created_at, finished_at, expires_at, file_name, file_size, download_count, last_downloaded_at, error`;

interface ExportRow {
  id: string; status: string; admin_id: string | null; admin_email: string; date_from: string; date_to: string;
  categories: string[] | null; include_confidential: boolean; expires_at: Date | null; file_name: string | null; [key: string]: unknown;
}

interface ConversationRow {
  id: string; status: string; started_at: Date; last_message_at: Date; conversation_summary: string | null;
  display_name: string | null; external_id: string | null; category: string; confidential: boolean;
  matter: { routing_key?: string; pic_name?: string | null } | null;
  routing_key: string | null; pic_name: string | null; complaint: boolean | null; flags: string[] | null; inbound: number; outbound: number;
}

const CONVERSATION_COLUMNS: Array<Partial<ExcelJS.Column>> = [
  { header: 'ID percakapan', key: 'id', width: 38 },
  { header: 'Mulai (WIB)', key: 'started', width: 20 },
  { header: 'Aktivitas terakhir (WIB)', key: 'last', width: 22 },
  { header: 'Status', key: 'status', width: 22 },
  { header: 'Nama pelanggan', key: 'name', width: 24 },
  { header: 'Nomor WhatsApp / email', key: 'number', width: 18 },
  { header: 'Kategori', key: 'category', width: 16 },
  { header: 'Desk / produk', key: 'desk', width: 24 },
  { header: 'PIC', key: 'pic', width: 20 },
  { header: 'Komplain', key: 'complaint', width: 10 },
  { header: 'Label peringatan', key: 'flags', width: 28 },
  { header: 'Jumlah pesan pelanggan', key: 'inbound', width: 14 },
  { header: 'Jumlah balasan', key: 'outbound', width: 14 },
  { header: 'Ringkasan untuk PIC', key: 'summary', width: 60 },
];

@Injectable()
export class BulkExportService implements OnApplicationBootstrap {
  private readonly logger = new Logger(BulkExportService.name);
  private current: Promise<void> | null = null;

  constructor(private readonly database: DatabaseService) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.database.query(
        `UPDATE bulk_exports SET status = 'interrupted', finished_at = now(), error = 'The API restarted while this export was in progress.'
         WHERE status IN ('queued', 'running')`);
      await this.expire();
    } catch (error) {
      logEvent(this.logger, 'warn', 'bulk_export_boot_check_failed', { error: errorText(error) });
    }
  }

  /** Resolves when the export started in this process has finished. For tests. */
  async whenIdle(): Promise<void> { await this.current; }

  /** Every request, newest first: the audit record, whoever asked. */
  async list(actor: BulkExportActor) {
    const rows = (await this.database.query<ExportRow>(`SELECT ${COLUMNS} FROM bulk_exports ORDER BY created_at DESC LIMIT ${HISTORY}`)).rows;
    return rows.map((row) => this.view(row, actor));
  }

  /** What a request would hold, before it is made. */
  async preview(input: BulkExportInput) {
    const row = (await this.database.query<{ conversations: number; messages: number; confidential: number }>(
      `WITH picked AS (${PICKED_SQL})
       SELECT count(*) FILTER (WHERE $4 OR NOT confidential)::int AS conversations,
              count(*) FILTER (WHERE confidential)::int AS confidential,
              COALESCE((SELECT count(*) FROM conversation_messages m JOIN picked p ON p.id = m.conversation_id WHERE $4 OR NOT p.confidential), 0)::int AS messages
       FROM picked`, this.values(input))).rows[0]!;
    return {
      conversations: row.conversations, messages: row.messages,
      confidential_left_out: input.include_confidential ? 0 : row.confidential,
      max_conversations: BULK_EXPORT_MAX_CONVERSATIONS, max_messages: BULK_EXPORT_MAX_MESSAGES,
      too_large: row.conversations > BULK_EXPORT_MAX_CONVERSATIONS || row.messages > BULK_EXPORT_MAX_MESSAGES,
    };
  }

  async start(input: BulkExportInput, actor: BulkExportActor) {
    const size = await this.preview(input);
    if (!size.conversations) {
      throw new BadRequestException(size.confidential_left_out
        ? 'Only confidential conversations match. Include them to export them.' : 'No conversation started in this period with these categories.');
    }
    if (size.too_large) {
      throw new BadRequestException(`This is ${size.conversations} conversations with ${size.messages} messages. One export holds at most ${BULK_EXPORT_MAX_CONVERSATIONS} conversations and ${BULK_EXPORT_MAX_MESSAGES} messages: choose a shorter period or fewer categories.`);
    }
    let row: ExportRow;
    try {
      row = (await this.database.query<ExportRow>(
        `INSERT INTO bulk_exports(admin_id, admin_email, date_from, date_to, categories, include_confidential, conversations_total)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
        [actor.id, actor.email, input.date_from, input.date_to, input.categories.length ? input.categories : null, input.include_confidential, size.conversations],
      )).rows[0]!;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Another export is being made. Wait for it to finish.');
      throw error;
    }
    logEvent(this.logger, 'info', 'bulk_export_started', { bulk_export_id: row.id, admin_id: actor.id, conversations: size.conversations });
    this.current = runWithContext({ correlation_id: `bulk-export-${row.id}` }, () => this.run(row.id, input, actor));
    return this.view(row, actor);
  }

  /** The file, for the person who asked for it and until it expires. Every download is counted. */
  async file(id: string, actor: BulkExportActor): Promise<{ filename: string; buffer: Buffer }> {
    const row = (await this.database.query<{ admin_id: string | null; status: string }>(`SELECT admin_id, status FROM bulk_exports WHERE id = $1`, [id])).rows[0];
    if (!row) throw new NotFoundException('This export does not exist');
    if (row.admin_id !== actor.id) throw new ForbiddenException('Only the person who asked for this export can download it');
    const file = (await this.database.query<{ file: Buffer; file_name: string }>(
      `UPDATE bulk_exports SET download_count = download_count + 1, last_downloaded_at = now()
       WHERE id = $1 AND status = 'done' AND file IS NOT NULL AND expires_at > now() RETURNING file, file_name`, [id])).rows[0];
    if (!file) {
      if (row.status === 'done' || row.status === 'expired') throw new GoneException('This file has expired. Make a new export.');
      throw new ConflictException('This export has no file');
    }
    logEvent(this.logger, 'info', 'bulk_export_downloaded', { bulk_export_id: id, admin_id: actor.id });
    return { filename: file.file_name, buffer: file.file };
  }

  /** Removes the files past their time. The worker asks every hour; a late one cannot be downloaded anyway. */
  async expire(): Promise<{ expired: number }> {
    const result = await this.database.query(`UPDATE bulk_exports SET status = 'expired', file = NULL WHERE status = 'done' AND expires_at <= now()`);
    return { expired: result.rowCount ?? 0 };
  }

  private async run(id: string, input: BulkExportInput, actor: BulkExportActor): Promise<void> {
    try {
      await this.database.query(`UPDATE bulk_exports SET status = 'running' WHERE id = $1`, [id]);
      const ids = (await this.database.query<{ id: string }>(
        `${PICKED_SQL} AND ($4 OR NOT picked.confidential) ORDER BY picked.started_at, picked.id LIMIT ${BULK_EXPORT_MAX_CONVERSATIONS}`, this.values(input))).rows.map((row) => row.id);
      const { buffer, counts } = await this.workbook(id, ids);
      const messages = [...counts.values()].reduce((sum, count) => sum + count, 0);
      await this.database.transaction(async (client) => {
        await client.query(
          `INSERT INTO conversation_exports(conversation_id, admin_id, admin_email, message_count, bulk_export_id)
           SELECT x.id, $1, $2, x.messages, $3 FROM unnest($4::uuid[], $5::int[]) AS x(id, messages)`,
          [actor.id, actor.email, id, ids, ids.map((one) => counts.get(one) ?? 0)]);
        await client.query(
          `UPDATE bulk_exports SET status = 'done', finished_at = now(), expires_at = now() + make_interval(hours => $2), file = $3, file_size = $4,
             file_name = $5, conversations_total = $6, conversations_done = $6, message_count = $7 WHERE id = $1`,
          [id, BULK_EXPORT_HOURS, buffer, buffer.length, `percakapan_${input.date_from}_${input.date_to}.xlsx`, ids.length, messages]);
      });
      logEvent(this.logger, 'info', 'bulk_export_done', { bulk_export_id: id, conversations: ids.length, messages });
    } catch (error) {
      logEvent(this.logger, 'error', 'bulk_export_failed', { bulk_export_id: id, error: errorText(error) });
      await this.database.query(
        `UPDATE bulk_exports SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`,
        [id, 'The file could not be made. Try again, or choose a shorter period.'],
      ).catch((cause: unknown) => logEvent(this.logger, 'error', 'bulk_export_not_marked', { bulk_export_id: id, error: errorText(cause) }));
    }
  }

  private async workbook(id: string, ids: string[]): Promise<{ buffer: Buffer; counts: Map<string, number> }> {
    const chunks: Buffer[] = [];
    const sink = new Writable({ write(chunk: Buffer, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); } });
    const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: sink, useStyles: true, useSharedStrings: false });
    book.creator = 'Integra AI';
    const views: Array<Partial<ExcelJS.WorksheetView>> = [{ state: 'frozen', ySplit: 1 }];
    const counts = new Map<string, number>();
    const names = new Map<string, string>();
    const hidden = new Map<string, ConversationRow>();

    const overview = book.addWorksheet('Percakapan', { views });
    overview.columns = CONVERSATION_COLUMNS;
    styleHeader(overview);
    for (let start = 0; start < ids.length; start += BATCH) {
      for (const stored of await this.conversations(ids.slice(start, start + BATCH))) {
        if (stored.confidential) hidden.set(stored.id, stored);
        const row = stored.confidential
          ? { ...stored, ...hiddenContact(stored), conversation_summary: stored.conversation_summary && identityScrubber(stored)(stored.conversation_summary) } : stored;
        names.set(row.id, row.display_name ?? displayNumber(row.external_id) ?? '-');
        overview.addRow({
          id: row.id, started: exportTime(row.started_at), last: exportTime(row.last_message_at), status: STATUS_LABEL[row.status] ?? row.status,
          name: row.display_name ?? '-', number: displayNumber(row.external_id) ?? '-', category: row.category,
          desk: row.matter?.routing_key ?? row.routing_key ?? '-', pic: row.matter?.pic_name ?? row.pic_name ?? '-',
          complaint: row.complaint ? 'Ya' : 'Tidak', flags: (row.flags ?? []).map((flag) => FLAG_LABEL[flag] ?? flag).join(', ') || '-',
          inbound: row.inbound, outbound: row.outbound, summary: row.conversation_summary ?? '-',
        }).commit();
      }
      await nextTurn();
    }
    overview.commit();

    const sheet = book.addWorksheet('Pesan', { views });
    sheet.columns = [{ header: 'ID percakapan', key: 'conversation', width: 38 }, { header: 'Nama pelanggan', key: 'customer', width: 24 }, ...MESSAGE_COLUMNS];
    styleHeader(sheet);
    for (let start = 0; start < ids.length; start += BATCH) {
      const batch = ids.slice(start, start + BATCH);
      const messages = (await this.database.query<MessageRow>(
        `${EXPORT_MESSAGES_SELECT} WHERE m.conversation_id = ANY($1::uuid[]) ORDER BY m.created_at ASC, m.id ASC`, [batch])).rows;
      const byConversation = new Map<string, MessageRow[]>(batch.map((one) => [one, []]));
      for (const message of messages) byConversation.get(message.conversation_id!)!.push(message);
      for (const [conversation, rows] of byConversation) {
        for (const cells of messageRows(hidden.has(conversation) ? hiddenMessages(rows, hidden.get(conversation)!) : rows)) sheet.addRow({ conversation, customer: names.get(conversation) ?? '-', ...cells }).commit();
        counts.set(conversation, rows.length);
      }
      await this.database.query(`UPDATE bulk_exports SET conversations_done = $2 WHERE id = $1`, [id, start + batch.length]);
      await nextTurn();
    }
    sheet.commit();
    await book.commit();
    return { buffer: Buffer.concat(chunks), counts };
  }

  private async conversations(ids: string[]): Promise<ConversationRow[]> {
    return (await this.database.query<ConversationRow>(
      `SELECT c.id, c.status, c.started_at, c.last_message_at, c.conversation_summary, ct.display_name, ct.external_id,
              labelled.category, EXISTS (SELECT 1 FROM message_categories hidden WHERE hidden.code = labelled.category AND hidden.confidential) AS confidential,
              c.conversation_state->'matter' AS matter, latest.routing_key, latest.pic_name, marks.complaint, marks.flags,
              (SELECT count(*)::int FROM conversation_messages i WHERE i.conversation_id = c.id AND i.direction = 'INBOUND') AS inbound,
              (SELECT count(*)::int FROM conversation_messages o WHERE o.conversation_id = c.id AND o.direction = 'OUTBOUND') AS outbound
       FROM unnest($1::uuid[]) WITH ORDINALITY AS wanted(id, place)
       JOIN conversations c ON c.id = wanted.id
       LEFT JOIN contacts ct ON ct.id = c.contact_id
       ${conversationCategoryJoins('c')}
       LEFT JOIN LATERAL (
         SELECT z.routing_key, pic.name AS pic_name FROM message_categorizations z
         JOIN conversation_messages zm ON zm.id = z.inbound_message_id
         LEFT JOIN pic_contacts pic ON pic.id = z.pic_id
         WHERE z.conversation_id = c.id ORDER BY zm.created_at DESC, zm.id DESC LIMIT 1
       ) latest ON true
       LEFT JOIN LATERAL (
         SELECT bool_or(y.is_complaint) AS complaint,
                (SELECT array_agg(DISTINCT flag) FROM message_categorizations yf, unnest(yf.flags) AS flag WHERE yf.conversation_id = c.id) AS flags
         FROM message_categorizations y WHERE y.conversation_id = c.id
       ) marks ON true
       ORDER BY wanted.place`, [ids])).rows;
  }

  private values(input: BulkExportInput): unknown[] {
    return [input.date_from, input.date_to, input.categories.length ? input.categories : null, input.include_confidential];
  }

  private view(row: ExportRow, actor: BulkExportActor) {
    const { admin_id: owner, ...rest } = row;
    const alive = row.status === 'done' && row.expires_at !== null && new Date(row.expires_at).getTime() > Date.now();
    return { ...rest, status: row.status === 'done' && !alive ? 'expired' : row.status, downloadable: alive && owner === actor.id };
  }
}
