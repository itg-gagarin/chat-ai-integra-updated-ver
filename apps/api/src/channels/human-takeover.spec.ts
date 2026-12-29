import 'reflect-metadata';
import { BadGatewayException, ConflictException, ForbiddenException, NotFoundException, type ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CategoryClassification, IncomingMessage } from '@integra/shared';
import { CONVERSATION_ACTION_ROLES, ROLES_METADATA_KEY } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ConversationSessionService, SESSION_STATUS, planSessionAdvance } from '../intake/conversation-session.service';
import { TestingModeService } from '../settings/testing-mode.service';
import { AdminGuard } from '../rules/admin.guard';
import { ChannelMessageService } from './channel-message.service';
import { AgentReplySchema, ChannelsController } from './channels.controller';
import { buildThread, type ConversationRow, type MessageRow } from './conversation-history.service';

/**
 * Human take over (docs/HUMAN-TAKEOVER-PLAN.md, 2026-10-23). Nothing here reaches a gateway or a
 * mailbox: every send goes to a vi.fn().
 */

const CUSTOMER = '628000000001'; // synthetic placeholder; no real number in the repository
const CONVERSATION = '22222222-2222-4222-8222-222222222222';
const CLIENT_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR = { id: 'admin-1', email: 'sari@example.test', name: 'Sari' };
const TAKEOVER = { by_admin_id: 'admin-1', by_email: 'sari@example.test', by_name: 'Sari', at: '2026-10-23T03:00:00.000Z' };

const classification = (patch: Partial<CategoryClassification> = {}): CategoryClassification => ({
  category: 'SALES', language: 'id', confidence: 'high', has_cv: false,
  needs_manual_review: false, summary: 'Customer asks about desks.', ...patch,
});

const payload = (): IncomingMessage => ({
  channel: 'whatsapp', session_id: 'session-1', external_message_id: 'wa-1',
  sender: { id: CUSTOMER, name: 'Budi' },
  message: { type: 'text', text: 'Ada meja kantor?' },
  timestamp: '2026-10-23T03:05:00Z',
});

const normalPlan = () => ({
  classification: classification(),
  plan: {
    auto_reply: { send: true, language: 'id', includes_pic_contact: true, text: 'Terima kasih, kami teruskan.' },
    forward: { send: true, pic_id: '11111111-1111-4111-8111-111111111111' },
  },
  conversation: { mode: 'single_shot' as const, new_matter: false },
});

const gatewayOk = () => ({ send: vi.fn().mockResolvedValue({ status: 201, body: { success: true, data: { message_id: 'gw-1' } } }) });
const forwardingOk = () => ({ forwardToCategory: vi.fn().mockResolvedValue({ sent: true, kind: 'PIC_FORWARD', idempotency_key: 'forward-x' }) });
const sessionsStub = () => ({
  load: vi.fn().mockResolvedValue(null),
  saveIntake: vi.fn(), saveHandover: vi.fn(), startNewMatter: vi.fn().mockResolvedValue('conversation-new'),
  staleIntakes: vi.fn().mockResolvedValue([]), expiredRelays: vi.fn().mockResolvedValue([]),
  expiredContactWindows: vi.fn().mockResolvedValue([]), expiredTakeovers: vi.fn().mockResolvedValue([]), close: vi.fn().mockResolvedValue(true),
});

/**
 * Answers the take-over probe from a script: one status per probe, the last one repeating. Every
 * other statement succeeds and returns nothing, which is all `complete` needs.
 */
