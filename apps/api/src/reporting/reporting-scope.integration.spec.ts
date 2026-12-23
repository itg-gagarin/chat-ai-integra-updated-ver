import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OperationsOverviewService } from './operations-overview.service';
import { ReportingService } from './reporting.service';

/**
 * The department-scoped reports against a real Postgres (docs/DEPARTMENT-SCOPING-PLAN.md,
 * Tahap 3): every scoped query runs, and a Sales account's figures are the full figures filtered
 * to SALES. Other conversations already in the database are fine: the checks compare the two
 * views of the same data rather than fixed numbers.
 *
 * Opt-in, because it needs a database: set TEST_DATABASE_URL, e.g. inside the api container
 *   TEST_DATABASE_URL=postgresql://integra:integra@postgres:5432/integra_ai npx vitest run src/reporting
 * Every test runs in a transaction that is rolled back.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)('department-scoped reports in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let database: { query: (text: string, values?: unknown[]) => Promise<{ rows: never[] }> };

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });

  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    database = { query: (text, values = []) => client.query(text, values) as never };
    const chatbot = (await client.query<{ id: string }>(
      `INSERT INTO chatbots(code, name) VALUES ($1, 'Report scope test') RETURNING id`, [`report-scope-${randomUUID()}`],
    )).rows[0]!.id;
    // Started a minute ago, so they count today wherever the day boundary falls in Jakarta.
    const seed = async (category: string, status: string, forward: string) => {
      const contact = (await client.query<{ id: string }>(
        `INSERT INTO contacts(channel, external_id) VALUES ('whatsapp', $1) RETURNING id`, [`6298${Math.floor(Math.random() * 1e8)}`],
      )).rows[0]!.id;
      const conversation = (await client.query<{ id: string }>(
        `INSERT INTO conversations(chatbot_id, contact_id, channel, status, conversation_state, started_at, last_message_at)
         VALUES ($1, $2, 'whatsapp', $3, '{}', now() - interval '1 minute', now()) RETURNING id`,
        [chatbot, contact, status],
      )).rows[0]!.id;
      const message = randomUUID();
      await client.query(
        `INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content, created_at, processed_in_message_id)
         VALUES ($1, $2, 'whatsapp', 'INBOUND', 'USER', 'text', '{"type":"text","text":"x"}', now() - interval '1 minute', $1)`,
        [message, conversation],
      );
      await client.query(
        `INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, confidence, language, needs_manual_review,
           label_source, auto_reply_status, forward_status, routing_key, classified_at)
         VALUES ($1, $2, $3, 'high', 'id', false, 'classifier', 'SENT', $4, $3, now())`,
        [conversation, message, category, forward],
      );
    };
    await seed('SALES', 'AI_ACTIVE', 'FAILED');
    await seed('SALES', 'TAKEN_OVER', 'SKIPPED');
    await seed('HR', 'AI_ACTIVE', 'FAILED');
    await seed('OTHERS', 'AI_ACTIVE', 'UNROUTED');
  });

  afterEach(async () => {
    await client.query('ROLLBACK');
    client.release();
  });

  it('gives a Sales account the SALES row of the full summary', async () => {
    const reporting = new ReportingService(database as never);
    const full = await reporting.summary(1, { all: true });
    const sales = await reporting.summary(1, { all: false, categories: ['SALES'] });
    const fullSales = full.categories.find((entry) => entry.category === 'SALES')!;

    expect(fullSales.conversations).toBeGreaterThanOrEqual(2);
    expect(sales.totals.conversations).toBe(fullSales.conversations);
    expect(sales.totals.forwarded).toBe(fullSales.forwarded);
    expect(sales.totals.needs_manual_review).toBe(fullSales.needs_manual_review);
    expect(sales.categories).toEqual([{ ...fullSales, share: sales.totals.conversations ? 100 : 0 }]);
    expect(full.totals.conversations).toBeGreaterThan(sales.totals.conversations);
  });

  it('counts a conversation once, under the first topic of its own category', async () => {
    const reporting = new ReportingService(database as never);
    const count = async (code: string | null) => (await reporting.summary(1)).categories.find((entry) => entry.category === 'HR')!.topics.find((topic) => topic.code === code)?.conversations ?? 0;
    const row = (await client.query<{ conversation_id: string; inbound_message_id: string }>(
      `SELECT conversation_id, inbound_message_id FROM message_categorizations WHERE category = 'HR' ORDER BY classified_at DESC LIMIT 1`)).rows[0]!;
    const topic = (value: string) => client.query('UPDATE message_categorizations SET topic = $2 WHERE inbound_message_id = $1', [row.inbound_message_id, value]);
    await topic('HR/wages');
    expect(await count('wages')).toBe(1);
    // Relabelled by a person, its old topic stops counting; the row keeps it for an undo.
    await topic('SALES/price');
    expect([await count('wages'), await count('price')]).toEqual([0, 0]);
  });

  it('runs every overview query limited to departments, and counts less than the full overview', async () => {
    const operations = new OperationsOverviewService(database as never);
    const full = await operations.overview({ all: true });
    const sales = await operations.overview({ all: false, categories: ['SALES'] });
    const fullSalesToday = full.categories_today.find((entry) => entry.category === 'SALES')!.total;

    expect(sales.today.new_conversations).toBe(fullSalesToday);
    expect(sales.categories_today).toEqual([{ category: 'SALES', total: fullSalesToday }]);
    expect(sales.today.inbound_messages).toBeGreaterThanOrEqual(2);
    expect(sales.today.inbound_messages).toBeLessThan(full.today.inbound_messages);
    expect(sales.sessions.taken_over).toBeGreaterThanOrEqual(1);
    expect(sales.sessions.taken_over).toBeLessThanOrEqual(full.sessions.taken_over);
    // The failed HR forward and the unrouted OTHERS one are not a Sales account's to see.
    expect(sales.attention.forward_failed).toBeLessThan(full.attention.forward_failed);
    expect(sales.attention.unrouted).toBeLessThan(full.attention.unrouted);
  });
});
