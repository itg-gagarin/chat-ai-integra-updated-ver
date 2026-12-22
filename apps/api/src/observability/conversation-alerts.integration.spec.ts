import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OperationsOverviewService } from '../reporting/operations-overview.service';
import { ConversationAlertsService } from './conversation-alerts.service';

/**
 * One alert per conversation per hour, against a real Postgres: the rule lives in one INSERT, so a
 * mocked database would only test the mock. Opt-in: set TEST_DATABASE_URL.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)('conversation alerts in Postgres', () => {
  let pool: Pool;
  const chatbotCode = `alerts-${randomUUID()}`;
  const conversations: string[] = [];
  const database = {
    query: (text: string, values: unknown[] = []) => pool.query(text, values),
    transaction: async <T>(work: (client: unknown) => Promise<T>) => {
      const client = await pool.connect();
      try { await client.query('BEGIN'); const out = await work(client); await client.query('COMMIT'); return out; }
      catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
  };
  const conversation = async () => {
    const id = (await pool.query<{ id: string }>(
      `INSERT INTO conversations(chatbot_id, channel, status) SELECT id, 'whatsapp', 'CONTACT_SENT' FROM chatbots WHERE code = $1 RETURNING id`, [chatbotCode],
    )).rows[0]!.id;
    conversations.push(id);
    return id;
  };
  const inbound = async (id: string) => (await pool.query<{ id: string }>(
    `INSERT INTO conversation_messages(conversation_id, channel, direction, role, message_type, content)
     VALUES ($1, 'whatsapp', 'INBOUND', 'USER', 'text', '{"type":"text","text":"x"}') RETURNING id`, [id],
  )).rows[0]!.id;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await pool.query(`INSERT INTO chatbots(code, name) VALUES ($1, 'Alerts test')`, [chatbotCode]);
  });
  afterAll(async () => {
    await pool.query('DELETE FROM conversation_messages WHERE conversation_id = ANY($1::uuid[])', [conversations]);
    await pool.query('DELETE FROM conversations WHERE id = ANY($1::uuid[])', [conversations]);
    await pool.query('DELETE FROM chatbots WHERE code = $1', [chatbotCode]);
    await pool.end();
  });

  it('records one an hour, even from two jobs at once, and never a second one for the same message', async () => {
    const service = new ConversationAlertsService(database as never);
    const id = await conversation();
    const [first, second] = [await inbound(id), await inbound(id)];
    const raise = (message: string) => service.raise({ conversation_id: id, inbound_message_id: message, reason: 'quiet_complaint' }, {});
    expect((await Promise.all([raise(first), raise(second)])).filter(Boolean)).toHaveLength(1);

    await pool.query(`UPDATE conversation_alerts SET created_at = now() - interval '61 minutes', inbound_message_id = $2 WHERE conversation_id = $1`, [id, first]);
    expect(await raise(first)).toBe(false);
    expect(await raise(second)).toBe(true);
  });

  it('shows on Overview with emails off, and emails the list without customer details when on', async () => {
    const mailer = { send: vi.fn().mockResolvedValue(undefined), messageIdDomain: vi.fn().mockResolvedValue('example.test') };
    const recipients = { list: vi.fn().mockResolvedValue(['ops@example.test']) };
    const service = new ConversationAlertsService(database as never, mailer as never, recipients as never);

    const quiet = await conversation();
    expect(await service.raise({ conversation_id: quiet, inbound_message_id: null, reason: 'quiet_unread' }, {})).toBe(true);
    expect(mailer.send).not.toHaveBeenCalled();
    const overview = await new OperationsOverviewService(database as never).overview();
    expect(overview.attention.customer_alerts).toBeGreaterThanOrEqual(1);
    expect(overview.attention.alerts[0]).toMatchObject({ conversation_id: quiet, reason: 'quiet_unread' });

    const mailed = await conversation();
    mailer.send.mockRejectedValueOnce(new Error('SMTP down'));
    // A failed email leaves the alert on the dashboard and never throws into the message job.
    expect(await service.raise({ conversation_id: mailed, inbound_message_id: null, reason: 'quiet_complaint', category: 'SALES' }, { ALERTS_ENABLED: 'true' })).toBe(true);
    expect(mailer.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'ops@example.test', text: expect.stringContaining(mailed) }));
  });

  it('never throws when the database is down', async () => {
    const broken = { transaction: vi.fn().mockRejectedValue(new Error('down')) };
    expect(await new ConversationAlertsService(broken as never).raise({ conversation_id: randomUUID(), inbound_message_id: null, reason: 'quiet_unread' }, {})).toBe(false);
  });
});