function probedDatabase(statuses: Array<{ status: string; taken_over?: boolean }>) {
  let probe = 0;
  const query = vi.fn(async (sql: string) => {
    if (sql.includes("(conversation_state ? 'takeover') AS taken_over")) {
      const row = statuses[Math.min(probe, statuses.length - 1)]!;
      probe += 1;
      return { rows: [{ status: row.status, taken_over: row.taken_over ?? row.status === 'TAKEN_OVER' }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO conversation_messages')) return { rows: [{ id: 'outbound-1' }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  return { query, probes: () => probe };
}

function channelService(options: {
  database: { query: unknown; transaction?: unknown };
  gateway?: ReturnType<typeof gatewayOk>;
  forwarding?: ReturnType<typeof forwardingOk>;
  sessions?: ReturnType<typeof sessionsStub>;
  intake?: unknown;
  testing?: unknown;
}) {
  return new ChannelMessageService(
    options.database as never, (options.gateway ?? gatewayOk()) as never, {} as never,
    (options.forwarding ?? forwardingOk()) as never, undefined as never,
    (options.sessions ?? sessionsStub()) as never, options.intake as never,
    { withPicContact: (text: string) => text } as never, options.testing as never,
  );
}

const statusWrites = (query: ReturnType<typeof vi.fn>) => query.mock.calls
  .filter(([sql]) => String(sql).includes('UPDATE message_categorizations SET'))
  .map(([, values]) => values as unknown[]);

// --- the state machine ------------------------------------------------------------------------

describe('ConversationSessionService.takeOver', () => {
  /** One conversation row behind a transaction, recording what was written to it. */
  function rowDatabase(row: { status: string; conversation_state?: Record<string, unknown> | null } | null) {
    const writes: unknown[][] = [];
    const client = {
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        if (sql.startsWith('SELECT status, conversation_state')) return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
        if (sql.startsWith('UPDATE conversations')) { writes.push(values); return { rows: [], rowCount: 1 }; }
        return { rows: [], rowCount: 0 };
      }),
    };
    const database = { transaction: vi.fn(async (work: (value: typeof client) => Promise<unknown>) => work(client)), query: vi.fn() };
    return { service: new ConversationSessionService(database as never), writes };
  }

  it.each(['AI_ACTIVE', 'INTAKE', 'HANDED_OVER', 'CONTACT_SENT'])('takes a %s conversation over and records who did it', async (status) => {
    const intake = { scope: 'short', fields: { items: 'lemari' } };
    const { service, writes } = rowDatabase({ status, conversation_state: { intake } });
    const now = new Date('2026-10-23T03:00:00.000Z');

    const result = await service.takeOver(CONVERSATION, ACTOR, now);

    expect(result).toMatchObject({ outcome: 'taken_over', status: 'TAKEN_OVER', previous_status: status, takeover: TAKEOVER });
    expect(writes).toHaveLength(1);
    expect(writes[0]![1]).toBe('TAKEN_OVER');
    // The intake stays on the record, stopped, and nothing about a handover is written.
    expect(JSON.parse(String(writes[0]![2]))).toEqual({ intake, takeover: TAKEOVER });
  });

  it('refuses a closed conversation', async () => {
    const { service, writes } = rowDatabase({ status: 'CLOSED' });
    await expect(service.takeOver(CONVERSATION, ACTOR)).resolves.toMatchObject({ outcome: 'closed' });
    expect(writes).toHaveLength(0);
  });

  it('is idempotent and keeps the first person who took it over', async () => {
    const { service, writes } = rowDatabase({ status: 'TAKEN_OVER', conversation_state: { takeover: TAKEOVER } });
    const result = await service.takeOver(CONVERSATION, { id: 'admin-2', email: 'other@example.test', name: 'Other' });
    expect(result).toMatchObject({ outcome: 'already', status: 'TAKEN_OVER', takeover: TAKEOVER });
    expect(writes).toHaveLength(0);
  });

  it.each([
    ['AI_ACTIVE', {}], ['INTAKE', { intake: { fields: { items: 'lemari' }, started_at: 'x', updated_at: 'x' } }],
    ['HANDED_OVER', { matter: { category: 'SALES' }, intake: { fields: {} } }], ['CONTACT_SENT', { matter: { category: 'SALES', contact_closed: true } }],
  ])('hands back to %s, where the assistant had left it', async (status, state) => {
    const { service, writes } = rowDatabase({ status: 'TAKEN_OVER', conversation_state: { ...state, takeover: TAKEOVER } });
    await expect(service.handBack(CONVERSATION, ACTOR, new Date(TAKEOVER.at))).resolves.toEqual({ outcome: 'handed_back', status });
    const saved = JSON.parse(String(writes[0]![2]));
    expect(saved).not.toHaveProperty('takeover');
    expect(saved.released).toEqual(TAKEOVER);
    if (status === 'INTAKE') expect(saved.intake).toMatchObject({ fields: { items: 'lemari' }, started_at: TAKEOVER.at, updated_at: TAKEOVER.at });
  });

  it.each(['AI_ACTIVE', 'CLOSED'])('refuses to hand back a %s conversation', async (status) => {
    const { service, writes } = rowDatabase({ status, conversation_state: { takeover: TAKEOVER } });
    await expect(service.handBack(CONVERSATION, ACTOR)).resolves.toMatchObject({ outcome: 'not_taken_over' });
    expect(writes).toHaveLength(0);
  });

  it('reports a missing conversation', async () => {
    const { service } = rowDatabase(null);
    await expect(service.takeOver(CONVERSATION, ACTOR)).resolves.toMatchObject({ outcome: 'missing' });
  });

  it('never lets a later turn of the assistant overwrite TAKEN_OVER', async () => {
    const { service, writes } = rowDatabase({ status: 'TAKEN_OVER', conversation_state: { takeover: TAKEOVER } });
    await service.saveHandover(CONVERSATION, {
      matter: { category: 'SALES', routing_key: 'SALES', pic_id: null, pic_name: null, handed_over_at: 'x' }, close: true,
    });
    await service.saveIntake(CONVERSATION, { scope: 'short', fields: {}, asked_turns: 1, started_at: 'x', updated_at: 'y' } as never);
    expect(writes).toHaveLength(0);
  });

  it('nor one that arrives after the taken-over conversation was closed', async () => {
    const { service, writes } = rowDatabase({ status: 'CLOSED', conversation_state: { takeover: TAKEOVER } });
    await service.saveIntake(CONVERSATION, { scope: 'short', fields: {}, asked_turns: 1, started_at: 'x', updated_at: 'y' } as never);
    expect(writes).toHaveLength(0);
  });

  it('keeps a change of subject inside the taken-over conversation', async () => {
    const client = {
      query: vi.fn(async (sql: string) => sql.includes('FOR UPDATE')
        ? { rows: [{ chatbot_id: 'b', contact_id: 'c', channel: 'whatsapp', external_session_id: 's', status: 'TAKEN_OVER', conversation_state: { takeover: TAKEOVER } }] }
        : { rows: [{ id: 'new' }] }),
    };
    const database = { transaction: vi.fn(async (work: (value: typeof client) => Promise<unknown>) => work(client)) };
    await expect(new ConversationSessionService(database as never).startNewMatter(CONVERSATION, 'inbound-1')).resolves.toBe(CONVERSATION);
    expect(client.query).toHaveBeenCalledOnce();
  });

  it('a taken-over turn leaves the conversation unchanged in the shared transition', () => {
    expect(planSessionAdvance({
      mode: 'taken_over', intake_state: null, summary: null, category: 'SALES', routing_key: 'SALES',
      pic: { pic_id: null, pic_name: null }, contact_sent: true, now: new Date(),
    })).toEqual({ kind: 'unchanged' });
  });
});

describe('the sweeper and TAKEN_OVER', () => {
  it('never closes a taken-over conversation', async () => {
    const database = { query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }) };
    await new ConversationSessionService(database as never).close(CONVERSATION);
    const [sql, values] = database.query.mock.calls[0]!;
    expect(sql).toContain('status <> $3');
    expect(values).toEqual([CONVERSATION, 'CLOSED', 'TAKEN_OVER']);
  });

  it('only ever selects INTAKE, HANDED_OVER and CONTACT_SENT rows', async () => {
    const database = { query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }) };
    const sessions = new ConversationSessionService(database as never);
    await sessions.staleIntakes();
    await sessions.expiredRelays(24);
    await sessions.expiredContactWindows(24);
    expect(database.query.mock.calls.map(([, values]) => (values as unknown[])[0])).toEqual(['INTAKE', 'INTAKE', 'HANDED_OVER', 'CONTACT_SENT']);
  });

  it('does not hand over an intake that was taken over after the sweep read it', async () => {
    const database = probedDatabase([{ status: 'TAKEN_OVER' }]);
    const gateway = gatewayOk();
    const forwarding = forwardingOk();
    const sessions = Object.assign(sessionsStub(), {
      staleIntakes: vi.fn().mockResolvedValue([{
        conversation_id: CONVERSATION, status: 'INTAKE', matter: null, last_message_at: null,
        intake: { scope: 'short', fields: { items: 'lemari' }, asked_turns: 2, started_at: 'x', updated_at: 'y' },
      }]),
    });
    const intake = { expired: vi.fn().mockReturnValue('idle_timeout'), summary: vi.fn(), message: vi.fn(), start: vi.fn() };

    await channelService({ database, gateway, forwarding, sessions, intake }).sweepIntakes();

    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
    expect(gateway.send).not.toHaveBeenCalled();
    expect(sessions.saveHandover).not.toHaveBeenCalled();
  });
});

