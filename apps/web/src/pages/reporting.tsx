import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, ListTree, Table2 } from 'lucide-react';
import {
  Alert, BarChart, Card, DataTable, Empty, Segmented, StatTile, StatusPill, categoryColor, categoryTone, type DataTableColumn,
} from '../components';
import { useAuth } from '../auth';
import { canSeeModelUsage, inScope } from '../departments';
import { api } from '../lib';
import { TopicsCard, type TopicRow } from './reporting-topics';
import { ModelUsageCard } from './reporting-model-usage';
import { t } from '../i18n/t.ts';

/** Every figure here counts conversations, one category each; messages are context only. */
type Summary = {
  window_days: number;
  totals: {
    conversations: number; messages: number; auto_replied: number; forwarded: number; held_back: number;
    needs_manual_review: number; manual_review_rate: number; forward_rate: number;
  };
  latency_seconds: {
    inbound_to_auto_reply: { average: number | null; p90: number | null; measured: number };
    inbound_to_pic: { average: number | null; p90: number | null; measured: number };
  };
  categories: Array<{ category: string; conversations: number; share: number; messages: number; auto_replied: number; forwarded: number; needs_manual_review: number; closed: number; resolved: number | null; whatsapp: number; email: number; topics: TopicRow[] }>;
  others_reasons: Array<{ reason: string; total: number; share_of_others: number; auto_replied: number }>;
};

const WINDOWS = ['7', '30', '90'] as const;
type Window = typeof WINDOWS[number];

const OTHERS_REASON_LABEL: Record<string, string> = {
  out_of_scope: t('Outside our product lines'), spam: t('Spam and promotions'), greeting: t('Greetings and thanks'),
  media_no_caption: t('File without a caption'), admin: t('Automated (OTP, notices)'), unclear: t('Could not be placed'),
};

