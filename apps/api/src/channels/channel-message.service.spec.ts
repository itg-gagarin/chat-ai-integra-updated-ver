import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CategoryClassification, IncomingMessage } from '@integra/shared';
import { runWithContext } from '../observability/request-context';
import { ChannelMessageService } from './channel-message.service';

const SENDER = '628000000001'; // synthetic placeholder; no real number in the repository

const payload = (patch: Partial<IncomingMessage['message']> = {}): IncomingMessage => ({
  channel: 'whatsapp', session_id: 'session-1', external_message_id: 'wa-1',
  sender: { id: SENDER, name: 'Budi' },
  message: { type: 'text', text: 'Ada meja kantor?', ...patch },
  timestamp: '2026-09-02T01:00:00Z',
});

const classification = (patch: Partial<CategoryClassification> = {}): CategoryClassification => ({
  category: 'SALES', language: 'id', confidence: 'high', has_cv: false,
  needs_manual_review: false, summary: 'Customer asks about desks.', ...patch,
});

const plan = (patch: Record<string, unknown> = {}) => ({
  auto_reply: {
    send: true, language: 'id', includes_pic_contact: true,
    text: 'Terima kasih, pesan Anda kami teruskan ke tim Sales.\n\nKontak PIC kami: Sales PIC - 628000000002',
  },
  forward: { send: true, pic_id: '11111111-1111-4111-8111-111111111111' },
  ...patch,
});

const orchestratorResult = (patch: Record<string, unknown> = {}) => ({
  classification: classification(), plan: plan(),
  debug: { model: 'claude-sonnet-5', latency_ms: 12, usage: { input_tokens: 900, output_tokens: 40 } },
  ...patch,
});

/**
 * A tiny stand-in for delivery_attempts that honours the (idempotency_key, kind) unique key,
 * so idempotency is exercised against real semantics instead of a call-order mock.
 */
