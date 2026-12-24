import type { CategoryClassification, IncomingMessage, MessageCategory } from '@integra/shared';
import {
  SESSION_STATUS, instant, openForInbound, planSessionAdvance,
  type ConversationHead, type SessionAdvance, type SessionEscalation, type SessionMatter, type SessionRefinement, type SessionSnapshot,
  type TurnLabel,
} from '../intake/conversation-session.service';
import { intakeCategory, type IntakeHandoverReason, type IntakeState } from '../intake/sales-intake.service';
import { AUDIT_CATEGORY, HR_MISCONDUCT_DESK, isMisconductDesk, reportCategory, reportsMisconduct } from '../orchestrator/misconduct-report';
import type { ForwardAttachment } from '../pic/pic-forwarding.service';
import { OTHERS_NOT_FORWARDED, SILENT_OTHERS_REASONS } from '../rules/rule-policy.schema';

/**
 * The decisions the WhatsApp path makes about a conversation, as pure functions (no database, no
 * clock, no sends).
 *
 * They used to live inside SQL and inside ChannelMessageService, which meant the playground could
 * only imitate them. Now the channel layer reads its rows, asks these functions what to do, and
 * writes the answer; the playground simulation hands them the snapshot the browser holds and keeps
 * the answer in the browser. One rule, two callers, and a spec (conversation-rules.equivalence)
 * that holds both callers to the same outcome for the same scenario.
 */

/**
 * The time-window rules belong to the conversation's own state, so they live with the session
 * service (which applies them to its sweeper queries) and are re-exported here as part of the set.
 */
export {
  closableBySweeper, contactWindowOver, instant, openForInbound, quietWindowFrom, relayWindowOver,
  takeoverWindowOver, stateAfterHandover, stateAfterIntake, takeoverDecision, type ConversationHead, type EarlierTurns, type TurnLabel,
} from '../intake/conversation-session.service';

// --- 1. accepting an inbound message --------------------------------------------------------------

/** The conversation an inbound message joins: the newest open one, or null to start a new one. */
export function pickOpenConversation<T extends ConversationHead>(conversations: readonly T[], now: Date, quietHours: number): T | null {
  const newestFirst = [...conversations].sort((a, b) => (instant(b.started_at) ?? 0) - (instant(a.started_at) ?? 0));
  return newestFirst.find((conversation) => openForInbound(conversation, now, quietHours)) ?? null;
}

// --- 2. merging a burst of bubbles ----------------------------------------------------------------

/** Earlier unprocessed messages older than this are not pulled into a burst. */
export const BURST_LOOKBACK_MS = 10 * 60 * 1000;
export const MAX_BURST_MESSAGES = 20;

/**
 * One inbound message as the burst rule sees it. `at_us` is the stored timestamp in microseconds:
 * Postgres keeps microseconds, and two bubbles a few hundred microseconds apart must still sort.
 */
export interface BurstCandidate {
  id: string;
  at_us: number;
  processed_in_message_id: string | null;
}

export type BurstPlan =
  | { action: 'skip'; reason: 'newer_message_pending' | 'already_processed'; processed_in_message_id?: string | null }
  /** The burst, oldest first. The last id is the anchor that owns the categorization. */
  | { action: 'process'; message_ids: string[] };

const laterThan = (a: BurstCandidate, b: BurstCandidate) => a.at_us > b.at_us || (a.at_us === b.at_us && a.id > b.id);
const chronological = (a: BurstCandidate, b: BurstCandidate) => (a.at_us - b.at_us) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Whether the message `anchor` processes now, and which messages it carries.
 *
 * "The newest unprocessed message of a conversation speaks for all of them": a message with a newer
 * unprocessed sibling steps aside, because that sibling is due later and will carry it. The one that
 * proceeds takes every unprocessed message up to and including itself within the lookback, newest
 * MAX_BURST_MESSAGES. A retry (the anchor already stamped with its own id) re-reads exactly what it
 * stamped, so a burst never grows between attempts.
 *
 * `candidates` are the conversation's inbound messages: at least every unprocessed one from the
 * lookback onwards and every one stamped with the anchor's id. Anything else is ignored.
 */
