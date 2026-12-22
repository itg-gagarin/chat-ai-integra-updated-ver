import { describe, expect, it } from 'vitest';
import { SESSION_STATUS, planSessionAdvance } from '../intake/conversation-session.service';
import {
  PLAYGROUND_CONVERSATION_ID, PlaygroundSessionSchema, advancePlaygroundSession,
  formatPlaygroundHistory, toSessionSnapshot, type PlaygroundSession,
} from './playground.session';
import { formatHistory } from '../channels/inbound-burst.service';
import type { ConversationPlan, ProcessResult } from './orchestrator.service';

/**
 * The playground holds a conversation without creating one.
 *
 * Two things have to stay true for that to be worth anything. It must not write: a simulated buyer
 * in the session list would be picked up by the intake sweeper and forwarded to a real
 * salesperson. And it must not invent its own state rules: a preview that disagrees with the
 * pipeline is worse than no preview, which is the mistake the rule simulator already made once.
 */
describe('playground session', () => {
  const at = '2026-09-29T10:00:00.000Z';
  const intake = {
    scope: 'short' as const, fields: { items: 'plywood 18mm' }, asked_turns: 1,
    started_at: at, updated_at: at,
  };

  const result = (overrides: Partial<ProcessResult> = {}) => ({
    classification: { category: 'SALES', language: 'id' },
    route: { routing_key: 'SALES_PLYWOOD_LVL', pic: { name: 'Sales PIC' } },
    // No contact line by default, so a handover stays open to relay follow-ups.
    plan: { auto_reply: { send: false, includes_pic_contact: false } },
    ...overrides,
  } as ProcessResult);

  it('moves the conversation to CONTACT_SENT once the reply has given the customer the PIC contact', () => {
    const withContact = result({ plan: { auto_reply: { send: true, includes_pic_contact: true } } as ProcessResult['plan'] });
    const shared = planSessionAdvance({
      mode: 'handover', intake_state: intake, summary: 'ringkasan', category: 'SALES',
      routing_key: 'SALES_PLYWOOD_LVL', pic: { pic_id: null, pic_name: 'Sales PIC' }, contact_sent: true, now: new Date(at),
    });
    expect(shared).toMatchObject({ kind: 'handover', close: true });

    const closed = advancePlaygroundSession(null, plan({ mode: 'handover', summary: 'ringkasan' }), withContact, new Date(at));
    expect(closed.status).toBe(SESSION_STATUS.contactSent);
    // The matter is on record, with the language its quiet-window messages are filed in.
    expect(closed.matter).toMatchObject({ category: 'SALES', routing_key: 'SALES_PLYWOOD_LVL', language: 'id' });

    // An intake question carries no contact, so the intake keeps running.
    const asking = advancePlaygroundSession(null, plan(), withContact, new Date(at));
    expect(asking.status).toBe(SESSION_STATUS.intake);
  });

  it('keeps the contact-closed mark across turns, and a redirect leaves the conversation in CONTACT_SENT', () => {
    const withContact = result({ plan: { auto_reply: { send: true, includes_pic_contact: true } } as ProcessResult['plan'] });
    const closed = advancePlaygroundSession(null, plan({ mode: 'handover' }), withContact, new Date(at));
    expect(closed.matter).toMatchObject({ contact_closed: true });

    // The browser sends the session back; the schema must not strip the mark on the way in.
    const roundTripped = PlaygroundSessionSchema.parse(JSON.parse(JSON.stringify(closed)));
    expect(roundTripped.matter).toMatchObject({ contact_closed: true });
    expect(toSessionSnapshot(roundTripped)?.matter).toMatchObject({ contact_closed: true });

    const after = advancePlaygroundSession(roundTripped, plan({ mode: 'redirect' }), withContact, new Date(at));
    expect(after.status).toBe(SESSION_STATUS.contactSent);
  });

  const plan = (overrides: Partial<ConversationPlan> = {}): ConversationPlan => ({
    mode: 'intake_ask', new_matter: true, intake_state: intake, handover_reason: null, summary: null, ...overrides,
  } as ConversationPlan);

  // --- the transitions, which must be the channel layer's own -------------------------------

  it('defers to the shared transition rather than deciding for itself', () => {
    // Held against `planSessionAdvance` directly: if the channel layer's rules change, this fails
    // rather than the playground quietly continuing to show the old behaviour.
    for (const mode of ['single_shot', 'intake_ask', 'handover', 'relay'] as const) {
      const shared = planSessionAdvance({
        mode, intake_state: intake, summary: 'ringkasan', category: 'SALES',
        routing_key: 'SALES_PLYWOOD_LVL', pic: { pic_id: null, pic_name: 'Sales PIC' }, now: new Date(at),
      });
      const next = advancePlaygroundSession(null, plan({ mode, summary: 'ringkasan' }), result(), new Date(at));

      if (shared.kind === 'intake') expect(next.status).toBe(SESSION_STATUS.intake);
      else if (shared.kind === 'handover') expect(next.status).toBe(SESSION_STATUS.handedOver);
      else expect(next.status).toBe(SESSION_STATUS.active);
    }
  });

  it('carries the checklist forward so a second question builds on the first', () => {
    const first = advancePlaygroundSession(null, plan(), result(), new Date(at));
    expect(first).toMatchObject({ status: SESSION_STATUS.intake, intake: { asked_turns: 1, fields: { items: 'plywood 18mm' } } });

    const second = advancePlaygroundSession(
      first,
      plan({ intake_state: { ...intake, asked_turns: 2, fields: { ...intake.fields, quantity: '5 kontainer' } } }),
      result(),
      new Date(at),
    );
    expect(second.intake).toMatchObject({ asked_turns: 2, fields: { items: 'plywood 18mm', quantity: '5 kontainer' } });
  });

  it('remembers the desk once the enquiry is handed over, so a follow-up is relayed to it', () => {
    const handed = advancePlaygroundSession(null, plan({ mode: 'handover', summary: 'ringkasan' }), result(), new Date(at));
    expect(handed).toMatchObject({
      status: SESSION_STATUS.handedOver,
      matter: { category: 'SALES', routing_key: 'SALES_PLYWOOD_LVL', pic_name: 'Sales PIC' },
    });

    // A relay must not rewrite the matter: that would move the lead off the person handling it.
    const relayed = advancePlaygroundSession(handed, plan({ mode: 'relay' }), result({
      route: { routing_key: 'OTHERS', pic: null },
    } as Partial<ProcessResult>), new Date(at));
    expect(relayed.matter).toEqual(handed.matter);
    expect(relayed.status).toBe(SESSION_STATUS.handedOver);
  });

  it('never carries a PIC id, so nothing simulated can resolve to a real person', () => {
    const handed = advancePlaygroundSession(null, plan({ mode: 'handover' }), result(), new Date(at));
    expect(handed.matter!.pic_id).toBeNull();
    expect(toSessionSnapshot(handed)!.conversation_id).toBe(PLAYGROUND_CONVERSATION_ID);
  });

  // --- what the browser is allowed to send back ---------------------------------------------

  it('refuses a session the browser tampered with', () => {
    const valid: PlaygroundSession = { status: SESSION_STATUS.intake, intake, matter: null, last_message_at: at };
    expect(() => PlaygroundSessionSchema.parse(valid)).not.toThrow();

    // An asked_turns past the ceiling would walk straight past the intake's own limit.
    expect(() => PlaygroundSessionSchema.parse({ ...valid, intake: { ...intake, asked_turns: 500 } })).toThrow();
    expect(() => PlaygroundSessionSchema.parse({ ...valid, status: 'ANYTHING' })).toThrow();
    expect(() => PlaygroundSessionSchema.parse({
      ...valid, matter: { category: 'not a code', routing_key: 'x', pic_name: null, handed_over_at: at },
    })).toThrow();
  });

  it('drops a PIC id the browser tried to supply', () => {
    const parsed = PlaygroundSessionSchema.parse({
      status: SESSION_STATUS.handedOver, intake: null, last_message_at: at,
      matter: { category: 'SALES', routing_key: 'SALES', pic_id: 'real-uuid-from-somewhere', pic_name: 'X', handed_over_at: at },
    });
    expect(parsed.matter!.pic_id).toBeNull();
  });

  // --- the transcript the classifier reads --------------------------------------------------

  it('formats history exactly as the real pipeline does', () => {
    const turns = [
      { role: 'customer' as const, text: 'Butuh   plywood\n18mm' },
      { role: 'assistant' as const, text: 'Berapa banyak yang Anda perlukan?' },
    ];
    // The same two turns as database rows, through the pipeline's own formatter. A different
    // prefix here would silently change how a follow-up is classified.
    const rows = [
      { direction: 'INBOUND', role: 'USER', message_type: 'text', content: { text: 'Butuh   plywood\n18mm' } },
      { direction: 'OUTBOUND', role: 'ASSISTANT', message_type: 'text', content: { text: 'Berapa banyak yang Anda perlukan?' } },
    ];
    expect(formatPlaygroundHistory(turns)).toEqual(formatHistory(rows as never));
  });

  it('keeps only the last few turns, like the pipeline, and drops empty ones', () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ role: 'customer' as const, text: `pesan ${index}` }));
    const history = formatPlaygroundHistory(many);
    expect(history).toHaveLength(6);
    expect(history[history.length - 1]).toBe('Customer: pesan 11');
    expect(formatPlaygroundHistory([{ role: 'customer', text: '   ' }])).toEqual([]);
  });
});
