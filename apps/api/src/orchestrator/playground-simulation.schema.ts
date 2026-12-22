import { z } from 'zod';
import { CategorySchema } from '../rules/rule-policy.schema';
import { uuidOrNull } from '../channels/conversation-rules';
import { SESSION_STATUS } from '../intake/conversation-session.service';
import { IntakeStateSchema } from './playground.session';

/**
 * The playground's simulated WhatsApp customers, as the browser stores them and sends them back.
 *
 * The server keeps nothing: every simulation request carries the one contact it acts on, with all
 * of its conversations, and the response carries that contact back changed. Because it arrives
 * from a browser (and from localStorage, which anyone can edit) it is validated like any other
 * input, and bounded, so a doctored snapshot can neither reach the pipeline malformed nor make the
 * server walk an enormous history. Unknown keys are dropped.
 *
 * The express body limit (100 kB) is the outer bound; these keep a valid snapshot well inside it
 * and give a clear error before it gets there.
 */
export const SIM_LIMITS = {
  conversations: 30,
  messages_per_conversation: 150,
  messages_total: 300,
  text: 4096,
} as const;

const iso = z.string().datetime({ offset: true });
const id = z.string().uuid();
const short = (max: number) => z.string().max(max);

export const SIM_STATUSES = [
  SESSION_STATUS.active, SESSION_STATUS.intake, SESSION_STATUS.handedOver,
  SESSION_STATUS.contactSent, SESSION_STATUS.takenOver, SESSION_STATUS.closed,
] as const;

const DELIVERY_STATUSES = ['PENDING', 'SENT', 'FAILED', 'SKIPPED', 'UNROUTED', 'WITHHELD'] as const;
const MODES = ['single_shot', 'intake_ask', 'handover', 'relay', 'redirect', 'taken_over'] as const;

/**
 * What the server recorded for one processed burst, kept on its anchor message: the
 * message_categorizations row of the real path, plus what was planned and why. "SENT" means the
 * step would have gone out; nothing did.
 */
export const SimResultSchema = z.object({
  classified_at: iso,
  category: CategorySchema,
  confidence: z.enum(['high', 'medium', 'low']),
  language: z.enum(['id', 'en', 'zh']),
  has_cv: z.boolean(),
  needs_manual_review: z.boolean(),
  summary: short(2000),
  others_reason: short(60).nullable().default(null),
  flags: z.array(short(60)).max(10).default([]),
  is_complaint: z.boolean().default(false),
  product_category: short(120).nullable().default(null),
  routing_key: short(120),
  product_fallback_reason: short(120).nullable().default(null),
  special_action: short(120).nullable().default(null),
  label_source: z.enum(['classifier', 'conversation']),
  mode: z.enum(MODES),
  new_matter: z.boolean(),
  handover_reason: short(60).nullable().default(null),
  /** Where the conversation went after this turn (turnSession's state). */
  session_state: short(40),
  /** The PIC named on the record: who got the forward, or who was planned. Null while held by a person. */
  pic_name: short(200).nullable().default(null),
  auto_reply: z.object({
    status: z.enum(DELIVERY_STATUSES),
    reason: short(120).nullable().default(null),
    generated: z.boolean().default(false),
  }),
  forward: z.object({
    status: z.enum(DELIVERY_STATUSES),
    reason: short(120).nullable().default(null),
    pic_name: short(200).nullable().default(null),
    pic_email: short(320).nullable().default(null),
    summary: short(4000).nullable().default(null),
    error: short(400).nullable().default(null),
  }),
  /** A person would be alerted to this conversation: the ConversationAlertReason. Null when none is due. */
  alert: short(60).nullable().default(null),
  /** How many bubbles this burst merged. */
  merged: z.number().int().min(1).max(20),
  validation_errors: z.array(short(80)).max(10).default([]),
  model: short(120).nullable().default(null),
  latency_ms: z.number().int().min(0).max(3_600_000).nullable().default(null),
  knowledge_hits: z.number().int().min(0).max(100).nullable().default(null),
  /**
   * Approved corrections the classifier was shown as examples (2026-11-04), as the pipeline saves
   * them with the message. Defaults to none, so a snapshot from before it existed still parses.
   */
  labelled_examples: z.array(z.object({ id: z.string().uuid(), similarity: z.number().min(-1).max(1) }).strict()).max(10).default([]),
});

/** Things that happen to a conversation without a message: drawn as small centred lines in the thread. */
export const SIM_EVENT_CODES = [
  'intake_handed_over', 'intake_not_forwarded', 'handover_skipped', 'closed', 'moved_in', 'moved_out', 'taken_over', 'unanswered_forwarded',
] as const;

export const SimEventSchema = z.object({
  code: z.enum(SIM_EVENT_CODES),
  reason: short(60).nullable().default(null),
  status: z.enum(DELIVERY_STATUSES).nullable().default(null),
  pic_name: short(200).nullable().default(null),
  pic_email: short(320).nullable().default(null),
  conversation_id: id.nullable().default(null),
  by: short(200).nullable().default(null),
});

