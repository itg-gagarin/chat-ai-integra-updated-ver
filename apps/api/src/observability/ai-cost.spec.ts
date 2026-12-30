import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { REPLY_MODELS } from '../llm/reply-models.service';
import { ModelUsageService } from '../reporting/model-usage.service';
import { LlmCallRecorder } from '../llm/llm-call-recorder.service';
import { runWithContext } from './request-context';
import { LlmCallsService } from './llm-calls.service';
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
  it('adds up per day, purpose, source and model, and names a model without a price', async () => {
    const row = (over: object) => ({ day: '2026-12-01', purpose: 'reply', model: 'claude-sonnet-5-6', long: false, source: 'channel', admin_id: '', input: '0', output: '0', cache_read: '0', cache_write: '0', ...over });
    const query = vi.fn(async (sql: string) => ({ rows: sql.includes('generate_series') ? [{ day: '2026-12-01' }, { day: '2026-12-02' }]
      : [row({ input: '1000000' }), row({ purpose: 'classify_category', source: 'playground', admin_id: 'a', model: 'claude-haiku-4-5-20251001', output: '1000000' }), row({ model: 'new-model', input: '10' }), row({ model: null })] }));
    expect(await new AiCostService({ query } as never).cost(7)).toMatchObject({
      total: 7, daily: [{ day: '2026-12-01', cost: 7 }, { day: '2026-12-02', cost: 0 }], by_purpose: { reply: 2, classify_category: 5 }, by_source: { channel: 2, playground: 5 }, playground_by_user: { a: 5 },
      by_model: { 'claude-sonnet-5-6': 2, 'claude-haiku-4-5-20251001': 5 }, unpriced_models: ['new-model'],
      prices: [{ model: 'claude-haiku-4-5', input: 1 }, { model: 'claude-sonnet-5-6', input: 2 }],
    });
  });

  it.skipIf(!process.env.TEST_DATABASE_URL)('keeps where a call came from, before and after its record is purged', async () => {
    const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM llm_calls'); await client.query('DELETE FROM llm_usage_daily');
      const database = { query: (sql: string, values: unknown[]) => client.query(sql, values) } as never;
      for (const [source, input] of [['channel', 1000], ['playground', 3000], ['playground', 1000]]) await client.query(
        `INSERT INTO llm_calls(purpose, source, model, input_tokens, status, created_at) VALUES ('reply', $1, 'claude-sonnet-5-6', $2, 'ok', now() - interval '400 days')`, [source, input]);
      const seen = async () => ({ cost: (await new AiCostService(database).cost('all')).by_source, calls: (await new ModelUsageService(database).usage('all')).by_source.map((row) => [row.source, row.calls, row.input_tokens]) });
      const before = await seen();
      expect(before.calls).toEqual([['playground', 2, 4000], ['channel', 1, 1000]]);
      expect(before.cost.playground).toBeCloseTo(0.008, 9);
      expect((await new LlmCallsService(database).purge(365)).deleted).toBe(3);
      expect((await seen()).calls).toEqual(before.calls);
    } finally {
      await client.query('ROLLBACK'); client.release(); await pool.end();
    }
  });

  it.skipIf(!process.env.TEST_DATABASE_URL)('says which account used the playground, before and after the purge', async () => {
    const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM llm_calls'); await client.query('DELETE FROM llm_usage_daily');
      const database = { query: (sql: string, values: unknown[]) => client.query(sql, values) } as never;
      const sari = (await client.query<{ id: string }>(`INSERT INTO admin_users(email, password_hash, display_name, role) VALUES ($1, 'x', 'Sari', 'VIEWER') RETURNING id`, [`${randomUUID()}@example.test`])).rows[0]!.id;
      const gone = randomUUID();
      const recorder = new LlmCallRecorder(database);
      const call = async (source: 'playground' | 'channel', admin_id: string | undefined, input_tokens: number) => {
        runWithContext({ correlation_id: 'x', source, admin_id }, () => recorder.record({ purpose: 'reply', model: 'claude-sonnet-5-6', usage: { input_tokens, output_tokens: 0 } as never, latency_ms: 1, status: 'ok' }));
      };
      await call('playground', sari, 3000); await call('playground', gone, 2000); await call('playground', undefined, 1000); await call('channel', sari, 9000);
      await client.query(`UPDATE llm_calls SET created_at = now() - interval '400 days'`);
      const seen = async () => (await new ModelUsageService(database).usage('all')).playground_by_user.map((row) => [row.admin_id, row.name, row.input_tokens]);
      const expected = [[sari, 'Sari', 3000], [gone, null, 2000], ['', null, 1000]];
      expect(await seen()).toEqual(expected);
      expect((await new AiCostService(database).cost('all')).playground_by_user[sari]).toBeCloseTo(0.006, 9);
      expect((await new LlmCallsService(database).purge(365)).deleted).toBe(4);
      expect(await seen()).toEqual(expected);
    } finally {
      await client.query('ROLLBACK'); client.release(); await pool.end();
    }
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

      // Purged calls leave their tokens behind: the cost from the beginning does not change, in two rounds or one.
      await client.query(`UPDATE llm_calls SET created_at = now() - interval '4000 days' WHERE purpose = $1 AND cache_read_input_tokens IS NULL`, [purpose]);
      await client.query(`UPDATE llm_calls SET created_at = now() - interval '3990 days' WHERE purpose = $1 AND cache_read_input_tokens IS NOT NULL`, [purpose]);
      const database = { query: (sql: string, values: unknown[]) => client.query(sql, values) } as never;
      const purge = new LlmCallsService(database);
      expect((await purge.purge(3995)).deleted).toBe(2);
      await add(60_000, null);
      await client.query(`UPDATE llm_calls SET created_at = now() - interval '4000 days' WHERE purpose = $1 AND cache_read_input_tokens IS NULL`, [purpose]);
      expect((await purge.purge(3980)).deleted).toBe(2);
      const all = await new AiCostService(database).cost('all');
      expect(all.window_days).toBeGreaterThanOrEqual(4000);
      expect(all.by_purpose[purpose]).toBeCloseTo(0.018 + 0.0325, 6);
      const usage = (await new ModelUsageService(database).usage('all')).by_purpose.find((entry) => entry.purpose === purpose);
      expect(usage).toMatchObject({ calls: 4, input_tokens: 240_000, cache_read_input_tokens: 50_000 });
    } finally {
      await client.query('ROLLBACK'); client.release(); await pool.end();
    }
  });
});
