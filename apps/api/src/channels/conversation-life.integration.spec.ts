import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationSessionService } from '../intake/conversation-session.service';
import { SessionWindowsService } from '../settings/session-windows.service';
import { sessionWindows, useSavedWindows } from '../settings/session-windows';
import { ChannelMessageService } from './channel-message.service';
import type { DataScope } from '../auth/departments';
import { ReportingService } from '../reporting/reporting.service';
import { ConversationResolutionService } from './conversation-resolution.service';
import { UNANSWERED_UNCLEAR_SQL, notAnsweredSql } from './reply-recovery';
import { ConversationHistoryService } from './conversation-history.service';

/**
 * Phase 2 items 10 and 16 against a real Postgres: a taken-over conversation closing with its
 * unanswered messages forwarded, and the next conversation starting with the last one as
 * background. The gateway, queue and mailer are mocks. Opt-in: set TEST_DATABASE_URL. Every test
 * runs in a transaction that is rolled back.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;
const PIC = '11111111-1111-4111-8111-111111111111';

describe.skipIf(!DATABASE_URL)('conversation life in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let chatbot: string;
  let contact: string;
  const number = `6298${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`;
  const forwarding = { forwardToCategory: vi.fn() };
  const alerts = { raise: vi.fn() };
  const database = {
    query: (text: string, values: unknown[] = []) => client.query(text, values),
    transaction: async <T>(work: (value: unknown) => Promise<T>) => work(client),
  };
  let sessions: ConversationSessionService;
  let service: ChannelMessageService;

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    vi.clearAllMocks();
    forwarding.forwardToCategory.mockResolvedValue({ sent: true, kind: 'PIC_FORWARD', idempotency_key: 'k', pic: null });
    client = await pool.connect();
    await client.query('BEGIN');
    chatbot = (await client.query<{ id: string }>(`INSERT INTO chatbots(code, name) VALUES ('INTEGRA_DEFAULT', 'x') ON CONFLICT (code) DO UPDATE SET code = EXCLUDED.code RETURNING id`)).rows[0]!.id;
    contact = (await client.query<{ id: string }>(`INSERT INTO contacts(channel, external_id) VALUES ('whatsapp', $1) RETURNING id`, [number])).rows[0]!.id;
    sessions = new ConversationSessionService(database as never);
    const intake = { summary: () => 'Ringkasan intake', fieldLabel: (key: string) => key };
    service = new ChannelMessageService(
      database as never, { send: vi.fn() } as never, { add: vi.fn() } as never, forwarding as never, undefined, sessions, intake as never,
      undefined, undefined, alerts as never,
    );
  });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); useSavedWindows(null); });

  const conversation = async (status: string, state: object, last = '1 hour') => (await client.query<{ id: string }>(
    `INSERT INTO conversations(chatbot_id, contact_id, channel, external_session_id, status, conversation_state, started_at, last_message_at)
     VALUES ($1, $2, 'whatsapp', 's1', $3, $4, now() - $5::interval - interval '1 hour', now() - $5::interval) RETURNING id`,
    [chatbot, contact, status, JSON.stringify(state), last],
  )).rows[0]!.id;
  const message = async (id: string, text: string, ago: string, options: { agent?: boolean; category?: string; flags?: string[]; reason?: string } = {}) => {
    const messageId = randomUUID();
    await client.query(
      `INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content, created_at, external_message_id, processed_in_message_id)
       VALUES ($1::uuid, $2, 'whatsapp', $3, $4, 'text', $5, now() - $6::interval, $7, $8)`,
      [messageId, id, options.agent ? 'OUTBOUND' : 'INBOUND', options.agent ? 'ASSISTANT' : 'USER',
        JSON.stringify({ type: 'text', text, ...(options.agent ? { author: { kind: 'agent', name: 'Sari' } } : {}) }), ago, `t-${messageId}`, options.agent ? null : messageId],
    );
    if (options.category) await client.query(
      `INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, confidence, language, needs_manual_review, auto_reply_status, forward_status, routing_key, flags, others_reason)
       VALUES ($1, $2, $3, 'high', 'id', false, 'SKIPPED', 'SKIPPED', $3, $4, $5)`,
      [id, messageId, options.category, options.flags ?? [], options.reason ?? null],
    );
    return messageId;
  };
  const status = async (id: string) => (await client.query<{ status: string }>('SELECT status FROM conversations WHERE id = $1', [id])).rows[0]!.status;
  const takeover = (hours: number) => ({ by_admin_id: 'a', by_email: 'a@example.test', by_name: 'Sari', at: new Date(Date.now() - hours * 3_600_000).toISOString() });
  const matter = { category: 'SALES', routing_key: 'SALES', pic_id: PIC, pic_name: 'Sari', handed_over_at: new Date().toISOString() };
  const end = (id: string) => (service as unknown as { endTakeover(id: string, hours: number, now: Date): Promise<boolean> }).endTakeover(id, 24, new Date());
  const arrive = (text: string) => service.accept({
    event_type: 'message.received', event_id: randomUUID(), timestamp: new Date().toISOString(),
    data: {
      message_id: `wa-${randomUUID()}`, customer_id: 'c', customer_phone: number, direction: 'inbound', message_type: 'text', content: text,
      channel: 'whatsapp', phone_number_id: 's1', business_phone: '628000000002', raw: { type: 'text' },
    },
  });

  it('closes 24 hours after the last staff message and forwards only what came after it', async () => {
    const id = await conversation('TAKEN_OVER', { takeover: takeover(60), matter });
    await message(id, 'sudah dijawab', '50 hours', { category: 'SALES' });
    await message(id, 'Baik, saya cek', '30 hours', { agent: true });
    const waiting = await message(id, 'Jadi bagaimana?', '2 hours', { category: 'SALES' });
    await message(id, 'Halo?', '1 minute');

    expect(await sessions.expiredTakeovers(24, 500)).toContain(id);
    expect(await sessions.expiredTakeovers(48, 500)).not.toContain(id);
    expect(await end(id)).toBe(true);
    expect(await status(id)).toBe('CLOSED');
    expect(forwarding.forwardToCategory).toHaveBeenCalledOnce();
    expect(forwarding.forwardToCategory.mock.calls[0]![0]).toMatchObject({ inbound_message_id: waiting, preferred_pic_id: PIC, routing_key: 'SALES', text: 'Jadi bagaimana?\nHalo?' });
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ conversation_id: id, reason: 'takeover_unanswered' }));
    expect((await client.query(`SELECT forward_status FROM message_categorizations WHERE inbound_message_id = $1`, [waiting])).rows[0]).toEqual({ forward_status: 'SENT' });
  });

  it('gives a conversation back to the assistant, which does not chase what the person handled', async () => {
    const id = await conversation('TAKEN_OVER', { takeover: takeover(20) }, '10 hours');
    const asked = await message(id, 'Bisa bantu?', '11 hours', { category: 'OTHERS', reason: 'unclear' });
    await client.query(`UPDATE message_categorizations SET forward_status = 'WITHHELD', auto_reply_status = 'FAILED', classified_at = now() - interval '11 hours' WHERE inbound_message_id = $1`, [asked]);
    await message(id, 'Sudah kami bantu', '10 hours', { agent: true });
    const unanswered = async () => (await client.query(`SELECT ${notAnsweredSql('c')} AS open FROM conversations c WHERE id = $1`, [id])).rows[0].open;
    const chased = async () => (await client.query(UNANSWERED_UNCLEAR_SQL, [4, true])).rows.some((row) => row.id === id);

    await expect(service.handBackConversation(id, { id: 'a', email: 'a@example.test', name: 'Sari' })).resolves.toMatchObject({ status: 'AI_ACTIVE' });
    expect([await status(id), await unanswered(), await chased()]).toEqual(['AI_ACTIVE', false, false]);
    expect((await sessions.load(id))).toMatchObject({ status: 'AI_ACTIVE', takeover: null });
    await client.query(`UPDATE conversations SET conversation_state = conversation_state - 'released' WHERE id = $1`, [id]);
    expect([await unanswered(), await chased()]).toEqual([true, true]);
    await expect(service.handBackConversation(id, { id: 'a', email: 'a@example.test', name: 'Sari' })).rejects.toThrow('not taken over');
  });

  it('closes quietly when nobody is waiting, and stays open when the forward fails or staff just wrote', async () => {
    const thanks = await conversation('TAKEN_OVER', { takeover: takeover(60) });
    await message(thanks, 'Baik, saya cek', '30 hours', { agent: true });
    await message(thanks, 'terima kasih', '29 hours', { category: 'OTHERS', reason: 'greeting' });
    expect(await end(thanks)).toBe(true);
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
    expect(alerts.raise).not.toHaveBeenCalled();

    const failing = await conversation('TAKEN_OVER', { takeover: takeover(60) });
    await message(failing, 'Halo?', '2 hours', { category: 'SALES' });
    forwarding.forwardToCategory.mockResolvedValue({ sent: false, kind: 'PIC_FORWARD', idempotency_key: 'k', error: 'smtp' });
    await expect(end(failing)).rejects.toThrow('could not be forwarded');
    expect(await status(failing)).toBe('TAKEN_OVER');

    const answered = await conversation('TAKEN_OVER', { takeover: takeover(60) });
    await message(answered, 'Baik, saya cek', '1 minute', { agent: true });
    expect(await sessions.closeTakenOver(answered, 24)).toBe(false);
  });

  it('starts a new conversation with the last one as background, never out of a report of misconduct', async () => {
    const last = await conversation('CLOSED', { matter, intake: { fields: { items: 'pintu' }, scope: 'short' } }, '5 days');
    await message(last, 'Butuh pintu', '5 days', { category: 'SALES' });
    const out = await arrive('Bagaimana kelanjutannya?') as { conversation_id: string };
    expect(out.conversation_id).not.toBe(last);
    const started = await sessions.load(out.conversation_id);
    expect(started).toMatchObject({ status: 'AI_ACTIVE', intake: null, matter: null, carried: { conversation_id: last, category: 'SALES', pic_id: PIC, fields: { items: 'pintu' } } });

    await client.query(`UPDATE conversations SET status = 'CLOSED' WHERE id = $1`, [out.conversation_id]);
    const report = await conversation('CLOSED', { matter: { ...matter, category: 'HR', routing_key: 'HR' } }, '1 day');
    await message(report, 'x', '1 minute', { category: 'HR', flags: ['misconduct_report'] });
    await client.query(`UPDATE conversations SET last_message_at = now() WHERE id = $1`, [report]);
    await client.query(`UPDATE conversations SET last_message_at = now() - interval '2 days' WHERE id = $1`, [out.conversation_id]);
    const next = await arrive('Halo') as { conversation_id: string };
    expect((await sessions.load(next.conversation_id))!.carried).toBeNull();
  });

  it('names the previous conversation to a caller whose department includes it, and to nobody else', async () => {
    const sales = await conversation('CLOSED', {}, '9 days');
    await message(sales, 'pintu', '9 days', { category: 'SALES' });
    const hr = await conversation('CLOSED', {}, '5 days');
    await message(hr, 'cuti', '5 days', { category: 'HR' });
    const current = await conversation('AI_ACTIVE', {}, '1 hour');
    await message(current, 'pintu lagi', '1 hour', { category: 'SALES' });
    const history = new ConversationHistoryService(database as never);
    expect((await history.detail(current)).previous).toMatchObject({ id: hr, category: 'HR' });
    // A Sales viewer skips over the HR conversation to the Sales one before it.
    expect((await history.detail(current, { all: false, categories: ['SALES'] })).previous).toMatchObject({ id: sales });
    expect((await history.detail(sales)).previous).toBeNull();
  });

  it('shows a confidential category to its own department and super admins only (item 8)', async () => {
    await client.query(`INSERT INTO message_categories(code, label, first_published_at, confidential, resolvable) VALUES ('ITEST_AUDIT', 'Audit', now(), true, true)`);
    const audit = await conversation('CLOSED', {}, '2 days');
    await message(audit, 'laporan', '2 days', { category: 'ITEST_AUDIT' });
    await client.query(`UPDATE conversations SET closed_at = now() WHERE id = $1`, [audit]);
    const current = await conversation('AI_ACTIVE', {}, '1 hour');
    const history = new ConversationHistoryService(database as never);
    const open = { all: true, hide_confidential: true } as const;
    const its = { all: false, categories: ['ITEST_AUDIT'] } as const;
    const ids = async (scope: DataScope) => (await history.list({ scope })).data.map((row) => row.id).filter((id) => id === current || id === audit);

    await expect(history.assertVisible(audit, open)).rejects.toThrow('not found');
    await expect(history.assertVisible(current, open)).resolves.toBeUndefined();
    await expect(history.assertVisible(audit, its)).resolves.toBeUndefined();
    expect(await ids({ all: true })).toEqual([current, audit]);
    // The one not classified yet stays visible to an account without a limit.
    expect(await ids(open)).toEqual([current]);
    expect(await ids(its)).toEqual([audit]);
    expect((await history.detail(current, open)).previous).toBeNull();
    // Nor does it show up as somebody's earlier conversation, or in a search for them.
    expect((await history.detail(current)).previous).toBeNull();
    expect((await history.list({ scope: { all: true }, search: number })).data.map((row) => row.id)).toEqual([current]);

    // Its sender is not named anywhere, until a super admin looks, which is kept.
    const alias = `Pelapor ${number.slice(-4)}`;
    expect((await history.list({ scope: its })).data.find((row) => row.id === audit)).toMatchObject({ display_name: alias, external_id: `••••${number.slice(-4)}`, identity_hidden: true });
    expect((await history.detail(audit, its)).contact).toEqual({ display_name: alias, external_id: `••••${number.slice(-4)}`, hidden: true });
    expect(JSON.stringify(await history.detail(audit, its))).not.toContain(number);
    const actor = { id: (await client.query(`INSERT INTO admin_users(email, display_name, password_hash, role) VALUES ('itest-look@integra.test', 'Look', 'x', 'SUPER_ADMIN') RETURNING id`)).rows[0].id, email: 'itest-look@integra.test' };
    expect(await history.identity(audit, actor)).toMatchObject({ external_id: number, seen_before: [] });
    expect((await history.identity(audit, actor)).seen_before).toMatchObject([{ admin_email: 'itest-look@integra.test' }]);

    // The reports leave it out the same way, and nothing carries out of it.
    const count = async (scope: DataScope) => (await new ReportingService(database as never).summary(30, scope)).categories.find((row) => row.category === 'ITEST_AUDIT');
    expect(await count({ all: true })).toMatchObject({ conversations: 1, closed: 1, resolved: 0 });
    expect(await count(open)).toBeUndefined();
    await client.query(`UPDATE conversations SET status = 'CLOSED' WHERE id = $1`, [current]);
    const next = await arrive('Halo') as { conversation_id: string };
    expect((await sessions.load(next.conversation_id))!.carried).toBeNull();
  });

  it('counts a running checklist under its own category (item 15)', async () => {
    const at = new Date().toISOString();
    const intake = { category: 'SUPPLIER', scope: 'short', fields: { goods: 'engsel' }, asked_turns: 1, started_at: at, updated_at: at };
    const running = await conversation('INTAKE', { intake }, '1 hour');
    await message(running, 'halo', '1 hour', { category: 'OTHERS', reason: 'unclear' });
    const history = new ConversationHistoryService(database as never);
    const ids = async (code: string) => (await history.list({ scope: { all: false, categories: [code] }, search: number })).data.map((row) => row.id);
    expect(await ids('SUPPLIER')).toEqual([running]);
    expect(await ids('SALES')).toEqual([]);
  });

  it('marks a conversation resolved, keeps it apart from closed, and undoes it when the customer writes (item 14)', async () => {
    await client.query(`INSERT INTO message_categories(code, label, first_published_at, resolvable) VALUES ('ITEST_AUDIT', 'Audit', now(), true)`);
    const resolutions = new ConversationResolutionService(database as never);
    const history = new ConversationHistoryService(database as never);
    const actor = { id: 'not-an-admin', name: 'Sari' };
    const sales = await conversation('HANDED_OVER', { matter }, '1 hour');
    await message(sales, 'pintu', '1 hour', { category: 'SALES' });
    await expect(resolutions.resolve(sales, actor)).rejects.toThrow('no Resolved button');
    await expect(resolutions.resolve(randomUUID(), actor)).rejects.toThrow('not found');

    await client.query(`UPDATE message_categories SET resolvable = true WHERE code = 'SALES'`);
    await resolutions.resolve(sales, actor);
    // A second press keeps the first name.
    await resolutions.resolve(sales, { id: null, name: 'Budi' });
    expect(await history.detail(sales)).toMatchObject({ status: 'HANDED_OVER', resolvable: true, resolved: { by_name: 'Sari' }, closed_at: null });

    const again = await arrive('Masih ada masalah') as { conversation_id: string };
    expect(again.conversation_id).toBe(sales);
    expect((await history.detail(sales)).resolved).toBeNull();

    // Closed is stamped by the database, and a closed conversation can still be resolved.
    await client.query(`UPDATE conversations SET status = 'CLOSED' WHERE id = $1`, [sales]);
    await resolutions.resolve(sales, actor);
    const detail = await history.detail(sales);
    expect(detail.closed_at).not.toBeNull();
    expect(detail.resolved).toMatchObject({ by_name: 'Sari' });
    expect(await resolutions.reopen(sales, actor)).toEqual({ id: sales, resolved: null });
  });

  it('takes a conversation out of review without touching its label', async () => {
    const history = new ConversationHistoryService(database as never);
    const id = await conversation('OPEN', {}, '1 hour');
    const first = await message(id, 'ini beda ya', '2 hours', { category: 'OTHERS', reason: 'unclear' });
    await message(id, 'halo', '1 hour');
    const flag = () => client.query('UPDATE message_categorizations SET needs_manual_review = true WHERE inbound_message_id = $1', [first]);
    const waiting = async () => (await history.list({ scope: { all: true }, search: number, review_only: true })).data.length;
    await flag();
    expect(await waiting()).toBe(1);
    const resolutions = new ConversationResolutionService(database as never);
    expect(await resolutions.review(id, { id: 'x' })).toEqual({ id, messages: 1 });
    expect(await resolutions.review(id, { id: 'x' })).toEqual({ id, messages: 0 });
    expect(await waiting()).toBe(0);
    expect((await client.query('SELECT category, others_reason, label_source FROM message_categorizations WHERE conversation_id = $1', [id])).rows)
      .toEqual([{ category: 'OTHERS', others_reason: 'unclear', label_source: 'classifier' }]);
  });

  it('marks what an account has not opened, for that account only', async () => {
    const history = new ConversationHistoryService(database as never);
    const all = { all: true } as DataScope;
    const sales = { all: false, categories: ['SALES'] } as DataScope;
    const account = async (since: string) => (await client.query<{ id: string }>(
      `INSERT INTO admin_users(email, password_hash, display_name, role, unread_since) VALUES ($1, 'x', 'x', 'VIEWER', now() - $2::interval) RETURNING id`,
      [`${randomUUID()}@example.test`, since])).rows[0]!.id;
    const [reader, colleague, newcomer] = [await account('3 hours'), await account('3 hours'), await account('0')];
    const start = await history.unreadCounts(reader, all);
    const salesStart = await history.unreadCounts(reader, sales);
    const one = await conversation('OPEN', { matter }, '1 hour');
    const first = await message(one, 'pintu', '60 minutes', { category: 'SALES' });
    const second = await message(one, 'dua', '50 minutes');
    await message(one, 'jawaban', '40 minutes', { agent: true });
    contact = (await client.query<{ id: string }>(`INSERT INTO contacts(channel, external_id) VALUES ('whatsapp', $1) RETURNING id`, [`${number}9`])).rows[0]!.id;
    const other = await conversation('CLOSED', {}, '2 hours');
    await message(other, 'halo', '2 hours', { category: 'OTHERS', reason: 'greeting' });
    const unread = async (who: string | null) => (await history.list({ scope: all, search: number, reader: who })).data.find((row) => row.id === one)!.unread;

    // Conversations are counted, not messages, and only those of the account's departments.
    expect((await history.unreadCounts(reader, all)).whatsapp).toBe(start.whatsapp + 2);
    expect((await history.unreadCounts(reader, sales)).whatsapp).toBe(salesStart.whatsapp + 1);
    expect(await unread(reader)).toBe(2);
    // Messages from before the account existed are not new to it, and the service token has no marks.
    expect(await unread(newcomer)).toBe(0);
    expect(await unread(null)).toBe(0);

    await history.markRead(one, reader, first);
    expect(await unread(reader)).toBe(1);
    await history.markRead(one, reader, second);
    expect(await unread(reader)).toBe(0);
    // An older tab does not bring it back, and a message of another conversation marks nothing.
    await history.markRead(one, reader, first);
    await history.markRead(other, reader, second);
    expect(await unread(reader)).toBe(0);
    expect((await history.unreadCounts(reader, all)).whatsapp).toBe(start.whatsapp + 1);
    expect(await unread(colleague)).toBe(2);
  });

  it('shows a returning WhatsApp customer as one row and one chat, a confidential report never with it', async () => {
    const history = new ConversationHistoryService(database as never);
    const all = { all: true } as DataScope;
    const hr = { all: false, categories: ['HR'] } as DataScope;
    const reader = (await client.query<{ id: string }>(
      `INSERT INTO admin_users(email, password_hash, display_name, role, unread_since) VALUES ($1, 'x', 'x', 'VIEWER', now() - interval '99 days') RETURNING id`, [`${randomUUID()}@example.test`])).rows[0]!.id;
    await client.query(`UPDATE message_categories SET confidential = true WHERE code = 'JOB'`);
    const before = (await history.unreadCounts(reader, all)).whatsapp;
    const sales = await conversation('CLOSED', { matter }, '20 days');
    await message(sales, 'pintu', '20 days', { category: 'SALES' });
    const report = await conversation('CLOSED', {}, '10 days');
    await message(report, 'laporan', '10 days', { category: 'JOB' });
    const staff = await conversation('CLOSED', {}, '5 days');
    await message(staff, 'cuti', '5 days', { category: 'HR' });
    const now = await conversation('CLOSED', {}, '1 hour');
    const last = await message(now, 'halo lagi', '1 hour', { category: 'OTHERS', reason: 'unclear' });
    const rows = async (query: object = {}) => (await history.list({ scope: all, reader, page_size: 100, ...query })).data
      .filter((row) => [sales, report, staff, now].includes(row.id)).map((row) => [row.id, row.unread]);

    expect(await rows()).toEqual([[now, 3], [report, 1]]);
    expect((await history.list({ scope: all, search: number })).meta.total).toBe(1);
    // A filter looks for single conversations, and a department only has its own.
    expect((await rows({ status: 'CLOSED' })).map(([id]) => id)).toEqual([now, staff, report, sales]);
    expect(await rows({ scope: hr })).toEqual([[staff, 1]]);
    expect((await history.unreadCounts(reader, all)).whatsapp).toBe(before + 2);

    expect(await history.detail(sales, all)).toMatchObject({ next: { id: now } });
    expect(await history.detail(sales, { all: false, categories: ['SALES'] } as DataScope)).toMatchObject({ next: null });
    expect(await history.detail(now, all)).toMatchObject({ next: null, previous: { id: staff } });
    expect(await history.detail(report, all)).toMatchObject({ next: null, previous: null });

    await history.markRead(now, reader, last, all);
    expect(await rows()).toEqual([[now, 0], [report, 1]]);
    expect((await history.unreadCounts(reader, all)).whatsapp).toBe(before + 1);
    await history.markRead(report, reader, last, all);
    expect((await rows())[1]).toEqual([report, 1]);
  });

  it('saves the windows and applies them at once', async () => {
    const windows = new SessionWindowsService(database as never);
    const saved = await windows.save({ quiet_hours: 6, relay_hours: 48, takeover_hours: 12, unclear_hours: 3 }, null);
    expect(saved).toMatchObject({ quiet_hours: 6, relay_hours: 48, takeover_hours: 12, unclear_hours: 3, defaults: { relay_hours: 24 } });
    expect(sessionWindows().takeover_hours).toBe(12);
  });
});
