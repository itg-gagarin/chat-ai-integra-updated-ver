import { describe, expect, it } from 'vitest';
import { OTHERS_NOT_FORWARDED } from '../rules/rule-policy.schema';
import { stateAfterHandover, stateAfterIntake } from '../intake/conversation-session.service';
import {
  abandonedIntake, alertDue, changesMatter, clarifiedReason, clarifiesMatter, closableBySweeper, contactWindowOver, escalationRecord, quietStep,
  escalationSummary, forwardAction, forwardMessage, openForInbound, pickOpenConversation, pickVariant, planBurstClaim, refinementRecord,
  relayWindowOver, repeatsReply, replyDue, splitsIntoNewMatter, staleIntakeReason, turnSession, unclearStep, unclearTurnsSince, uuidOrNull,
  type TurnLabel,
} from './conversation-rules';

const NOW = new Date('2026-10-28T12:00:00Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

describe('accepting a message', () => {
  it('treats CONTACT_SENT as open only inside its quiet window, measured from the later of contact and last message', () => {
    const inside = { status: 'CONTACT_SENT', last_message_at: hoursAgo(30), handed_over_at: hoursAgo(23) };
    // Still writing an hour ago: the window moved with them, however long ago the contact went out.
    const writing = { status: 'CONTACT_SENT', last_message_at: hoursAgo(1), handed_over_at: hoursAgo(40) };
    const over = { status: 'CONTACT_SENT', last_message_at: hoursAgo(24), handed_over_at: hoursAgo(25) };
    expect(openForInbound(writing, NOW, 24)).toBe(true);
    expect(contactWindowOver(writing, NOW, 24)).toBe(false);
    expect(openForInbound(inside, NOW, 24)).toBe(true);
    expect(openForInbound(over, NOW, 24)).toBe(false);
    expect(contactWindowOver(over, NOW, 24)).toBe(true);
    // Without any timestamp the window neither accepts nor ends, as the SQL's NULL did.
    const blank = { status: 'CONTACT_SENT', last_message_at: null, handed_over_at: null };
    expect(openForInbound(blank, NOW, 24)).toBe(false);
    expect(contactWindowOver(blank, NOW, 24)).toBe(false);
  });

  it('never reopens CLOSED and always files into TAKEN_OVER', () => {
    expect(openForInbound({ status: 'CLOSED', last_message_at: hoursAgo(0) }, NOW, 24)).toBe(false);
    expect(openForInbound({ status: 'TAKEN_OVER', last_message_at: hoursAgo(500) }, NOW, 24)).toBe(true);
  });

  it('picks the newest open conversation', () => {
    const picked = pickOpenConversation([
      { id: 'old', status: 'HANDED_OVER', started_at: hoursAgo(10), last_message_at: hoursAgo(9) },
      { id: 'closed', status: 'CLOSED', started_at: hoursAgo(1), last_message_at: hoursAgo(1) },
      { id: 'new', status: 'INTAKE', started_at: hoursAgo(2), last_message_at: hoursAgo(2) },
    ], NOW, 24);
    expect(picked?.id).toBe('new');
    expect(pickOpenConversation([], NOW, 24)).toBeNull();
  });
});

describe('the quiet window after the contact', () => {
  it('answers a complaint or any warning label, forwards what nothing could read, and files what says nothing', () => {
    expect(quietStep({ is_complaint: true, flags: [] })).toEqual({ action: 'answer', alert: 'quiet_complaint' });
    expect(quietStep({ flags: ['repeated_chasing'] })).toEqual({ action: 'answer', alert: 'quiet_complaint' });
    expect(quietStep({ classification_failed: true, flags: [] })).toEqual({ action: 'forward', alert: 'quiet_unread' });
    for (const others_reason of ['greeting', 'spam', 'admin', 'media_no_caption', 'out_of_scope', 'unclear'] as const) {
      const filed = !['unclear', 'media_no_caption'].includes(others_reason);
      expect(quietStep({ category: 'OTHERS', others_reason, flags: [] }).action).toBe(filed ? 'file' : 'answer');
    }
  });

  it('answers and forwards an ordinary new detail, without an alert', () => {
    expect(quietStep({ category: 'SALES', flags: [], is_complaint: false })).toEqual({ action: 'answer', alert: null });
  });

  it('raises at most one alert an hour', () => {
    expect(alertDue(null, NOW)).toBe(true);
    expect(alertDue(hoursAgo(0.99), NOW)).toBe(false);
    expect(alertDue(hoursAgo(1), NOW)).toBe(true);
  });
});

describe('planBurstClaim', () => {
  const at = (seconds: number) => (NOW.getTime() + seconds * 1000) * 1000;
  const m = (id: string, seconds: number, processed: string | null = null) => ({ id, at_us: at(seconds), processed_in_message_id: processed });

  it('orders bubbles to the microsecond', () => {
    const first = { id: 'b', at_us: at(0), processed_in_message_id: null };
    const later = { id: 'a', at_us: at(0) + 1, processed_in_message_id: null };
    expect(planBurstClaim(first, [first, later])).toEqual({ action: 'skip', reason: 'newer_message_pending' });
    expect(planBurstClaim(later, [first, later])).toEqual({ action: 'process', message_ids: ['b', 'a'] });
  });

  it('keeps the newest twenty, within ten minutes', () => {
    const bubbles = Array.from({ length: 25 }, (_, index) => m(`m${String(index).padStart(2, '0')}`, index));
    const plan = planBurstClaim(bubbles[24]!, [m('old', -601), ...bubbles]);
    expect(plan.action === 'process' && plan.message_ids).toEqual(bubbles.slice(5).map((bubble) => bubble.id));
  });
});

describe('completing a turn', () => {
  it('splits a new matter only when nobody holds the conversation', () => {
    expect(splitsIntoNewMatter({ new_matter: true, held: false })).toBe(true);
    expect(splitsIntoNewMatter({ new_matter: true, held: true })).toBe(false);
  });

  it('decides the abandoned intake by whether it named a product', () => {
    const names = (state: { fields: Record<string, string> }) => Boolean(state.fields.items);
    const intake = { scope: 'short' as const, fields: { items: 'pintu' }, asked_turns: 1, started_at: '', updated_at: '' };
    expect(abandonedIntake({ status: 'INTAKE', intake }, names)).toBe('hand_over');
    expect(abandonedIntake({ status: 'INTAKE', intake: { ...intake, fields: {} } }, names)).toBe('not_forwarded');
    expect(abandonedIntake({ status: 'HANDED_OVER', intake }, names)).toBe('none');
  });

  it('sends nothing while held, and withholds what the policy keeps on the dashboard', () => {
    const plan = { auto_reply: { send: true, text: 'Halo' }, forward: { send: true } };
    expect(replyDue(plan, false)).toBe(true);
    expect(replyDue(plan, true)).toBe(false);
    expect(forwardAction(plan, true)).toBe('skip');
    expect(forwardAction({ forward: { send: false, reason: OTHERS_NOT_FORWARDED } }, false)).toBe('withhold');
  });

  it('moves the conversation only when the step that matters went out', () => {
    const base = {
      intake_state: null, summary: null, category: 'SALES' as const, routing_key: 'SALES',
      pic: { pic_id: null, pic_name: 'Sales PIC' }, contact_sent: true, failed: [] as string[], now: NOW,
    };
    expect(turnSession({ ...base, mode: 'single_shot', outcome: { auto_reply: 'SENT', forward: 'UNROUTED' } }).state).toBe('awaiting_forward');
    expect(turnSession({ ...base, mode: 'single_shot', outcome: { auto_reply: 'SENT', forward: 'SENT' } }).state).toBe('contact_sent');
    expect(turnSession({ ...base, mode: 'single_shot', outcome: { auto_reply: 'SENT', forward: 'SENT' }, failed: ['x'] }).state).toBe('awaiting_retry');
    expect(turnSession({ ...base, mode: 'redirect', outcome: { auto_reply: 'SKIPPED', forward: 'SKIPPED' } }).state).toBe('quiet_follow_up');
  });

  it('names a PIC on the record only by database id', () => {
    expect(uuidOrNull('11111111-1111-4111-8111-111111111111')).toBe('11111111-1111-4111-8111-111111111111');
    expect(uuidOrNull('rule:SALES:628000000002')).toBeNull();
  });
});

describe('the matter a message belongs to', () => {
  type Category = 'OTHERS' | 'SALES' | 'SUPPLIER' | 'HR' | 'JOB' | 'EXIM';
  const matter = (category: Category) => ({ category, routing_key: category, pic_id: null, pic_name: 'PIC', handed_over_at: hoursAgo(1) });
  const handedOver = (category: Category) => ({ status: 'HANDED_OVER', matter: matter(category) });
  const clear = (category: Category, confidence: 'high' | 'medium' | 'low' = 'high') => ({ category, confidence });

  it('never splits an OTHERS matter, whatever the new message is (2026-10-30)', () => {
    for (const category of ['SALES', 'SUPPLIER', 'HR', 'JOB', 'EXIM'] as const) {
      expect(changesMatter(handedOver('OTHERS'), clear(category))).toBe(false);
    }
  });

  it('still splits two real matters, and keeps a follow-up or a guess with the one it belongs to', () => {
    expect(changesMatter(handedOver('SALES'), clear('SUPPLIER'))).toBe(true);
    expect(changesMatter({ status: 'INTAKE', matter: null }, clear('JOB'))).toBe(true);
    // An intake is about the category whose checklist it asks (Phase 2, item 15).
    const supplier = { status: 'INTAKE' as const, matter: null, intake: { category: 'SUPPLIER', scope: 'short' as const, fields: {}, asked_turns: 1, started_at: '', updated_at: '' } };
    expect(changesMatter(supplier, clear('SUPPLIER'))).toBe(false);
    expect(changesMatter(supplier, clear('SALES'))).toBe(true);
    expect(changesMatter(handedOver('SALES'), clear('SUPPLIER', 'low'))).toBe(false);
    expect(changesMatter(handedOver('SALES'), clear('OTHERS'))).toBe(false);
    expect(changesMatter(handedOver('SALES'), clear('SALES'))).toBe(false);
    expect(changesMatter(null, clear('SALES'))).toBe(false);
  });

  it('never splits a misconduct report, and always gives a new report its own matter (2026-12-11)', () => {
    const report = (category: Category, confidence: 'high' | 'medium' | 'low' = 'high') => ({ category, confidence, flags: ['misconduct_report'] });
    const reported = { status: 'HANDED_OVER', matter: { ...matter('HR'), routing_key: 'HR_MISCONDUCT' } };
    // Whatever the reporter sends next stays with the confidential desk.
    expect(changesMatter(reported, clear('SALES'))).toBe(false);
    expect(changesMatter(reported, clear('SUPPLIER'))).toBe(false);
    expect(changesMatter(reported, report('HR'))).toBe(false);
    // Except fraud or leaked data in a conversation HR holds (2026-12-23): that is Internal Audit's to know.
    const audit = (confidence: 'high' | 'low', report_type: 'fraud' | null) => ({ ...report('INTERNAL_AUDIT' as Category, confidence), report_type });
    expect(changesMatter(reported, audit('high', 'fraud'))).toBe(true);
    expect(changesMatter(reported, audit('low', 'fraud'))).toBe(false);
    expect(changesMatter(reported, audit('high', null))).toBe(false);
    const audited = { status: 'HANDED_OVER', matter: { ...matter('HR'), category: 'INTERNAL_AUDIT', routing_key: 'INTERNAL_AUDIT_MISCONDUCT' } };
    expect(changesMatter(audited, clear('SALES'))).toBe(false);
    expect(changesMatter(audited, clear('HR'))).toBe(false);
    expect(changesMatter(audited, { ...report('HR'), report_type: 'conduct' as const })).toBe(false);
    // An ordinary Internal Audit conversation does split, for a new subject and for a report.
    const question = { status: 'HANDED_OVER', matter: { ...audited.matter, routing_key: 'INTERNAL_AUDIT' } };
    expect(changesMatter(question, clear('SALES'))).toBe(true);
    expect(changesMatter(question, report('INTERNAL_AUDIT' as Category))).toBe(true);
    // A report in a conversation someone else holds is its own matter, an HR one and an unsure one included.
    expect(changesMatter(handedOver('HR'), report('HR'))).toBe(true);
    expect(changesMatter(handedOver('SALES'), report('HR', 'low'))).toBe(true);
    expect(changesMatter({ status: 'INTAKE', matter: null }, report('HR'))).toBe(true);
    // An OTHERS matter is clarified, not split, as before; the report counts as clear.
    expect(changesMatter(handedOver('OTHERS'), report('HR'))).toBe(false);
    expect(clarifiesMatter(handedOver('OTHERS'), report('HR', 'low'))).toBe(true);
  });

  it('notices a change of subject in the quiet window after the contact', () => {
    const quiet = { status: 'CONTACT_SENT', matter: matter('SALES') };
    expect(changesMatter(quiet, clear('JOB'))).toBe(true);
    expect(changesMatter(quiet, clear('SALES'))).toBe(false);
    expect(changesMatter(quiet, clear('JOB', 'low'))).toBe(false);
    expect(changesMatter(quiet, clear('OTHERS'))).toBe(false);
  });

  it('clarifies a handed-over OTHERS matter with a clear category, and nothing else', () => {
    expect(clarifiesMatter(handedOver('OTHERS'), clear('SUPPLIER'))).toBe(true);
    expect(clarifiesMatter(handedOver('OTHERS'), clear('SALES', 'medium'))).toBe(true);
    // Still OTHERS, or a guess: relayed to the General PIC as before.
    expect(clarifiesMatter(handedOver('OTHERS'), clear('OTHERS'))).toBe(false);
    expect(clarifiesMatter(handedOver('OTHERS'), clear('SUPPLIER', 'low'))).toBe(false);
    // A real matter is not clarified, it is changed (or followed up).
    expect(clarifiesMatter(handedOver('SALES'), clear('SUPPLIER'))).toBe(false);
    expect(clarifiesMatter({ status: 'CONTACT_SENT', matter: matter('OTHERS') }, clear('SUPPLIER'))).toBe(true);
    // A person holding it, an intake and a fresh conversation are left alone.
    for (const status of ['TAKEN_OVER', 'INTAKE', 'AI_ACTIVE']) {
      expect(clarifiesMatter({ status, matter: matter('OTHERS') }, clear('SUPPLIER'))).toBe(false);
    }
    expect(clarifiesMatter(null, clear('SUPPLIER'))).toBe(false);
  });

  it('records why it was OTHERS from the newest message the classifier filed there', () => {
    expect(clarifiedReason([
      { category: 'OTHERS', others_reason: 'greeting', label_source: 'classifier', at: hoursAgo(3) },
      { category: 'OTHERS', others_reason: 'media_no_caption', label_source: 'classifier', at: hoursAgo(2) },
      { category: 'OTHERS', others_reason: 'unclear', label_source: 'conversation', at: hoursAgo(1) },
      { category: 'SALES', others_reason: null, label_source: 'classifier', at: hoursAgo(0) },
    ])).toBe('media_no_caption');
    expect(clarifiedReason([{ category: 'OTHERS', others_reason: 'unclear', label_source: 'conversation', at: hoursAgo(1) }])).toBe('unclear');
    expect(clarifiedReason([])).toBeNull();
  });

  it('records the clarification only when the conversation actually moves', () => {
    const refined = refinementRecord({ from: 'OTHERS', to: 'SUPPLIER', inbound_message_id: 'inbound-2', others_reason: 'media_no_caption', now: NOW });
    const base = {
      intake_state: null, summary: null, category: 'SUPPLIER' as const, routing_key: 'SUPPLIER',
      pic: { pic_id: null, pic_name: 'Supplier PIC' }, contact_sent: false, failed: [] as string[], now: NOW, refined,
    };
    const moved = turnSession({ ...base, mode: 'single_shot', outcome: { auto_reply: 'SENT', forward: 'SENT' } });
    expect(moved.state).toBe('handed_over');
    expect(moved.advance).toMatchObject({ kind: 'handover', refined, matter: { category: 'SUPPLIER', pic_name: 'Supplier PIC' } });
    // A forward still failing leaves it OTHERS, for the retry to clarify again.
    expect(turnSession({ ...base, mode: 'single_shot', outcome: { auto_reply: 'SENT', forward: 'FAILED' }, failed: ['forward'] }).advance).toEqual({ kind: 'unchanged' });
    expect(turnSession({ ...base, mode: 'single_shot', outcome: { auto_reply: 'SENT', forward: 'UNROUTED' } }).advance).toEqual({ kind: 'unchanged' });
  });

  it('replaces the OTHERS matter: a handover writes the new one, an intake drops it', () => {
    const refined = refinementRecord({ from: 'OTHERS', to: 'SALES', inbound_message_id: 'inbound-2', others_reason: null, now: NOW });
    const state = { matter: matter('OTHERS'), intake: null };
    expect(stateAfterHandover(state, { matter: matter('SUPPLIER'), refined })).toMatchObject({ matter: { category: 'SUPPLIER' }, refined });
    const intake = { scope: 'short' as const, fields: {}, asked_turns: 1, started_at: '', updated_at: '' };
    expect(stateAfterIntake(state, intake, refined)).toEqual({ matter: null, intake, refined });
    // An ordinary intake turn changes nothing but the intake.
    expect(stateAfterIntake(state, intake)).toEqual({ ...state, intake });
  });

  it('builds a forward with several files only when asked to', () => {
    const input = {
      inbound_message_id: 'inbound-2', conversation_id: 'conversation-1', message: { type: 'text' as const, text: 'Kami pabrik engsel' },
      classification: {
        category: 'SUPPLIER' as const, language: 'id' as const, confidence: 'high' as const, has_cv: false, needs_manual_review: false,
        summary: 'Supplier offer.',
      },
      pic_id: null,
    };
    expect(forwardMessage(input)).not.toHaveProperty('attachments');
    const files = [{ type: 'video', media_url: 'https://chat.api.co.id/media/1.mp4', earlier: true }];
    expect(forwardMessage({ ...input, attachments: files }).attachments).toEqual(files);
  });
});

describe('the sweeper', () => {
  it('closes relays after the window, never a held conversation', () => {
    expect(relayWindowOver({ status: 'HANDED_OVER', last_message_at: hoursAgo(24.01) }, NOW, 24)).toBe(true);
    expect(relayWindowOver({ status: 'HANDED_OVER', last_message_at: hoursAgo(23.9) }, NOW, 24)).toBe(false);
    expect(closableBySweeper('TAKEN_OVER')).toBe(false);
    expect(closableBySweeper('CLOSED')).toBe(false);
    expect(closableBySweeper('HANDED_OVER')).toBe(true);
  });

  it('treats an intake without state as idle', () => {
    expect(staleIntakeReason({ intake: null }, NOW, () => null)).toBe('idle_timeout');
  });
});

describe('a message nobody could place (2026-10-30)', () => {
  let minute = 0;
  const turn = (category: string, others_reason: string | null = null, text = 'pesan', patch: Partial<TurnLabel> = {}): TurnLabel => {
    minute += 1;
    return { inbound_message_id: `m-${minute}`, category, others_reason, label_source: 'classifier', text, at: new Date(NOW.getTime() + minute * 60_000).toISOString(), ...patch };
  };
  const active = { status: 'AI_ACTIVE' };

  it('counts unclear turns: greetings neither count nor reset, a business category resets', () => {
    const earlier = [turn('OTHERS', 'greeting', 'Malam'), turn('OTHERS', 'unclear', 'alat berat'), turn('OTHERS', 'greeting', 'oke')];
    expect(unclearTurnsSince(earlier).map((entry) => entry.text)).toEqual(['alat berat']);
    expect(unclearTurnsSince([...earlier, turn('SALES', null, 'butuh pintu'), turn('OTHERS', 'unclear', 'lelang')]).map((entry) => entry.text)).toEqual(['lelang']);
    // Spam, a file without a word, an OTP: neither counted nor a reset.
    expect(unclearTurnsSince([turn('OTHERS', 'unclear'), turn('OTHERS', 'spam'), turn('OTHERS', 'media_no_caption'), turn('OTHERS', 'unclear')])).toHaveLength(2);
    // A label taken from the conversation is the matter's, not the message's.
    expect(unclearTurnsSince([turn('OTHERS', 'unclear'), turn('SALES', null, 'relay', { label_source: 'conversation' })])).toHaveLength(1);
  });

  it('reads the turns in time order, whatever order they arrive in', () => {
    const [first, second, third] = [turn('OTHERS', 'unclear', 'a'), turn('SALES'), turn('OTHERS', 'unclear', 'b')];
    expect(unclearTurnsSince([third!, first!, second!]).map((entry) => entry.text)).toEqual(['b']);
  });

  it('asks twice, then escalates, and keeps escalating while the assistant still holds it', () => {
    const unclear = () => turn('OTHERS', 'unclear');
    expect(unclearStep({ session: active, earlier: [turn('OTHERS', 'greeting')], max_asks: 2 })).toEqual({ action: 'ask', turn: 1 });
    expect(unclearStep({ session: active, earlier: [unclear()], max_asks: 2 })).toEqual({ action: 'ask', turn: 2 });
    expect(unclearStep({ session: active, earlier: [unclear(), unclear()], max_asks: 2 })).toEqual({ action: 'escalate', turn: 3, asked: 2 });
    expect(unclearStep({ session: active, earlier: [unclear(), unclear(), unclear()], max_asks: 2 })).toEqual({ action: 'escalate', turn: 4, asked: 2 });
    // A first contact without a session (the playground's old preview): the assistant holds it.
    expect(unclearStep({ session: null, earlier: [], max_asks: 2 })).toEqual({ action: 'ask', turn: 1 });
  });

  it('tells a turn the routing forwards anyway that it went to the team, instead of asking (F1)', () => {
    const unclear = () => turn('OTHERS', 'unclear');
    expect(unclearStep({ session: active, earlier: [], max_asks: 2, forwarded: true })).toEqual({ action: 'forwarded', turn: 1 });
    expect(unclearStep({ session: active, earlier: [unclear()], max_asks: 2, forwarded: true })).toEqual({ action: 'forwarded', turn: 2 });
    expect(unclearStep({ session: active, earlier: [unclear()], max_asks: 2, forwarded: false })).toEqual({ action: 'ask', turn: 2 });
    // The escalation turn stays an escalation, forwarded anyway or not.
    expect(unclearStep({ session: active, earlier: [unclear(), unclear()], max_asks: 2, forwarded: true })).toEqual({ action: 'escalate', turn: 3, asked: 2 });
  });

  it('follows max_asks from the policy', () => {
    const earlier = [turn('OTHERS', 'unclear'), turn('OTHERS', 'unclear')];
    expect(unclearStep({ session: active, earlier, max_asks: 3 })).toEqual({ action: 'ask', turn: 3 });
    expect(unclearStep({ session: active, earlier: [], max_asks: 1 })).toEqual({ action: 'ask', turn: 1 });
    expect(unclearStep({ session: active, earlier: earlier.slice(0, 1), max_asks: 1 })).toEqual({ action: 'escalate', turn: 2, asked: 1 });
  });

  it.each(['TAKEN_OVER', 'CONTACT_SENT', 'HANDED_OVER', 'INTAKE', 'CLOSED'])('does not apply to a %s conversation', (status) => {
    expect(unclearStep({ session: { status }, earlier: [], max_asks: 2 })).toBeNull();
  });

  it('picks a variant by turn, never one already sent, and the same one on every run', () => {
    const variants = ['A satu?', 'B dua?', 'C tiga?'];
    expect(pickVariant(variants, 0, [])).toBe('A satu?');
    expect(pickVariant(variants, 1, [])).toBe('B dua?');
    expect(pickVariant(variants, 1, ['b DUA'])).toBe('C tiga?');
    expect(pickVariant(variants, 0, ['A satu?', 'B dua?'])).toBe('C tiga?');
    // All sent: the starting one again rather than nothing.
    expect(pickVariant(variants, 4, variants)).toBe('B dua?');
    expect(pickVariant([], 0, [])).toBeNull();
  });

  it('recognises a repeat once case and punctuation are ignored, or when nearly every word is shared', () => {
    const earlier = ['Terima kasih sudah menghubungi Integra Group. Boleh dijelaskan kebutuhan Anda?'];
    expect(repeatsReply('terima kasih sudah menghubungi integra group, boleh dijelaskan kebutuhan anda', earlier)).toBe(true);
    expect(repeatsReply('Terima kasih sudah menghubungi Integra Group. Boleh dijelaskan kebutuhan Anda sekarang?', earlier)).toBe(true);
    expect(repeatsReply('Apakah Anda ingin membeli alat berat, atau menanyakan lelang?', earlier)).toBe(false);
    expect(repeatsReply('请问您需要什么产品？', ['请问您需要什么产品'])).toBe(true);
    expect(repeatsReply('请问您是想购买还是出售？', ['请问您需要什么产品'])).toBe(false);
    expect(repeatsReply('Apa saja?', [])).toBe(false);
  });

  it('summarises the escalation with the unclear messages since the last reset', () => {
    const earlier = [
      turn('OTHERS', 'greeting', 'Malam'),
      turn('OTHERS', 'unclear', 'Mohon info keberadaan alat berat'),
      turn('OTHERS', 'unclear', 'Ingin mengetahui lokasi purna jual'),
    ];
    const summary = escalationSummary({ asked: 2, earlier, current: 'Tim lelang alat berat' });
    expect(summary).toContain('setelah 2 pertanyaan klarifikasi');
    expect(summary).toContain('1. "Mohon info keberadaan alat berat"');
    expect(summary).toContain('2. "Ingin mengetahui lokasi purna jual"');
    expect(summary).toContain('Pesan terakhir: "Tim lelang alat berat"');
    expect(summary).not.toContain('Malam');
    expect(escalationSummary({ asked: 2, earlier: [turn('OTHERS', 'unclear', 'x'.repeat(500))], current: 'y' })).toContain('…');
  });

  it('records the escalation and writes it with the handover', () => {
    const record = escalationRecord({ asked: 2, inbound_message_id: 'm-9', now: NOW });
    expect(record).toEqual({ reason: 'unclear_escalated', asked: 2, inbound_message_id: 'm-9', at: NOW.toISOString() });
    const result = turnSession({
      mode: 'single_shot', intake_state: null, summary: null, category: 'OTHERS', routing_key: 'OTHERS',
      pic: { pic_id: null, pic_name: 'General PIC' }, contact_sent: false, language: 'id', escalated: record,
      outcome: { auto_reply: 'SENT', forward: 'SENT' }, failed: [], now: NOW,
    });
    expect(result.state).toBe('handed_over');
    expect(result.advance).toMatchObject({ kind: 'handover', escalated: record, matter: { category: 'OTHERS' } });
    const matter = { category: 'OTHERS' as const, routing_key: 'OTHERS', pic_id: null, pic_name: null, handed_over_at: NOW.toISOString() };
    expect(stateAfterHandover({}, { matter, escalated: record })).toMatchObject({ escalated: record });
    // A forward that did not go out moves nothing, so nothing is recorded yet.
    expect(turnSession({
      mode: 'single_shot', intake_state: null, summary: null, category: 'OTHERS', routing_key: 'OTHERS',
      pic: { pic_id: null, pic_name: null }, contact_sent: false, escalated: record,
      outcome: { auto_reply: 'SENT', forward: 'UNROUTED' }, failed: [], now: NOW,
    }).advance).toEqual({ kind: 'unchanged' });
  });

  it('takes a report about somebody in HR out of the conversation HR holds (2026-12-23)', () => {
    const held = { status: 'HANDED_OVER', matter: { category: 'HR', routing_key: 'HR_MISCONDUCT' } } as never;
    const read = (reports_hr: boolean, category: string) => ({ category, confidence: 'high', flags: ['misconduct_report'], report_type: 'conduct', reports_hr }) as never;
    expect(changesMatter(held, read(true, 'INTERNAL_AUDIT'))).toBe(true);
    expect(changesMatter(held, read(false, 'HR'))).toBe(false);
  });
});
