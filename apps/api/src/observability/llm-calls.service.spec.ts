import { describe, expect, it, vi } from 'vitest';
import { ModelUsageService } from '../reporting/model-usage.service';
import { LlmCallsService, groupModelCalls, retentionDays, type ModelCall } from './llm-calls.service';

const call = (patch: Partial<ModelCall>): ModelCall => ({
  id: 'id', created_at: '2026-10-29T10:00:00.000Z', correlation_id: 'c-1', inbound_message_id: 'm-1',
  purpose: 'classify_category', model: 'claude-haiku-4-5', input_tokens: 100, output_tokens: 10,
  cache_read_input_tokens: null, cache_creation_input_tokens: null, latency_ms: 900, status: 'ok', error: null, ...patch,
});

describe('conversation model calls', () => {
  it('groups calls per inbound message, in the order the messages came', () => {
    const groups = groupModelCalls([
      call({ id: '1', correlation_id: 'c-1', purpose: 'classify_category' }),
      call({ id: '2', correlation_id: 'c-1', purpose: 'reply', input_tokens: 2000, output_tokens: 80 }),
      call({ id: '3', correlation_id: 'c-2', inbound_message_id: 'm-2', created_at: '2026-10-29T11:00:00.000Z', status: 'error', input_tokens: null, output_tokens: null }),
      call({ id: '4', correlation_id: null, inbound_message_id: null }),
      call({ id: '5', correlation_id: null, inbound_message_id: null }),
    ]);
    expect(groups.map((group) => group.calls.map((entry) => entry.id))).toEqual([['1', '2'], ['3'], ['4'], ['5']]);
    expect(groups[0]).toMatchObject({ correlation_id: 'c-1', inbound_message_id: 'm-1', input_tokens: 2100, output_tokens: 90, failed: 0 });
    expect(groups[1]).toMatchObject({ started_at: '2026-10-29T11:00:00.000Z', failed: 1, input_tokens: 0 });
  });

  it('reads a conversation\'s calls with its id and returns totals', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [
      { ...call({ id: '1' }), created_at: new Date('2026-10-29T10:00:00Z') },
      { ...call({ id: '2', status: 'error' }), created_at: new Date('2026-10-29T10:00:01Z') },
    ] });
    const result = await new LlmCallsService({ query } as never).forConversation('conv', { all: true });
    expect(query.mock.calls[0]![1]).toEqual(['conv', 500]);
    expect(result.totals).toEqual({ calls: 2, failed: 1, input_tokens: 200, output_tokens: 20 });
    expect(result.groups).toHaveLength(1);
    expect(result.truncated).toBe(false);
  });

  it('purges rows older than the retention, a year at the least', async () => {
    expect(retentionDays({})).toBe(365);
    expect(retentionDays({ LLM_CALLS_RETENTION_DAYS: '90' })).toBe(365);
    expect(retentionDays({ LLM_CALLS_RETENTION_DAYS: '730' })).toBe(730);
    const query = vi.fn().mockResolvedValue({ rows: [{ deleted: 7 }] });
    expect(await new LlmCallsService({ query } as never).purge(90)).toEqual({ deleted: 7, retention_days: 90 });
    expect(query.mock.calls[0]![0]).toContain('DELETE FROM llm_calls WHERE created_at < now() - make_interval(days => $1)');
  });
});

describe('ModelUsageService', () => {
  it('fills every day of the window and splits each day by purpose', async () => {
    const figures = { calls: 3, failed: 1, input_tokens: '300', output_tokens: '30', cache_read_input_tokens: '600', cache_creation_input_tokens: '0', p50: 812.4, p95: null };
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('generate_series')) return { rows: [{ day: '2026-10-28' }, { day: '2026-10-29' }] };
      if (sql.includes('GROUP BY 1, 2')) return { rows: [
        { day: '2026-10-29', purpose: 'reply', calls: 1, failed: 0, total_tokens: '700' },
        { day: '2026-10-29', purpose: 'classify_category', calls: 2, failed: 1, total_tokens: '230' },
      ] };
      if (sql.includes('GROUP BY admin_id')) return { rows: [{ admin_id: 'a', name: 'Sari', email: 's@example.test', ...figures }] };
      if (sql.includes('GROUP BY source')) return { rows: [{ source: 'playground', ...figures }] };
      if (sql.includes('GROUP BY purpose')) return { rows: [{ purpose: 'reply', ...figures }] };
      if (sql.includes('GROUP BY model')) return { rows: [{ model: 'claude-sonnet-5', ...figures }] };
      return { rows: [figures] };
    });
    const usage = await new ModelUsageService({ query } as never).usage(7);
    expect(usage.window_days).toBe(7);
    expect(usage.totals).toEqual({
      calls: 3, failed: 1, input_tokens: 300, output_tokens: 30, cache_read_input_tokens: 600, cache_creation_input_tokens: 0,
      total_tokens: 930, latency_ms: { p50: 812, p95: null },
    });
    expect(usage.daily).toEqual([
      { day: '2026-10-28', calls: 0, failed: 0, total_tokens: 0, by_purpose: {} },
      { day: '2026-10-29', calls: 3, failed: 1, total_tokens: 930, by_purpose: { reply: 700, classify_category: 230 } },
    ]);
    expect(usage.by_model[0]).toMatchObject({ model: 'claude-sonnet-5', total_tokens: 930 });
  });

  it('clamps the window like the summary does', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    expect((await new ModelUsageService({ query } as never).usage(1000)).window_days).toBe(365);
    expect((await new ModelUsageService({ query } as never).usage(Number.NaN)).window_days).toBe(30);
  });
});
