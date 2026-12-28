import type { DatabaseService } from '../database/database.service';

/** How far back to look: 30 days unless asked, a year at most, or `all` back to the first recorded call. */
export async function usageDays(database: Pick<DatabaseService, 'query'>, asked: number | 'all'): Promise<number> {
  if (asked !== 'all') return Number.isFinite(asked) && asked > 0 ? Math.min(Math.trunc(asked), 365) : 30;
  const first = (await database.query<{ days: number | null }>('SELECT ceil(extract(epoch FROM now() - min(at)) / 86400)::int AS days FROM llm_usage')).rows[0]?.days;
  return Math.max(1, first ?? 1);
}

export const askedDays = (days?: string): number | 'all' => (days === 'all' ? 'all' : days ? Number(days) : 30);
