import { t } from '../i18n/t.ts';
/**
 * Model usage (llm_calls, docs/OBSERVABILITY-PLAN.md): the API's shapes and the plain helpers
 * the Reporting card and the conversation's "Model calls" section share. No React, so it is
 * tested under Node.
 */

/** Totals for a group of calls, as /reporting/model-usage returns them. */
export interface UsageFigures {
  calls: number;
  failed: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  total_tokens: number;
  latency_ms: { p50: number | null; p95: number | null };
}

export interface ModelUsage {
  window_days: number;
  timezone: string;
  totals: UsageFigures;
  daily: Array<{ day: string; calls: number; failed: number; total_tokens: number; by_purpose: Record<string, number> }>;
  by_purpose: Array<UsageFigures & { purpose: string }>;
  by_model: Array<UsageFigures & { model: string | null }>;
  by_source: Array<UsageFigures & { source: string }>;
  /** Who used the playground; no name for a deleted account, '' as id where nobody was recorded. */
  playground_by_user: Array<UsageFigures & { admin_id: string; name: string | null; email: string | null }>;
}

/** What those calls cost in US dollars, from /reporting/ai-cost: our token counts times the server's price list. */
export interface AiCost {
  window_days: number;
  total: number;
  daily: Array<{ day: string; cost: number }>;
  by_purpose: Record<string, number>;
  by_model: Record<string, number>;
  by_source: Record<string, number>;
  playground_by_user: Record<string, number>;
  unpriced_models: string[];
  /** Dollars per million tokens, for the models used in this window. */
  prices: ModelPrice[];
  prices_checked_at: string;
}
export interface ModelPrice { model: string; input: number; output: number; cache_read: number; cache_write_5m: number }

export interface ModelCall {
  id: string;
  created_at: string;
  correlation_id: string | null;
  inbound_message_id: string | null;
  purpose: string;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_input_tokens: number | null;
  cache_creation_input_tokens: number | null;
  latency_ms: number | null;
  status: 'ok' | 'error';
  error: string | null;
}

/** One inbound message's calls, from /observability/conversations/:id/model-calls. */
export interface ModelCallGroup {
  correlation_id: string | null;
  inbound_message_id: string | null;
  started_at: string;
  calls: ModelCall[];
  input_tokens: number;
  output_tokens: number;
  failed: number;
}

export interface ConversationModelCalls {
  groups: ModelCallGroup[];
  totals: { calls: number; failed: number; input_tokens: number; output_tokens: number };
  truncated: boolean;
}

const PURPOSE_LABEL: Record<string, string> = {
  classify_category: t('Category'),
  classify_product: t('Product'),
  intake_extract: t('Intake answers'),
  reply: t('Reply'),
  unclear_reply: t('Clarifying question'),
  rag_contextualize: t('Search rewrite'),
  rag_answer: t('Knowledge answer'),
  knowledge_index: t('Knowledge indexing'),
  knowledge_search: t('Knowledge search'),
  label_example_lookup: t('Labelled example lookup'),
  label_example_index: t('Labelled example indexing'),
  label_evaluation: t('Label evaluation'),
  label_evaluation_lookup: t('Label evaluation lookup'),
  label_suggestion: t('Rule suggestion wording'),
  monthly_review: t('Monthly review'),
  sort_topic: t('Report topic'),
};

/** What the call was for, in words. An unknown code is shown as it came. */
export function purposeLabel(purpose: string): string {
  return PURPOSE_LABEL[purpose] ?? purpose;
}

const SOURCE_LABEL: Record<string, string> = {
  channel: t('Customer messages'),
  playground: t('Playground and rule tests'),
  knowledge: t('Knowledge base'),
  system: t('Background work'),
  unknown: t('Not recorded'),
};

/** Where the call came from, in words. */
export const sourceLabel = (source: string): string => SOURCE_LABEL[source] ?? source;

/** "12,345", "—" for a missing count. */
export function formatTokens(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString() : '—';
}

/** "$12.34", "$0.0042" while a call costs less than a cent, "—" when unknown. */
export function formatUsd(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (value > 0 && value < 0.0001) return '<$0.0001';
  return `$${value > 0 && value < 1 ? value.toFixed(value < 0.01 ? 4 : 3) : value.toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ',')}`;
}

/** A list price: "$4.00", "$0.125". */
export const formatPrice = (value: number) => `$${value.toFixed(Math.max(2, (String(value).split('.')[1] ?? '').length))}`;

/** Chart axis: "950", "12.3k", "4.5M". */
export function compactTokens(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${Math.round(value / 100_000) / 10}M`;
  if (abs >= 1_000) return `${Math.round(value / 100) / 10}k`;
  return String(Math.round(value));
}

/** "850 ms", "1.4 s", "—". */
export function formatLatency(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${Math.round(ms / 100) / 10} s`;
}

