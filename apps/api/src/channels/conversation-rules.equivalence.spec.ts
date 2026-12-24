import { resolve } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { CategoryClassification, IncomingMessage } from '@integra/shared';
import { SalesIntakeService, type IntakeState } from '../intake/sales-intake.service';
import {
  ConversationSessionService, handoverStatus, type SessionEscalation, type SessionMatter, type SessionRefinement,
} from '../intake/conversation-session.service';
import { PicForwardPreviewService } from '../pic/pic-forward-preview.service';
import { PromptService } from '../prompt/prompt.service';
import { RuleFileLoaderService } from '../rules/rule-file-loader.service';
import { RuleSourceAdapterService } from '../rules/rule-source-adapter.service';
import { OTHERS_NOT_FORWARDED } from '../rules/rule-policy.schema';
import type { ProcessResult } from '../orchestrator/orchestrator.service';
import type { SimContact, SimConversation, SimMessage } from '../orchestrator/playground-simulation.schema';
import { PlaygroundSimulationService, earlierTurns } from '../orchestrator/playground-simulation.service';
import { ChannelMessageService } from './channel-message.service';
import { InboundBurstService } from './inbound-burst.service';
import { closableBySweeper, escalationSummary, takeoverDecision, unclearStep, type EarlierTurns } from './conversation-rules';

/**
 * One source of logic (docs/PLAYGROUND-SIMULATION-PLAN.md §2): for the same scenario, the WhatsApp
 * path (ChannelMessageService and friends over a mocked database, gateway and forwarder) and the
 * playground simulation (PlaygroundSimulationService over a browser snapshot) reach the same
 * decision. Both call the functions in conversation-rules; these tests hold them to it from the
 * outside, so a decision re-implemented on either side shows up here.
 */

const PIC = {
  id: '11111111-1111-4111-8111-111111111111', category: 'SALES' as const, routing_key: 'SALES', name: 'Sales PIC',
  wa_number: '628000000002', email: 'sales@example.test', priority: 1, active: true, source: 'database' as const,
};
const CONTACT = '628000000001';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const hoursAgo = (hours: number, from = Date.now()) => new Date(from - hours * 3_600_000).toISOString();

let policies: Map<string, unknown>;
beforeAll(async () => {
  const files = await new RuleFileLoaderService().load(resolve(__dirname, '../../../../rule'));
  const adapter = new RuleSourceAdapterService();
  policies = new Map(files.map((file) => adapter.adapt(file)).map((source) => [source.metadata.kind, source.rawDocument]));
});
const rules = () => ({ getPolicy: vi.fn((kind: string) => structuredClone(policies.get(kind))) });

const classification = (patch: Partial<CategoryClassification> = {}): CategoryClassification => ({
  category: 'SALES', language: 'id', confidence: 'high', has_cv: false, needs_manual_review: false,
  summary: 'Buyer asks about hotel doors.', others_reason: null, flags: [], is_complaint: false,
  product_category: null, product_confidence: 'unknown', product_reason: '', ...patch,
});

const intakeState = (patch: Partial<IntakeState> = {}): IntakeState => ({
  scope: 'short', fields: { items: 'pintu kamar hotel' }, asked_turns: 1,
  started_at: hoursAgo(1), updated_at: hoursAgo(1), handover_reason: null, handed_over_at: null, ...patch,
});

/** One orchestrator result, handed to both paths. */
function result(patch: {
  classification?: CategoryClassification;
  reply?: Partial<ProcessResult['plan']['auto_reply']>;
  forward?: Partial<ProcessResult['plan']['forward']>;
  conversation?: Partial<ProcessResult['conversation']>;
  route?: Partial<ProcessResult['route']>;
} = {}): ProcessResult {
  const cls = patch.classification ?? classification();
  return {
    classification: cls,
    route: { category: cls.category, pic: { ...PIC, email: PIC.email }, special_action: null, routing_key: cls.category, product_group: null, product_fallback_reason: null, ...patch.route },
    plan: {
      auto_reply: { send: true, text: 'Terima kasih.', language: 'id', includes_pic_contact: false, ...patch.reply },
      forward: { send: true, pic_id: PIC.id, pic_name: PIC.name, pic_wa_number: PIC.wa_number, ...patch.forward },
    },
    conversation: { mode: 'single_shot', new_matter: false, ...patch.conversation },
    validation: { valid: true, errors: [], warnings: [] },
    debug: { knowledge_hits: 0, latency_ms: 1 },
  };
}

// --- the real path -------------------------------------------------------------------------------

interface RealOutcome {
  auto_reply: string; forward: string;
  writes: Array<{
    conversation: string; status: string; intake: IntakeState | null; matter: Omit<SessionMatter, 'handed_over_at'> | null;
    refined: Omit<SessionRefinement, 'at' | 'inbound_message_id'> | null;
    escalated: Omit<SessionEscalation, 'at' | 'inbound_message_id'> | null;
  }>;
  moved: boolean;
  forwards: number;
  /** Why the conversation was raised for a person, if it was. */
  alert: string | null;
}

interface Scenario {
  previousIntake?: IntakeState | null;
  takeover?: boolean;
  /** The conversation's matter before the message. */
  matter?: SessionMatter | null;
  /** The earlier message was filed OTHERS for this reason, rather than as a Sales enquiry. */
  othersReason?: string;
}

const stripEscalated = (escalated: SessionEscalation | null | undefined) => {
  if (!escalated) return null;
  const { at: _ignored, inbound_message_id: _anchor, ...rest } = escalated;
  return rest;
};