function duration(seconds: number | null) {
  if (seconds == null) return '—';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.round(seconds / 6) / 10}m`;
  return `${Math.round(seconds / 360) / 10}h`;
}

const count = (value: number) => value.toLocaleString();

/** A header with the column's definition as a native tooltip. */
const explained = (label: string, title: string) => <span title={title}>{label}</span>;

type CategoryRow = Summary['categories'][number];
const CATEGORY_COLUMNS: ReadonlyArray<DataTableColumn<CategoryRow>> = [
  { key: 'category', label: t('Category'), render: (row) => <StatusPill tone={categoryTone(row.category)}>{row.category}</StatusPill> },
  { key: 'conversations', label: t('Conversations'), align: 'right', render: (row) => <span className="font-semibold">{count(row.conversations)}</span> },
  { key: 'whatsapp', label: 'WhatsApp', align: 'right', muted: true, render: (row) => count(row.whatsapp) },
  { key: 'email', label: 'Email', align: 'right', muted: true, render: (row) => count(row.email) },
  { key: 'share', label: t('Share'), align: 'right', muted: true, render: (row) => `${row.share}%` },
  { key: 'auto_replied', label: explained(t('Replied'), t('Conversations that received at least one reply')), align: 'right', muted: true, render: (row) => count(row.auto_replied) },
  { key: 'forwarded', label: explained(t('To PIC'), t('Conversations at least one message of which reached a PIC')), align: 'right', muted: true, render: (row) => count(row.forwarded) },
  {
    key: 'needs_manual_review', label: explained(t('Review'), t('Conversations whose opening message, after any greeting, needs manual review')), align: 'right',
    render: (row) => row.needs_manual_review > 0 ? <StatusPill tone="amber">{count(row.needs_manual_review)}</StatusPill> : <span className="text-muted">0</span>,
  },
  { key: 'closed', label: explained(t('Closed'), t('Sessions that ended in this window, whenever they started. Counted since this was added, not before')), align: 'right', muted: true, render: (row) => count(row.closed) },
  {
    key: 'resolved', label: explained(t('Resolved'), t('Conversations staff marked resolved in this window, whenever they started. A dash means the category has no Resolved button')), align: 'right', muted: true,
    render: (row) => row.resolved === null ? '—' : count(row.resolved),
  },
];

type ReasonRow = Summary['others_reasons'][number];
const REASON_COLUMNS: ReadonlyArray<DataTableColumn<ReasonRow>> = [
  { key: 'reason', label: t('Reason'), render: (row) => OTHERS_REASON_LABEL[row.reason] ?? row.reason },
  { key: 'total', label: t('Conversations'), align: 'right', render: (row) => <span className="font-semibold">{count(row.total)}</span> },
  { key: 'share_of_others', label: t('Share of OTHERS'), align: 'right', muted: true, render: (row) => `${row.share_of_others}%` },
  { key: 'auto_replied', label: t('Replied'), align: 'right', muted: true, render: (row) => count(row.auto_replied) },
];

export function Reporting() {
  const { user } = useAuth();
  // A limited account's figures cover only its departments (the server filters them), and the
  // model cost is not split by department, so its card is left out (docs/DEPARTMENT-SCOPING-PLAN.md).
  const scope = inScope(user);
  const [days, setDays] = useState<number>(30);
  const query = useQuery({ queryKey: ['reporting', days], queryFn: () => api<{ data: Summary }>(`/reporting/summary?days=${days}`) });
  const summary = query.data?.data;
  const totals = summary?.totals;
  const othersTotal = summary?.others_reasons.reduce((sum, entry) => sum + entry.total, 0) ?? 0;

  return <div className="flex flex-col gap-6">
    <div className="flex flex-wrap items-center gap-3">
      <Segmented<Window> label={t('Date range')} value={String(days) as Window} onChange={(next) => setDays(Number(next))}
        options={WINDOWS.map((window) => ({ id: window, label: t('{0} days', window) }))}/>
    </div>

    {query.isError && <Card><Empty title={t('Reporting unavailable')} body={query.error.message}/></Card>}
    {!summary && !query.isError && <Card className="p-6 text-body text-muted" role="status">{t('Loading reporting…')}</Card>}

    {summary && totals && <>
      <section className="grid gap-6 [grid-template-columns:repeat(auto-fit,minmax(160px,1fr))]">
        <StatTile label={t('Conversations')} value={count(totals.conversations)} accent="advance"
          caption={t('{0} messages', count(totals.messages))}/>
        <StatTile label={t('Time to first reply')} value={duration(summary.latency_seconds.inbound_to_auto_reply.average)} accent="commit"
          caption={summary.latency_seconds.inbound_to_auto_reply.measured ? t('90% within {0}', duration(summary.latency_seconds.inbound_to_auto_reply.p90)) : undefined}/>
        <StatTile label={t('Time to a PIC')} value={duration(summary.latency_seconds.inbound_to_pic.average)} accent="commit"
          caption={summary.latency_seconds.inbound_to_pic.measured ? t('90% within {0}', duration(summary.latency_seconds.inbound_to_pic.p90)) : undefined}/>
        <StatTile label={t('Reached a PIC')} value={totals.forward_rate} unit="%" accent="emerald"
          caption={t('{0} of {1}', count(totals.forwarded), count(totals.conversations - totals.held_back))}/>
        <StatTile label={t('Needs review')} value={totals.manual_review_rate} unit="%" accent={totals.manual_review_rate > 20 ? 'amber' : 'none'}
          caption={count(totals.needs_manual_review)}/>
      </section>

      {totals.conversations === 0 && !summary.categories.some((row) => row.closed || row.resolved)
        ? <Card><Empty title={t('No conversations{0} in this window', scope)}/></Card>
        : <>
          <section className="grid gap-6 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
            <Card title={t('Conversations by category')} icon={BarChart3}>
              <BarChart horizontal height={240} data={summary.categories.map((entry) => ({ label: entry.category, value: entry.conversations, color: categoryColor(entry.category) }))}
                valueLabel={t('Conversations')} ariaLabel={t('Conversations by category, last {0} days', summary.window_days)}/>
            </Card>

            <Card title={t('Details')} icon={Table2} padding={0}>
              <div className="mt-4 border-t border-hairline">
                <DataTable columns={CATEGORY_COLUMNS} rows={summary.categories} rowKey={(row) => row.category} caption={t('Conversations per category')}/>
              </div>
            </Card>
          </section>

          <TopicsCard categories={summary.categories}/>

          {othersTotal > 0 && <Card title={t('Why conversations landed in OTHERS')} icon={ListTree} padding={0}>
            <div className="mt-4 border-t border-hairline">
              <DataTable columns={REASON_COLUMNS} rows={summary.others_reasons.filter((row) => row.total > 0)} rowKey={(row) => row.reason} caption={t('OTHERS conversations by reason')}/>
            </div>
          </Card>}
        </>}

      {totals.conversations > 0 && totals.forward_rate < 100 &&
        <Alert tone="warning" title={t('{0} conversations never reached a PIC', count(totals.conversations - totals.held_back - totals.forwarded))}>{t('Details are still being collected, the PIC is missing, or the email failed.')}</Alert>}
    </>}

    {/* Its own query: model calls are worth seeing even while the summary is loading or failed. */}
    {canSeeModelUsage(user) && <ModelUsageCard days={days}/>}
  </div>;
}
