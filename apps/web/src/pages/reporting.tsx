import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, ListTree, Table2 } from 'lucide-react';
import {
  Alert, BarChart, Card, DataTable, Empty, Segmented, StatTile, StatusPill, categoryColor, categoryTone, type DataTableColumn,
} from '../components';
import { useAuth } from '../auth';
import { canSeeModelUsage, inScope } from '../departments';
import { api } from '../lib';
import { ModelUsageCard } from './reporting-model-usage';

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
  categories: Array<{ category: string; conversations: number; share: number; messages: number; auto_replied: number; forwarded: number; needs_manual_review: number; closed: number; resolved: number | null }>;
  others_reasons: Array<{ reason: string; total: number; share_of_others: number; auto_replied: number }>;
};

const WINDOWS = ['7', '30', '90'] as const;
type Window = typeof WINDOWS[number];

const OTHERS_REASON_LABEL: Record<string, string> = {
  out_of_scope: 'Outside our product lines', spam: 'Spam and promotions', greeting: 'Greetings and thanks',
  media_no_caption: 'File without a caption', admin: 'Automated (OTP, notices)', unclear: 'Could not be placed',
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
  { key: 'category', label: 'Category', render: (row) => <StatusPill tone={categoryTone(row.category)}>{row.category}</StatusPill> },
  { key: 'conversations', label: 'Conversations', align: 'right', render: (row) => <span className="font-semibold">{count(row.conversations)}</span> },
  { key: 'share', label: 'Share', align: 'right', muted: true, render: (row) => `${row.share}%` },
  { key: 'auto_replied', label: explained('Replied', 'Conversations that received at least one reply'), align: 'right', muted: true, render: (row) => count(row.auto_replied) },
  { key: 'forwarded', label: explained('To PIC', 'Conversations at least one message of which reached a PIC'), align: 'right', muted: true, render: (row) => count(row.forwarded) },
  {
    key: 'needs_manual_review', label: explained('Review', 'Conversations whose opening message, after any greeting, needs manual review'), align: 'right',
    render: (row) => row.needs_manual_review > 0 ? <StatusPill tone="amber">{count(row.needs_manual_review)}</StatusPill> : <span className="text-muted">0</span>,
  },
  { key: 'closed', label: explained('Closed', 'Sessions that ended in this window, whenever they started. Counted since this was added, not before'), align: 'right', muted: true, render: (row) => count(row.closed) },
  {
    key: 'resolved', label: explained('Resolved', 'Conversations staff marked resolved in this window, whenever they started. A dash means the category has no Resolved button'), align: 'right', muted: true,
    render: (row) => row.resolved === null ? '—' : count(row.resolved),
  },
  { key: 'messages', label: explained('Messages', 'Classified messages in these conversations'), align: 'right', muted: true, render: (row) => count(row.messages) },
];

