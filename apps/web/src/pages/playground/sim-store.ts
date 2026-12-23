/**
 * The Playground's WhatsApp simulation as the browser keeps it (2026-10-28): simulated contacts,
 * their conversations, the per-contact clock, and the bubble-merge schedule. Free of React so it
 * runs under Node (sim-store.test.ts).
 *
 * The browser only stores. Every decision — which conversation a message joins, which bubbles
 * merge, what the assistant answers, what the sweeper does when time passes — is made by the API's
 * /playground/simulate/* endpoints, which run the WhatsApp path's own rules over the contact sent
 * with each request and return it changed. Nothing in the simulation is written to the server.
 */

import { formatClock, formatDate, formatDateTime } from '../../ui/format.ts';
import { t } from '../../i18n/t.ts';

/** Bumped whenever the stored shape changes; an older or newer store is set aside, not misread. */
export const STORAGE_KEY = 'integra_playground_v1';
export const SCHEMA_VERSION = 1;

/** localStorage holds about 5 MB per origin; the playground keeps well under it. */
export const MAX_STORE_BYTES = 4_000_000;
/** The API reads at most 100 kB per request; one contact's snapshot must fit with room to spare. */
export const MAX_REQUEST_BYTES = 95_000;
/** INBOUND_DEBOUNCE_MS's default on the server; the server's own value replaces it once loaded. */
export const DEFAULT_DEBOUNCE_MS = 25_000;
/** The merge delays offered: the real one, and shorter ones for testing quickly. */
export const DEBOUNCE_CHOICES = [25_000, 10_000, 3_000] as const;
export const MAX_CONTACTS = 20;
/** Placeholder numbers only: 628000000 plus three digits, never a real customer's number. */
export const PLACEHOLDER_PREFIX = '628000000';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type SimStatus = 'AI_ACTIVE' | 'INTAKE' | 'HANDED_OVER' | 'CONTACT_SENT' | 'TAKEN_OVER' | 'CLOSED';
export type DeliveryStatus = 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED' | 'UNROUTED' | 'WITHHELD';

/** Mirrors SimResultSchema in the API: the categorization of one processed burst, on its anchor. */
export type SimResult = {
  classified_at: string; category: string; confidence: string; language: string; has_cv: boolean; needs_manual_review: boolean;
  summary: string; others_reason: string | null; flags: string[]; is_complaint: boolean; product_category: string | null;
  routing_key: string; product_fallback_reason: string | null; special_action: string | null;
  label_source: 'classifier' | 'conversation';
  mode: 'single_shot' | 'intake_ask' | 'handover' | 'relay' | 'redirect' | 'taken_over';
  new_matter: boolean; handover_reason: string | null; session_state: string; pic_name: string | null;
  auto_reply: { status: DeliveryStatus; reason: string | null; generated: boolean };
  forward: { status: DeliveryStatus; reason: string | null; pic_name: string | null; pic_email: string | null; summary: string | null; error: string | null };
  /** Why a person would be alerted; absent in a snapshot from before alerts existed. */
  alert?: string | null;
  merged: number; validation_errors: string[]; model: string | null; latency_ms: number | null; knowledge_hits: number | null;
  /** Approved corrections the classifier was shown as examples; absent in a snapshot from before they existed. */
  labelled_examples?: Array<{ id: string; similarity: number }>;
};

export type SimEvent = {
  code: 'intake_handed_over' | 'intake_not_forwarded' | 'handover_skipped' | 'closed' | 'moved_in' | 'moved_out' | 'taken_over' | 'unanswered_forwarded';
  reason: string | null; status: DeliveryStatus | null; pic_name: string | null; pic_email: string | null;
  conversation_id: string | null; by: string | null;
};

export type SimMessage = {
  id: string; at: string;
  kind: 'customer' | 'assistant' | 'agent' | 'handover_line' | 'event';
  text: string; processed_in: string | null; reply_to: string | null;
  result: SimResult | null; author: string | null; event: SimEvent | null;
};

