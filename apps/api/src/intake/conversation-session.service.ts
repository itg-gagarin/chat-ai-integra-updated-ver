import { Injectable, Logger } from '@nestjs/common';
import type { MessageCategory } from '@integra/shared';
import type { CarriedContext } from '../channels/carried-context';
import { DatabaseService } from '../database/database.service';
import { emailRules } from '../email/email-rules';
import { logEvent } from '../observability/structured-log';
import { sessionWindows } from '../settings/session-windows';
import type { IntakeState } from './sales-intake.service';

/**
 * Where a conversation is in its life.
 *
 *   AI_ACTIVE    nothing decided yet — a brand new row, or one whose matter was just reset
 *   INTAKE       a SALES enquiry the assistant is still collecting details for
 *   HANDED_OVER  a PIC has it. The assistant stops asking and only relays what follows
 *   CONTACT_SENT the customer was given the PIC's contact. Open for FOLLOW_UP_REDIRECT_HOURS so
 *                what follows is stored under the same conversation and label, but nothing is
 *                answered or forwarded; then the sweeper closes it
 *   TAKEN_OVER   an admin took it over from the dashboard (2026-10-23). The assistant answers
 *                nothing, forwards nothing and runs no intake; customer messages are still filed
 *                and classified under it, until a person closes it or nobody on staff has written
 *                in it for the take-over window (2026-12-22), or a person hands it back to the
 *                assistant (2026-12-29), which puts it where statusAfterHandBack says
 *   CLOSED       archived. The next message from this contact starts a fresh conversation
 *
 * The column has no CHECK constraint, so these are conventions rather than schema — but every
 * transition in the system goes through this service, which is what keeps them honest.
 */
export const SESSION_STATUS = {
  active: 'AI_ACTIVE',
  intake: 'INTAKE',
  handedOver: 'HANDED_OVER',
  contactSent: 'CONTACT_SENT',
  takenOver: 'TAKEN_OVER',
  closed: 'CLOSED',
} as const;

/** The statuses an admin may take a conversation over from. CLOSED is refused; TAKEN_OVER is a no-op. */
export const TAKEOVER_FROM_STATUSES: readonly string[] = [
  SESSION_STATUS.active, SESSION_STATUS.intake, SESSION_STATUS.handedOver, SESSION_STATUS.contactSent,
];

/** The last time a person gave the conversation back to the assistant (2026-12-29). */
export interface SessionRelease { by_admin_id: string; by_email: string; by_name: string; at: string }

/** Who took the conversation over, kept in conversation_state.takeover and kept after it closes. */
export interface SessionTakeover {
  by_admin_id: string;
  by_email: string;
  by_name: string;
  at: string;
}

/**
 * Whether a person holds this conversation: it is TAKEN_OVER now, or it was taken over and then
 * closed. Either way the assistant must not send anything for it any more.
 */
export function heldByPerson(status: string | null | undefined, takeover: unknown): boolean {
  return status === SESSION_STATUS.takenOver || Boolean(takeover);
}

/** What a handed-over conversation is *about*, so a later message can be recognised as the same. */
export interface SessionMatter {
  category: MessageCategory;
  routing_key: string;
  /** The PIC who actually received it, so a follow-up reaches the same person. */
  pic_id: string | null;
  pic_name: string | null;
  handed_over_at: string;
  /** The conversation ended because the customer was given this PIC's contact. */
  contact_closed?: boolean;
  /**
   * The customer's language at handover. Older conversations have none.
   */
  language?: 'id' | 'en' | 'zh';
}

/**
 * An OTHERS conversation the customer then explained (2026-10-30). OTHERS means nobody knew yet
 * what the conversation was about — three videos without a word, say — so the message that says
 * it is the answer to the assistant's "what do you need?", not a second subject: the conversation
 * stays one, and its matter is replaced. Kept in conversation_state.refined so the thread can say
 * which message clarified it, and so a later handover knows to carry the earlier files along.
 */
export interface SessionRefinement {
  /** The matter's category before: always OTHERS today. */
  from: MessageCategory;
  /** Why the earlier messages were OTHERS (media_no_caption, unclear, …), when it is known. */
  others_reason: string | null;
  to: MessageCategory;
  /** The customer message that clarified it: the anchor of its burst. */
  inbound_message_id: string;
  at: string;
}

/**
 * How long a conversation stays in CONTACT_SENT after the PIC's contact went out, or after the
 * customer's last message in it: what they add about the same matter is filed under it instead of
 * starting a new enquiry, and only a complaint or a warning label is answered and forwarded. 0 turns the window off, and the conversation closes as soon as the contact is sent.
 */