export const SimMessageSchema = z.object({
  id,
  at: iso,
  /**
   * customer: an inbound bubble · assistant: the auto-reply · agent: an admin's reply while taken
   * over · handover_line: the sweeper's "a person has it" line · event: see SimEventSchema.
   * Only customer, assistant and agent are conversation messages in the real path, so only they
   * reach the classifier's history.
   */
  kind: z.enum(['customer', 'assistant', 'agent', 'handover_line', 'event']),
  text: short(SIM_LIMITS.text).default(''),
  /** customer: the anchor whose run covered this bubble (processed_in_message_id); null while waiting. */
  processed_in: id.nullable().default(null),
  /** assistant / handover_line: the customer message it answers. */
  reply_to: id.nullable().default(null),
  result: SimResultSchema.nullable().default(null),
  author: short(200).nullable().default(null),
  event: SimEventSchema.nullable().default(null),
});

const MatterSchema = z.object({
  category: CategorySchema,
  routing_key: z.string().min(1).max(120),
  // Only a database id names a PIC, exactly as the real path stores it.
  pic_id: short(120).nullable().default(null).transform((value) => uuidOrNull(value)),
  pic_name: short(200).nullable().default(null),
  handed_over_at: iso,
  contact_closed: z.boolean().optional(),
  language: z.enum(['id', 'en', 'zh']).optional(),
});

const TakeoverSchema = z.object({
  by_admin_id: short(120),
  by_email: short(320),
  by_name: short(200),
  at: iso,
});

/** conversation_state.refined: the OTHERS conversation a customer message clarified (2026-10-30). */
const RefinedSchema = z.object({
  from: CategorySchema,
  others_reason: short(60).nullable().default(null),
  to: CategorySchema,
  inbound_message_id: id,
  at: iso,
});

/** conversation_state.escalated: handed to the General PIC after its clarifying questions (2026-10-30). */
const EscalatedSchema = z.object({
  reason: z.literal('unclear_escalated'),
  asked: z.number().int().min(0).max(20),
  inbound_message_id: id,
  at: iso,
});

/** conversation_state.carried: what the contact's last conversation was about (2026-12-22). */
const CarriedSchema = z.object({
  conversation_id: id,
  category: CategorySchema,
  routing_key: short(120).nullable().default(null),
  pic_id: short(120).nullable().default(null).transform((value) => uuidOrNull(value)),
  pic_name: short(200).nullable().default(null),
  fields: z.record(short(60), short(300)).refine((fields) => Object.keys(fields).length <= 20, 'Too many intake fields').default({}),
  last_message_at: iso,
});

export const SimConversationSchema = z.object({
  id,
  status: z.enum(SIM_STATUSES),
  started_at: iso,
  last_message_at: iso.nullable().default(null),
  summary: short(4000).nullable().default(null),
  intake: IntakeStateSchema.refine((intake) => Object.keys(intake.fields).length <= 20, 'Too many intake fields').nullable().default(null),
  matter: MatterSchema.nullable().default(null),
  takeover: TakeoverSchema.nullable().default(null),
  refined: RefinedSchema.nullable().default(null),
  escalated: EscalatedSchema.nullable().default(null),
  carried: CarriedSchema.nullable().default(null),
  messages: z.array(SimMessageSchema).max(SIM_LIMITS.messages_per_conversation),
});

export const SimContactSchema = z.object({
  id,
  name: z.string().trim().min(1).max(80),
  number: z.string().regex(/^\d{6,20}$/, 'Use digits only, 6 to 20 of them'),
  conversations: z.array(SimConversationSchema).max(SIM_LIMITS.conversations),
}).refine(
  (contact) => contact.conversations.reduce((total, conversation) => total + conversation.messages.length, 0) <= SIM_LIMITS.messages_total,
  `A simulated contact holds at most ${SIM_LIMITS.messages_total} messages. Add a new contact to continue.`,
);

export type SimResult = z.infer<typeof SimResultSchema>;
export type SimEvent = z.infer<typeof SimEventSchema>;
export type SimMessage = z.infer<typeof SimMessageSchema>;
export type SimConversation = z.infer<typeof SimConversationSchema>;
export type SimContact = z.infer<typeof SimContactSchema>;

/** Where the simulated sweeper has run up to; it catches up to `now` before anything else happens. */
const sweptUntil = iso.nullable().default(null);

export const SimInboundSchema = z.object({
  contact: SimContactSchema,
  text: z.string().trim().min(1, 'Write a message first').max(SIM_LIMITS.text),
  at: iso,
  swept_until: sweptUntil,
});

export const SimProcessSchema = z.object({
  contact: SimContactSchema,
  conversation_id: id,
  /** The newest waiting bubble: it speaks for the burst. */
  message_id: id,
  now: iso,
  swept_until: sweptUntil,
});

export const SimSweepSchema = z.object({
  contact: SimContactSchema,
  /** Where the last sweep stopped; null runs every event due up to `to`. */
  from: iso.nullable().default(null),
  to: iso,
});

export const SimActionSchema = z.object({
  contact: SimContactSchema,
  conversation_id: id,
  now: iso,
  swept_until: sweptUntil,
});

export const SimAgentReplySchema = SimActionSchema.extend({
  text: z.string().trim().min(1, 'Write a reply first').max(SIM_LIMITS.text),
});