const stripRefined = (refined: SessionRefinement | null | undefined) => {
  if (!refined) return null;
  // The two paths name the anchor differently ('inbound-1' against a uuid); both name their own.
  const { at: _ignored, inbound_message_id: _anchor, ...rest } = refined;
  return rest;
};

async function realComplete(status: string, processResult: ProcessResult, options: Scenario = {}): Promise<RealOutcome> {
  const writes: RealOutcome['writes'] = [];
  const database = {
    query: vi.fn(async (sql: string) => {
      if (sql.includes("conversation_state ? 'takeover'")) return { rows: [{ status, taken_over: Boolean(options.takeover) }], rowCount: 1 };
      if (sql.includes("mc.category = 'OTHERS' AND mc.inbound_message_id <>")) {
        return options.othersReason
          ? { rows: [{ category: 'OTHERS', others_reason: options.othersReason, label_source: 'classifier', at: hoursAgo(1) }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM message_categorizations mc')) {
        return { rows: [{ inbound_message_id: 'previous-1', category: 'SALES', routing_key: 'SALES', summary: 'Earlier enquiry.', language: 'id', needs_manual_review: false, content: { type: 'text', text: 'Butuh pintu' }, channel: 'whatsapp', external_id: CONTACT, display_name: 'Budi' }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO conversation_messages')) return { rows: [{ id: 'outbound-1' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }),
  };
  const gateway = { send: vi.fn().mockResolvedValue({ status: 201, body: { data: { message_id: 'gw-1' } } }) };
  const forwarding = { forwardToCategory: vi.fn().mockResolvedValue({ sent: true, pic: PIC, kind: 'PIC_FORWARD', idempotency_key: 'k' }) };
  // What the row holds after the write: an intake keeps the matter it had unless it clarified one.
  const record = (
    conversation: string, nextStatus: string, intake: IntakeState | null, matter: SessionMatter | null, refined: SessionRefinement | null,
    escalated: SessionEscalation | null = null,
  ) => {
    const { handed_over_at: _ignored, ...rest } = matter ?? ({} as SessionMatter);
    writes.push({ conversation, status: nextStatus, intake, matter: matter ? rest : null, refined: stripRefined(refined), escalated: stripEscalated(escalated) });
  };
  const sessions = {
    load: vi.fn().mockResolvedValue({ conversation_id: 'conversation-1', status, intake: options.previousIntake ?? null, matter: options.matter ?? null, last_message_at: hoursAgo(1) }),
    saveIntake: vi.fn(async (id: string, intake: IntakeState, refined?: SessionRefinement | null) =>
      record(id, 'INTAKE', intake, refined ? null : options.matter ?? null, refined ?? null)),
    saveHandover: vi.fn(async (id: string, input: { intake?: IntakeState | null; matter: SessionMatter; close?: boolean; refined?: SessionRefinement | null; escalated?: SessionEscalation | null }) =>
      record(id, handoverStatus(input.close), input.intake ?? null, input.matter, input.refined ?? null, input.escalated ?? null)),
    startNewMatter: vi.fn().mockResolvedValue('conversation-2'),
  };
  const intake = new SalesIntakeService({} as never, rules() as never);
  const alerts = { raise: vi.fn().mockResolvedValue(true) };
  const service = new ChannelMessageService(
    database as never, gateway as never, {} as never, forwarding as never, undefined, sessions as never, intake, new PromptService(rules() as never),
    undefined, alerts as never,
  );
  const payload: IncomingMessage = {
    channel: 'whatsapp', session_id: 's', external_message_id: 'wa-1', sender: { id: CONTACT, name: 'Budi' },
    message: { type: 'text', text: 'Butuh 120 pintu' }, timestamp: new Date().toISOString(),
  };
  const done = await service.complete({ conversation_id: 'conversation-1', inbound_message_id: 'inbound-1', payload, result: processResult as never }) as { auto_reply: string; forward: string };
  // Nothing was ever sent for real: these are mocks, and they are the only way out.
  return {
    auto_reply: done.auto_reply, forward: done.forward, writes,
    moved: sessions.startNewMatter.mock.calls.length > 0,
    forwards: forwarding.forwardToCategory.mock.calls.length,
    alert: (alerts.raise.mock.calls[0]?.[0] as { reason?: string } | undefined)?.reason ?? null,
  };
}

// --- the simulation ------------------------------------------------------------------------------

function simulation(processResult?: ProcessResult) {
  const orchestrator = { process: vi.fn(async () => structuredClone(processResult!)) };
  const registry = { isConfidential: vi.fn(async () => false), resolveChainByKey: vi.fn(async () => [PIC]) };
  const service = new PlaygroundSimulationService(
    orchestrator as never, new SalesIntakeService({} as never, rules() as never), new PromptService(rules() as never),
    new PicForwardPreviewService(registry as never),
  );
  return { service, orchestrator, registry };
}

const customer = (id: string, at: string, text: string, patch: Partial<SimMessage> = {}): SimMessage => ({
  id, at, kind: 'customer', text, processed_in: null, reply_to: null, result: null, author: null, event: null, ...patch,
});

const conversation = (patch: Partial<SimConversation> = {}): SimConversation => ({
  id: uuid(100), status: 'AI_ACTIVE', started_at: hoursAgo(2), last_message_at: hoursAgo(0), summary: null,
  intake: null, matter: null, takeover: null, messages: [], ...patch,
});

const contactWith = (...conversations: SimConversation[]): SimContact => ({ id: uuid(1), name: 'Budi', number: CONTACT, conversations });

/** A categorized earlier message, the anchor a swept or abandoned intake is forwarded from. */
const categorized = (id: string, at: string): SimMessage => customer(id, at, 'Butuh pintu', {
  processed_in: id,
  result: {
    classified_at: at, category: 'SALES', confidence: 'high', language: 'id', has_cv: false, needs_manual_review: false,
    summary: 'Earlier enquiry.', others_reason: null, flags: [], is_complaint: false, product_category: null, routing_key: 'SALES',
    product_fallback_reason: null, special_action: null, label_source: 'classifier', mode: 'intake_ask', new_matter: false,
    handover_reason: null, session_state: 'intake', pic_name: null, alert: null,
    auto_reply: { status: 'SENT', reason: null, generated: false },
    forward: { status: 'SKIPPED', reason: null, pic_name: null, pic_email: null, summary: null, error: null },
    merged: 1, validation_errors: [], model: null, latency_ms: null, knowledge_hits: null,
  },
});

async function simComplete(status: string, processResult: ProcessResult, options: Scenario = {}) {
  const { service } = simulation(processResult);
  const anchorAt = new Date().toISOString();
  const earlier = categorized(uuid(201), hoursAgo(1));
  if (options.othersReason) earlier.result = { ...earlier.result!, category: 'OTHERS', others_reason: options.othersReason, routing_key: 'OTHERS' };
  const start = conversation({
    status: status as SimConversation['status'],
    intake: options.previousIntake ?? null,
    matter: options.matter ?? null,
    takeover: options.takeover ? { by_admin_id: 'a', by_email: 'a@example.test', by_name: 'Admin', at: hoursAgo(1) } : null,
    messages: [earlier, customer(uuid(202), anchorAt, 'Butuh 120 pintu')],
  });
  const out = await service.process({ contact: contactWith(start), conversation_id: start.id, message_id: uuid(202), now: anchorAt, swept_until: anchorAt });
  const anchor = out.contact.conversations.flatMap((c) => c.messages).find((m) => m.id === uuid(202))!;
  const replies = out.contact.conversations.flatMap((c) => c.messages).filter((m) => m.kind === 'assistant');
  return { contact: out.contact, anchor, replies, moved: out.contact.conversations.length > 1 };
}

const strip = (matter: SimConversation['matter'] | SessionMatter | null | undefined) => {
  if (!matter) return null;
  const { handed_over_at: _ignored, ...rest } = matter as SessionMatter;
  return rest;
};

describe('equivalence: completing a turn (ChannelMessageService.complete vs the simulation)', () => {
  const othersMatter: SessionMatter = { category: 'OTHERS', routing_key: 'OTHERS', pic_id: null, pic_name: 'General PIC', handed_over_at: hoursAgo(1) };
  const clarified = { matter: othersMatter, othersReason: 'media_no_caption' };
  const cases: Array<[string, string, () => ProcessResult, Scenario?]> = [
    ['an intake question', 'AI_ACTIVE', () => result({ reply: { reason: 'intake_question' }, forward: { send: false }, conversation: { mode: 'intake_ask', intake_state: intakeState() } })],
    ['a handover that gives the PIC contact', 'INTAKE', () => result({ reply: { includes_pic_contact: true }, conversation: { mode: 'handover', intake_state: intakeState({ handover_reason: 'complete' }), summary: 'Ringkasan' } })],
    ['a single shot without the contact', 'AI_ACTIVE', () => result({ classification: classification({ category: 'SUPPLIER' }) })],
    ['an OTHERS greeting kept on the dashboard', 'AI_ACTIVE', () => result({ classification: classification({ category: 'OTHERS', others_reason: 'greeting' }), reply: { send: false, text: null }, forward: { send: false, reason: OTHERS_NOT_FORWARDED } })],
    ['a relayed follow-up', 'HANDED_OVER', () => result({ reply: { send: false, text: null }, conversation: { mode: 'relay', label_source: 'conversation' } })],
    ['a message in the quiet window', 'CONTACT_SENT', () => result({ reply: { send: false, text: null }, forward: { send: false, reason: 'closed_after_contact' }, conversation: { mode: 'redirect' } })],
    ['a new detail in the quiet window', 'CONTACT_SENT', () => result({ forward: { reason: 'quiet_follow_up' }, conversation: { mode: 'redirect', label_source: 'conversation' } })],
    ['a complaint in the quiet window', 'CONTACT_SENT', () => result({ classification: classification({ is_complaint: true }), forward: { reason: 'quiet_complaint' }, conversation: { mode: 'redirect', label_source: 'conversation', alert: 'quiet_complaint' } })],
    ['a quiet-window message nothing could read', 'CONTACT_SENT', () => result({ reply: { send: false, text: null }, forward: { reason: 'quiet_unread' }, conversation: { mode: 'redirect', label_source: 'conversation', alert: 'quiet_unread' } })],
    ['a new matter in the quiet window', 'CONTACT_SENT', () => result({ classification: classification({ category: 'JOB' }), reply: { includes_pic_contact: true }, conversation: { mode: 'single_shot', new_matter: true } })],
    ['a question from another category\'s checklist', 'AI_ACTIVE', () => result({ classification: classification({ category: 'SUPPLIER' }), reply: { reason: 'intake_question' }, forward: { send: false }, conversation: { mode: 'intake_ask', intake_state: intakeState({ category: 'SUPPLIER', fields: { goods: 'engsel' } }) } })],
    ['a new matter leaving another category\'s checklist', 'INTAKE', () => result({ classification: classification({ category: 'JOB' }), conversation: { mode: 'single_shot', new_matter: true } }), { previousIntake: intakeState({ category: 'SUPPLIER', fields: { goods: 'engsel' } }) }],
    ['a taken-over conversation', 'TAKEN_OVER', () => result({ reply: { send: false, text: null }, forward: { send: false, reason: 'taken_over' }, conversation: { mode: 'taken_over' } }), { takeover: true }],
    ['a new matter leaving an intake with a product', 'INTAKE', () => result({ classification: classification({ category: 'JOB' }), conversation: { mode: 'single_shot', new_matter: true } }), { previousIntake: intakeState() }],
    ['a new matter leaving an intake without a product', 'INTAKE', () => result({ classification: classification({ category: 'JOB' }), conversation: { mode: 'single_shot', new_matter: true } }), { previousIntake: intakeState({ fields: {} }) }],
    ['a new matter while taken over stays put', 'TAKEN_OVER', () => result({ classification: classification({ category: 'JOB' }), reply: { send: false, text: null }, forward: { send: false }, conversation: { mode: 'taken_over', new_matter: true } }), { takeover: true }],
    // The case of 2026-10-30: videos without a caption, then "we make drawer slides and hinges".
    ['an OTHERS conversation clarified as SUPPLIER', 'HANDED_OVER', () => result({ classification: classification({ category: 'SUPPLIER' }), conversation: { mode: 'single_shot', new_matter: false, refined_from: 'OTHERS', earlier_attachments: true } }), clarified],
    ['an OTHERS conversation clarified into a Sales intake', 'HANDED_OVER', () => result({ reply: { reason: 'intake_question' }, forward: { send: false }, conversation: { mode: 'intake_ask', new_matter: false, refined_from: 'OTHERS', intake_state: intakeState() } }), clarified],
    // The case of 2026-10-30, third turn: the questions ran out and the General PIC has it.
    ['an unclear conversation escalated to the General PIC', 'AI_ACTIVE', () => result({ classification: classification({ category: 'OTHERS', others_reason: 'unclear', confidence: 'low' }), reply: { reason: 'others_unclear_handover' }, forward: { reason: 'unclear_escalated', summary: 'Diteruskan otomatis' }, conversation: { mode: 'single_shot', escalation: { reason: 'unclear_escalated', asked: 2 } } })],
    // F1: forwarded anyway by a warning label, so the customer is told and the conversation handed over.
    ['an unclear turn forwarded anyway because of a warning label', 'AI_ACTIVE', () => result({ classification: classification({ category: 'OTHERS', others_reason: 'unclear', confidence: 'low', flags: ['human_requested'] }), reply: { reason: 'others_unclear_handover' } })],
    ['an unclear question kept on the dashboard', 'AI_ACTIVE', () => result({ classification: classification({ category: 'OTHERS', others_reason: 'unclear', confidence: 'low' }), reply: { reason: 'others_unclear' }, forward: { send: false, reason: OTHERS_NOT_FORWARDED } })],
    // 2026-12-11: a report of misconduct goes to its own desk, with no contact, and stays HANDED_OVER.
    ['a misconduct report answered without a contact', 'AI_ACTIVE', () => result({ classification: classification({ category: 'HR', flags: ['misconduct_report'] }), reply: { reason: 'misconduct_report_reply', generated: true }, route: { routing_key: 'HR_MISCONDUCT' } })],
    ['a misconduct report leaving a Sales intake as a new matter', 'INTAKE', () => result({ classification: classification({ category: 'HR', flags: ['misconduct_report'] }), reply: { reason: 'misconduct_report_template' }, route: { routing_key: 'HR_MISCONDUCT' }, conversation: { mode: 'single_shot', new_matter: true } }), { previousIntake: intakeState() }],
    ['a follow-up relayed to the PIC holding a misconduct report', 'HANDED_OVER', () => result({ classification: classification({ category: 'HR' }), reply: { send: false, text: null }, route: { routing_key: 'HR_MISCONDUCT' }, conversation: { mode: 'relay', label_source: 'conversation' } }), { matter: { category: 'HR', routing_key: 'HR_MISCONDUCT', pic_id: null, pic_name: 'HR PIC', handed_over_at: hoursAgo(1) } }],
    ['a Internal Audit misconduct report answered without a contact', 'AI_ACTIVE', () => result({ classification: classification({ category: 'INTERNAL_AUDIT', flags: ['misconduct_report'] }), reply: { reason: 'misconduct_report_reply', generated: true }, route: { routing_key: 'INTERNAL_AUDIT_MISCONDUCT' } })],
    ['a Internal Audit misconduct report leaving a Sales intake as a new matter', 'INTAKE', () => result({ classification: classification({ category: 'INTERNAL_AUDIT', flags: ['misconduct_report'] }), reply: { reason: 'misconduct_report_template' }, route: { routing_key: 'INTERNAL_AUDIT_MISCONDUCT' }, conversation: { mode: 'single_shot', new_matter: true } }), { previousIntake: intakeState() }],
    ['a follow-up relayed to the PIC holding a Internal Audit misconduct report', 'HANDED_OVER', () => result({ classification: classification({ category: 'INTERNAL_AUDIT' }), reply: { send: false, text: null }, route: { routing_key: 'INTERNAL_AUDIT_MISCONDUCT' }, conversation: { mode: 'relay', label_source: 'conversation' } }), { matter: { category: 'INTERNAL_AUDIT', routing_key: 'INTERNAL_AUDIT_MISCONDUCT', pic_id: null, pic_name: 'HR PIC', handed_over_at: hoursAgo(1) } }],
    ['an OTHERS follow-up relayed to the General PIC', 'HANDED_OVER', () => result({ classification: classification({ category: 'OTHERS', others_reason: 'media_no_caption' }), reply: { send: false, text: null }, conversation: { mode: 'relay', label_source: 'conversation' } }), clarified],
  ];

  for (const [name, status, make, options] of cases) {
    it(`decides the same for ${name}`, async () => {
      const real = await realComplete(status, make(), options);
      const sim = await simComplete(status, make(), options);

      // Delivery: what went out (real) is what would go out (simulated).
      expect(sim.anchor.result!.auto_reply.status).toBe(real.auto_reply);
      expect(sim.anchor.result!.forward.status).toBe(real.forward);
      expect(sim.replies.length).toBe(real.auto_reply === 'SENT' ? 1 : 0);

      // A change of subject moves the burst in both, or in neither.
      expect(sim.moved).toBe(real.moved);
      const [original, moved] = sim.contact.conversations;
      if (real.moved) expect(original!.status).toBe('CLOSED');

      // The session writes, conversation by conversation.
      for (const write of real.writes) {
        const target = write.conversation === 'conversation-2' ? moved! : original!;
        // The conversation a burst moved out of is then closed by startNewMatter, after the write.
        expect(target.status).toBe(real.moved && write.conversation === 'conversation-1' ? 'CLOSED' : write.status);
        if (write.intake) expect(target.intake).toMatchObject({ ...write.intake, started_at: expect.any(String), updated_at: expect.any(String), handed_over_at: write.intake.handed_over_at ? expect.any(String) : null });
        expect(strip(target.matter)).toEqual(write.matter);
        // A clarified OTHERS conversation records the same change in both.
        expect(stripRefined(target.refined as SessionRefinement | null)).toEqual(write.refined);
        // So does an unclear conversation handed to the General PIC after its questions.
        expect(stripEscalated(target.escalated as SessionEscalation | null)).toEqual(write.escalated);
      }
      expect(sim.anchor.result!.alert).toBe(real.alert);
      // As many forwards: the burst's own, plus an abandoned intake handed over on the way out.
      const handedOver = original!.messages.filter((message) => message.event?.code === 'intake_handed_over').length;
      expect(handedOver + (sim.anchor.result!.forward.status === 'SENT' ? 1 : 0)).toBe(real.forwards);
      // And nothing moved where the real path wrote nothing.
      if (!real.writes.some((write) => write.conversation === 'conversation-1') && !real.moved) expect(original!.status).toBe(status);
      if (real.moved && !real.writes.some((write) => write.conversation === 'conversation-2')) expect(moved!.status).toBe('AI_ACTIVE');
    });
  }
});

describe('equivalence: accepting a message (ChannelMessageService.accept vs the simulation)', () => {
  async function realAccept(rows: Array<{ id: string; status: string; started_at: string; last_message_at: string | null; handed_over_at?: string | null }>) {
    const client = { query: vi.fn(async (sql: string) => {
      if (sql.includes('FROM chatbots')) return { rows: [{ id: 'chatbot-1' }] };
      if (sql.includes('INSERT INTO contacts')) return { rows: [{ id: 'contact-1' }] };
      if (sql.includes('FROM conversations')) return { rows };
      if (sql.includes('INSERT INTO conversations')) return { rows: [{ id: 'new', status: 'AI_ACTIVE' }] };
      if (sql.includes('INSERT INTO conversation_messages')) return { rows: [{ id: 'message-1' }] };
      return { rows: [] };
    }) };
    const database = { transaction: vi.fn(async (work: (value: typeof client) => Promise<unknown>) => work(client)) };
    const svc = new ChannelMessageService(database as never, { send: vi.fn() } as never, { add: vi.fn().mockResolvedValue({}) } as never);
    const accepted = await svc.accept({
      channel: 'whatsapp', session_id: 's', external_message_id: 'wa-1', sender: { id: CONTACT, name: 'Budi' },
      message: { type: 'text', text: 'Halo' }, timestamp: new Date().toISOString(),
    }) as { conversation_id: string };
    return accepted.conversation_id;
  }

  const scenarios: Array<[string, Array<Partial<SimConversation> & { id: string }>]> = [
    ['no conversation yet', []],
    ['only a closed one', [{ id: uuid(11), status: 'CLOSED' }]],
    ['an active one', [{ id: uuid(12), status: 'AI_ACTIVE' }]],
    ['contact sent two hours ago', [{ id: uuid(13), status: 'CONTACT_SENT', matter: { category: 'SALES', routing_key: 'SALES', pic_id: null, pic_name: 'Sales PIC', handed_over_at: hoursAgo(2) } }]],
    ['contact sent 25 hours ago, not yet swept', [{ id: uuid(14), status: 'CONTACT_SENT', matter: { category: 'SALES', routing_key: 'SALES', pic_id: null, pic_name: 'Sales PIC', handed_over_at: hoursAgo(25) } }]],
    ['taken over three days ago', [{ id: uuid(15), status: 'TAKEN_OVER', last_message_at: hoursAgo(72), started_at: hoursAgo(80) }]],
    ['the newest open one among several', [
      { id: uuid(16), status: 'HANDED_OVER', started_at: hoursAgo(10) },
      { id: uuid(17), status: 'INTAKE', started_at: hoursAgo(3) },
      { id: uuid(18), status: 'CLOSED', started_at: hoursAgo(1) },
    ]],
  ];

  for (const [name, list] of scenarios) {
    it(`files the message into the same conversation: ${name}`, async () => {
      const conversations = list.map((entry) => conversation(entry));
      const rows = conversations.filter((c) => c.status !== 'CLOSED')
        .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))
        .map((c) => ({ id: c.id, status: c.status, started_at: c.started_at, last_message_at: c.last_message_at, handed_over_at: c.matter?.handed_over_at ?? null }));
      const real = await realAccept(rows);
      const { service } = simulation();
      const sim = await service.inbound({ contact: contactWith(...conversations), text: 'Halo', at: new Date().toISOString(), swept_until: new Date().toISOString() });
      if (real === 'new') expect(sim.report.created).toBe(true);
      else expect(sim.report).toMatchObject({ created: false, conversation_id: real });
    });
  }
});

describe('equivalence: merging a burst (InboundBurstService.claim vs the simulation)', () => {
  const base = Date.parse('2026-10-28T03:00:00Z');
  const at = (seconds: number) => new Date(base + seconds * 1000).toISOString();

  async function realClaim(rows: Array<{ id: string; at: string; text: string; processed: string | null }>, anchorId: string) {
    const anchor = rows.find((row) => row.id === anchorId)!;
    const toRow = (row: typeof rows[number]) => ({
      id: row.id, created_at: row.at, at_us: String(Date.parse(row.at) * 1000), processed_in_message_id: row.processed,
      message_type: 'text', content: { type: 'text', text: row.text },
    });
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FOR UPDATE')) return { rows: [toRow(anchor)], rowCount: 1 };
      if (sql.includes('LIMIT $5')) return { rows: rows.map(toRow).reverse(), rowCount: rows.length };
      if (sql.includes('SELECT contact_id, chatbot_id')) return { rows: [{ contact_id: 'c', chatbot_id: 'b' }] };
      return { rows: [], rowCount: 0 };
    });
    const database = { transaction: vi.fn(async (work: (client: { query: typeof query }) => unknown) => work({ query })) };
    return new InboundBurstService(database as never).claim('conversation-1', anchorId);
  }

  async function simClaim(rows: Array<{ id: string; at: string; text: string; processed: string | null }>, anchorId: string) {
    const { service, orchestrator } = simulation(result({ conversation: { mode: 'single_shot' } }));
    const start = conversation({ messages: rows.map((row) => customer(row.id, row.at, row.text, { processed_in: row.processed })) });
    const out = await service.process({ contact: contactWith(start), conversation_id: start.id, message_id: anchorId, now: at(60), swept_until: at(60) });
    return { report: out.report as { skipped?: string; burst?: string[] }, message: orchestrator.process.mock.calls[0]?.[0] as { message: string } | undefined };
  }

  const bubbles = [
    { id: uuid(31), at: at(0), text: 'Halo', processed: null },
    { id: uuid(32), at: at(4), text: 'mau tanya', processed: null },
    { id: uuid(33), at: at(9), text: 'butuh 120 pintu kamar hotel', processed: null },
  ];
  const cases: Array<[string, typeof bubbles, string]> = [
    ['three bubbles, claimed by the newest', bubbles, uuid(33)],
    ['an older bubble steps aside for a newer one', bubbles, uuid(31)],
    ['a bubble already covered by a later run', bubbles.map((b) => ({ ...b, processed: uuid(33) })), uuid(32)],
    ['a bubble beyond the ten-minute lookback stays out', [{ id: uuid(34), at: at(-900), text: 'lama', processed: null }, ...bubbles], uuid(33)],
    ['an earlier processed message stays out', [{ id: uuid(35), at: at(-5), text: 'sudah', processed: uuid(35) }, ...bubbles], uuid(33)],
  ];

  for (const [name, rows, anchor] of cases) {
    it(`merges the same bubbles: ${name}`, async () => {
      const real = await realClaim(rows, anchor);
      const sim = await simClaim(rows, anchor);
      if (real.action === 'skip') {
        expect(sim.report.skipped).toBe(real.reason);
        expect(sim.message).toBeUndefined();
      } else {
        expect(sim.report.burst).toEqual(real.message_ids);
        expect(sim.message!.message).toBe(real.message.text);
      }
    });
  }
});

describe('equivalence: the sweeper (sweepIntakes vs the simulated clock)', () => {
  it('hands an idle intake over the same way: forward, the line with the PIC contact, CONTACT_SENT', async () => {
    const idle = intakeState({ started_at: hoursAgo(8), updated_at: hoursAgo(7) });
    // Real path.
    const writes: Array<{ close?: boolean; intake?: IntakeState | null; matter: SessionMatter }> = [];
    const database = { query: vi.fn(async (sql: string) => {
      if (sql.includes('FROM message_categorizations mc') && !sql.includes('pending_turn')) {
        return { rows: [{ inbound_message_id: 'inbound-1', category: 'SALES', routing_key: 'SALES', summary: 'Earlier enquiry.', language: 'id', needs_manual_review: false, content: { type: 'text', text: 'Butuh pintu' }, channel: 'whatsapp', external_id: CONTACT, display_name: 'Budi' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }) };
    const gateway = { send: vi.fn().mockResolvedValue({ status: 201, body: {} }) };
    const forwarding = { forwardToCategory: vi.fn().mockResolvedValue({ sent: true, pic: PIC, kind: 'PIC_FORWARD', idempotency_key: 'k' }) };
    const sessions = {
      staleIntakes: vi.fn().mockResolvedValue([{ conversation_id: 'conversation-1', status: 'INTAKE', intake: idle, matter: null, last_message_at: hoursAgo(7) }]),
      expiredRelays: vi.fn().mockResolvedValue([]), expiredContactWindows: vi.fn().mockResolvedValue([]), expiredTakeovers: vi.fn().mockResolvedValue([]),
      saveHandover: vi.fn(async (_id: string, input: { close?: boolean; intake?: IntakeState | null; matter: SessionMatter }) => { writes.push(input); }),
      close: vi.fn(),
    };
    const prompts = new PromptService(rules() as never);
    const intake = new SalesIntakeService({} as never, rules() as never);
    const real = new ChannelMessageService(database as never, gateway as never, {} as never, forwarding as never, undefined, sessions as never, intake, prompts);
    await real.sweepIntakes();
    const realLine = gateway.send.mock.calls[0]![0].text as string;

    // Simulation, same conversation, same clock.
    const { service } = simulation();
    const start = conversation({ status: 'INTAKE', intake: idle, last_message_at: hoursAgo(7), messages: [categorized(uuid(41), hoursAgo(7))] });
    const now = new Date().toISOString();
    const out = await service.sweep({ contact: contactWith(start), from: hoursAgo(7), to: now });
    const swept = out.contact.conversations[0]!;

    expect(writes).toHaveLength(1);
    expect(swept.status).toBe(handoverStatus(writes[0]!.close));
    expect(swept.status).toBe('CONTACT_SENT');
    expect(swept.intake?.handover_reason).toBe(writes[0]!.intake?.handover_reason);
    expect(strip(swept.matter)).toEqual(strip(writes[0]!.matter));
    expect(swept.messages.find((m) => m.kind === 'handover_line')?.text).toBe(realLine);
    expect(swept.messages.find((m) => m.result)?.result?.forward.status).toBe('SENT');
  });

  it('closes the same expired windows, a taken-over conversation by its own (2026-12-22)', async () => {
    const now = new Date();
    const conversations = [
      conversation({ id: uuid(51), status: 'HANDED_OVER', last_message_at: hoursAgo(25) }),
      conversation({ id: uuid(52), status: 'HANDED_OVER', last_message_at: hoursAgo(2) }),
      conversation({ id: uuid(53), status: 'CONTACT_SENT', last_message_at: hoursAgo(26), matter: { category: 'SALES', routing_key: 'SALES', pic_id: null, pic_name: null, handed_over_at: hoursAgo(30) } }),
      conversation({ id: uuid(54), status: 'CONTACT_SENT', matter: { category: 'SALES', routing_key: 'SALES', pic_id: null, pic_name: null, handed_over_at: hoursAgo(3) } }),
      conversation({ id: uuid(56), status: 'CONTACT_SENT', last_message_at: hoursAgo(2), matter: { category: 'SALES', routing_key: 'SALES', pic_id: null, pic_name: null, handed_over_at: hoursAgo(30) } }),
      // Taken over 90 hours ago; the customer wrote an hour ago, which extends nothing.
      conversation({ id: uuid(55), status: 'TAKEN_OVER', last_message_at: hoursAgo(1), takeover: { by_admin_id: 'a', by_email: 'a@example.test', by_name: 'Admin', at: hoursAgo(90) } }),
      conversation({
        id: uuid(57), status: 'TAKEN_OVER', takeover: { by_admin_id: 'a', by_email: 'a@example.test', by_name: 'Admin', at: hoursAgo(90) },
        messages: [customer(uuid(58), hoursAgo(3), 'Baik, saya cek', { kind: 'agent' })],
      }),
    ];
    // The session service's sweeper queries, over the same rows.
    const database = { query: vi.fn(async (_sql: string, values: unknown[]) => ({
      rows: conversations.filter((c) => c.status === values[0]).map((c) => ({ id: c.id, status: c.status, last_message_at: c.last_message_at, handed_over_at: c.matter?.handed_over_at ?? null,
        taken_over_at: c.takeover?.at ?? null, last_staff_message_at: c.messages.find((m) => m.kind === 'agent')?.at ?? null })),
    })) };
    const sessions = new ConversationSessionService(database as never);
    const realClosed = [...await sessions.expiredRelays(24, 100, now), ...await sessions.expiredContactWindows(24, 100, now)]
      .filter((id) => closableBySweeper(conversations.find((c) => c.id === id)!.status))
      .concat(await sessions.expiredTakeovers(24, 50, now));

    const { service } = simulation();
    const out = await service.sweep({ contact: contactWith(...conversations), from: now.toISOString(), to: now.toISOString() });
    // A sweep with from === to runs nothing; run it from just before.
    const swept = (await service.sweep({ contact: contactWith(...conversations), from: null, to: now.toISOString() })).contact;
    expect(out.contact.conversations.every((c, index) => c.status === conversations[index]!.status)).toBe(true);
    const simClosed = swept.conversations.filter((c) => c.status === 'CLOSED').map((c) => c.id);
    expect(simClosed.sort()).toEqual(realClosed.sort());
    expect(simClosed).toEqual([uuid(51), uuid(53), uuid(55)].sort());
  });
});

describe('equivalence: actions from the dashboard', () => {
  it('takes over from the same statuses, with the same refusals', async () => {
    for (const status of ['AI_ACTIVE', 'INTAKE', 'HANDED_OVER', 'CONTACT_SENT', 'TAKEN_OVER', 'CLOSED'] as const) {
      const row = { status, conversation_state: {} };
      const client = { query: vi.fn(async (sql: string) => (sql.includes('FOR UPDATE') ? { rows: [row] } : { rows: [] })) };
      const real = await new ConversationSessionService({ transaction: vi.fn(async (work: (c: typeof client) => unknown) => work(client)) } as never)
        .takeOver('conversation-1', { id: 'a', email: 'a@example.test', name: 'Admin' });
      const { service } = simulation();
      const start = conversation({ status });
      const now = new Date().toISOString();
      const sim = await service.takeOver({ contact: contactWith(start), conversation_id: start.id, now, swept_until: now }, { id: 'a', email: 'a@example.test', name: 'Admin' })
        .then((out) => ({ outcome: (out.report as { already: boolean }).already ? 'already' : 'taken_over', status: out.contact.conversations[0]!.status }))
        .catch(() => ({ outcome: 'refused', status }));
      const expected = real.outcome === 'closed' || real.outcome === 'not_allowed' ? 'refused' : real.outcome;
      expect(sim.outcome).toBe(expected);
      expect(takeoverDecision(status)).toBe(real.outcome === 'taken_over' ? 'take' : real.outcome);
      if (real.outcome === 'taken_over') expect(sim.status).toBe('TAKEN_OVER');
    }
  });
});

describe('equivalence: counting unclear turns (ConversationSessionService.earlierTurns vs the simulation snapshot)', () => {
  // The case of 2026-10-30, before its third unclear message: a greeting, then two unclear turns,
  // the second sent as two bubbles. Each side reads it from where it keeps it.
  const base = Date.parse('2026-10-30T12:00:00Z');
  const at = (minutes: number) => new Date(base + minutes * 60_000).toISOString();
  const turns = [
    { id: uuid(61), bubbles: [{ id: uuid(61), text: 'Malam 🙏🏻' }], at: at(0), category: 'OTHERS', others_reason: 'greeting', reply: 'Halo, ada yang bisa kami bantu?' },
    { id: uuid(62), bubbles: [{ id: uuid(62), text: 'Mohon info alat berat di jalan betro' }], at: at(2), category: 'OTHERS', others_reason: 'unclear', reply: 'Informasi apa yang Anda cari?' },
    { id: uuid(64), bubbles: [{ id: uuid(63), text: 'Ingin mengetahui' }, { id: uuid(64), text: 'lokasi purna jual alat berat' }], at: at(4), category: 'OTHERS', others_reason: 'unclear', reply: 'Apakah Anda ingin membeli atau menjual?' },
  ];
  const current = uuid(65);

  async function realEarlier() {
    const query = vi.fn(async (sql: string, values: unknown[]) => {
      if (sql.includes('FROM message_categorizations mc')) {
        expect(values[1]).toBe(current);
        return { rows: [...turns].reverse().map((entry) => ({
          inbound_message_id: entry.id, category: entry.category, others_reason: entry.others_reason, label_source: 'classifier',
          text: entry.bubbles.map((bubble) => bubble.text).join('\n'), at: entry.at,
        })) };
      }
      if (sql.includes("direction = 'OUTBOUND'")) return { rows: [...turns].reverse().map((entry) => ({ text: entry.reply })) };
      return { rows: [] };
    });
    return new ConversationSessionService({ query } as never).earlierTurns('conversation-1', current);
  }

  function simEarlier() {
    const messages: SimMessage[] = [];
    for (const entry of turns) {
      for (const [index, bubble] of entry.bubbles.entries()) {
        const anchor = bubble.id === entry.id;
        messages.push(customer(bubble.id, new Date(Date.parse(entry.at) - (entry.bubbles.length - 1 - index) * 1000).toISOString(), bubble.text, {
          processed_in: entry.id,
          result: anchor ? { ...categorized(entry.id, entry.at).result!, category: 'OTHERS', others_reason: entry.others_reason, routing_key: 'OTHERS' } : null,
        }));
      }
      messages.push({ ...customer(uuid(Number(entry.id.slice(-3)) + 100), entry.at, entry.reply), kind: 'assistant', reply_to: entry.id });
    }
    messages.push(customer(current, at(6), 'Tim lelang alat berat'));
    return earlierTurns(conversation({ messages }), current);
  }

  it('reads the same turns, texts and replies, and decides the same step', async () => {
    const real = await realEarlier();
    const sim = simEarlier();
    const shape = (earlier: EarlierTurns) => ({
      turns: earlier.turns.map((entry) => ({ id: entry.inbound_message_id, category: entry.category, others_reason: entry.others_reason, text: entry.text })),
      replies: earlier.replies,
    });
    expect(shape(sim)).toEqual(shape(real));
    expect(shape(real).turns.map((entry) => entry.text)).toEqual(['Malam 🙏🏻', 'Mohon info alat berat di jalan betro', 'Ingin mengetahui\nlokasi purna jual alat berat']);
    for (const max_asks of [1, 2, 3]) {
      expect(unclearStep({ session: { status: 'AI_ACTIVE' }, earlier: sim.turns, max_asks }))
        .toEqual(unclearStep({ session: { status: 'AI_ACTIVE' }, earlier: real.turns, max_asks }));
    }
    expect(unclearStep({ session: { status: 'AI_ACTIVE' }, earlier: real.turns, max_asks: 2 })).toEqual({ action: 'escalate', turn: 3, asked: 2 });
    expect(escalationSummary({ asked: 2, earlier: sim.turns, current: 'Tim lelang alat berat' }))
      .toBe(escalationSummary({ asked: 2, earlier: real.turns, current: 'Tim lelang alat berat' }));
  });
});