export function followUpRedirectHours(): number {
  return sessionWindows().quiet_hours;
}

/**
 * Whether a session is in the quiet window after the contact was sent.
 *
 * The status alone decides, not the clock: accepting a message already refuses to attach it to a
 * CONTACT_SENT conversation whose window has run out, so one that reaches the orchestrator is
 * inside it, and the sweeper closes the rest.
 */
export function isQuietWindow(session: SessionSnapshot | null): boolean {
  return session?.status === SESSION_STATUS.contactSent && Boolean(session.matter);
}

/**
 * A conversation handed to the General PIC because its clarifying questions did not place it
 * (2026-10-30). Kept in conversation_state.escalated so the thread can say why it was forwarded.
 */
export interface SessionEscalation {
  reason: 'unclear_escalated';
  /** How many clarifying questions the customer had been asked before. */
  asked: number;
  /** The customer message whose turn handed it over: the anchor of its burst. */
  inbound_message_id: string;
  at: string;
}

/** One earlier turn of a conversation: a processed burst and how it was filed. */
export interface TurnLabel {
  inbound_message_id: string;
  category: string;
  others_reason: string | null;
  /** `conversation` when the label was taken from the conversation's matter (a relay). */
  label_source?: string | null;
  /** What the customer wrote in that burst. */
  text: string | null;
  at: string | Date | null;
  /** The assistant's reply to it reached the customer. */
  answered?: boolean;
}

/**
 * What the unclear follow-up needs to know about the conversation so far (2026-10-30): its
 * earlier turns, read from message_categorizations, and the assistant's replies in it, so no reply
 * is ever sent twice. The playground simulation fills it from its snapshot instead.
 */
export interface EarlierTurns {
  turns: TurnLabel[];
  replies: string[];
}

export interface SessionSnapshot {
  conversation_id: string;
  status: string;
  intake: IntakeState | null;
  matter: SessionMatter | null;
  last_message_at: string | null;
  /** Set once an admin took the conversation over; kept after it closes. */
  takeover?: SessionTakeover | null;
  /** Set when a person last handed it back to the assistant. */
  released?: SessionRelease | null;
  /** Set once an OTHERS matter was clarified into a real one. */
  refined?: SessionRefinement | null;
  /** Set once the conversation went to the General PIC after its clarifying questions. */
  escalated?: SessionEscalation | null;
  /** The customer's last conversation, copied in when this one started. Background only. */
  carried?: CarriedContext | null;
  /**
   * The conversation's earlier turns and replies, when the caller already holds them: the
   * playground simulation. Absent, the orchestrator reads them from the database when it needs them.
   */
  earlier?: EarlierTurns;
}

export interface TakeoverResult {
  /** taken_over: done now · already: it was taken over before · closed / not_allowed / missing: refused. */
  outcome: 'taken_over' | 'already' | 'closed' | 'not_allowed' | 'missing';
  status: string | null;
  takeover: SessionTakeover | null;
  previous_status: string | null;
}

/** What a finished turn does to the conversation it belonged to. */
export type SessionAdvance =
  | { kind: 'unchanged' }
  | {
      kind: 'intake'; intake: IntakeState;
      /** This turn clarified an OTHERS matter into the intake now collecting. */
      refined?: SessionRefinement;
    }
  | {
      kind: 'handover'; intake: IntakeState | null; summary: string | null; matter: SessionMatter;
      /** The customer now holds the PIC's contact, so the conversation ends here (2026-10-14). */
      close: boolean;
      /** This turn clarified an OTHERS matter: `matter` replaces it. */
      refined?: SessionRefinement;
      /** This turn handed the conversation over after its clarifying questions. */
      escalated?: SessionEscalation;
    };

/**
 * Where a conversation stands after a turn, decided from the plan alone.
 *
 * Pulled out of the channel layer so the playground can run the same transitions without a
 * conversation row behind it. That is not tidiness: a preview that guesses its own state rules
 * drifts from the pipeline it claims to preview, which is exactly how the rule simulator went
 * wrong once before — so there is one function, and a test that holds both callers to it.
 *
 * Delivery is deliberately not an input. Whether a message actually left is knowledge the channel
 * layer has and the playground never will, so each caller gates on that itself before asking.
 */
