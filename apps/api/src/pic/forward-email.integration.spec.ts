import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PicForwardingService } from './pic-forwarding.service';

/** The conversation a PIC is sent, read from a real Postgres. Opt-in: TEST_DATABASE_URL. Always rolled back. */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)('the conversation in a forward, from the database', () => {
  let pool: Pool;
  let client: PoolClient;
  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => { client = await pool.connect(); await client.query('BEGIN'); });
  afterEach(async () => { vi.unstubAllEnvs(); await client.query('ROLLBACK'); client.release(); });

  it('leaves out a reply that was never delivered, then sends only the new message', async () => {
    const contact = (await client.query(`INSERT INTO contacts(channel, external_id, display_name) VALUES ('whatsapp', $1, 'Budi Contoh') RETURNING id`, [`62800${Date.now()}`])).rows[0].id;
    const chatbot = (await client.query(`INSERT INTO chatbots(code, name) VALUES ($1, 'Forward') RETURNING id`, [`forward-${randomUUID()}`])).rows[0].id;
    const conversation = (await client.query(`INSERT INTO conversations(chatbot_id, contact_id, channel) VALUES ($1, $2, 'whatsapp') RETURNING id`, [chatbot, contact])).rows[0].id;
    let minute = 0;
    const say = async (direction: 'INBOUND' | 'OUTBOUND', text: string, failed = false) => {
      const key = randomUUID();
      const { id } = (await client.query(
        `INSERT INTO conversation_messages(conversation_id, channel, external_message_id, direction, role, message_type, content, created_at)
         VALUES ($1, 'whatsapp', $2, $3, $4, 'text', $5, '2026-12-29T03:00:00Z'::timestamptz + make_interval(mins => $6)) RETURNING id`,
        [conversation, key, direction, direction === 'INBOUND' ? 'USER' : 'ASSISTANT', JSON.stringify({ type: 'text', text }), minute += 1])).rows[0];
      if (failed) await client.query(`INSERT INTO delivery_attempts(idempotency_key, endpoint, status, kind) VALUES ($1, 'test', 'FAILED', 'AUTO_REPLY')`, [key]);
      return id as string;
    };
    await say('INBOUND', 'Halo, kami butuh pintu kamar untuk hotel');
    await say('OUTBOUND', 'Balasan yang gagal', true);
    await say('OUTBOUND', 'Terima kasih sudah menghubungi Integra Group. Berapa unit yang dibutuhkan, dan dikirim ke mana?');
    const newest = await say('INBOUND', '120 unit, ke Bali');

    vi.stubEnv('FRONTEND_URL', 'https://dashboard.test');
    const send = vi.fn(async (mail: { message_id: string; text: string; html: string; subject: string; in_reply_to?: string | null }) => ({ message_id: mail.message_id, response_code: 250 }));
    const service = new PicForwardingService(
      { send, endpoint: () => 'smtp', messageIdDomain: () => 'x.test' } as never,
      { query: (sql: string, values?: unknown[]) => client.query(sql, values) } as never,
      { isConfidential: async () => false } as never, { current: () => ({ cc: [], bcc: [] }) } as never,
    );
    const pic = { id: randomUUID(), category: 'SALES', routing_key: 'SALES_DOORS', name: 'Sales Pintu', wa_number: '628000000001', email: 'pic@x.test', priority: 1, active: true, source: 'database' } as never;
    const sender = { wa_number: '628000000101', name: 'Budi Contoh' };
    const base = { conversation_id: conversation, category: 'SALES' as const, routing_key: 'SALES_DOORS', routing_label: 'Pintu' };
    await service.forwardContent(pic, {
      ...base, inbound_message_id: newest, text: '120 unit, ke Bali',
      summary: 'Ringkasan kebutuhan (3/4 terisi, batas pertanyaan tercapai)\n- Pembeli meminta: penawaran harga\n- Produk: pintu kamar hotel\n- Jumlah: 120 unit\n- Lokasi: Bali\n- Material: belum disebutkan\nPelanggan membutuhkan 120 pintu kamar untuk proyek hotel di Bali.',
    }, sender);
    const first = send.mock.calls[0]![0];
    expect(first.text).toContain('Halo, kami butuh pintu kamar untuk hotel');
    expect(first.text).toContain('Berapa unit yang dibutuhkan');
    expect(first.text).not.toContain('Balasan yang gagal');

    const later = await say('INBOUND', 'Tolong jadi 150 unit ya');
    await service.forwardContent(pic, { ...base, inbound_message_id: later, text: 'Tolong jadi 150 unit ya', summary: 'Pelanggan mengubah jumlah menjadi 150 unit.' }, sender);
    const second = send.mock.calls[1]![0];
    expect(second.in_reply_to).toBe(first.message_id);
    expect(first.subject).toBe('[SALES] Pintu kamar hotel, 120 unit – Budi Contoh');
    expect(second.subject).toBe(first.subject);
    expect(second.text).toContain('Pesan lanjutan dari Budi Contoh');
    expect(second.text).not.toContain('Berapa unit');
  });
});
