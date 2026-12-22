import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Ban, Check, MessagesSquare, RefreshCw, RotateCcw, Tags, X, type LucideIcon } from 'lucide-react';
import {
  Button, Card, Empty, IconButton, Locked, Pager, Segmented, StatusPill, Tabs, Toggle, categoryTone, formatDateTime,
} from '../components';
import { useAuth } from '../auth';
import { api, cn } from '../lib';
import { useToast } from '../toast';
import { canLabelMessages, othersReasonName } from './inbox/manual-label';
import {
  ACTION_LABEL, QUEUE_PAGE_SIZES, STATUS_LABEL, actionOutcome, inactiveLabel, notUsedReason, personName, queueSearch, queueView, reviewActions,
  statusTabs, statusTone, type CorrectionPage, type LabelCorrection, type ReviewAction,
} from './label-corrections';
import { correctionsTab } from './label-evaluation';
import { EvaluationPanel } from './label-evaluation-panel';
import { SuggestionsPanel } from './label-suggestions-panel';
import { MonthlyReviewPanel } from './monthly-review-panel';

const ACTION_ICON: Record<ReviewAction, LucideIcon> = { approve: Check, reject: X, disable: Ban, enable: RotateCcw };

/**
 * "Label corrections" (docs/MANUAL-LABELING-PLAN.md, Tahap B): the corrections super admins made
 * to message labels, by status. Only an approved correction is shown to the classifier, as an
 * example for messages close to it. Super admin only; the API enforces it.
 *
 * Corrections replaced by a newer one, or undone, are hidden unless asked for, and shown muted:
 * they can never become examples.
 */
export function LabelCorrections() {
  const { user } = useAuth();
  if (!canLabelMessages(user?.role)) {
    return <div className="flex flex-col gap-4">
      <p className="m-0 text-body text-muted">Corrections super admins made to message labels, and which of them the classifier uses as examples.</p>
      <Locked>Only a super admin can review label corrections.</Locked>
    </div>;
  }
  return <CorrectionsTabs/>;
}

const PAGE_TABS = [{ id: 'review', label: 'Review' }, { id: 'evaluation', label: 'Evaluation' }, { id: 'suggestions', label: 'Suggestions' }, { id: 'monthly', label: 'Monthly review' }] as const;

/** Review (the approval queue), Evaluation (Tahap C), Suggestions (Tahap D) and the monthly review; the open one is in the URL (`tab=`). */
function CorrectionsTabs() {
  const [params, setParams] = useSearchParams();
  const tab = correctionsTab(params);
  return <div className="flex flex-col gap-4">
    <Tabs value={tab} onChange={(next) => setParams(next === 'review' ? new URLSearchParams() : new URLSearchParams({ tab: next }))} tabs={PAGE_TABS}/>
    {tab === 'evaluation' ? <EvaluationPanel/> : tab === 'suggestions' ? <SuggestionsPanel/> : tab === 'monthly' ? <MonthlyReviewPanel/> : <CorrectionsQueue/>}
  </div>;
}

function CorrectionsQueue() {
  // Everything on screen is read from the URL (queueView). Each change is its own history entry,
  // so Back and Forward step through the tabs and pages the way they were visited.
  const [params, setParams] = useSearchParams();
  const { status, includeInactive, focusId, page, pageSize } = queueView(params);
  const update = (changes: Parameters<typeof queueSearch>[1]) => setParams(queueSearch(params, changes));

  const query = useQuery({
    queryKey: ['label-corrections', { status, includeInactive, focusId, page, pageSize }],
    queryFn: () => {
      const search = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
      if (focusId) search.set('id', focusId); else search.set('status', status);
      if (includeInactive) search.set('include_inactive', 'true');
      return api<CorrectionPage>(`/label-corrections?${search}`);
    },
    placeholderData: keepPreviousData,
  });
  const meta = query.data?.meta;
  // The previous tab's page is kept only so the counts do not flicker while the next one loads; its
  // rows are never shown under the wrong tab.
  const loading = query.isPending || query.isPlaceholderData;
  const rows = loading ? [] : query.data?.data ?? [];

  return <div className="flex flex-col gap-4">
    <div className="flex flex-wrap items-center gap-3">
      <p className="m-0 min-w-0 flex-1 text-body text-muted">
        Corrections super admins made to message labels. Approved ones are shown to the classifier as examples for similar messages.
      </p>
      <IconButton icon={RefreshCw} label="Refresh" loading={query.isFetching} disabled={query.isFetching} onClick={() => void query.refetch()}/>
    </div>

    <Card padding={0}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-hairline p-3">
        {focusId
          ? <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-small text-muted">
              <span>One correction, linked from a conversation.</span>
              <Button variant="ghost" size="sm" iconRight={ArrowRight} onClick={() => update({ id: null })}>Show all corrections</Button>
            </div>
          : <>
              <Segmented label="Filter corrections by status" value={status} onChange={(next) => update({ status: next })}
                options={statusTabs(meta?.counts, includeInactive)}/>
              <div className="flex-1"/>
              <Toggle checked={includeInactive} onChange={(next) => update({ inactive: next ? '1' : null })} label="Show replaced and undone"/>
            </>}
      </div>
      {loading ? <div className="p-6 text-small text-muted" role="status">Loading corrections…</div>
        : query.isError ? <Empty title="Corrections unavailable" body={query.error.message}/>
        : rows.length === 0 ? <Empty icon={Tags} title={focusId ? 'Correction not found' : `No ${STATUS_LABEL[status].toLowerCase()} corrections`}
            body={focusId ? 'It may have been removed with its conversation.'
              : 'A super admin corrects a label from the category of a customer message in Conversations. The correction then waits here for approval.'}/>
        : <ul className="m-0 list-none p-0" aria-label="Label corrections">
            {rows.map((correction) => <li key={correction.id} className="border-b border-hairline last:border-b-0">
              <CorrectionRow correction={correction} model={meta?.embedding_model ?? null}/>
            </li>)}
          </ul>}
      {!loading && meta && meta.total > 0 && !focusId && <div className="border-t border-hairline">
        <Pager page={meta.page} pageSize={meta.page_size} total={meta.total} pageSizes={[...QUEUE_PAGE_SIZES]} busy={query.isFetching}
          onPageChange={(next) => update({ page: String(next) })}
          onPageSizeChange={(size) => update({ size: String(size) })}/>
      </div>}
    </Card>
  </div>;
}

