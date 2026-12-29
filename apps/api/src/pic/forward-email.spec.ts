import { describe, expect, it, vi } from 'vitest';
import { answerByEmailLink, forwardTopic, readSummary } from './forward-email';
import { PicForwardingService, type ForwardMessage } from './pic-forwarding.service';

const CHECKLIST = [
  'Ringkasan kebutuhan (2/4 terisi, pembeli berhenti membalas)',
  '- Pembeli meminta: penawaran harga', '- Produk: pintu kamar: jati', '- Jumlah: 120 unit', '- Material: belum disebutkan', '- Lokasi: belum disebutkan',
  'Pesan sebelumnya:', '"Butuh pintu hotel"', '"120 unit', 'untuk Bali"',
  'Pelanggan mencari pintu hotel.',
].join('\n');

describe('readSummary', () => {
  it('takes the checklist apart: answers, what is missing, why it ended, and the note', () => {
    expect(readSummary(`URGENT: belum ada yang menghubungi.\n${CHECKLIST}`)).toEqual({
      title: 'Kebutuhan pelanggan', ended: 'pembeli berhenti membalas', urgent: 'belum ada yang menghubungi.',
      fields: [['Pembeli meminta', 'penawaran harga'], ['Produk', 'pintu kamar: jati'], ['Jumlah', '120 unit']],
      missing: ['Material', 'Lokasi'], said: ['Butuh pintu hotel', '120 unit\nuntuk Bali'], notes: ['Pelanggan mencari pintu hotel.'],
    });
  });

  it('keeps every line it does not recognise', () => {
    const text = 'Catatan bebas\n- Harga: 5 juta\nPesan sebelumnya:\n"tanpa penutup';
    expect(readSummary(text)).toMatchObject({ title: null, fields: [], said: [], notes: text.split('\n') });
    expect(readSummary(`Ringkasan informasi (lengkap)\nPesan sebelumnya:\n"tanpa penutup`).notes).toEqual(['Pesan sebelumnya:', '"tanpa penutup']);
    expect(readSummary(null).notes).toEqual([]);
  });
});

it('answers an email in the customer\'s own subject', () => {
  expect(answerByEmailLink('a@b.test', 'info@c.test', 'Fwd: Engsel & rel')).toBe('mailto:a%40b.test?cc=info%40c.test&subject=Re%3A%20Engsel%20%26%20rel');
  expect(answerByEmailLink('a@b.test', null, null)).toBe('mailto:a%40b.test');
});

it('names what it is about: the email subject, or the product and quantity', () => {
  const sales = 'Ringkasan kebutuhan (2/7 terisi, lengkap)\n- Produk yang dibutuhkan: pintu kamar\n  hotel\n- Jumlah: 120 unit';
  expect(forwardTopic(false, null, sales)).toBe('Pintu kamar');
  expect(forwardTopic(false, null, sales.replace('\n  hotel', ' hotel'))).toBe('Pintu kamar hotel, 120 unit');
  expect(forwardTopic(true, 'RE: Fwd: Penawaran  engsel', sales)).toBe('Penawaran engsel');
  expect(forwardTopic(false, null, 'Ringkasan kebutuhan (1/7 terisi, lengkap)\n- Produk yang dibutuhkan: belum disebutkan\n- Jumlah: 5')).toBeNull();
  expect(forwardTopic(false, null, 'Produk: pintu')).toBeNull();
  expect(forwardTopic(true, null, null)).toBeNull();
  expect(forwardTopic(true, 'x'.repeat(200), null)).toHaveLength(80);
});