type ReasonRow = Summary['others_reasons'][number];
const REASON_COLUMNS: ReadonlyArray<DataTableColumn<ReasonRow>> = [
  { key: 'reason', label: 'Reason', render: (row) => OTHERS_REASON_LABEL[row.reason] ?? row.reason },
  { key: 'total', label: 'Conversations', align: 'right', render: (row) => <span className="font-semibold">{count(row.total)}</span> },
  { key: 'share_of_others', label: 'Share of OTHERS', align: 'right', muted: true, render: (row) => `${row.share_of_others}%` },
  { key: 'auto_replied', label: 'Replied', align: 'right', muted: true, render: (row) => count(row.auto_replied) },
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

  return <div className="flex flex-col gap-4">
    <div className="flex flex-wrap items-center gap-3">
      <Segmented<Window> label="Date range" value={String(days) as Window} onChange={(next) => setDays(Number(next))}
        options={WINDOWS.map((window) => ({ id: window, label: `${window} days` }))}/>
      <p className="m-0 min-w-0 flex-1 text-body text-muted">
        Conversations{scope} that started in the last {days} days, each counted once in one category, however many messages it took.
      </p>
    </div>

    {query.isError && <Card><Empty title="Reporting unavailable" body={query.error.message}/></Card>}
    {!summary && !query.isError && <Card className="p-6 text-body text-muted" role="status">Loading reporting…</Card>}

    {summary && totals && <>
      <section className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(200px,1fr))]">
        <StatTile label="Conversations" value={count(totals.conversations)} accent="advance"
          caption={`${count(totals.messages)} classified messages`}/>
        <StatTile label="First message to first reply" value={duration(summary.latency_seconds.inbound_to_auto_reply.average)} accent="commit"
          caption={`p90 ${duration(summary.latency_seconds.inbound_to_auto_reply.p90)} · ${count(summary.latency_seconds.inbound_to_auto_reply.measured)} conversations`}/>
        <StatTile label="First message to PIC" value={duration(summary.latency_seconds.inbound_to_pic.average)} accent="commit"
          caption={`p90 ${duration(summary.latency_seconds.inbound_to_pic.p90)} · ${count(summary.latency_seconds.inbound_to_pic.measured)} conversations · Sales intake included`}/>
        <StatTile label="Reached a PIC" value={totals.forward_rate} unit="%" accent="emerald"
          caption={`${count(totals.forwarded)} of ${count(totals.conversations - totals.held_back)} conversations${totals.held_back ? ` · ${count(totals.held_back)} kept back by policy` : ''}`}/>
        <StatTile label="Needs manual review" value={totals.manual_review_rate} unit="%" accent={totals.manual_review_rate > 20 ? 'amber' : 'none'}
          caption={`${count(totals.needs_manual_review)} conversations that opened with something the AI could not place (a greeting in front does not count)`}/>
      </section>

      {totals.conversations === 0 && !summary.categories.some((row) => row.closed || row.resolved)
        ? <Card><Empty title={`No conversations${scope} in this window`} body="Metrics appear once a conversation that started in this window has a classified message."/></Card>
        : <>
          <section className="grid gap-4 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
            <Card title="By category" subtitle={`Conversations started in the last ${summary.window_days} days`} icon={BarChart3}>
              <BarChart horizontal height={240} data={summary.categories.map((entry) => ({ label: entry.category, value: entry.conversations, color: categoryColor(entry.category) }))}
                valueLabel="Conversations" ariaLabel={`Conversations by category, last ${summary.window_days} days`}/>
            </Card>

            <Card title="Per category" subtitle={`${count(totals.conversations)} conversations · ${count(totals.messages)} messages`} icon={Table2} padding={0}>
              <div className="mt-3 border-t border-hairline">
                <DataTable columns={CATEGORY_COLUMNS} rows={summary.categories} rowKey={(row) => row.category} caption="Conversations per category"/>
              </div>
            </Card>
          </section>

          {othersTotal > 0 && <Card title="OTHERS conversations by reason" icon={ListTree} padding={0}
            subtitle="How each OTHERS conversation opened: who was turned away, and what could not be read">
            <div className="mt-3 border-t border-hairline">
              <DataTable columns={REASON_COLUMNS} rows={summary.others_reasons} rowKey={(row) => row.reason} caption="OTHERS conversations by reason"/>
            </div>
          </Card>}
        </>}

      {totals.conversations > 0 && totals.forward_rate < 100 &&
        <Alert tone="warning" title={`${count(totals.conversations - totals.held_back - totals.forwarded)} conversation(s) never reached a PIC`}>
          Conversations kept back on purpose (greetings, spam, OTPs, follow-ups after the PIC&rsquo;s contact) are not counted; anything else means an intake still collecting, a missing PIC, or a delivery failure.
        </Alert>}
    </>}

    {/* Its own query: model calls are worth seeing even while the summary is loading or failed. */}
    {canSeeModelUsage(user) && <ModelUsageCard days={days}/>}
  </div>;
}
