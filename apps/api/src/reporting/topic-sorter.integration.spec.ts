import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReportingService } from './reporting.service';
import { TopicSorterService } from './topic-sorter.service';

/** Conversations without a topic against a real Postgres; opt-in with TEST_DATABASE_URL, rolled back. */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)('sorting conversations into topics', () => {
  let pool: Pool;
  let client: PoolClient;
  let chatbot: string;
  const list = [{ id: 'TOPIC_TEST/services', code: 'services', label: 'Jasa', category: 'TOPIC_TEST' }, { id: 'TOPIC_TEST/machinery', code: 'machinery', label: 'Mesin', category: 'TOPIC_TEST' }];
  let topics: typeof list;
  const structuredChat = vi.fn();

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    // A category of its own, so conversations already in the database are not touched.
    await client.query(`INSERT INTO message_categories(code, label) VALUES ('TOPIC_TEST', 'Topic test')`);
    topics = [...list];
    structuredChat.mockReset().mockImplementation(async (_messages, parse) => ({ content: parse({ topic: 'TOPIC_TEST/services' }) }));
    chatbot = (await client.query(`INSERT INTO chatbots(code, name) VALUES ($1, 'Topics') RETURNING id`, [`topics-${randomUUID()}`])).rows[0].id;
  });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); });

  const database = () => ({ query: (text: string, values: unknown[] = []) => client.query(text, values) }) as never;
  const catalog = () => ({ topics: () => topics, listed: () => [], label: (code: string) => code }) as never;
  const run = () => new TopicSorterService(database(), { structuredChat } as never, catalog()).run();
  const seed = async (input: { category?: string; topic?: string; quiet?: string; staff?: boolean; text?: string } = {}) => {
    const contact = (await client.query(`INSERT INTO contacts(channel, external_id, is_staff) VALUES ('whatsapp', $1, $2) RETURNING id`, [randomUUID(), input.staff ?? false])).rows[0].id;
    const id = (await client.query(
      `INSERT INTO conversations(chatbot_id, contact_id, channel, status, conversation_state, started_at, last_message_at)
       VALUES ($1, $2, 'whatsapp', 'AI_ACTIVE', '{}', now() - interval '1 day', now() - $3::interval) RETURNING id`, [chatbot, contact, input.quiet ?? '1 day'])).rows[0].id;
    const message = randomUUID();
    await client.query(`INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content) VALUES ($1, $2, 'whatsapp', 'INBOUND', 'USER', 'text', $3)`,
      [message, id, JSON.stringify({ type: 'text', text: input.text ?? 'Kami menawarkan jasa' })]);
    await client.query(
      `INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, confidence, language, needs_manual_review, label_source, auto_reply_status, forward_status, routing_key, classified_at, topic)
       VALUES ($1, $2, $3, 'high', 'id', false, 'classifier', 'SENT', 'SENT', $3, now(), $4)`, [id, message, input.category ?? 'TOPIC_TEST', input.topic ?? null]);
    return id as string;
  };
  const topicOf = async (id: string) => (await client.query('SELECT topic FROM conversations WHERE id = $1', [id])).rows[0].topic;
  const later = (id: string) => client.query(`UPDATE conversations SET topic_checked_at = now() - interval '2 hours' WHERE id = $1`, [id]);

  it('sorts what has no topic and leaves the rest alone', async () => {
    const old = await seed();
    const others = [await seed({ topic: 'TOPIC_TEST/machinery' }), await seed({ category: 'OTHERS' }), await seed({ quiet: '1 minute' }), await seed({ staff: true })];
    expect(await run()).toEqual({ sorted: 1, without: 0, failed: 0 });
    expect(await topicOf(old)).toBe('TOPIC_TEST/services');
    for (const id of others) expect(await topicOf(id)).toBeNull();
    expect(structuredChat.mock.calls[0]![0][1].content).toContain('Kami menawarkan jasa');
    const counted = async (code: string | null) => (await new ReportingService(database()).summary(30)).categories.find((entry) => entry.category === 'TOPIC_TEST')!.topics.find((topic) => topic.code === code)?.conversations ?? 0;
    expect(await counted('services')).toBe(1);
    // A person moved the conversation to another department: its old topic stops counting.
    await client.query(`UPDATE message_categorizations SET category = 'SALES' WHERE conversation_id = $1`, [old]);
    expect(await counted('services')).toBe(0);
  });

  it('asks once per list, and again when the list was edited', async () => {
    structuredChat.mockImplementation(async (_messages, parse) => ({ content: parse({ topic: null }) }));
    const id = await seed();
    expect(await run()).toEqual({ sorted: 0, without: 1, failed: 0 });
    await later(id);
    expect(await run()).toEqual({ sorted: 0, without: 0, failed: 0 });
    topics = [...list, { id: 'TOPIC_TEST/vehicles', code: 'vehicles', label: 'Kendaraan', category: 'TOPIC_TEST' }];
    expect(await run()).toEqual({ sorted: 0, without: 1, failed: 0 });
  });

  it('tries again an hour after a failure, and refuses a topic that is not on the list', async () => {
    const id = await seed();
    structuredChat.mockImplementationOnce(async (_messages, parse) => ({ content: parse({ topic: 'SALES/price' }) }));
    expect(await run()).toEqual({ sorted: 0, without: 0, failed: 1 });
    expect(await run()).toEqual({ sorted: 0, without: 0, failed: 0 });
    await later(id);
    expect(await run()).toEqual({ sorted: 1, without: 0, failed: 0 });
  });
});
