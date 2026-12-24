import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PicRegistryService, type PersonInput } from './pic-registry.service';

/** One person on several teams, against a real Postgres. Opt-in: TEST_DATABASE_URL. Always rolled back. */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)('a PIC on several teams', () => {
  let pool: Pool;
  let client: PoolClient;
  let registry: PicRegistryService;
  const number = () => `62800${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`;
  const product = (code: string, active = true) => ({ code, label: code, routing_key: `SALES_${code}`, active });

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('UPDATE pic_contacts SET removed_at = now(), active = false');
    const rules = { getPolicy: (kind: string) => (kind === 'PRODUCT_ROUTING' ? { product_routing: { enabled: true, groups: [product('DOORS'), product('BALSA'), product('OLD', false)] } } : undefined) };
    registry = new PicRegistryService({
      query: (text: string, values?: unknown[]) => client.query(text, values),
      transaction: async <T>(work: (value: PoolClient) => Promise<T>) => {
        await client.query('SAVEPOINT work');
        try { return await work(client); } catch (error) { await client.query('ROLLBACK TO SAVEPOINT work'); throw error; }
      },
    } as never, rules as never);
  });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); });

  const person = (patch: Partial<PersonInput> = {}): PersonInput => ({
    ids: [], name: 'Paula', wa_number: '628000000001', email: 'paula@example.test', contact_share: 'both', teams: [{ routing_key: 'SALES_DOORS' }], ...patch });
  const chain = async (key: string) => (await registry.resolveChainByKey(key)).map((pic) => pic.name);

  it('adds, changes and takes off teams in one save', async () => {
    const { ids } = await registry.savePerson(person({ teams: [{ routing_key: 'SALES' }, { routing_key: 'SALES_DOORS' }, { routing_key: 'HR' }] }));
    expect(await registry.list()).toMatchObject([{ category: 'HR' }, { category: 'SALES', routing_key: 'SALES' }, { category: 'SALES', routing_key: 'SALES_DOORS' }]);
    const after = await registry.savePerson(person({ ids, name: 'Paulina', teams: [{ routing_key: 'SALES_BALSA' }, { routing_key: 'SALES_DOORS', role: 'off' }] }));
    expect((await registry.list()).map(({ name, routing_key: key, active }) => [name, key, active])).toEqual([['Paulina', 'SALES_BALSA', true], ['Paulina', 'SALES_DOORS', false]]);
    expect(ids).toContain(after.ids[1]);
    expect(await chain('HR')).toEqual([]);
    // Back on a team they were taken off.
    await registry.savePerson(person({ ids: after.ids, teams: [{ routing_key: 'HR' }] }));
    expect(await chain('HR')).toEqual(['Paula']);
  });

  it('puts a main PIC first and a backup last, also where the first already has order 0', async () => {
    await registry.create({ category: 'SALES', name: 'Budi', wa_number: number(), email: 'b@example.test', priority: 0 });
    const { ids } = await registry.savePerson(person({ teams: [{ routing_key: 'SALES' }] }));
    expect(await chain('SALES')).toEqual(['Budi', 'Paula']);
    await registry.savePerson(person({ ids, teams: [{ routing_key: 'SALES', role: 'main' }] }));
    expect(await chain('SALES')).toEqual(['Paula', 'Budi']);
    await registry.savePerson(person({ ids, teams: [{ routing_key: 'SALES' }] }));
    expect(await chain('SALES')).toEqual(['Paula', 'Budi']);
    await registry.savePerson(person({ ids, teams: [{ routing_key: 'SALES', role: 'backup' }] }));
    expect(await chain('SALES')).toEqual(['Budi', 'Paula']);
  });

  it('saves nothing when one team is refused', async () => {
    const taken = number();
    await registry.create({ category: 'HR', name: 'Sari', wa_number: taken, email: 's@example.test' });
    await expect(registry.savePerson(person({ wa_number: taken, teams: [{ routing_key: 'SALES' }, { routing_key: 'HR' }] }))).rejects.toThrow('sudah terdaftar');
    await expect(registry.savePerson(person({ teams: [{ routing_key: 'SALES' }, { routing_key: 'SALES_OLD' }] }))).rejects.toThrow('tidak bisa dipilih');
    await expect(registry.savePerson(person({ ids: [randomUUID()] }))).rejects.toThrow('Muat ulang');
    expect((await registry.list()).map((pic) => pic.name)).toEqual(['Sari']);
  });

  it('removes a PIC who already received messages, and keeps the name in that conversation', async () => {
    const { ids } = await registry.savePerson(person({ teams: [{ routing_key: 'SALES' }] }));
    const chatbot = (await client.query(`INSERT INTO chatbots(code, name) VALUES ('INTEGRA_DEFAULT', 'x') ON CONFLICT (code) DO UPDATE SET code = EXCLUDED.code RETURNING id`)).rows[0].id;
    const contact = (await client.query(`INSERT INTO contacts(channel, external_id) VALUES ('whatsapp', $1) RETURNING id`, [number()])).rows[0].id;
    const chat = (await client.query(`INSERT INTO conversations(chatbot_id, contact_id, channel, external_session_id, status) VALUES ($1, $2, 'whatsapp', 's', 'OPEN') RETURNING id`, [chatbot, contact])).rows[0].id;
    const inbound = (await client.query(`INSERT INTO conversation_messages(conversation_id, channel, direction, role, message_type, content) VALUES ($1, 'whatsapp', 'INBOUND', 'USER', 'text', '{}') RETURNING id`, [chat])).rows[0].id;
    await client.query(`INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, confidence, language, pic_id, routing_key) VALUES ($1, $2, 'SALES', 'high', 'id', $3, 'SALES')`, [chat, inbound, ids[0]]);
    await registry.removePerson(ids);
    expect(await registry.list()).toEqual([]);
    expect(await chain('SALES')).toEqual([]);
    expect(await registry.findById(ids[0]!)).toBeNull();
    expect((await client.query('SELECT p.name FROM message_categorizations mc JOIN pic_contacts p ON p.id = mc.pic_id WHERE mc.id IS NOT NULL AND mc.inbound_message_id = $1', [inbound])).rows).toEqual([{ name: 'Paula' }]);
    await expect(registry.removePerson(ids)).rejects.toThrow('Muat ulang');
  });
});
