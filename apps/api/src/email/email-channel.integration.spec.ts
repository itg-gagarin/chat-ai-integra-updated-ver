import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IncomingMessageSchema } from '@integra/shared';
import { ChannelMessageService } from '../channels/channel-message.service';
import { ConversationHistoryService } from '../channels/conversation-history.service';
import { EmailReplyService } from '../channels/email-reply.service';
import { InboundBurstService } from '../channels/inbound-burst.service';
import { SalesIntakeService } from '../intake/sales-intake.service';
import { ConversationSessionService } from '../intake/conversation-session.service';
import { GmailApiError } from '../mail/gmail-api.service';
import { EMAIL_POSITION_KEY, EmailChannelService } from '../settings/email-channel.service';
import { EmailSyncService } from './email-sync.service';
import { DEFAULT_EMAIL_RULES, useEmailRules, type EmailRules } from './email-rules';
import type { EmailLevel, EmailMode } from './email-policy';
import { MAILBOX, file, gmail } from './mail-fixtures';
import type { GmailMessage } from './mail-message';

/**
 * The email channel against a real Postgres, from the Gmail API's answers to what is stored and
 * sent. Gmail, the queue, the WhatsApp gateway and the forward are mocks: no mail leaves. Opt-in:
 * set TEST_DATABASE_URL. Every test runs in a transaction that is rolled back.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)('the email channel in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let inboxMail: Map<string, GmailMessage>;
  let position: number;
  let testingOn: boolean;
  const thread = `t-${randomUUID()}`;
  const queue = { add: vi.fn() };
  const gateway = { send: vi.fn() };
  const mailer = { send: vi.fn(), endpoint: () => 'smtp://test', messageIdDomain: async () => 'integra.test', address: async () => MAILBOX };
  const forwarding = { forwardToCategory: vi.fn() };
  const alerts = { raise: vi.fn() };
  const api = { profile: vi.fn(), history: vi.fn(), since: vi.fn(), message: vi.fn(), threadSenders: vi.fn() };
  const database = {
    query: (text: string, values: unknown[] = []) => client.query(text, values),
    transaction: async <T>(work: (value: unknown) => Promise<T>) => {
      // A failed insert must not end the outer transaction the test lives in.
      await client.query('SAVEPOINT step');
      try { const value = await work(client); await client.query('RELEASE SAVEPOINT step'); return value; }
      catch (error) { await client.query('ROLLBACK TO SAVEPOINT step'); throw error; }
    },
  };
  let channel: EmailChannelService;
  let service: ChannelMessageService;
  let sync: EmailSyncService;

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    vi.clearAllMocks();
    testingOn = false;
    inboxMail = new Map();
    position = 100;
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query(`INSERT INTO chatbots(code, name) VALUES ('INTEGRA_DEFAULT', 'x') ON CONFLICT (code) DO NOTHING`);
    mailer.send.mockResolvedValue({ message_id: '<sent@integra.test>', response_code: 250 });
    forwarding.forwardToCategory.mockResolvedValue({ sent: true, kind: 'PIC_FORWARD', idempotency_key: 'k', pic: { id: null, name: 'Sari' } });
    api.profile.mockImplementation(async () => ({ email: MAILBOX, history_id: String(position) }));
    api.history.mockImplementation(async (start: string) => ({
      records: [...inboxMail.keys()].map((id, index) => ({ id: String(101 + index), message_ids: [id] })).filter((record) => Number(record.id) > Number(start)),
      history_id: String(position), next: null,
    }));
    api.message.mockImplementation(async (id: string) => inboxMail.get(id) ?? null);
    api.threadSenders.mockResolvedValue([]);
    useEmailRules(null);
    const sessions = new ConversationSessionService(database as never);
    channel = new EmailChannelService(database as never, { get: async () => ({ enabled: testingOn, numbers: [] }) } as never);
    service = new ChannelMessageService(
      database as never, gateway as never, queue as never, forwarding as never, new InboundBurstService(database as never), sessions, undefined, undefined,
      undefined, alerts as never, undefined, channel, new EmailReplyService(database as never, mailer as never),
    );
    sync = new EmailSyncService(database as never, channel, { senderEmail: async () => MAILBOX } as never, { senderEmail: async () => 'forward@integra.test' } as never, api as never, service);
  });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); });

  const turn = (mode: EmailMode, categories: Record<string, EmailLevel> = {}) => channel.save({ mode, staff_domains: null, categories }, null);
  const arrive = (input: Parameters<typeof gmail>[0] = {}) => {
    const id = input.id ?? randomUUID();
    inboxMail.set(id, gmail({ thread, ...input, id }));
    position = 100 + inboxMail.size;
    return id;
  };
  /** Switched on, position taken, nothing read yet. */
  const start = async (mode: EmailMode = 'live', categories: Record<string, EmailLevel> = { SALES: 'reply' }) => {
    await turn(mode, categories);
    expect((await sync.sync()).status).toBe('started');
  };
  const rows = async (gmailId: string) => (await client.query<{ id: string; conversation_id: string; direction: string; content: Record<string, never>; status: string }>(
    `SELECT m.id, m.conversation_id, m.direction, m.content, c.status FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.channel = 'email' AND m.external_message_id = $1`, [gmailId],
  )).rows;
  const setRules = (change: (rules: EmailRules) => void) => {
    const rules = structuredClone(DEFAULT_EMAIL_RULES) as EmailRules;
    change(rules);
    return channel.saveRules(rules, null);
  };
  const complete = async (gmailId: string, patch: { pic_id?: string; flags?: string[]; mode?: string; reply?: string | null; forward?: boolean; category?: string; contact?: boolean } = {}) => {
    const job = queue.add.mock.calls.map((call) => call[1]).find((data) => data.payload.external_message_id === gmailId)!;
    const claim = await new InboundBurstService(database as never).claim(job.conversation_id, job.message_id);
    const message = claim.action === 'process' ? claim.message : job.payload.message;
    return service.complete({
      conversation_id: job.conversation_id, inbound_message_id: job.message_id, payload: IncomingMessageSchema.parse({ ...job.payload, message }),
      result: {
        classification: { category: patch.category ?? 'SALES', confidence: 'high', language: 'id', has_cv: false, needs_manual_review: false, summary: 'Pintu', flags: patch.flags ?? [] } as never,
        route: { category: patch.category ?? 'SALES', routing_key: patch.category ?? 'SALES', pic: { name: 'Sari' } },
        plan: {
          auto_reply: { send: patch.reply !== null, text: patch.reply ?? 'Pesan Anda kami terima.', language: 'id', includes_pic_contact: patch.contact ?? true },
          forward: { send: patch.forward ?? true, summary: null, pic_id: patch.pic_id ?? null },
        },
        conversation: { mode: (patch.mode ?? 'single_shot') as never, summary: null },
      },
    });
  };
  const categorized = async (gmailId: string) => (await client.query(
    `SELECT mc.* FROM message_categorizations mc JOIN conversation_messages m ON m.id = mc.inbound_message_id WHERE m.external_message_id = $1`, [gmailId],
  )).rows[0];

  it('reads nothing while off, and starts from now rather than from old mail when switched on', async () => {
    const old = arrive();
    expect((await sync.sync()).status).toBe('off');
    expect(api.profile).not.toHaveBeenCalled();
    await start();
    expect(await sync.sync()).toMatchObject({ status: 'read', accepted: 0 });
    expect(await rows(old)).toHaveLength(0);
  });

  it('stores a mail once, by thread, with its subject, its history aside and its files, and queues it', async () => {
    await start();
    const first = arrive({ text: 'Butuh 200 pintu.\n\nOn Mon, 1 Dec 2026, Integra <info@integra.test> wrote:\n> Halo', files: [file('2', 'foto.jpg', 'image/jpeg'), file('1', 'spek.pdf', 'application/pdf')] });
    expect(await sync.sync()).toMatchObject({ accepted: 1, waiting: 0 });
    expect(await sync.sync()).toMatchObject({ accepted: 0 });
    const [stored] = await rows(first);
    expect(stored!.content).toMatchObject({
      type: 'document', filename: 'spek.pdf', media_url: `gmail://message/${first}/1`, text: 'Subject: Penawaran pintu\n\nButuh 200 pintu.',
      quoted: expect.stringContaining('wrote:'), attachments: [{ filename: 'spek.pdf' }, { filename: 'foto.jpg' }],
      mail: { from: 'budi@maju.test', answer_to: 'budi@maju.test', message_id: `<${first}@maju.test>` },
    });
    // A colleague of the customer in the same thread joins the same conversation.
    const second = arrive({ from: 'rina@maju.test', text: 'Jadi 250 ya', subject: 'Re: Penawaran pintu' });
    await sync.sync();
    const [reply] = await rows(second);
    expect(reply!.conversation_id).toBe(stored!.conversation_id);
    expect(reply!.content).toMatchObject({ text: 'Jadi 250 ya' });
    // The dashboard lists email and WhatsApp apart.
    const listed = async (name: string | undefined) => (await new ConversationHistoryService(database as never)
      .list({ scope: { all: true }, page_size: 100, channel: name })).data.some((row) => row.id === stored!.conversation_id);
    expect([await listed('email'), await listed('whatsapp'), await listed(undefined)]).toEqual([true, false, true]);
    // Another thread of the same person is another conversation.
    const other = arrive({ thread: `t-${randomUUID()}`, subject: 'Lowongan' });
    await sync.sync();
    expect((await rows(other))[0]!.conversation_id).not.toBe(stored!.conversation_id);
    expect(queue.add).toHaveBeenCalledTimes(3);
    for (const call of queue.add.mock.calls) expect(() => IncomingMessageSchema.parse(call[1].payload)).not.toThrow();
  });

  it('records why it left a mail alone, and never processes it', async () => {
    await start();
    const id = arrive({ headers: { 'Auto-Submitted': 'auto-replied' } });
    expect(await sync.sync()).toMatchObject({ accepted: 0, ignored: 1 });
    expect(await rows(id)).toHaveLength(0);
    expect(queue.add).not.toHaveBeenCalled();
    const logged = (await client.query(`SELECT status, payload FROM channel_webhook_events WHERE channel = 'email' AND external_message_id = $1`, [id])).rows;
    expect(logged).toEqual([{ status: 'automatic', payload: { sender: 'budi@maju.test', subject: 'Penawaran pintu' } }]);
  });

  it('only reads in read-only mode: nothing to the customer, nothing to a PIC, and it says what it would have done', async () => {
    await start('read_only');
    const id = arrive();
    await sync.sync();
    expect(await complete(id)).toMatchObject({ completed: true, held: 'email_read_only', auto_reply: 'SKIPPED', forward: 'SKIPPED' });
    expect(mailer.send).not.toHaveBeenCalled();
    expect(gateway.send).not.toHaveBeenCalled();
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
    expect(await categorized(id)).toMatchObject({ category: 'SALES', auto_reply_status: 'SKIPPED', forward_status: 'SKIPPED', held_plan: { reason: 'email_read_only', reply: 'Pesan Anda kami terima.', forward_to: 'Sari' } });
    const [stored] = await rows(id);
    expect(stored!.status).toBe('AI_ACTIVE');
    const thread = await new ConversationHistoryService(database as never).detail(stored!.conversation_id);
    expect(thread).toMatchObject({ channel: 'email', contact: { external_id: 'budi@maju.test' } });
    expect(thread.messages[0]!.categorization!.held).toMatchObject({ reason: 'email_read_only' });
    await expect(service.resendForward(stored!.conversation_id, stored!.id)).rejects.toThrow('not live');
    await expect(service.closeConversation(stored!.conversation_id)).resolves.toMatchObject({ status: 'CLOSED' });
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
  });

  it.each([['a category that is not switched on', { HR: 'reply' as const }, false, 'category_off'], ['testing mode', { SALES: 'reply' as const }, true, 'testing_mode']])(
    'sends nothing for %s', async (_name, categories, testing, reason) => {
      await start('live', categories);
      testingOn = testing;
      const id = arrive();
      await sync.sync();
      expect(await complete(id)).toMatchObject({ held: reason });
      expect(mailer.send).not.toHaveBeenCalled();
      expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
    });

  it('answers in the thread, to whoever wrote and none of their colleagues, marked as automatic, and forwards every file', async () => {
    await start();
    const id = arrive({ cc: 'bos@maju.test', headers: { References: '<a@maju.test>' }, files: [file('1', 'a.pdf', 'application/pdf'), file('2', 'b.pdf', 'application/pdf')] });
    await sync.sync();
    expect(await complete(id)).toMatchObject({ auto_reply: 'SENT', forward: 'SENT' });
    expect(mailer.send).toHaveBeenCalledTimes(1);
    const mail = mailer.send.mock.calls[0]![0];
    expect(mail).toMatchObject({
      to: 'budi@maju.test', subject: 'Re: Penawaran pintu', in_reply_to: `<${id}@maju.test>`, references: ['<a@maju.test>', `<${id}@maju.test>`],
      headers: { 'Auto-Submitted': 'auto-replied' },
      text: expect.stringMatching(/^Halo Budi,\n\nPesan Anda kami terima\.\n\nSalam,\nSales Support Team\nIntegra Group\n\nPada .* Budi Santoso <budi@maju\.test> menulis:\n> Kami butuh 200 pintu\.$/),
    });
    expect(mail.cc).toBeUndefined();
    expect(gateway.send).not.toHaveBeenCalled();
    expect(forwarding.forwardToCategory).toHaveBeenCalledWith(
      expect.objectContaining({ attachments: [expect.objectContaining({ filename: 'a.pdf' }), expect.objectContaining({ filename: 'b.pdf' })] }),
      { wa_number: 'budi@maju.test', name: 'Budi Santoso' },
    );
    // A retried job sends neither again.
    await complete(id);
    expect(mailer.send).toHaveBeenCalledTimes(1);
  });

  it('forwards without answering when only forwards are on, checklist questions included', async () => {
    await start('live', { SALES: 'forward' });
    const id = arrive();
    await sync.sync();
    expect(await complete(id, { mode: 'intake_ask', forward: false })).toMatchObject({ auto_reply: 'SKIPPED', forward: 'SENT' });
    expect(mailer.send).not.toHaveBeenCalled();
    expect((await rows(id))[0]!.status).toBe('HANDED_OVER');
    expect((await categorized(id)).held_plan).toMatchObject({ reason: 'reply_off' });
  });

  it('stops answering a thread that keeps coming back, and hands it to the PIC', async () => {
    await start();
    for (let turnNumber = 1; turnNumber <= 5; turnNumber += 1) {
      const id = arrive({ text: `pesan ${turnNumber}` });
      await sync.sync();
      expect(await complete(id, { contact: false })).toMatchObject({ auto_reply: turnNumber <= 3 ? 'SENT' : 'SKIPPED', forward: 'SENT' });
    }
    expect(mailer.send).toHaveBeenCalledTimes(3);
  });

  it('copies the team in where the customer sees it, and keeps what was sent for the thread', async () => {
    await start();
    await setRules((rules) => { rules.categories.SALES!.cc = ['sales@integra.test', MAILBOX]; rules.cc = ['arsip@integra.test']; });
    const pic = (await client.query<{ id: string }>(
      `INSERT INTO pic_contacts(category, routing_key, name, wa_number, email) VALUES ('SALES', 'SALES', 'Sari', '628000000001', 'sari@integra.test') RETURNING id`)).rows[0]!.id;
    const id = arrive();
    await sync.sync();
    await complete(id, { contact: false, pic_id: pic });
    const cc = ['sales@integra.test', 'sari@integra.test', 'arsip@integra.test'];
    expect(mailer.send.mock.calls[0]![0].cc).toEqual(cc);
    const [stored] = await rows(id);
    const detail = await new ConversationHistoryService(database as never).detail(stored!.conversation_id);
    // One transaction has one now(), so both messages carry the same time: pick them by direction.
    const mailOf = (direction: string) => detail.messages.find((message) => message.direction === direction)!.content.mail;
    expect(mailOf('OUTBOUND')).toMatchObject({ to: ['budi@maju.test'], cc, subject: 'Re: Penawaran pintu' });
    expect(mailOf('INBOUND')).toMatchObject({ from: 'budi@maju.test', from_name: 'Budi Santoso', subject: 'Penawaran pintu' });
    expect(await new EmailReplyService(database as never, mailer as never).envelope(stored!.conversation_id)).toEqual({ to: 'budi@maju.test', cc });
    const listed = (await new ConversationHistoryService(database as never).list({ scope: { all: true }, page_size: 100, channel: 'email', search: 'penawaran PIN' })).data;
    expect(listed.find((row) => row.id === stored!.conversation_id)).toMatchObject({ mail: { subject: 'Penawaran pintu', count: 2, files: [] } });
    // A reply typed in the dashboard copies the same people in.
    await client.query(`UPDATE conversations SET status = 'TAKEN_OVER' WHERE id = $1`, [stored!.conversation_id]);
    await service.replyAsAgent(stored!.conversation_id, { text: 'Baik', client_message_id: randomUUID() }, { id: randomUUID(), email: 'a@integra.test', name: 'Ayu' });
    expect(mailer.send.mock.calls[1]![0].cc).toEqual(cc);
  });

  it('copies nobody in on a report of misconduct', async () => {
    await start('live', { HR: 'reply' });
    await setRules((rules) => { rules.cc = ['arsip@integra.test']; });
    const id = arrive();
    await sync.sync();
    await complete(id, { category: 'HR', flags: ['misconduct_report'], contact: false });
    expect(mailer.send).toHaveBeenCalledTimes(1);
    expect(mailer.send.mock.calls[0]![0].cc).toBeUndefined();
  });

  it('acknowledges HR mail once per thread, and forwards the rest', async () => {
    await start('live', { HR: 'reply' });
    for (const [text, reply] of [['satu', 'SENT'], ['dua', 'SKIPPED']]) {
      const id = arrive({ text });
      await sync.sync();
      expect(await complete(id, { category: 'HR', contact: false })).toMatchObject({ auto_reply: reply, forward: 'SENT' });
      if (reply === 'SKIPPED') expect((await categorized(id)).held_plan).toMatchObject({ reason: 'already_answered' });
    }
  });

  it('answers no thread a colleague was already writing in before the platform saw it', async () => {
    await start();
    api.threadSenders.mockResolvedValue(['Budi <budi@maju.test>', `Integra <${MAILBOX}>`, 'Sari <sari@integra.test>']);
    const id = arrive({ headers: { References: '<lama@integra.test>' } });
    await sync.sync();
    expect(await complete(id, { contact: false })).toMatchObject({ auto_reply: 'SKIPPED', forward: 'SENT' });
    expect((await categorized(id)).held_plan).toMatchObject({ reason: 'staff_in_thread' });
    // Only the mailbox itself, answering for the workflow this replaces, is nobody's colleague.
    api.threadSenders.mockResolvedValue([MAILBOX]);
    const other = arrive({ thread: `t-${randomUUID()}`, headers: { References: '<b@integra.test>' } });
    await sync.sync();
    expect(await complete(other, { contact: false })).toMatchObject({ auto_reply: 'SENT' });
  });

  it('takes a PIC on another domain, and anyone copied in, for a colleague', async () => {
    await start();
    await setRules((rules) => { rules.cc = ['orang@luar.test']; });
    await client.query(`INSERT INTO pic_contacts(category, routing_key, name, wa_number, email) VALUES ('SALES', 'SALES', 'Dewi', '628000000002', 'dewi@pabrik.test')`);
    const first = arrive();
    await sync.sync();
    for (const from of ['dewi@pabrik.test', 'gudang@pabrik.test', 'orang@luar.test']) {
      const answer = arrive({ from, to: 'budi@maju.test', cc: MAILBOX, text: 'Saya bantu' });
      expect(await sync.sync()).toMatchObject({ staff: 1, accepted: 0 });
      expect((await rows(answer))[0]).toMatchObject({ direction: 'OUTBOUND', conversation_id: (await rows(first))[0]!.conversation_id });
    }
  });

  it('reads the whole thread back, days old and by whoever wrote it', async () => {
    await start();
    const first = arrive({ text: 'Kami butuh 200 pintu.' });
    await sync.sync();
    await client.query(`UPDATE conversation_messages SET created_at = created_at - interval '9 days' WHERE external_message_id = $1`, [first]);
    const second = arrive({ from: 'rina@maju.test', text: 'Bahan jati' });
    await sync.sync();
    const job = queue.add.mock.calls.map((call) => call[1]).find((data) => data.payload.external_message_id === second)!;
    const claim = await new InboundBurstService(database as never).claim(job.conversation_id, job.message_id);
    expect(claim).toMatchObject({ action: 'process', history: [expect.stringContaining('Kami butuh 200 pintu.')] });
  });

  it('hands over what was collected after the silence set in Email rules, without another mail to the customer', async () => {
    await start();
    const intake = new SalesIntakeService({} as never);
    const sweeper = new ChannelMessageService(
      database as never, gateway as never, queue as never, forwarding as never, new InboundBurstService(database as never), new ConversationSessionService(database as never),
      intake, undefined, undefined, alerts as never, undefined, channel, new EmailReplyService(database as never, mailer as never),
    );
    const id = arrive();
    await sync.sync();
    await complete(id, { contact: false, mode: 'intake_ask', forward: false });
    const { conversation_id: conversation } = (await rows(id))[0]!;
    const age = (hours: number) => client.query(
      `UPDATE conversations SET status = 'INTAKE', last_message_at = now() - make_interval(hours => $2), conversation_state = jsonb_build_object('intake', jsonb_build_object(
         'channel', 'email', 'list', 'SALES', 'scope', 'short', 'fields', jsonb_build_object('items', 'pintu'), 'asked_turns', 1,
         'started_at', now() - make_interval(hours => $2), 'updated_at', now() - make_interval(hours => $2))) WHERE id = $1`, [conversation, hours]);
    mailer.send.mockClear();
    await age(20);
    await sweeper.sweepIntakes({ limit: 500 });
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
    await age(25);
    await sweeper.sweepIntakes({ limit: 500 });
    expect(forwarding.forwardToCategory).toHaveBeenCalledTimes(1);
    expect(forwarding.forwardToCategory.mock.calls[0]![0].summary).toContain('1/7 terisi');
    expect(mailer.send).not.toHaveBeenCalled();
    expect((await rows(id))[0]!.status).toBe('HANDED_OVER');
  });

  it('takes the conversation over when staff answer from Gmail, so the assistant stops', async () => {
    await start();
    const id = arrive();
    await sync.sync();
    const answer = arrive({ from: 'Sari <sari@integra.test>', to: 'budi@maju.test', cc: MAILBOX, text: 'Saya bantu ya' });
    expect(await sync.sync()).toMatchObject({ staff: 1 });
    expect((await rows(answer))[0]).toMatchObject({ direction: 'OUTBOUND', status: 'TAKEN_OVER', content: { author: { kind: 'agent', name: 'Sari', email: 'sari@integra.test' } } });
    expect(await complete(id)).toMatchObject({ auto_reply: 'SKIPPED', forward: 'SKIPPED' });
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('finds the customer when a PIC answers in a new thread, and ignores mail to strangers', async () => {
    await start();
    const id = arrive();
    await sync.sync();
    const answer = arrive({ thread: `t-${randomUUID()}`, from: 'sari@integra.test', to: 'budi@maju.test', cc: MAILBOX });
    const stranger = arrive({ thread: `t-${randomUUID()}`, from: 'sari@integra.test', to: 'orang@lain.test', cc: MAILBOX });
    expect(await sync.sync()).toMatchObject({ staff: 1, ignored: 1 });
    expect((await rows(answer))[0]!.conversation_id).toBe((await rows(id))[0]!.conversation_id);
    expect(await rows(stranger)).toHaveLength(0);
  });

  it('does not take over while it only reads: another tool may be answering from the same mailbox', async () => {
    await start('read_only');
    arrive();
    await sync.sync();
    const answer = arrive({ from: MAILBOX, to: 'budi@maju.test', labels: ['SENT'] });
    await sync.sync();
    expect((await rows(answer))[0]).toMatchObject({ direction: 'OUTBOUND', status: 'AI_ACTIVE' });
  });

  it('sends a dashboard reply as an email, to whoever wrote last, and only when live', async () => {
    await start();
    arrive();
    const last = arrive({ from: 'rina@maju.test', text: 'Saya lanjutkan' });
    await sync.sync();
    const { conversation_id: id } = (await rows(last))[0]!;
    // now() stands still inside the test's one transaction, so the later mail is dated by hand.
    await client.query(`UPDATE conversation_messages SET created_at = created_at + interval '1 minute' WHERE external_message_id = $1`, [last]);
    await client.query(`UPDATE conversations SET status = 'TAKEN_OVER' WHERE id = $1`, [id]);
    const actor = { id: randomUUID(), email: 'a@integra.test', name: 'Ayu' };
    await expect(service.replyAsAgent(id, { text: 'Baik Bu', client_message_id: randomUUID() }, actor)).resolves.toMatchObject({ status: 'SENT' });
    expect(mailer.send.mock.calls[0]![0]).toMatchObject({ to: 'rina@maju.test', text: expect.stringMatching(/^Baik Bu\n\n.*\n> Saya lanjutkan$/s) });
    expect(mailer.send.mock.calls[0]![0].headers).toBeUndefined();
    await turn('read_only');
    await expect(service.replyAsAgent(id, { text: 'Lagi', client_message_id: randomUUID() }, actor)).rejects.toThrow('Email replies are off');
    expect(mailer.send).toHaveBeenCalledTimes(1);
  });

  it('searches by date when Google no longer knows the position, oldest first', async () => {
    await start();
    const older = arrive({ text: 'satu' });
    const newer = arrive({ text: 'dua' });
    api.history.mockRejectedValueOnce(new GmailApiError(404, 'gone'));
    api.since.mockResolvedValue({ ids: [newer, older], next: null });
    expect(await sync.sync()).toMatchObject({ accepted: 2 });
    expect(queue.add.mock.calls.map((call) => call[1].payload.external_message_id)).toEqual([older, newer]);
    expect(await sync.sync()).toMatchObject({ accepted: 0 });
  });

  it('retries a mail it could not read, then sets it aside so the rest go on', async () => {
    await start();
    const broken = arrive();
    const fine = arrive({ thread: `t-${randomUUID()}` });
    api.message.mockImplementation(async (id: string) => { if (id === broken) throw new Error('500'); return inboxMail.get(id) ?? null; });
    for (let run = 1; run <= 4; run += 1) expect(await sync.sync()).toMatchObject({ accepted: 0, failed: 1, waiting: 2 });
    expect(await sync.sync()).toMatchObject({ accepted: 1, waiting: 0 });
    expect(await rows(fine)).toHaveLength(1);
  });

  it('keeps an error for Settings until a run works again', async () => {
    await start();
    api.history.mockRejectedValueOnce(new GmailApiError(403, 'Rate limit'));
    expect(await sync.sync()).toMatchObject({ status: 'failed' });
    expect((await sync.status()).error).toContain('Rate limit');
    await sync.sync();
    expect((await sync.status()).error).toBeNull();
    await turn('off');
    expect((await client.query('SELECT 1 FROM app_settings WHERE key = $1', [EMAIL_POSITION_KEY])).rowCount).toBe(0);
  });
});
