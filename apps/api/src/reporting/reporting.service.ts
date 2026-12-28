import { Injectable, Optional } from '@nestjs/common';
import { OTHERS_REASONS, type MessageCategory, type OthersReason } from '@integra/shared';
import { DatabaseService } from '../database/database.service';
import type { DataScope } from '../auth/departments';
import { categoryInScopeSql, departmentsOf, scopeParameter } from '../channels/conversation-scope';
import { REPORT_TYPE } from '../orchestrator/misconduct-report';
import { conversationCategoryJoins } from './conversation-category.sql';
import { CategoryCatalogService, reportedCategories } from '../rules/category-catalog.service';
import { conversationFactsCte } from './conversation-facts.sql';

/**
 * The PRD success metrics, counted per CONVERSATION (2026-10-21): every conversation that started
 * in the window, in exactly one category. Message counts are kept alongside, as context only.
 */
export interface ReportingSummary {
  window_days: number;
  /**
   * The departments the figures cover (Tahap 3 of docs/DEPARTMENT-SCOPING-PLAN.md), or null for
   * every conversation. Limited to departments, OTHERS is left out with its breakdown.
   */
  departments: string[] | null;
  totals: {
    /** Conversations that started in the window and had at least one message classified. */
    conversations: number;
    /** Classified messages in those conversations. Context, not a metric. */
    messages: number;
    /** Conversations that received at least one reply from the assistant. */
    auto_replied: number;
    /** Conversations at least one message of which reached a PIC. */
    forwarded: number;
    /**
     * Conversations kept from the PIC on purpose throughout: greetings, spam and OTPs the policy
     * withholds, and follow-ups after the PIC's contact. Left out of the forward rate.
     */
    held_back: number;
    /** Conversations whose opening message (the first that is not a greeting) the classifier could not place confidently. */
    needs_manual_review: number;
    /** Proxy for the PRD's misrouted rate. */
    manual_review_rate: number;
    forward_rate: number;
  };
  /**
   * From the customer's first message to the assistant's first reply, and to the first forward to
   * a PIC. The second includes the Sales intake: it is how long a buyer waited for a person.
   */
  latency_seconds: {
    inbound_to_auto_reply: { average: number | null; p90: number | null; measured: number };
    inbound_to_pic: { average: number | null; p90: number | null; measured: number };
  };
  categories: Array<{
    category: MessageCategory;
    conversations: number;
    share: number;
    messages: number;
    auto_replied: number;
    forwarded: number;
    needs_manual_review: number;
    /** Closed inside the window, whenever they started. Counted from migration 031 on. */
    closed: number;
    /** Marked resolved inside the window; null where the category has no Resolved button. */
    resolved: number | null;
    whatsapp: number;
    email: number;
    /**
     * What those conversations were about, one topic each: the category's whole list, then any topic
     * since taken off it, then `null` for those without one, which is every conversation from before
     * 2026-12-23. Empty for a category without a list and without any counted.
     */
    topics: Array<{ code: string | null; label: string | null; group: string | null; conversations: number; whatsapp: number; email: number }>;
  }>;
  /**
   * How the OTHERS conversations break down, by the reason their opening message was filed under.
   * This is the number the split exists to produce: how many real requests were turned away, and
   * how many were simply unreadable.
   */
  others_reasons: Array<{ reason: OthersReason; total: number; share_of_others: number; auto_replied: number }>;
}

const WINDOW_START = 'now() - make_interval(days => $1)';
const FACTS = `WITH ${conversationFactsCte(WINDOW_START)}`;

/** Only the caller's departments, by the conversation's one category; nothing for no limit. */
const scopeWhere = (scoped: boolean) => (scoped ? `WHERE ${categoryInScopeSql('counted.category', '$2', 'counted.id')}` : '');

const totalsSql = (scoped: boolean) => `${FACTS}
  SELECT
    count(*)::int AS conversations,
    COALESCE(sum(messages), 0)::int AS messages,
    count(*) FILTER (WHERE replied)::int AS auto_replied,
    count(*) FILTER (WHERE forwarded)::int AS forwarded,
    count(*) FILTER (WHERE held_back AND NOT forwarded)::int AS held_back,
    count(*) FILTER (WHERE needs_review)::int AS needs_manual_review,
    avg(EXTRACT(EPOCH FROM (first_reply_at - first_inbound_at))) FILTER (WHERE first_reply_at IS NOT NULL) AS reply_avg,
    percentile_cont(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (first_reply_at - first_inbound_at)))
      FILTER (WHERE first_reply_at IS NOT NULL) AS reply_p90,
    count(*) FILTER (WHERE first_reply_at IS NOT NULL)::int AS reply_measured,
    avg(EXTRACT(EPOCH FROM (first_forward_at - first_inbound_at))) FILTER (WHERE first_forward_at IS NOT NULL) AS forward_avg,
    percentile_cont(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (first_forward_at - first_inbound_at)))
      FILTER (WHERE first_forward_at IS NOT NULL) AS forward_p90,
    count(*) FILTER (WHERE first_forward_at IS NOT NULL)::int AS forward_measured
  FROM facts counted
  ${scopeWhere(scoped)}
`;

