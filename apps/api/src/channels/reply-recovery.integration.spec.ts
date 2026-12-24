import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationSessionService } from '../intake/conversation-session.service';
import { ChannelMessageService } from './channel-message.service';
import { ConversationHistoryService } from './conversation-history.service';

/** Replies that failed during an outage, against a real Postgres. The gateway and mailer are mocks. */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)('reply recovery in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let service: ChannelMessageService;
  let sessions: ConversationSessionService;
  let ids: { chatbot: string; contact: string };
  const number = `6297${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`;
  const forwarding = { forwardToCategory: vi.fn() };
  const gateway = { send: vi.fn() };
  const alerts = { raise: vi.fn() };
  const database = {
    query: (text: string, values: unknown[] = []) => client.query(text, values),
    transaction: async <T>(work: (value: unknown) => Promise<T>) => work(client),
  };

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    vi.clearAllMocks();
    gateway.send.mockResolvedValue({ status: 201, body: {} });
    forwarding.forwardToCategory.mockResolvedValue({ sent: true, kind: 'PIC_FORWARD', idempotency_key: 'k', pic: null });
    client = await pool.connect();
    await client.query('BEGIN');
    ids = {
      chatbot: (await client.query<{ id: string }>(`INSERT INTO chatbots(code, name) VALUES ('INTEGRA_DEFAULT', 'x') ON CONFLICT (code) DO UPDATE SET code = EXCLUDED.code RETURNING id`)).rows[0]!.id,
      contact: (await client.query<{ id: string }>(`INSERT INTO contacts(channel, external_id) VALUES ('whatsapp', $1) RETURNING id`, [number])).rows[0]!.id,
    };
    sessions = new ConversationSessionService(database as never);
    service = new ChannelMessageService(database as never, gateway as never, { add: vi.fn() } as never, forwarding as never, undefined, sessions,
      { summary: () => 'Ringkasan', fieldLabel: (key: string) => key, message: () => 'Diteruskan.', sharesContact: () => false, expired: () => null, start: () => ({ scope: 'short', fields: {}, asked_turns: 0, started_at: new Date().toISOString(), updated_at: new Date().toISOString() }) } as never,
      undefined, undefined, alerts as never);
  });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); });

  /** One customer message whose turn is about to be delivered. */
  const turn = async (patch: { category?: string; reason?: string | null; ago?: string } = {}) => {
    const conversation = (await client.query<{ id: string }>(
      `INSERT INTO conversations(chatbot_id, contact_id, channel, external_session_id, status, conversation_state, started_at, last_message_at)
       VALUES ($1, $2, 'whatsapp', 's1', 'AI_ACTIVE', '{}', now() - $3::interval, now() - $3::interval) RETURNING id`, [ids.chatbot, ids.contact, patch.ago ?? '5 minutes'])).rows[0]!.id;
    const inbound = randomUUID();
    await client.query(
      `INSERT INTO conversation_messages(id, conversation_id, channel, direction, role, message_type, content, created_at, external_message_id, processed_in_message_id)
       VALUES ($1::uuid, $2, 'whatsapp', 'INBOUND', 'USER', 'text', '{"type":"text","text":"Butuh pintu"}', now() - $3::interval, $4, $1::uuid)`, [inbound, conversation, patch.ago ?? '5 minutes', `t-${inbound}`]);
    const category = patch.category ?? 'HR';
    return { conversation_id: conversation, inbound_message_id: inbound, payload: {
      channel: 'whatsapp', session_id: 's1', external_message_id: `t-${inbound}`, sender: { id: number, name: 'Budi' },
      message: { type: 'text', text: 'Butuh pintu' }, timestamp: new Date().toISOString(),
    }, result: {
      classification: { category, others_reason: patch.reason ?? null, language: 'id', confidence: 'high', has_cv: false, needs_manual_review: false, flags: [], is_complaint: false, summary: 'Butuh pintu', product_category: null, product_confidence: 'unknown', product_reason: '' },
      route: { category, routing_key: category, pic: null },
      plan: {
        auto_reply: { send: true, text: 'Terima kasih, pesan Anda sudah kami terima.', language: 'id', includes_pic_contact: false },
        forward: { send: false, pic_id: null, reason: 'x', summary: null },
      },
    } } as never as Parameters<ChannelMessageService['complete']>[0];
  };
  const row = async (id: string) => (await client.query('SELECT auto_reply_status, pending_turn IS NOT NULL AS pending, forward_status FROM message_categorizations WHERE inbound_message_id = $1', [id])).rows[0];
  const age = (id: string, since: string) => client.query(`UPDATE message_categorizations SET pending_since = now() - $2::interval, pending_tried_at = now() - interval '10 minutes' WHERE inbound_message_id = $1`, [id, since]);

  it('keeps a failed reply and sends it once the gateway answers again', async () => {
    const one = await turn();
    gateway.send.mockRejectedValue(new Error('gateway down'));
    await expect(service.complete(one)).rejects.toThrow('Delivery incomplete');
    expect(await row(one.inbound_message_id)).toMatchObject({ auto_reply_status: 'FAILED', pending: true });

    gateway.send.mockClear().mockResolvedValue({ status: 201, body: {} });
    await service.sweepIntakes();
    expect(gateway.send, 'the queue is still trying').not.toHaveBeenCalled();
    await age(one.inbound_message_id, '3 hours');
    await service.sweepIntakes();
    expect(gateway.send).toHaveBeenCalledTimes(1);
    expect(await row(one.inbound_message_id)).toMatchObject({ auto_reply_status: 'SENT', pending: false });
    await service.sweepIntakes();
    expect(gateway.send).toHaveBeenCalledTimes(1);
  });

  it('hands an old one to the PIC with a note, without writing to the customer', async () => {
    const one = await turn();
    gateway.send.mockRejectedValue(new Error('gateway down'));
    await expect(service.complete(one)).rejects.toThrow();
    const history = new ConversationHistoryService(database as never);
    const waiting = await history.list({ not_answered: true, scope: { all: true } });
    expect(JSON.stringify(waiting)).toContain(one.conversation_id);

    await age(one.inbound_message_id, '20 hours');
    gateway.send.mockClear();
    await service.sweepIntakes();
    expect(forwarding.forwardToCategory).toHaveBeenCalledTimes(1);
    expect(forwarding.forwardToCategory.mock.calls[0]![0].summary).toContain('TIDAK sampai ke pelanggan');
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ reason: 'reply_undelivered' }));
    expect(await row(one.inbound_message_id)).toMatchObject({ pending: false, forward_status: 'SENT' });
  });

  it('forwards an unclear message whose question was never answered, once', async () => {
    const one = await turn({ category: 'OTHERS', reason: 'unclear', ago: '3 hours' });
    await service.complete(one);
    await client.query(`UPDATE conversations SET last_message_at = now() - interval '3 hours' WHERE id = $1`, [one.conversation_id]);
    await client.query(`UPDATE message_categorizations SET forward_status = 'WITHHELD' WHERE inbound_message_id = $1`, [one.inbound_message_id]);
    await service.sweepIntakes();
    await service.sweepIntakes();
    expect(forwarding.forwardToCategory).toHaveBeenCalledTimes(1);
    expect(forwarding.forwardToCategory.mock.calls[0]![0].summary).toContain('tidak menjawab selama 2 jam');
  });
});
