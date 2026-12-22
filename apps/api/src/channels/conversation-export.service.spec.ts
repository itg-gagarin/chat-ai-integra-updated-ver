import { afterEach, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { ConversationExportService } from './conversation-export.service';

const conversation = (patch: Record<string, unknown> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111', status: 'CONTACT_SENT',
  started_at: '2026-10-19T06:00:00.000Z', last_message_at: '2026-10-19T06:40:00.000Z',
  conversation_summary: 'Ringkasan kebutuhan (5/5 terisi, lengkap)',
  display_name: 'Bu Lulu', external_id: '6283812345678@s.whatsapp.net',
  conversation_state: {
    intake: { scope: 'short', fields: { items: 'meja makan', material: 'kayu jati', moq: '50 set' }, handover_reason: 'complete' },
    matter: { category: 'SALES', routing_key: 'SALES_WOOD_FURNITURE', pic_name: 'Clarence', handed_over_at: '2026-10-19T06:35:00.000Z', contact_closed: true },
  },
  ...patch,
});

const message = (patch: Record<string, unknown>) => ({
  processed_in_message_id: null, delivery_status: null, category: null, label_source: null, language: null,
  needs_manual_review: null, is_complaint: null, flags: null, routing_key: null, auto_reply_status: null,
  forward_status: null, pic_name: null, categorized: false, message_type: 'text', role: 'USER', direction: 'INBOUND', ...patch,
});

const messages = [
  message({ id: 'm1', created_at: '2026-10-19T06:00:00.000Z', content: { type: 'text', text: 'Halo, butuh meja makan' }, processed_in_message_id: 'm2' }),
  message({ id: 'm2', created_at: '2026-10-19T06:00:10.000Z', content: { type: 'text', text: '=HYPERLINK("http://evil","klik")' }, processed_in_message_id: 'm2',
    categorized: true, category: 'SALES', label_source: 'classifier', language: 'id', auto_reply_status: 'SENT', forward_status: 'SENT', pic_name: 'Clarence', flags: ['repeated_chasing'] }),
  message({ id: 'm3', created_at: '2026-10-19T06:00:40.000Z', direction: 'OUTBOUND', role: 'ASSISTANT', content: { type: 'text', text: 'Terima kasih sudah menghubungi Integra Group.' }, delivery_status: 'DELIVERED' }),
  message({ id: 'm4', created_at: '2026-10-19T06:40:00.000Z', content: { type: 'document', mime_type: 'application/pdf', media_url: 'https://secret/file.pdf' }, processed_in_message_id: 'm4',
    categorized: true, category: 'SALES', label_source: 'conversation', auto_reply_status: 'SKIPPED', forward_status: 'SKIPPED' }),
];

const intake = { fieldsFor: vi.fn(() => [
  { key: 'items', label: 'Produk yang dibutuhkan', scope: 'any', questions: {} },
  { key: 'material', label: 'Material', scope: 'any', questions: {} },
  { key: 'quantity', label: 'Jumlah', scope: 'short', questions: {} },
]) };

const database = (row: unknown = conversation(), rows: unknown[] = messages) => {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM conversations c')) return { rows: row ? [row] : [] };
    if (sql.includes('FROM conversation_messages m')) return { rows };
    return { rows: [], rowCount: 1 };
  });
  return { query };
};

const read = async (buffer: Buffer) => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const summary = new Map<string, string>();
  workbook.getWorksheet('Ringkasan')!.eachRow((row, index) => { if (index > 1) summary.set(String(row.getCell(1).value), String(row.getCell(2).value)); });
  return { workbook, summary, sheet: workbook.getWorksheet('Pesan')! };
};