const categoriesSql = (scoped: boolean) => `${FACTS}
  SELECT
    category,
    count(*)::int AS conversations,
    count(*) FILTER (WHERE by_email)::int AS email,
    COALESCE(sum(messages), 0)::int AS messages,
    count(*) FILTER (WHERE replied)::int AS auto_replied,
    count(*) FILTER (WHERE forwarded)::int AS forwarded,
    count(*) FILTER (WHERE needs_review)::int AS needs_manual_review
  FROM facts counted
  ${scopeWhere(scoped)}
  GROUP BY category
`;

const topicsSql = (scoped: boolean) => `${FACTS}
  SELECT category, topic, count(*)::int AS conversations, count(*) FILTER (WHERE by_email)::int AS email
  FROM facts counted
  ${scopeWhere(scoped)}
  GROUP BY category, topic
`;
const TOPICS_SQL = topicsSql(false);
const SCOPED_TOPICS_SQL = topicsSql(true);

/**
 * Conversations closed, and marked resolved, inside the window, whenever they started: "how much
 * did we settle this month" is about when it was settled. By the same one category as the rest.
 */
const settledSql = (scoped: boolean) => `
  SELECT category, count(*) FILTER (WHERE closed)::int AS closed, count(*) FILTER (WHERE resolved)::int AS resolved
  FROM (
    SELECT c.id, labelled.category, c.closed_at >= ${WINDOW_START} AS closed, c.resolved_at >= ${WINDOW_START} AS resolved
    FROM conversations c
    ${conversationCategoryJoins('c')}
    WHERE (c.closed_at >= ${WINDOW_START} OR c.resolved_at >= ${WINDOW_START})
      AND EXISTS (SELECT 1 FROM message_categorizations x WHERE x.conversation_id = c.id)
  ) counted
  ${scopeWhere(scoped)}
  GROUP BY category
`;
const SETTLED_SQL = settledSql(false);
const SCOPED_SETTLED_SQL = settledSql(true);
const RESOLVABLE_SQL = 'SELECT code FROM message_categories WHERE resolvable';

const TOTALS_SQL = totalsSql(false);
const SCOPED_TOTALS_SQL = totalsSql(true);
const CATEGORIES_SQL = categoriesSql(false);
const SCOPED_CATEGORIES_SQL = categoriesSql(true);

const OTHERS_REASONS_SQL = `${FACTS}
  SELECT
    COALESCE(others_reason, 'unclear') AS others_reason,
    count(*)::int AS total,
    count(*) FILTER (WHERE replied)::int AS auto_replied
  FROM facts
  WHERE category = 'OTHERS'
  GROUP BY 1
`;

interface TopicRow { category: string; topic: string | null; conversations: number; email: number }

@Injectable()
export class ReportingService {
  constructor(private readonly database: DatabaseService, @Optional() private readonly catalog?: CategoryCatalogService) {}

