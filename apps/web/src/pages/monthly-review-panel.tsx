import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CalendarCheck, Check, Gauge, Layers, ListTree, RotateCcw } from 'lucide-react';
import { Alert, Button, ButtonLink, Card, DataTable, Empty, Select, StatTile, StatusPill, formatDateTime, type DataTableColumn } from '../components';
import { api } from '../lib';
import { useToast } from '../toast';
import { othersReasonName } from './inbox/manual-label';
import { formatDelta, formatShare } from './label-evaluation';
import { monthName, proposalText, shareOf, skippedNote, type MonthlyReview, type ReviewListItem } from './monthly-review';

type Reason = MonthlyReview['recap']['reasons'][number];
const REASONS: ReadonlyArray<DataTableColumn<Reason>> = [
  { key: 'reason', label: 'Reason', render: (row) => othersReasonName(row.reason) },
  { key: 'total', label: 'This month', align: 'right', render: (row) => <span className="font-semibold">{row.total}</span> },
  { key: 'previous', label: 'Month before', align: 'right', muted: true, render: (row) => row.previous },
];

/**
 * What the assistant could not place last month, and how well it does on what people corrected
 * (Phase 2, items 5 and 9). Made by itself after a month ends. It proposes; every change to a
 * category is still drafted and published by a person in Category routing.
 */
export function MonthlyReviewPanel() {
  const [params, setParams] = useSearchParams();
  const list = useQuery({ queryKey: ['monthly-reviews'], queryFn: () => api<{ data: ReviewListItem[] }>('/monthly-reviews') });
  const months = list.data?.data ?? [];
  const month = params.get('month') ?? months[0]?.month ?? null;
  const detail = useQuery({
    queryKey: ['monthly-reviews', month], enabled: Boolean(month),
    queryFn: () => api<{ data: MonthlyReview }>(`/monthly-reviews/${month}`),
    refetchInterval: (query) => (['queued', 'running'].includes(query.state.data?.data.evaluation?.status ?? '') ? 5_000 : false),
  });

  if (list.isPending) return <Card className="p-6 text-small text-muted" role="status">Loading reviews…</Card>;
  if (list.isError) return <Card><Empty title="Reviews unavailable" body={list.error.message}/></Card>;
  if (!month) return <Card><Empty icon={CalendarCheck} title="No monthly review yet"
    body="One is made by itself after a month ends: what landed in Others, what kept coming back, and how the classifier does on your corrections."/></Card>;

  return <div className="flex flex-col gap-4">
    <div className="flex flex-wrap items-center gap-3">
      <p className="m-0 min-w-0 flex-1 basis-64 text-body text-muted">
        What the assistant could not place, and how it does on your corrections. Nothing here changes a rule by itself.
      </p>
      <div className="w-full sm:w-52"><Select compact aria-label="Month" value={month}
        onChange={(event) => setParams({ tab: 'monthly', month: event.target.value })}
        options={months.map((entry) => ({ value: entry.month, label: `${monthName(entry.month)}${entry.reviewed_at ? '' : ' · to review'}` }))}/></div>
    </div>
    {detail.isPending ? <Card className="p-6 text-small text-muted" role="status">Loading {monthName(month)}…</Card>
      : detail.isError ? <Card><Empty title="Review unavailable" body={detail.error.message}/></Card>
      : <Review review={detail.data.data}/>}
  </div>;
}