function fakeDatabase() {
  const deliveries = new Map<string, { status: string }>();
  const messages = new Map<string, string>();
  let sequence = 0;
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (sql.includes('SELECT 1 FROM delivery_attempts')) {
      const row = deliveries.get(`${values[0]}|${values[1]}`);
      return { rows: row && row.status !== 'FAILED' ? [{ '?column?': 1 }] : [], rowCount: row && row.status !== 'FAILED' ? 1 : 0 };
    }
    if (sql.includes('INSERT INTO delivery_attempts')) {
      deliveries.set(`${values[1]}|${values[7]}`, { status: String(values[3]) });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO conversation_messages')) {
      const externalId = String(values[2]);
      // Mirrors conversation_messages_external_unique: the same key never yields a second row.
      const existing = messages.get(externalId);
      if (existing) return { rows: [{ id: existing }], rowCount: 1 };
      const id = `outbound-${++sequence}`;
      messages.set(externalId, id);
      return { rows: [{ id }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  return { query, deliveries, messages, insertedMessageCount: () => messages.size };
}

const forwardingOk = () => ({
  forwardToCategory: vi.fn().mockResolvedValue({ sent: true, kind: 'PIC_FORWARD', idempotency_key: 'forward-inbound-1-pic-1' }),
});

/** Stands in for the conversation's own state: status, intake progress, and what it is about. */
const fakeSessions = () => ({
  /** Read before a burst is moved, to see whether an intake was left running there. */
  load: vi.fn().mockResolvedValue(null),
  saveIntake: vi.fn().mockResolvedValue(undefined),
  saveHandover: vi.fn().mockResolvedValue(undefined),
  startNewMatter: vi.fn().mockResolvedValue('conversation-2'),
  expiredContactWindows: vi.fn().mockResolvedValue([]), expiredTakeovers: vi.fn().mockResolvedValue([]),
});

const service = (
  database: unknown, gateway: unknown, forwarding: unknown = forwardingOk(), sessions: unknown = fakeSessions(),
) => new ChannelMessageService(
  database as never, gateway as never, {} as never, forwarding as never, undefined as never, sessions as never,
);

const complete = (svc: ChannelMessageService, result: Record<string, unknown>, message?: Partial<IncomingMessage['message']>) =>
  svc.complete({ conversation_id: 'conversation-1', inbound_message_id: 'inbound-1', payload: payload(message), result });

describe('ChannelMessageService.complete', () => {
  let gateway: { send: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    gateway = { send: vi.fn().mockResolvedValue({ status: 201, body: { success: true, data: { message_id: 'gw-1' } } }) };
  });

  describe('the delivery plan', () => {
    it('sends one reply carrying the PIC contact, then forwards the content', async () => {
      const database = fakeDatabase();
      const forwarding = forwardingOk();
      const result = await complete(service(database, gateway, forwarding), orchestratorResult());

      // One message to the sender, not two: the contact line is already inside the reply text.
      expect(gateway.send).toHaveBeenCalledOnce();
      const [payload, key] = gateway.send.mock.calls[0]!;
      expect(payload).toEqual({
        to: `${SENDER}@s.whatsapp.net`, type: 'text',
        text: 'Terima kasih, pesan Anda kami teruskan ke tim Sales.\n\nKontak PIC kami: Sales PIC - 628000000002',
      });
      expect(key).toBe('reply-inbound-1');
      expect(forwarding.forwardToCategory).toHaveBeenCalledOnce();
      expect(result).toMatchObject({ completed: true, auto_reply: 'SENT', forward: 'SENT' });
      expect(result).not.toHaveProperty('pic_contact');
    });

    it('OTHERS: no auto-reply, still forwarded', async () => {
      const forwarding = forwardingOk();
      const result = await complete(service(fakeDatabase(), gateway, forwarding), orchestratorResult({
        classification: classification({ category: 'OTHERS', confidence: 'low', needs_manual_review: true }),
        plan: plan({ auto_reply: { send: false, text: null, includes_pic_contact: false, reason: 'category_has_no_auto_reply' } }),
      }));
      expect(gateway.send).not.toHaveBeenCalled();
      expect(forwarding.forwardToCategory).toHaveBeenCalledOnce();
      expect(result).toMatchObject({ completed: true, auto_reply: 'SKIPPED', forward: 'SENT' });
    });

    it('EXIM: still one message to the sender, then the forward', async () => {
      const order: string[] = [];
      const gatewayOrdered = { send: vi.fn(async () => { order.push('reply'); return { status: 201, body: { success: true, data: { message_id: 'gw-1' } } }; }) };
      const forwarding = { forwardToCategory: vi.fn(async () => { order.push('forward'); return { sent: true }; }) };
      const result = await complete(service(fakeDatabase(), gatewayOrdered, forwarding), orchestratorResult({
        classification: classification({ category: 'EXIM' }),
      }));
      expect(order).toEqual(['reply', 'forward']);
      expect(gatewayOrdered.send).toHaveBeenCalledOnce();
      expect(result).toMatchObject({ auto_reply: 'SENT', forward: 'SENT' });
    });

    it('JOB without a CV still forwards — FR-05 was withdrawn', async () => {
      const forwarding = forwardingOk();
      const result = await complete(service(fakeDatabase(), gateway, forwarding), orchestratorResult({
        classification: classification({ category: 'JOB', has_cv: false }),
      }));
      expect(forwarding.forwardToCategory).toHaveBeenCalledOnce();
      expect(gateway.send).toHaveBeenCalledOnce();
      expect(result).toMatchObject({ completed: true, auto_reply: 'SENT', forward: 'SENT' });
    });

    it('passes the inbound attachment metadata to the forwarding service', async () => {
      const forwarding = forwardingOk();
      await complete(service(fakeDatabase(), gateway, forwarding), orchestratorResult({
        classification: classification({ category: 'JOB', has_cv: true }),
      }), { type: 'document', text: undefined, media_url: 'https://gw.test/media/1', mime_type: 'application/pdf' });
      expect(forwarding.forwardToCategory.mock.calls[0]![0]).toMatchObject({
        attachment: { type: 'document', mime_type: 'application/pdf', media_url: 'https://gw.test/media/1' },
      });
    });

    it('writes the categorization row keyed on the inbound message', async () => {
      const database = fakeDatabase();
      await complete(service(database, gateway), orchestratorResult());
      const insert = database.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO message_categorizations'))!;
      expect(insert[0]).toContain('ON CONFLICT (inbound_message_id) DO UPDATE');
      expect(insert[1]).toEqual(expect.arrayContaining(['conversation-1', 'inbound-1', 'SALES', 'high', 'id']));
      const update = database.query.mock.calls.find(([sql]) => String(sql).includes('UPDATE message_categorizations'))!;
      expect(update[1]).toEqual(['inbound-1', 'SENT', 'SENT', null]);
    });

    it('saves which labelled examples the classifier was shown, ids and similarities only (2026-11-04)', async () => {
      const database = fakeDatabase();
      const used = [{ id: 'aaaaaaaa-0000-4000-8000-00000000000a', similarity: 0.912, text: 'never stored' }, { id: 'not-a-uuid', similarity: 1 }];
      await complete(service(database, gateway), orchestratorResult({ classification: { ...classification(), labelled_examples: used } as never }));
      const insert = database.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO message_categorizations'))!;
      expect(insert[0]).toContain('labelled_examples = EXCLUDED.labelled_examples');
      expect((insert[1] as unknown[]).at(-2)).toBe(JSON.stringify([{ id: 'aaaaaaaa-0000-4000-8000-00000000000a', similarity: 0.912 }]));
      // A classification without examples stores an empty list.
      const plain = fakeDatabase();
      await complete(service(plain, gateway), orchestratorResult());
      expect((plain.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO message_categorizations'))![1] as unknown[]).at(-2)).toBe('[]');
    });

    it('SALES product desk: forwards to the routed desk, not the bare category', async () => {
      const forwarding = forwardingOk();
      await complete(service(fakeDatabase(), gateway, forwarding), orchestratorResult({
        route: { category: 'SALES', routing_key: 'SALES_DOORS', product_group: { code: 'DOORS', label: 'Pintu' }, product_fallback_reason: null },
      }));
      expect(forwarding.forwardToCategory.mock.calls[0]![0]).toMatchObject({
        category: 'SALES', routing_key: 'SALES_DOORS', routing_label: 'Pintu',
        preferred_pic_id: '11111111-1111-4111-8111-111111111111',
      });
    });

    it('forwards a misconduct report, and a follow-up relayed under it, on the HR_MISCONDUCT desk of record (2026-12-11)', async () => {
      // The forwarding service drops the CC/BCC copies on that key; this holds the channel layer to passing it.
      for (const conversation of [{ mode: 'single_shot', new_matter: false }, { mode: 'relay', new_matter: false, label_source: 'conversation' }]) {
        const forwarding = forwardingOk();
        await complete(service(fakeDatabase(), gateway, forwarding), orchestratorResult({
          classification: classification({ category: 'HR', flags: conversation.mode === 'relay' ? [] : ['misconduct_report'] }),
          route: { category: 'HR', routing_key: 'HR_MISCONDUCT', product_group: null, product_fallback_reason: 'not_sales' },
          conversation,
        }));
        expect(forwarding.forwardToCategory.mock.calls[0]![0]).toMatchObject({ category: 'HR', routing_key: 'HR_MISCONDUCT' });
      }
    });

    it('without a route, forwards to the category desk', async () => {
      const forwarding = forwardingOk();
      await complete(service(fakeDatabase(), gateway, forwarding), orchestratorResult({ classification: classification({ category: 'HR' }) }));
      expect(forwarding.forwardToCategory.mock.calls[0]![0]).toMatchObject({ category: 'HR', routing_key: 'HR', routing_label: null });
    });

    it('records the PIC that actually received the forward, not only the planned one', async () => {
      const database = fakeDatabase();
      const standby = '22222222-2222-4222-8222-222222222222';
      const forwarding = { forwardToCategory: vi.fn().mockResolvedValue({ sent: true, kind: 'PIC_FORWARD', pic: { id: standby } }) };
      await complete(service(database, gateway, forwarding), orchestratorResult());
      const update = database.query.mock.calls.find(([sql]) => String(sql).includes('UPDATE message_categorizations'))!;
      expect(update[0]).toContain('pic_id = COALESCE($4, pic_id)');
      expect(update[1]).toEqual(['inbound-1', 'SENT', 'SENT', standby]);
    });

    it('UNROUTED: records it and completes the job instead of retrying', async () => {
      const database = fakeDatabase();
      const forwarding = { forwardToCategory: vi.fn().mockResolvedValue({ sent: false, unrouted: true, kind: 'PIC_FORWARD', error: 'No active PIC' }) };
      const result = await complete(service(database, gateway, forwarding), orchestratorResult());
      expect(result).toMatchObject({ completed: true, auto_reply: 'SENT', forward: 'UNROUTED' });
      const update = database.query.mock.calls.find(([sql]) => String(sql).includes('UPDATE message_categorizations'))!;
      expect(update[1]).toEqual(['inbound-1', 'SENT', 'UNROUTED', null]);
    });

    it('forwards even when the orchestrator found no PIC for the desk', async () => {
      const forwarding = forwardingOk();
      await complete(service(fakeDatabase(), gateway, forwarding), orchestratorResult({
        plan: plan({ forward: { send: true, pic_id: null, reason: 'no_active_pic' } }),
      }));
      expect(forwarding.forwardToCategory.mock.calls[0]![0]).toMatchObject({ preferred_pic_id: null });
    });

    it('closes the conversation once the customer has been sent the PIC contact (2026-10-14)', async () => {
      // The assistant's part ends when the customer has a name and a number. The matter is still
      // recorded on the closed conversation; the customer's next message starts a fresh one.
      const sessions = fakeSessions();
      const result = await complete(service(fakeDatabase(), gateway, forwardingOk(), sessions), orchestratorResult());

      expect(sessions.saveHandover).toHaveBeenCalledWith('conversation-1', expect.objectContaining({
        close: true,
        matter: expect.objectContaining({ category: 'SALES', routing_key: 'SALES' }),
      }));
      expect(result).toMatchObject({ completed: true, auto_reply: 'SENT', forward: 'SENT' });
    });

    it('sends nothing after the contact was given, and leaves the CONTACT_SENT conversation alone', async () => {
      const sessions = fakeSessions();
      const forwarding = forwardingOk();
      const database = fakeDatabase();
      const result = await complete(service(database, gateway, forwarding, sessions), orchestratorResult({
        plan: plan({
          auto_reply: { send: false, text: null, includes_pic_contact: false, reason: 'closed_follow_up_silent' },
          forward: { send: false, pic_id: null, reason: 'closed_after_contact' },
        }),
        conversation: { mode: 'redirect', new_matter: false, label_source: 'conversation' },
      }));

      expect(result).toMatchObject({ completed: true, auto_reply: 'SKIPPED', forward: 'SKIPPED' });
      // Recorded as labelled from the conversation, so reports can tell it from a classified message.
      const insert = database.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO message_categorizations'))!;
      expect(insert[1]![17]).toBe('conversation');
      expect(gateway.send).not.toHaveBeenCalled();
      expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
      expect(sessions.saveHandover).not.toHaveBeenCalled();
      expect(sessions.saveIntake).not.toHaveBeenCalled();
    });

    it('records an OTHERS message the policy keeps from the PIC as WITHHELD, and leaves the conversation open', async () => {
      const sessions = fakeSessions();
      const forwarding = forwardingOk();
      const database = fakeDatabase();
      const result = await complete(service(database, gateway, forwarding, sessions), orchestratorResult({
        classification: classification({ category: 'OTHERS', others_reason: 'greeting', confidence: 'low' }),
        plan: plan({
          auto_reply: { send: false, text: null, includes_pic_contact: false, reason: 'others_reason_is_silent' },
          forward: { send: false, pic_id: null, reason: 'others_reason_not_forwarded' },
        }),
      }));

      // Not FAILED, so nothing retries it, and not SKIPPED, so nobody mistakes it for an accident.
      expect(result).toMatchObject({ completed: true, forward: 'WITHHELD' });
      expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
      const status = database.query.mock.calls.find(([sql]) => String(sql).includes('UPDATE message_categorizations SET'))!;
      expect(status[1]).toContain('WITHHELD');
      // Nobody was handed anything: the next message from this customer continues the same conversation.
      expect(sessions.saveHandover).not.toHaveBeenCalled();
    });

    it('keeps a silent OTHERS open to relay follow-ups, because no contact was given', async () => {
      const sessions = fakeSessions();
      await complete(service(fakeDatabase(), gateway, forwardingOk(), sessions), orchestratorResult({
        classification: classification({ category: 'OTHERS', others_reason: 'spam', confidence: 'high' }),
        plan: plan({ auto_reply: { send: false, text: null, includes_pic_contact: false, reason: 'others_reason_is_silent' } }),
      }));
      expect(sessions.saveHandover).toHaveBeenCalledWith('conversation-1', expect.objectContaining({ close: false }));
    });

    it('does not hand over while any step is still failing, so the retry can finish the job', async () => {
      // The forward may well have gone through, but the customer's acknowledgement did not. A
      // conversation marked handed over here would put the retry into relay mode, and the
      // acknowledgement would never be sent at all.
      const sessions = fakeSessions();
      const failing = { send: vi.fn().mockRejectedValue(new Error('WA Gateway unavailable after retries')) };
      await expect(complete(service(fakeDatabase(), failing, forwardingOk(), sessions), orchestratorResult()))
        .rejects.toThrow(/auto_reply failed/);
      expect(sessions.saveHandover).not.toHaveBeenCalled();
      expect(sessions.saveIntake).not.toHaveBeenCalled();
    });

    it('records intake progress without forwarding anything yet', async () => {
      const sessions = fakeSessions();
      const forwarding = forwardingOk();
      const state = { scope: 'short', fields: { items: 'lemari' }, asked_turns: 1, started_at: 'x', updated_at: 'y' };
      await complete(service(fakeDatabase(), gateway, forwarding, sessions), orchestratorResult({
        plan: plan({ forward: { send: false }, auto_reply: { send: true, text: 'Boleh kami tanyakan beberapa hal?', includes_pic_contact: false } }),
        conversation: { mode: 'intake_ask', new_matter: false, intake_state: state },
      }));

      expect(sessions.saveIntake).toHaveBeenCalledWith('conversation-1', state, null);
      // Deferring the forward is the whole feature: the PIC hears about this once, with detail.
      expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
      expect(sessions.saveHandover).not.toHaveBeenCalled();
    });

    it('puts the collected checklist in front of the summary the PIC reads', async () => {
      const forwarding = forwardingOk();
      await complete(service(fakeDatabase(), gateway, forwarding), orchestratorResult({
        plan: plan({ forward: { send: true, pic_id: '11111111-1111-4111-8111-111111111111', summary: '- Produk: lemari\n- Jumlah: 50' } }),
        conversation: { mode: 'handover', new_matter: false, handover_reason: 'complete', summary: '- Produk: lemari' },
      }));
      expect(forwarding.forwardToCategory.mock.calls[0]![0].summary).toBe('- Produk: lemari\n- Jumlah: 50\nCustomer asks about desks.');
    });

    it('moves a changed subject into a conversation of its own before recording anything', async () => {
      const sessions = fakeSessions();
      const database = fakeDatabase();
      await complete(service(database, gateway, forwardingOk(), sessions), orchestratorResult({
        classification: classification({ category: 'JOB' }),
        conversation: { mode: 'single_shot', new_matter: true },
      }));

      expect(sessions.startNewMatter).toHaveBeenCalledWith('conversation-1', 'inbound-1');
      // Everything after the move belongs to the new conversation, categorization included.
      const insert = database.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO message_categorizations'))!;
      expect(insert[1]![0]).toBe('conversation-2');
      expect(sessions.saveHandover.mock.calls[0]![0]).toBe('conversation-2');
    });

    it('forwards an interrupted intake before moving the burst away from it', async () => {
      // The buyer answered two questions and then asked about something else. Those answers are
      // a real enquiry; closing the conversation around them would lose it, and the sweeper
      // would never see it again because the status is no longer INTAKE.
      const sessions = Object.assign(fakeSessions(), {
        load: vi.fn().mockResolvedValue({
          conversation_id: 'conversation-1', status: 'INTAKE', matter: null,
          intake: { scope: 'short', fields: { items: 'lemari pakaian' }, asked_turns: 1, started_at: 'x', updated_at: 'y' },
          last_message_at: null,
        }),
      });
      const forwarding = forwardingOk();
      const intake = {
        expired: vi.fn().mockReturnValue(null),
        summary: vi.fn().mockReturnValue('- Produk: lemari pakaian'),
        message: vi.fn().mockReturnValue('Baik, kami teruskan.'),
        start: vi.fn(),
        namesProduct: vi.fn((state: { fields: Record<string, string> }) => Boolean(state.fields.items)),
      };
      // The real delivery bookkeeping, plus the one lookup the forced handover makes.
      const base = fakeDatabase();
      const database = {
        query: vi.fn(async (sql: string, values: unknown[] = []) => {
          if (sql.includes('FROM message_categorizations mc')) {
            return { rows: [{
              inbound_message_id: 'inbound-0', category: 'SALES', routing_key: 'SALES', summary: 'Wants wardrobes.',
              language: 'id', needs_manual_review: false, content: { type: 'text', text: 'Butuh lemari' },
              channel: 'whatsapp', external_id: '628000000001', display_name: 'Budi',
            }], rowCount: 1 };
          }
          return base.query(sql, values);
        }),
      };
      const service = new ChannelMessageService(
        database as never, gateway as never, {} as never, forwarding as never,
        undefined as never, sessions as never, intake as never, { withPicContact: (text: string) => text } as never,
      );

      await service.complete({
        conversation_id: 'conversation-1', inbound_message_id: 'inbound-1', payload: payload(),
        result: orchestratorResult({
          classification: classification({ category: 'JOB' }),
          conversation: { mode: 'single_shot', new_matter: true },
        }),
      });

      // The abandoned SALES answers go to a PIC first, then the JOB message moves out.
      expect(forwarding.forwardToCategory.mock.calls[0]![0]).toMatchObject({ inbound_message_id: 'inbound-0', category: 'SALES' });
      expect(sessions.startNewMatter).toHaveBeenCalledWith('conversation-1', 'inbound-1');
      // The buyer is not told twice: the new matter's own reply is already going out.
      expect(gateway.send).toHaveBeenCalledTimes(1);
    });

    it('does not send Sales an interrupted intake that never learned the product', async () => {
      // "Do you export to the US?", then "I have logistics matters to consult about": the intake
      // collected only a country, and the sender turned out to be a forwarder.
      const sessions = Object.assign(fakeSessions(), {
        load: vi.fn().mockResolvedValue({
          conversation_id: 'conversation-1', status: 'INTAKE', matter: null,
          intake: { scope: 'full', fields: { export_market: 'US' }, asked_turns: 1, started_at: 'x', updated_at: 'y' },
          last_message_at: null,
        }),
      });
      const forwarding = forwardingOk();
      const intake = { namesProduct: vi.fn(() => false), expired: vi.fn(), summary: vi.fn(), message: vi.fn(), start: vi.fn() };
      const service = new ChannelMessageService(
        fakeDatabase() as never, gateway as never, {} as never, forwarding as never,
        undefined as never, sessions as never, intake as never, { withPicContact: (text: string) => text } as never,
      );

      await service.complete({
        conversation_id: 'conversation-1', inbound_message_id: 'inbound-1', payload: payload(),
        result: orchestratorResult({
          classification: classification({ category: 'EXIM' }),
          conversation: { mode: 'single_shot', new_matter: true },
        }),
      });

      // Only the EXIM message is forwarded; nothing about the abandoned intake reaches Sales.
      expect(forwarding.forwardToCategory).toHaveBeenCalledTimes(1);
      expect(forwarding.forwardToCategory.mock.calls[0]![0]).toMatchObject({ inbound_message_id: 'inbound-1', category: 'EXIM' });
      expect(intake.summary).not.toHaveBeenCalled();
      // The message still moves into a conversation of its own.
      expect(sessions.startNewMatter).toHaveBeenCalledWith('conversation-1', 'inbound-1');
    });

    it('relays a follow-up without replying or changing the conversation', async () => {
      const sessions = fakeSessions();
      const forwarding = forwardingOk();
      await complete(service(fakeDatabase(), gateway, forwarding, sessions), orchestratorResult({
        plan: plan({ auto_reply: { send: false, text: null, includes_pic_contact: false, reason: 'handed_over_relay' } }),
        conversation: { mode: 'relay', new_matter: false },
      }));

      expect(gateway.send).not.toHaveBeenCalled();
      expect(forwarding.forwardToCategory).toHaveBeenCalled();
      expect(sessions.saveHandover).not.toHaveBeenCalled();
      expect(sessions.saveIntake).not.toHaveBeenCalled();
    });

    it('no longer touches handoff_status, WAITING_HUMAN or assigned_department', async () => {
      const database = fakeDatabase();
      await complete(service(database, gateway), orchestratorResult());
      const sql = database.query.mock.calls.map(([statement]) => String(statement)).join('\n');
      expect(sql).not.toContain('WAITING_HUMAN');
      expect(sql).not.toContain('handoff_status');
      expect(sql).not.toContain('assigned_department');
      // Read by the take-over guard, but never written here: the session service owns it.
      const writes = database.query.mock.calls.map(([statement]) => String(statement)).filter((statement) => /\b(UPDATE|INSERT)\b/.test(statement));
      expect(writes.join('\n')).not.toContain('conversation_state');
    });
  });

  describe('bug (a): a transient gateway failure stays retryable', () => {
    it('records FAILED, throws so the job retries, then succeeds on the second attempt', async () => {
      const database = fakeDatabase();
      const failing = { send: vi.fn().mockRejectedValue(new Error('WA Gateway unavailable after retries')) };

      // Attempt 1: the gateway is down.
      await expect(complete(service(database, failing), orchestratorResult())).rejects.toThrow(/auto_reply failed/);
      expect(database.deliveries.get('reply-inbound-1|AUTO_REPLY')).toEqual({ status: 'FAILED' });

      // Attempt 2, same job: the FAILED row must NOT be read as a duplicate.
      const result = await complete(service(database, gateway), orchestratorResult());
      expect(gateway.send).toHaveBeenCalledOnce();
      expect(result).toMatchObject({ completed: true, auto_reply: 'SENT' });
      expect(database.deliveries.get('reply-inbound-1|AUTO_REPLY')).toEqual({ status: 'SENT' });
    });

    it('does not resend once the delivery has settled', async () => {
      const database = fakeDatabase();
      await complete(service(database, gateway), orchestratorResult());
      await complete(service(database, gateway), orchestratorResult());
      expect(gateway.send).toHaveBeenCalledOnce();
    });

    it('scopes the duplicate probe to the delivery kind (bug c)', async () => {
      const database = fakeDatabase();
      await complete(service(database, gateway), orchestratorResult());
      const probe = database.query.mock.calls.find(([sql]) => String(sql).includes('SELECT 1 FROM delivery_attempts'))!;
      expect(probe[0]).toContain('kind = $2');
      expect(probe[0]).toContain("status <> 'FAILED'");
      expect(probe[1]).toEqual(['reply-inbound-1', 'AUTO_REPLY']);
    });

    it('records the delivery so a retry updates the row instead of inserting a second one', async () => {
      const database = fakeDatabase();
      await complete(service(database, gateway), orchestratorResult());
      const insert = database.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO delivery_attempts'))!;
      expect(insert[0]).toContain('ON CONFLICT (idempotency_key, kind) DO UPDATE');
      expect(insert[1]![7]).toBe('AUTO_REPLY');
    });

    it('reports a failed forward and lets the job retry it', async () => {
      const forwarding = { ...forwardingOk(), forwardToCategory: vi.fn().mockResolvedValue({ sent: false, error: 'gateway down' }) };
      await expect(complete(service(fakeDatabase(), gateway, forwarding), orchestratorResult())).rejects.toThrow(/forward failed/);
    });
  });

  describe('bug (b): a retry must not duplicate the ASSISTANT message', () => {
    it('reuses the same outbound row across a failed attempt and its retry', async () => {
      const database = fakeDatabase();
      const failing = { send: vi.fn().mockRejectedValue(new Error('WA Gateway unavailable after retries')) };

      await expect(complete(service(database, failing), orchestratorResult())).rejects.toThrow();
      const afterFirst = database.insertedMessageCount();
      await complete(service(database, gateway), orchestratorResult());

      expect(afterFirst).toBe(1);
      expect(database.insertedMessageCount()).toBe(1);
    });

    it('gives the outbound row a deterministic external_message_id guarded by the unique index', async () => {
      const database = fakeDatabase();
      await complete(service(database, gateway), orchestratorResult());
      const insert = database.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO conversation_messages'))!;
      expect(insert[0]).toContain('ON CONFLICT (channel, external_message_id) WHERE external_message_id IS NOT NULL DO UPDATE');
      expect(insert[1]![2]).toBe('reply-inbound-1');
    });

    it('survives four consecutive attempts with exactly one outbound row and one send', async () => {
      const database = fakeDatabase();
      for (let attempt = 0; attempt < 4; attempt += 1) await complete(service(database, gateway), orchestratorResult());
      expect(database.insertedMessageCount()).toBe(1);
      expect(gateway.send).toHaveBeenCalledOnce();
    });
  });

  it('stops early when the orchestrator produced no classification', async () => {
    const database = fakeDatabase();
    const result = await complete(service(database, gateway), {});
    expect(result).toEqual({ completed: false, reason: 'no_classification' });
    expect(gateway.send).not.toHaveBeenCalled();
  });

  describe('an OTHERS conversation the customer then explains (2026-10-30)', () => {
    const SUPPLIER_PIC = { id: '55555555-5555-4555-8555-555555555555', name: 'Supplier PIC' };
    const video = (n: number, earlier = true) => ({
      content: { type: 'video', media_url: `https://chat.api.co.id/media/v${n}.mp4`, mime_type: 'video/mp4' }, message_type: 'video', earlier,
    });
    /** The conversation's three uncaptioned videos and the OTHERS categorization they were filed under. */
    function clarifyingDatabase() {
      const base = fakeDatabase();
      const query = vi.fn(async (sql: string, values: unknown[] = []) => {
        if (sql.includes('AS earlier')) return { rows: [video(1), video(2), video(3)], rowCount: 3 };
        if (sql.includes("mc.category = 'OTHERS' AND mc.inbound_message_id <>")) {
          return { rows: [{ category: 'OTHERS', others_reason: 'media_no_caption', label_source: 'classifier', at: '2026-10-30T03:09:00Z' }], rowCount: 1 };
        }
        return base.query(sql, values);
      });
      return { ...base, query };
    }
    const clarifying = (conversation: Record<string, unknown> = {}, forward: Record<string, unknown> = { send: true, pic_id: SUPPLIER_PIC.id }) => orchestratorResult({
      classification: classification({ category: 'SUPPLIER', summary: 'Drawer slide maker offers supply.' }),
      route: { category: 'SUPPLIER', routing_key: 'SUPPLIER', pic: SUPPLIER_PIC },
      plan: plan({
        auto_reply: { send: true, text: 'Terima kasih, penawaran Anda kami teruskan ke tim Purchasing.', includes_pic_contact: false },
        forward,
      }),
      conversation: { mode: 'single_shot', new_matter: false, refined_from: 'OTHERS', earlier_attachments: true, ...conversation },
    });
    const logged = (svc: ChannelMessageService) =>
      vi.spyOn((svc as unknown as { logger: { log: (line: string) => void } }).logger, 'log').mockImplementation(() => undefined);

    it('stays one conversation: answers, forwards with the earlier files, and replaces the matter', async () => {
      const database = clarifyingDatabase();
      const sessions = fakeSessions();
      const forwarding = { forwardToCategory: vi.fn().mockResolvedValue({ sent: true, pic: SUPPLIER_PIC, kind: 'PIC_FORWARD', idempotency_key: 'k' }) };
      const svc = service(database, gateway, forwarding, sessions);
      const log = logged(svc);

      const result = await complete(svc, clarifying(), { type: 'text', text: 'Kami pabrik rel geser dan engsel' });

      expect(result).toMatchObject({ completed: true, auto_reply: 'SENT', forward: 'SENT' });
      // Not split: nothing moves to a new conversation, and the old one is not closed.
      expect(sessions.startNewMatter).not.toHaveBeenCalled();
      expect(gateway.send).toHaveBeenCalledOnce();
      const forward = forwarding.forwardToCategory.mock.calls[0]![0];
      expect(forward).toMatchObject({ conversation_id: 'conversation-1', category: 'SUPPLIER', preferred_pic_id: SUPPLIER_PIC.id });
      expect(forward.attachments).toEqual([1, 2, 3].map((n) => ({
        type: 'video', mime_type: 'video/mp4', media_url: `https://chat.api.co.id/media/v${n}.mp4`, filename: null, earlier: true,
      })));
      // Matter and status replaced in the same conversation, with the clarification on record.
      expect(sessions.saveHandover).toHaveBeenCalledWith('conversation-1', expect.objectContaining({
        close: false,
        matter: expect.objectContaining({ category: 'SUPPLIER', routing_key: 'SUPPLIER', pic_id: SUPPLIER_PIC.id, pic_name: 'Supplier PIC' }),
        refined: expect.objectContaining({ from: 'OTHERS', others_reason: 'media_no_caption', to: 'SUPPLIER', inbound_message_id: 'inbound-1' }),
      }));
      const event = log.mock.calls.map(([line]) => JSON.parse(line)).find((line) => line.event === 'conversation_refined');
      expect(event).toMatchObject({
        conversation_id: 'conversation-1', inbound_message_id: 'inbound-1', from: 'OTHERS', others_reason: 'media_no_caption', to: 'SUPPLIER',
        session_state: 'handed_over',
      });
    });

    it('records nothing while the forward is still failing, so the retry clarifies it again', async () => {
      const sessions = fakeSessions();
      const forwarding = { forwardToCategory: vi.fn().mockResolvedValue({ sent: false, pic: SUPPLIER_PIC, kind: 'PIC_FORWARD', idempotency_key: 'k', error: 'SMTP 421' }) };
      const svc = service(clarifyingDatabase(), gateway, forwarding, sessions);
      const log = logged(svc);
      await expect(complete(svc, clarifying())).rejects.toThrow(/forward failed/);
      expect(sessions.saveHandover).not.toHaveBeenCalled();
      expect(log.mock.calls.some(([line]) => line.includes('conversation_refined'))).toBe(false);
    });

    it('starts an intake in the same conversation, holding the files for its handover', async () => {
      const sessions = fakeSessions();
      const forwarding = forwardingOk();
      const state = { scope: 'short', fields: { items: 'lemari' }, asked_turns: 1, started_at: 'x', updated_at: 'y' };
      const svc = service(clarifyingDatabase(), gateway, forwarding, sessions);
      const log = logged(svc);
      await complete(svc, clarifying({ mode: 'intake_ask', earlier_attachments: false, intake_state: state }, { send: false }));

      expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
      expect(sessions.startNewMatter).not.toHaveBeenCalled();
      expect(sessions.saveIntake).toHaveBeenCalledWith('conversation-1', state, expect.objectContaining({ from: 'OTHERS', to: 'SUPPLIER' }));
      expect(log.mock.calls.some(([line]) => line.includes('"event":"conversation_refined"') && line.includes('"session_state":"intake"'))).toBe(true);
    });

    it('forwards an ordinary message with its one attachment, as before', async () => {
      const database = clarifyingDatabase();
      const forwarding = forwardingOk();
      await complete(service(database, gateway, forwarding), orchestratorResult(), { type: 'image', media_url: 'https://chat.api.co.id/media/a.jpg' });
      const forward = forwarding.forwardToCategory.mock.calls[0]![0];
      expect(forward).not.toHaveProperty('attachments');
      expect(forward.attachment).toMatchObject({ type: 'image', media_url: 'https://chat.api.co.id/media/a.jpg' });
      expect(database.query.mock.calls.some(([sql]) => String(sql).includes('AS earlier'))).toBe(false);
    });
  });

  describe('an unclear conversation handed to the General PIC after its questions (2026-10-30)', () => {
    const GENERAL_PIC = { id: '22222222-2222-4222-8222-222222222222', name: 'General PIC', category: 'OTHERS', routing_key: 'OTHERS' };
    const SUMMARY = 'Diteruskan otomatis: setelah 2 pertanyaan klarifikasi, kebutuhan pelanggan belum bisa ditentukan.\nPesan pelanggan sebelumnya:\n1. "Mohon info alat berat"';
    const escalation = () => orchestratorResult({
      classification: classification({ category: 'OTHERS', others_reason: 'unclear', confidence: 'low', needs_manual_review: true, summary: 'Menanyakan tim lelang.' }),
      route: { category: 'OTHERS', routing_key: 'OTHERS', pic: GENERAL_PIC },
      plan: plan({
        auto_reply: { send: true, text: 'Baik, pesan Anda kami teruskan ke tim kami agar dapat ditindaklanjuti langsung.', includes_pic_contact: false, reason: 'others_unclear_handover' },
        forward: { send: true, pic_id: GENERAL_PIC.id, reason: 'unclear_escalated', summary: SUMMARY },
      }),
      conversation: { mode: 'single_shot', new_matter: false, escalation: { reason: 'unclear_escalated', asked: 2 } },
    });
    const forwardingTo = () => ({
      forwardToCategory: vi.fn().mockResolvedValue({ sent: true, pic: GENERAL_PIC, kind: 'PIC_FORWARD', idempotency_key: `forward-inbound-1-${GENERAL_PIC.id}` }),
    });

    it('tells the customer, forwards to the General PIC with the earlier messages, and hands the conversation over', async () => {
      const sessions = fakeSessions();
      const forwarding = forwardingTo();
      const result = await complete(service(fakeDatabase(), gateway, forwarding, sessions), escalation(), { text: 'Tim lelang alat berat' });

      expect(gateway.send).toHaveBeenCalledOnce();
      expect(gateway.send.mock.calls[0]![0].text).toBe('Baik, pesan Anda kami teruskan ke tim kami agar dapat ditindaklanjuti langsung.');
      expect(forwarding.forwardToCategory).toHaveBeenCalledOnce();
      const forward = forwarding.forwardToCategory.mock.calls[0]![0];
      expect(forward).toMatchObject({ category: 'OTHERS', routing_key: 'OTHERS', preferred_pic_id: GENERAL_PIC.id, text: 'Tim lelang alat berat' });
      expect(forward.summary).toBe(`${SUMMARY}\nMenanyakan tim lelang.`);
      expect(result).toMatchObject({ completed: true, auto_reply: 'SENT', forward: 'SENT' });
      expect(sessions.saveHandover).toHaveBeenCalledWith('conversation-1', expect.objectContaining({
        close: false,
        matter: expect.objectContaining({ category: 'OTHERS', routing_key: 'OTHERS', pic_id: GENERAL_PIC.id, pic_name: 'General PIC' }),
        escalated: expect.objectContaining({ reason: 'unclear_escalated', asked: 2, inbound_message_id: 'inbound-1' }),
      }));
    });

    it('sends one email however often the job runs: a retry finds the forward already delivered', async () => {
      const database = fakeDatabase();
      const sessions = fakeSessions();
      // The real forwarder answers a second attempt with `duplicate`, keyed on the inbound message and the PIC.
      const forwarding = { forwardToCategory: vi.fn()
        .mockResolvedValueOnce({ sent: true, pic: GENERAL_PIC, kind: 'PIC_FORWARD', idempotency_key: 'k' })
        .mockResolvedValue({ sent: false, duplicate: true, pic: GENERAL_PIC, kind: 'PIC_FORWARD', idempotency_key: 'k' }) };
      const svc = service(database, gateway, forwarding, sessions);
      await complete(svc, escalation());
      const again = await complete(svc, escalation());
      expect(again).toMatchObject({ completed: true, auto_reply: 'SENT', forward: 'SENT' });
      // The reply is not sent twice either: its key is already SENT.
      expect(gateway.send).toHaveBeenCalledOnce();
      expect(database.insertedMessageCount()).toBe(1);
    });

    it('records nothing while the forward is still failing, so the retry escalates again', async () => {
      const sessions = fakeSessions();
      const failing = { forwardToCategory: vi.fn().mockResolvedValue({ sent: false, pic: GENERAL_PIC, kind: 'PIC_FORWARD', idempotency_key: 'k', error: 'smtp down' }) };
      await expect(complete(service(fakeDatabase(), gateway, failing, sessions), escalation())).rejects.toThrow(/forward failed/);
      expect(sessions.saveHandover).not.toHaveBeenCalled();
    });
  });
});

describe('ChannelMessageService.resendForward', () => {
  const INBOUND = '33333333-3333-4333-8333-333333333333';
  const PIC = '44444444-4444-4444-8444-444444444444';
  const stored = (patch: Record<string, unknown> = {}) => ({
    category: 'SALES', routing_key: 'SALES_DOORS', summary: 'Asks for hotel doors.', needs_manual_review: false,
    language: 'id', forward_status: 'UNROUTED', content: { type: 'text', text: 'Butuh 120 pintu hotel' },
    external_id: SENDER, display_name: 'Budi', ...patch,
  });
  const databaseWith = (row: Record<string, unknown> | null) => ({
    query: vi.fn(async (sql: string) => (String(sql).includes('FROM message_categorizations mc')
      ? { rows: row ? [row] : [], rowCount: row ? 1 : 0 }
      : { rows: [], rowCount: 1 })),
  });
  const resend = (database: unknown, forwarding: unknown) =>
    new ChannelMessageService(database as never, {} as never, {} as never, forwarding as never).resendForward('conversation-1', INBOUND);

  it('rebuilds the forward from the stored categorization and records who got it', async () => {
    const database = databaseWith(stored());
    const forwarding = { forwardToCategory: vi.fn().mockResolvedValue({ sent: true, pic: { id: PIC, name: 'Doors PIC' } }) };
    const result = await resend(database, forwarding);

    expect(forwarding.forwardToCategory).toHaveBeenCalledWith(
      expect.objectContaining({ inbound_message_id: INBOUND, category: 'SALES', routing_key: 'SALES_DOORS', text: 'Butuh 120 pintu hotel' }),
      { wa_number: SENDER, name: 'Budi' },
    );
    const update = database.query.mock.calls.find(([sql]) => String(sql).includes('UPDATE message_categorizations'))!;
    expect(update[1]).toEqual([INBOUND, 'SENT', PIC]);
    expect(result).toEqual({ forward_status: 'SENT', pic_name: 'Doors PIC', error: null });
  });

  it('resends a misconduct report on its stored HR_MISCONDUCT key, so it goes out again without copies (2026-12-11)', async () => {
    const forwarding = { forwardToCategory: vi.fn().mockResolvedValue({ sent: true, pic: { id: PIC, name: 'HR PIC' } }) };
    await resend(databaseWith(stored({ category: 'HR', routing_key: 'HR_MISCONDUCT' })), forwarding);
    expect(forwarding.forwardToCategory.mock.calls[0]![0]).toMatchObject({ category: 'HR', routing_key: 'HR_MISCONDUCT' });
  });

  it('resends a burst anchor with the whole burst, not only its last bubble', async () => {
    const forwarding = { forwardToCategory: vi.fn().mockResolvedValue({ sent: true, pic: { id: PIC, name: 'Doors PIC' } }) };
    const bursts = { coveredBy: vi.fn().mockResolvedValue({ type: 'text', text: 'Hi\nButuh 120 pintu hotel' }) };
    await new ChannelMessageService(databaseWith(stored()) as never, {} as never, {} as never, forwarding as never, bursts as never)
      .resendForward('conversation-1', INBOUND);
    expect(bursts.coveredBy).toHaveBeenCalledWith(INBOUND);
    expect(forwarding.forwardToCategory.mock.calls[0]![0]).toMatchObject({ text: 'Hi\nButuh 120 pintu hotel' });
  });

  it('resends the message that clarified an OTHERS conversation with the earlier files (2026-10-30)', async () => {
    const forwarding = { forwardToCategory: vi.fn().mockResolvedValue({ sent: true, pic: { id: PIC, name: 'Supplier PIC' } }) };
    const database = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('AS earlier')) {
          return { rows: [{ content: { type: 'video', media_url: 'https://chat.api.co.id/media/v1.mp4' }, message_type: 'video', earlier: true }], rowCount: 1 };
        }
        if (sql.includes('FROM message_categorizations mc')) return { rows: [stored({ category: 'SUPPLIER', refined_message_id: INBOUND })], rowCount: 1 };
        return { rows: [], rowCount: 1 };
      }),
    };
    await resend(database, forwarding);
    expect(forwarding.forwardToCategory.mock.calls[0]![0]).toMatchObject({
      category: 'SUPPLIER', attachments: [{ type: 'video', media_url: 'https://chat.api.co.id/media/v1.mp4', earlier: true }],
    });
    // Any other message is resent as it always was.
    const other = { forwardToCategory: vi.fn().mockResolvedValue({ sent: true, pic: { id: PIC, name: 'Sales PIC' } }) };
    await resend(databaseWith(stored({ refined_message_id: 'someone-else' })), other);
    expect(other.forwardToCategory.mock.calls[0]![0]).not.toHaveProperty('attachments');
  });

  it('stays UNROUTED when there is still nobody to send it to', async () => {
    const forwarding = { forwardToCategory: vi.fn().mockResolvedValue({ sent: false, unrouted: true, error: 'No active PIC' }) };
    const result = await resend(databaseWith(stored()), forwarding);
    expect(result).toMatchObject({ forward_status: 'UNROUTED', pic_name: null });
  });

  it.each(['FAILED', 'SKIPPED'])('accepts a %s forward', async (status) => {
    const forwarding = { forwardToCategory: vi.fn().mockResolvedValue({ sent: true, pic: { id: PIC, name: 'Sales PIC' } }) };
    await expect(resend(databaseWith(stored({ forward_status: status })), forwarding)).resolves.toMatchObject({ forward_status: 'SENT' });
  });

  it.each(['SENT', 'PENDING'])('refuses a %s forward', async (status) => {
    const forwarding = { forwardToCategory: vi.fn() };
    await expect(resend(databaseWith(stored({ forward_status: status })), forwarding)).rejects.toThrow(/only FAILED, UNROUTED, SKIPPED/);
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
  });

  it('404s a message that is not in the conversation', async () => {
    await expect(resend(databaseWith(null), { forwardToCategory: vi.fn() })).rejects.toThrow(/No categorized message/);
  });
});

