import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationSessionService } from '../intake/conversation-session.service';
import { STAFF_NUMBERS_KEY } from '../settings/staff-numbers.service';
import { READS_A_MINUTE, resetGatewayReads } from './gateway-reads';
import { gatewayMessage, sentByPerson } from './whatsapp-staff';
import { WHATSAPP_STAFF_KEY, WhatsAppStaffService } from './whatsapp-staff.service';

describe('messages the gateway lists', () => {
  const base = { id: 'm1', direction: 'OUTBOUND', message_type: 'TEXT', content: 'Halo', status: 'SENT', timestamp: '2026-12-30T01:00:00Z', source: 'WHATSAPP_APP' };
  it('leaves out what is inbound, failed, undated or empty', () => {
    expect(gatewayMessage(base)).toMatchObject({ id: 'm1', type: 'text', text: 'Halo', source: 'WHATSAPP_APP' });
    for (const change of [{ direction: 'INBOUND' }, { status: 'FAILED' }, { timestamp: 'x' }, { content: null }, { id: '' }]) {
      expect(gatewayMessage({ ...base, ...change })).toBeNull();
    }
    expect(gatewayMessage(null)).toBeNull();
    expect(gatewayMessage({ ...base, message_type: 'IMAGE', content: null, media_url: 'https://chat.test/a.jpg' })).toMatchObject({ type: 'image', media_url: 'https://chat.test/a.jpg' });
    expect(gatewayMessage({ ...base, content: null, media_url: 'javascript:alert(1)' })).toBeNull();
  });
  it('takes only a named source that is not automatic for a person', () => {
    for (const source of ['WHATSAPP_APP', 'WEB', 'CRM', 'INBOX']) expect(sentByPerson({ source })).toBe(true);
    for (const source of ['API', 'BROADCAST', 'AUTO_REPLY', 'CHATBOT', 'TEMPLATE', '']) expect(sentByPerson({ source })).toBe(false);
  });
});