function LabelPill({ label }: { label: { category: string; others_reason: string | null; product_category: string | null } }) {
  const detail = label.others_reason ? othersReasonName(label.others_reason) : label.product_category;
  return <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
    <StatusPill tone={categoryTone(label.category)}>{label.category}</StatusPill>
    {detail && <span className="text-small text-muted">{detail}</span>}
  </span>;
}

function CorrectionRow({ correction, model }: { correction: LabelCorrection; model: string | null }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<ReviewAction | null>(null);
  const actions = reviewActions(correction);
  const inactive = inactiveLabel(correction.inactive_reason);
  const notUsed = notUsedReason(correction, model);

  const run = async (action: ReviewAction) => {
    setBusy(action);
    try {
      await api(`/label-corrections/${correction.id}/${action}`, { method: 'POST' });
      toast({ title: ACTION_LABEL[action].done, body: actionOutcome(action) });
      await queryClient.invalidateQueries({ queryKey: ['label-corrections'] });
    } catch (cause) {
      toast({ tone: 'error', title: `Could not ${ACTION_LABEL[action].label.toLowerCase()} the correction`, body: cause instanceof Error ? cause.message : String(cause) });
    } finally { setBusy(null); }
  };

  return <article className="flex flex-col gap-2.5 p-4 sm:flex-row sm:items-start sm:gap-4" aria-label={`Correction to ${correction.human.category}`}>
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-small text-muted">AI</span>
        <LabelPill label={correction.ai}/>
        <ArrowRight size={14} aria-hidden="true" className="shrink-0 text-muted"/><span className="sr-only">corrected to</span>
        <LabelPill label={correction.human}/>
        <StatusPill tone={statusTone(correction.status)} dot>{STATUS_LABEL[correction.status]}</StatusPill>
        {inactive && <StatusPill tone="neutral">{inactive}</StatusPill>}
      </div>
      <p className={cn('m-0 line-clamp-4 whitespace-pre-wrap break-words rounded-md border border-hairline px-3 py-2 text-body leading-[1.45]', inactive ? 'text-muted' : 'text-ink')}>
        {correction.message_text || 'No text content'}
      </p>
      {correction.note && <p className="m-0 whitespace-pre-wrap break-words text-small text-muted"><span className="font-medium text-ink">Note:</span> {correction.note}</p>}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted tabular-nums">
        <span>Labelled by {personName(correction.labelled_by)} · {formatDateTime(correction.labelled_at)}</span>
        {correction.reviewed_at && <span>· {STATUS_LABEL[correction.status]} by {personName(correction.reviewed_by)} · {formatDateTime(correction.reviewed_at)}</span>}
        {notUsed && <span className="text-status-amber-text">· {notUsed}</span>}
        {correction.conversation_id && <Link to={`/conversations/${correction.conversation_id}`}
          className="inline-flex items-center gap-1 rounded-xs font-medium text-ink hover:underline focus-visible:shadow-focus focus-visible:outline-none">
          <MessagesSquare size={12} aria-hidden="true"/>Open conversation
        </Link>}
      </div>
    </div>
    {actions.length > 0 && <div className="flex flex-none flex-wrap gap-2 sm:justify-end">
      {actions.map((action) => <Button key={action} variant="outline" size="sm" icon={ACTION_ICON[action]}
        loading={busy === action} disabled={Boolean(busy)} onClick={() => void run(action)}>
        {busy === action ? ACTION_LABEL[action].busy : ACTION_LABEL[action].label}
      </Button>)}
    </div>}
  </article>;
}
