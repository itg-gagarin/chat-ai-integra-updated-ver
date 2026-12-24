import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, Card, CategoryPill, DataTable, type DataTableColumn, Empty, PageBar, Segmented, Skeleton, StatRow, StatTile, StatusPill, categoryColor } from '../components';
import { useAuth } from '../auth';
import { inScope, isLimited } from '../departments';
import { api } from '../lib';
import { ExportReport } from './reporting-export';
import { TopicsCard, type TopicRow } from './reporting-topics';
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
/** The share as a length and a number, so the table is its own chart. */
function ShareBar({ share, category }: { share: number; category: string }) {
  return <span className="flex items-center gap-2">
    <span aria-hidden="true" className="h-1.5 w-12 shrink-0 max-md:hidden overflow-hidden rounded-pill bg-subtle"><span className="block h-full rounded-pill" style={{ width: `${share}%`, background: categoryColor(category) }}/></span>
    <span className="whitespace-nowrap text-muted">{share}%</span>
  </span>;
}

const CATEGORY_COLUMNS: ReadonlyArray<DataTableColumn<CategoryRow>> = [
  { key: 'category', label: t('Category'), render: (row) => <CategoryPill code={row.category}/> },
  { key: 'conversations', label: t('Conversations'), align: 'right', phone: 'aside', render: (row) => <span className="font-semibold">{count(row.conversations)}</span> },
  { key: 'whatsapp', label: 'WhatsApp', align: 'right', muted: true, render: (row) => count(row.whatsapp) },
  { key: 'email', label: 'Email', align: 'right', muted: true, render: (row) => count(row.email) },
  { key: 'share', label: t('Share'), width: 130, render: (row) => <ShareBar share={row.share} category={row.category}/> },
  { key: 'auto_replied', label: explained(t('Replied'), t('Conversations that received at least one reply')), align: 'right', muted: true, render: (row) => count(row.auto_replied) },
  { key: 'forwarded', label: explained(t('To PIC'), t('Conversations at least one message of which reached a PIC')), align: 'right', muted: true, render: (row) => count(row.forwarded) },
  {
    key: 'needs_manual_review', label: explained(t('Review'), t('Conversations whose opening message, after any greeting, needs manual review')), align: 'right',
    render: (row) => row.needs_manual_review > 0 ? <StatusPill plain tone="amber">{count(row.needs_manual_review)}</StatusPill> : <span className="text-muted">0</span>,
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
  { key: 'total', label: t('Conversations'), align: 'right', phone: 'aside', render: (row) => <span className="font-semibold">{count(row.total)}</span> },
  { key: 'share_of_others', label: t('Share of OTHERS'), align: 'right', muted: true, render: (row) => `${row.share_of_others}%` },
  { key: 'auto_replied', label: t('Replied'), align: 'right', muted: true, render: (row) => count(row.auto_replied) },
];

export function Reporting() {
  const { user } = useAuth();
  // A limited account's figures cover only its departments (the server filters them), and the
  // model cost, on its own page, is not split by department (docs/DEPARTMENT-SCOPING-PLAN.md).
  const scope = inScope(user);
  const [days, setDays] = useState<number>(30);
  const query = useQuery({ queryKey: ['reporting', days], queryFn: () => api<{ data: Summary }>(`/reporting/summary?days=${days}`) });
  const summary = query.data?.data;
  const totals = summary?.totals;
  const othersTotal = summary?.others_reasons.reduce((sum, entry) => sum + entry.total, 0) ?? 0;

  return <div className="flex flex-col gap-6">
    <PageBar actions={summary && <ExportReport days={days} limited={isLimited(user)} departments={summary.categories.map((row) => row.category).filter((code) => code !== 'OTHERS')}/>}>
      <Segmented<Window> label={t('Date range')} value={String(days) as Window} onChange={(next) => setDays(Number(next))}
        options={WINDOWS.map((window) => ({ id: window, label: t('{0} days', window) }))}/>
    </PageBar>

    {query.isError && <Card><Empty title={t('Reporting unavailable')} body={query.error.message}/></Card>}
    {!summary && !query.isError && <Card padding={20}><Skeleton label={t('Loading reporting…')} lines={5}/></Card>}

    {summary && totals && <>
      <StatRow>
        <StatTile label={t('Conversations')} value={count(totals.conversations)}
          caption={t('{0} messages', count(totals.messages))}/>
        <StatTile label={t('Time to first reply')} value={duration(summary.latency_seconds.inbound_to_auto_reply.average)}
          caption={summary.latency_seconds.inbound_to_auto_reply.measured ? t('90% within {0}', duration(summary.latency_seconds.inbound_to_auto_reply.p90)) : undefined}/>
        <StatTile label={t('Time to a PIC')} value={duration(summary.latency_seconds.inbound_to_pic.average)}
          caption={summary.latency_seconds.inbound_to_pic.measured ? t('90% within {0}', duration(summary.latency_seconds.inbound_to_pic.p90)) : undefined}/>
        <StatTile label={t('Reached a PIC')} value={totals.forward_rate} unit="%"
          caption={t('{0} of {1}', count(totals.forwarded), count(totals.conversations - totals.held_back))}/>
        <StatTile label={t('Needs review')} value={totals.manual_review_rate} unit="%" attention={totals.manual_review_rate > 20 ? 'amber' : undefined}
          caption={count(totals.needs_manual_review)}/>
      </StatRow>

      {totals.conversations === 0 && !summary.categories.some((row) => row.closed || row.resolved)
        ? <Card><Empty title={t('No conversations{0} in this window', scope)}/></Card>
        : <>
          <Card title={t('Conversations by category')} padding={0}>
            <div className="mt-4 border-t border-hairline">
              <DataTable columns={CATEGORY_COLUMNS} rows={summary.categories} rowKey={(row) => row.category} minWidth={900} phoneQuiet={(row) => !row.conversations && !row.closed && !row.resolved} caption={t('Conversations per category')}/>
            </div>
          </Card>

          <TopicsCard categories={summary.categories}/>

          {othersTotal > 0 && <Card title={t('Why conversations landed in OTHERS')} padding={0}>
            <div className="mt-4 border-t border-hairline">
              <DataTable columns={REASON_COLUMNS} rows={summary.others_reasons.filter((row) => row.total > 0)} rowKey={(row) => row.reason} caption={t('OTHERS conversations by reason')}/>
            </div>
          </Card>}
        </>}

      {totals.conversations > 0 && totals.forward_rate < 100 &&
        <Alert tone="warning" title={t('{0} conversations never reached a PIC', count(totals.conversations - totals.held_back - totals.forwarded))}>{t('Details are still being collected, the PIC is missing, or the email failed.')}</Alert>}
    </>}

  </div>;
}