describe('ConversationExportService', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('writes the summary with the full number, the matter, the checklist and who exported it', async () => {
    vi.stubEnv('FRONTEND_URL', 'https://orchestrator.example/');
    const db = database();
    const service = new ConversationExportService(db as never, intake as never);
    const file = await service.export('11111111-1111-4111-8111-111111111111', { id: 'admin-1', email: 'admin@integra.local' }, new Date('2026-10-19T07:00:00.000Z'));
    const { summary } = await read(file.buffer);

    expect(summary.get('Nomor WhatsApp')).toBe('6283812345678');
    expect(summary.get('Nama pelanggan')).toBe('Bu Lulu');
    expect(summary.get('Status')).toBe('Kontak PIC terkirim');
    expect(summary.get('Kategori')).toBe('SALES');
    expect(summary.get('PIC')).toBe('Clarence');
    expect(summary.get('Kontak PIC dikirim')).toBe('Ya');
    // Times in WIB, seven hours ahead of the stored UTC.
    expect(summary.get('Waktu kontak dikirim (WIB)')).toBe('2026-10-19 13:35:00');
    expect(summary.get('Produk yang dibutuhkan')).toBe('meja makan');
    expect(summary.get('Jumlah')).toBe('belum disebutkan');
    // A field the checklist no longer asks, still shown because the customer answered it.
    expect(summary.get('moq')).toBe('50 set');
    expect(summary.get('Alasan intake berakhir')).toBe('lengkap');
    expect(summary.get('Label peringatan')).toBe('menagih berulang');
    expect(summary.get('Link dashboard')).toBe('https://orchestrator.example/conversations/11111111-1111-4111-8111-111111111111');
    expect(summary.get('Diekspor oleh')).toBe('admin@integra.local');
    expect(file.filename).toBe('percakapan_Bu-Lulu_2026-10-19.xlsx');
  });

  it('lists every message in full, one row each, without exposing attachment links', async () => {
    const service = new ConversationExportService(database() as never, intake as never);
    const file = await service.export('11111111-1111-4111-8111-111111111111', { id: null, email: 'service-token' });
    const { sheet } = await read(file.buffer);

    expect(file.message_count).toBe(4);
    expect(sheet.rowCount).toBe(5);
    expect(sheet.getRow(2).getCell('D').value).toBe('Halo, butuh meja makan');
    expect(sheet.getRow(2).getCell('L').value).toBe('Diproses bersama pesan no. 2');
    expect(sheet.getRow(4).getCell('C').value).toBe('Bot');
    expect(sheet.getRow(4).getCell('J').value).toBe('DELIVERED');
    expect(sheet.getRow(5).getCell('D').value).toBe('[document: application/pdf]');
    expect(sheet.getRow(5).getCell('G').value).toBe('Percakapan');
    const everything = JSON.stringify(sheet.getSheetValues());
    expect(everything).not.toContain('https://secret');
  });

  it('names the file and links an allowlisted public file as "Open file"', async () => {
    vi.stubEnv('MEDIA_URL_ALLOWED_HOSTS', '');
    vi.stubEnv('WA_GATEWAY_BASE_URL', 'https://chat.api.co.id/api/v1');
    vi.stubEnv('FORWARD_WA_URL', '');
    const rows = [
      message({ id: 'p1', created_at: '2026-10-28T03:00:00.000Z', message_type: 'document', processed_in_message_id: 'p1',
        content: { type: 'document', text: 'Lamaran', filename: 'CV_Budi.pdf', mime_type: 'application/pdf', media_url: 'https://chat.api.co.id/uploads/media/d1.pdf', media_status: 'ok' } }),
      message({ id: 'p2', created_at: '2026-10-28T03:01:00.000Z', message_type: 'image', processed_in_message_id: 'p2',
        content: { type: 'image', media_url: 'https://evil.example.test/x.jpg' } }),
    ];
    const service = new ConversationExportService(database(conversation(), rows) as never, intake as never);
    const { sheet } = await read((await service.export('11111111-1111-4111-8111-111111111111', { id: null, email: 'x' })).buffer);

    expect(sheet.getRow(1).getCell('M').value).toBe('Lampiran');
    expect(sheet.getRow(2).getCell('D').value).toBe('[document: CV_Budi.pdf, application/pdf] Lamaran');
    expect(sheet.getRow(2).getCell('M').value).toMatchObject({ text: 'Open file', hyperlink: 'https://chat.api.co.id/uploads/media/d1.pdf' });
    // A link off the allowlist is neither linked nor written anywhere in the sheet.
    expect([null, '']).toContain(sheet.getRow(3).getCell('M').value);
    expect(JSON.stringify(sheet.getSheetValues())).not.toContain('evil.example.test');
  });

  it('stores customer text as text, never as a formula Excel would run', async () => {
    const service = new ConversationExportService(database() as never, intake as never);
    const { sheet } = await read((await service.export('11111111-1111-4111-8111-111111111111', { id: null, email: 'x' })).buffer);
    const cell = sheet.getRow(3).getCell('D');
    expect(cell.type).toBe(ExcelJS.ValueType.String);
    expect(cell.value).toBe('=HYPERLINK("http://evil","klik")');
  });

  it('records every export against the admin who made it', async () => {
    const db = database();
    await new ConversationExportService(db as never, intake as never).export('11111111-1111-4111-8111-111111111111', { id: 'admin-1', email: 'admin@integra.local' });
    const audit = db.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO conversation_exports'))!;
    expect(audit[1]).toEqual(['11111111-1111-4111-8111-111111111111', 'admin-1', 'admin@integra.local', 4]);
  });

  it('refuses a conversation that does not exist, and records nothing', async () => {
    const db = database(null);
    await expect(new ConversationExportService(db as never).export('11111111-1111-4111-8111-111111111111', { id: null, email: 'x' }))
      .rejects.toThrow(/not found/);
    expect(db.query.mock.calls.some(([sql]) => String(sql).includes('conversation_exports'))).toBe(false);
  });
});
