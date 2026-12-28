import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Queue } from 'bullmq';
import { QUEUES, type MessageCategory } from '@integra/shared';
import { DatabaseService } from '../database/database.service';
import { CategoryCatalogService, reportedCategories } from '../rules/category-catalog.service';
import { followUpRedirectHours } from '../intake/conversation-session.service';
import type { DataScope } from '../auth/departments';
import { categoryInScopeSql, conversationInScopeSql, departmentsOf, scopeParameter } from '../channels/conversation-scope';
import { notAnsweredSql } from '../channels/reply-recovery';
import { conversationFactsCte } from './conversation-facts.sql';

/**
 * "Today" is the business day in Indonesia, not the server's UTC day: a Jakarta morning would
 * otherwise be split across two days, and the hourly chart would be seven hours off.
 */
export const OVERVIEW_TIMEZONE = 'Asia/Jakarta';
/** Open sessions older than this are history, not workload. */
const OPEN_SESSION_DAYS = 7;
/** Longer than the inbound quiet period plus a normal pass, so a message still in flight is not counted as stuck. */
const UNPROCESSED_GRACE_MINUTES = 2;
const QUEUE_TIMEOUT_MS = 2000;

export interface OperationsOverview {
  generated_at: string;
  timezone: string;
  /** The departments the figures cover (Tahap 3), or null for every conversation. The queue is always global. */
  departments: string[] | null;
  /**
   * Activity (messages, conversations and customers active today) is counted per message. Every
   * other figure is counted per conversation STARTED today, in one category each (2026-10-21),
   * exactly as Reporting counts them.
   */
  today: {
    inbound_messages: number;
    active_conversations: number;
    customers: number;
    /** Conversations that started today and had a message classified. */
    new_conversations: number;
    /** Of those, how many got a reply, reached a PIC, were kept back on purpose, or need review. */
    auto_replied: number;
    forwarded: number;
    held_back: number;
    needs_manual_review: number;
    /** Conversations that ended today with the customer holding a PIC's contact. */
    contacts_shared: number;
    /** First message to first reply, and to first forward (Sales intake included). */
    reply_seconds_avg: number | null;
    forward_seconds_avg: number | null;
  };
  /** Hour 0 to the current hour in OVERVIEW_TIMEZONE, with the empty hours filled in. Per message. */
  hourly: Array<{ hour: number; inbound: number; replied: number; forwarded: number }>;
  /** Conversations started today, one category each. */
  categories_today: Array<{ category: MessageCategory; total: number }>;
  sessions: {
    collecting: number;
    with_pic: number;
    active: number;
    quiet_after_contact: number;
    /** Held by an admin from the dashboard: the bot neither answers nor forwards until it closes. */
    taken_over: number;
    quiet_window_hours: number;
    open_session_days: number;
  };
  /** The last 24 hours: what someone should look at, in the order it is worth looking at. */
  attention: {
    /** Conversations whose reply never arrived and which nobody at Integra has either, however old. */
    not_answered: number;
    /** Replies the gateway has not taken yet; sent by themselves once it does. */
    replies_waiting: number;
    reply_failed: number;
    forward_failed: number;
    unrouted: number;
    unprocessed: number;
    needs_manual_review: number;
    /** Conversations with an alert: a complaint after the PIC's contact went out, for example. */
    customer_alerts: number;
    /** The newest of them, one entry per conversation, so each can be opened from Overview. */
    alerts: ConversationAlertSummary[];
  };
  queue: { reachable: boolean; waiting: number; delayed: number; active: number; failed: number };
}

export interface ConversationAlertSummary {
  conversation_id: string;
  /** ConversationAlertReason. */
  reason: string;
  category: string | null;
  at: string;
}

/** How many alerted conversations Overview lists; `customer_alerts` counts all of them. */
const ALERTS_LISTED = 5;

const DAY_START = `(date_trunc('day', now() AT TIME ZONE $1::text) AT TIME ZONE $1::text)`;

/**
 * ` AND <the conversation is in the caller's departments>`, or nothing for a caller without a
 * limit, so their queries stay exactly as they were (Tahap 3 of docs/DEPARTMENT-SCOPING-PLAN.md).
 * `param` is the placeholder that holds the departments in that query.
 */
const andInScope = (scoped: boolean, idExpr: string, param: string) => (scoped ? ` AND ${conversationInScopeSql(idExpr, param)}` : '');

