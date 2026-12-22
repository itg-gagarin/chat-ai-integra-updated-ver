import { z } from 'zod';
import { MESSAGE_CATEGORIES } from '@integra/shared';
import { HISTORY_TURNS, MAX_HISTORY_TURN_CHARS } from '../channels/inbound-burst.service';
import { SESSION_STATUS, handoverStatus, planSessionAdvance, type SessionSnapshot } from '../intake/conversation-session.service';
import { BUYER_REQUESTS } from '../intake/sales-intake.service';
import type { ConversationPlan, ProcessResult } from './orchestrator.service';

/**
 * The playground's conversation, carried by the browser instead of the database.
 *
 * A preview must not create a conversation. It would appear in the session list, in reporting and
 * in the intake sweeper's candidates — and the sweeper would then forward a lead that nobody ever
 * sent, to a real salesperson. So the state travels in the request and back out in the response,
 * and nothing about a simulated buyer is ever written down.
 *
 * It arrives from a browser, so it is validated like any other input even though it is our own
 * response echoed back: an asked_turns of 500 or a made-up routing key must not reach the pipeline.
 */
export const IntakeStateSchema = z.object({
  scope: z.enum(['short', 'full']),
  fields: z.record(z.string().max(2000)),
  asked_turns: z.number().int().min(0).max(20),
  // Kept across turns, or a preview could never show a question being dropped after two asks
  // or an intake ending on two unanswered replies.
  asked_fields: z.record(z.number().int().min(0).max(20)).optional(),
  unanswered_turns: z.number().int().min(0).max(20).optional(),
  buyer_request: z.enum(BUYER_REQUESTS).nullish(),
  started_at: z.string().datetime({ offset: true }),
  updated_at: z.string().datetime({ offset: true }),
  handover_reason: z.string().max(60).nullish(),
  handed_over_at: z.string().datetime({ offset: true }).nullish(),
});

const MatterSchema = z.object({
  category: z.enum(MESSAGE_CATEGORIES),
  routing_key: z.string().min(1).max(120),
  // Discarded, whatever arrives. The desk is what a relay follows, and an id from a simulation has
  // no business being looked up against the PIC registry. Rewriting it beats rejecting it: a
  // tampered field should stop mattering, not stop the request.
  pic_id: z.unknown().transform(() => null),
  pic_name: z.string().max(200).nullable(),
  handed_over_at: z.string().datetime({ offset: true }),
  // Kept, or the next turn could never be answered as a follow-up to a contact-closed conversation.
  contact_closed: z.boolean().optional(),
  // The language quiet-window messages are filed in, since they are not classified.
  language: z.enum(['id', 'en', 'zh']).optional(),
});

export const PlaygroundSessionSchema = z.object({
  status: z.enum([SESSION_STATUS.active, SESSION_STATUS.intake, SESSION_STATUS.handedOver, SESSION_STATUS.contactSent, SESSION_STATUS.closed]),
  intake: IntakeStateSchema.nullable().default(null),
  matter: MatterSchema.nullable().default(null),
  last_message_at: z.string().datetime({ offset: true }).nullable().default(null),
});

export type PlaygroundSession = z.infer<typeof PlaygroundSessionSchema>;

/** The id every simulated conversation carries, so a log line says plainly where it came from. */
export const PLAYGROUND_CONVERSATION_ID = 'playground-simulation';

/** Shapes a validated request session into what the orchestrator expects to be handed. */
export function toSessionSnapshot(session: PlaygroundSession | null): SessionSnapshot | null {
  if (!session) return null;
  return {
    conversation_id: PLAYGROUND_CONVERSATION_ID,
    status: session.status,
    intake: session.intake as SessionSnapshot['intake'],
    matter: session.matter as SessionSnapshot['matter'],
    last_message_at: session.last_message_at,
  };
}

/**
 * The session the next turn should start from.
 *
 * Delivery is assumed to have succeeded, because the playground never sends anything — and that is
 * the honest simulation: a preview should show what happens when the message gets through, not
 * rehearse gateway failures. Everything else defers to `planSessionAdvance`, the same function the
 * channel layer uses, so the two cannot disagree about what a turn does to a conversation.
 */
export function advancePlaygroundSession(
  current: PlaygroundSession | null,
  conversation: ConversationPlan,
  result: ProcessResult,
  now = new Date(),
): PlaygroundSession {
  const base: PlaygroundSession = current ?? {
    status: SESSION_STATUS.active, intake: null, matter: null, last_message_at: null,
  };
  const stamped = { ...base, last_message_at: now.toISOString() };

  const advance = planSessionAdvance({
    mode: conversation.mode,
    intake_state: conversation.intake_state ?? null,
    summary: conversation.summary ?? null,
    category: result.classification.category,
    routing_key: result.route.routing_key ?? null,
    // No id: nothing in a simulation may resolve to a real PIC row later.
    pic: { pic_id: null, pic_name: result.route.pic?.name ?? null },
    contact_sent: result.plan.auto_reply.send && result.plan.auto_reply.includes_pic_contact,
    language: result.classification.language,
    now,
  });

  if (advance.kind === 'unchanged') return stamped;
  if (advance.kind === 'intake') {
    return { ...stamped, status: SESSION_STATUS.intake, intake: advance.intake as PlaygroundSession['intake'] };
  }
  return {
    ...stamped,
    status: handoverStatus(advance.close) as PlaygroundSession['status'],
    intake: advance.intake as PlaygroundSession['intake'],
    matter: { ...advance.matter, pic_id: null } as PlaygroundSession['matter'],
  };
}

/**
 * The transcript the classifier reads, in the same shape the real pipeline builds.
 *
 * `formatHistory` composes this from database rows; here the rows do not exist, so the turns are
 * formatted identically from what the browser is holding. Getting the prefix wrong would quietly
 * change how a follow-up is classified, which is the one thing this screen exists to show.
 */
export function formatPlaygroundHistory(turns: Array<{ role: 'customer' | 'assistant'; text: string }>): string[] {
  return turns
    .slice(-HISTORY_TURNS)
    .map((turn) => {
      const text = turn.text.replace(/\s+/g, ' ').trim();
      const clipped = text.length > MAX_HISTORY_TURN_CHARS ? `${text.slice(0, MAX_HISTORY_TURN_CHARS - 1)}…` : text;
      return clipped ? `${turn.role === 'assistant' ? 'Assistant' : 'Customer'}: ${clipped}` : '';
    })
    .filter(Boolean);
}
