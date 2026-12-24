import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { OVERVIEW_TIMEZONE } from '../reporting/operations-overview.service';
import { costOf, costPerDay, langfuseConfig, otlpBody, type LangfuseCallRow, type LangfuseConfig, type MetricRow } from './langfuse';
import { errorText, logEvent } from './structured-log';

const BATCH = 200;
/** Per run of the job, once a minute: 60,000 an hour, so a first connection catches up quickly. */
const BATCHES_PER_RUN = 5;
const TIMEOUT_MS = 15_000;
const CACHE_MS = 60_000;
/** Langfuse returns at most 1,000 rows a query; 40 days of hours stay under it. */
const HOURLY_DAYS = 40;
const DAY_MS = 86_400_000;

export interface AiCost {
  /** `not_connected`: no keys. `unavailable`: keys, but Langfuse did not answer; `error` says why. */
  status: 'ok' | 'not_connected' | 'unavailable';
  error: string | null;
  window_days: number;
  /** US dollars, by Langfuse's price per model. Null unless `status` is ok. */
  total: number | null;
  /** One row per day in Asia/Jakarta, oldest first, days without cost included. */
  daily: Array<{ day: string; cost: number }>;
  by_purpose: Record<string, number>;
  by_model: Record<string, number>;
  /** Models with tokens that Langfuse put no price on: the total misses them. */
  unpriced_models: string[];
  /** Calls in the window that have not reached Langfuse yet. */
  waiting: number;
  url: string | null;
}

/**
 * The money side of `llm_calls`. The worker's maintenance queue sends every recorded call to Langfuse,
 * which knows the price per model; the page reads the cost back through here, so the keys stay on the
 * server. Nothing on the message path touches Langfuse.
 */
@Injectable()
export class LangfuseService {
  private readonly logger = new Logger(LangfuseService.name);
  private readonly cache = new Map<number, { at: number; value: AiCost }>();
  /** The last delivery's failure, so the page can say why calls are still waiting. */
  private sendError: string | null = null;

  constructor(private readonly database: DatabaseService) {}