// --- inbound messages -------------------------------------------------------------------------

describe('accept while TAKEN_OVER', () => {
  it('files the message into the taken-over conversation, however old it is', async () => {
    const client = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'chatbot-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'contact-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: CONVERSATION, status: 'TAKEN_OVER' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'message-9' }] })
      .mockResolvedValueOnce({ rows: [] }) };
    const database = { transaction: vi.fn(async (work: (value: typeof client) => Promise<unknown>) => work(client)) };
    const queue = { add: vi.fn().mockResolvedValue({}) };
    const svc = new ChannelMessageService(database as never, { send: vi.fn() } as never, queue as never);

    await expect(svc.accept(payload())).resolves.toMatchObject({ conversation_id: CONVERSATION, conversation_status: 'TAKEN_OVER', message_id: 'message-9' });
    const [sql] = client.query.mock.calls[2]!;
    // Only CLOSED, and a CONTACT_SENT past its window, are treated as over. No clock on anything else.
    expect(sql).toContain("status <> 'CLOSED'");
    expect(sql).not.toContain('TAKEN_OVER');
    expect(client.query.mock.calls[3]![1]![0]).toBe(CONVERSATION);
    expect(queue.add).toHaveBeenCalledOnce();
  });
});

describe('ChannelMessageService.complete race guard', () => {
  const complete = (svc: ChannelMessageService, result: Record<string, unknown>) =>
    svc.complete({ conversation_id: CONVERSATION, inbound_message_id: 'inbound-1', payload: payload(), result });

  it('a taken-over plan is recorded with SKIPPED reply and forward, and the conversation is left alone', async () => {
    const database = probedDatabase([{ status: 'TAKEN_OVER' }]);
    const gateway = gatewayOk();
    const forwarding = forwardingOk();
    const sessions = sessionsStub();
    const result = await complete(channelService({ database, gateway, forwarding, sessions }), {
      classification: classification(),
      plan: {
        auto_reply: { send: false, text: null, includes_pic_contact: false, reason: 'taken_over' },
        forward: { send: false, pic_id: null, reason: 'taken_over' },
      },
      conversation: { mode: 'taken_over', new_matter: false, label_source: 'classifier' },
    });

    expect(result).toMatchObject({ completed: true, auto_reply: 'SKIPPED', forward: 'SKIPPED' });
    expect(gateway.send).not.toHaveBeenCalled();
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
    expect(sessions.saveHandover).not.toHaveBeenCalled();
    expect(sessions.saveIntake).not.toHaveBeenCalled();
    // Still classified, for the reports, and never marked as a failure.
    expect(database.query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO message_categorizations'))).toBe(true);
    expect(statusWrites(database.query)[0]!.slice(1, 3)).toEqual(['SKIPPED', 'SKIPPED']);
  });

  it('a plan made before the take over sends nothing once the conversation is TAKEN_OVER', async () => {
    const database = probedDatabase([{ status: 'TAKEN_OVER' }]);
    const gateway = gatewayOk();
    const forwarding = forwardingOk();
    const sessions = sessionsStub();
    const result = await complete(channelService({ database, gateway, forwarding, sessions }), {
      ...normalPlan(), conversation: { mode: 'single_shot', new_matter: true },
    });

    expect(result).toMatchObject({ completed: true, auto_reply: 'SKIPPED', forward: 'SKIPPED' });
    expect(gateway.send).not.toHaveBeenCalled();
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
    // A change of subject is not split off while a person holds the conversation.
    expect(sessions.startNewMatter).not.toHaveBeenCalled();
    expect(sessions.saveHandover).not.toHaveBeenCalled();
    // Nobody received it, so no PIC is named on the categorization.
    const categorization = database.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO message_categorizations'))!;
    expect((categorization[1] as unknown[])[8]).toBeNull();
  });

  it('re-checks right before the reply: taken over while the model was thinking', async () => {
    const database = probedDatabase([{ status: 'AI_ACTIVE' }, { status: 'TAKEN_OVER' }]);
    const gateway = gatewayOk();
    const forwarding = forwardingOk();
    const result = await complete(channelService({ database, gateway, forwarding }), normalPlan());
    expect(result).toMatchObject({ auto_reply: 'SKIPPED', forward: 'SKIPPED' });
    expect(gateway.send).not.toHaveBeenCalled();
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
  });

  it('re-checks right before the forward: taken over after the reply went out', async () => {
    const database = probedDatabase([{ status: 'AI_ACTIVE' }, { status: 'AI_ACTIVE' }, { status: 'TAKEN_OVER' }]);
    const gateway = gatewayOk();
    const forwarding = forwardingOk();
    const sessions = sessionsStub();
    const result = await complete(channelService({ database, gateway, forwarding, sessions }), normalPlan());
    expect(result).toMatchObject({ auto_reply: 'SENT', forward: 'SKIPPED' });
    expect(gateway.send).toHaveBeenCalledOnce();
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
    expect(sessions.saveHandover).not.toHaveBeenCalled();
    expect(database.probes()).toBe(3);
  });

  it('sends nothing for a conversation that was taken over and has since been closed', async () => {
    const database = probedDatabase([{ status: 'CLOSED', taken_over: true }]);
    const gateway = gatewayOk();
    const forwarding = forwardingOk();
    const result = await complete(channelService({ database, gateway, forwarding }), normalPlan());
    expect(result).toMatchObject({ auto_reply: 'SKIPPED', forward: 'SKIPPED' });
    expect(gateway.send).not.toHaveBeenCalled();
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
  });

  it('keeps an earlier SENT when a retry now skips the step', async () => {
    const database = probedDatabase([{ status: 'TAKEN_OVER' }]);
    await complete(channelService({ database }), normalPlan());
    const sql = String(database.query.mock.calls.find(([statement]) => String(statement).includes('UPDATE message_categorizations SET'))![0]);
    expect(sql).toContain("WHEN auto_reply_status = 'SENT' AND $2 = 'SKIPPED' THEN auto_reply_status");
    expect(sql).toContain("WHEN forward_status = 'SENT' AND $3 = 'SKIPPED' THEN forward_status");
  });

  it('runs the normal plan when nobody took the conversation over', async () => {
    const database = probedDatabase([{ status: 'AI_ACTIVE', taken_over: false }]);
    const gateway = gatewayOk();
    const forwarding = forwardingOk();
    const result = await complete(channelService({ database, gateway, forwarding }), normalPlan());
    expect(result).toMatchObject({ auto_reply: 'SENT', forward: 'SENT' });
  });
});

// --- take over, close, resend -----------------------------------------------------------------

describe('ChannelMessageService take over and close', () => {
  const withOutcome = (outcome: string, status: string | null) => Object.assign(sessionsStub(), {
    takeOver: vi.fn().mockResolvedValue({ outcome, status, takeover: outcome === 'missing' ? null : TAKEOVER, previous_status: status }),
  });

  it('returns the taken-over state', async () => {
    const sessions = withOutcome('taken_over', 'TAKEN_OVER');
    const svc = channelService({ database: { query: vi.fn() }, sessions });
    await expect(svc.takeOverConversation(CONVERSATION, ACTOR)).resolves.toEqual({
      id: CONVERSATION, status: 'TAKEN_OVER', takeover: TAKEOVER, already: false,
    });
    expect(sessions.takeOver).toHaveBeenCalledWith(CONVERSATION, ACTOR);
  });

  it('says so when it was already taken over', async () => {
    const svc = channelService({ database: { query: vi.fn() }, sessions: withOutcome('already', 'TAKEN_OVER') });
    await expect(svc.takeOverConversation(CONVERSATION, ACTOR)).resolves.toMatchObject({ already: true, takeover: TAKEOVER });
  });

  it('refuses a closed conversation with 409 and a missing one with 404', async () => {
    await expect(channelService({ database: { query: vi.fn() }, sessions: withOutcome('closed', 'CLOSED') })
      .takeOverConversation(CONVERSATION, ACTOR)).rejects.toBeInstanceOf(ConflictException);
    await expect(channelService({ database: { query: vi.fn() }, sessions: withOutcome('missing', null) })
      .takeOverConversation(CONVERSATION, ACTOR)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('closing a taken-over conversation hands nothing over, even with an intake on record', async () => {
    const sessions = Object.assign(sessionsStub(), {
      load: vi.fn().mockResolvedValue({
        conversation_id: CONVERSATION, status: 'TAKEN_OVER', matter: null, last_message_at: null, takeover: TAKEOVER,
        intake: { scope: 'short', fields: { items: 'lemari' }, asked_turns: 2, started_at: 'x', updated_at: 'y' },
      }),
    });
    const forwarding = forwardingOk();
    const gateway = gatewayOk();
    const database = { query: vi.fn().mockResolvedValue({ rows: [{ id: CONVERSATION, status: 'CLOSED' }], rowCount: 1 }) };
    const intake = { expired: vi.fn(), summary: vi.fn(), message: vi.fn(), start: vi.fn() };

    await expect(channelService({ database, gateway, forwarding, sessions, intake }).closeConversation(CONVERSATION))
      .resolves.toEqual({ id: CONVERSATION, status: 'CLOSED' });
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
    expect(gateway.send).not.toHaveBeenCalled();
    expect(sessions.saveHandover).not.toHaveBeenCalled();
  });

  it('refuses to resend a forward while the conversation is taken over', async () => {
    const database = { query: vi.fn().mockResolvedValue({ rows: [{
      category: 'SALES', routing_key: 'SALES', summary: 's', needs_manual_review: false, language: 'id',
      forward_status: 'SKIPPED', content: { type: 'text', text: 'x' }, external_id: CUSTOMER, display_name: 'Budi',
      conversation_status: 'TAKEN_OVER',
    }], rowCount: 1 }) };
    const forwarding = forwardingOk();
    await expect(channelService({ database, forwarding }).resendForward(CONVERSATION, 'inbound-1')).rejects.toBeInstanceOf(ConflictException);
    expect(forwarding.forwardToCategory).not.toHaveBeenCalled();
  });
});

// --- agent replies ----------------------------------------------------------------------------

/**
 * conversations, contacts, conversation_messages and delivery_attempts, with the two unique keys
 * the reply relies on: (channel, external_message_id) and (idempotency_key, kind).
 */
function replyDatabase(conversation: { status: string; external_id?: string | null }) {
  const messages = new Map<string, { id: string; conversation_id: string; created_at: string; content: Record<string, unknown> }>();
  const attempts = new Map<string, { status: string; message_id: string | null; error: string | null; attempted_at: number }>();
  let sequence = 0;
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (sql.includes('FROM conversations c LEFT JOIN contacts ct')) {
      return { rows: [{ id: values[0], status: conversation.status, channel: 'whatsapp', external_id: conversation.external_id === undefined ? CUSTOMER : conversation.external_id }], rowCount: 1 };
    }
    if (sql.includes('FROM conversation_messages m') && sql.includes('LEFT JOIN delivery_attempts da')) {
      const message = messages.get(String(values[1]));
      if (!message) return { rows: [], rowCount: 0 };
      return { rows: [{ id: message.id, conversation_id: message.conversation_id, created_at: message.created_at, status: attempts.get(`${values[1]}|AGENT_REPLY`)?.status ?? null }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO conversation_messages')) {
      const key = String(values[2]);
      const existing = messages.get(key);
      if (existing) return { rows: [existing], rowCount: 1 };
      const row = { id: `agent-message-${++sequence}`, conversation_id: String(values[0]), created_at: '2026-10-23T04:00:00.000Z', content: JSON.parse(String(values[3])) };
      messages.set(key, row);
      return { rows: [row], rowCount: 1 };
    }
    if (sql.includes("VALUES ($1, $2, $3, 'PENDING', 'AGENT_REPLY')")) {
      const key = `${values[1]}|AGENT_REPLY`;
      const existing = attempts.get(key);
      if (existing && !(existing.status === 'FAILED' || (existing.status === 'PENDING' && existing.attempted_at < Date.now() - 120_000))) {
        return { rows: [], rowCount: 0 };
      }
      attempts.set(key, { status: 'PENDING', message_id: String(values[0]), error: null, attempted_at: Date.now() });
      return { rows: [{ id: 'attempt-1' }], rowCount: 1 };
    }
    if (sql.includes('SELECT status FROM delivery_attempts')) {
      const row = attempts.get(`${values[0]}|AGENT_REPLY`);
      return { rows: row ? [{ status: row.status }] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.includes('INSERT INTO delivery_attempts')) {
      attempts.set(`${values[1]}|${values[7]}`, { status: String(values[3]), message_id: values[0] as string | null, error: values[5] as string | null, attempted_at: Date.now() });
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  return { query, messages, attempts };
}

describe('ChannelMessageService.replyAsAgent', () => {
  const originalEnv = process.env.NODE_ENV;
  const listed = (value: boolean) => ({ listed: vi.fn().mockResolvedValue(value) });
  const reply = (svc: ChannelMessageService, text = '  Baik Pak Budi, mejanya ready.  ', clientId = CLIENT_ID) =>
    svc.replyAsAgent(CONVERSATION, { text, client_message_id: clientId }, ACTOR);

  beforeEach(() => { process.env.NODE_ENV = 'development'; });
  afterEach(() => { process.env.NODE_ENV = originalEnv; });

  it('sends through the gateway with the agent key and stores the reply with its author', async () => {
    const database = replyDatabase({ status: 'TAKEN_OVER' });
    const gateway = gatewayOk();
    const result = await reply(channelService({ database, gateway, testing: listed(true) }));

    expect(result).toMatchObject({ message_id: 'agent-message-1', status: 'SENT', duplicate: false });
    expect(gateway.send).toHaveBeenCalledOnce();
    expect(gateway.send).toHaveBeenCalledWith(
      { to: `${CUSTOMER}@s.whatsapp.net`, type: 'text', text: 'Baik Pak Budi, mejanya ready.' }, `agent-${CLIENT_ID}`,
    );
    const stored = database.messages.get(`agent-${CLIENT_ID}`)!;
    expect(stored.content).toEqual({
      type: 'text', text: 'Baik Pak Budi, mejanya ready.',
      author: { kind: 'agent', admin_id: 'admin-1', email: 'sari@example.test', name: 'Sari' },
    });
    const insert = database.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO conversation_messages'))!;
    expect(String(insert[0])).toContain("'OUTBOUND','ASSISTANT','text'");
    expect(database.attempts.get(`agent-${CLIENT_ID}|AGENT_REPLY`)).toMatchObject({ status: 'SENT', message_id: 'agent-message-1' });
  });

  it('a resubmitted reply with the same client_message_id is not sent twice', async () => {
    const database = replyDatabase({ status: 'TAKEN_OVER' });
    const gateway = gatewayOk();
    const svc = channelService({ database, gateway, testing: listed(true) });

    await reply(svc);
    const again = await reply(svc, 'a different text this time');

    expect(again).toMatchObject({ message_id: 'agent-message-1', status: 'SENT', duplicate: true });
    expect(gateway.send).toHaveBeenCalledOnce();
    expect(database.messages.size).toBe(1);
  });

  it('a concurrent duplicate that finds the send already claimed does not send', async () => {
    const database = replyDatabase({ status: 'TAKEN_OVER' });
    database.attempts.set(`agent-${CLIENT_ID}|AGENT_REPLY`, { status: 'PENDING', message_id: null, error: null, attempted_at: Date.now() });
    const gateway = gatewayOk();
    const result = await reply(channelService({ database, gateway, testing: listed(true) }));
    expect(result).toMatchObject({ status: 'PENDING', duplicate: true });
    expect(gateway.send).not.toHaveBeenCalled();
  });

  it('only replies while the conversation is taken over', async () => {
    for (const status of ['AI_ACTIVE', 'HANDED_OVER', 'CLOSED']) {
      const gateway = gatewayOk();
      await expect(reply(channelService({ database: replyDatabase({ status }), gateway, testing: listed(true) })))
        .rejects.toThrow('Replies can only be sent from the dashboard while the conversation is taken over');
      expect(gateway.send).not.toHaveBeenCalled();
    }
  });

  it('a failed send is stored as FAILED, reported, and goes out on a retry with the same id', async () => {
    const database = replyDatabase({ status: 'TAKEN_OVER' });
    const gateway = { send: vi.fn()
      .mockRejectedValueOnce(new Error('WA Gateway rejected request with 400: outside the 24 hour window'))
      .mockResolvedValueOnce({ status: 201, body: { success: true, data: { message_id: 'gw-2' } } }) };
    const svc = channelService({ database, gateway, testing: listed(true) });

    const failure = await reply(svc).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(BadGatewayException);
    expect((failure as BadGatewayException).getResponse()).toMatchObject({
      message: expect.stringContaining('WhatsApp did not accept the reply'), message_id: 'agent-message-1', status: 'FAILED',
    });
    expect(database.attempts.get(`agent-${CLIENT_ID}|AGENT_REPLY`)).toMatchObject({ status: 'FAILED' });
    expect(database.messages.size).toBe(1);

    await expect(reply(svc)).resolves.toMatchObject({ message_id: 'agent-message-1', status: 'SENT', duplicate: false });
    expect(gateway.send).toHaveBeenCalledTimes(2);
    expect(gateway.send.mock.calls[1]![1]).toBe(`agent-${CLIENT_ID}`);
    expect(database.attempts.get(`agent-${CLIENT_ID}|AGENT_REPLY`)).toMatchObject({ status: 'SENT' });
  });

  describe('the development guard', () => {
    it('refuses a number that is not on the testing-mode list, before storing or sending anything', async () => {
      const database = replyDatabase({ status: 'TAKEN_OVER' });
      const gateway = gatewayOk();
      const testing = listed(false);
      await expect(reply(channelService({ database, gateway, testing })))
        .rejects.toThrow('Replies from a development server only go to testing-mode numbers');
      expect(testing.listed).toHaveBeenCalledWith(CUSTOMER);
      expect(gateway.send).not.toHaveBeenCalled();
      expect(database.messages.size).toBe(0);
    });

    it('refuses everything when the server has no testing-mode service at all', async () => {
      const gateway = gatewayOk();
      await expect(reply(channelService({ database: replyDatabase({ status: 'TAKEN_OVER' }), gateway })))
        .rejects.toBeInstanceOf(ConflictException);
      expect(gateway.send).not.toHaveBeenCalled();
    });

    it('checks the list even when testing mode itself is switched off', async () => {
      const database = { query: vi.fn().mockResolvedValue({
        rows: [{ value: { enabled: false, numbers: [{ wa_number: '0800-0000-001', note: 'team phone' }] }, updated_at: new Date(), email: null }],
      }) };
      const testing = new TestingModeService(database as never);
      await expect(testing.listed(`${CUSTOMER}@s.whatsapp.net`)).resolves.toBe(true);
      await expect(testing.listed('628999999999')).resolves.toBe(false);
      // `allows` lets everyone through while testing mode is off, which is why the guard does not use it.
      await expect(testing.allows('628999999999')).resolves.toEqual({ allowed: true });
    });

    it('does not apply in production', async () => {
      process.env.NODE_ENV = 'production';
      const gateway = gatewayOk();
      const testing = listed(false);
      await expect(reply(channelService({ database: replyDatabase({ status: 'TAKEN_OVER' }), gateway, testing })))
        .resolves.toMatchObject({ status: 'SENT' });
      expect(testing.listed).not.toHaveBeenCalled();
      expect(gateway.send).toHaveBeenCalledOnce();
    });
  });
});

describe('agent reply request body', () => {
  it('trims the text and requires 1 to 4096 characters and a uuid', () => {
    expect(AgentReplySchema.parse({ text: '  halo  ', client_message_id: CLIENT_ID })).toEqual({ text: 'halo', client_message_id: CLIENT_ID });
    expect(AgentReplySchema.safeParse({ text: '   ', client_message_id: CLIENT_ID }).success).toBe(false);
    expect(AgentReplySchema.safeParse({ text: 'x'.repeat(4097), client_message_id: CLIENT_ID }).success).toBe(false);
    expect(AgentReplySchema.safeParse({ text: 'x'.repeat(4096), client_message_id: CLIENT_ID }).success).toBe(true);
    expect(AgentReplySchema.safeParse({ text: 'halo', client_message_id: 'not-a-uuid' }).success).toBe(false);
  });
});

// --- roles ------------------------------------------------------------------------------------

describe('who may take over, reply and close', () => {
  const contextFor = (method: keyof ChannelsController, user?: { role: string }) => ({
    getHandler: () => ChannelsController.prototype[method],
    getClass: () => ChannelsController,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  }) as unknown as ExecutionContext;

  it.each(['takeOver', 'reply', 'closeConversation'] as const)('%s runs AdminGuard then RolesGuard, for every role but VIEWER', (method) => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, ChannelsController.prototype[method]) as unknown[];
    expect(guards).toEqual([AdminGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_METADATA_KEY, ChannelsController.prototype[method])).toEqual([...CONVERSATION_ACTION_ROLES]);
    expect(CONVERSATION_ACTION_ROLES).toEqual(['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST']);
  });

  it.each(['takeOver', 'reply', 'closeConversation'] as const)('%s refuses a VIEWER and the service token', (method) => {
    const guard = new RolesGuard(new Reflector());
    expect(() => guard.canActivate(contextFor(method, { role: 'VIEWER' }))).toThrow(ForbiddenException);
    // AdminGuard admits the service token without setting a user; RolesGuard then refuses it.
    expect(() => guard.canActivate(contextFor(method))).toThrow(ForbiddenException);
    for (const role of CONVERSATION_ACTION_ROLES) expect(guard.canActivate(contextFor(method, { role }))).toBe(true);
  });

  it('passes the signed-in admin through as the actor', async () => {
    const messages = {
      takeOverConversation: vi.fn().mockResolvedValue({ id: CONVERSATION }),
      replyAsAgent: vi.fn().mockResolvedValue({ message_id: 'm-1' }),
    };
    const history = { assertVisible: vi.fn().mockResolvedValue(undefined) };
    const controller = new ChannelsController(messages as never, history as never, {} as never);
    const request = { user: { sub: 'admin-1', email: 'sari@example.test', name: 'Sari', role: 'ANALYST', departments: [] } } as never;

    await controller.takeOver(CONVERSATION, request);
    await controller.reply(CONVERSATION, request, { text: 'halo', client_message_id: CLIENT_ID });
    expect(messages.takeOverConversation).toHaveBeenCalledWith(CONVERSATION, ACTOR);
    expect(messages.replyAsAgent).toHaveBeenCalledWith(CONVERSATION, { text: 'halo', client_message_id: CLIENT_ID }, ACTOR);
  });
});

// --- what the dashboard reads -----------------------------------------------------------------

describe('the thread of a taken-over conversation', () => {
  const conversation: ConversationRow = {
    id: CONVERSATION, status: SESSION_STATUS.takenOver, channel: 'whatsapp',
    started_at: '2026-10-23T03:00:00Z', last_message_at: '2026-10-23T03:05:00Z',
    display_name: 'Budi', external_id: CUSTOMER,
    conversation_state: { takeover: { ...TAKEOVER, extra: 'not shown' } as never },
  };
  const message = (patch: Partial<MessageRow>): MessageRow => ({
    id: 'm', created_at: '2026-10-23T03:05:00Z', direction: 'INBOUND', role: 'USER', message_type: 'text',
    content: { type: 'text', text: 'halo' }, detected_language: null, classification: null, external_message_id: null,
    categorization_id: null, category: null, confidence: null, language: null, has_cv: null, needs_manual_review: null,
    summary: null, others_reason: null, flags: null, is_complaint: null, routing_key: null, product_category: null,
    auto_reply_status: null, forward_status: null, classified_at: null, auto_replied_at: null, forwarded_at: null,
    pic_name: null, pic_category: null, total_count: 3, ...patch,
  });

  it('carries who took it over, the agent as author of their reply, and the last customer message time', () => {
    const thread = buildThread(conversation, [
      message({ id: 'in-1', created_at: '2026-10-23T03:05:00Z' }),
      message({ id: 'in-2', created_at: '2026-10-23T03:07:00Z' }),
      message({
        id: 'out-1', created_at: '2026-10-23T03:10:00Z', direction: 'OUTBOUND', role: 'ASSISTANT', external_message_id: `agent-${CLIENT_ID}`,
        content: { type: 'text', text: 'Baik', author: { kind: 'agent', admin_id: 'admin-1', email: 'sari@example.test', name: 'Sari' } },
      }),
    ], [{
      id: 'd-1', message_id: 'out-1', idempotency_key: `agent-${CLIENT_ID}`, kind: 'AGENT_REPLY', status: 'SENT',
      attempted_at: '2026-10-23T03:10:01Z', error_message: null, gateway_tracked: true, last_ack_at: null, target_name: null,
    }]);

    expect(thread.takeover).toEqual(TAKEOVER);
    expect(thread.last_customer_message_at).toBe('2026-10-23T03:07:00.000Z');
    const agent = thread.messages.find((entry) => entry.id === 'out-1')!;
    expect(agent.author).toEqual({ kind: 'agent', name: 'Sari', email: 'sari@example.test' });
    expect(agent.client_message_id).toBe(CLIENT_ID);
    expect(agent.deliveries).toMatchObject([{ kind: 'AGENT_REPLY', status: 'SENT' }]);
    expect(thread.messages.find((entry) => entry.id === 'in-1')!.author).toBeNull();
  });
});