/** Today's activity, per message: what came in, from how many conversations and customers. */
const todaySql = (scoped: boolean) => `
  WITH b AS (SELECT ${DAY_START} AS day_start)
  SELECT
    extract(hour FROM now() AT TIME ZONE $1::text)::int AS current_hour,
    (SELECT count(*) FROM conversation_messages m WHERE m.direction = 'INBOUND' AND m.created_at >= b.day_start${andInScope(scoped, 'm.conversation_id', '$2')})::int AS inbound_messages,
    (SELECT count(DISTINCT m.conversation_id) FROM conversation_messages m WHERE m.direction = 'INBOUND' AND m.created_at >= b.day_start${andInScope(scoped, 'm.conversation_id', '$2')})::int AS active_conversations,
    (SELECT count(DISTINCT c.contact_id) FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE m.direction = 'INBOUND' AND m.created_at >= b.day_start${andInScope(scoped, 'm.conversation_id', '$2')})::int AS customers,
    (SELECT count(*) FROM conversations c
      WHERE c.conversation_state->'matter'->>'contact_closed' = 'true'
        AND (c.conversation_state->'matter'->>'handed_over_at')::timestamptz >= b.day_start${andInScope(scoped, 'c.id', '$2')})::int AS contacts_shared
  FROM b
`;

const FACTS_TODAY = `WITH ${conversationFactsCte(DAY_START)}`;
/** facts already carries the conversation's one category, so no lookup is needed there. */
const factsWhere = (scoped: boolean) => (scoped ? `WHERE ${categoryInScopeSql('facts.category', '$2', 'facts.id')}` : '');

/** Conversations started today, counted the way Reporting counts them. */
const newConversationsSql = (scoped: boolean) => `${FACTS_TODAY}
  SELECT
    count(*)::int AS new_conversations,
    count(*) FILTER (WHERE replied)::int AS auto_replied,
    count(*) FILTER (WHERE forwarded)::int AS forwarded,
    count(*) FILTER (WHERE held_back AND NOT forwarded)::int AS held_back,
    count(*) FILTER (WHERE needs_review)::int AS needs_manual_review,
    avg(EXTRACT(EPOCH FROM (first_reply_at - first_inbound_at))) FILTER (WHERE first_reply_at IS NOT NULL) AS reply_avg,
    avg(EXTRACT(EPOCH FROM (first_forward_at - first_inbound_at))) FILTER (WHERE first_forward_at IS NOT NULL) AS forward_avg
  FROM facts
  ${factsWhere(scoped)}
`;

const hourlySql = (scoped: boolean) => `
  WITH b AS (SELECT ${DAY_START} AS day_start),
  events AS (
    SELECT m.created_at AS at, 'inbound' AS kind FROM conversation_messages m, b WHERE m.direction = 'INBOUND' AND m.created_at >= b.day_start${andInScope(scoped, 'm.conversation_id', '$2')}
    UNION ALL SELECT mc.auto_replied_at, 'replied' FROM message_categorizations mc, b WHERE mc.auto_replied_at >= b.day_start${andInScope(scoped, 'mc.conversation_id', '$2')}
    UNION ALL SELECT mc.forwarded_at, 'forwarded' FROM message_categorizations mc, b WHERE mc.forwarded_at >= b.day_start${andInScope(scoped, 'mc.conversation_id', '$2')}
  )
  SELECT extract(hour FROM at AT TIME ZONE $1::text)::int AS hour, kind, count(*)::int AS total FROM events GROUP BY 1, 2
`;

const categoriesSql = (scoped: boolean) => `${FACTS_TODAY}
  SELECT category, count(*)::int AS total
  FROM facts
  ${factsWhere(scoped)}
  GROUP BY category
`;

const sessionsSql = (scoped: boolean) => `
  SELECT
    count(*) FILTER (WHERE status = 'INTAKE')::int AS collecting,
    count(*) FILTER (WHERE status = 'HANDED_OVER' AND last_message_at >= now() - make_interval(days => $1))::int AS with_pic,
    -- A conversation whose latest message was kept from the PIC on purpose (a "halo", an OTP) is
    -- not waiting on anyone.
    count(*) FILTER (WHERE status = 'AI_ACTIVE' AND last_message_at >= now() - make_interval(days => $1)
      AND COALESCE((SELECT mc.forward_status FROM message_categorizations mc
        WHERE mc.conversation_id = conversations.id ORDER BY mc.classified_at DESC LIMIT 1), '') <> 'WITHHELD')::int AS active,
    -- CONTACT_SENT past its window is waiting for the sweeper, not quiet any more.
    count(*) FILTER (WHERE status = 'CONTACT_SENT'
      AND GREATEST((conversation_state->'matter'->>'handed_over_at')::timestamptz, last_message_at)
        > now() - make_interval(secs => $2::numeric * 3600))::int AS quiet_after_contact,
    -- However old: a taken-over conversation stays open until a person closes it.
    count(*) FILTER (WHERE status = 'TAKEN_OVER')::int AS taken_over
  FROM conversations${scoped ? `
  WHERE ${conversationInScopeSql('conversations.id', '$3')}` : ''}
`;