export function planSessionAdvance(input: {
  mode: 'single_shot' | 'intake_ask' | 'handover' | 'relay' | 'redirect' | 'taken_over';
  intake_state: IntakeState | null;
  summary: string | null;
  category: MessageCategory;
  routing_key: string | null;
  pic: { pic_id: string | null; pic_name: string | null };
  /**
   * Whether the reply that went out carried the PIC's contact. Once the customer has a name and a
   * number to call, the assistant's part is over: the conversation moves to CONTACT_SENT rather
   * than staying open to relay follow-ups, and closes when its quiet window ends.
   */
  contact_sent?: boolean;
  language?: 'id' | 'en' | 'zh';
  /** This turn clarified an OTHERS matter. Recorded with whatever the turn moves the conversation to. */
  refined?: SessionRefinement | null;
  /** This turn handed the conversation over after its clarifying questions. Recorded with the handover. */
  escalated?: SessionEscalation | null;
  now: Date;
}): SessionAdvance {
  // A relay adds nothing: the matter already names its desk, and rewriting it on every follow-up
  // would move a lead off the salesperson who has been handling it.
  if (input.mode === 'relay') return { kind: 'unchanged' };
  // A follow-up after the contact was sent changes nothing: accepting it already moved the window on.
  if (input.mode === 'redirect') return { kind: 'unchanged' };
  // A person holds the conversation: nothing the assistant decided may move it.
  if (input.mode === 'taken_over') return { kind: 'unchanged' };

  const refined = input.refined ? { refined: input.refined } : {};

  if (input.mode === 'intake_ask') {
    return input.intake_state ? { kind: 'intake', intake: input.intake_state, ...refined } : { kind: 'unchanged' };
  }

  // Everything else ends with a PIC holding it — a completed intake and the old single shot alike.
  return {
    kind: 'handover',
    ...refined,
    ...(input.escalated ? { escalated: input.escalated } : {}),
    close: Boolean(input.contact_sent),
    intake: input.intake_state ?? null,
    summary: input.summary ?? null,
    matter: {
      category: input.category,
      routing_key: input.routing_key ?? input.category,
      pic_id: input.pic.pic_id,
      pic_name: input.pic.pic_name,
      handed_over_at: input.now.toISOString(),
      ...(input.contact_sent ? { contact_closed: true } : {}),
      ...(input.language ? { language: input.language } : {}),
    },
  };
}

/** The status a handover lands in: CONTACT_SENT when the customer got the contact, unless the window is off. */
export function handoverStatus(close: boolean | undefined): string {
  if (!close) return SESSION_STATUS.handedOver;
  return followUpRedirectHours() > 0 ? SESSION_STATUS.contactSent : SESSION_STATUS.closed;
}

/** People come back to a mail thread after weeks: until then what they write goes to the PIC who has it. */
const EMAIL_RELAY_DAYS = 30;