export function planBurstClaim(
  anchor: BurstCandidate,
  candidates: readonly BurstCandidate[],
  limits: { lookback_ms: number; max: number } = { lookback_ms: BURST_LOOKBACK_MS, max: MAX_BURST_MESSAGES },
): BurstPlan {
  if (anchor.processed_in_message_id && anchor.processed_in_message_id !== anchor.id) {
    return { action: 'skip', reason: 'already_processed', processed_in_message_id: anchor.processed_in_message_id };
  }
  const fresh = !anchor.processed_in_message_id;
  if (fresh && candidates.some((candidate) => candidate.processed_in_message_id === null && laterThan(candidate, anchor))) {
    return { action: 'skip', reason: 'newer_message_pending' };
  }
  const floor = anchor.at_us - limits.lookback_ms * 1000;
  const burst = candidates
    .filter((candidate) => candidate.processed_in_message_id === anchor.id
      || (fresh && candidate.processed_in_message_id === null && !laterThan(candidate, anchor) && candidate.at_us >= floor))
    .sort(chronological)
    .slice(-limits.max);
  // The anchor always qualifies; this only guards against a clock-skewed timestamp.
  return { action: 'process', message_ids: burst.length ? burst.map((candidate) => candidate.id) : [anchor.id] };
}

// --- 3. the matter a message belongs to -----------------------------------------------------------

type MatterView = Pick<SessionSnapshot, 'status' | 'matter'> & Partial<Pick<SessionSnapshot, 'intake'>>;
type ReadingView = Pick<CategoryClassification, 'category' | 'confidence'> & Partial<Pick<CategoryClassification, 'flags' | 'report_type' | 'reports_hr'>>;

/**
 * A message that clearly names a business category: not OTHERS, and not a low-confidence guess.
 * A report of misconduct always counts (2026-12-11): however unsure the model was, relaying it in
 * silence to whoever holds the conversation could hand it to the very department it is about.
 */
function clearCategory(classification: ReadingView): boolean {
  if (reportsMisconduct(classification.flags)) return true;
  return classification.category !== 'OTHERS' && classification.confidence !== 'low';
}

/**
 * Internal Audit's questions to somebody who reports misconduct are still open (2026-12-23). Every
 * message is then part of the report, whatever it reads as: "bagian Sales" is an answer, not a sale.
 * Email has questions of its own and never asks them of a report.
 */
export function collectsReport(session: Partial<Pick<SessionSnapshot, 'status' | 'intake'>> | null | undefined): boolean {
  return session?.status === SESSION_STATUS.intake && Boolean(session.intake) && session.intake!.channel !== 'email'
    && intakeCategory(session.intake) === AUDIT_CATEGORY;
}

/**
 * Has the sender changed the subject?
 *
 * Only a different CATEGORY counts. A follow-up about the same matter, an acknowledgement, and
 * anything the classifier could not place are all relayed to the person who already has it —
 * because the alternative, on a message as ordinary as "ok thanks", is a second conversation
 * and a second PIC for one enquiry.
 *
 * An intake in progress has no `matter` yet — it is only written at handover — but it is about the
 * category whose checklist it asks. Reading it from `matter` alone meant a buyer who switched to asking about
 * jobs mid-intake was never noticed, and the answers already collected were quietly abandoned
 * inside a conversation that had moved on.
 *
 * A matter of OTHERS never splits (2026-10-30), whatever its reason: OTHERS means nobody knows yet
 * what the conversation is about, so a clear message after it is the answer to the assistant's
 * "what do you need?", not a second subject. clarifiesMatter decides what happens to it instead.
 */
export function changesMatter(session: MatterView | null | undefined, classification: ReadingView): boolean {
  const current = session?.matter?.category
    ?? (session?.status === SESSION_STATUS.intake ? (intakeCategory(session.intake) as MessageCategory) : null);
  if (!current || !session) return false;
  if (current === 'OTHERS') return false;
  // CONTACT_SENT counts too (2026-12-22): a job application two hours after a Sales reply is a new
  // enquiry, not a follow-up to be filed in silence.
  if (session.status !== SESSION_STATUS.handedOver && session.status !== SESSION_STATUS.intake
    && session.status !== SESSION_STATUS.contactSent) return false;
  // A conversation about a report of misconduct never splits (2026-12-11). Whatever the reporter
  // sends next, the evidence, a question, a name, belongs with the confidential desk; read on its
  // own it could be filed SALES and land with the department the report is about.
  // One exception (2026-12-23): fraud, leaked data, or a report about somebody in HR, in a
  // conversation HR holds, is Internal Audit's.
  if (collectsReport(session)) return false;
  if (isMisconductDesk(session.matter?.routing_key)) {
    return session.matter?.routing_key === HR_MISCONDUCT_DESK.routing_key && classification.category === AUDIT_CATEGORY
      && reportsMisconduct(classification.flags) && Boolean(classification.report_type || classification.reports_hr)
      && reportCategory(classification.report_type, classification.reports_hr) === AUDIT_CATEGORY && classification.confidence !== 'low';
  }
  if (!clearCategory(classification)) return false;
  // And a report never joins another matter, an HR or Internal Audit one included: it has a desk of its own.
  if (reportsMisconduct(classification.flags)) return true;
  return classification.category !== current;
}