export type SimIntake = {
  category?: string;
  scope: 'short' | 'full'; fields: Record<string, string>; asked_turns: number; started_at: string; updated_at: string;
  handover_reason?: string | null; handed_over_at?: string | null; buyer_request?: string | null;
};

export type SimConversation = {
  id: string; status: SimStatus; started_at: string; last_message_at: string | null; summary: string | null;
  intake: SimIntake | null;
  matter: { category: string; routing_key: string; pic_id: string | null; pic_name: string | null; handed_over_at: string; contact_closed?: boolean; language?: string } | null;
  takeover: { by_admin_id: string; by_email: string; by_name: string; at: string } | null;
  /** An OTHERS conversation a customer message clarified: which message, and the categories (2026-10-30). */
  refined?: { from: string; others_reason: string | null; to: string; inbound_message_id: string; at: string } | null;
  /** Handed to the General PIC after its clarifying questions: which message, after how many (2026-10-30). */
  escalated?: { reason: string; asked: number; inbound_message_id: string; at: string } | null;
  /** The last conversation, as background; absent in a snapshot from before it existed (2026-12-22). */
  carried?: { conversation_id: string; category: string; routing_key: string | null; pic_id: string | null; pic_name: string | null; fields: Record<string, string>; last_message_at: string } | null;
  messages: SimMessage[];
};

/** When the quiet window ends: counted from the contact or the last message, whichever is later. */
export function quietUntilOf(conversation: Pick<SimConversation, 'status' | 'matter' | 'last_message_at'>, quietHours: number): string | null {
  if (conversation.status !== 'CONTACT_SENT' || !conversation.matter) return null;
  const from = Math.max(Date.parse(conversation.matter.handed_over_at), conversation.last_message_at ? Date.parse(conversation.last_message_at) : 0);
  return new Date(from + quietHours * HOUR).toISOString();
}

export type SimContact = { id: string; name: string; number: string; conversations: SimConversation[] };

/** One simulated customer and its clock: real time plus whatever "Advance time" added. */
export type ContactEntry = {
  contact: SimContact;
  offset_ms: number;
  /** Simulated time up to which the server's sweeper has run for this contact. */
  swept_until: string | null;
};

export type PlaygroundStore = {
  version: typeof SCHEMA_VERSION;
  /** Null follows the server's INBOUND_DEBOUNCE_MS. */
  debounce_ms: number | null;
  contacts: ContactEntry[];
  selected: { contact_id: string | null; conversation_id: string | null };
};

export function emptyStore(): PlaygroundStore {
  return { version: SCHEMA_VERSION, debounce_ms: null, contacts: [], selected: { contact_id: null, conversation_id: null } };
}

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Reads what localStorage held. Anything unreadable, or written by another schema version, gives
 * an empty playground and says why, rather than half-loading a shape the page does not expect.
 * The server validates every contact again when it is used.
 */
export function parseStore(raw: string | null): { store: PlaygroundStore; problem: string | null } {
  if (!raw) return { store: emptyStore(), problem: null };
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return { store: emptyStore(), problem: t('The saved playground could not be read, so it starts empty.') }; }
  if (!isObject(value) || value.version !== SCHEMA_VERSION) {
    return { store: emptyStore(), problem: t('The saved playground is from another version, so it starts empty.') };
  }
  const contacts = Array.isArray(value.contacts) ? value.contacts.filter((entry): entry is ContactEntry =>
    isObject(entry) && isObject(entry.contact) && typeof entry.contact.id === 'string' && Array.isArray(entry.contact.conversations)
    && typeof entry.offset_ms === 'number') : [];
  const selected = isObject(value.selected) ? value.selected : {};
  return {
    store: {
      version: SCHEMA_VERSION,
      debounce_ms: typeof value.debounce_ms === 'number' && value.debounce_ms >= 0 ? value.debounce_ms : null,
      contacts,
      selected: {
        contact_id: typeof selected.contact_id === 'string' ? selected.contact_id : null,
        conversation_id: typeof selected.conversation_id === 'string' ? selected.conversation_id : null,
      },
    },
    problem: null,
  };
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Every access in try/catch: storage can be missing, blocked, or full. */
export function loadStore(storage: StorageLike | null | undefined): { store: PlaygroundStore; problem: string | null } {
  try {
    return parseStore(storage?.getItem(STORAGE_KEY) ?? null);
  } catch {
    return { store: emptyStore(), problem: t('Browser storage is not available, so the playground is not kept after a reload.') };
  }
}

