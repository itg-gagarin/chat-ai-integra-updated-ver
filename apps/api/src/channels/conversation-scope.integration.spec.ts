import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConversationHistoryService } from './conversation-history.service';

/**
 * Department scope against a real Postgres (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 2): the list,
 * the search by number and the single-conversation check agree on which department a
 * conversation belongs to, and a manual relabel moves it.
 *
 * Opt-in, because it needs a database: set TEST_DATABASE_URL, e.g. inside the api container
 *   TEST_DATABASE_URL=postgresql://integra:integra@postgres:5432/integra_ai npx vitest run src/channels/conversation-scope
 * Every test runs in a transaction that is rolled back.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)('department scope in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let history: ConversationHistoryService;
  let chatbot: string;
  /** Digits no real conversation has, so a search by number finds only what a test created. */
  const prefix = `6299${Math.floor(Math.random() * 1e6).toString().padStart(6, '0')}`;

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });

  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    history = new ConversationHistoryService({ query: (text: string, values: unknown[] = []) => client.query(text, values) } as never);
    chatbot = (await client.query<{ id: string }>(
      `INSERT INTO chatbots(code, name) VALUES ($1, 'Scope test') RETURNING id`, [`scope-test-${randomUUID()}`],
    )).rows[0]!.id;
  });

  afterEach(async () => {
    await client.query('ROLLBACK');
    client.release();
  });

  /** One conversation whose messages carry these categories, oldest first; none means unclassified. */
  async function conversation(suffix: string, categories: string[], labelSource = 'classifier') {
    const contact = (await client.query<{ id: string }>(
      `INSERT INTO contacts(channel, external_id) VALUES ('whatsapp', $1) RETURNING id`, [`${prefix}${suffix}`],
    )).rows[0]!.id;
    const id = (await client.query<{ id: string }>(
      `INSERT INTO conversations(chatbot_id, contact_id, channel, status, conversation_state) VALUES ($1, $2, 'whatsapp', 'AI_ACTIVE', '{}') RETURNING id`,
      [chatbot, contact],
    )).rows[0]!.id;
    let offset = 0;
    for (const category of categories.length ? categories : [null]) {
      const message = randomUUID();
      await client.query(
        `INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content, created_at, processed_in_message_id)
         VALUES ($1, $2, 'whatsapp', 'INBOUND', 'USER', 'text', '{"type":"text","text":"x"}', now() - interval '1 hour' + make_interval(secs => $3), $1)`,
        [message, id, offset += 10],
      );
      if (category) await client.query(
        `INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, confidence, language, needs_manual_review,
           label_source, auto_reply_status, forward_status, routing_key)
         VALUES ($1, $2, $3, 'high', 'id', false, $4, 'SENT', 'SKIPPED', $3)`,
        [id, message, category, labelSource],
      );
    }
    return id;
  }

  const listed = async (categories: string[] | null) => (await history.list({
    search: prefix, page_size: 100, scope: categories ? { all: false, categories: categories as never } : { all: true },
  })).data.map((row) => row.id).sort();

  it('shows a department only its own conversations, and the rest only to a caller without a limit', async () => {
    const sales = await conversation('01', ['SALES']);
    const hr = await conversation('02', ['HR']);
    const others = await conversation('03', ['OTHERS']);
    const unclassified = await conversation('04', []);

    expect(await listed(['SALES'])).toEqual([sales]);
    expect(await listed(['SALES', 'HR'])).toEqual([sales, hr].sort());
    expect(await listed(null)).toEqual([sales, hr, others, unclassified].sort());

    await expect(history.assertVisible(sales, { all: false, categories: ['SALES'] })).resolves.toBeUndefined();
    for (const hidden of [hr, others, unclassified]) {
      await expect(history.assertVisible(hidden, { all: false, categories: ['SALES'] })).rejects.toBeInstanceOf(NotFoundException);
    }
  });

  it('places a conversation by its newest business category, as the reports do', async () => {
    // A Sales enquiry closed by a quiet "terima kasih" stays SALES.
    const id = await conversation('05', ['SALES', 'OTHERS']);
    expect(await listed(['SALES'])).toEqual([id]);
  });

  it('moves a conversation when a super admin relabels it', async () => {
    const id = await conversation('06', ['SALES']);
    await client.query(`UPDATE message_categorizations SET category = 'HR', label_source = 'manual' WHERE conversation_id = $1`, [id]);
    expect(await listed(['SALES'])).toEqual([]);
    expect(await listed(['HR'])).toEqual([id]);
    await expect(history.assertVisible(id, { all: false, categories: ['SALES'] })).rejects.toBeInstanceOf(NotFoundException);
  });
});
