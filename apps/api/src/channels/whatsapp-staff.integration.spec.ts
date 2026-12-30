import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationSessionService } from '../intake/conversation-session.service';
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
      json: async () => (url.includes('/messages?') ? { success: true, data: { messages } } : {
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
    expect(await service.run(NOW)).toEqual({ customers: 1, added: 2, taken_over: 1, own: 0 });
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
    expect(await service.run(NOW)).toEqual({ customers: 1, added: 0, taken_over: 0, own: 3 });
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

  describe('the import of older messages', () => {
    const actor = async () => ({ id: (await client.query<{ id: string }>(
      `INSERT INTO admin_users(display_name, email, password_hash, role) VALUES ('x', $1, 'x', 'SUPER_ADMIN') RETURNING id`, [`${number}@example.test`])).rows[0]!.id, email: 'admin@example.test' });
    const DAY = 1440;
    const H = 60;
    const finish = async () => { let state = await service.advanceImport(NOW); for (let i = 0; i < 5 && state?.status === 'running'; i += 1) state = await service.advanceImport(NOW); return state!; };
    // Only this test's customer: the shared test database may hold others.
    beforeEach(async () => { await client.query(`UPDATE contacts SET channel = 'x-' || channel WHERE channel = 'whatsapp' AND id <> $1`, [contact]); });

    it('counts first, saves nothing, then files each message where it belongs without touching the conversation', async () => {
      const first = await conversation('CLOSED', 46 * H, 45 * H);
      const second = await conversation('AI_ACTIVE', 36 * H, 35 * H);
      const before = (await client.query('SELECT id, status, last_message_at FROM conversations WHERE contact_id = $1 ORDER BY id', [contact])).rows;
      messages = [outbound('two', 30 * H), outbound('one', 40 * H), outbound('early', 47 * H), outbound('old', 3 * DAY), outbound('sys', 30 * H, { source: 'API' }), outbound('live', 5)];
      const by = await actor();
      await service.startImport({ mode: 'check', include_other: false }, by, NOW);
      await expect(service.startImport({ mode: 'import', include_other: false }, by, NOW)).rejects.toThrow('already running');
      expect(await finish()).toMatchObject({ status: 'done', customers: 1, total: 1, staff: 2, other: 1, no_conversation: 1, own: 0 });
      expect(await stored(first)).toEqual([]);

      await service.startImport({ mode: 'import', include_other: false }, by, NOW);
      expect(await finish()).toMatchObject({ mode: 'import', status: 'done', staff: 2 });
      expect((await stored(first)).map((row) => row.text)).toEqual(['Pesan one']);
      expect((await stored(second)).map((row) => row.text)).toEqual(['Pesan two']);
      expect((await client.query('SELECT id, status, last_message_at FROM conversations WHERE contact_id = $1 ORDER BY id', [contact])).rows).toEqual(before);

      await service.startImport({ mode: 'import', include_other: true }, by, NOW);
      expect(await finish()).toMatchObject({ staff: 0, other: 1, own: 2 });
      expect(await stored(second)).toHaveLength(2);
    });

    it('reads every page, and stops where the cursor repeats', async () => {
      await conversation('CLOSED', 46 * H, 45 * H);
      fetchMock.mockImplementation(async (url: string) => ({ status: 200, ok: true, json: async () => (!url.includes('/messages?') ? { data: [{ phone_number: number, last_message: { timestamp: ago(0) } }] } : {
        data: { messages: [outbound(url.includes('cursor=') ? 'p2' : 'p1', 40 * H)] }, pagination: { has_more: true, next_cursor: 'c1' } }) }));
      await service.startImport({ mode: 'check', include_other: false }, await actor(), NOW);
      expect(await finish()).toMatchObject({ status: 'done', staff: 2 });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('asks for no further page once it is past the two days', async () => {
      await conversation('CLOSED', 46 * H, 45 * H);
      fetchMock.mockImplementation(async (url: string) => ({ status: 200, ok: true, json: async () => (!url.includes('/messages?') ? { data: [{ phone_number: number, last_message: { timestamp: ago(0) } }] } : {
        data: { messages: [outbound('new', 40 * H), outbound('old', 3 * DAY)] }, pagination: { has_more: true, next_cursor: 'c1' } }) }));
      await service.startImport({ mode: 'check', include_other: false }, await actor(), NOW);
      expect(await finish()).toMatchObject({ status: 'done', staff: 1 });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('waits when WhatsApp asks for a pause, and goes on where it was', async () => {
      await conversation('CLOSED', 46 * H, 45 * H);
      messages = [outbound('one', 40 * H)];
      await service.startImport({ mode: 'check', include_other: false }, await actor(), NOW);
      fetchMock.mockResolvedValueOnce({ status: 429, ok: false, headers: new Headers({ 'retry-after': '120' }) });
      expect(await service.advanceImport(NOW)).toMatchObject({ status: 'running', customers: 0, unread: 0, error: null });
      await service.advanceImport(NOW);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      resetGatewayReads();
      expect(await finish()).toMatchObject({ status: 'done', customers: 1, staff: 1 });
    });

    it('stops when the key is refused, and says why', async () => {
      await conversation('CLOSED', 46 * H, 45 * H);
      fetchMock.mockResolvedValue({ status: 403, ok: false });
      await service.startImport({ mode: 'check', include_other: false }, await actor(), NOW);
      expect(await finish()).toMatchObject({ status: 'stopped', error: expect.stringContaining('403') });
      await expect(service.startImport({ mode: 'check', include_other: false }, { id: '', email: '' }, NOW)).rejects.toThrow('cannot be read');
    });
  });
});
