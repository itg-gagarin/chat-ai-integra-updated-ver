import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionMatter } from '../intake/conversation-session.service';
import { CategoryRouterService } from '../orchestrator/category-router.service';
import { PromptService } from '../prompt/prompt.service';
import { SessionWindowsSchema } from '../settings/settings.controller';
import { sessionWindows, useSavedWindows } from '../settings/session-windows';
import { carriedBackground, carriedContext, carriedNote, returnsToDesk, withCarriedNote, type ClosedConversation } from './carried-context';
import { takeoverHandover, takeoverWindowOver, type UnansweredMessage } from './conversation-rules';

const NOW = new Date('2026-12-22T08:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const PIC = '11111111-1111-4111-8111-111111111111';
const closed = (patch: Partial<ClosedConversation> = {}): ClosedConversation => ({
  id: 'c1', last_message_at: daysAgo(5), category: 'SALES', confidential: false,
  matter: { category: 'SALES', routing_key: 'SALES_DOORS', pic_id: PIC, pic_name: 'Sari' }, fields: { items: 'pintu', quantity: ' 120  unit ', city: '' }, ...patch,
});

describe('carriedContext (item 16)', () => {
  it('keeps the last conversation for 30 days: day 29 yes, day 31 no', () => {
    expect(carriedContext([closed({ last_message_at: daysAgo(29) })], NOW)).toEqual({
      conversation_id: 'c1', category: 'SALES', routing_key: 'SALES_DOORS', pic_id: PIC, pic_name: 'Sari',
      fields: { items: 'pintu', quantity: '120 unit' }, last_message_at: daysAgo(29),
    });
    expect(carriedContext([closed({ last_message_at: daysAgo(31) })], NOW)).toBeNull();
    expect(carriedContext([], NOW)).toBeNull();
  });

  it('passes over one that ended without a subject, and carries nothing across a report of misconduct', () => {
    const greeting = closed({ id: 'c2', last_message_at: daysAgo(1), category: 'OTHERS', matter: null });
    expect(carriedContext([closed(), greeting], NOW)?.conversation_id).toBe('c1');
    expect(carriedContext([closed(), closed({ id: 'c3', last_message_at: daysAgo(1), category: 'HR', confidential: true })], NOW)).toBeNull();
    expect(carriedContext([closed({ matter: { category: 'HR', routing_key: 'HR_MISCONDUCT' }, category: 'HR' })], NOW)).toBeNull();
    expect(carriedContext([closed({ matter: { category: 'INTERNAL_AUDIT', routing_key: 'INTERNAL_AUDIT_MISCONDUCT' }, category: 'INTERNAL_AUDIT' })], NOW)).toBeNull();
  });

  it('drops the desk and the PIC when a person relabelled the conversation since', () => {
    expect(carriedContext([closed({ category: 'SUPPLIER' })], NOW)).toMatchObject({ category: 'SUPPLIER', routing_key: null, pic_id: null, pic_name: null, fields: {} });
  });

  it('never names the PIC to the model, and tells the PIC the details are unconfirmed', () => {
    const carried = carriedContext([closed()], NOW)!;
    const label = (key: string) => key.toUpperCase();
    expect(carriedBackground(carried, label)).toBe('Last conversation: 2026-12-17, category SALES\nDetails given then: ITEMS: pintu; QUANTITY: 120 unit');
    expect(carriedNote(carried, label)).toContain('PIC Sari): ITEMS: pintu; QUANTITY: 120 unit. Belum dikonfirmasi ulang');
    // Another department's PIC is not told what the customer discussed elsewhere.
    expect(withCarriedNote('Ringkasan', carried, 'HR', label)).toBe('Ringkasan');
    expect(withCarriedNote(null, null, 'SALES', label)).toBeNull();
  });

  it('returns the customer to the same PIC only for the same desk, or when no desk is named', () => {
    const carried = carriedContext([closed()], NOW);
    expect(returnsToDesk(carried, { category: 'SALES', routing_key: 'SALES_DOORS' })).toBe(true);
    expect(returnsToDesk(carried, { category: 'SALES', routing_key: 'SALES' })).toBe(true);
    expect(returnsToDesk(carried, { category: 'SALES', routing_key: 'SALES_FLOORING' })).toBe(false);
    expect(returnsToDesk(carried, { category: 'HR', routing_key: 'HR' })).toBe(false);
    expect(returnsToDesk(carried, { category: 'SALES', routing_key: 'SALES', misconduct: true })).toBe(false);
    expect(returnsToDesk(null, { category: 'SALES', routing_key: 'SALES' })).toBe(false);
  });

  it('is offered to the reply prompts as background, and asked about rather than assumed', () => {
    const prompts = new PromptService({ getPolicy: vi.fn() } as never);
    const base = { language: 'id' as const, senderMessage: 'Halo lagi', collected: [], firstReply: true, appendsContact: false };
    const ask = prompts.buildIntakeReply({ ...base, task: 'ask', ask: [{ label: 'Jumlah', question: 'Berapa unit?' }], background: 'Details given then: Jumlah: 120' });
    expect(ask[1]!.content).toContain('ask whether it is still the same');
    expect(ask[1]!.content).toContain('ALREADY COLLECTED:\n(nothing yet)');
    expect(prompts.buildIntakeReply({ ...base, task: 'acknowledge', ask: [] })[1]!.content).not.toContain('EARLIER CONVERSATION');
  });

  it('gives the intake prompt the SALES tone and template (Phase 2, SALES wording)', () => {
    const prompts = new PromptService({ getPolicy: () => ({ response_policy: { categories: { SALES: { tone: 'hangat dan ringkas', messages: { id: 'Terima kasih, tim Sales kami siap membantu.' } } } } }) } as never);
    const system = String(prompts.buildIntakeReply({ language: 'id', senderMessage: 'x', collected: [], firstReply: true, appendsContact: false, task: 'handover', ask: [] })[0]!.content);
    expect(system).toContain('Tone: hangat dan ringkas');
    expect(system).toContain('tim Sales kami siap membantu');
  });
});

describe('a taken-over conversation (item 10)', () => {
  const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
  it('ends a window after the last staff message, or after the take over when they never wrote', () => {
    const over = (taken: string | null, staff: string | null, status = 'TAKEN_OVER') => takeoverWindowOver({ status, taken_over_at: taken, last_staff_message_at: staff }, NOW, 24);
    expect(over(hoursAgo(25), null)).toBe(true);
    expect(over(hoursAgo(90), hoursAgo(23))).toBe(false);
    expect(over(hoursAgo(90), hoursAgo(24))).toBe(true);
    expect(over(null, null)).toBe(false);
    expect(over(hoursAgo(90), null, 'CLOSED')).toBe(false);
  });

  const message = (id: string, patch: Partial<UnansweredMessage> = {}): UnansweredMessage => ({
    id, anchor_id: id, text: `pesan ${id}`, type: 'text', category: 'SALES', routing_key: 'SALES', others_reason: null, flags: [], language: 'id', forward_status: 'SKIPPED', ...patch,
  });
  const matter: SessionMatter = { category: 'SALES', routing_key: 'SALES_DOORS', pic_id: PIC, pic_name: 'Sari', handed_over_at: hoursAgo(50) };
  const state = { matter, intake_summary: null, hours: 24 };

  it('sends what nobody answered to the PIC who had it, unclassified messages included', () => {
    const out = takeoverHandover([message('a'), message('b', { category: null, routing_key: null, language: null, forward_status: null, text: null, type: 'image' })], state);
    expect(out).toMatchObject({ anchor_id: 'a', anchor_ids: ['a', 'b'], category: 'SALES', routing_key: 'SALES_DOORS', pic_id: PIC, text: 'pesan a\n[image]' });
    expect(out!.summary).toContain('2 pesan pelanggan belum dijawab');
  });

  it('has nobody waiting when the last word was thanks, spam, or already with the PIC', () => {
    expect(takeoverHandover([message('a', { category: 'OTHERS', others_reason: 'greeting' }), message('b', { forward_status: 'SENT' })], state)).toBeNull();
    expect(takeoverHandover([], state)).toBeNull();
  });

  it('uses the message\'s own desk without a matter, and only the confidential desk for a report', () => {
    expect(takeoverHandover([message('a', { category: 'HR', routing_key: 'HR' }), message('b', { category: 'OTHERS', others_reason: 'unclear', routing_key: 'OTHERS' })], { ...state, matter: null }))
      .toMatchObject({ category: 'HR', routing_key: 'HR', pic_id: null });
    expect(takeoverHandover([message('a'), message('b', { flags: ['misconduct_report'] })], { ...state, intake_summary: 'Ringkasan' }))
      .toMatchObject({ category: 'HR', routing_key: 'HR_MISCONDUCT', pic_id: null, summary: expect.not.stringContaining('Ringkasan') });
    const filed = message('b', { category: 'INTERNAL_AUDIT', routing_key: 'INTERNAL_AUDIT_MISCONDUCT', flags: ['misconduct_report'] });
    expect(takeoverHandover([message('a'), filed, message('c')], state))
      .toMatchObject({ category: 'INTERNAL_AUDIT', routing_key: 'INTERNAL_AUDIT_MISCONDUCT', pic_id: null });
  });
});

describe('session windows in Settings', () => {
  afterEach(() => { useSavedWindows(null); vi.unstubAllEnvs(); });
  it('falls back to the environment, then to 24 hours, and ignores a value out of range', () => {
    expect(sessionWindows()).toEqual({ quiet_hours: 24, relay_hours: 24, takeover_hours: 24, unclear_hours: 2 });
    vi.stubEnv('FOLLOW_UP_REDIRECT_HOURS', '12');
    expect(sessionWindows().quiet_hours).toBe(12);
    useSavedWindows({ quiet_hours: 0, relay_hours: 48, takeover_hours: 0, unclear_hours: 0 });
    expect(sessionWindows()).toEqual({ quiet_hours: 0, relay_hours: 48, takeover_hours: 24, unclear_hours: 0 });
  });
  it('refuses fractions, zero for the windows people need, and more than a week', () => {
    const ok = { quiet_hours: 0, relay_hours: 1, takeover_hours: 168, unclear_hours: 0 };
    expect(SessionWindowsSchema.safeParse(ok).success).toBe(true);
    for (const bad of [{ quiet_hours: 1.5 }, { relay_hours: 0 }, { takeover_hours: 169 }]) expect(SessionWindowsSchema.safeParse({ ...ok, ...bad }).success).toBe(false);
  });
});

describe('CategoryRouterService.returning (item 16)', () => {
  const carried = carriedContext([closed()], NOW)!;
  const route = (patch = {}) => ({ category: 'SALES', routing_key: 'SALES', pic: { id: 'other', name: 'Umum' }, misconduct_reply: false, ...patch }) as never;
  const router = (pic: unknown) => new CategoryRouterService({ findById: vi.fn().mockResolvedValue(pic) } as never, undefined as never);

  it('uses last time\'s PIC and their desk, so the contact line and the forward name the same person', async () => {
    const pic = { id: PIC, name: 'Sari', routing_key: 'SALES_DOORS' };
    expect(await router(pic).returning(route(), carried)).toMatchObject({ routing_key: 'SALES_DOORS', pic });
  });
  it('keeps today\'s route when that PIC is inactive, moved desk, or the subject is another desk\'s', async () => {
    expect(await router(null).returning(route(), carried)).toMatchObject({ pic: { id: 'other' } });
    expect(await router({ id: PIC, routing_key: 'SALES_FLOORING' }).returning(route(), carried)).toMatchObject({ pic: { id: 'other' } });
    expect(await router({ id: PIC, routing_key: 'SALES_DOORS' }).returning(route({ routing_key: 'SALES_FLOORING' }), carried)).toMatchObject({ pic: { id: 'other' } });
    expect(await router({ id: PIC, routing_key: 'SALES_DOORS' }).returning(route(), null)).toMatchObject({ pic: { id: 'other' } });
  });
});
