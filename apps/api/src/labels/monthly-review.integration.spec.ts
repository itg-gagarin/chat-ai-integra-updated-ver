import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MonthlyReviewService } from './monthly-review.service';

/**
 * The monthly review against a real Postgres with migration 032 applied; the model and the
 * evaluation are mocked. Every test runs in a transaction that is rolled back. The month used is
 * far in the past, so no other row of the test database falls in it.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/labels
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;
const NOW = new Date('2019-04-02T03:00:00Z');

describe.skipIf(!DATABASE_URL)('monthly review in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let structuredChat: ReturnType<typeof vi.fn>;
  let start: ReturnType<typeof vi.fn>;
  let service: MonthlyReviewService;

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('DELETE FROM label_corrections');
    structuredChat = vi.fn(async () => ({ content: { themes: [{ title: 'Factory visits', why: 'They ask to visit.', proposal: 'new', category: null, messages: [1, 2, 3] }] } }));
    start = vi.fn(async () => { throw new Error('not reached'); });
    service = new MonthlyReviewService(
      { query: (text: string, values: unknown[] = []) => client.query(text, values) } as never,
      { getPolicy: () => ({ categories: { definitions: { SALES: { summary: 'Buying' }, OTHERS: { summary: 'Rest' } } } }), activePolicy: () => ({ version: 1 }) } as never,
      { start, detail: vi.fn() } as never, { list: vi.fn(async () => ({ threshold: 3, groups: [] })) } as never, { structuredChat } as never,
    );
  });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); });

  const conversation = async (at: string, category: string, reason: string | null, text: string) => {
    const chatbot = (await client.query<{ id: string }>(`INSERT INTO chatbots(code, name) VALUES ('INTEGRA_DEFAULT', 'x') ON CONFLICT (code) DO UPDATE SET code = EXCLUDED.code RETURNING id`)).rows[0]!.id;
    const contact = (await client.query<{ id: string }>(
      `INSERT INTO contacts(channel, external_id, display_name) VALUES ('whatsapp', $1, 'Review') RETURNING id`, [`62899${Math.floor(Math.random() * 1e9)}`])).rows[0]!.id;
    const id = (await client.query<{ id: string }>(
      `INSERT INTO conversations(chatbot_id, contact_id, channel, external_session_id, status, conversation_state, started_at, last_message_at)
       VALUES ($1, $2, 'whatsapp', 's1', 'CLOSED', '{}', $3, $3) RETURNING id`, [chatbot, contact, at])).rows[0]!.id;
    const message = randomUUID();
    await client.query(
      `INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content, created_at, external_message_id)
       VALUES ($1::uuid, $2, 'whatsapp', 'INBOUND', 'USER', 'text', $3, $4, $5)`, [message, id, JSON.stringify({ type: 'text', text }), at, `m-${message}`]);
    await client.query(
      `INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, others_reason, confidence, language, needs_manual_review, auto_reply_status, forward_status, routing_key, summary)
       VALUES ($1, $2, $3, $4, 'high', 'id', false, 'SKIPPED', 'SKIPPED', $3, 'x')`, [id, message, category, reason]);
    return id;
  };
  const seed = async () => {
    const visits = [];
    for (const day of ['05', '06', '07']) visits.push(await conversation(`2019-03-${day}T03:00:00Z`, 'OTHERS', 'out_of_scope', `Boleh kunjungan pabrik? hubungi 0812345678${day}`));
    await conversation('2019-03-08T03:00:00Z', 'OTHERS', 'spam', 'Pinjaman cepat');
    await conversation('2019-03-09T03:00:00Z', 'SALES', null, 'Butuh pintu');
    // Still February in UTC, already March in Jakarta; and the other way round at the end.
    await conversation('2019-02-28T18:00:00Z', 'SALES', null, 'Butuh meja');
    await conversation('2019-03-31T18:00:00Z', 'OTHERS', 'spam', 'April');
    await conversation('2019-02-10T03:00:00Z', 'OTHERS', 'spam', 'Februari');
    return visits;
  };

  it('counts the month on the Jakarta clock, against the month before, and is made once', async () => {
    await seed();
    expect(await service.check(NOW)).toEqual({ month: '2019-03', created: true });
    expect(await service.check(NOW)).toEqual({ month: '2019-03', created: false });
    expect(structuredChat).toHaveBeenCalledTimes(1);
    const { recap } = await service.detail('2019-03');
    expect(recap).toEqual({
      conversations: 6, previous_conversations: 1, others: 4, previous_others: 1,
      reasons: [{ reason: 'out_of_scope', total: 3, previous: 0 }, { reason: 'spam', total: 1, previous: 1 }],
    });
  });

  it('groups only what could need a route, masked, and keeps no customer words of its own', async () => {
    const visits = await seed();
    await service.check(NOW);
    const prompt = JSON.stringify(structuredChat.mock.calls[0]);
    expect(prompt).toContain('kunjungan pabrik');
    expect(prompt).not.toContain('0812345678');
    expect(prompt).not.toContain('Pinjaman');
    const stored = (await client.query('SELECT to_jsonb(r) AS row FROM monthly_reviews r WHERE month = $1', ['2019-03-01'])).rows[0].row;
    expect(JSON.stringify(stored)).not.toContain('kunjungan');
    const { themes, evaluation_skipped } = await service.detail('2019-03');
    expect(themes![0]).toMatchObject({ title: 'Factory visits', conversations: 3 });
    expect(themes![0]!.examples.map((example) => example.conversation_id).sort()).toEqual([...visits].sort());
    // No approved correction: nothing to evaluate, so no model call is spent on it.
    expect(evaluation_skipped).toBe('no_corrections');
    expect(start).not.toHaveBeenCalled();
  });

  it('keeps the recap when the model fails, and groups when asked again', async () => {
    await seed();
    structuredChat.mockRejectedValueOnce(new Error('503'));
    await service.check(NOW);
    expect(await service.detail('2019-03')).toMatchObject({ themes: null, themes_error: 'The model did not answer.', recap: { others: 4 } });
    expect((await service.regroup('2019-03')).themes).toHaveLength(1);
    await expect(service.regroup('2019-03')).rejects.toThrow('already grouped');
  });

  it('is marked reviewed once, by the first person', async () => {
    await seed();
    await service.check(NOW);
    await service.markReviewed('2019-03', { id: 'gone', email: 'a@example.test', name: 'A' });
    expect(await service.markReviewed('2019-03', { id: 'gone', email: 'b@example.test', name: 'B' })).toMatchObject({ reviewed_by_email: 'a@example.test' });
  });
});