describe('ChannelMessageService intake', () => {
  it('accepts and queues the public message.received webhook payload', async () => {
    const client = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'chatbot-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'contact-1' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] }) // no earlier conversation to carry context from
      .mockResolvedValueOnce({ rows: [{ id: 'conversation-2', status: 'AI_ACTIVE' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'message-2' }] })
      .mockResolvedValueOnce({ rows: [] }) };
    const database = { transaction: vi.fn(async (work: (value: typeof client) => Promise<unknown>) => work(client)) };
    const queue = { add: vi.fn().mockResolvedValue({}) };
    const svc = new ChannelMessageService(database as never, { send: vi.fn() } as never, queue as never);

    const result = await svc.accept({
      event_type: 'message.received', event_id: 'event-1', timestamp: '2026-09-07T07:25:17.209Z',
      data: {
        message_id: 'public-message-1', customer_id: 'customer-1', customer_phone: SENDER,
        direction: 'inbound', message_type: 'text', content: 'Hallo! Ini pesan webhook',
        channel: 'whatsapp', phone_number_id: 'business-phone-1',
        business_phone: '+62 800-0000-0002', raw: { type: 'text' },
      },
    });

    expect(result).toMatchObject({ accepted: true, duplicate: false, conversation_id: 'conversation-2', message_id: 'message-2' });
    expect(client.query.mock.calls[1]![1]).toEqual(['whatsapp', SENDER, null]);
    expect(queue.add).toHaveBeenCalledWith('process-incoming', expect.objectContaining({
      payload: expect.objectContaining({
        session_id: 'business-phone-1', external_message_id: 'public-message-1',
        sender: { id: SENDER }, message: { type: 'text', text: 'Hallo! Ini pesan webhook' },
      }),
    }), expect.objectContaining({ jobId: 'incoming-whatsapp-public-message-1', delay: 25_000 }));
    // Outside a request a fresh id is minted; it still travels with the job.
    expect(queue.add.mock.calls[0]![1].correlation_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('carries the webhook request\'s correlation id into the job', async () => {
    const client = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'chatbot-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'contact-1' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] }) // no earlier conversation to carry context from
      .mockResolvedValueOnce({ rows: [{ id: 'conversation-3', status: 'AI_ACTIVE' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'message-3' }] })
      .mockResolvedValueOnce({ rows: [] }) };
    const database = { transaction: vi.fn(async (work: (value: typeof client) => unknown) => work(client)) };
    const queue = { add: vi.fn() };
    const svc = new ChannelMessageService(database as never, { send: vi.fn() } as never, queue as never);

    await runWithContext({ correlation_id: 'webhook-request-1', source: 'channel' }, () => svc.accept({
      event_type: 'message.received', event_id: 'event-3', timestamp: '2026-09-07T07:25:17.209Z',
      data: {
        message_id: 'public-message-3', customer_id: 'customer-3', customer_phone: SENDER,
        direction: 'inbound', message_type: 'text', content: 'Halo', channel: 'whatsapp',
        phone_number_id: 'business-phone-1', business_phone: '+62 800-0000-0002', raw: { type: 'text' },
      },
    }));

    expect(queue.add.mock.calls[0]![1]).toMatchObject({ correlation_id: 'webhook-request-1', conversation_id: 'conversation-3', message_id: 'message-3' });
  });

  it('creates a new session when there is no non-closed conversation', async () => {
    const client = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'chatbot-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'contact-1' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] }) // no earlier conversation to carry context from
      .mockResolvedValueOnce({ rows: [{ id: 'conversation-2', status: 'AI_ACTIVE' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'message-2' }] })
      .mockResolvedValueOnce({ rows: [] }) };
    const database = { transaction: vi.fn(async (work: (value: typeof client) => Promise<unknown>) => work(client)) };
    const queue = { add: vi.fn().mockResolvedValue({}) };
    const svc = new ChannelMessageService(database as never, { send: vi.fn() } as never, queue as never);

    await expect(svc.accept(payload())).resolves.toMatchObject({ accepted: true, conversation_id: 'conversation-2', message_id: 'message-2' });
    expect(client.query.mock.calls[2]![0]).toContain("status <> 'CLOSED'");
    expect(queue.add).toHaveBeenCalledOnce();
  });

  it('files a follow-up into the CONTACT_SENT conversation while its quiet window lasts', async () => {
    // CONTACT_SENT counts as open, except once its window has run out and the sweeper has simply
    // not reached it yet: then the message starts a new conversation.
    // The window is judged by pickOpenConversation (conversation-rules), from the handover time the
    // query reads out of conversation_state; FOLLOW_UP_REDIRECT_HOURS is 24 by default.
    const handedOver = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const client = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'chatbot-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'contact-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'conversation-quiet', status: 'CONTACT_SENT', started_at: handedOver, last_message_at: handedOver, handed_over_at: handedOver }] })
      .mockResolvedValueOnce({ rows: [{ id: 'message-3' }] })
      .mockResolvedValueOnce({ rows: [] }) };
    const database = { transaction: vi.fn(async (work: (value: typeof client) => Promise<unknown>) => work(client)) };
    const svc = new ChannelMessageService(database as never, { send: vi.fn() } as never, { add: vi.fn().mockResolvedValue({}) } as never);

    await expect(svc.accept(payload())).resolves.toMatchObject({ conversation_id: 'conversation-quiet', message_id: 'message-3' });
    const [sql] = client.query.mock.calls[2]!;
    expect(sql).toContain("status <> 'CLOSED'");
    expect(sql).toContain("conversation_state->'matter'->>'handed_over_at'");
  });

  it('starts a new conversation when the CONTACT_SENT quiet window is over but not yet swept', async () => {
    const handedOver = new Date(Date.now() - 25 * 3_600_000).toISOString();
    const client = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'chatbot-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'contact-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'conversation-quiet', status: 'CONTACT_SENT', started_at: handedOver, last_message_at: handedOver, handed_over_at: handedOver }] })
      .mockResolvedValueOnce({ rows: [] }) // no earlier conversation to carry context from
      .mockResolvedValueOnce({ rows: [{ id: 'conversation-new', status: 'AI_ACTIVE' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'message-4' }] })
      .mockResolvedValueOnce({ rows: [] }) };
    const database = { transaction: vi.fn(async (work: (value: typeof client) => Promise<unknown>) => work(client)) };
    const svc = new ChannelMessageService(database as never, { send: vi.fn() } as never, { add: vi.fn().mockResolvedValue({}) } as never);

    await expect(svc.accept(payload())).resolves.toMatchObject({ conversation_id: 'conversation-new', message_id: 'message-4' });
    expect(client.query.mock.calls[4]![0]).toContain('INSERT INTO conversations');
  });

  it('stores the inbound attachment metadata so CV detection has its data', async () => {
    const client = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'chatbot-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'contact-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'conversation-1', status: 'AI_ACTIVE' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'message-1' }] })
      .mockResolvedValueOnce({ rows: [] }) };
    const database = { transaction: vi.fn(async (work: (value: typeof client) => Promise<unknown>) => work(client)) };
    const svc = new ChannelMessageService(database as never, { send: vi.fn() } as never, { add: vi.fn().mockResolvedValue({}) } as never);

    await svc.accept(payload({ type: 'document', text: undefined, media_url: 'https://gw.test/media/cv.pdf', mime_type: 'application/pdf' }));
    const stored = JSON.parse(String(client.query.mock.calls[3]![1]![4]));
    expect(stored).toMatchObject({ type: 'document', media_url: 'https://gw.test/media/cv.pdf', mime_type: 'application/pdf' });
  });

  it('hands over a running intake before closing the conversation by hand', async () => {
    // The sweeper only ever looks at conversations still marked INTAKE, so closing one without
    // this would put a lead beyond the reach of the one thing built to rescue it.
    const sessions = Object.assign(fakeSessions(), {
      load: vi.fn().mockResolvedValue({
        conversation_id: 'conversation-1', status: 'INTAKE', matter: null,
        intake: { scope: 'short', fields: { items: 'lemari' }, asked_turns: 2, started_at: 'x', updated_at: 'y' },
        last_message_at: null,
      }),
    });
    const forwarding = forwardingOk();
    const intake = {
      expired: vi.fn().mockReturnValue(null), summary: vi.fn().mockReturnValue('- Produk: lemari'),
      message: vi.fn().mockReturnValue('Baik.'), start: vi.fn(),
    };
    const database = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM message_categorizations mc')) {
          return { rows: [{
            inbound_message_id: 'inbound-1', category: 'SALES', routing_key: 'SALES', summary: 'Wants wardrobes.',
            language: 'id', needs_manual_review: false, content: { type: 'text', text: 'Butuh lemari' },
            channel: 'whatsapp', external_id: '628000000001', display_name: 'Budi',
          }], rowCount: 1 };
        }
        if (sql.includes('UPDATE conversations')) return { rows: [{ id: 'conversation-1', status: 'CLOSED' }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      }),
    };
    const svc = new ChannelMessageService(
      database as never, { send: vi.fn() } as never, {} as never, forwarding as never,
      undefined as never, sessions as never, intake as never, { withPicContact: (text: string) => text } as never,
    );

    await expect(svc.closeConversation('conversation-1')).resolves.toMatchObject({ status: 'CLOSED' });
    expect(forwarding.forwardToCategory).toHaveBeenCalled();
    expect(sessions.saveHandover).toHaveBeenCalled();
  });

  it('closes a conversation with no intake without forwarding anything', async () => {
    const sessions = Object.assign(fakeSessions(), {
      load: vi.fn().mockResolvedValue({ conversation_id: 'conversation-1', status: 'HANDED_OVER', matter: null, intake: null, last_message_at: null }),
    });
    const forwarding = forwardingOk();
    const svc = new ChannelMessageService(
      { query: vi.fn().mockResolvedValue({ rows: [{ id: 'conversation-1', status: 'CLOSED' }] }) } as never,
      { send: vi.fn() } as never, {} as never, forwarding as never,
      undefined as never, sessions as never, { expired: vi.fn() } as never,
    );

    await svc.closeConversation('conversation-1');
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
  });

  it('marks a conversation closed', async () => {
    const svc = new ChannelMessageService({ query: vi.fn().mockResolvedValue({ rows: [{ id: 'conversation-1', status: 'CLOSED' }] }) } as never, { send: vi.fn() } as never, {} as never);
    await expect(svc.closeConversation('conversation-1')).resolves.toEqual({ id: 'conversation-1', status: 'CLOSED' });
  });

  it('reports a missing conversation when it cannot be closed', async () => {
    const svc = new ChannelMessageService({ query: vi.fn().mockResolvedValue({ rows: [] }) } as never, { send: vi.fn() } as never, {} as never);
    await expect(svc.closeConversation('missing')).rejects.toThrow('Conversation missing not found');
  });
});

