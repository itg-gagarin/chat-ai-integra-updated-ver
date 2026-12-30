/**
 * Human take over (2026-10-23): the decisions behind the Take over button and the reply composer,
 * kept free of React so they can be tested under Node (takeover.test.ts).
 */
import { latestDelivery, type ThreadDelivery, type ThreadMessage } from '../conversation-thread.ts';
import { t } from '../../i18n/t.ts';

/** Every signed-in role but VIEWER. Mirrors CONVERSATION_ACTION_ROLES in the API. */
export const CONVERSATION_ACTION_ROLES = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST'] as const;

/** Whether this role may take over, reply to and close conversations. */
export function canActOnConversations(role: string | null | undefined): boolean {
  return (CONVERSATION_ACTION_ROLES as ReadonlyArray<string>).includes(role ?? '');
}

/** The statuses a conversation can be taken over from. Mirrors TAKEOVER_FROM_STATUSES in the API. */
export const TAKEOVER_FROM = ['AI_ACTIVE', 'INTAKE', 'HANDED_OVER', 'CONTACT_SENT'] as const;

export function canTakeOver(status: string | null | undefined): boolean {
  return (TAKEOVER_FROM as ReadonlyArray<string>).includes(status ?? '');
}

/** WhatsApp's own limit, and the API's. */
export const REPLY_MAX_LENGTH = 4096;

/** What is wrong with a reply before it is sent, or null when it can go. */
export function replyProblem(text: string): string | null {
  const length = text.trim().length;
  if (length === 0) return t('Write a reply first.');
  if (length > REPLY_MAX_LENGTH) return t('Replies are limited to {0} characters. This one has {1}.', REPLY_MAX_LENGTH.toLocaleString(), length.toLocaleString());
  return null;
}

/**
 * Enter sends, Shift+Enter starts a new line. An IME composition (Chinese, Japanese input) uses
 * Enter to pick a word, so it never sends. An email is written in paragraphs: there Enter is a new
 * line and Ctrl+Enter (Cmd+Enter) sends, as in Gmail.
 */
export function composerKeyAction(event: { key: string; shiftKey: boolean; isComposing?: boolean; modifier?: boolean }, email = false): 'send' | 'newline' | null {
  if (event.key !== 'Enter' || event.isComposing) return null;
  if (email) return event.modifier ? 'send' : 'newline';
  return event.shiftKey ? 'newline' : 'send';
}

const DAY_MS = 24 * 3_600_000;

/**
 * WhatsApp lets a business write freely only within 24 hours of the customer's last message. The
 * API still tries (the gateway decides); the dashboard warns first. True when that window has
 * passed, or when the customer never wrote at all.
 */
export function outsideReplyWindow(lastCustomerMessageAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!lastCustomerMessageAt) return true;
  const at = new Date(lastCustomerMessageAt).getTime();
  if (!Number.isFinite(at)) return true;
  return now.getTime() - at > DAY_MS;
}

/** The API's 409 for a reply from a development server to a number not on the testing-mode list. */
export const DEVELOPMENT_GUARD_MESSAGE = t('Replies from a development server only go to testing-mode numbers');

export function isDevelopmentGuardError(message: string | null | undefined): boolean {
  return Boolean(message && message.includes(DEVELOPMENT_GUARD_MESSAGE));
}

/** Where a stored dashboard reply stands, from its AGENT_REPLY delivery attempt. */
export type AgentReplyState = 'sending' | 'sent' | 'delivered' | 'read' | 'failed';

export function agentReplyState(deliveries: ThreadDelivery[]): { state: AgentReplyState; delivery: ThreadDelivery | undefined } {
  const delivery = latestDelivery(deliveries, ['AGENT_REPLY']);
  // Stored but never attempted: the send was interrupted, so it is offered for a retry.
  if (!delivery) return { state: 'failed', delivery };
  switch (delivery.status) {
    case 'PENDING': return { state: 'sending', delivery };
    case 'SENT': return { state: 'sent', delivery };
    case 'DELIVERED': return { state: 'delivered', delivery };
    case 'READ': return { state: 'read', delivery };
    default: return { state: 'failed', delivery };
  }
}

export const AGENT_REPLY_LABEL: Record<AgentReplyState, string> = {
  sending: t('Sending…'), sent: t('Sent'), delivered: t('Delivered'), read: t('Read'), failed: t('Failed'),
};

/** "Sari (agent)". The name comes from the admin account; the email stands in when it has none. */
export function agentByline(author: ThreadMessage['author']): string {
  // The gateway says how it was sent, never who sent it.
  if (author?.via === 'whatsapp') return t('Staff, from WhatsApp');
  if (author?.via === 'api') return t('Sent by another system');
  const name = author?.name?.trim() || author?.email?.trim() || t('Admin');
  return t('{0} (agent)', name);
}

/**
 * A v4 uuid for one reply, made once and reused on every retry of it. `crypto.randomUUID` exists
 * only in secure contexts, and the dashboard may be served over plain http on a LAN address, so
 * this builds one from `getRandomValues`, which is available everywhere.
 */
export function newClientMessageId(random: (bytes: Uint8Array) => Uint8Array = (bytes) => globalThis.crypto.getRandomValues(bytes)): string {
  const bytes = random(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A reply on its way out, shown at the bottom of the thread until the thread itself has it. */
export type PendingReply = {
  client_message_id: string;
  text: string;
  status: 'sending' | 'failed';
  error: string | null;
};

/**
 * Pending replies that the refetched thread does not hold yet. Once the stored message appears
 * there (sent or failed), the thread is the record and the local copy goes.
 */
export function unsettledReplies(pending: ReadonlyArray<PendingReply>, messages: ReadonlyArray<Pick<ThreadMessage, 'client_message_id'>>): PendingReply[] {
  const stored = new Set(messages.map((message) => message.client_message_id).filter((id): id is string => Boolean(id)));
  return pending.filter((reply) => !stored.has(reply.client_message_id));
}

/**
 * What to do with a reply the API refused. A 4xx was refused before anything was stored, so the
 * text goes back into the composer; anything else may have been stored (or even sent), so the
 * bubble stays, marked failed, for a retry with the same id, which cannot send twice.
 */
export function failedReplyHandling(status: number | null): 'restore_text' | 'keep_for_retry' {
  return status !== null && status >= 400 && status < 500 ? 'restore_text' : 'keep_for_retry';
}
