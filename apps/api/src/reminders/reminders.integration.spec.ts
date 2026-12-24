import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PicForwardingService } from '../pic/pic-forwarding.service';
import { conversationFactsCte } from '../reporting/conversation-facts.sql';
import { StaffNumbersService, isStaffNumberSql } from '../settings/staff-numbers.service';
import { EnquiryRemindersService, REMINDERS_KEY } from './enquiry-reminders.service';
import { reminderDay, workingDaysBefore } from './reminder-rules';

describe('working days in Jakarta', () => {
  it('skips weekends and keeps the hour', () => {
    // Monday 28 December 2026, 08:30 WIB.
    const monday = new Date('2026-12-28T01:30:00Z');
    expect(reminderDay(monday)).toBe('2026-12-28');
    expect(workingDaysBefore(monday, 1).toISOString()).toBe('2026-12-25T01:30:00.000Z');
    expect(workingDaysBefore(monday, 2).toISOString()).toBe('2026-12-24T01:30:00.000Z');
    expect(reminderDay(new Date('2026-12-26T03:00:00Z')), 'a Saturday').toBeNull();
    expect(reminderDay(new Date('2026-12-28T00:30:00Z')), '07:30').toBeNull();
    expect(reminderDay(new Date('2026-12-28T09:00:00Z')), '16:00').toBeNull();
  });
});