describe('the conversation in a forward', () => {
  const row = (direction: string, text: string, patch: object = {}) => ({
    direction, text, type: 'text', filename: null, author: null, subject: null, created_at: '2026-12-29T03:00:00Z', category: null, routing_key: null, flags: null, ...patch,
  });
  const forward = async (rows: object[], patch: Partial<ForwardMessage> = {}, options: { confidential?: string[]; earlier?: boolean; topic?: string } = {}) => {
    const send = vi.fn(async (mail: { message_id: string; text: string; html: string; subject: string }) => ({ message_id: mail.message_id, response_code: 250 }));
    const query = async (sql: string) => {
      const found = sql.includes('m.direction, m.content') ? rows : sql.includes('JOIN delivery_attempts da') && options.earlier ? [{ gateway_message_id: '<old@x.test>', topic: options.topic ?? null }] : [];
      return { rows: found, rowCount: found.length };
    };
    await new PicForwardingService(
      { send, endpoint: () => 'smtp', messageIdDomain: () => 'x.test' } as never, { query } as never,
      { isConfidential: async (category: string) => (options.confidential ?? []).includes(category) } as never, { current: () => ({ cc: [], bcc: [] }) } as never,
    ).forwardContent(
      { id: 'p', category: 'SALES', routing_key: 'SALES', name: 'Sales PIC', wa_number: '628000000001', email: 'pic@x.test', priority: 1, active: true, source: 'database' } as never,
      { inbound_message_id: 'm', conversation_id: 'c', category: 'SALES', text: 'di gudang 2', summary: CHECKLIST, ...patch }, { wa_number: '628000000101', name: 'Budi Contoh' });
    return send.mock.calls[0]![0];
  };
  const talk = [row('INBOUND', 'Butuh pintu hotel'), row('OUTBOUND', 'Berapa unit?'), row('OUTBOUND', 'Saya bantu', { author: { kind: 'agent', name: 'Rina' } }), row('INBOUND', 'di gudang 2')];

  it('shows it in order, with who wrote what, and the newest message once', async () => {
    const mail = await forward(talk);
    expect(mail.text).toMatch(/PERCAKAPAN\nBudi Contoh \(29 Des 2026.*WIB\):\nButuh pintu hotel\n\nITG-Assistant .*:\nBerapa unit\?\n\nRina .*:\nSaya bantu\n\nBudi Contoh .*:\ndi gudang 2/);
    expect(mail.text.match(/di gudang 2/g)).toHaveLength(1);
    expect(mail.text).toContain('Belum disebutkan: Material, Lokasi');
    expect(mail.html.match(/di gudang 2/g)).toHaveLength(1);
  });

  it('sends only what is new once the PIC has the conversation', async () => {
    const mail = await forward(talk, {}, { earlier: true });
    expect(mail.text).toContain('Pesan lanjutan dari Budi Contoh');
    expect(mail.text).toContain('ISI PESAN\ndi gudang 2');
    expect(mail.text).not.toMatch(/PERCAKAPAN|Berapa unit/);
  });

  it('puts the topic in the subject, keeps the first one\'s for the whole conversation, and names nothing confidential', async () => {
    expect((await forward(talk)).subject).toBe('[SALES] Pintu kamar: jati, 120 unit – Budi Contoh');
    expect((await forward(talk, { summary: 'Mau 150 unit.' }, { earlier: true, topic: 'Pintu, 120 unit' })).subject).toBe('[SALES] Pintu, 120 unit – Budi Contoh');
    expect((await forward(talk, { urgent: true }, { earlier: true, topic: 'Pintu' })).subject).toBe('[URGENT] [SALES] Pintu – Budi Contoh');
    // The first email went out before topics existed: its subject is repeated.
    expect((await forward(talk, {}, { earlier: true })).subject).toBe('[SALES] WhatsApp dari Budi Contoh (628000000101)');
    expect((await forward(talk, {}, { confidential: ['SALES'] })).subject).toBe('[SALES] WhatsApp dari Pelapor 0101');
    expect((await forward(talk, { category: 'HR', routing_key: 'HR_MISCONDUCT' })).subject).toBe('[CONFIDENTIAL] [HR] WhatsApp dari Budi Contoh (628000000101)');
  });

  it('says how many older messages a long conversation leaves out, and keeps the newest', async () => {
    const mail = await forward([...Array.from({ length: 40 }, (_, n) => row('INBOUND', `pesan ${n}`)), row('INBOUND', 'di gudang 2')]);
    expect(mail.text).toContain('11 pesan sebelumnya ada di dashboard.');
    expect(mail.text).toContain('di gudang 2');
  });

  it.each([
    ['a misconduct report', row('INBOUND', 'rahasia', { category: 'HR', routing_key: 'HR_MISCONDUCT', flags: ['misconduct_report'] })],
    ['a question about an employee', row('INBOUND', 'rahasia', { category: 'HR', flags: ['employee_inquiry'] })],
    ['a confidential category', row('INBOUND', 'rahasia', { category: 'INTERNAL_AUDIT' })],
  ])('leaves the conversation out when it also holds %s', async (_name, secret) => {
    const mail = await forward([secret, ...talk], { summary: null }, { confidential: ['INTERNAL_AUDIT'] });
    expect(`${mail.text}${mail.html}`).not.toMatch(/rahasia|Berapa unit/);
    expect(mail.text).toContain('ISI PESAN\ndi gudang 2');
  });

  it('hides the sender everywhere in a confidential category', async () => {
    const mail = await forward([
      row('INBOUND', 'Saya Budi Contoh, 0800-0000-101'), row('OUTBOUND', 'Halo Budi, siapa yang dilaporkan?'), row('INBOUND', 'di gudang 2'),
    ], { summary: 'Budi Contoh melapor.' }, { confidential: ['SALES'] });
    expect(`${mail.subject}${mail.text}${mail.html}`).not.toMatch(/Budi|0000-101|628000000101/);
    expect(mail.text).toContain('siapa yang dilaporkan?');
  });

  it('gives the subject of an email its own line and leaves it out of the text', async () => {
    const mail = await forward([row('INBOUND', 'Subject: Penawaran engsel\n\nKami pabrik engsel', { subject: 'Penawaran engsel' })], { text: 'Subject: Penawaran engsel\n\nKami pabrik engsel', summary: null });
    expect(mail.text).toContain('Subjek: Penawaran engsel');
    expect(mail.text).not.toContain('Subject:');
    expect(mail.text.match(/Kami pabrik engsel/g)).toHaveLength(1);
  });
});
