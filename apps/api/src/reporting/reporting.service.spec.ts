import { describe, expect, it, vi } from 'vitest';
import { conversationFactsCte } from './conversation-facts.sql';
import { ReportingService } from './reporting.service';

const totalsRow = (patch: Record<string, unknown> = {}) => ({
  conversations: 20, messages: 57, auto_replied: 16, forwarded: 15, held_back: 4, needs_manual_review: 3,
  reply_avg: 4.28, reply_p90: 9.1, reply_measured: 16,
  forward_avg: 6.51, forward_p90: 14.4, forward_measured: 15, ...patch,
});

const service = (totals: Record<string, unknown>, categories: unknown[], othersReasons: unknown[] = []) => {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes("WHERE category = 'OTHERS'")) return { rows: othersReasons };
    if (sql.includes('GROUP BY category')) return { rows: categories };
    return { rows: [totals] };
  });
  return { service: new ReportingService({ query } as never), query };
};

/** One summary runs six queries: totals, categories, the OTHERS breakdown, settled, resolvable and topics. */
const QUERIES_PER_SUMMARY = 6;

describe('ReportingService.summary — per conversation (2026-10-21)', () => {
  const categories = [
    { category: 'SALES', conversations: 12, messages: 44, auto_replied: 12, forwarded: 11, needs_manual_review: 0 },
    { category: 'OTHERS', conversations: 5, messages: 7, auto_replied: 1, forwarded: 1, needs_manual_review: 3 },
    { category: 'JOB', conversations: 3, messages: 6, auto_replied: 3, forwarded: 3, needs_manual_review: 0 },
  ];

  it('reports the PRD metrics over conversations, with messages only as context', async () => {
    const { service: reporting } = service(totalsRow(), categories);
    const summary = await reporting.summary(30);

    expect(summary.window_days).toBe(30);
    expect(summary.totals).toMatchObject({ conversations: 20, messages: 57, auto_replied: 16, forwarded: 15, held_back: 4, needs_manual_review: 3 });
    // 3 of 20 conversations opened with something the classifier could not place.
    expect(summary.totals.manual_review_rate).toBe(15);
    // 15 of the 16 conversations that were meant to reach a PIC did; 4 were kept back on purpose.
    expect(summary.totals.forward_rate).toBe(93.8);
    expect(summary.latency_seconds.inbound_to_auto_reply).toEqual({ average: 4.3, p90: 9.1, measured: 16 });
    expect(summary.latency_seconds.inbound_to_pic).toEqual({ average: 6.5, p90: 14.4, measured: 15 });
  });

  it('counts each conversation once, in one category, so the categories add up to the total', async () => {
    const { service: reporting } = service(totalsRow(), categories);
    const summary = await reporting.summary();
    expect(summary.categories.map((entry) => entry.category)).toEqual(['SALES', 'OTHERS', 'JOB', 'HR', 'SUPPLIER', 'EXIM']);
    expect(summary.categories[0]).toMatchObject({ category: 'SALES', conversations: 12, share: 60, messages: 44 });
    expect(summary.categories.reduce((sum, entry) => sum + entry.conversations, 0)).toBe(20);
    expect(summary.categories.find((entry) => entry.category === 'HR')).toMatchObject({ conversations: 0, share: 0 });
  });

  it('measures from the first customer message to the first reply and the first forward', async () => {
    const { query } = service(totalsRow(), categories);
    await new ReportingService({ query } as never).summary();
    const sql = String(query.mock.calls[0]![0]);
    expect(sql).toContain('first_reply_at - first_inbound_at');
    expect(sql).toContain('first_forward_at - first_inbound_at');
  });

  it('counts a conversation in the window it started in', async () => {
    const { query } = service(totalsRow(), categories);
    await new ReportingService({ query } as never).summary(7);
    const [sql, params] = query.mock.calls[0]!;
    expect(String(sql)).toContain('c.started_at >= now() - make_interval(days => $1)');
    expect(params).toEqual([7]);
  });

  it('returns zeroes and nulls on an empty window instead of NaN', async () => {
    const { service: reporting } = service(
      { conversations: 0, messages: 0, auto_replied: 0, forwarded: 0, held_back: 0, needs_manual_review: 0, reply_avg: null, reply_p90: null, reply_measured: 0, forward_avg: null, forward_p90: null, forward_measured: 0 },
      [],
    );
    const summary = await reporting.summary();
    expect(summary.totals).toMatchObject({ conversations: 0, manual_review_rate: 0, forward_rate: 0 });
    expect(summary.latency_seconds.inbound_to_auto_reply).toEqual({ average: null, p90: null, measured: 0 });
    expect(summary.categories.every((entry) => entry.conversations === 0 && entry.share === 0)).toBe(true);
  });

  it('breaks each category into its topics, the empty ones and the unspecified rest included', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('GROUP BY category, topic')) return { rows: [
        { category: 'INTERNAL_AUDIT', topic: 'theft', conversations: 3, email: 1 }, { category: 'INTERNAL_AUDIT', topic: 'old_kind', conversations: 1, email: 0 },
        { category: 'INTERNAL_AUDIT', topic: null, conversations: 2, email: 0 },
      ] };
      if (sql.includes('GROUP BY category')) return { rows: [{ category: 'INTERNAL_AUDIT', conversations: 6, email: 1, messages: 6, auto_replied: 6, forwarded: 6, needs_manual_review: 0 }] };
      return { rows: [totalsRow()] };
    });
    const catalog = { activeCodes: () => ['INTERNAL_AUDIT', 'JOB'], topics: () => [
      { id: '', category: 'INTERNAL_AUDIT', code: 'bribery', label: 'Suap', report_type: 'fraud' }, { id: '', category: 'INTERNAL_AUDIT', code: 'theft', label: 'Pencurian', report_type: 'fraud' },
    ] };
    const audit = (await new ReportingService({ query } as never, catalog as never).summary()).categories[0]!;
    expect(audit).toMatchObject({ category: 'INTERNAL_AUDIT', whatsapp: 5, email: 1 });
    expect(audit.topics).toEqual([
      { code: 'theft', label: 'Pencurian', group: 'Fraud, korupsi, kickback', conversations: 3, whatsapp: 2, email: 1 },
      { code: 'bribery', label: 'Suap', group: 'Fraud, korupsi, kickback', conversations: 0, whatsapp: 0, email: 0 },
      { code: 'old_kind', label: 'old kind', group: null, conversations: 1, whatsapp: 1, email: 0 },
      { code: null, label: null, group: null, conversations: 2, whatsapp: 2, email: 0 },
    ]);
    expect(audit.topics.reduce((sum, topic) => sum + topic.conversations, 0)).toBe(audit.conversations);
  });

  it('clamps a hostile window parameter', async () => {
    const { service: reporting, query } = service(totalsRow(), categories);
    await reporting.summary(-5);
    expect(query.mock.calls[0]![1]).toEqual([30]);
    await reporting.summary(10_000);
    expect(query.mock.calls[QUERIES_PER_SUMMARY]![1]).toEqual([365]);
  });

  it('breaks the OTHERS conversations into their six reasons, including the ones with no traffic', async () => {
    const { service: reporting } = service(totalsRow(), categories, [
      { others_reason: 'spam', total: 6, auto_replied: 0 },
      { others_reason: 'out_of_scope', total: 3, auto_replied: 3 },
      { others_reason: 'unclear', total: 1, auto_replied: 0 },
    ]);
    const summary = await reporting.summary();

    expect(summary.others_reasons.map((entry) => entry.reason))
      .toEqual(['spam', 'out_of_scope', 'unclear', 'greeting', 'media_no_caption', 'admin']);
    expect(summary.others_reasons[0]).toMatchObject({ reason: 'spam', total: 6, share_of_others: 60, auto_replied: 0 });
    expect(summary.others_reasons.find((entry) => entry.reason === 'admin')).toMatchObject({ total: 0, share_of_others: 0 });
  });
});