/**
 * Does this message say what an OTHERS conversation was about (2026-10-30)?
 *
 * The case it was written for: three videos with no caption are filed OTHERS and forwarded to the
 * General PIC, the assistant asks what the customer needs, and ten minutes later the customer
 * explains they make drawer slides and hinges. That is a SUPPLIER conversation that started with
 * its attachments. It is not relayed in silence to the General PIC as a follow-up, and not split
 * off as a new matter either: it is answered and forwarded as a first SUPPLIER message would be,
 * and the conversation's matter and status are replaced.
 *
 * Only a HANDED_OVER conversation, or one in the quiet window after a contact: an intake or a fresh
 * conversation has no OTHERS matter, and a person holding the conversation decides for themselves. A message that is still OTHERS, or a low-confidence guess, is relayed as before.
 */
export function clarifiesMatter(session: MatterView | null | undefined, classification: ReadingView): boolean {
  return (session?.status === SESSION_STATUS.handedOver || session?.status === SESSION_STATUS.contactSent)
    && session.matter?.category === 'OTHERS' && clearCategory(classification);
}

// --- 3a. the quiet window after the PIC's contact (2026-12-22) ------------------------------------

/** Why a person should look at a conversation now. Stored in conversation_alerts.reason. */
export type ConversationAlertReason =
  /** A complaint or a warning label after the customer was given the PIC's contact. */
  | 'quiet_complaint'
  /** The classifier was down, so nobody knows what the customer wrote in the quiet window. */
  | 'quiet_unread'
  /** Staff took it over, went quiet for the take-over window, and the customer was still waiting. */
  | 'takeover_unanswered'
  /** A confidential category has no PIC of its own, and nobody else may be sent it. */
  | 'confidential_unrouted'
  /** The assistant's reply never arrived and is too old to send (2026-12-24). */
  | 'reply_undelivered'
  /** The customer says nobody has contacted them yet (2026-12-24). */
  | 'not_contacted';

/** At most one alert per conversation in this time. */
export const ALERT_REPEAT_MS = 60 * 60 * 1000;

/** Whether an alert is due, given when the conversation's last one was raised. */
export function alertDue(last: string | Date | null | undefined, now: Date): boolean {
  const at = instant(last);
  return at === null || at <= now.getTime() - ALERT_REPEAT_MS;
}

/** Readings of a quiet-window message that carry nothing for the PIC. */
const QUIET_FILED_REASONS: readonly string[] = [...SILENT_OTHERS_REASONS, 'out_of_scope'];

export type QuietStep =
  /** Filed under the conversation: not answered, not forwarded. */
  | { action: 'file' }
  /** Answered without the PIC's contact and forwarded to the same PIC; `alert` when a person should look now. */
  | { action: 'answer'; alert: ConversationAlertReason | null }
  /** Forwarded to the same PIC and raised as an alert, but not answered: nothing read the message. */
  | { action: 'forward'; alert: ConversationAlertReason };

/**
 * What a message in the quiet window does, once it is known to be about the same matter
 * (changesMatter and clarifiesMatter are asked first, and take the normal path).
 *
 * A complaint or a warning label is answered and reaches the PIC: on 2026-12-20 one was filed in
 * silence for a day. So does an ordinary new detail or question ("make it 500 units"), without an
 * alert (docs/PHASE-2-PLAN.md, decision 2, 2026-12-22): otherwise nobody at Integra is told. What
 * is not about the matter at all stays filed: thanks, greetings, spam, OTPs and out-of-scope.
 */
export function quietStep(classification: {
  category?: MessageCategory; others_reason?: string | null;
  flags?: readonly string[] | null; is_complaint?: boolean; classification_failed?: boolean;
}): QuietStep {
  if (classification.classification_failed) return { action: 'forward', alert: 'quiet_unread' };
  if (classification.is_complaint || classification.flags?.length) return { action: 'answer', alert: 'quiet_complaint' };
  if (classification.category === 'OTHERS' && QUIET_FILED_REASONS.includes(classification.others_reason ?? '')) return { action: 'file' };
  return { action: 'answer', alert: null };
}

