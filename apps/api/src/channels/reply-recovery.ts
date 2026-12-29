import { SESSION_STATUS } from '../intake/conversation-session.service';
import { SILENT_OTHERS_REASONS } from '../rules/rule-policy.schema';
import type { ConversationMode } from './conversation-rules';

/**
 * Replies the gateway would not take (docs/AI-QUALITY-PLAN.md, step 1). The queue retries a message
 * for seconds; an outage lasts days. The turn is kept with the message, and the sweep decides here
 * what becomes of it.
 */
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** The queue's own retries come first. */
export const RECOVERY_GRACE_MS = 2 * MINUTE_MS;
/** Past this an answer would arrive out of the blue: a person writes to the customer instead. */
export const RECOVERY_RESEND_HOURS = 12;
/** Neither sent nor handed over by then (email switched off): it stops trying, and says so. */
export const RECOVERY_GIVE_UP_HOURS = 72;
/** A newer message still in the queue speaks for the customer; this long, it is not coming. */
export const RECOVERY_NEWER_MINUTES = 15;
/** After this many failures in a row the gateway is down, and the rest wait for the next run. */
export const RECOVERY_FAILURES_IN_A_ROW = 3;

export type RecoveryStep = 'wait' | 'drop' | 'resend' | 'hand_over' | 'give_up';

export function recoveryStep(input: {
  status: string;
  mode: ConversationMode | undefined;
  others_reason: string | null;
  /** A later message with something to say was already processed. */
  superseded: boolean;
  /** A later message is still in the queue. */
  waiting: boolean;
  /** An earlier turn of the same conversation is waiting too. */
  earlier_pending: boolean;
  pending_since: Date;
  now: Date;
}): RecoveryStep {
  if (input.superseded || input.status === SESSION_STATUS.closed || input.status === SESSION_STATUS.takenOver) return 'drop';
  const silent = isSilent(input.others_reason);
  // "Halo?" after an unanswered question: the question is the one to answer.
  if (silent && input.earlier_pending) return 'drop';
  // A PIC has the enquiry by now, so the assistant asks nothing more.
  if (input.mode === 'intake_ask' && input.status !== SESSION_STATUS.active && input.status !== SESSION_STATUS.intake) return 'drop';
  if (input.waiting) return 'wait';
  const hours = (input.now.getTime() - input.pending_since.getTime()) / HOUR_MS;
  if (hours < RECOVERY_RESEND_HOURS) return 'resend';
  if (silent) return 'drop';
  return hours < RECOVERY_GIVE_UP_HOURS ? 'hand_over' : 'give_up';
}

export function isSilent(reason: string | null | undefined): boolean {
  return (SILENT_OTHERS_REASONS as readonly string[]).includes(reason ?? '');
}

/** An intake whose question goes out late: its clocks start when the customer can answer. */
export function resumedIntake<T extends { started_at: string; updated_at: string }>(state: T, now: Date): T {
  const late = Math.max(0, now.getTime() - new Date(state.updated_at).getTime());
  return { ...state, started_at: new Date(new Date(state.started_at).getTime() + late).toISOString(), updated_at: now.toISOString() };
}

const LATER = '(lm.created_at, lm.id) > (m.created_at, m.id)';
const SILENT = `('${SILENT_OTHERS_REASONS.join("','")}')`;

export const PENDING_TURNS_SQL = `
  SELECT mc.inbound_message_id, mc.conversation_id, mc.pending_turn, mc.pending_since, mc.others_reason, mc.category,
         c.status, m.channel, p.name AS pic_name,
         EXISTS (SELECT 1 FROM message_categorizations l JOIN conversation_messages lm ON lm.id = l.inbound_message_id
           WHERE l.conversation_id = mc.conversation_id AND ${LATER} AND COALESCE(l.others_reason, '') NOT IN ${SILENT}) AS superseded,
         EXISTS (SELECT 1 FROM conversation_messages lm
           WHERE lm.conversation_id = mc.conversation_id AND lm.direction = 'INBOUND' AND lm.processed_in_message_id IS NULL AND ${LATER}
             AND lm.created_at > now() - make_interval(mins => ${RECOVERY_NEWER_MINUTES})) AS waiting,
         EXISTS (SELECT 1 FROM message_categorizations e JOIN conversation_messages em ON em.id = e.inbound_message_id
           WHERE e.conversation_id = mc.conversation_id AND e.pending_turn IS NOT NULL
             AND (em.created_at, em.id) < (m.created_at, m.id)) AS earlier_pending
  FROM message_categorizations mc
  JOIN conversation_messages m ON m.id = mc.inbound_message_id
  JOIN conversations c ON c.id = mc.conversation_id
  LEFT JOIN pic_contacts p ON p.id = mc.pic_id
  WHERE mc.pending_turn IS NOT NULL AND mc.pending_tried_at < now() - make_interval(secs => ${RECOVERY_GRACE_MS / 1000})
  ORDER BY mc.pending_tried_at ASC
  LIMIT $1`;

/**
 * Conversations whose only answer was a question the customer never replied to, about a message
 * nobody could place: nobody at Integra has seen them. Two days back at most, so switching this on
 * does not send the General PIC the whole history.
 */
export const UNANSWERED_UNCLEAR_SQL = `
  SELECT c.id FROM conversations c
  JOIN LATERAL (
    SELECT mc.others_reason, mc.category, mc.forward_status, mc.pending_turn FROM message_categorizations mc
    JOIN conversation_messages m ON m.id = mc.inbound_message_id
    WHERE mc.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1
  ) newest ON true
  WHERE c.status = 'AI_ACTIVE' AND ($2::boolean OR c.channel <> 'email')
    AND newest.category = 'OTHERS' AND newest.others_reason = 'unclear' AND newest.forward_status = 'WITHHELD' AND newest.pending_turn IS NULL
    -- A person held it and gave it back: they have seen everything up to then.
    AND COALESCE((c.conversation_state->'released'->>'at')::timestamptz < c.last_message_at, true)
    AND c.last_message_at < now() - make_interval(secs => $1::numeric * 3600)
    AND c.last_message_at > now() - make_interval(secs => ($1::numeric + 48) * 3600)
  ORDER BY c.last_message_at ASC LIMIT 50`;

/**
 * A conversation whose customer got no answer and which no PIC was sent: the list a person works
 * through after an outage. Closing the conversation, or taking it over, takes it off the list.
 */
export const notAnsweredSql = (alias: string) => `(
  ${alias}.status NOT IN ('CLOSED', 'TAKEN_OVER') AND ${alias}.resolved_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM message_categorizations f WHERE f.conversation_id = ${alias}.id AND f.forward_status = 'SENT')
  AND EXISTS (SELECT 1 FROM message_categorizations u WHERE u.conversation_id = ${alias}.id AND u.auto_reply_status = 'FAILED'
    AND COALESCE((${alias}.conversation_state->'released'->>'at')::timestamptz < u.classified_at, true)
    AND NOT EXISTS (SELECT 1 FROM message_categorizations a WHERE a.conversation_id = ${alias}.id AND a.auto_replied_at > u.classified_at)))`;

/** What the PIC reads above a customer whose answer never arrived. In Indonesian, like the rest of the email. */
export const UNDELIVERED_NOTE = 'Balasan otomatis kami TIDAK sampai ke pelanggan karena gangguan pengiriman. Pelanggan belum menerima jawaban apa pun, mohon hubungi langsung.';
export const unansweredNote = (hours: number) => `Diteruskan otomatis: kami bertanya apa kebutuhannya, dan pelanggan tidak menjawab selama ${hours} jam. Mohon dicek.`;
