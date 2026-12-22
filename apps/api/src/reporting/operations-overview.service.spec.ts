import { afterEach, describe, expect, it, vi } from 'vitest';
import { OperationsOverviewService, OVERVIEW_TIMEZONE } from './operations-overview.service';

const todayRow = (patch: Record<string, unknown> = {}) => ({
  current_hour: 3, inbound_messages: 14, active_conversations: 6, customers: 5, contacts_shared: 3, ...patch,
});

const startedRow = (patch: Record<string, unknown> = {}) => ({
  new_conversations: 5, auto_replied: 4, forwarded: 2, held_back: 1, needs_manual_review: 1,
  reply_avg: '31.46', forward_avg: null, ...patch,
});

const database = (rows: { today?: unknown; started?: unknown; hourly?: unknown[]; categories?: unknown[]; sessions?: unknown; attention?: unknown; alerts?: unknown[] } = {}) => {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('current_hour')) return { rows: [rows.today ?? todayRow()] };
    if (sql.includes('UNION ALL')) return { rows: rows.hourly ?? [] };
    // The conversation facts mention INTAKE too, so these are matched before the sessions query.
    if (sql.includes('AS new_conversations')) return { rows: [rows.started ?? startedRow()] };
    if (sql.includes('GROUP BY category')) return { rows: rows.categories ?? [] };
    if (sql.includes("count(*) FILTER (WHERE status = 'INTAKE')")) return { rows: [rows.sessions ?? { collecting: 2, with_pic: 3, active: 1, quiet_after_contact: 4, taken_over: 5 }] };
    if (sql.includes('FROM conversation_alerts')) return { rows: rows.alerts ?? [] };
    return { rows: [rows.attention ?? { reply_failed: 0, forward_failed: 1, unrouted: 2, needs_manual_review: 1, unprocessed: 0 }] };
  });
  return { query };
};

const queue = (counts: Record<string, number> = { waiting: 1, delayed: 2, active: 0, failed: 5 }) => ({ getJobCounts: vi.fn().mockResolvedValue(counts) });

describe('OperationsOverviewService', () => {
  afterEach(() => { vi.useRealTimers(); delete process.env.FOLLOW_UP_REDIRECT_HOURS; });

  it('reports today, the open sessions, the last day\'s problems and the queue', async () => {
    const db = database({ categories: [{ category: 'SALES', total: 6 }, { category: 'OTHERS', total: 3 }] });
    const overview = await new OperationsOverviewService(db as never, queue() as never).overview();

    expect(overview.timezone).toBe(OVERVIEW_TIMEZONE);
    // Activity per message; everything else per conversation started today.
    expect(overview.today).toMatchObject({
      inbound_messages: 14, active_conversations: 6, customers: 5, contacts_shared: 3,
      new_conversations: 5, auto_replied: 4, forwarded: 2, held_back: 1, needs_manual_review: 1,
      reply_seconds_avg: 31.5, forward_seconds_avg: null,
    });
    expect(overview.sessions).toMatchObject({ collecting: 2, with_pic: 3, active: 1, quiet_after_contact: 4, taken_over: 5, quiet_window_hours: 24 });
    expect(overview.attention).toMatchObject({ forward_failed: 1, unrouted: 2 });
    expect(overview.queue).toEqual({ reachable: true, waiting: 1, delayed: 2, active: 0, failed: 5 });
    // Every category, busiest first, with the quiet ones as zeros.
    expect(overview.categories_today).toHaveLength(6);
    expect(overview.categories_today.slice(0, 2)).toEqual([{ category: 'SALES', total: 6 }, { category: 'OTHERS', total: 3 }]);
    expect(overview.categories_today.find((entry) => entry.category === 'HR')).toEqual({ category: 'HR', total: 0 });
  });

  it('lists the conversations with an alert, whatever ALERTS_ENABLED says', async () => {
    const at = new Date('2026-12-22T03:00:00Z');
    const db = database({ alerts: [{ conversation_id: 'c-1', reason: 'quiet_complaint', category: 'SALES', at, total: 7 }] });
    const overview = await new OperationsOverviewService(db as never, queue() as never).overview();
    expect(overview.attention).toMatchObject({
      customer_alerts: 7, alerts: [{ conversation_id: 'c-1', reason: 'quiet_complaint', category: 'SALES', at: at.toISOString() }],
    });
  });

  it('measures "today" in Jakarta time, not the server\'s', async () => {
    const db = database();
    await new OperationsOverviewService(db as never, queue() as never).overview();
    const timezoned = db.query.mock.calls.filter(([sql]) => String(sql).includes('AT TIME ZONE'));
    expect(timezoned.length).toBeGreaterThanOrEqual(3);
    for (const [, params] of timezoned) expect(params).toEqual([OVERVIEW_TIMEZONE]);
  });

  it('fills every hour up to the current one, including the empty ones', async () => {
    const db = database({ hourly: [{ hour: 1, kind: 'inbound', total: 4 }, { hour: 1, kind: 'replied', total: 3 }, { hour: 3, kind: 'forwarded', total: 2 }] });
    const overview = await new OperationsOverviewService(db as never, queue() as never).overview();
    expect(overview.hourly).toEqual([
      { hour: 0, inbound: 0, replied: 0, forwarded: 0 },
      { hour: 1, inbound: 4, replied: 3, forwarded: 0 },
      { hour: 2, inbound: 0, replied: 0, forwarded: 0 },
      { hour: 3, inbound: 0, replied: 0, forwarded: 2 },
    ]);
  });

  it('passes the quiet window to the session count, so it matches what the pipeline does', async () => {
    process.env.FOLLOW_UP_REDIRECT_HOURS = '12';
    const db = database();
    const overview = await new OperationsOverviewService(db as never, queue() as never).overview();
    const sessions = db.query.mock.calls.find(([sql]) => String(sql).includes("count(*) FILTER (WHERE status = 'INTAKE')"))!;
    expect(sessions[1]).toEqual([7, 12]);
    expect(overview.sessions.quiet_window_hours).toBe(12);
  });

  it('reports the queue unreachable instead of hanging when Redis does not answer', async () => {
    vi.useFakeTimers();
    const stuck = { getJobCounts: vi.fn(() => new Promise(() => {})) };
    const pending = new OperationsOverviewService(database() as never, stuck as never).overview();
    await vi.advanceTimersByTimeAsync(2500);
    expect((await pending).queue).toEqual({ reachable: false, waiting: 0, delayed: 0, active: 0, failed: 0 });
  });
});