/**
 * Why a clarified conversation had been OTHERS: the reason on its newest message the classifier
 * itself filed as OTHERS. A follow-up relayed under the OTHERS matter carries a reason too, but
 * it is the opening that said what kind of OTHERS it was (a file without a caption, a greeting…).
 */
export function clarifiedReason(
  earlier: ReadonlyArray<{ category: string; others_reason: string | null; label_source?: string | null; at: string | Date | null }>,
): string | null {
  const others = earlier.filter((entry) => entry.category === 'OTHERS');
  const newest = (entries: typeof others) => [...entries].sort((a, b) => (instant(b.at) ?? 0) - (instant(a.at) ?? 0))[0];
  const pick = newest(others.filter((entry) => entry.label_source !== 'conversation')) ?? newest(others);
  return pick?.others_reason ?? null;
}

/** What conversation_state.refined records about the turn that clarified the conversation. */
export function refinementRecord(input: {
  from: MessageCategory; to: MessageCategory; inbound_message_id: string; others_reason: string | null; now: Date;
}): SessionRefinement {
  return { from: input.from, others_reason: input.others_reason, to: input.to, inbound_message_id: input.inbound_message_id, at: input.now.toISOString() };
}

// --- 3b. a message nobody could place (2026-10-30) ------------------------------------------------

/**
 * The unclear turns that count: those since the newest turn with a business category, oldest first.
 *
 * A turn is a processed burst, filed once. OTHERS/unclear counts. A business category (SALES,
 * SUPPLIER, …) resets the count: the customer did say what they needed once, so a later message
 * nobody can place starts over. Every other OTHERS reason (a greeting, thanks, a sticker, spam, a
 * file without a word) neither counts nor resets. A label taken from the conversation (a relay)
 * is the matter's, not the message's, so it is not read either.
 */
export function unclearTurnsSince(earlier: readonly TurnLabel[]): TurnLabel[] {
  const ordered = [...earlier].sort((a, b) => (instant(a.at) ?? 0) - (instant(b.at) ?? 0));
  let counted: TurnLabel[] = [];
  for (const turn of ordered) {
    if (turn.label_source === 'conversation') continue;
    if (turn.category !== 'OTHERS') counted = [];
    else if (turn.others_reason === 'unclear') counted.push(turn);
  }
  return counted;
}

/**
 * What an unclear turn does: ask (the `turn`-th question, up to `max_asks`), or escalate to the
 * General PIC on the turn after the last question, and on every unclear turn after that while the
 * assistant still holds the conversation (a forward that never went out leaves it AI_ACTIVE).
 */
export type UnclearStep =
  | { action: 'ask'; turn: number }
  /**
   * The existing rules forward this turn anyway (a warning label, a complaint, a file, a business
   * guess the classifier was unsure of…): a person has it now, so the customer is told so instead of
   * being asked a question whose answer would only be relayed in silence (2026-10-30, F1).
   */
  | { action: 'forwarded'; turn: number }
  | { action: 'escalate'; turn: number; asked: number };

/**
 * The step for an unclear message, or null when the follow-up does not apply: only while the
 * assistant holds the conversation. Not TAKEN_OVER, not the quiet window after a contact, not a
 * HANDED_OVER relay, not an intake — and none of those reach an unclear reply anyway; this says so.
 */
/** Somebody who wrote this much has said what they want: "tell us more" would only show it was not read. */
const EXPLAINED_WORDS = 35;

export function explainsItself(message: string): boolean {
  return message.replace(/\[[^\]]*\]|https?:\/\/\S+/g, ' ').split(/\s+/).filter((word) => /\p{L}/u.test(word)).length >= EXPLAINED_WORDS;
}

export function unclearStep(input: {
  session: Pick<SessionSnapshot, 'status'> | null | undefined;
  earlier: readonly TurnLabel[];
  max_asks: number;
  /** The routing already forwards this turn (anything but the policy keeping it on the dashboard). */
  forwarded?: boolean;
  /** The message says enough for a person (explainsItself): it goes to the General PIC at once. */
  explained?: boolean;
}): UnclearStep | null {
  if (input.session && input.session.status !== SESSION_STATUS.active) return null;
  const before = unclearTurnsSince(input.earlier).length;
  const turn = before + 1;
  if (turn <= input.max_asks) return input.forwarded ? { action: 'forwarded', turn }
    : input.explained ? { action: 'escalate', turn, asked: before } : { action: 'ask', turn };
  return { action: 'escalate', turn, asked: Math.min(before, input.max_asks) };
}