const HOUR_MS = 3_600_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Any timestamp a row or a snapshot carries, as epoch milliseconds; null when absent or unparseable. */
export function instant(value: string | Date | null | undefined): number | null {
  if (value == null) return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/** What the time-window rules need to know about a conversation. */
export interface ConversationHead {
  id: string;
  status: string;
  started_at: string | Date | null;
  last_message_at: string | Date | null;
  /** conversation_state.matter.handed_over_at: when the PIC's contact went out, for CONTACT_SENT. */
  handed_over_at?: string | null;
}

type WindowFields = Pick<ConversationHead, 'status' | 'last_message_at' | 'handed_over_at'>;

/**
 * Where the quiet window after the PIC's contact runs from: the contact or the customer's last
 * message, whichever is later (2026-12-22). Counted from the contact alone, a customer still
 * writing at hour 24 was cut off and met as a stranger.
 */
export function quietWindowFrom(conversation: Pick<ConversationHead, 'last_message_at' | 'handed_over_at'>): number | null {
  const times = [instant(conversation.handed_over_at), instant(conversation.last_message_at)].filter((time) => time !== null);
  return times.length ? Math.max(...times) : null;
}

/**
 * A CONTACT_SENT conversation whose quiet window has run out. The sweeper closes it; until it does,
 * accepting a message already treats it as over. A window with no timestamp at all never ends and
 * never accepts anything either, as the SQL this replaced did with its NULL.
 */
export function contactWindowOver(conversation: WindowFields, now: Date, quietHours: number): boolean {
  if (conversation.status !== SESSION_STATUS.contactSent) return false;
  const from = quietWindowFrom(conversation);
  return from !== null && from <= now.getTime() - quietHours * HOUR_MS;
}

/**
 * Whether a new message from the customer is filed into this conversation. CLOSED never takes one;
 * CONTACT_SENT only while its quiet window lasts; everything else does, TAKEN_OVER included, however
 * long it has been held.
 */
export function openForInbound(conversation: WindowFields, now: Date, quietHours: number): boolean {
  if (conversation.status === SESSION_STATUS.closed) return false;
  if (conversation.status !== SESSION_STATUS.contactSent) return true;
  const from = quietWindowFrom(conversation);
  return from !== null && from > now.getTime() - quietHours * HOUR_MS;
}

/** A HANDED_OVER conversation nobody has written in for the relay window. */
export function relayWindowOver(conversation: Pick<ConversationHead, 'status' | 'last_message_at'>, now: Date, hours: number): boolean {
  if (conversation.status !== SESSION_STATUS.handedOver) return false;
  const last = instant(conversation.last_message_at);
  return last !== null && last < now.getTime() - hours * HOUR_MS;
}

/** What the take-over window needs to know: when staff took it over and when they last wrote. */
export interface TakeoverHead { status: string; taken_over_at: string | Date | null; last_staff_message_at: string | Date | null }

/**
 * A TAKEN_OVER conversation nobody on staff has written in for the window (decided 2026-12-22):
 * counted from their last message, or from the take over when they never wrote. A customer writing
 * does not extend it, because that is exactly when somebody should have answered.
 */
export function takeoverWindowOver(conversation: TakeoverHead, now: Date, hours: number): boolean {
  if (conversation.status !== SESSION_STATUS.takenOver) return false;
  const times = [instant(conversation.taken_over_at), instant(conversation.last_staff_message_at)].filter((time) => time !== null);
  return times.length > 0 && Math.max(...times) <= now.getTime() - hours * HOUR_MS;
}

/**
 * What the ordinary windows may close: anything not already closed, but never a conversation a
 * person holds. That one ends by takeoverWindowOver, which first deals with unanswered messages.
 */
export function closableBySweeper(status: string | null | undefined): boolean {
  return status !== SESSION_STATUS.closed && status !== SESSION_STATUS.takenOver;
}

/** conversations.conversation_state, as written by this service (and held by the playground simulation). */
export interface StoredState {
  intake?: IntakeState | null;
  matter?: SessionMatter | null;
  takeover?: SessionTakeover | null;
  released?: SessionRelease | null;
  refined?: SessionRefinement | null;
  escalated?: SessionEscalation | null;
  carried?: CarriedContext | null;
}

/** Where a conversation goes on when a person hands it back: where the assistant had left it. */
export function statusAfterHandBack(state: StoredState): string {
  if (state.matter) return state.matter.contact_closed ? SESSION_STATUS.contactSent : SESSION_STATUS.handedOver;
  return state.intake ? SESSION_STATUS.intake : SESSION_STATUS.active;
}

/** Taking over: done now, already done (the first taker stays), or refused. */
export function takeoverDecision(status: string): 'take' | 'already' | 'closed' | 'not_allowed' {
  if (status === SESSION_STATUS.takenOver) return 'already';
  if (status === SESSION_STATUS.closed) return 'closed';
  return TAKEOVER_FROM_STATUSES.includes(status) ? 'take' : 'not_allowed';
}

/**
 * Still collecting: the conversation's state after an intake turn. Its status becomes INTAKE.
 *
 * An intake that began by clarifying an OTHERS conversation drops the OTHERS matter: an intake has
 * no matter until it hands over, and a stale one would be read as what the conversation is about.
 */
export function stateAfterIntake(state: StoredState, intake: IntakeState, refined?: SessionRefinement | null): StoredState {
  return refined ? { ...state, intake, matter: null, refined } : { ...state, intake };
}

/**
 * The conversation's state after a handover; its status becomes handoverStatus(close). The matter
 * and the checklist are recorded either way: they are what the quiet window labels its messages
 * with, and what the conversation is archived with when it closes.
 */
export function stateAfterHandover(
  state: StoredState,
  input: { intake?: IntakeState | null; matter: SessionMatter; refined?: SessionRefinement | null; escalated?: SessionEscalation | null },
): StoredState {
  return {
    ...state, intake: input.intake ?? state.intake ?? null, matter: input.matter,
    ...(input.refined ? { refined: input.refined } : {}),
    ...(input.escalated ? { escalated: input.escalated } : {}),
  };
}

/**
 * The conversation's own state: where it is, what it is about, and what has been collected.
 *
 * It lives in `conversations.conversation_state`, a column that has existed unused since
 * migration 004. Everything here is bookkeeping around the intake: the classification of a
 * message is never stored here, because that belongs to the message, not the conversation.
 */
@Injectable()
export class ConversationSessionService {
  private readonly logger = new Logger(ConversationSessionService.name);

  constructor(private readonly database: DatabaseService) {}

  async load(conversationId: string): Promise<SessionSnapshot | null> {
    const row = (await this.database.query<{
      id: string; status: string; conversation_state: StoredState | null; last_message_at: Date | string | null;
    }>(
      `SELECT id, status, conversation_state, last_message_at FROM conversations WHERE id = $1`,
      [conversationId],
    )).rows[0];
    if (!row) return null;
    const state = row.conversation_state ?? {};
    return {
      conversation_id: row.id,
      status: row.status,
      intake: state.intake ?? null,
      matter: state.matter ?? null,
      last_message_at: row.last_message_at ? new Date(row.last_message_at).toISOString() : null,
      takeover: state.takeover ?? null,
      ...(state.released ? { released: state.released } : {}),
      refined: state.refined ?? null,
      escalated: state.escalated ?? null,
      carried: state.carried ?? null,
    };
  }

  /**
   * The conversation's earlier turns and the assistant's replies in it, for the unclear follow-up
   * (2026-10-30). The turn being processed is left out, so a retried job counts exactly what its
   * first attempt counted and is offered the same replies to avoid.
   */
  async earlierTurns(conversationId: string, currentInboundId?: string | null, limit = 50): Promise<EarlierTurns> {
    const current = currentInboundId && UUID_PATTERN.test(currentInboundId) ? currentInboundId : null;
    const turns = (await this.database.query<{
      inbound_message_id: string; category: string; others_reason: string | null; label_source: string | null;
      text: string | null; at: Date | string | null; auto_reply_status: string | null;
    }>(
      `SELECT mc.inbound_message_id, mc.category, mc.others_reason, mc.label_source, mc.auto_reply_status, m.created_at AS at,
              (SELECT string_agg(b.content->>'text', E'\\n' ORDER BY b.created_at, b.id)
                 FROM conversation_messages b
                WHERE b.conversation_id = mc.conversation_id AND b.direction = 'INBOUND'
                  AND COALESCE(b.processed_in_message_id, b.id) = mc.inbound_message_id) AS text
       FROM message_categorizations mc
       JOIN conversation_messages m ON m.id = mc.inbound_message_id
       WHERE mc.conversation_id = $1 AND ($2::uuid IS NULL OR mc.inbound_message_id <> $2::uuid)
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT $3`,
      [conversationId, current, limit],
    )).rows;
    const replies = (await this.database.query<{ text: string | null }>(
      `SELECT content->>'text' AS text FROM conversation_messages
       WHERE conversation_id = $1 AND direction = 'OUTBOUND' AND role = 'ASSISTANT'
         AND ($2::text IS NULL OR external_message_id IS DISTINCT FROM 'reply-' || $2::text)
       ORDER BY created_at DESC, id DESC
       LIMIT $3`,
      [conversationId, current, limit],
    )).rows;
    return {
      turns: turns.reverse().map((row) => ({
        inbound_message_id: row.inbound_message_id, category: row.category, others_reason: row.others_reason,
        label_source: row.label_source, text: row.text, at: row.at, answered: row.auto_reply_status === 'SENT',
      })),
      replies: replies.reverse().map((row) => row.text ?? '').filter(Boolean),
    };
  }

  /**
   * An admin takes the conversation over (2026-10-23).
   *
   * Allowed from AI_ACTIVE, INTAKE, HANDED_OVER and CONTACT_SENT. A running intake simply stops:
   * nothing is forwarded, because the person who took it over now owns the enquiry, and the sweeper
   * only ever looks at INTAKE rows. Taking over again is a no-op that keeps the first taker.
   */
  async takeOver(
    conversationId: string,
    actor: { id: string; email: string; name: string },
    now = new Date(),
  ): Promise<TakeoverResult> {
    return this.database.transaction(async (client) => {
      const row = (await client.query<{ status: string; conversation_state: StoredState | null }>(
        `SELECT status, conversation_state FROM conversations WHERE id = $1 FOR UPDATE`,
        [conversationId],
      )).rows[0];
      if (!row) return { outcome: 'missing', status: null, takeover: null, previous_status: null };
      const state = row.conversation_state ?? {};
      const current = { status: row.status, takeover: state.takeover ?? null, previous_status: row.status };
      const decision = takeoverDecision(row.status);
      if (decision !== 'take') return { outcome: decision, ...current };

      const takeover: SessionTakeover = { by_admin_id: actor.id, by_email: actor.email, by_name: actor.name, at: now.toISOString() };
      await client.query(
        `UPDATE conversations SET status = $2, conversation_state = $3 WHERE id = $1`,
        [conversationId, SESSION_STATUS.takenOver, JSON.stringify({ ...state, takeover })],
      );
      logEvent(this.logger, 'info', 'conversation_taken_over', { conversation_id: conversationId, from: row.status, by: actor.id });
      return { outcome: 'taken_over', status: SESSION_STATUS.takenOver, takeover, previous_status: row.status };
    });
  }

  /**
   * A person hands the conversation back (2026-12-29). Nothing is sent now: the assistant goes on
   * with the customer's next message. A checklist it was in the middle of continues with its clock
   * started again, or the sweeper would end it at once for the time a person held it. A reply that
   * was waiting to be sent again from before is dropped, because the person has answered since.
   */
  async handBack(
    conversationId: string, actor: { id: string; email: string; name: string }, now = new Date(),
  ): Promise<{ outcome: 'handed_back' | 'not_taken_over' | 'missing'; status: string | null }> {
    return this.database.transaction(async (client) => {
      const row = (await client.query<{ status: string; conversation_state: StoredState | null }>(
        `SELECT status, conversation_state FROM conversations WHERE id = $1 FOR UPDATE`, [conversationId],
      )).rows[0];
      if (!row) return { outcome: 'missing', status: null };
      if (row.status !== SESSION_STATUS.takenOver) return { outcome: 'not_taken_over', status: row.status };
      const { takeover: _held, ...state } = row.conversation_state ?? {};
      const status = statusAfterHandBack(state);
      const at = now.toISOString();
      const released: SessionRelease = { by_admin_id: actor.id, by_email: actor.email, by_name: actor.name, at };
      const intake = state.intake && status === SESSION_STATUS.intake ? { intake: { ...state.intake, started_at: at, updated_at: at } } : {};
      await client.query('UPDATE conversations SET status = $2, conversation_state = $3 WHERE id = $1',
        [conversationId, status, JSON.stringify({ ...state, ...intake, released })]);
      await client.query(`UPDATE message_categorizations SET pending_turn = NULL, pending_since = NULL, pending_tried_at = NULL
        WHERE conversation_id = $1 AND pending_turn IS NOT NULL`, [conversationId]);
      logEvent(this.logger, 'info', 'conversation_handed_back', { conversation_id: conversationId, to: status, by: actor.id });
      return { outcome: 'handed_back', status };
    });
  }

  /** Still collecting: the conversation stays open and no forward has gone out yet. */
  async saveIntake(conversationId: string, intake: IntakeState, refined?: SessionRefinement | null): Promise<void> {
    await this.write(conversationId, SESSION_STATUS.intake, (state) => stateAfterIntake(state, intake, refined));
  }

  /**
   * A PIC now has the enquiry. From here the assistant answers nothing on its own: a later
   * message about the same matter is relayed to the same person, and a message about something
   * else starts a new conversation.
   */
  async saveHandover(conversationId: string, input: {
    intake?: IntakeState | null; matter: SessionMatter; summary?: string | null; close?: boolean; refined?: SessionRefinement | null;
    escalated?: SessionEscalation | null;
  }): Promise<void> {
    // The matter and the checklist are recorded either way: they are what the quiet window labels
    // its messages with, and what the conversation is archived with when it closes.
    await this.write(
      conversationId,
      handoverStatus(input.close),
      (state) => stateAfterHandover(state, input),
      input.summary ?? null,
    );
  }

  /**
   * Moves a burst of inbound messages into a conversation of their own and closes the one they
   * arrived in.
   *
   * This is what "the buyer changed the subject" looks like in the database. The alternative —
   * leaving the message where it landed — would either restart an intake inside a conversation a
   * salesperson already owns, or bury a job application inside a furniture enquiry's thread.
   */
  async startNewMatter(conversationId: string, anchorMessageId: string): Promise<string> {
    return this.database.transaction(async (client) => {
      const previous = (await client.query<{
        chatbot_id: string; contact_id: string | null; channel: string; external_session_id: string | null;
        status?: string; conversation_state?: StoredState | null;
      }>(
        `SELECT chatbot_id, contact_id, channel, external_session_id, status, conversation_state FROM conversations WHERE id = $1 FOR UPDATE`,
        [conversationId],
      )).rows[0];
      if (!previous) throw new Error(`Conversation ${conversationId} not found`);
      // Taken over since the message was queued: a change of subject stays with the person.
      if (heldByPerson(previous.status, previous.conversation_state?.takeover)) return conversationId;

      const created = (await client.query<{ id: string }>(
        `INSERT INTO conversations(chatbot_id, contact_id, channel, external_session_id, status)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [previous.chatbot_id, previous.contact_id, previous.channel, previous.external_session_id, SESSION_STATUS.active],
      )).rows[0]!;

      // The whole burst moves, not just the anchor: the bubbles it merged are the same message as
      // far as the customer is concerned, and leaving them behind would split one question in two.
      const moved = await client.query(
        `UPDATE conversation_messages SET conversation_id = $1
         WHERE conversation_id = $2 AND (id = $3::uuid OR processed_in_message_id = $3::uuid)`,
        [created.id, conversationId, anchorMessageId],
      );
      await client.query(`UPDATE conversations SET last_message_at = now() WHERE id = $1`, [created.id]);
      // The old row keeps its history and its handover; it simply stops receiving anything new.
      await client.query(`UPDATE conversations SET status = $2 WHERE id = $1`, [conversationId, SESSION_STATUS.closed]);
      logEvent(this.logger, 'info', 'conversation_new_matter', { from: conversationId, to: created.id, moved: moved.rowCount ?? 0 });
      return created.id;
    });
  }

  /**
   * Idempotent, like the close it replaces: a retried job finds it closed and changes nothing.
   * Never closes a TAKEN_OVER conversation: only the person holding it does, from the dashboard.
   */
  async close(conversationId: string): Promise<boolean> {
    const result = await this.database.query(
      `UPDATE conversations SET status = $2 WHERE id = $1 AND status <> $2 AND status <> $3`,
      [conversationId, SESSION_STATUS.closed, SESSION_STATUS.takenOver],
    );
    return Boolean(result.rowCount);
  }

  /**
   * Conversations that have been waiting on a buyer for too long, oldest first.
   *
   * The forward is deferred while an intake runs, so this query is the safety net that makes
   * deferring it survivable: whatever the buyer does or stops doing, the enquiry leaves here.
   */
  /** `withEmail` false leaves email conversations out, while email may not send. */
  async staleIntakes(limit = 50, withEmail = true): Promise<SessionSnapshot[]> {
    const whatsapp = await this.intakesOf(`channel <> 'email'`, [limit]);
    // Mail waits longer than a chat, so it is read apart, and only once its own wait may be over:
    // in one list, oldest first, it would keep the WhatsApp conversations behind it from their turn.
    const email = withEmail ? await this.intakesOf(`channel = 'email' AND last_message_at <= now() - make_interval(hours => $3)`, [limit, emailRules().idle_hours]) : [];
    return [...whatsapp, ...email];
  }

  private async intakesOf(clause: string, values: number[]): Promise<SessionSnapshot[]> {
    const rows = (await this.database.query<{
      id: string; status: string; conversation_state: StoredState | null; last_message_at: Date | string | null;
    }>(
      `SELECT id, status, conversation_state, last_message_at FROM conversations
       WHERE status = $1 AND ${clause}
       ORDER BY last_message_at ASC
       LIMIT $2`,
      [SESSION_STATUS.intake, ...values],
    )).rows;
    return rows.map((row) => ({
      conversation_id: row.id,
      status: row.status,
      intake: row.conversation_state?.intake ?? null,
      matter: row.conversation_state?.matter ?? null,
      last_message_at: row.last_message_at ? new Date(row.last_message_at).toISOString() : null,
      // A swept handover of an intake that clarified an OTHERS conversation carries the earlier files.
      refined: row.conversation_state?.refined ?? null,
      carried: row.conversation_state?.carried ?? null,
    }));
  }

  /**
   * Handed-over conversations whose relay window has run out, so they can be archived.
   *
   * The rows are read oldest first and the window is judged by `relayWindowOver`, the rule the
   * playground simulation applies too. The window only ever grows with age, so the expired rows
   * are always a prefix of this order and the first `limit` candidates hold the first `limit` of them.
   */
  async expiredRelays(hours: number, limit = 100, now = new Date()): Promise<string[]> {
    const rows = (await this.database.query<{ id: string; status: string; last_message_at: Date | string | null }>(
      `SELECT id, status, last_message_at FROM conversations
       WHERE status = $1 AND (channel <> 'email' OR last_message_at < $3::timestamptz - make_interval(days => $4))
       ORDER BY last_message_at ASC NULLS LAST
       LIMIT $2`,
      [SESSION_STATUS.handedOver, limit, now.toISOString(), EMAIL_RELAY_DAYS],
    )).rows;
    return rows.filter((row) => relayWindowOver(row, now, hours)).map((row) => row.id);
  }

  /**
   * CONTACT_SENT conversations whose quiet window has run out, so they can be closed. Read in the
   * order the window runs from (the later of handover and last message), judged by `contactWindowOver`.
   */
  async expiredContactWindows(hours: number, limit = 100, now = new Date()): Promise<string[]> {
    const rows = (await this.database.query<{ id: string; status: string; last_message_at: Date | string | null; handed_over_at: string | null }>(
      `SELECT id, status, last_message_at, conversation_state->'matter'->>'handed_over_at' AS handed_over_at FROM conversations
       WHERE status = $1
       ORDER BY GREATEST((conversation_state->'matter'->>'handed_over_at')::timestamptz, last_message_at) ASC NULLS LAST
       LIMIT $2`,
      [SESSION_STATUS.contactSent, limit],
    )).rows;
    return rows.filter((row) => contactWindowOver(row, now, hours)).map((row) => row.id);
  }

  /** Conversations staff took over and have not written in for `hours`, longest silent first. */
  async expiredTakeovers(hours: number, limit = 50, now = new Date(), withEmail = true): Promise<string[]> {
    const rows = (await this.database.query<TakeoverHead & { id: string }>(
      `SELECT c.id, c.status, c.conversation_state->'takeover'->>'at' AS taken_over_at, staff.last_at AS last_staff_message_at
       FROM conversations c
       LEFT JOIN LATERAL (
         SELECT max(m.created_at) AS last_at FROM conversation_messages m
         WHERE m.conversation_id = c.id AND m.direction = 'OUTBOUND' AND m.content->'author'->>'kind' = 'agent'
       ) staff ON true
       WHERE c.status = $1${withEmail ? '' : ` AND c.channel <> 'email'`}
       ORDER BY GREATEST((c.conversation_state->'takeover'->>'at')::timestamptz, staff.last_at) ASC NULLS LAST
       LIMIT $2`,
      [SESSION_STATUS.takenOver, limit],
    )).rows;
    return rows.filter((row) => takeoverWindowOver(row, now, hours)).map((row) => row.id);
  }

  /** Closes a taken-over conversation, unless staff wrote in it while the sweeper was working. */
  async closeTakenOver(conversationId: string, hours: number, now = new Date()): Promise<boolean> {
    const result = await this.database.query(
      `UPDATE conversations SET status = $2 WHERE id = $1 AND status = $3
         AND NOT EXISTS (SELECT 1 FROM conversation_messages m
           WHERE m.conversation_id = $1 AND m.direction = 'OUTBOUND' AND m.content->'author'->>'kind' = 'agent'
             AND m.created_at > $4::timestamptz)`,
      [conversationId, SESSION_STATUS.closed, SESSION_STATUS.takenOver, new Date(now.getTime() - hours * HOUR_MS).toISOString()],
    );
    return Boolean(result.rowCount);
  }

  private async write(
    conversationId: string,
    status: string,
    mutate: (state: StoredState) => StoredState,
    summary?: string | null,
  ): Promise<void> {
    await this.database.transaction(async (client) => {
      const row = (await client.query<{ status?: string; conversation_state: StoredState | null }>(
        `SELECT status, conversation_state FROM conversations WHERE id = $1 FOR UPDATE`,
        [conversationId],
      )).rows[0];
      if (!row) return;
      // Taken over while this turn was in flight: the assistant no longer moves this conversation.
      if (heldByPerson(row.status, row.conversation_state?.takeover)) {
        logEvent(this.logger, 'info', 'session_write_skipped', { conversation_id: conversationId, reason: 'taken_over', wanted: status });
        return;
      }
      const next = mutate(row.conversation_state ?? {});
      await client.query(
        `UPDATE conversations SET status = $2, conversation_state = $3,
           conversation_summary = COALESCE($4, conversation_summary)
         WHERE id = $1`,
        [conversationId, status, JSON.stringify(next), summary ?? null],
      );
    });
  }
}
