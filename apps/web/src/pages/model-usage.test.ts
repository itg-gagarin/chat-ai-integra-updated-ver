import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  OTHER_SERIES_KEY, callSummary, callTotals, compactTokens, dailyTokenSeries, formatLatency, formatPrice, formatTokens, formatUsd, placeModelCalls, purposeLabel, shortModelName,
  type ModelCall, type ModelCallGroup, type ModelUsage, type UsageFigures,
} from './model-usage.ts';

const figures = (total_tokens: number): UsageFigures => ({
  calls: 1, failed: 0, input_tokens: total_tokens, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
  total_tokens, latency_ms: { p50: null, p95: null },
});

describe('model usage helpers', () => {
  it('names each purpose and passes an unknown one through', () => {
    assert.equal(purposeLabel('classify_category'), 'Category');
    assert.equal(purposeLabel('reply'), 'Reply');
    assert.equal(purposeLabel('unclear_reply'), 'Clarifying question');
    assert.equal(purposeLabel('label_example_lookup'), 'Labelled example lookup');
    assert.equal(purposeLabel('label_example_index'), 'Labelled example indexing');
    assert.equal(purposeLabel('label_evaluation'), 'Label evaluation');
    assert.equal(purposeLabel('label_evaluation_lookup'), 'Label evaluation lookup');
    assert.equal(purposeLabel('label_suggestion'), 'Rule suggestion wording');
    assert.equal(purposeLabel('something_new'), 'something_new');
  });

  it('formats tokens and latency, with a dash for nothing measured', () => {
    assert.equal(formatTokens(null), '—');
    assert.equal(compactTokens(950), '950');
    assert.equal(compactTokens(12_340), '12.3k');
    assert.equal(compactTokens(4_500_000), '4.5M');
    assert.equal(formatLatency(null), '—');
    assert.equal(formatLatency(850.4), '850 ms');
    assert.equal(formatLatency(1440), '1.4 s');
  });

  it('writes a price in full, never rounded', () => {
    assert.deepEqual([4, 0.5, 0.125, 0.01].map(formatPrice), ['$4.00', '$0.50', '$0.125', '$0.01']);
  });

  it('drops the date suffix from a model name, and only that', () => {
    assert.equal(shortModelName('claude-haiku-4-5-20251001'), 'claude-haiku-4-5');
    assert.equal(shortModelName('claude-sonnet-5'), 'claude-sonnet-5');
    assert.equal(shortModelName(null), 'Unknown model');
  });

  it('charts the four heaviest purposes and sums the rest as other', () => {
    const usage: Pick<ModelUsage, 'daily' | 'by_purpose'> = {
      by_purpose: [
        { purpose: 'rag_answer', ...figures(5) }, { purpose: 'reply', ...figures(900) },
        { purpose: 'classify_category', ...figures(500) }, { purpose: 'intake_extract', ...figures(100) },
        { purpose: 'classify_product', ...figures(50) }, { purpose: 'rag_contextualize', ...figures(1) },
      ],
      daily: [
        { day: '2026-10-28', calls: 0, failed: 0, total_tokens: 0, by_purpose: {} },
        { day: '2026-10-29', calls: 6, failed: 0, total_tokens: 1556, by_purpose: { reply: 900, classify_category: 500, intake_extract: 100, classify_product: 50, rag_answer: 5, rag_contextualize: 1 } },
      ],
    };
    const { series, rows } = dailyTokenSeries(usage);
    assert.deepEqual(series.map((entry) => entry.key), ['reply', 'classify_category', 'intake_extract', 'classify_product', OTHER_SERIES_KEY]);
    assert.deepEqual(rows[0], { label: '10-28', reply: 0, classify_category: 0, intake_extract: 0, classify_product: 0, [OTHER_SERIES_KEY]: 0 });
    assert.equal(rows[1]![OTHER_SERIES_KEY], 6);
  });

  it('draws no "other" series when four purposes or fewer were used', () => {
    const { series } = dailyTokenSeries({ by_purpose: [{ purpose: 'reply', ...figures(1) }], daily: [] });
    assert.deepEqual(series, [{ key: 'reply', label: 'Reply' }]);
  });
});