  /**
   * `scope` is the caller's departments (Tahap 3). Limited to departments, every figure covers
   * only their conversations, so a Sales account's report equals the full report filtered to
   * SALES. OTHERS is in no department, so its breakdown is not read at all.
   */
  async summary(windowDays = 30, scope: DataScope = { all: true }): Promise<ReportingSummary> {
    const days = Number.isFinite(windowDays) && windowDays > 0 ? Math.min(Math.trunc(windowDays), 365) : 30;
    const departments = departmentsOf(scope);
    const limit = scopeParameter(scope);
    const params = limit ? [days, limit] : [days];
    const [totals, categories, othersReasons, settled, resolvable, topics] = await Promise.all([
      this.database.query<Record<string, string | number | null>>(limit ? SCOPED_TOTALS_SQL : TOTALS_SQL, params),
      this.database.query<{ category: MessageCategory; conversations: number; messages: number; auto_replied: number; forwarded: number; needs_manual_review: number; email: number }>(limit ? SCOPED_CATEGORIES_SQL : CATEGORIES_SQL, params),
      departments
        ? Promise.resolve({ rows: [] as Array<{ others_reason: OthersReason; total: number; auto_replied: number }> })
        : this.database.query<{ others_reason: OthersReason; total: number; auto_replied: number }>(OTHERS_REASONS_SQL, [days]),
      this.database.query<{ category: string; closed: number; resolved: number }>(limit ? SCOPED_SETTLED_SQL : SETTLED_SQL, params),
      this.database.query<{ code: string }>(RESOLVABLE_SQL),
      this.database.query<TopicRow>(limit ? SCOPED_TOPICS_SQL : TOPICS_SQL, params),
    ]);
    const row = totals.rows[0] ?? {};
    const conversations = this.int(row.conversations);
    const heldBack = this.int(row.held_back);
    const settledBy = new Map(settled.rows.map((entry) => [entry.category, entry]));
    const resolvableCodes = new Set(resolvable.rows.map((entry) => entry.code));
    const byCategory = new Map(categories.rows.map((entry) => [entry.category, entry]));

    return {
      window_days: days,
      departments,
      totals: {
        conversations,
        messages: this.int(row.messages),
        auto_replied: this.int(row.auto_replied),
        forwarded: this.int(row.forwarded),
        held_back: heldBack,
        needs_manual_review: this.int(row.needs_manual_review),
        manual_review_rate: this.rate(this.int(row.needs_manual_review), conversations),
        forward_rate: this.rate(this.int(row.forwarded), conversations - heldBack),
      },
      latency_seconds: {
        inbound_to_auto_reply: { average: this.seconds(row.reply_avg), p90: this.seconds(row.reply_p90), measured: this.int(row.reply_measured) },
        inbound_to_pic: { average: this.seconds(row.forward_avg), p90: this.seconds(row.forward_p90), measured: this.int(row.forward_measured) },
      },
      // Every category is listed, including the ones with no traffic — a silent category is a signal.
      // Limited to departments, only those: another department's zero is not this caller's signal.
      categories: reportedCategories(this.catalog?.activeCodes(), [...categories.rows, ...settled.rows].map((entry) => entry.category), departments).map((category) => {
        const entry = byCategory.get(category);
        const count = this.int(entry?.conversations);
        return {
          category,
          conversations: count,
          share: this.rate(count, conversations),
          messages: this.int(entry?.messages),
          auto_replied: this.int(entry?.auto_replied),
          forwarded: this.int(entry?.forwarded),
          needs_manual_review: this.int(entry?.needs_manual_review),
          closed: this.int(settledBy.get(category)?.closed),
          // Null where nobody can press Resolved, so an unused button does not read as "none settled".
          resolved: resolvableCodes.has(category) || settledBy.get(category)?.resolved ? this.int(settledBy.get(category)?.resolved) : null,
          whatsapp: count - this.int(entry?.email),
          email: this.int(entry?.email),
          topics: this.topicBreakdown(category, topics.rows.filter((row) => row.category === category)),
        };
      }).sort((a, b) => b.conversations - a.conversations),
      others_reasons: departments ? [] : this.othersBreakdown(othersReasons.rows),
    };
  }

  /**
   * Every reason is listed, including the ones with no traffic. A decline count that suddenly
   * climbs, or an `unclear` pile that dwarfs the rest, is the signal this breakdown exists for —
   * and a reason that never appears at all says the classifier is not using it.
   */
  private othersBreakdown(rows: Array<{ others_reason: OthersReason; total: number; auto_replied: number }>) {
    const byReason = new Map(rows.map((row) => [row.others_reason, row]));
    const othersTotal = rows.reduce((sum, row) => sum + this.int(row.total), 0);
    return OTHERS_REASONS.map((reason) => {
      const total = this.int(byReason.get(reason)?.total);
      return {
        reason,
        total,
        share_of_others: this.rate(total, othersTotal),
        auto_replied: this.int(byReason.get(reason)?.auto_replied),
      };
    }).sort((a, b) => b.total - a.total);
  }

  /** The whole list is shown, zeros included: no bribery reported is an answer too. */
  private topicBreakdown(category: string, rows: TopicRow[]): ReportingSummary['categories'][number]['topics'] {
    const listed = (this.catalog?.topics() ?? []).filter((topic) => topic.category === category);
    if (!listed.length && !rows.some((row) => row.topic)) return [];
    const counted = (code: string | null) => {
      const row = rows.find((entry) => entry.topic === code);
      const conversations = this.int(row?.conversations);
      return { conversations, whatsapp: conversations - this.int(row?.email), email: this.int(row?.email) };
    };
    const known = new Set<string | null>([null, ...listed.map((topic) => topic.code)]);
    return [
      ...listed.map((topic) => ({
        code: topic.code, label: topic.label, group: topic.report_type ? REPORT_TYPE[topic.report_type].label : null, ...counted(topic.code),
      })).sort((a, b) => b.conversations - a.conversations),
      ...rows.filter((row) => !known.has(row.topic)).map((row) => ({ code: row.topic, label: row.topic!.replace(/_/g, ' '), group: null, ...counted(row.topic) })),
      ...(rows.some((row) => row.topic === null) ? [{ code: null, label: null, group: null, ...counted(null) }] : []),
    ];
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

  private rate(part: number, whole: number): number {
    return whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0;
  }
}
