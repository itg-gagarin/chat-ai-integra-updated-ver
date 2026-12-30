import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { OVERVIEW_TIMEZONE } from './operations-overview.service';
import { usageDays } from './usage-window';

export interface UsageFigures {
  calls: number;
  failed: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  /** All four token counts together: what the provider processed. */
  total_tokens: number;
  /** Over successful calls still in llm_calls only: a failed call's time is a timeout or a refusal, not a speed. */
  latency_ms: { p50: number | null; p95: number | null };
}

/**
 * Every model call in the window (the view llm_usage, migration 047), WhatsApp and Playground alike, in
 * tokens. The money is observability/ai-cost.service.ts.
 */
export interface ModelUsage {
  window_days: number;
  timezone: string;
  totals: UsageFigures;
  /** One row per day in OVERVIEW_TIMEZONE, oldest first, days without calls included. */
  daily: Array<{ day: string; calls: number; failed: number; total_tokens: number; by_purpose: Record<string, number> }>;
  by_purpose: Array<UsageFigures & { purpose: string }>;
  by_model: Array<UsageFigures & { model: string | null }>;
  by_source: Array<UsageFigures & { source: string }>;
  /** Who used the playground. An id without a name is a deleted account; '' is a call from before accounts were kept. */
  playground_by_user: Array<UsageFigures & { admin_id: string; name: string | null; email: string | null }>;
}

const WINDOW = `at >= now() - make_interval(days => $1)`;

const FIGURES = `
  COALESCE(sum(calls), 0)::int AS calls,
  COALESCE(sum(failed), 0)::int AS failed,
  COALESCE(sum(input_tokens), 0)::bigint::text AS input_tokens,
  COALESCE(sum(output_tokens), 0)::bigint::text AS output_tokens,
  COALESCE(sum(cache_read_input_tokens), 0)::bigint::text AS cache_read_input_tokens,
  COALESCE(sum(cache_creation_input_tokens), 0)::bigint::text AS cache_creation_input_tokens,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) AS p50,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95`;

const TOTALS_SQL = `SELECT ${FIGURES} FROM llm_usage WHERE ${WINDOW}`;
const BY_PURPOSE_SQL = `SELECT purpose, ${FIGURES} FROM llm_usage WHERE ${WINDOW} GROUP BY purpose`;
const BY_MODEL_SQL = `SELECT model, ${FIGURES} FROM llm_usage WHERE ${WINDOW} GROUP BY model`;
const BY_SOURCE_SQL = `SELECT source, ${FIGURES} FROM llm_usage WHERE ${WINDOW} GROUP BY source`;
const PLAYGROUND_BY_USER_SQL = `
  SELECT used.*, a.display_name AS name, a.email
  FROM (SELECT admin_id, ${FIGURES} FROM llm_usage WHERE ${WINDOW} AND source = 'playground' GROUP BY admin_id) used
  LEFT JOIN admin_users a ON a.id::text = used.admin_id`;

const DAILY_SQL = `
  SELECT to_char(day, 'YYYY-MM-DD') AS day, purpose,
    sum(calls)::int AS calls,
    sum(failed)::int AS failed,
    sum(input_tokens + output_tokens + cache_read_input_tokens + cache_creation_input_tokens)::bigint::text AS total_tokens
  FROM llm_usage WHERE ${WINDOW}
  GROUP BY 1, 2`;

/** Every calendar day the window touches, so a day without calls is a zero rather than a gap. */
const DAYS_SQL = `
  SELECT to_char(day, 'YYYY-MM-DD') AS day
  FROM generate_series(((now() - make_interval(days => $1)) AT TIME ZONE $2::text)::date,
                       (now() AT TIME ZONE $2::text)::date, interval '1 day') AS day`;

type FigureRow = Record<string, string | number | null>;

@Injectable()
export class ModelUsageService {
  constructor(private readonly database: DatabaseService) {}

  async usage(windowDays: number | 'all' = 30): Promise<ModelUsage> {
    const days = await usageDays(this.database, windowDays);
    const [totals, byPurpose, byModel, bySource, byUser, daily, calendar] = await Promise.all([
      this.database.query<FigureRow>(TOTALS_SQL, [days]),
      this.database.query<FigureRow & { purpose: string }>(BY_PURPOSE_SQL, [days]),
      this.database.query<FigureRow & { model: string | null }>(BY_MODEL_SQL, [days]),
      this.database.query<FigureRow & { source: string }>(BY_SOURCE_SQL, [days]),
      this.database.query<FigureRow & { admin_id: string; name: string | null; email: string | null }>(PLAYGROUND_BY_USER_SQL, [days]),
      this.database.query<{ day: string; purpose: string; calls: number; failed: number; total_tokens: string }>(DAILY_SQL, [days]),
      this.database.query<{ day: string }>(DAYS_SQL, [days, OVERVIEW_TIMEZONE]),
    ]);

    const byDay = new Map(calendar.rows.map((row) => [row.day, { day: row.day, calls: 0, failed: 0, total_tokens: 0, by_purpose: {} as Record<string, number> }]));
    for (const row of daily.rows) {
      const entry = byDay.get(row.day);
      if (!entry) continue;
      const tokens = this.int(row.total_tokens);
      entry.calls += this.int(row.calls);
      entry.failed += this.int(row.failed);
      entry.total_tokens += tokens;
      entry.by_purpose[row.purpose] = (entry.by_purpose[row.purpose] ?? 0) + tokens;
    }

    const byTokens = (a: UsageFigures, b: UsageFigures) => b.total_tokens - a.total_tokens || b.calls - a.calls;
    return {
      window_days: days,
      timezone: OVERVIEW_TIMEZONE,
      totals: this.figures(totals.rows[0] ?? {}),
      daily: [...byDay.values()],
      by_purpose: byPurpose.rows.map((row) => ({ purpose: row.purpose, ...this.figures(row) })).sort(byTokens),
      by_source: bySource.rows.map((row) => ({ source: row.source, ...this.figures(row) })).sort(byTokens),
      playground_by_user: byUser.rows.map((row) => ({ admin_id: row.admin_id, name: row.name, email: row.email, ...this.figures(row) })).sort(byTokens),
      by_model: byModel.rows.map((row) => ({ model: row.model, ...this.figures(row) })).sort(byTokens),
    };
  }

  private figures(row: FigureRow): UsageFigures {
    const input = this.int(row.input_tokens);
    const output = this.int(row.output_tokens);
    const cacheRead = this.int(row.cache_read_input_tokens);
    const cacheWrite = this.int(row.cache_creation_input_tokens);
    return {
      calls: this.int(row.calls),
      failed: this.int(row.failed),
      input_tokens: input,
      output_tokens: output,
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheWrite,
      total_tokens: input + output + cacheRead + cacheWrite,
      latency_ms: { p50: this.ms(row.p50), p95: this.ms(row.p95) },
    };
  }

  private int(value: unknown): number {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  /** null means "nothing measured", which must not collapse into a misleading 0 ms. */
  private ms(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.round(parsed) : null;
  }
}
