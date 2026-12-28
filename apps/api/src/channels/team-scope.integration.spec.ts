import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DataScope } from '../auth/departments';
import { EnquiryRemindersService } from '../reminders/enquiry-reminders.service';
import { OperationsOverviewService } from '../reporting/operations-overview.service';
import { ReportingService } from '../reporting/reporting.service';
import { ConversationHistoryService } from './conversation-history.service';
import { unreadConversations } from './conversation-reads';

/** An account limited to teams, against a real Postgres. Opt-in: TEST_DATABASE_URL. Always rolled back. */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)('team scope in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let history: ConversationHistoryService;
  let database: never;
  let chatbot: string;
  const prefix = `6298${Math.floor(Math.random() * 1e6).toString().padStart(6, '0')}`;
  const sales = (...teams: string[]): DataScope => ({ all: false, categories: ['SALES'], ...(teams.length ? { teams } : {}) });

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    // Whatever the database already holds is outside every window this test counts.
    await client.query(`UPDATE conversations SET started_at = started_at - interval '400 days'`);
    await client.query(`UPDATE conversation_messages SET created_at = created_at - interval '400 days'`);
    database = { query: (text: string, values: unknown[] = []) => client.query(text, values) } as never;
    history = new ConversationHistoryService(database);
    chatbot = (await client.query(`INSERT INTO chatbots(code, name) VALUES ($1, 'x') RETURNING id`, [`team-${randomUUID()}`])).rows[0].id;
  });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); });

  type Label = { category?: string; key: string; product?: string; source?: string };
  let count = 0;
  async function conversation(labels: Label[], matter?: { category: string; routing_key: string }) {
    const contact = (await client.query(`INSERT INTO contacts(channel, external_id) VALUES ('whatsapp', $1) RETURNING id`, [`${prefix}${count += 1}`])).rows[0].id;
    const id = (await client.query(
      `INSERT INTO conversations(chatbot_id, contact_id, channel, status, conversation_state) VALUES ($1, $2, 'whatsapp', 'AI_ACTIVE', $3) RETURNING id`,
      [chatbot, contact, JSON.stringify(matter ? { matter } : {})])).rows[0].id as string;
    for (const [index, label] of labels.entries()) {
      const message = randomUUID();
      await client.query(
        `INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content, created_at, processed_in_message_id)
         VALUES ($1, $2, 'whatsapp', 'INBOUND', 'USER', 'text', '{"type":"text","text":"x"}', now() - make_interval(secs => $3), $1)`, [message, id, 50 - index]);
      await client.query(
        `INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, confidence, language, needs_manual_review, label_source, auto_reply_status, forward_status, routing_key, product_category)
         VALUES ($1, $2, $3, 'high', 'id', false, $4, 'SENT', 'SKIPPED', $5, $6)`,
        [id, message, label.category ?? 'SALES', label.source ?? 'classifier', label.key, label.product ?? null]);
    }
    return id;
  }
  const listed = async (scope: DataScope) => (await history.list({ search: prefix, page_size: 100, scope })).data.map((row) => row.id).sort();

  it('shows a team its own conversations in the list, one by one, in the counts and in the reports', async () => {
    const doors = await conversation([{ key: 'SALES_DOORS' }, { key: 'SALES' }]);
    const balsa = await conversation([{ key: 'SALES_BALSA' }]);
    const general = await conversation([{ key: 'SALES' }]);
    const hr = await conversation([{ category: 'HR', key: 'HR' }]);
    const admin = (await client.query(`INSERT INTO admin_users(email, display_name, password_hash, role, unread_since) VALUES ($1, 'x', 'x', 'VIEWER', now() - interval '1 day') RETURNING id`, [`${randomUUID()}@integra.test`])).rows[0].id;

    const cases: Array<[DataScope, string[]]> = [
      [sales('SALES_DOORS'), [doors]], [sales('SALES'), [general]], [sales('SALES_DOORS', 'SALES_BALSA'), [doors, balsa]],
      [sales(), [doors, balsa, general]], [{ all: false, categories: ['SALES', 'HR'], teams: ['SALES_BALSA'] }, [balsa, hr]],
      [sales('SALES_NOBODY'), []],
    ];
    for (const [scope, visible] of cases) {
      expect(await listed(scope)).toEqual([...visible].sort());
      for (const id of [doors, balsa, general, hr]) {
        const seen = await history.assertVisible(id, scope).then(() => true, () => false);
        expect([id, seen]).toEqual([id, visible.includes(id)]);
      }
      const summary = await new ReportingService(database).summary(7, scope);
      expect(summary.totals.conversations).toBe(visible.length);
      expect((await new OperationsOverviewService(database).overview(scope)).categories_today.reduce((sum, row) => sum + row.total, 0)).toBeLessThanOrEqual(visible.length);
      expect((await unreadConversations(database, admin, scope)).get('whatsapp') ?? 0).toBe(visible.length);
      await new EnquiryRemindersService(database, {} as never).open(scope);
    }
  });

  it('goes by the matter, then by a product a person gave, and hides what moved to another department', async () => {
    const handed = await conversation([{ key: 'SALES_BALSA' }], { category: 'SALES', routing_key: 'SALES_DOORS' });
    const relabelled = await conversation([{ key: 'SALES_BALSA', product: 'DOORS', source: 'manual' }], { category: 'SALES', routing_key: 'SALES_BALSA' });
    const unlabelled = await conversation([{ key: 'SALES_BALSA', source: 'manual' }]);
    await conversation([{ category: 'HR', key: 'SALES_DOORS', source: 'manual' }]);
    expect(await listed(sales('SALES_DOORS'))).toEqual([handed, relabelled].sort());
    expect(await listed(sales('SALES_BALSA'))).toEqual([]);
    expect(await listed(sales('SALES'))).toEqual([unlabelled]);
  });

  it('gives the reports of misconduct to the general Internal Audit team, not the HR ones to general HR', async () => {
    await client.query(`INSERT INTO message_categories(code, label) VALUES ('INTERNAL_AUDIT', 'Internal audit') ON CONFLICT DO NOTHING`);
    const audit = await conversation([{ category: 'INTERNAL_AUDIT', key: 'INTERNAL_AUDIT_MISCONDUCT' }]);
    const report = await conversation([{ category: 'HR', key: 'HR_MISCONDUCT' }]);
    expect(await listed({ all: false, categories: ['INTERNAL_AUDIT'], teams: ['INTERNAL_AUDIT'] })).toEqual([audit]);
    expect(await listed({ all: false, categories: ['HR'], teams: ['HR'] })).toEqual([]);
    expect(await listed({ all: false, categories: ['HR'], teams: ['HR_MISCONDUCT'] })).toEqual([report]);
  });
});
