import type { MessageCategory } from '@integra/shared';
import { instant } from '../intake/conversation-session.service';
import { isMisconductDesk } from '../orchestrator/misconduct-report';

/**
 * What a new conversation knows about the customer's last one (2026-12-22, Phase 2 item 16).
 *
 * Customers often answer a day or a week later. The classifier only sees messages from the last 24
 * hours, so "bagaimana kelanjutannya?" used to meet an assistant that had never heard of them. The
 * last closed conversation's category, desk, PIC and collected details are copied into the new
 * one's conversation_state.carried when it starts.
 *
 * It is background, never an answer: the intake checklist starts empty, because the customer may
 * want something else this time and a salesperson would act on last month's quantity.
 */
export interface CarriedContext {
  conversation_id: string;
  category: MessageCategory;
  routing_key: string | null;
  pic_id: string | null;
  pic_name: string | null;
  /** What the intake collected, by checklist key. */
  fields: Record<string, string>;
  last_message_at: string;
}

/** Decided 2026-12-22: the context of the last conversation is kept for 30 days. */
export const CARRY_DAYS = 30;
const DAY_MS = 86_400_000;
const MAX_VALUE = 300;

/** One closed conversation, as the lookup reads it. */
export interface ClosedConversation {
  id: string;
  last_message_at: string | Date | null;
  /** The conversation's one category (conversation-category.sql.ts), manual labels included. */
  category: string | null;
  matter: { category?: string; routing_key?: string | null; pic_id?: string | null; pic_name?: string | null } | null;
  fields: Record<string, string> | null;
  /** Whose checklist those answers belong to; absent means SALES. */
  fields_category?: string | null;
  /** Any message in it was a report of misconduct. */
  confidential: boolean;
}

/**
 * The context a new conversation starts with: the newest closed conversation of the last 30 days
 * that had a subject. One that ended as OTHERS taught nobody anything and is passed over. A
 * confidential one ends the search: nothing from it may be quoted to another desk, and
 * what came before it is no longer the customer's last subject.
 */
export function carriedContext(closed: readonly ClosedConversation[], now: Date): CarriedContext | null {
  const newestFirst = [...closed].sort((a, b) => (instant(b.last_message_at) ?? 0) - (instant(a.last_message_at) ?? 0));
  for (const conversation of newestFirst) {
    const last = instant(conversation.last_message_at);
    if (last === null || last < now.getTime() - CARRY_DAYS * DAY_MS) return null;
    if (conversation.confidential || isMisconductDesk(conversation.matter?.routing_key)) return null;
    if (!conversation.category || conversation.category === 'OTHERS') continue;
    // A person relabelled it since: the desk and the PIC belong to the label they corrected.
    const matter = conversation.matter?.category === conversation.category ? conversation.matter : null;
    const fields = Object.fromEntries(Object.entries(conversation.fields ?? {})
      .map(([key, value]) => [key, String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_VALUE)] as const)
      .filter(([, value]) => value));
    return {
      conversation_id: conversation.id,
      category: conversation.category,
      routing_key: matter?.routing_key ?? null,
      pic_id: matter?.pic_id ?? null,
      pic_name: matter?.pic_name ?? null,
      fields: conversation.category === (conversation.fields_category ?? 'SALES') ? fields : {},
      last_message_at: new Date(last).toISOString(),
    };
  }
  return null;
}

/** The context as the model reads it. No PIC name: a reply may never contain one. */
export function carriedBackground(carried: CarriedContext | null | undefined, label: (key: string) => string): string | null {
  if (!carried) return null;
  const details = Object.entries(carried.fields).map(([key, value]) => `${label(key)}: ${value}`);
  return [
    `Last conversation: ${carried.last_message_at.slice(0, 10)}, category ${carried.category}`,
    ...(details.length ? [`Details given then: ${details.join('; ')}`] : []),
  ].join('\n');
}

/** The line a PIC reads under the forward's summary. Indonesian, like the rest of that email. */
export function carriedNote(carried: CarriedContext | null | undefined, label: (key: string) => string): string | null {
  if (!carried) return null;
  const details = Object.entries(carried.fields).map(([key, value]) => `${label(key)}: ${value}`);
  return `Percakapan sebelumnya (${carried.last_message_at.slice(0, 10)}, ${carried.category}${carried.pic_name ? `, PIC ${carried.pic_name}` : ''})`
    + `${details.length ? `: ${details.join('; ')}. Belum dikonfirmasi ulang oleh pelanggan.` : '.'}`;
}

/** A forward's summary with that line under it, only when the forward is about the same category. */
export function withCarriedNote(
  summary: string | null, carried: CarriedContext | null | undefined, category: string, label: (key: string) => string,
): string | null {
  const note = carried?.category === category ? carriedNote(carried, label) : null;
  return [summary, note].filter(Boolean).join('\n') || null;
}

/**
 * Whether the customer goes back to the PIC they dealt with last time: the same category, and
 * either the same desk or no particular one.
 */
export function returnsToDesk(
  carried: CarriedContext | null | undefined, route: { category: string; routing_key: string; misconduct?: boolean },
): boolean {
  if (!carried?.pic_id || route.misconduct || carried.category !== route.category) return false;
  return route.routing_key === carried.routing_key || route.routing_key === route.category;
}
