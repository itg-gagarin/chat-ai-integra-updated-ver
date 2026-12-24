import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { costPerDay, langfuseConfig, langfuseSpan, type LangfuseCallRow } from './langfuse';
import { LangfuseService } from './langfuse.service';

const row = (patch: Partial<LangfuseCallRow> = {}): LangfuseCallRow => ({
  id: '11111111-1111-4111-8111-111111111111', created_at: '2026-12-01T10:00:02.000Z', correlation_id: 'c-1',
  conversation_id: '22222222-2222-4222-8222-222222222222', source: 'channel', purpose: 'reply', model: 'claude-sonnet-5-5',
  input_tokens: 1200, output_tokens: 80, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0, latency_ms: 2000, status: 'ok', ...patch,
});
const attributes = (span: ReturnType<typeof langfuseSpan>) => Object.fromEntries(span.attributes.map((entry) => [entry.key, entry.value.stringValue]));

describe('langfuseConfig', () => {
  it('is off until both keys are there', () => {
    expect(langfuseConfig({})).toBeNull();
    expect(langfuseConfig({ LANGFUSE_PUBLIC_KEY: 'pk' })).toBeNull();
    expect(langfuseConfig({ LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk', LANGFUSE_BASE_URL: 'https://lf.example/', NODE_ENV: 'production' }))
      .toEqual({ baseUrl: 'https://lf.example', publicKey: 'pk', secretKey: 'sk', environment: 'production' });
    expect(langfuseConfig({ LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk', LANGFUSE_ENVIRONMENT: 'Not Valid' })).toMatchObject({ environment: 'development', baseUrl: 'https://cloud.langfuse.com' });
  });
});

describe('langfuseSpan', () => {
  it('carries purpose, model, tokens and time, and leaves empty counts out', () => {
    const span = langfuseSpan(row(), 'production');
    expect(span).toMatchObject({ name: 'reply', startTimeUnixNano: '1796119200000000000', endTimeUnixNano: '1796119202000000000' });
    expect(span.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(span.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(attributes(span)).toMatchObject({ 'langfuse.observation.type': 'generation', 'langfuse.observation.model.name': 'claude-sonnet-5-5', 'langfuse.environment': 'production' });
    expect(JSON.parse(attributes(span)['langfuse.observation.usage_details']!)).toEqual({ input: 1200, output: 80, cache_read_input_tokens: 5000 });
  });
  it('keeps one id per call and one trace per message', () => {
    expect(langfuseSpan(row(), 'a').spanId).toBe(langfuseSpan(row(), 'a').spanId);
    const other = langfuseSpan(row({ id: '33333333-3333-4333-8333-333333333333' }), 'a');
    expect(other.traceId).toBe(langfuseSpan(row(), 'a').traceId);
    expect(other.spanId).not.toBe(langfuseSpan(row(), 'a').spanId);
  });
  it('says a call failed without quoting the provider', () => {
    const failed = langfuseSpan({ ...row({ status: 'error', input_tokens: null, output_tokens: null, cache_read_input_tokens: null }), error: 'quoted customer text' } as never, 'a');
    expect(attributes(failed)).toMatchObject({ 'langfuse.observation.level': 'ERROR' });
    expect(JSON.stringify(failed)).not.toContain('quoted customer text');
  });
});

describe('costPerDay', () => {
  it('adds UTC hours up into Jakarta days', () => {
    const days = costPerDay([
      { time_dimension: '2026-12-01T16:00:00.000Z', sum_totalCost: 1 },
      { time_dimension: '2026-12-01 17:00:00', sum_totalCost: '0.5' },
      { time_dimension: '2026-12-02T03:00:00Z', sum_totalCost: null },
    ], 'Asia/Jakarta');
    expect(Object.fromEntries(days)).toEqual({ '2026-12-01': 1, '2026-12-02': 0.5 });
  });
});

describe('LangfuseService', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('LANGFUSE_PUBLIC_KEY', 'pk'); vi.stubEnv('LANGFUSE_SECRET_KEY', 'sk'); vi.stubEnv('LANGFUSE_BASE_URL', 'https://lf.example');
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); fetchMock.mockReset(); });
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it('marks calls sent only once Langfuse took them', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [row()] }).mockResolvedValue({ rows: [] });
    fetchMock.mockResolvedValueOnce(answer({}));
    expect(await new LangfuseService({ query } as never).sync()).toEqual({ connected: true, sent: 1 });
    expect(fetchMock.mock.calls[0]![0]).toBe('https://lf.example/api/public/otel/v1/traces');
    expect(query.mock.calls[1]).toEqual([expect.stringContaining('SET langfuse_sent_at = now()'), [[row().id]]]);

    const refused = vi.fn().mockResolvedValue({ rows: [row()] });
    fetchMock.mockResolvedValueOnce(answer({}, 401));
    expect(await new LangfuseService({ query: refused } as never).sync()).toEqual({ connected: true, sent: 0 });
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('does nothing without keys', async () => {
    vi.stubEnv('LANGFUSE_SECRET_KEY', '');
    const query = vi.fn();
    const service = new LangfuseService({ query } as never);
    expect(await service.sync()).toEqual({ connected: false, sent: 0 });
    expect(await service.cost(30)).toMatchObject({ status: 'not_connected', total: null });
    expect(query).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads cost per day, purpose and model, and names a model without a price', async () => {
    const query = vi.fn(async (sql: string) => sql.includes('generate_series')
      ? { rows: [{ day: '2026-12-01' }, { day: '2026-12-02' }] }
      : { rows: [{ model: 'claude-sonnet-5-5', tokens: '900', waiting: '2' }, { model: 'new-model', tokens: '10', waiting: '0' }] });
    fetchMock.mockImplementation(async (url: string) => {
      const asked = JSON.parse(new URL(url).searchParams.get('query')!);
      if (asked.timeDimension) return answer({ data: [{ time_dimension: '2026-12-01T03:00:00Z', sum_totalCost: 1.25 }] });
      return answer({ data: asked.dimensions[0].field === 'name' ? [{ name: 'reply', sum_totalCost: 1.25 }]
        : [{ providedModelName: 'claude-sonnet-5-5', sum_totalCost: 1.25 }, { providedModelName: 'new-model', sum_totalCost: null }] });
    });
    const service = new LangfuseService({ query } as never);
    const cost = await service.cost(7, new Date('2026-12-02T05:00:00Z'));
    expect(cost).toMatchObject({
      status: 'ok', total: 1.25, by_purpose: { reply: 1.25 }, unpriced_models: ['new-model'], waiting: 2,
      daily: [{ day: '2026-12-01', cost: 1.25 }, { day: '2026-12-02', cost: 0 }],
    });
    await service.cost(7, new Date('2026-12-02T05:00:30Z'));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('says why when Langfuse cannot be read, and shows no zero', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    fetchMock.mockResolvedValue(answer({}, 401));
    expect(await new LangfuseService({ query } as never).cost(7)).toMatchObject({ status: 'unavailable', total: null, error: 'Langfuse refused the keys' });
  });
});