/** Lower case, letters and digits only, single spaces: two replies that differ only in punctuation are one. */
function normalizedReply(text: string): string {
  return text.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * Whether a reply would read as a repeat of one already sent in this conversation: identical once
 * case and punctuation are ignored, or sharing almost all of its words (Jaccard ≥ 0.8). Chinese
 * has no spaces, so it is compared by characters.
 */
export function repeatsReply(text: string, earlier: readonly string[]): boolean {
  const units = (value: string) => {
    const normalized = normalizedReply(value);
    return new Set(/\p{Script=Han}/u.test(normalized) ? [...normalized.replace(/\s+/g, '')] : normalized.split(' ').filter(Boolean));
  };
  const mine = normalizedReply(text);
  const myUnits = units(text);
  return earlier.some((reply) => {
    if (normalizedReply(reply) === mine) return true;
    const theirs = units(reply);
    const shared = [...myUnits].filter((unit) => theirs.has(unit)).length;
    const union = new Set([...myUnits, ...theirs]).size;
    return union > 0 && shared / union >= 0.8;
  });
}

/**
 * One of a text's variants for this turn, never one already sent in the conversation. `index`
 * picks the starting point (the turn number), so the choice is the same on every run of the same
 * turn; the next unsent variant follows if that one went out. When every variant has been sent,
 * the starting one is used again rather than nothing.
 */
export function pickVariant(variants: readonly string[], index: number, sent: readonly string[]): string | null {
  if (!variants.length) return null;
  const start = ((index % variants.length) + variants.length) % variants.length;
  for (let offset = 0; offset < variants.length; offset += 1) {
    const candidate = variants[(start + offset) % variants.length]!;
    if (!sent.some((reply) => normalizedReply(reply) === normalizedReply(candidate))) return candidate;
  }
  return variants[start]!;
}

/** How much of each earlier message the escalation summary quotes. */
const ESCALATION_QUOTE_CHARS = 300;

/**
 * The note the General PIC reads above the message when a conversation is escalated: why it came,
 * and what the customer wrote in the turns that could not be placed, so nobody has to open the
 * dashboard to see the exchange. In Indonesian, like the rest of the forward email.
 */
export function escalationSummary(input: { asked: number; earlier: readonly TurnLabel[]; current: string }): string {
  const quote = (text: string | null) => {
    const flat = (text ?? '').replace(/\s+/g, ' ').trim();
    return flat.length > ESCALATION_QUOTE_CHARS ? `${flat.slice(0, ESCALATION_QUOTE_CHARS - 1)}…` : flat;
  };
  const before = unclearTurnsSince(input.earlier).map((turn) => quote(turn.text)).filter(Boolean);
  return [
    input.asked
      ? `Diteruskan otomatis: setelah ${input.asked} pertanyaan klarifikasi, kebutuhan pelanggan belum bisa ditentukan.`
      : 'Diteruskan otomatis: keperluan ini tidak termasuk kategori mana pun.',
    ...(before.length ? ['Pesan pelanggan sebelumnya:', ...before.map((text, index) => `${index + 1}. "${text}"`)] : []),
    `Pesan terakhir: "${quote(input.current)}"`,
  ].join('\n');
}

/** What conversation_state.escalated records about the turn that handed the conversation over. */
export function escalationRecord(input: { asked: number; inbound_message_id: string; now: Date }): SessionEscalation {
  return { reason: 'unclear_escalated', asked: input.asked, inbound_message_id: input.inbound_message_id, at: input.now.toISOString() };
}

// --- 4. completing a turn -------------------------------------------------------------------------

/** WITHHELD: an OTHERS message the routing policy keeps from the PIC on purpose (migration 020). */
export type DeliveryStatus = 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED' | 'UNROUTED' | 'WITHHELD';

export type ConversationMode = 'single_shot' | 'intake_ask' | 'handover' | 'relay' | 'redirect' | 'taken_over';

/** The parts of the orchestrator's delivery plan the channel layer acts on. */
export interface PlannedDelivery {
  auto_reply?: { send?: boolean; text?: string | null; includes_pic_contact?: boolean };
  forward?: { send?: boolean; reason?: string; pic_id?: string | null; summary?: string | null };
}

/** Only database ids name a PIC on the record; a rule-sourced PIC (`rule:…`) has none. */
export function uuidOrNull(value: string | null | undefined): string | null {
  return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : null;
}

/**
 * The sender changed the subject, so the burst moves to a conversation of its own. Never while a
 * person holds the conversation: they read the whole exchange, whatever it turns to.
 */
export function splitsIntoNewMatter(input: { new_matter?: boolean; held: boolean }): boolean {
  return Boolean(input.new_matter) && !input.held;
}

/**
 * What happens to an intake still collecting in the conversation a new matter leaves. With a
 * product named it is a real lead and is handed over as it stands; without one there is no Sales
 * lead to pass on, only a conversation that began looking like one (2026-10-20).
 */
export function abandonedIntake(
  previous: Pick<SessionSnapshot, 'status' | 'intake'> | null | undefined,
  namesProduct: (state: IntakeState) => boolean,
): 'hand_over' | 'not_forwarded' | 'none' {
  if (previous?.status !== SESSION_STATUS.intake || !previous.intake) return 'none';
  return namesProduct(previous.intake) ? 'hand_over' : 'not_forwarded';
}

/** The auto-reply goes out: nobody holds the conversation and the plan has words to send. */
export function replyDue(plan: PlannedDelivery, held: boolean): boolean {
  return !held && Boolean(plan.auto_reply?.send && plan.auto_reply.text);
}

/**
 * What becomes of the forward. While a person holds the conversation it stays SKIPPED: paused on
 * purpose, not failed. An OTHERS reason the policy keeps on the dashboard is WITHHELD.
 */
export function forwardAction(plan: PlannedDelivery, held: boolean): 'send' | 'withhold' | 'skip' {
  if (held) return 'skip';
  if (!plan.forward?.send && plan.forward?.reason === OTHERS_NOT_FORWARDED) return 'withhold';
  return plan.forward?.send ? 'send' : 'skip';
}

/** A forward's outcome as recorded: delivered (or already delivered), nobody to deliver to, or failed. */
export function deliveryStatus(result: { sent: boolean; duplicate?: boolean; unrouted?: boolean; withheld?: boolean }): DeliveryStatus {
  if (result.sent || result.duplicate) return 'SENT';
  if (result.withheld) return 'WITHHELD';
  return result.unrouted ? 'UNROUTED' : 'FAILED';
}

export function failedSteps(outcome: { auto_reply: DeliveryStatus; forward: DeliveryStatus }): string[] {
  return Object.entries(outcome).filter(([, status]) => status === 'FAILED').map(([step]) => step);
}

/** The customer now holds the PIC's contact: the reply carried it and actually went out. */
export function contactSentInTurn(plan: PlannedDelivery, outcome: { auto_reply: DeliveryStatus }): boolean {
  return Boolean(plan.auto_reply?.includes_pic_contact) && outcome.auto_reply === 'SENT';
}

/** The forward the PIC receives for one burst, built from the message and the classification. */
export function forwardMessage(input: {
  inbound_message_id: string;
  conversation_id: string;
  message: IncomingMessage['message'];
  classification: CategoryClassification;
  route?: { routing_key?: string; product_group?: { label: string } | null } | null;
  pic_id: string | null;
  intake_summary?: string | null;
  alert?: ConversationAlertReason | null;
  /**
   * Every file the forward carries, oldest first, in place of the burst's one attachment: set when
   * the conversation was clarified from OTHERS, so the new desk also receives what the customer
   * sent before explaining themselves (2026-10-30).
   */
  attachments?: ForwardAttachment[] | null;
}) {
  const { message, classification } = input;
  return {
    ...(input.attachments ? { attachments: input.attachments } : {}),
    ...(input.alert === 'not_contacted' ? { urgent: true } : {}),
    inbound_message_id: input.inbound_message_id,
    conversation_id: input.conversation_id,
    category: classification.category,
    routing_key: input.route?.routing_key ?? classification.category,
    routing_label: input.route?.product_group?.label ?? null,
    preferred_pic_id: input.pic_id,
    text: message.text ?? `[${message.type}]`,
    // The collected checklist goes above the classifier's one-line note: it is what the
    // salesperson opens the conversation with, so it is the first thing they should read.
    summary: input.intake_summary ? `${input.intake_summary}\n${classification.summary}` : classification.summary,
    needs_manual_review: classification.needs_manual_review,
    language: classification.language,
    attachment: { type: message.type, mime_type: message.mime_type ?? null, media_url: message.media_url ?? null, filename: message.filename ?? null },
  };
}

/**
 * Where the conversation stands once a turn has been delivered, and the state to write.
 *
 * Three rules decide everything here. An intake advances only when the buyer actually received
 * the questions. A conversation becomes HANDED_OVER only when a PIC actually has the message, so a
 * failed forward stays retryable. And nothing moves at all while any step is still failing.
 * The shape of the new state comes from planSessionAdvance.
 *
 * A turn that clarified an OTHERS matter is recorded only when the conversation actually moves:
 * until it does, the matter is still OTHERS and the retry clarifies it again.
 */
export function turnSession(input: {
  mode: ConversationMode;
  intake_state: IntakeState | null;
  summary: string | null;
  category: MessageCategory;
  routing_key: string | null;
  pic: { pic_id: string | null; pic_name: string | null };
  contact_sent: boolean;
  language?: 'id' | 'en' | 'zh';
  refined?: SessionRefinement | null;
  /** The turn handed the conversation to the General PIC after its clarifying questions. */
  escalated?: SessionEscalation | null;
  outcome: { auto_reply: DeliveryStatus; forward: DeliveryStatus };
  failed: readonly string[];
  now: Date;
}): { state: string; advance: SessionAdvance } {
  const unchanged: SessionAdvance = { kind: 'unchanged' };
  if (input.failed.length) return { state: 'awaiting_retry', advance: unchanged };
  const { mode, outcome } = input;
  if (mode === 'relay') return { state: 'relay', advance: unchanged };
  // A follow-up after the contact was sent: the conversation stays CONTACT_SENT until the sweeper closes it.
  if (mode === 'redirect') return { state: 'quiet_follow_up', advance: unchanged };
  if (mode === 'intake_ask' && outcome.auto_reply !== 'SENT') return { state: 'intake_not_advanced', advance: unchanged };
  // Nobody was handed anything, so the conversation stays open as it was.
  if (outcome.forward === 'WITHHELD') return { state: 'withheld', advance: unchanged };
  if (mode !== 'intake_ask' && outcome.forward !== 'SENT') return { state: 'awaiting_forward', advance: unchanged };

  const advance = planSessionAdvance({
    mode,
    intake_state: input.intake_state,
    summary: input.summary,
    category: input.category,
    routing_key: input.routing_key,
    pic: input.pic,
    contact_sent: input.contact_sent,
    language: input.language,
    refined: input.refined ?? null,
    escalated: input.escalated ?? null,
    now: input.now,
  });
  if (advance.kind === 'unchanged') return { state: mode === 'intake_ask' ? 'intake_not_advanced' : 'relay', advance };
  if (advance.kind === 'intake') return { state: 'intake', advance };
  return { state: advance.close ? 'contact_sent' : 'handed_over', advance };
}

// --- 5. the sweeper -------------------------------------------------------------------------------

/** One customer message in a taken-over conversation that no staff message followed, with its label. */
export interface UnansweredMessage {
  id: string;
  /** The message its burst was filed under; its own id while it is still unclassified. */
  anchor_id: string;
  text: string | null;
  type: string;
  category: string | null;
  routing_key: string | null;
  others_reason: string | null;
  flags: readonly string[] | null;
  language: 'id' | 'en' | 'zh' | null;
  forward_status: string | null;
}

export interface TakeoverHandover {
  /** The message the forward and the alert are filed under. */
  anchor_id: string;
  /** Every burst it covers: all of them count as forwarded once it is sent. */
  anchor_ids: string[];
  category: MessageCategory;
  routing_key: string;
  /** The PIC who already had the conversation; null lets the desk decide. */
  pic_id: string | null;
  text: string;
  summary: string;
  language: 'id' | 'en' | 'zh';
}

const MAX_UNANSWERED_CHARS = 3_000;

/**
 * What goes to a PIC when a taken-over conversation closes by itself with the customer still
 * waiting (2026-12-22), or null when nobody is: the PIC never saw these messages, because forwards
 * are paused while staff hold a conversation. Thanks, greetings, spam and codes wait for nobody.
 *
 * They go to the PIC who had the conversation, else to the desk of the newest message that names
 * one. A report of misconduct among them sends everything to the
 * desk it was filed on instead.
 */
export function takeoverHandover(
  messages: readonly UnansweredMessage[],
  state: { matter: SessionMatter | null; intake_summary: string | null; hours: number },
): TakeoverHandover | null {
  const waiting = messages.filter((message) => message.forward_status !== 'SENT' && message.forward_status !== 'WITHHELD'
    && !(SILENT_OTHERS_REASONS as readonly string[]).includes(message.others_reason ?? ''));
  const last = waiting.at(-1);
  if (!last) return null;
  // Read from the message's own record: it was routed under the policy that was live when it came in.
  const reported = [...waiting].reverse().find((message) => reportsMisconduct(message.flags));
  const report = !reported ? null : reported.category && isMisconductDesk(reported.routing_key)
    ? { category: reported.category, routing_key: reported.routing_key! } : HR_MISCONDUCT_DESK;
  const placed = [...waiting].reverse().find((message) => message.category && message.category !== 'OTHERS');
  const matter = state.matter && state.matter.category !== 'OTHERS' ? state.matter : null;
  const category = report ? report.category : matter?.category ?? placed?.category ?? 'OTHERS';
  const text = waiting.map((message) => message.text?.trim() || `[${message.type}]`).join('\n');
  const anchor = [...waiting].reverse().find((message) => message.category) ?? last;
  return {
    anchor_id: anchor.anchor_id,
    anchor_ids: [...new Set(waiting.map((message) => message.anchor_id))],
    category,
    routing_key: report ? report.routing_key : matter?.routing_key ?? placed?.routing_key ?? category,
    pic_id: report ? null : matter?.pic_id ?? null,
    text: text.length > MAX_UNANSWERED_CHARS ? `${text.slice(0, MAX_UNANSWERED_CHARS - 1)}…` : text,
    summary: [
      `Percakapan ini diambil alih staf lalu ditutup otomatis setelah ${state.hours} jam tanpa balasan staf. ${waiting.length} pesan pelanggan belum dijawab.`,
      ...(state.intake_summary && !report ? [state.intake_summary] : []),
    ].join('\n'),
    language: anchor.language ?? 'id',
  };
}

/**
 * Why a stale intake is handed over now, or null when it still has time. No state at all means an
 * intake that never recorded anything; it is treated as idle rather than left where nothing else
 * will ever look at it again.
 */
export function staleIntakeReason(
  session: Pick<SessionSnapshot, 'intake'>,
  now: Date,
  expired: (state: IntakeState, now: Date) => IntakeHandoverReason | null,
): IntakeHandoverReason | null {
  return session.intake ? expired(session.intake, now) : 'idle_timeout';
}

/** The intake as it is handed over: what was collected, stamped with why and when. */
export function staleHandoverState(
  session: Pick<SessionSnapshot, 'intake'>, reason: IntakeHandoverReason, now: Date, start: () => IntakeState,
): IntakeState {
  return session.intake ? { ...session.intake, handover_reason: reason, handed_over_at: now.toISOString() } : start();
}

/** The checklist above the classifier's note on the message it was anchored to. */
export function staleForwardSummary(intakeSummary: string | null, anchorSummary: string | null): string | null {
  return intakeSummary ? `${intakeSummary}\n${anchorSummary ?? ''}`.trim() : anchorSummary;
}

/**
 * The buyer hears once that a person has it, with a name and a number to call: only when a PIC
 * actually has the enquiry, the caller wants the buyer told, and nobody holds the conversation.
 */
export function handoverLineDue(input: { forwarded: DeliveryStatus; has_pic: boolean; notify_buyer?: boolean; held: boolean }): boolean {
  return input.forwarded === 'SENT' && input.has_pic && input.notify_buyer !== false && !input.held;
}

/** What a swept handover records as the conversation's matter. */
export function staleHandoverMatter(input: {
  category: MessageCategory; routing_key: string | null; language: 'id' | 'en' | 'zh';
  pic: { id?: string | null; name?: string | null } | null | undefined;
  now: Date; contact_sent: boolean;
}): SessionMatter {
  return {
    category: input.category,
    routing_key: input.routing_key ?? input.category,
    pic_id: uuidOrNull(input.pic?.id ?? null),
    pic_name: input.pic?.name ?? null,
    handed_over_at: input.now.toISOString(),
    language: input.language,
    ...(input.contact_sent ? { contact_closed: true } : {}),
  };
}

// --- actions from the dashboard -------------------------------------------------------------------

/**
 * Closing by hand hands over an intake still collecting first: its answers describe a real enquiry
 * that has deliberately not been forwarded yet, and the sweeper only ever looks at INTAKE rows.
 */
export function closeHandsOverIntake(session: Pick<SessionSnapshot, 'status' | 'intake'> | null | undefined): boolean {
  return session?.status === SESSION_STATUS.intake && Boolean(session.intake);
}

/** A reply from the dashboard is possible only while the conversation is taken over. */
export function agentReplyAllowed(status: string): boolean {
  return status === SESSION_STATUS.takenOver;
}