/**
 * The clock-driven half of the intake.
 *
 * While an intake runs, the enquiry has deliberately not reached anyone: the sweep is the only
 * thing that releases it when the buyer stops replying, so these tests are about the promise
 * that deferring the forward can be undone without the buyer's help.
 */
describe('ChannelMessageService.sweepIntakes', () => {
  const HOURS_AGO = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

  const staleSession = (patch: Record<string, unknown> = {}) => ({
    conversation_id: 'conversation-1',
    status: 'INTAKE',
    intake: {
      scope: 'short', fields: { items: 'lemari pakaian' }, asked_turns: 2,
      started_at: HOURS_AGO(9), updated_at: HOURS_AGO(8), handover_reason: null, handed_over_at: null,
    },
    matter: null,
    last_message_at: HOURS_AGO(8),
    ...patch,
  });

  /** Answers the one query the sweep makes: the newest categorized message of the conversation. */
  const sweepDatabase = (anchor: Record<string, unknown> | null = {
    inbound_message_id: 'inbound-1', category: 'SALES', routing_key: 'SALES', summary: 'Customer wants wardrobes.',
    language: 'id', needs_manual_review: false, content: { type: 'text', text: 'Butuh lemari pakaian' },
    channel: 'whatsapp', external_id: '628000000001', display_name: 'Budi',
  }) => ({
    query: vi.fn(async (sql: string) => {
      if (sql.includes('pending_turn')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM message_categorizations mc')) return { rows: anchor ? [anchor] : [], rowCount: anchor ? 1 : 0 };
      if (sql.includes('SELECT 1 FROM delivery_attempts')) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    }),
  });

  const intakeService = () => ({
    sharesContact: vi.fn().mockReturnValue(false),
    expired: vi.fn().mockReturnValue('idle_timeout'),
    summary: vi.fn().mockReturnValue('Ringkasan kebutuhan (1/3 terisi)\n- Produk: lemari pakaian'),
    message: vi.fn().mockReturnValue('Baik, kami teruskan kebutuhan Anda ke tim Sales kami sekarang.'),
    start: vi.fn(),
  });

  const sweeper = (options: {
    sessions?: ReturnType<typeof fakeSessions> & Record<string, unknown>;
    database?: ReturnType<typeof sweepDatabase>;
    gateway?: { send: ReturnType<typeof vi.fn> };
    forwarding?: ReturnType<typeof forwardingOk>;
    intake?: ReturnType<typeof intakeService>;
  } = {}) => {
    const sessions = options.sessions ?? Object.assign(fakeSessions(), {
      staleIntakes: vi.fn().mockResolvedValue([staleSession()]),
      expiredRelays: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockResolvedValue(true),
    });
    const database = options.database ?? sweepDatabase();
    const gateway = options.gateway ?? { send: vi.fn().mockResolvedValue({ status: 201, body: { data: { message_id: 'gw-1' } } }) };
    const forwarding = options.forwarding ?? {
      forwardToCategory: vi.fn().mockResolvedValue({
        sent: true, kind: 'PIC_FORWARD', idempotency_key: 'forward-inbound-1-pic-1',
        pic: { id: '11111111-1111-4111-8111-111111111111', name: 'Sales PIC', wa_number: '628000000002' },
      }),
    };
    const intake = options.intake ?? intakeService();
    const prompts = { withPicContact: vi.fn((text: string) => `${text}\n\nKontak PIC kami: Sales PIC - 628000000002`) };
    const service = new ChannelMessageService(
      database as never, gateway as never, {} as never, forwarding as never,
      undefined as never, sessions as never, intake as never, prompts as never,
    );
    return { service, sessions, database, gateway, forwarding, intake, prompts };
  };

  it('forwards an abandoned intake with what it managed to collect', async () => {
    const { service, forwarding, sessions } = sweeper();
    const result = await service.sweepIntakes();

    expect(result).toMatchObject({ handed_over: 1, failed: 0 });
    const forwarded = forwarding.forwardToCategory.mock.calls[0]![0];
    expect(forwarded.summary).toContain('lemari pakaian');
    expect(forwarded.inbound_message_id).toBe('inbound-1');
    expect(sessions.saveHandover).toHaveBeenCalledWith('conversation-1', expect.objectContaining({
      matter: expect.objectContaining({ category: 'SALES', pic_name: 'Sales PIC' }),
    }));
  });

  it('carries the earlier files when the intake began by clarifying an OTHERS conversation (2026-10-30)', async () => {
    const base = sweepDatabase();
    const database = {
      query: vi.fn(async (sql: string, values: unknown[] = []) => (/AS earlier\b/.test(sql)
        ? { rows: [{ content: { type: 'image', media_url: 'https://chat.api.co.id/media/a.jpg' }, message_type: 'image', earlier: true }], rowCount: 1 }
        : base.query(sql))),
    };
    const refined = { from: 'OTHERS', others_reason: 'media_no_caption', to: 'SALES', inbound_message_id: 'inbound-0', at: HOURS_AGO(9) };
    const sessions = Object.assign(fakeSessions(), {
      staleIntakes: vi.fn().mockResolvedValue([staleSession({ refined })]),
      expiredRelays: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockResolvedValue(true),
    });
    const { service, forwarding } = sweeper({ database: database as never, sessions });
    await service.sweepIntakes();
    expect(forwarding.forwardToCategory.mock.calls[0]![0].attachments).toEqual([
      { type: 'image', mime_type: null, media_url: 'https://chat.api.co.id/media/a.jpg', filename: null, earlier: true },
    ]);

    // An ordinary intake hands over with its one attachment, as before, and reads nothing more.
    const plain = sweeper();
    await plain.service.sweepIntakes();
    expect(plain.forwarding.forwardToCategory.mock.calls[0]![0]).not.toHaveProperty('attachments');
  });

  it('hands an unanswered report over to HR when it turned out to be one of HR\'s (2026-12-23)', async () => {
    const audit = (report_type: string | null) => {
      const intake = { ...staleSession().intake, category: 'INTERNAL_AUDIT', fields: {}, report_type };
      return sweeper({
        database: sweepDatabase({
          inbound_message_id: 'inbound-1', category: 'INTERNAL_AUDIT', routing_key: 'INTERNAL_AUDIT_MISCONDUCT', summary: 'Laporan.',
          language: 'id', needs_manual_review: false, content: { type: 'text', text: 'Saya mau lapor' }, channel: 'whatsapp', external_id: '628000000001', display_name: null,
        }),
        sessions: Object.assign(fakeSessions(), { staleIntakes: vi.fn().mockResolvedValue([staleSession({ intake })]), expiredRelays: vi.fn().mockResolvedValue([]), close: vi.fn() }),
      });
    };
    for (const [type, category, routing_key] of [
      ['conduct', 'HR', 'HR_MISCONDUCT'], ['fraud', 'INTERNAL_AUDIT', 'INTERNAL_AUDIT_MISCONDUCT'], [null, 'INTERNAL_AUDIT', 'INTERNAL_AUDIT_MISCONDUCT'],
    ] as const) {
      const { service, forwarding, sessions } = audit(type);
      await service.sweepIntakes();
      expect(forwarding.forwardToCategory.mock.calls[0]![0]).toMatchObject({ category, routing_key });
      expect(sessions.saveHandover).toHaveBeenCalledWith('conversation-1', expect.objectContaining({ matter: expect.objectContaining({ category, routing_key }) }));
    }
  });

  it('forwards on the stored HR_MISCONDUCT key when the newest message filed is a misconduct report (2026-12-11)', async () => {
    const { service, forwarding } = sweeper({ database: sweepDatabase({
      inbound_message_id: 'inbound-1', category: 'HR', routing_key: 'HR_MISCONDUCT', summary: 'Employee reports a supervisor.',
      language: 'id', needs_manual_review: false, content: { type: 'text', text: 'Saya mau lapor' },
      channel: 'whatsapp', external_id: '628000000001', display_name: 'Budi',
    }) });
    await service.sweepIntakes();
    expect(forwarding.forwardToCategory.mock.calls[0]![0]).toMatchObject({ category: 'HR', routing_key: 'HR_MISCONDUCT' });
  });

  it('tells the buyer a person has it, with a number to call', async () => {
    const { service, gateway } = sweeper();
    await service.sweepIntakes();
    const [message, key] = gateway.send.mock.calls[0]!;
    expect(message.text).toContain('Kontak PIC kami');
    // A key of its own: the questions already answered this inbound message.
    expect(key).toBe('handover-inbound-1');
  });

  it('closes the swept conversation once the buyer has the contact, and not when the line failed', async () => {
    const sent = sweeper();
    await sent.service.sweepIntakes();
    // Marked as contact-closed too, or the quiet window would not apply and the buyer's next
    // message would start the questionnaire over.
    expect(sent.sessions.saveHandover).toHaveBeenCalledWith('conversation-1', expect.objectContaining({
      close: true, matter: expect.objectContaining({ contact_closed: true }),
    }));

    const failing = sweeper();
    failing.gateway.send.mockRejectedValue(new Error('WA Gateway unavailable after retries'));
    await failing.service.sweepIntakes();
    // The PIC has the lead, but the buyer never got a number: stay open so a follow-up is relayed.
    expect(failing.sessions.saveHandover).toHaveBeenCalledWith('conversation-1', expect.objectContaining({ close: false }));
    expect(failing.sessions.saveHandover.mock.calls[0]![1].matter).not.toHaveProperty('contact_closed');
  });

  it('leaves an intake that is still within its limits alone', async () => {
    const intake = Object.assign(intakeService(), { expired: vi.fn().mockReturnValue(null) });
    const { service, forwarding, sessions } = sweeper({ intake });
    const result = await service.sweepIntakes();

    expect(result.handed_over).toBe(0);
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
    expect(sessions.saveHandover).not.toHaveBeenCalled();
  });

  it('keeps going when one conversation fails, so a single outage cannot stall the queue', async () => {
    const sessions = Object.assign(fakeSessions(), {
      staleIntakes: vi.fn().mockResolvedValue([staleSession(), staleSession({ conversation_id: 'conversation-2' })]),
      expiredRelays: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockResolvedValue(true),
    });
    const forwarding = {
      forwardToCategory: vi.fn()
        .mockRejectedValueOnce(new Error('gateway down'))
        .mockResolvedValue({ sent: true, kind: 'PIC_FORWARD', idempotency_key: 'k', pic: { id: '11111111-1111-4111-8111-111111111111', name: 'Sales PIC' } }),
    };
    const { service } = sweeper({ sessions, forwarding: forwarding as never });

    // The failed one stays in INTAKE, so the next run tries it again.
    await expect(service.sweepIntakes()).resolves.toMatchObject({ handed_over: 1, failed: 1 });
  });

  it('closes an intake that has no classified message to forward', async () => {
    const { service, sessions, forwarding } = sweeper({ database: sweepDatabase(null) });
    await service.sweepIntakes();

    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
    expect(sessions.close).toHaveBeenCalledWith('conversation-1');
  });

  it('archives handed-over conversations once their relay window has run out', async () => {
    const sessions = Object.assign(fakeSessions(), {
      staleIntakes: vi.fn().mockResolvedValue([]),
      expiredRelays: vi.fn().mockResolvedValue(['conversation-9', 'conversation-10']),
      close: vi.fn().mockResolvedValue(true),
    });
    const { service } = sweeper({ sessions });

    await expect(service.sweepIntakes()).resolves.toMatchObject({ closed: 2 });
    expect(sessions.expiredRelays).toHaveBeenCalledWith(24);
  });

  it('closes CONTACT_SENT conversations once their quiet window has run out', async () => {
    vi.stubEnv('FOLLOW_UP_REDIRECT_HOURS', '12');
    const sessions = Object.assign(fakeSessions(), {
      staleIntakes: vi.fn().mockResolvedValue([]),
      expiredRelays: vi.fn().mockResolvedValue([]),
      expiredContactWindows: vi.fn().mockResolvedValue(['conversation-quiet']), expiredTakeovers: vi.fn().mockResolvedValue([]),
      close: vi.fn().mockResolvedValue(true),
    });
    const { service } = sweeper({ sessions });

    await expect(service.sweepIntakes()).resolves.toMatchObject({ closed: 1 });
    expect(sessions.expiredContactWindows).toHaveBeenCalledWith(12);
    expect(sessions.close).toHaveBeenCalledWith('conversation-quiet');
    vi.unstubAllEnvs();
  });

  it('does nothing at all when intake is not configured', async () => {
    const service = new ChannelMessageService(
      sweepDatabase() as never, { send: vi.fn() } as never, {} as never, forwardingOk() as never,
    );
    await expect(service.sweepIntakes()).resolves.toEqual({ handed_over: 0, closed: 0, failed: 0 });
  });
});

/**
 * The gate that lets a live WhatsApp number be tested without answering the strangers who also
 * write to it. It sits in front of everything: a refused message is never stored, never queued,
 * and therefore never classified, replied to, or forwarded.
 */
describe('ChannelMessageService testing mode', () => {
  const webhook = (phone: string) => ({
    event_type: 'message.received', event_id: 'event-9', timestamp: '2026-09-25T07:25:17.209Z',
    data: {
      message_id: 'public-message-9', customer_id: 'customer-9', customer_phone: phone,
      direction: 'inbound', message_type: 'text', content: 'Halo',
      channel: 'whatsapp', phone_number_id: 'business-phone-1', business_phone: '+62 800-0000-0002',
    },
  });

  const harness = (allowed: boolean) => {
    const client = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'chatbot-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'contact-1' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] }) // no earlier conversation to carry context from
      .mockResolvedValueOnce({ rows: [{ id: 'conversation-9', status: 'AI_ACTIVE' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'message-9' }] })
      .mockResolvedValueOnce({ rows: [] }) };
    const database = {
      transaction: vi.fn(async (work: (value: typeof client) => Promise<unknown>) => work(client)),
      query: vi.fn().mockResolvedValue({ rows: [{ id: 'event-row' }], rowCount: 1 }),
    };
    const queue = { add: vi.fn().mockResolvedValue({}) };
    const testing = {
      allows: vi.fn().mockResolvedValue(allowed ? { allowed: true } : { allowed: false, reason: 'not_in_testing_allowlist' }),
    };
    const svc = new ChannelMessageService(
      database as never, { send: vi.fn() } as never, queue as never,
      undefined as never, undefined as never, undefined as never, undefined as never, undefined as never, testing as never,
    );
    return { svc, database, queue, testing };
  };

  it('stops a message from an unlisted number before anything is stored or queued', async () => {
    const { svc, database, queue, testing } = harness(false);
    const result = await svc.accept(webhook('628999888777'));

    expect(result).toMatchObject({ accepted: true, processed: false, reason: 'not_in_testing_allowlist' });
    expect(testing.allows).toHaveBeenCalledWith('628999888777');
    // Nothing enters the pipeline: no conversation, no message row, no worker job.
    expect(database.transaction).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('records the refusal, because a customer wrote to us and nobody answered', async () => {
    const { svc, database } = harness(false);
    await svc.accept(webhook('628999888777'));

    const [sql, values] = database.query.mock.calls[0]!;
    expect(String(sql)).toContain('INSERT INTO channel_webhook_events');
    expect(values).toEqual(expect.arrayContaining(['message.ignored', 'testing_mode']));
  });

  it('lets a listed number through exactly as before', async () => {
    const { svc, queue } = harness(true);
    const result = await svc.accept(webhook('628123456789'));

    expect(result).toMatchObject({ accepted: true, duplicate: false, message_id: 'message-9' });
    expect(queue.add).toHaveBeenCalled();
  });

  it('processes everything when testing mode is not configured at all', async () => {
    const client = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'chatbot-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'contact-1' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] }) // no earlier conversation to carry context from
      .mockResolvedValueOnce({ rows: [{ id: 'conversation-9', status: 'AI_ACTIVE' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'message-9' }] })
      .mockResolvedValueOnce({ rows: [] }) };
    const database = { transaction: vi.fn(async (work: (value: typeof client) => Promise<unknown>) => work(client)) };
    const queue = { add: vi.fn().mockResolvedValue({}) };
    const svc = new ChannelMessageService(database as never, { send: vi.fn() } as never, queue as never);

    await expect(svc.accept(webhook('628999888777'))).resolves.toMatchObject({ accepted: true, message_id: 'message-9' });
    expect(queue.add).toHaveBeenCalled();
  });
});

/**
 * Messages from an address that is not one buyer.
 *
 * The harm this prevents is specific, and it is not about tidiness. A group id passes through the
 * mapper intact, so without this gate it becomes a contact row; a sentence in a staff group that
 * reads as Sales then starts an intake, and on leaving it the system puts a lead on a
 * salesperson's desk that no customer ever sent. There is no dashboard step that would catch it,
 * because the PIC receives the forward on WhatsApp and never opens the dashboard.
 */
describe('ChannelMessageService non-direct chats', () => {
  const gatewayMessage = (from: string) => ({
    event: 'message', sessionId: 'session-1', messageId: 'group-message-1', from,
    type: 'text', body: 'Ada plywood 200 lembar?', timestamp: '2026-09-29T07:25:17.209Z',
  });

  const harness = () => {
    const database = {
      transaction: vi.fn(),
      query: vi.fn().mockResolvedValue({ rows: [{ id: 'event-row' }], rowCount: 1 }),
    };
    const queue = { add: vi.fn().mockResolvedValue({}) };
    // Deliberately allowed by testing mode, so a pass here can only be the group gate.
    const testing = { allows: vi.fn().mockResolvedValue({ allowed: true }) };
    const svc = new ChannelMessageService(
      database as never, { send: vi.fn() } as never, queue as never,
      undefined as never, undefined as never, undefined as never, undefined as never, undefined as never, testing as never,
    );
    return { svc, database, queue, testing };
  };

  it.each([
    ['a group', '620000000001-1600000000@g.us', 'group_chat'],
    ['a status broadcast', 'status@broadcast', 'broadcast'],
    ['a newsletter', '120363000000000002@newsletter', 'newsletter'],
  ])('refuses %s before anything is stored or queued', async (_label, from, reason) => {
    const { svc, database, queue } = harness();
    const result = await svc.accept(gatewayMessage(from));

    expect(result).toMatchObject({ accepted: true, processed: false, reason });
    // No contact, no conversation, no message row, and above all no worker job — which is the only
    // thing that could ever have turned this into a forwarded lead.
    expect(database.transaction).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('records the refusal with the kind of address it was', async () => {
    const { svc, database } = harness();
    await svc.accept(gatewayMessage('620000000001-1600000000@g.us'));

    const [sql, values] = database.query.mock.calls[0]!;
    expect(String(sql)).toContain('INSERT INTO channel_webhook_events');
    expect(values).toEqual(expect.arrayContaining(['message.ignored', 'group_chat']));
  });

  it('decides before testing mode, because a group is never a customer', async () => {
    const { svc, testing } = harness();
    await svc.accept(gatewayMessage('620000000001-1600000000@g.us'));
    // Asking the allowlist about a group id would be meaningless; adding one to it must not work.
    expect(testing.allows).not.toHaveBeenCalled();
  });

  it('answers an event it does not model without failing the delivery', async () => {
    const { svc, database, queue } = harness();
    const result = await svc.accept({ event: 'message.reaction', sessionId: 'session-1', timestamp: '2026-09-29T07:25:17.209Z' });

    expect(result).toMatchObject({ accepted: true, processed: false, reason: 'unsupported_event' });
    // Nothing is written: there is no table for an event we do not model, and answering with an
    // error would have the provider redeliver it indefinitely.
    expect(database.query).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('acknowledges a public message type it does not model (a reaction) and opens no conversation', async () => {
    const { svc, database, queue } = harness();
    const result = await svc.accept({
      event_type: 'message.received', event_id: 'event-r', timestamp: '2026-10-28T07:25:17.209Z',
      data: {
        message_id: 'public-reaction-1', customer_id: 'customer-1', customer_phone: '628000000001',
        direction: 'inbound', message_type: 'reaction', channel: 'whatsapp',
        phone_number_id: 'business-phone-1', business_phone: '+62 800-0000-0002',
        raw: { type: 'reaction', reaction: { emoji: 'x', message_id: 'wamid.synthetic' } },
      },
    });

    expect(result).toMatchObject({ accepted: true, processed: false, reason: 'unsupported_event', event: 'message.received:reaction' });
    expect(database.transaction).not.toHaveBeenCalled();
    expect(database.query).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });
});