/** Against a real Postgres, with the gateway as a mock. Opt-in: set TEST_DATABASE_URL; every test is rolled back. */
const DATABASE_URL = process.env.TEST_DATABASE_URL;
describe.skipIf(!DATABASE_URL)('staff messages from WhatsApp in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let chatbot: string;
  let contact: string;
  let service: WhatsAppStaffService;
  let messages: Array<Record<string, unknown>>;
  const NOW = new Date();
  const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
  const number = `6297${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`;
  const testing = { listed: vi.fn(), allows: vi.fn() };
  const fetchMock = vi.fn();
  const database = {
    query: (text: string, values: unknown[] = []) => client.query(text, values),
    transaction: async <T>(work: (value: unknown) => Promise<T>) => work(client),
  };

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    vi.stubGlobal('fetch', fetchMock);
    resetGatewayReads();
    vi.stubEnv('WA_GATEWAY_BASE_URL', 'https://gateway.test/api/v1');
    vi.stubEnv('WA_GATEWAY_SERVICE_TOKEN', 'token');
    vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', 'line-1');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('WA_STAFF_SYNC', '');
    testing.listed.mockResolvedValue(false);
    testing.allows.mockResolvedValue({ allowed: true });
    messages = [];
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => ({
      status: 200, ok: true,
      json: async () => (url.includes('/messages?') ? { success: true, data: { messages: url.includes('620000000000') ? [] : messages } } : {
        success: true, pagination: { has_more: false },
        data: [{ phone_number: number, last_message: { timestamp: ago(0) } }, { phone_number: '620000000000', last_message: { timestamp: ago(0) } }],
      }),
    }));
    client = await pool.connect();
    await client.query('BEGIN');
    chatbot = (await client.query<{ id: string }>(`INSERT INTO chatbots(code, name) VALUES ('INTEGRA_DEFAULT', 'x') ON CONFLICT (code) DO UPDATE SET code = EXCLUDED.code RETURNING id`)).rows[0]!.id;
    contact = (await client.query<{ id: string }>(`INSERT INTO contacts(channel, external_id) VALUES ('whatsapp', $1) RETURNING id`, [number])).rows[0]!.id;
    await client.query('DELETE FROM app_settings WHERE key = $1', [WHATSAPP_STAFF_KEY]);
    await client.query('INSERT INTO app_settings(key, value) VALUES ($1, $2)', [WHATSAPP_STAFF_KEY, JSON.stringify({ from: ago(600), since: ago(5) })]);
    service = new WhatsAppStaffService(database as never, new ConversationSessionService(database as never), testing as never);
  });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  const conversation = async (status: string, startedAgo: number, lastAgo: number, state: object = {}) => (await client.query<{ id: string }>(
    `INSERT INTO conversations(chatbot_id, contact_id, channel, external_session_id, status, conversation_state, started_at, last_message_at)
     VALUES ($1, $2, 'whatsapp', 's1', $3, $4, $5, $6) RETURNING id`,
    [chatbot, contact, status, JSON.stringify(state), ago(startedAgo), ago(lastAgo)])).rows[0]!.id;
  const outbound = (id: string, minutes: number, more: object = {}) => ({
    id, direction: 'OUTBOUND', message_type: 'TEXT', content: `Pesan ${id}`, status: 'DELIVERED', timestamp: ago(minutes),
    source: 'WHATSAPP_APP', wam_id: `wamid.${id}`, whatsapp_phone_number_id: 'line-1', ...more,
  });
  const status = async (id: string) => (await client.query<{ status: string }>('SELECT status FROM conversations WHERE id = $1', [id])).rows[0]!.status;
  const stored = async (id: string) => (await client.query<{ text: string; via: string | null; status: string | null }>(
    `SELECT m.content->>'text' AS text, m.content->'author'->>'via' AS via, da.status FROM conversation_messages m
     LEFT JOIN delivery_attempts da ON da.message_id = m.id WHERE m.conversation_id = $1 ORDER BY m.created_at`, [id])).rows;

  it('shows what staff wrote and hands them the conversation, once', async () => {
    const id = await conversation('AI_ACTIVE', 60, 10);
    messages = [outbound('b', 1), outbound('a', 2)];
    expect(await service.run(NOW)).toEqual({ customers: 2, added: 2, taken_over: 1, own: 0 });
    expect(await status(id)).toBe('TAKEN_OVER');
    expect(await stored(id)).toEqual([{ text: 'Pesan a', via: 'whatsapp', status: 'DELIVERED' }, { text: 'Pesan b', via: 'whatsapp', status: 'DELIVERED' }]);
    expect(await service.run(NOW)).toMatchObject({ added: 0, taken_over: 0 });
  });

  it('never takes the assistant\'s own replies for a person, whatever the gateway calls them', async () => {
    const id = await conversation('AI_ACTIVE', 60, 10);
    const reply = async (key: string, text: string, gatewayId: string | null) => {
      const row = (await client.query<{ id: string }>(`INSERT INTO conversation_messages(conversation_id,channel,external_message_id,direction,role,message_type,content)
        VALUES ($1,'whatsapp',$2,'OUTBOUND','ASSISTANT','text',$3) RETURNING id`, [id, `${number}-${key}`, JSON.stringify({ type: 'text', text })])).rows[0]!;
      await client.query(`INSERT INTO delivery_attempts(message_id, idempotency_key, endpoint, status, gateway_message_id, kind) VALUES ($1,$2,'','SENT',$3,'AUTO_REPLY')`, [row.id, `${number}-${key}`, gatewayId]);
    };
    await reply('1', 'Baik,\nmohon ditunggu.', null);
    await reply('2', 'Jawaban kedua', 'g2');
    await reply('3', 'Jawaban ketiga', 'wamid.g3');
    messages = [outbound('x', 1, { content: 'Baik, mohon  ditunggu.' }), outbound('g2', 1, { content: 'lain' }), outbound('g3', 1, { content: 'lain' })];
    expect(await service.run(NOW)).toEqual({ customers: 2, added: 0, taken_over: 0, own: 3 });
    expect(await status(id)).toBe('AI_ACTIVE');
  });

  it('shows what another system sent without stopping the assistant, once it is surely not ours', async () => {
    const id = await conversation('AI_ACTIVE', 60, 10);
    messages = [outbound('old', 3, { source: 'API' }), outbound('young', 0.2, { source: 'API' }), outbound('elsewhere', 1, { whatsapp_phone_number_id: 'line-2' })];
    expect(await service.run(NOW)).toMatchObject({ added: 1, taken_over: 0 });
    expect(await stored(id)).toEqual([{ text: 'Pesan old', via: 'api', status: 'DELIVERED' }]);
    expect(await status(id)).toBe('AI_ACTIVE');
  });

  it('leaves a conversation handed back after the message with the assistant', async () => {
    const id = await conversation('AI_ACTIVE', 60, 10, { released: { at: ago(1) } });
    messages = [outbound('a', 2)];
    expect(await service.run(NOW)).toMatchObject({ added: 1, taken_over: 0 });
    messages = [outbound('b', 0.5)];
    expect(await service.run(NOW)).toMatchObject({ added: 1, taken_over: 1 });
    expect(await status(id)).toBe('TAKEN_OVER');
  });

  it('keeps a closed conversation closed, and takes over when the customer answers what staff wrote since', async () => {
    const old = await conversation('CLOSED', 300, 120);
    messages = [outbound('a', 30)];
    expect(await service.run(NOW)).toMatchObject({ added: 1, taken_over: 0 });
    expect(await status(old)).toBe('CLOSED');
    const next = await conversation('AI_ACTIVE', 1, 1);
    fetchMock.mockRejectedValue(new Error('down'));
    await service.check(next, NOW);
    expect(await status(next)).toBe('TAKEN_OVER');
  });

  describe('a chat staff start', () => {
    const stranger = `${number}77`;
    const chats = async (external: string) => (await client.query<{ id: string; status: string; external_session_id: string }>(
      `SELECT c.id, c.status, c.external_session_id FROM conversations c JOIN contacts ct ON ct.id = c.contact_id WHERE ct.external_id = $1 ORDER BY c.started_at`, [external])).rows;
    const only = (external: string) => fetchMock.mockImplementation(async (url: string) => ({ status: 200, ok: true, json: async () => (url.includes('/messages?')
      ? { data: { messages } } : { data: [{ phone_number: external, last_message: { timestamp: ago(2) } }] }) }));

    it('is shown from their first message to a new number, taken over, on the line the answer will name', async () => {
      only(stranger);
      messages = [outbound('b', 2), outbound('a', 3)];
      expect(await service.run(NOW)).toMatchObject({ added: 2, taken_over: 1 });
      const [chat, ...more] = await chats(stranger);
      expect(more).toEqual([]);
      expect(chat).toMatchObject({ status: 'TAKEN_OVER', external_session_id: 'line-1' });
      expect((await stored(chat!.id)).map((row) => row.text)).toEqual(['Pesan a', 'Pesan b']);
      await service.run(NOW);
      expect(await chats(stranger)).toHaveLength(1);
    });

    it('is not opened by another system, by a colleague\'s number or outside testing mode', async () => {
      only(stranger);
      messages = [outbound('a', 3, { source: 'API' })];
      await service.run(NOW);
      messages = [outbound('b', 3)];
      testing.allows.mockResolvedValue({ allowed: false });
      service = new WhatsAppStaffService(database as never, new ConversationSessionService(database as never), testing as never);
      await service.run(NOW);
      testing.allows.mockResolvedValue({ allowed: true });
      await client.query(`INSERT INTO app_settings(key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [STAFF_NUMBERS_KEY, JSON.stringify({ digits: [stranger] })]);
      service = new WhatsAppStaffService(database as never, new ConversationSessionService(database as never), testing as never);
      await service.run(NOW);
      expect(await chats(stranger)).toEqual([]);
    });

    const report = async (state: string, startedAgo: number, lastAgo: number) => {
      const id = await conversation(state, startedAgo, lastAgo, { matter: { category: 'JOB' } });
      await client.query(`UPDATE message_categories SET confidential = true WHERE code = 'JOB'`);
      return id;
    };

    it('stays out of a closed confidential report, and goes to the customer\'s own chat', async () => {
      only(number);
      const normal = await conversation('CLOSED', 500, 400);
      const closed = await report('CLOSED', 300, 120);
      messages = [outbound('a', 3)];
      expect(await service.run(NOW)).toMatchObject({ added: 1 });
      expect(await stored(closed)).toEqual([]);
      expect(await stored(normal)).toHaveLength(1);
      const next = await conversation('AI_ACTIVE', 1, 1);
      await service.check(next, NOW);
      expect(await status(next)).toBe('TAKEN_OVER');
    });

    it('opens one when the report is all there was, once', async () => {
      only(number);
      const closed = await report('CLOSED', 300, 120);
      messages = [outbound('a', 3)];
      await service.run(NOW);
      await service.check(closed, NOW);
      expect(await stored(closed)).toEqual([]);
      expect((await chats(number)).map((chat) => chat.status)).toEqual(['CLOSED', 'TAKEN_OVER']);
    });

    it('belongs to the report while that is open, or has only just ended', async () => {
      only(number);
      const open = await report('AI_ACTIVE', 300, 120);
      messages = [outbound('a', 3)];
      await service.run(NOW);
      expect(await stored(open)).toHaveLength(1);
      await client.query(`UPDATE conversations SET status = 'CLOSED' WHERE id = $1`, [open]);
      messages = [outbound('b', 2), outbound('a', 3)];
      await service.check(open, NOW);
      expect(await stored(open)).toHaveLength(2);
      expect(await chats(number)).toHaveLength(1);
    });
  });

  it('takes the last words of a conversation that was then closed as its end', async () => {
    await conversation('CLOSED', 300, 35);
    messages = [outbound('a', 30)];
    await service.run(NOW);
    const next = await conversation('AI_ACTIVE', 1, 1);
    await service.check(next, NOW);
    expect(await status(next)).toBe('AI_ACTIVE');
  });

  it('asks again right before the assistant answers, and never holds the message up', async () => {
    const id = await conversation('AI_ACTIVE', 60, 0);
    fetchMock.mockRejectedValueOnce(new Error('timeout'));
    await expect(service.check(id, NOW)).resolves.toBeUndefined();
    expect(await status(id)).toBe('AI_ACTIVE');
    messages = [outbound('a', 0.1)];
    await service.check(id, NOW);
    expect(await status(id)).toBe('TAKEN_OVER');
  });

  it('starts from now, brings in nothing older, and can be switched off', async () => {
    const id = await conversation('AI_ACTIVE', 60, 10);
    messages = [outbound('a', 2)];
    vi.stubEnv('WA_STAFF_SYNC', 'off');
    await service.run(NOW);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.stubEnv('WA_STAFF_SYNC', '');
    await client.query('DELETE FROM app_settings WHERE key = $1', [WHATSAPP_STAFF_KEY]);
    await service.run(NOW);
    expect(fetchMock).not.toHaveBeenCalled();
    await service.run(new Date(NOW.getTime() + 60_000));
    expect(await stored(id)).toEqual([]);
  });

  it('reads only listed numbers off production, and follows testing mode', async () => {
    await conversation('AI_ACTIVE', 60, 10);
    messages = [outbound('a', 2)];
    vi.stubEnv('NODE_ENV', 'development');
    expect(await service.run(NOW)).toMatchObject({ added: 0 });
    vi.stubEnv('NODE_ENV', 'production');
    testing.allows.mockResolvedValue({ allowed: false, reason: 'x' });
    expect(await service.run(NOW)).toMatchObject({ added: 0 });
  });

  it('reads a few chats a minute, the longest waiting first, and an unchanged chat only once', async () => {
    const numbers = Array.from({ length: 15 }, (_, index) => `${number}${String(index).padStart(2, '0')}`);
    for (const value of numbers) await client.query(`INSERT INTO contacts(channel, external_id) VALUES ('whatsapp', $1)`, [value]);
    const list = numbers.map((value, index) => ({ phone_number: value, last_message: { timestamp: ago(4 - index * 0.1) } }));
    fetchMock.mockImplementation(async (url: string) => ({ status: 200, ok: true, json: async () => (url.includes('/messages?') ? { data: { messages: [] } } : { data: list }) }));
    const read = () => fetchMock.mock.calls.map(([url]) => /conversations\/(\d+)/.exec(String(url))?.[1]).filter(Boolean);
    await service.run(NOW);
    expect(read()).toEqual(numbers.slice(0, READS_A_MINUTE.live - 1));
    resetGatewayReads();
    fetchMock.mockClear();
    await service.run(NOW);
    expect(read()).toEqual(numbers.slice(READS_A_MINUTE.live - 1));
  });

  it('does not move on when the gateway is down, and leaves a refused key alone', async () => {
    const since = async () => (await client.query<{ since: string }>(`SELECT value->>'since' AS since FROM app_settings WHERE key = $1`, [WHATSAPP_STAFF_KEY])).rows[0]!.since;
    const before = await since();
    fetchMock.mockResolvedValue({ status: 503, ok: false });
    await service.run(NOW);
    expect(await since()).toBe(before);
    fetchMock.mockResolvedValue({ status: 403, ok: false });
    await service.run(NOW);
    const calls = fetchMock.mock.calls.length;
    await service.run(NOW);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it('stops every lookup for as long as WhatsApp asks, and goes on after', async () => {
    const id = await conversation('AI_ACTIVE', 60, 10);
    messages = [outbound('a', 2)];
    fetchMock.mockResolvedValueOnce({ status: 429, ok: false, headers: new Headers({ 'retry-after': '120' }) });
    expect(await service.run(NOW)).toMatchObject({ added: 0 });
    await service.run(NOW);
    await service.check(id, NOW);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    resetGatewayReads();
    expect(await service.run(NOW)).toMatchObject({ added: 1, taken_over: 1 });
  });
});