export type SaveOutcome = { ok: true } | { ok: false; reason: 'too_large' | 'full' | 'unavailable' };

export function saveStore(storage: StorageLike | null | undefined, store: PlaygroundStore): SaveOutcome {
  const text = JSON.stringify(store);
  if (byteLength(text) > MAX_STORE_BYTES) return { ok: false, reason: 'too_large' };
  if (!storage) return { ok: false, reason: 'unavailable' };
  try {
    storage.setItem(STORAGE_KEY, text);
    return { ok: true };
  } catch (error) {
    const name = (error as { name?: string } | null)?.name ?? '';
    return { ok: false, reason: /quota/i.test(name) ? 'full' : 'unavailable' };
  }
}

export function clearStore(storage: StorageLike | null | undefined): void {
  try { storage?.removeItem(STORAGE_KEY); } catch { /* nothing to clear */ }
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Whether a request carrying this body fits what the API accepts. */
export function requestTooLarge(body: unknown): boolean {
  return byteLength(JSON.stringify(body)) > MAX_REQUEST_BYTES;
}

export function exportJson(store: PlaygroundStore): string {
  return JSON.stringify(store, null, 2);
}

// --- contacts -------------------------------------------------------------------------------------

/** The next unused placeholder number: 628000000101, 628000000102, … */
export function suggestNumber(entries: readonly ContactEntry[]): string {
  const taken = new Set(entries.map((entry) => entry.contact.number));
  for (let n = 101; n < 1000; n += 1) {
    const candidate = `${PLACEHOLDER_PREFIX}${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${PLACEHOLDER_PREFIX}999`;
}

/** What is wrong with a contact's name or number, or null. The same limits the API applies. */
export function contactProblem(input: { name: string; number: string }, entries: readonly ContactEntry[], editingId?: string): { field: 'name' | 'number'; message: string } | null {
  const name = input.name.trim();
  if (!name) return { field: 'name', message: t('Enter a name.') };
  if (name.length > 80) return { field: 'name', message: t('Use at most 80 characters.') };
  if (!/^\d{6,20}$/.test(input.number.trim())) return { field: 'number', message: t('Use digits only, 6 to 20 of them.') };
  if (entries.some((entry) => entry.contact.number === input.number.trim() && entry.contact.id !== editingId)) {
    return { field: 'number', message: t('Another simulated contact already uses this number.') };
  }
  return null;
}

export function addContact(store: PlaygroundStore, input: { id: string; name: string; number: string }): PlaygroundStore {
  const entry: ContactEntry = {
    contact: { id: input.id, name: input.name.trim(), number: input.number.trim(), conversations: [] },
    offset_ms: 0,
    swept_until: null,
  };
  return { ...store, contacts: [...store.contacts, entry], selected: { contact_id: input.id, conversation_id: null } };
}

export function updateContact(store: PlaygroundStore, id: string, input: { name: string; number: string }): PlaygroundStore {
  return mapEntry(store, id, (entry) => ({ ...entry, contact: { ...entry.contact, name: input.name.trim(), number: input.number.trim() } }));
}

export function removeContact(store: PlaygroundStore, id: string): PlaygroundStore {
  const contacts = store.contacts.filter((entry) => entry.contact.id !== id);
  const selected = store.selected.contact_id === id ? { contact_id: contacts[0]?.contact.id ?? null, conversation_id: null } : store.selected;
  return { ...store, contacts, selected };
}

/** Every contact back to an empty chat with its clock at real time; names and numbers stay. */
export function clearChats(store: PlaygroundStore): PlaygroundStore {
  return {
    ...store,
    contacts: store.contacts.map((entry) => ({ contact: { ...entry.contact, conversations: [] }, offset_ms: 0, swept_until: null })),
    selected: { ...store.selected, conversation_id: null },
  };
}

/** The contact as the server returned it. Name and number stay as the browser has them now. */
export function applyServerContact(store: PlaygroundStore, contact: SimContact, sweptUntil: string | null | undefined): PlaygroundStore {
  return mapEntry(store, contact.id, (entry) => ({
    ...entry,
    contact: { ...contact, name: entry.contact.name, number: entry.contact.number },
    swept_until: sweptUntil ?? entry.swept_until,
  }));
}

export function findEntry(store: PlaygroundStore, id: string | null | undefined): ContactEntry | undefined {
  return store.contacts.find((entry) => entry.contact.id === id);
}

function mapEntry(store: PlaygroundStore, id: string, change: (entry: ContactEntry) => ContactEntry): PlaygroundStore {
  return { ...store, contacts: store.contacts.map((entry) => (entry.contact.id === id ? change(entry) : entry)) };
}

export function select(store: PlaygroundStore, contactId: string | null, conversationId: string | null): PlaygroundStore {
  return { ...store, selected: { contact_id: contactId, conversation_id: conversationId } };
}

export function setDebounce(store: PlaygroundStore, ms: number | null): PlaygroundStore {
  return { ...store, debounce_ms: ms };
}

// --- the clock ------------------------------------------------------------------------------------

/** The contact's simulated time: real time plus every advance. */
export function simNow(entry: Pick<ContactEntry, 'offset_ms'>, realNow: number): number {
  return realNow + entry.offset_ms;
}

export function advanceClock(store: PlaygroundStore, id: string, ms: number): PlaygroundStore {
  return mapEntry(store, id, (entry) => ({ ...entry, offset_ms: entry.offset_ms + ms }));
}

export const QUICK_ADVANCES = [
  { label: '+30m', ms: 30 * MINUTE },
  { label: '+2h', ms: 2 * HOUR },
  { label: '+25h', ms: 25 * HOUR },
] as const;

export type DurationUnit = 'minutes' | 'hours' | 'days';
const UNIT_MS: Record<DurationUnit, number> = { minutes: MINUTE, hours: HOUR, days: DAY };
const MAX_ADVANCE_MS = 30 * DAY;

/** A free advance ("90 minutes", "1.5 hours"): milliseconds, or a problem to show. */
export function parseAdvance(amount: string, unit: DurationUnit): { ms: number } | { problem: string } {
  const value = Number(amount.trim().replace(',', '.'));
  if (!amount.trim() || !Number.isFinite(value) || value <= 0) return { problem: t('Enter a number above 0.') };
  const ms = Math.round(value * UNIT_MS[unit]);
  if (ms < MINUTE) return { problem: t('Advance by at least one minute.') };
  if (ms > MAX_ADVANCE_MS) return { problem: t('Advance by at most 30 days at a time.') };
  return { ms };
}

/** "+2h 30m" for a contact clock that is ahead of real time; "" when it is not. */
export function offsetLabel(ms: number): string {
  if (ms < MINUTE) return '';
  const days = Math.floor(ms / DAY);
  const hours = Math.floor((ms % DAY) / HOUR);
  const minutes = Math.floor((ms % HOUR) / MINUTE);
  return `+${[days && `${days}d`, hours && `${hours}h`, minutes && `${minutes}m`].filter(Boolean).join(' ')}`;
}

// --- merging bubbles ------------------------------------------------------------------------------

const byTime = (a: SimMessage, b: SimMessage) => (Date.parse(a.at) - Date.parse(b.at)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** A conversation's messages in the order they happened; same-moment entries keep their stored order. */
export function sortedMessages(conversation: SimConversation): SimMessage[] {
  return conversation.messages.map((message, index) => ({ message, index }))
    .sort((a, b) => (Date.parse(a.message.at) - Date.parse(b.message.at)) || (a.index - b.index))
    .map(({ message }) => message);
}

/**
 * The time on a thread item: the clock alone while the day stays the same as the item before it
 * (or, for the first item, the day the conversation started), date and time once the simulated
 * clock has crossed into another day. Without the date, "15:21" a day later reads as earlier
 * than "21:21" the evening before.
 */
export function messageStamp(at: string, previousAt: string | null | undefined): string {
  return previousAt && formatDate(at) === formatDate(previousAt) ? formatClock(at) : formatDateTime(at);
}

/** Every item's stamp in a sorted thread, keyed by message id. */
export function threadStamps(conversation: SimConversation, messages: readonly SimMessage[] = sortedMessages(conversation)): Map<string, string> {
  const stamps = new Map<string, string>();
  let previous: string | null = conversation.started_at;
  for (const message of messages) {
    stamps.set(message.id, messageStamp(message.at, previous));
    previous = message.at;
  }
  return stamps;
}

export type PendingBurst = {
  conversation_id: string;
  /** The newest waiting bubble: it speaks for the burst, as the newest queued job does. */
  anchor_id: string;
  /** Simulated time at which the merge delay after the newest bubble runs out. */
  due_at: number;
  waiting: number;
};

/**
 * Bubbles waiting to be processed, one burst per conversation. Like the worker's delayed jobs, a
 * burst falls due a merge delay after its newest bubble; every new bubble restarts the wait. Which
 * bubbles actually merge is the server's decision (planBurstClaim), made when the burst is sent.
 */
export function pendingBursts(contact: SimContact, debounceMs: number): PendingBurst[] {
  return contact.conversations.flatMap((conversation) => {
    const waiting = conversation.messages.filter((message) => message.kind === 'customer' && !message.processed_in).sort(byTime);
    const anchor = waiting[waiting.length - 1];
    return anchor ? [{ conversation_id: conversation.id, anchor_id: anchor.id, due_at: Date.parse(anchor.at) + debounceMs, waiting: waiting.length }] : [];
  }).sort((a, b) => a.due_at - b.due_at);
}

/** The bursts whose merge delay has run out at simulated time `now`, oldest first. */
export function dueBursts(contact: SimContact, debounceMs: number, now: number): PendingBurst[] {
  return pendingBursts(contact, debounceMs).filter((burst) => burst.due_at <= now);
}

/** Whole seconds left before a burst is processed, for "Waiting n s to merge…". */
export function secondsLeft(burst: Pick<PendingBurst, 'due_at'>, now: number): number {
  return Math.max(0, Math.ceil((burst.due_at - now) / 1000));
}

// --- reading a contact ------------------------------------------------------------------------------

/** Newest first, as the inbox lists conversations. */
export function sortedConversations(contact: SimContact): SimConversation[] {
  return [...contact.conversations].sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
}

/** The newest customer message the server has classified: what the context panel describes. */
export function newestResult(conversation: SimConversation): SimMessage | undefined {
  return conversation.messages.filter((message) => message.result)
    .sort((a, b) => Date.parse(b.result!.classified_at) - Date.parse(a.result!.classified_at))[0];
}

/** The last thing said in a conversation, for its row in the list. */
export function lastSaid(conversation: SimConversation): SimMessage | undefined {
  return sortedMessages(conversation).filter((message) => message.kind !== 'event' && message.text).pop();
}

/** The category a conversation is about: its matter, else its newest classified message. */
export function conversationCategory(conversation: SimConversation): string | null {
  return conversation.matter?.category ?? newestResult(conversation)?.result?.category ?? null;
}

export function messageCount(contact: SimContact): number {
  return contact.conversations.reduce((total, conversation) => total + conversation.messages.length, 0);
}