const attentionSql = (scoped: boolean) => `
  SELECT
    count(*) FILTER (WHERE auto_reply_status = 'FAILED')::int AS reply_failed,
    count(*) FILTER (WHERE forward_status = 'FAILED')::int AS forward_failed,
    count(*) FILTER (WHERE forward_status = 'UNROUTED')::int AS unrouted,
    count(*) FILTER (WHERE needs_manual_review)::int AS needs_manual_review,
    (SELECT count(*) FROM conversation_messages m
      WHERE m.direction = 'INBOUND' AND m.processed_in_message_id IS NULL
        AND m.created_at >= now() - interval '24 hours'
        AND m.created_at < now() - make_interval(mins => $1)${andInScope(scoped, 'm.conversation_id', '$2')})::int AS unprocessed,
    (SELECT count(*) FROM message_categorizations p
      WHERE p.pending_turn IS NOT NULL AND p.auto_reply_status = 'FAILED'${andInScope(scoped, 'p.conversation_id', '$2')})::int AS replies_waiting,
    (SELECT count(*) FROM conversations nc WHERE ${notAnsweredSql('nc')}${andInScope(scoped, 'nc.id', '$2')})::int AS not_answered
  FROM message_categorizations
  WHERE classified_at >= now() - interval '24 hours'${andInScope(scoped, 'message_categorizations.conversation_id', '$2')}
`;

const alertsSql = (scoped: boolean) => `
  WITH latest AS (
    SELECT DISTINCT ON (a.conversation_id) a.conversation_id, a.reason, a.created_at
    FROM conversation_alerts a
    WHERE a.created_at >= now() - interval '24 hours'${andInScope(scoped, 'a.conversation_id', '$2')}
    ORDER BY a.conversation_id, a.created_at DESC
  )
  SELECT latest.conversation_id, latest.reason, latest.created_at AS at, count(*) OVER ()::int AS total,
         (SELECT mc.category FROM message_categorizations mc WHERE mc.conversation_id = latest.conversation_id
          ORDER BY mc.classified_at DESC LIMIT 1) AS category
  FROM latest ORDER BY latest.created_at DESC LIMIT $1
`;

/** Every query twice: as it always was, and limited to departments. Built once, at load. */
const SQL = {
  all: {
    today: todaySql(false), started: newConversationsSql(false), hourly: hourlySql(false),
    categories: categoriesSql(false), sessions: sessionsSql(false), attention: attentionSql(false),
    alerts: alertsSql(false),
  },
  scoped: {
    today: todaySql(true), started: newConversationsSql(true), hourly: hourlySql(true),
    categories: categoriesSql(true), sessions: sessionsSql(true), attention: attentionSql(true),
    alerts: alertsSql(true),
  },
};

/**
 * The live state of the assistant: today's traffic, the sessions it is holding, and anything
 * that went wrong in the last day. Reporting answers "how are we doing over a month"; this
 * answers "is anything stuck right now".
 */
@Injectable()
export class OperationsOverviewService {
  private readonly logger = new Logger(OperationsOverviewService.name);

  constructor(
    private readonly database: DatabaseService,
    @Optional() @InjectQueue(QUEUES.incoming) private readonly queue?: Queue,
    @Optional() private readonly catalog?: CategoryCatalogService,
  ) {}