/** The chart palette holds five series: the four heaviest purposes, then everything else. */
export const MAX_PURPOSE_SERIES = 4;
export const OTHER_SERIES_KEY = 'other';

/**
 * Tokens per day as chart rows, one series per purpose: the heaviest MAX_PURPOSE_SERIES by name,
 * the rest summed as "Other purposes".
 */
export function dailyTokenSeries(usage: Pick<ModelUsage, 'daily' | 'by_purpose'>) {
  const ranked = [...usage.by_purpose].sort((a, b) => b.total_tokens - a.total_tokens).map((entry) => entry.purpose);
  const named = ranked.slice(0, MAX_PURPOSE_SERIES);
  const hasOther = ranked.length > MAX_PURPOSE_SERIES;
  const series = [
    ...named.map((purpose) => ({ key: purpose, label: purposeLabel(purpose) })),
    ...(hasOther ? [{ key: OTHER_SERIES_KEY, label: t('Other purposes') }] : []),
  ];
  const rows = usage.daily.map((day) => {
    const row: Record<string, number | string> = { label: day.day.slice(5) };
    for (const purpose of named) row[purpose] = day.by_purpose[purpose] ?? 0;
    if (hasOther) {
      row[OTHER_SERIES_KEY] = Object.entries(day.by_purpose)
        .filter(([purpose]) => !named.includes(purpose))
        .reduce((sum, [, tokens]) => sum + tokens, 0);
    }
    return row;
  });
  return { series, rows };
}


/** "claude-haiku-4-5-20251001" → "claude-haiku-4-5". The full name stays in a tooltip. */
export function shortModelName(model: string | null | undefined): string {
  if (!model) return t('Unknown model');
  return model.replace(/-\d{8}$/, '');
}

/** What the thread needs of a message to place model calls on it. */
export interface PlaceableMessage { id: string; created_at: string; customer: boolean }

/**
 * Which customer message each group of calls belongs to, for the toggle under that message.
 *
 * A group goes to the customer message whose id it carries: for a burst that is the anchor, the one
 * message the job processed. A group without that message in this thread (no message id, a message
 * that moved to another conversation, an intake sweep) goes to the latest customer message at or
 * before its first call, and failing that to the first customer message. Only a thread without any
 * customer message leaves groups unplaced; they are returned so nothing is dropped silently.
 */
export function placeModelCalls(groups: ReadonlyArray<ModelCallGroup>, messages: ReadonlyArray<PlaceableMessage>) {
  const customers = messages.filter((message) => message.customer);
  const ids = new Set(customers.map((message) => message.id));
  const byMessage = new Map<string, ModelCallGroup[]>();
  const unplaced: ModelCallGroup[] = [];
  const time = (value: string) => new Date(value).getTime();
  for (const group of groups) {
    let target = group.inbound_message_id && ids.has(group.inbound_message_id) ? group.inbound_message_id : null;
    if (!target && customers.length) {
      const before = customers.filter((message) => time(message.created_at) <= time(group.started_at));
      target = (before.length ? before[before.length - 1]! : customers[0]!).id;
    }
    if (!target) { unplaced.push(group); continue; }
    byMessage.set(target, [...(byMessage.get(target) ?? []), group]);
  }
  return { byMessage, unplaced };
}

export interface CallTotals {
  calls: number;
  failed: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  /** All four counts together, as Reporting adds them. */
  total_tokens: number;
  latency_ms: number;
}

/** Totals over every call of the given groups. */
export function callTotals(groups: ReadonlyArray<Pick<ModelCallGroup, 'calls'>>): CallTotals {
  const totals: CallTotals = { calls: 0, failed: 0, input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, total_tokens: 0, latency_ms: 0 };
  for (const call of groups.flatMap((group) => group.calls)) {
    totals.calls += 1;
    if (call.status === 'error') totals.failed += 1;
    totals.input_tokens += call.input_tokens ?? 0;
    totals.output_tokens += call.output_tokens ?? 0;
    totals.cache_read_input_tokens += call.cache_read_input_tokens ?? 0;
    totals.cache_creation_input_tokens += call.cache_creation_input_tokens ?? 0;
    totals.latency_ms += call.latency_ms ?? 0;
  }
  totals.total_tokens = totals.input_tokens + totals.output_tokens + totals.cache_read_input_tokens + totals.cache_creation_input_tokens;
  return totals;
}

/** The toggle's text: "4 calls · 17.5k tokens", "1 call · 950 tokens". */
export function callSummary(totals: Pick<CallTotals, 'calls' | 'total_tokens'>): string {
  return t('{0} {1} · {2} tokens', totals.calls, totals.calls === 1 ? t('call') : t('calls'), compactTokens(totals.total_tokens));
}
