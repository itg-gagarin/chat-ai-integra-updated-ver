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
import { t } from '../i18n/t.ts';

type Reason = MonthlyReview['recap']['reasons'][number];
const REASONS: ReadonlyArray<DataTableColumn<Reason>> = [
  { key: 'reason', label: t('Reason'), render: (row) => othersReasonName(row.reason) },
  { key: 'total', label: t('This month'), align: 'right', render: (row) => <span className="font-semibold">{row.total}</span> },
  { key: 'previous', label: t('Month before'), align: 'right', muted: true, render: (row) => row.previous },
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

  if (list.isPending) return <Card className="p-6 text-small text-muted" role="status">{t('Loading reviews…')}</Card>;
  if (list.isError) return <Card><Empty title={t('Reviews unavailable')} body={list.error.message}/></Card>;
  if (!month) return <Card><Empty icon={CalendarCheck} title={t('No monthly review yet')} body={t('One is made after each month ends.')}/></Card>;

  return <div className="flex flex-col gap-4">
    <div className="flex flex-wrap items-center gap-3">
      <p className="m-0 min-w-0 flex-1 basis-64 text-body text-muted">{t('What the assistant could not place')}</p>
      <div className="w-full sm:w-52"><Select compact aria-label={t('Month')} value={month}
        onChange={(event) => setParams({ tab: 'monthly', month: event.target.value })}
        options={months.map((entry) => ({ value: entry.month, label: `${monthName(entry.month)}${entry.reviewed_at ? '' : t(' · to review')}` }))}/></div>
    </div>
    {detail.isPending ? <Card className="p-6 text-small text-muted" role="status">{t('Loading')}{' '}{monthName(month)}…</Card>
      : detail.isError ? <Card><Empty title={t('Review unavailable')} body={detail.error.message}/></Card>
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
      if (action === 'reviewed') toast({ title: t('{0} marked as reviewed', monthName(review.month)) });
    } catch (cause) {
      toast({ tone: 'error', title: action === 'reviewed' ? t('Could not mark the month as reviewed') : t('Could not group the messages'), body: cause instanceof Error ? cause.message : String(cause) });
    } finally { setBusy(null); }
  };

  return <>
    <div className="grid gap-4 sm:grid-cols-3">
      <StatTile label={t('Conversations')} value={recap.conversations} caption={t('{0} the month before', recap.previous_conversations)}/>
      <StatTile label={t('In Others')} value={recap.others} caption={t('{0} the month before', recap.previous_others)}/>
      <StatTile label={t('Share of Others')} value={shareOf(recap.others, recap.conversations)} caption={t('{0} the month before', shareOf(recap.previous_others, recap.previous_conversations))}/>
    </div>

    <Card title={t('What kept coming back in Others')} icon={Layers}
      subtitle={t('Grouped by the AI, three or more of a kind')}>
      {review.themes === null
        ? <Alert tone="warning" title={t('The messages are not grouped yet')}
            action={<Button variant="outline" size="sm" icon={RotateCcw} loading={busy === 'group'} disabled={Boolean(busy)} onClick={() => void act('group')}>{busy === 'group' ? t('Grouping…') : t('Try again')}</Button>}>
            {review.themes_error ?? t('The grouping is still running.')}
          </Alert>
        : review.themes.length === 0
          ? <Empty title={t('Nothing kept coming back')} body={t('No kind of request came up three times or more.')}/>
          : <ul className="m-0 flex list-none flex-col gap-3 p-0">{review.themes.map((theme) => <li key={theme.title} className="flex flex-col gap-2 rounded-md border border-hairline p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-body font-semibold text-ink">{theme.title}</span>
                <StatusPill>{theme.conversations}{' '}{t('conversations')}</StatusPill>
                <StatusPill tone={theme.proposal === 'none' ? 'neutral' : 'commit'}>{proposalText(theme)}</StatusPill>
              </div>
              {theme.why && <p className="m-0 text-small leading-[1.5] text-muted">{theme.why}</p>}
              {theme.examples.map((example) => <Link key={example.conversation_id} to={`/conversations/${example.conversation_id}`}
                className="line-clamp-2 break-words rounded-xs text-small leading-[1.45] text-ink underline decoration-hairline-strong underline-offset-2 hover:decoration-current focus-visible:shadow-focus focus-visible:outline-none">
                {example.text}
              </Link>)}
              {!theme.examples.length && <p className="m-0 text-small text-muted">{t('These conversations have been cleared.')}</p>}
            </li>)}
              <li><ButtonLink variant="outline" size="sm" to="/rules" iconRight={ArrowRight}>{t('Open Category routing')}</ButtonLink></li>
            </ul>}
    </Card>

    <div className="grid gap-4 xl:grid-cols-2">
      <Card title={t('Others by reason')} icon={ListTree} padding={0}>
        <DataTable columns={REASONS} rows={recap.reasons} rowKey={(row) => row.reason} caption={t('Others conversations by reason')} empty={t('Nothing landed in Others.')}/>
      </Card>
      <Card title={t('How the classifier does on corrections')} icon={Gauge}>
        <div className="flex flex-col gap-3 text-body leading-[1.5]">
          {evaluation
            ? evaluation.accuracy !== null
              ? <p className="m-0 text-ink">{t('It agrees with the person on')}{' '}<strong className="font-semibold">{formatShare(evaluation.accuracy)}</strong>{' '}{t('of')}{' '}{evaluation.total}{' '}{t('corrections')}{evaluation.accuracy_delta !== null && t(' ({0} against the run before)', formatDelta(evaluation.accuracy_delta))}. {evaluation.still_wrong}{' '}{t('still wrong.')}</p>
              : <p className="m-0 text-muted" role="status">{t('The evaluation is running.')}</p>
            : <p className="m-0 text-muted">{skippedNote(review.evaluation_skipped)}</p>}
          <p className="m-0 text-muted">
            {review.corrections.approved}{' '}{t('corrections approved this month,')}{' '}{review.corrections.pending}{' '}{t('waiting for approval now')}{review.suggestions ? t(', {0} rule suggestions open', review.suggestions.open) : ''}.
          </p>
          <div className="flex flex-wrap gap-2">
            {review.corrections.pending > 0 && <ButtonLink variant="outline" size="sm" to="/label-corrections">{t('Review corrections')}</ButtonLink>}
            {Boolean(review.suggestions?.open) && <ButtonLink variant="outline" size="sm" to="/label-corrections?tab=suggestions">{t('Open suggestions')}</ButtonLink>}
            {evaluation && <ButtonLink variant="outline" size="sm" to={`/label-corrections?tab=evaluation&run=${evaluation.id}`}>{t('Open the evaluation')}</ButtonLink>}
          </div>
        </div>
      </Card>
    </div>

    <div className="flex flex-wrap items-center gap-3">
      {review.reviewed_at
        ? <p className="m-0 text-small text-muted tabular-nums">{t('Reviewed by')}{' '}{review.reviewed_by_email} · {formatDateTime(review.reviewed_at)}</p>
        : <Button variant="commit" icon={Check} loading={busy === 'reviewed'} disabled={Boolean(busy)} onClick={() => void act('reviewed')}>{busy === 'reviewed' ? t('Saving…') : t('Mark as reviewed')}</Button>}
    </div>
  </>;
}