  /**
   * `scope` is the caller's departments (Tahap 3). Limited to departments, every figure counts
   * only their conversations, and a message or conversation not classified yet counts for nobody
   * but a caller without a limit, as in the Conversations list. The worker queue is not customer
   * data and is reported to everyone.
   */
  async overview(scope: DataScope = { all: true }): Promise<OperationsOverview> {
    const quietHours = followUpRedirectHours();
    const departments = departmentsOf(scope);
    const limit = scopeParameter(scope);
    const sql = limit ? SQL.scoped : SQL.all;
    const plus = (params: unknown[]) => (limit ? [...params, limit] : params);
    const [today, started, hourly, categories, sessions, attention, alerts, queue] = await Promise.all([
      this.database.query<Record<string, string | number | null>>(sql.today, plus([OVERVIEW_TIMEZONE])),
      this.database.query<Record<string, string | number | null>>(sql.started, plus([OVERVIEW_TIMEZONE])),
      this.database.query<{ hour: number; kind: 'inbound' | 'replied' | 'forwarded'; total: number }>(sql.hourly, plus([OVERVIEW_TIMEZONE])),
      this.database.query<{ category: MessageCategory; total: number }>(sql.categories, plus([OVERVIEW_TIMEZONE])),
      this.database.query<Record<string, number>>(sql.sessions, plus([OPEN_SESSION_DAYS, quietHours])),
      this.database.query<Record<string, number>>(sql.attention, plus([UNPROCESSED_GRACE_MINUTES])),
      this.database.query<{ conversation_id: string; reason: string; category: string | null; at: Date | string; total: number }>(sql.alerts, plus([ALERTS_LISTED])),
      this.queueCounts(),
    ]);
    const day = today.rows[0] ?? {};
    const fresh = started.rows[0] ?? {};
    const open = sessions.rows[0] ?? {};
    const issues = attention.rows[0] ?? {};

    return {
      generated_at: new Date().toISOString(),
      timezone: OVERVIEW_TIMEZONE,
      departments,
      today: {
        inbound_messages: this.int(day.inbound_messages),
        active_conversations: this.int(day.active_conversations),
        customers: this.int(day.customers),
        new_conversations: this.int(fresh.new_conversations),
        auto_replied: this.int(fresh.auto_replied),
        forwarded: this.int(fresh.forwarded),
        held_back: this.int(fresh.held_back),
        needs_manual_review: this.int(fresh.needs_manual_review),
        contacts_shared: this.int(day.contacts_shared),
        reply_seconds_avg: this.seconds(fresh.reply_avg),
        forward_seconds_avg: this.seconds(fresh.forward_avg),
      },
      hourly: this.hours(this.int(day.current_hour), hourly.rows),
      // Every category is listed, so a desk that went quiet today shows as a zero, not a gap.
      // Limited to departments, only those.
      categories_today: reportedCategories(this.catalog?.activeCodes(), categories.rows.map((row) => row.category), departments).map((category) => ({
        category,
        total: this.int(categories.rows.find((row) => row.category === category)?.total),
      })).sort((a, b) => b.total - a.total),
      sessions: {
        collecting: this.int(open.collecting),
        with_pic: this.int(open.with_pic),
        active: this.int(open.active),
        quiet_after_contact: this.int(open.quiet_after_contact),
        taken_over: this.int(open.taken_over),
        quiet_window_hours: quietHours,
        open_session_days: OPEN_SESSION_DAYS,
      },
      attention: {
        not_answered: this.int(issues.not_answered),
        replies_waiting: this.int(issues.replies_waiting),
        reply_failed: this.int(issues.reply_failed),
        forward_failed: this.int(issues.forward_failed),
        unrouted: this.int(issues.unrouted),
        unprocessed: this.int(issues.unprocessed),
        needs_manual_review: this.int(issues.needs_manual_review),
        customer_alerts: this.int(alerts.rows[0]?.total),
        alerts: alerts.rows.map((row) => ({
          conversation_id: row.conversation_id, reason: row.reason, category: row.category ?? null, at: new Date(row.at).toISOString(),
        })),
      },
      queue,
    };
  }

  private hours(currentHour: number, rows: Array<{ hour: number; kind: string; total: number }>) {
    const last = Math.min(Math.max(currentHour, 0), 23);
    return Array.from({ length: last + 1 }, (_, hour) => {
      const count = (kind: string) => this.int(rows.find((row) => this.int(row.hour) === hour && row.kind === kind)?.total);
      return { hour, inbound: count('inbound'), replied: count('replied'), forwarded: count('forwarded') };
    });
  }

  /**
   * BullMQ waits for Redis indefinitely rather than failing, so an unreachable Redis would hang
   * the whole overview. The counts get two seconds; past that the queue is reported unreachable.
   */
  private async queueCounts(): Promise<OperationsOverview['queue']> {
    const unreachable = { reachable: false, waiting: 0, delayed: 0, active: 0, failed: 0 };
    if (!this.queue) return unreachable;
    let timer: NodeJS.Timeout | undefined;
    try {
      const counts = await Promise.race([
        this.queue.getJobCounts('waiting', 'delayed', 'active', 'failed'),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), QUEUE_TIMEOUT_MS); }),
      ]);
      return {
        reachable: true,
        waiting: this.int(counts.waiting), delayed: this.int(counts.delayed),
        active: this.int(counts.active), failed: this.int(counts.failed),
      };
    } catch (error) {
      this.logger.warn(`Queue counts unavailable: ${error instanceof Error ? error.message : String(error)}`);
      return unreachable;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private int(value: unknown): number {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  /** null means "nothing measured yet", which must not collapse into a misleading 0 s. */
  private seconds(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.round(parsed * 10) / 10 : null;
  }
}