describe('conversationFactsCte', () => {
  const sql = conversationFactsCte('$START');

  it('takes the category from the matter first, then an intake, then the last business message', () => {
    const labelled = sql.slice(sql.indexOf('CROSS JOIN LATERAL'), sql.indexOf(') labelled'));
    const order = ["wc.conversation_state->'matter'->>'category'", "WHEN wc.status = 'INTAKE' THEN COALESCE(wc.conversation_state->'intake'->>'category', 'SALES')", 'business.category', "'OTHERS'"]
      .map((part) => labelled.indexOf(part));
    expect(order.every((position) => position > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(sql).toContain('labelled.category,');
  });

  it('judges review on the opening message, skipping a greeting in front of it, and leaves out conversations with nothing classified', () => {
    expect(sql).toContain('COALESCE(first_message.needs_manual_review, false) AS needs_review');
    // "halo" is always low-confidence; the question after it is what the conversation opened with.
    expect(sql).toContain("COALESCE(mc.others_reason = 'greeting', false) ASC, m.created_at ASC");
    expect(sql).toContain('ON totals.messages > 0');
    expect(sql).toContain('c.started_at >= $START');
  });

  it('opens a conversation about a real category with its first message of that kind (2026-10-30)', () => {
    // Three uncaptioned videos explained as a supplier's offer: SUPPLIER, opened by the explanation.
    const opening = sql.slice(sql.indexOf(') labelled'), sql.indexOf(') first_message'));
    expect(opening).toContain("ORDER BY (labelled.category <> 'OTHERS' AND mc.category = 'OTHERS') ASC,");
    // The greeting rule still applies after it, and an OTHERS conversation keeps the old opening.
    expect(opening.indexOf("labelled.category <> 'OTHERS'")).toBeLessThan(opening.indexOf("mc.others_reason = 'greeting'"));
  });

  it('treats withheld messages and quiet follow-ups as kept back, not as misses', () => {
    expect(sql).toContain("mc.forward_status = 'WITHHELD' OR (mc.label_source = 'conversation' AND mc.forward_status = 'SKIPPED')");
  });
});