function Review({ review }: { review: MonthlyReview }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<'reviewed' | 'group' | null>(null);
  const { recap, evaluation } = review;
  const act = async (action: 'reviewed' | 'group') => {
    setBusy(action);
    try {
      const { data } = await api<{ data: MonthlyReview }>(`/monthly-reviews/${review.month}/${action}`, { method: 'POST' });
      queryClient.setQueryData(['monthly-reviews', review.month], { data });
      await queryClient.invalidateQueries({ queryKey: ['monthly-reviews'], exact: true });
      if (action === 'reviewed') toast({ title: `${monthName(review.month)} marked as reviewed` });
    } catch (cause) {
      toast({ tone: 'error', title: action === 'reviewed' ? 'Could not mark the month as reviewed' : 'Could not group the messages', body: cause instanceof Error ? cause.message : String(cause) });
    } finally { setBusy(null); }
  };

  return <>
    <div className="grid gap-4 sm:grid-cols-3">
      <StatTile label="Conversations" value={recap.conversations} caption={`${recap.previous_conversations} the month before`}/>
      <StatTile label="In Others" value={recap.others} caption={`${recap.previous_others} the month before`}/>
      <StatTile label="Share of Others" value={shareOf(recap.others, recap.conversations)} caption={`${shareOf(recap.previous_others, recap.previous_conversations)} the month before`}/>
    </div>

    <Card title="What kept coming back in Others" icon={Layers}
      subtitle="Grouped by the AI from messages that were out of scope or unclear, three or more of a kind. Check the examples before acting on one.">
      {review.themes === null
        ? <Alert tone="warning" title="The messages are not grouped yet"
            action={<Button variant="outline" size="sm" icon={RotateCcw} loading={busy === 'group'} disabled={Boolean(busy)} onClick={() => void act('group')}>{busy === 'group' ? 'Grouping…' : 'Try again'}</Button>}>
            {review.themes_error ?? 'The grouping is still running.'}
          </Alert>
        : review.themes.length === 0
          ? <Empty title="Nothing kept coming back" body="No kind of request came up three times or more."/>
          : <ul className="m-0 flex list-none flex-col gap-3 p-0">{review.themes.map((theme) => <li key={theme.title} className="flex flex-col gap-2 rounded-md border border-hairline p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-body font-semibold text-ink">{theme.title}</span>
                <StatusPill>{theme.conversations} conversations</StatusPill>
                <StatusPill tone={theme.proposal === 'none' ? 'neutral' : 'commit'}>{proposalText(theme)}</StatusPill>
              </div>
              {theme.why && <p className="m-0 text-small leading-[1.5] text-muted">{theme.why}</p>}
              {theme.examples.map((example) => <Link key={example.conversation_id} to={`/conversations/${example.conversation_id}`}
                className="line-clamp-2 break-words rounded-xs text-small leading-[1.45] text-ink underline decoration-hairline-strong underline-offset-2 hover:decoration-current focus-visible:shadow-focus focus-visible:outline-none">
                {example.text}
              </Link>)}
              {!theme.examples.length && <p className="m-0 text-small text-muted">These conversations have been cleared.</p>}
            </li>)}
              <li><ButtonLink variant="outline" size="sm" to="/rules" iconRight={ArrowRight}>Open Category routing</ButtonLink></li>
            </ul>}
    </Card>

    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Others by reason" icon={ListTree} padding={0}>
        <DataTable columns={REASONS} rows={recap.reasons} rowKey={(row) => row.reason} caption="Others conversations by reason" empty="Nothing landed in Others."/>
      </Card>
      <Card title="How the classifier does on corrections" icon={Gauge}>
        <div className="flex flex-col gap-3 text-body leading-[1.5]">
          {evaluation
            ? evaluation.accuracy !== null
              ? <p className="m-0 text-ink">
                  It agrees with the person on <strong className="font-semibold">{formatShare(evaluation.accuracy)}</strong> of {evaluation.total} corrections
                  {evaluation.accuracy_delta !== null && ` (${formatDelta(evaluation.accuracy_delta)} against the run before)`}. {evaluation.still_wrong} still wrong.
                </p>
              : <p className="m-0 text-muted" role="status">The evaluation is running.</p>
            : <p className="m-0 text-muted">{skippedNote(review.evaluation_skipped)}</p>}
          <p className="m-0 text-muted">
            {review.corrections.approved} corrections approved this month, {review.corrections.pending} waiting for approval now
            {review.suggestions ? `, ${review.suggestions.open} rule suggestions open` : ''}.
          </p>
          <div className="flex flex-wrap gap-2">
            {review.corrections.pending > 0 && <ButtonLink variant="outline" size="sm" to="/label-corrections">Review corrections</ButtonLink>}
            {Boolean(review.suggestions?.open) && <ButtonLink variant="outline" size="sm" to="/label-corrections?tab=suggestions">Open suggestions</ButtonLink>}
            {evaluation && <ButtonLink variant="outline" size="sm" to={`/label-corrections?tab=evaluation&run=${evaluation.id}`}>Open the evaluation</ButtonLink>}
          </div>
        </div>
      </Card>
    </div>

    <div className="flex flex-wrap items-center gap-3">
      {review.reviewed_at
        ? <p className="m-0 text-small text-muted tabular-nums">Reviewed by {review.reviewed_by_email} · {formatDateTime(review.reviewed_at)}</p>
        : <Button variant="commit" icon={Check} loading={busy === 'reviewed'} disabled={Boolean(busy)} onClick={() => void act('reviewed')}>{busy === 'reviewed' ? 'Saving…' : 'Mark as reviewed'}</Button>}
    </div>
  </>;
}
