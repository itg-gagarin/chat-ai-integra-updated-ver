import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { REPLY_MODELS } from '../llm/reply-models.service';
import { AiCostService, costOf, priceOf } from './ai-cost.service';

const M = 1_000_000;
const tokens = (over: object = {}) => ({ input: 0, output: 0, cache_read: 0, cache_write: 0, ...over });

describe('AI prices', () => {
  it('cover every model that can be chosen or is set by default', () => {
    for (const model of [...REPLY_MODELS, 'claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'openai/text-embedding-3-small']) expect(priceOf(model), model).not.toBeNull();
    expect(priceOf('something-new')).toBeNull();
    expect(priceOf('constructor')).toBeNull();
    expect(priceOf(null)).toBeNull();
  });

  it('price each kind of token by itself', () => {
    const sonnet = priceOf('claude-sonnet-5-6')!;
    expect(costOf(tokens({ input: M, output: M, cache_read: M, cache_write: M }), sonnet)).toBeCloseTo(2 + 10 + 0.1 + 2.5);
    expect(costOf(tokens({ input: 1200, output: 80, cache_read: 5000 }), sonnet)).toBeCloseTo(0.0037);
  });

  it('charge more for a long Haiku 5.5 prompt, and for no other model', () => {
    expect(costOf(tokens({ input: M }), priceOf('claude-haiku-5-5')!, true)).toBeCloseTo(0.5);
    expect(costOf(tokens({ input: M }), priceOf('claude-sonnet-5-6')!, true)).toBeCloseTo(2);
  });
});

describe('AiCostService', () => {
  it('adds up per day, purpose and model, and names a model without a price', async () => {
    const row = (over: object) => ({ day: '2026-12-01', purpose: 'reply', model: 'claude-sonnet-5-6', long: false, input: '0', output: '0', cache_read: '0', cache_write: '0', ...over });
    const query = vi.fn(async (sql: string) => ({ rows: sql.includes('generate_series') ? [{ day: '2026-12-01' }, { day: '2026-12-02' }]
      : [row({ input: '1000000' }), row({ purpose: 'classify_category', model: 'claude-haiku-4-5-20251001', output: '1000000' }), row({ model: 'new-model', input: '10' }), row({ model: null })] }));
    expect(await new AiCostService({ query } as never).cost(7)).toMatchObject({
      total: 7, daily: [{ day: '2026-12-01', cost: 7 }, { day: '2026-12-02', cost: 0 }], by_purpose: { reply: 2, classify_category: 5 },
      by_model: { 'claude-sonnet-5-6': 2, 'claude-haiku-4-5-20251001': 5 }, unpriced_models: ['new-model'],
      prices: [{ model: 'claude-haiku-4-5', input: 1 }, { model: 'claude-sonnet-5-6', input: 2 }],
    });
  });

  it.skipIf(!process.env.TEST_DATABASE_URL)('tells long calls from many short ones in Postgres', async () => {
    const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const purpose = `test-${randomUUID()}`;
      const add = (input: number, cached: number | null) => client.query(
        `INSERT INTO llm_calls(purpose, source, model, input_tokens, cache_read_input_tokens, status) VALUES ($1, 'system', 'claude-haiku-5-5', $2, $3, 'ok')`, [purpose, input, cached]);
      await add(60_000, null); await add(60_000, null); await add(60_000, 50_000);
      const cost = await new AiCostService({ query: (sql: string, values: unknown[]) => client.query(sql, values) } as never).cost(7);
      expect(cost.by_purpose[purpose]).toBeCloseTo(0.012 + 0.0325, 6);
      expect(cost.daily).toHaveLength(8);
    } finally {
      await client.query('ROLLBACK'); client.release(); await pool.end();
    }
  });
});
