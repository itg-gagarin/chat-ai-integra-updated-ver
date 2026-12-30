import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { OVERVIEW_TIMEZONE } from '../reporting/operations-overview.service';
import { usageDays } from '../reporting/usage-window';
import list from './ai-prices.json';

/** US dollars per million tokens. */
export interface Price { input: number; output: number; cache_read: number; cache_write_5m: number }
type ListedPrice = Price & { over_100k?: Price };
const PRICES: Record<string, ListedPrice> = list.models;

export interface AiCost {
  window_days: number;
  /** US dollars: our own token counts times ai-prices.json. */
  total: number;
  /** One row per day in OVERVIEW_TIMEZONE, oldest first, days without cost included. */
  daily: Array<{ day: string; cost: number }>;
  by_purpose: Record<string, number>;
  /** channel, playground, knowledge, system; unknown for daily totals from before migration 050. */
  by_source: Record<string, number>;
  /** The playground's part, by account id; '' where no account was recorded. */
  playground_by_user: Record<string, number>;
  /** By the name recorded with the call. A model without a price is not in it. */
  by_model: Record<string, number>;
  /** Models with tokens and no price: the total misses them. */
  unpriced_models: string[];
  /** The prices of the models used in this window, and the day the list was last checked. */
  prices: Array<Price & { model: string }>;
  prices_checked_at: string;
}

export interface TokenRow { input: number; output: number; cache_read: number; cache_write: number }

/** "openai/text-embedding-3-small" and "claude-haiku-4-5-20251001" are listed without prefix and date. */
export const priceName = (model: string) => model.replace(/^.*\//, '').replace(/-\d{8}$/, '');
export const priceOf = (model: string | null): ListedPrice | null => (model && Object.hasOwn(PRICES, priceName(model)) ? PRICES[priceName(model)]! : null);

/** `long`: these calls each had a prompt over 100,000 tokens. Input excludes the cached tokens, as Anthropic reports it. */
export function costOf(tokens: TokenRow, listed: ListedPrice, long = false): number {
  const price = (long && listed.over_100k) || listed;
  return (tokens.input * price.input + tokens.output * price.output + tokens.cache_read * price.cache_read + tokens.cache_write * price.cache_write_5m) / 1_000_000;
}

const SQL = `
  SELECT to_char(day, 'YYYY-MM-DD') AS day, purpose, model, long_prompt AS long, source, CASE WHEN source = 'playground' THEN admin_id ELSE '' END AS admin_id,
    COALESCE(sum(input_tokens), 0)::text AS input, COALESCE(sum(output_tokens), 0)::text AS output,
    COALESCE(sum(cache_read_input_tokens), 0)::text AS cache_read, COALESCE(sum(cache_creation_input_tokens), 0)::text AS cache_write
  FROM llm_usage WHERE at >= now() - make_interval(days => $1)
  GROUP BY 1, 2, 3, 4, 5, 6`;
const DAYS_SQL = `
  SELECT to_char(day, 'YYYY-MM-DD') AS day
  FROM generate_series(((now() - make_interval(days => $1)) AT TIME ZONE $2::text)::date, (now() AT TIME ZONE $2::text)::date, interval '1 day') AS day`;

/** What the model calls cost, worked out here from the recorded calls (the view llm_usage) and the price list. Nothing leaves the server. */
@Injectable()
export class AiCostService {
  constructor(private readonly database: DatabaseService) {}

  async cost(windowDays: number | 'all' = 30): Promise<AiCost> {
    const days = await usageDays(this.database, windowDays);
    const [calls, calendar] = await Promise.all([
      this.database.query<{ day: string; purpose: string; model: string | null; long: boolean; source: string; admin_id: string } & Record<keyof TokenRow, string>>(SQL, [days]),
      this.database.query<{ day: string }>(DAYS_SQL, [days, OVERVIEW_TIMEZONE]),
    ]);
    const perDay = new Map<string, number>();
    const byPurpose: Record<string, number> = {};
    const bySource: Record<string, number> = {};
    const byUser: Record<string, number> = {};
    const byModel: Record<string, number> = {};
    const unpriced = new Set<string>();
    const used = new Map<string, Price & { model: string }>();
    let total = 0;
    for (const row of calls.rows) {
      const tokens: TokenRow = { input: Number(row.input), output: Number(row.output), cache_read: Number(row.cache_read), cache_write: Number(row.cache_write) };
      if (!(tokens.input + tokens.output + tokens.cache_read + tokens.cache_write)) continue;
      const price = priceOf(row.model);
      if (!price) { unpriced.add(row.model ?? ''); continue; }
      const { over_100k: _long, ...normal } = price;
      used.set(priceName(row.model!), { model: priceName(row.model!), ...normal });
      const cost = costOf(tokens, price, row.long);
      total += cost;
      perDay.set(row.day, (perDay.get(row.day) ?? 0) + cost);
      byPurpose[row.purpose] = (byPurpose[row.purpose] ?? 0) + cost;
      bySource[row.source] = (bySource[row.source] ?? 0) + cost;
      if (row.source === 'playground') byUser[row.admin_id] = (byUser[row.admin_id] ?? 0) + cost;
      byModel[row.model!] = (byModel[row.model!] ?? 0) + cost;
    }
    return {
      window_days: days, total, by_purpose: byPurpose, by_source: bySource, playground_by_user: byUser, by_model: byModel,
      daily: calendar.rows.map(({ day }) => ({ day, cost: perDay.get(day) ?? 0 })),
      unpriced_models: [...unpriced],
      prices: [...used.values()].sort((a, b) => a.model.localeCompare(b.model)),
      prices_checked_at: list.checked_at,
    };
  }
}