const call = (patch: Partial<ModelCall> = {}): ModelCall => ({
  id: 'call', created_at: '2026-10-29T10:00:05Z', correlation_id: 'c-1', inbound_message_id: 'm-1',
  purpose: 'classify_category', model: 'claude-haiku-4-5-20251001', input_tokens: 10_000, output_tokens: 80,
  cache_read_input_tokens: 0, cache_creation_input_tokens: 0, latency_ms: 2000, status: 'ok', error: null, ...patch,
});
const group = (patch: Partial<ModelCallGroup> & { calls?: ModelCall[] } = {}): ModelCallGroup => ({
  correlation_id: 'c-1', inbound_message_id: 'm-1', started_at: '2026-10-29T10:00:05Z',
  calls: [call()], input_tokens: 0, output_tokens: 0, failed: 0, ...patch,
});

describe('model calls in the thread', () => {
  const messages = [
    { id: 'm-1', created_at: '2026-10-29T10:00:00Z', customer: true },
    { id: 'r-1', created_at: '2026-10-29T10:00:10Z', customer: false },
    { id: 'm-2', created_at: '2026-10-29T11:00:00Z', customer: true },
    { id: 'm-3', created_at: '2026-10-29T11:00:20Z', customer: true },
  ];
  const placed = (groups: ModelCallGroup[]) => {
    const { byMessage, unplaced } = placeModelCalls(groups, messages);
    return { byMessage: Object.fromEntries([...byMessage].map(([id, list]) => [id, list.map((entry) => entry.correlation_id)])), unplaced: unplaced.length };
  };

  it('puts a group under the customer message whose id it carries', () => {
    assert.deepEqual(placed([group({ correlation_id: 'a', inbound_message_id: 'm-2', started_at: '2026-10-29T11:00:30Z' })]),
      { byMessage: { 'm-2': ['a'] }, unplaced: 0 });
  });

  it('gives a burst\'s calls to its anchor only, not to the bubbles merged into it', () => {
    // m-2 and m-3 were one burst; the job processed the anchor m-3.
    assert.deepEqual(placed([group({ correlation_id: 'burst', inbound_message_id: 'm-3', started_at: '2026-10-29T11:00:45Z' })]),
      { byMessage: { 'm-3': ['burst'] }, unplaced: 0 });
  });

  it('puts a group without a message here under the latest customer message before its first call', () => {
    assert.deepEqual(placed([
      group({ correlation_id: 'sweep', inbound_message_id: null, started_at: '2026-10-29T10:30:00Z' }),
      group({ correlation_id: 'moved', inbound_message_id: 'elsewhere', started_at: '2026-10-29T12:00:00Z' }),
    ]), { byMessage: { 'm-1': ['sweep'], 'm-3': ['moved'] }, unplaced: 0 });
  });

  it('falls back to the first customer message when nothing came before', () => {
    assert.deepEqual(placed([group({ correlation_id: 'early', inbound_message_id: null, started_at: '2026-10-29T09:00:00Z' })]),
      { byMessage: { 'm-1': ['early'] }, unplaced: 0 });
  });

  it('keeps several groups on one message, and reports groups with no customer message to go to', () => {
    assert.deepEqual(placed([group({ correlation_id: 'a' }), group({ correlation_id: 'b', inbound_message_id: null })]).byMessage, { 'm-1': ['a', 'b'] });
    assert.equal(placeModelCalls([group()], [{ id: 'r-1', created_at: '2026-10-29T10:00:10Z', customer: false }]).unplaced.length, 1);
  });

  it('sums the calls and words the toggle', () => {
    const totals = callTotals([group({ calls: [
      call({ input_tokens: 10_936, output_tokens: 79, latency_ms: 2728 }),
      call({ purpose: 'reply', input_tokens: 2936, output_tokens: 122, cache_read_input_tokens: 2500, cache_creation_input_tokens: 300, latency_ms: 1895 }),
      call({ status: 'error', input_tokens: null, output_tokens: null, latency_ms: 60_000 }),
    ] })]);
    assert.deepEqual(totals, {
      calls: 3, failed: 1, input_tokens: 13_872, output_tokens: 201, cache_read_input_tokens: 2500, cache_creation_input_tokens: 300,
      total_tokens: 16_873, latency_ms: 64_623,
    });
    assert.equal(callSummary(totals), '3 calls · 16.9k tokens');
    assert.equal(callSummary({ calls: 1, total_tokens: 950 }), '1 call · 950 tokens');
  });
});

describe('money', () => {
  it('keeps a cost below a cent readable and an unknown one a dash', () => {
    assert.equal(formatUsd(1234.5), '$1,234.50');
    assert.equal(formatUsd(0.1234), '$0.123');
    assert.equal(formatUsd(0.0042), '$0.0042');
    assert.equal(formatUsd(0.00001), '<$0.0001');
    assert.equal(formatUsd(0), '$0.00');
    assert.equal(formatUsd(null), '—');
  });
});