const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)('reminders and staff numbers in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let service: EnquiryRemindersService;
  const mailer = { send: vi.fn(), messageIdDomain: async () => 'example.test', endpoint: () => 'smtp' };
  const database = {
    query: (text: string, values: unknown[] = []) => client.query(text, values),
    transaction: async <T>(work: (value: unknown) => Promise<T>) => work(client),
  };
  // Far ahead, so other rows of this database are always older than `since`.
  const now = new Date('2036-12-24T02:00:00Z');

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    vi.clearAllMocks();
    mailer.send.mockResolvedValue({ message_id: 'x', response_code: 250 });
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query(`DELETE FROM app_settings WHERE key LIKE 'enquiry_reminders%' OR key = 'staff_numbers'`);
    await client.query(`UPDATE message_categories SET resolvable = code IN ('SALES', 'HR'), confidential = code = 'HR'`);
    service = new EnquiryRemindersService(database as never, mailer as never);
    await service.settings();
    await client.query(`UPDATE app_settings SET value = value || '{"since":"2036-12-01T00:00:00Z"}' WHERE key = $1`, [REMINDERS_KEY]);
  });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); });

  const pic = async (category: string, email: string | null, active = true) => (await client.query<{ id: string }>(
    `INSERT INTO pic_contacts(category, routing_key, name, wa_number, email, active) VALUES ($1, $1, 'Sari', $2, $3, $4) RETURNING id`,
    [category, `62${Math.floor(Math.random() * 1e10)}`, email, active])).rows[0]!.id;
  const enquiry = async (category: string, picId: string, at: string, name = 'Budi') => {
    const chatbot = (await client.query<{ id: string }>(`INSERT INTO chatbots(code, name) VALUES ('INTEGRA_DEFAULT', 'x') ON CONFLICT (code) DO UPDATE SET code = EXCLUDED.code RETURNING id`)).rows[0]!.id;
    const contact = (await client.query<{ id: string }>(`INSERT INTO contacts(channel, external_id, display_name) VALUES ('whatsapp', $1, $2) RETURNING id`, [`6297${Math.floor(Math.random() * 1e8)}@s.whatsapp.net`, name])).rows[0]!.id;
    const id = (await client.query<{ id: string }>(
      `INSERT INTO conversations(chatbot_id, contact_id, channel, external_session_id, status, conversation_state, started_at, last_message_at)
       VALUES ($1, $2, 'whatsapp', 's1', 'CLOSED', '{}', $3, $3) RETURNING id`, [chatbot, contact, at])).rows[0]!.id;
    const message = randomUUID();
    await client.query(`INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content, created_at, external_message_id)
      VALUES ($1::uuid, $2, 'whatsapp', 'INBOUND', 'USER', 'text', '{"type":"text","text":"isi rahasia"}', $3, $4)`, [message, id, at, `r-${message}`]);
    await client.query(`INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, confidence, language, pic_id, forward_status, forwarded_at, routing_key)
      VALUES ($1, $2, $3, 'high', 'id', $4, 'SENT', $5, $3)`, [id, message, category, picId, at]);
    return { id, contact };
  };
  const admin = (email: string, departments: string[]) => client.query(
    `INSERT INTO admin_users(email, display_name, password_hash, role, departments) VALUES ($1, 'Dewi', 'x', 'DEPARTMENT_ADMIN', $2)`, [email, departments]);

  it('sends one mail a person, the PIC first and the department a day later, each enquiry once', async () => {
    const sales = await pic('SALES', 'sales@example.test');
    await admin('head@example.test', ['SALES', 'HR']);
    const old = await enquiry('SALES', sales, '2036-12-22T01:00:00Z');
    await enquiry('SALES', sales, '2036-12-23T01:00:00Z', 'Tono');
    await enquiry('SALES', sales, '2036-12-24T01:00:00Z', 'Baru');
    await enquiry('SUPPLIER', await pic('SUPPLIER', 'buy@example.test'), '2036-12-22T01:00:00Z');
    await client.query('UPDATE conversations SET resolved_at = now() WHERE id = $1', [(await enquiry('SALES', sales, '2036-12-22T01:00:00Z', 'Selesai')).id]);

    expect(await service.run(now)).toEqual({ sent: 2, failed: 0 });
    const [first, second] = mailer.send.mock.calls.map(([mail]) => mail);
    expect(first).toMatchObject({ to: 'sales@example.test', subject: 'Pengingat: 2 percakapan menunggu Anda' });
    expect(first.text).toMatch(/Budi.*Tono/s);
    expect(first.text).not.toMatch(/Baru|Selesai|isi rahasia/);
    expect(second).toMatchObject({ to: 'head@example.test', subject: 'Pengingat: 1 percakapan departemen belum selesai' });
    expect(second.text).toContain('PIC: Sari');

    expect(await service.run(new Date(now.getTime() + 900_000)), 'the same day').toEqual({ sent: 0, failed: 0 });
    mailer.send.mockClear();
    await service.run(new Date('2036-12-25T02:00:00Z'));
    expect(mailer.send.mock.calls.map(([mail]) => mail.text).join()).not.toContain(old.id);
  });

  it('keeps a confidential enquiry with its PIC, without a name, and tries a failed mail again', async () => {
    await admin('head@example.test', ['HR']);
    await enquiry('HR', await pic('HR', 'hr@example.test'), '2036-12-19T01:00:00Z');
    mailer.send.mockRejectedValueOnce(new Error('mail down'));
    expect(await service.run(now)).toEqual({ sent: 0, failed: 1 });
    expect(await service.run(now)).toEqual({ sent: 1, failed: 0 });
    expect(mailer.send).toHaveBeenCalledTimes(2);
    expect(mailer.send.mock.calls[1]![0]).toMatchObject({ to: 'hr@example.test' });
    expect(mailer.send.mock.calls[1]![0].text).toContain('Percakapan rahasia');
    expect(mailer.send.mock.calls[1]![0].text).not.toContain('Budi');
  });

  it('is silent when switched off, and counts what is open by age within the departments', async () => {
    const sales = await pic('SALES', 'sales@example.test');
    await enquiry('SALES', sales, '2036-12-23T20:00:00Z');
    await enquiry('SALES', sales, '2036-12-10T01:00:00Z');
    await service.save({ enabled: false, pic_days: 1, department_days: 2 }, null);
    expect(await service.run(now)).toEqual({ sent: 0, failed: 0 });
    const { departments, since } = await service.open({ all: false, categories: ['SALES'] } as never, now);
    expect(since).toBe('2036-12-01T00:00:00Z');
    expect(departments).toMatchObject([{ category: 'SALES', total: 2, under_1_day: 1, days_1_to_3: 0, over_3_days: 1 }]);
    expect((await service.open({ all: true }, now)).departments.map((row) => row.category)).toEqual(['HR', 'SALES']);
  });

  it('leaves staff numbers out of the reports, the reminders and the forwards, except to HR', async () => {
    const { id, contact } = await enquiry('SALES', await pic('SALES', 'sales@example.test'), '2036-12-10T01:00:00Z');
    const external = (await client.query('SELECT external_id FROM contacts WHERE id = $1', [contact])).rows[0].external_id as string;
    const typed = `0${external.split('@')[0]!.slice(2)}`;
    const staff = new StaffNumbersService(database as never);
    const saved = await staff.save({ numbers: [{ wa_number: typed, note: 'Tester' }, { wa_number: external.split('@')[0]!, note: 'twice' }] }, null);
    expect(saved.numbers).toHaveLength(1);
    const flag = async () => (await client.query('SELECT is_staff FROM contacts WHERE id = $1', [contact])).rows[0].is_staff;
    expect(await flag()).toBe(true);
    expect((await client.query(`SELECT ${isStaffNumberSql('$1::text')} AS yes`, [external])).rows[0].yes).toBe(true);

    expect(await service.run(now)).toEqual({ sent: 0, failed: 0 });
    const facts = () => client.query(`WITH ${conversationFactsCte("'2036-12-01'::timestamptz")} SELECT id FROM facts WHERE id = $1`, [id]);
    expect((await facts()).rows).toHaveLength(0);

    const registry = { resolveChainByKey: async () => [], isConfidential: async () => false };
    const forwarding = new PicForwardingService(mailer as never, database as never, registry as never, {} as never);
    const forward = (category: string, extra = {}) => forwarding.forwardToCategory({ inbound_message_id: randomUUID(), conversation_id: id, category, text: 'x', ...extra } as never, {} as never);
    expect(await forward('SALES')).toMatchObject({ sent: false, withheld: true });
    expect(await forward('HR')).toMatchObject({ unrouted: true });
    expect(await forward('SALES', { by_person: true })).toMatchObject({ unrouted: true });

    await staff.save({ numbers: [] }, null);
    expect(await flag()).toBe(false);
    expect((await facts()).rows).toHaveLength(1);
  });
});