  /** Sends what has not been sent, oldest first. A failure leaves the batch for the next run. */
  async sync(): Promise<{ connected: boolean; sent: number }> {
    const config = langfuseConfig();
    if (!config) return { connected: false, sent: 0 };
    let sent = 0;
    try {
      for (let batch = 0; batch < BATCHES_PER_RUN; batch += 1) {
        const calls = (await this.database.query<LangfuseCallRow>(
          `SELECT id, created_at, correlation_id, conversation_id, source, purpose, model, input_tokens, output_tokens,
                  cache_read_input_tokens, cache_creation_input_tokens, latency_ms, status
           FROM llm_calls WHERE langfuse_sent_at IS NULL ORDER BY created_at LIMIT $1`, [BATCH])).rows;
        if (!calls.length) break;
        await this.request(config, '/api/public/otel/v1/traces', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-langfuse-ingestion-version': '4' },
          body: JSON.stringify(otlpBody(calls, config.environment)),
        });
        await this.database.query('UPDATE llm_calls SET langfuse_sent_at = now() WHERE id = ANY($1::uuid[])', [calls.map((call) => call.id)]);
        sent += calls.length;
        if (calls.length < BATCH) break;
      }
      this.sendError = null;
    } catch (error) {
      this.sendError = errorText(error);
      logEvent(this.logger, 'warn', 'langfuse_not_sent', { error: this.sendError });
    }
    if (sent) logEvent(this.logger, 'info', 'langfuse_sent', { sent });
    return { connected: true, sent };
  }

  async cost(windowDays = 30, now = new Date()): Promise<AiCost> {
    const days = Number.isFinite(windowDays) && windowDays > 0 ? Math.min(Math.trunc(windowDays), 365) : 30;
    const config = langfuseConfig();
    const empty: AiCost = { status: 'not_connected', error: null, window_days: days, total: null, daily: [], by_purpose: {}, by_model: {}, unpriced_models: [], waiting: 0, url: null };
    if (!config) return empty;
    const cached = this.cache.get(days);
    if (cached && now.getTime() - cached.at < CACHE_MS) return cached.value;

    const from = new Date(now.getTime() - days * DAY_MS);
    const local = (await this.database.query<{ model: string | null; tokens: string; waiting: string }>(
      `SELECT model, COALESCE(sum(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)) FILTER (WHERE langfuse_sent_at IS NOT NULL), 0)::bigint::text AS tokens,
              count(*) FILTER (WHERE langfuse_sent_at IS NULL)::text AS waiting
       FROM llm_calls WHERE created_at >= $1 GROUP BY model`, [from])).rows;
    const base: AiCost = { ...empty, waiting: local.reduce((sum, row) => sum + Number(row.waiting), 0), url: config.baseUrl };
    try {
      const chunks: Array<[Date, Date]> = [];
      for (let start = from.getTime(); start < now.getTime(); start += HOURLY_DAYS * DAY_MS) {
        chunks.push([new Date(start), new Date(Math.min(start + HOURLY_DAYS * DAY_MS, now.getTime()))]);
      }
      const [purposes, models, ...hours] = await Promise.all([
        this.metrics(config, from, now, 'name'),
        this.metrics(config, from, now, 'providedModelName'),
        ...chunks.map(([start, end]) => this.metrics(config, start, end, null)),
      ]);
      const perDay = costPerDay(hours.flat(), OVERVIEW_TIMEZONE);
      const calendar = (await this.database.query<{ day: string }>(
        `SELECT to_char(day, 'YYYY-MM-DD') AS day FROM generate_series(($1::timestamptz AT TIME ZONE $3::text)::date, ($2::timestamptz AT TIME ZONE $3::text)::date, interval '1 day') AS day`,
        [from, now, OVERVIEW_TIMEZONE])).rows;
      const byModel = this.sum(models!, 'providedModelName');
      const value: AiCost = {
        ...base,
        status: 'ok',
        error: this.sendError,
        total: Object.values(byModel).reduce((sum, cost) => sum + cost, 0),
        daily: calendar.map(({ day }) => ({ day, cost: perDay.get(day) ?? 0 })),
        by_purpose: this.sum(purposes!, 'name'),
        by_model: byModel,
        // Only a model Langfuse has already counted: a call sent a moment ago has no cost yet either.
        unpriced_models: local.flatMap((row) => row.model && Number(row.tokens) > 0 && byModel[row.model] === 0 ? [row.model] : []),
      };
      this.cache.set(days, { at: now.getTime(), value });
      return value;
    } catch (error) {
      const message = errorText(error);
      logEvent(this.logger, 'warn', 'langfuse_cost_unavailable', { error: message });
      return { ...base, status: 'unavailable', error: message };
    }
  }

  private sum(rows: MetricRow[], field: string): Record<string, number> {
    const totals: Record<string, number> = {};
    for (const row of rows) {
      const key = row[field];
      if (typeof key === 'string' && key) totals[key] = (totals[key] ?? 0) + costOf(row);
      else if (costOf(row)) totals[''] = (totals[''] ?? 0) + costOf(row);
    }
    return totals;
  }

  /** Metrics API v2 (Langfuse Cloud, or self-hosted from v4): cost by one field, or by hour. */
  private async metrics(config: LangfuseConfig, from: Date, to: Date, field: 'name' | 'providedModelName' | null): Promise<MetricRow[]> {
    const query = {
      view: 'observations',
      metrics: [{ measure: 'totalCost', aggregation: 'sum' }],
      dimensions: field ? [{ field }] : [],
      filters: [{ column: 'environment', operator: '=', value: config.environment, type: 'string' }],
      ...(field ? {} : { timeDimension: { granularity: 'hour' } }),
      fromTimestamp: from.toISOString(),
      toTimestamp: to.toISOString(),
      config: { row_limit: 1000 },
    };
    const body = await this.request(config, `/api/public/v2/metrics?query=${encodeURIComponent(JSON.stringify(query))}`);
    const rows = (body as { data?: unknown }).data;
    if (!Array.isArray(rows)) throw new Error('Langfuse sent an answer without data');
    return rows as MetricRow[];
  }

  private async request(config: LangfuseConfig, path: string, init: RequestInit = {}): Promise<unknown> {
    const response = await fetch(`${config.baseUrl}${path}`, {
      ...init,
      headers: { ...init.headers, Authorization: `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString('base64')}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) return response.json().catch(() => ({}));
    if (response.status === 401 || response.status === 403) throw new Error('Langfuse refused the keys');
    if (response.status === 404) throw new Error('Langfuse does not have this address; a self-hosted server must be version 4 or later');
    throw new Error(`Langfuse answered ${response.status}`);
  }
}
