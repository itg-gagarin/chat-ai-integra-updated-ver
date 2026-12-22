import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BulkExportSchema, BulkExportService } from './bulk-export.service';

/**
 * Bulk export against a real Postgres with migration 033 applied. Every test runs in a transaction
 * that is rolled back; the month is far in the past, so no other row falls in it.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/channels
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;
const march = (patch: Record<string, unknown> = {}) => BulkExportSchema.parse({ date_from: '2018-03-01', date_to: '2018-03-31', ...patch });

describe('BulkExportSchema', () => {
  it('refuses dates that do not exist and a period that runs backwards', () => {
    expect(BulkExportSchema.safeParse({ date_from: '2026-02-30', date_to: '2026-03-01' }).success).toBe(false);
    expect(BulkExportSchema.safeParse({ date_from: '2026-03-02', date_to: '2026-03-01' }).success).toBe(false);
    expect(march()).toMatchObject({ categories: [], include_confidential: false });
  });
});

describe.skipIf(!DATABASE_URL)('bulk export in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let service: BulkExportService;
  let owner: { id: string; email: string };
  let other: { id: string; email: string };

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    const query = (text: string, values: unknown[] = []) => client.query(text, values);
    service = new BulkExportService({ query, transaction: (work: (c: unknown) => Promise<unknown>) => work({ query }) } as never);
    const admin = async (email: string) => ({ id: (await client.query<{ id: string }>(
      `INSERT INTO admin_users(email, display_name, password_hash, role) VALUES ($1, 'Export', 'x', 'SUPER_ADMIN') RETURNING id`, [email])).rows[0]!.id, email });
    owner = await admin(`export-${randomUUID()}@example.test`);
    other = await admin(`export-${randomUUID()}@example.test`);
  });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); });

  const conversation = async (at: string, category: string, text: string, flags: string[] = []) => {
    const chatbot = (await client.query<{ id: string }>(`INSERT INTO chatbots(code, name) VALUES ('INTEGRA_DEFAULT', 'x') ON CONFLICT (code) DO UPDATE SET code = EXCLUDED.code RETURNING id`)).rows[0]!.id;
    const contact = (await client.query<{ id: string }>(
      `INSERT INTO contacts(channel, external_id, display_name) VALUES ('whatsapp', $1, 'Bu Ekspor') RETURNING id`, [`62877${Math.floor(Math.random() * 1e9)}`])).rows[0]!.id;
    const id = (await client.query<{ id: string }>(
      `INSERT INTO conversations(chatbot_id, contact_id, channel, external_session_id, status, conversation_state, started_at, last_message_at)
       VALUES ($1, $2, 'whatsapp', 's1', 'CLOSED', '{}', $3, $3) RETURNING id`, [chatbot, contact, at])).rows[0]!.id;
    const message = randomUUID();
    await client.query(
      `INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content, created_at, external_message_id)
       VALUES ($1::uuid, $2, 'whatsapp', 'INBOUND', 'USER', 'text', $3, $4, $5)`, [message, id, JSON.stringify({ type: 'text', text }), at, `m-${message}`]);
    await client.query(
      `INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, confidence, language, needs_manual_review, auto_reply_status, forward_status, routing_key, summary, flags)
       VALUES ($1, $2, $3, 'high', 'id', false, 'SKIPPED', 'SKIPPED', $3, 'x', $4)`, [id, message, category, flags]);
    return id;
  };

  it('takes whole Jakarta days, one category or all, and leaves confidential conversations out unless asked', async () => {
    // 28 Feb in UTC, 1 March in Jakarta; and 31 March in UTC, 1 April in Jakarta.
    await conversation('2018-02-28T17:30:00Z', 'SALES', 'first');
    await conversation('2018-03-31T17:30:00Z', 'SALES', 'april');
    await conversation('2018-03-10T03:00:00Z', 'HR', 'cuti');
    await conversation('2018-03-11T03:00:00Z', 'HR', 'laporan', ['misconduct_report']);

    expect(await service.preview(march())).toMatchObject({ conversations: 2, messages: 2, confidential_left_out: 1, too_large: false });
    expect(await service.preview(march({ include_confidential: true }))).toMatchObject({ conversations: 3, messages: 3, confidential_left_out: 0 });
    expect(await service.preview(march({ categories: ['HR'] }))).toMatchObject({ conversations: 1, confidential_left_out: 1 });

    await client.query(`UPDATE message_categories SET confidential = true WHERE code = 'HR'`);
    expect(await service.preview(march())).toMatchObject({ conversations: 1, confidential_left_out: 2 });
    await expect(service.start(march({ categories: ['HR'] }), owner)).rejects.toThrow(/Only confidential conversations match/);
    await expect(service.start(march({ categories: ['EXIM'] }), owner)).rejects.toThrow(/No conversation started/);
  });

  it('writes both sheets, records every conversation, and gives the file to its owner until it expires', async () => {
    const first = await conversation('2018-03-05T03:00:00Z', 'SALES', '=HYPERLINK("http://evil","klik")');
    const second = await conversation('2018-03-06T03:00:00Z', 'SUPPLIER', 'Penawaran');
    const started = await service.start(march(), owner);
    expect(started).toMatchObject({ status: 'queued', conversations_total: 2, downloadable: false, date_from: '2018-03-01' });
    expect(started).not.toHaveProperty('admin_id');
    await service.whenIdle();

    const mine = (await service.list(owner)).find((row) => row.id === started.id)!;
    expect(mine).toMatchObject({ status: 'done', conversations_done: 2, message_count: 2, downloadable: true, error: null });
    expect((await service.list(other)).find((row) => row.id === started.id)).toMatchObject({ status: 'done', downloadable: false });
    await expect(service.file(started.id, other)).rejects.toThrow(/Only the person who asked/);

    const file = await service.file(started.id, owner);
    expect(file.filename).toBe('percakapan_2018-03-01_2018-03-31.xlsx');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file.buffer as never);
    const overview = book.getWorksheet('Percakapan')!;
    expect([overview.getCell('A2').value, overview.getCell('A3').value]).toEqual([first, second]);
    expect(overview.getCell('B2').value).toBe('2018-03-05 10:00:00');
    expect([overview.getCell('G2').value, overview.getCell('G3').value]).toEqual(['SALES', 'SUPPLIER']);
    const sheet = book.getWorksheet('Pesan')!;
    expect(sheet.rowCount).toBe(3);
    expect(sheet.getCell('A2').value).toBe(first);
    // A message that starts with "=" stays text.
    expect(sheet.getCell('F2').value).toBe('=HYPERLINK("http://evil","klik")');

    const audit = await client.query(`SELECT conversation_id FROM conversation_exports WHERE bulk_export_id = $1`, [started.id]);
    expect(audit.rows.map((row) => row.conversation_id).sort()).toEqual([first, second].sort());
    expect((await service.list(owner)).find((row) => row.id === started.id)).toMatchObject({ download_count: 1 });

    await client.query(`UPDATE bulk_exports SET expires_at = now() - interval '1 minute' WHERE id = $1`, [started.id]);
    // Past its time it cannot be downloaded, whether or not the worker has cleaned it up yet.
    expect((await service.list(owner)).find((row) => row.id === started.id)).toMatchObject({ status: 'expired', downloadable: false });
    await expect(service.file(started.id, owner)).rejects.toThrow(/has expired/);
    await service.expire();
    expect((await client.query(`SELECT status, file FROM bulk_exports WHERE id = $1`, [started.id])).rows[0]).toEqual({ status: 'expired', file: null });
  });

  it('marks an export the process lost as interrupted', async () => {
    const id = (await client.query<{ id: string }>(
      `INSERT INTO bulk_exports(status, admin_id, admin_email, date_from, date_to) VALUES ('running', $1, 'x', '2018-03-01', '2018-03-02') RETURNING id`, [owner.id])).rows[0]!.id;
    await service.onApplicationBootstrap();
    expect((await service.list(owner)).find((row) => row.id === id)).toMatchObject({ status: 'interrupted' });
  });
});
