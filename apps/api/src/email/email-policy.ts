import type { ConversationMode, PlannedDelivery } from '../channels/conversation-rules';
import type { EmailFlow } from './email-rules';

/**
 * What the email channel may do (docs/EMAIL-CHANNEL-PLAN.md). Off until a super admin turns it on;
 * then reading only; then live, where each category still has to be switched on by itself.
 */
export const EMAIL_MODES = ['off', 'read_only', 'live'] as const;
export type EmailMode = (typeof EMAIL_MODES)[number];

/** `forward`: PICs get the mail, the sender hears nothing. `reply`: both. Absent: neither. */
export const EMAIL_LEVELS = ['forward', 'reply'] as const;
export type EmailLevel = (typeof EMAIL_LEVELS)[number];

export interface EmailChannelSetting {
  mode: EmailMode;
  /** Null: the connected accounts' own domains. */
  staff_domains: string[] | null;
  categories: Record<string, EmailLevel>;
}

/**
 * What each category may do before anyone has chosen, as the n8n workflow had it: OTHERS and trade
 * mail reach a person and are not answered. The mode is still off until a super admin turns it on.
 */
export const DEFAULT_EMAIL_LEVELS: Readonly<Record<string, EmailLevel>> = {
  SALES: 'reply', SUPPLIER: 'reply', JOB: 'reply', HR: 'reply', INTERNAL_AUDIT: 'reply', EXIM: 'forward', OTHERS: 'forward',
};

/** The last guard against two machines answering each other, whatever the filters missed. */
export const MAX_AUTO_REPLIES_PER_THREAD = 5;
export const MAX_AUTO_REPLIES_PER_SENDER = 10;

export type EmailHeldReason = 'email_off' | 'email_read_only' | 'testing_mode' | 'category_off' | 'reply_off' | 'reply_limit' | 'already_answered' | 'staff_in_thread';

const DOMAIN = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
/** Accepts "@integra.co.id" and "Integra.co.id" for the same domain; null when it is not one. */
export function normalizeDomain(value: string): string | null {
  const domain = value.trim().toLowerCase().replace(/^@/, '').replace(/\.$/, '');
  return DOMAIN.test(domain) ? domain : null;
}

/** Whatever is stored, read safely: anything unknown means off. */
export function parseEmailSetting(value: unknown): EmailChannelSetting {
  const stored = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof EmailChannelSetting, unknown>>;
  const categories: Record<string, EmailLevel> = stored.categories === undefined ? { ...DEFAULT_EMAIL_LEVELS } : {};
  if (stored.categories && typeof stored.categories === 'object') {
    for (const [code, level] of Object.entries(stored.categories)) {
      if (EMAIL_LEVELS.includes(level as EmailLevel)) categories[code] = level as EmailLevel;
    }
  }
  return {
    mode: EMAIL_MODES.includes(stored.mode as EmailMode) ? stored.mode as EmailMode : 'off',
    staff_domains: Array.isArray(stored.staff_domains)
      ? stored.staff_domains.flatMap((entry) => (typeof entry === 'string' && normalizeDomain(entry)) || []) : null,
    categories,
  };
}

/** What may leave for one message of this category right now. */
export interface EmailPermission { forward: boolean; reply: boolean; reason: EmailHeldReason | null }

/** What the thread already holds, for one new message of one category. */
export interface ThreadReplies {
  /** Automatic answers in the thread for this category, whenever they were sent. */
  same_category: number;
  /** Automatic answers in the last 24 hours, in the thread and to this sender in any thread. */
  in_thread: number;
  to_sender: number;
  /** A colleague has written to the customer in this thread. */
  staff: boolean;
}

/** Why a message that could be answered is not, or null when it may be. */
export function replyStop(replies: ThreadReplies, rules: { flow: EmailFlow; max_replies: number; stop_after_staff: boolean }): EmailHeldReason | null {
  if (rules.stop_after_staff && replies.staff) return 'staff_in_thread';
  if (rules.flow === 'once' && replies.same_category >= 1) return 'already_answered';
  if (replies.same_category >= rules.max_replies || replies.in_thread >= MAX_AUTO_REPLIES_PER_THREAD || replies.to_sender >= MAX_AUTO_REPLIES_PER_SENDER) return 'reply_limit';
  return null;
}

export function emailPermission(input: {
  mode: EmailMode; testing: boolean; level: EmailLevel | undefined; stop: EmailHeldReason | null;
}): EmailPermission {
  const none = (reason: EmailHeldReason): EmailPermission => ({ forward: false, reply: false, reason });
  if (input.mode === 'off') return none('email_off');
  if (input.mode === 'read_only') return none('email_read_only');
  // Testing mode lists WhatsApp numbers, so no email sender can be on it: nothing is sent.
  if (input.testing) return none('testing_mode');
  if (!input.level) return none('category_off');
  if (input.level === 'forward') return { forward: true, reply: false, reason: 'reply_off' };
  if (input.stop) return { forward: true, reply: false, reason: input.stop };
  return { forward: true, reply: true, reason: null };
}

/** What was planned but not sent, kept with the message so the dashboard can show it. */
export interface HeldPlan { reason: EmailHeldReason; reply: string | null; forward_to: string | null; at: string }

type Session = { mode?: ConversationMode; summary?: string | null; handover_reason?: string | null };
type Route = { pic?: { id?: string; name?: string } | null } | null | undefined;

/**
 * The plan as far as the permission lets it go.
 *
 * A checklist question that may not be sent would leave the enquiry waiting for an answer nobody
 * was asked for, so with replies off the enquiry goes to the PIC at once instead.
 */
export function permittedPlan<P extends PlannedDelivery, S extends Session>(
  plan: P, session: S, route: Route, permission: EmailPermission, now: Date,
): { plan: P; session: S; held: HeldPlan | null; blocked: boolean } {
  const words = plan.auto_reply?.send ? plan.auto_reply.text ?? null : null;
  const target = route?.pic?.name ?? null;
  if (!permission.forward) {
    return {
      plan: { ...plan, auto_reply: { ...plan.auto_reply, send: false }, forward: { ...plan.forward, send: false } },
      session, blocked: true,
      held: { reason: permission.reason!, reply: words, forward_to: plan.forward?.send ? target ?? 'unrouted' : null, at: now.toISOString() },
    };
  }
  if (permission.reply) return { plan, session, held: null, blocked: false };
  const unasked = session.mode === 'intake_ask';
  return {
    plan: {
      ...plan,
      auto_reply: { ...plan.auto_reply, send: false },
      ...(unasked ? { forward: { send: true, pic_id: route?.pic?.id ?? null, reason: 'email_reply_off', summary: session.summary ?? plan.forward?.summary ?? null } } : {}),
    },
    session: unasked ? { ...session, mode: 'handover' as const } : session,
    held: words ? { reason: permission.reason!, reply: words, forward_to: null, at: now.toISOString() } : null,
    blocked: false,
  };
}
