import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OthersRecheckService, rulesSignature } from './others-recheck.service';
import { ReportingService } from './reporting.service';

/** OTHERS conversations read again, against a real Postgres; opt-in with TEST_DATABASE_URL, rolled back. */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe('the signature of the rules', () => {
  it('changes with what a category takes, not with its topics', () => {
    const policy = (entry: object) => ({ categories: { definitions: { SUPPLIER: { summary: 'Offers', ...entry } } } });
    expect(rulesSignature(policy({ topics: [{ code: 'a' }] }))).toBe(rulesSignature(policy({})));
    expect(rulesSignature(policy({ includes: ['Software'] }))).not.toBe(rulesSignature(policy({})));
  });
});

describe.skipIf(!DATABASE_URL)('reading OTHERS again', () => {
  let pool: Pool;
  let client: PoolClient;
  let chatbot: string;
  let policy: { categories: { definitions: Record<string, { summary: string }> } };
  const classifyMessage = vi.fn();
  const answer = (over: object = {}) => ({ category: 'SUPPLIER', others_reason: null, confidence: 'high', product_category: null, topic: null, needs_manual_review: false, ...over });

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    // Conversations already in the database are not part of this.
    await client.query(`UPDATE conversations SET last_message_at = now()`);
    policy = { categories: { definitions: { SUPPLIER: { summary: 'Offers' } } } };
    classifyMessage.mockReset().mockResolvedValue(answer());
    chatbot = (await client.query(`INSERT INTO chatbots(code, name) VALUES ($1, 'Others') RETURNING id`, [`others-${randomUUID()}`])).rows[0].id;
  });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); });

  const database = () => ({ query: (text: string, values: unknown[] = []) => client.query(text, values) }) as never;
  const run = () => new OthersRecheckService(database(), { classifyMessage } as never, { getPolicy: () => policy } as never).run();
  const seed = async (input: { quiet?: string; staff?: boolean; source?: string; matter?: string; messages?: Array<{ text?: string; filename?: string; reason?: string }> } = {}) => {
    const contact = (await client.query(`INSERT INTO contacts(channel, external_id, is_staff) VALUES ('whatsapp', $1, $2) RETURNING id`, [randomUUID(), input.staff ?? false])).rows[0].id;
    const id = (await client.query(
      `INSERT INTO conversations(chatbot_id, contact_id, channel, status, conversation_state, started_at, last_message_at)
       VALUES ($1, $2, 'whatsapp', 'CLOSED', $4, now() - interval '1 day', now() - $3::interval) RETURNING id`,
      [chatbot, contact, input.quiet ?? '1 day', JSON.stringify(input.matter ? { matter: { category: input.matter } } : {})])).rows[0].id as string;
    for (const { reason, ...content } of input.messages ?? [{ text: 'Kami menawarkan busa', reason: 'unclear' }]) {
      const message = randomUUID();
      await client.query(`INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content) VALUES ($1, $2, 'whatsapp', 'INBOUND', 'USER', 'text', $3)`,
        [message, id, JSON.stringify(content)]);
      await client.query(
        `INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, others_reason, confidence, language, needs_manual_review, label_source, auto_reply_status, forward_status, routing_key, classified_at)
         VALUES ($1, $2, 'OTHERS', $3, 'low', 'id', true, $4, 'SENT', 'WITHHELD', 'OTHERS', now())`, [id, message, reason ?? 'unclear', input.source ?? 'classifier']);
    }
    return id;
  };
  const labels = async (id: string) => (await client.query('SELECT category, others_reason, label_source, forward_status, before_recheck FROM message_categorizations WHERE conversation_id = $1 ORDER BY category', [id])).rows;
  const later = () => client.query(`UPDATE conversations SET others_checked_at = now() - interval '2 hours' WHERE others_checked_at IS NOT NULL`);
  const counted = async (code: string) => (await new ReportingService(database()).summary(30)).categories.find((entry) => entry.category === code)?.conversations ?? 0;

  it('moves one that was handed over as OTHERS, in the report too, and sends nothing', async () => {
    const before = [await counted('OTHERS'), await counted('SUPPLIER')];
    const id = await seed({ matter: 'OTHERS', messages: [{ text: 'Halo', reason: 'greeting' }, { text: 'Kami produsen busa, mau kerja sama' }] });
    expect(await counted('OTHERS')).toBe(before[0]! + 1);
    expect(await run()).toEqual({ moved: 1, kept: 0, failed: 0 });
    expect(classifyMessage.mock.calls[0]![0]).toMatchObject({ message: 'Kami produsen busa, mau kerja sama', strict: true });
    const [greeting, offer] = await labels(id);
    expect(greeting).toMatchObject({ category: 'OTHERS', label_source: 'classifier' });
    expect(offer).toMatchObject({ category: 'SUPPLIER', others_reason: null, label_source: 'recheck', forward_status: 'WITHHELD', before_recheck: { category: 'OTHERS', others_reason: 'unclear' } });
    expect([await counted('OTHERS'), await counted('SUPPLIER')]).toEqual([before[0], before[1]! + 1]);
    await later();
    expect(await run()).toEqual({ moved: 0, kept: 0, failed: 0 });
  });

  it('leaves alone what a person labelled, what is still going on, and colleagues', async () => {
    await seed({ source: 'manual' }); await seed({ quiet: '1 minute' }); await seed({ staff: true });
    expect(await run()).toEqual({ moved: 0, kept: 0, failed: 0 });
    expect(classifyMessage).not.toHaveBeenCalled();
  });

  it('keeps what is unsure or only a greeting, and reads it again when the rules change', async () => {
    const id = await seed();
    await seed({ messages: [{ text: 'Halo', reason: 'greeting' }] });
    classifyMessage.mockResolvedValue(answer({ confidence: 'low' }));
    expect(await run()).toEqual({ moved: 0, kept: 2, failed: 0 });
    expect(classifyMessage).toHaveBeenCalledTimes(1);
    await later();
    expect(await run()).toEqual({ moved: 0, kept: 0, failed: 0 });
    policy = { categories: { definitions: { SUPPLIER: { summary: 'Offers and services' } } } };
    classifyMessage.mockResolvedValue(answer());
    expect(await run()).toEqual({ moved: 1, kept: 1, failed: 0 });
    expect((await labels(id))[0].category).toBe('SUPPLIER');
  });

  it('tries again an hour after a failure', async () => {
    await seed();
    classifyMessage.mockRejectedValueOnce(new Error('down'));
    expect(await run()).toEqual({ moved: 0, kept: 0, failed: 1 });
    expect(await run()).toEqual({ moved: 0, kept: 0, failed: 0 });
    await later();
    expect(await run()).toEqual({ moved: 1, kept: 0, failed: 0 });
  });
});
