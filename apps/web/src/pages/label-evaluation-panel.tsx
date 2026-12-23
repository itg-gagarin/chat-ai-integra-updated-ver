import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CircleSlash, FlaskConical, History, ListX, PlayCircle, Table2 } from 'lucide-react';
import {
  Alert, Button, Card, ConfirmDialog, DataTable, Empty, Select, StatTile, StatusPill, Toggle, categoryTone, formatDateTime,
  type DataTableColumn,
} from '../components';
import { api } from '../lib';
import { useToast } from '../toast';
import { othersReasonName } from './inbox/manual-label';
import { LabelledExamplesUsed } from './inbox/parts';
import { correctionLink } from './label-corrections';
import {
  RUN_STATUS_LABEL, deltaTone, estimateLines, formatDelta, formatShare, isActiveRun, noExamplesNote, policyLabel, progress, runStatusTone,
  type CategoryFigures, type EvaluationDetail, type EvaluationEstimate, type EvaluationItem, type EvaluationOptions, type EvaluationRun,
} from './label-evaluation';
import { t } from '../i18n/t.ts';

const POLL_MS = 2_000;
const LIVE = 'live';

/**
 * The Evaluation tab (docs/MANUAL-LABELING-PLAN.md, Tahap C): run the classifier over every approved
 * correction, against the live policy or a draft, and see how often it agrees with the person who
 * corrected it. Each correction is classified with itself left out of the examples, and nothing is
 * written to a conversation or sent. A run is confirmed with its cost first, and one runs at a time.
 */
export function EvaluationPanel() {
  const [params, setParams] = useSearchParams();
  const selectedId = params.get('run');
  const options = useQuery({
    queryKey: ['label-evaluations', 'options'],
    queryFn: () => api<{ data: EvaluationOptions }>('/label-evaluations/options'),
    refetchInterval: (query) => (query.state.data?.data.active_run ? POLL_MS : false),
  });
  const active = options.data?.data.active_run ?? null;
  const runs = useQuery({
    queryKey: ['label-evaluations', 'runs'],
    queryFn: () => api<{ data: EvaluationRun[] }>('/label-evaluations'),
    refetchInterval: active ? POLL_MS : false,
  });
  const shownId = selectedId ?? runs.data?.data[0]?.id ?? null;
  const select = (id: string) => setParams((current) => {
    const next = new URLSearchParams(current);
    next.set('run', id);
    return next;
  });

  return <div className="flex flex-col gap-4">
    <StartCard options={options.data?.data ?? null} loading={options.isPending} error={options.error} onStarted={select}/>
    <RunsCard runs={runs.data?.data ?? []} loading={runs.isPending} error={runs.error} selectedId={shownId} onSelect={select}/>
    {shownId && <RunDetail id={shownId} polling={Boolean(active && active.id === shownId)}/>}
  </div>;
}

function StartCard({ options, loading, error, onStarted }: {
  options: EvaluationOptions | null; loading: boolean; error: Error | null; onStarted(id: string): void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [policy, setPolicy] = useState(LIVE);
  const [compare, setCompare] = useState(false);
  const [estimate, setEstimate] = useState<EvaluationEstimate | null>(null);
  const [busy, setBusy] = useState<'estimate' | 'start' | 'cancel' | null>(null);
  const active = options?.active_run ?? null;
  const body = () => ({ policy_version: policy === LIVE ? null : Number(policy), compare_without_examples: compare });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['label-evaluations'] });
  const fail = (title: string, cause: unknown) => toast({ tone: 'error', title, body: cause instanceof Error ? cause.message : String(cause) });

  const prepare = async () => {
    setBusy('estimate');
    try { setEstimate((await api<{ data: EvaluationEstimate }>('/label-evaluations/estimate', { method: 'POST', body: JSON.stringify(body()) })).data); }
    catch (cause) { fail(t('Could not estimate the run'), cause); }
    finally { setBusy(null); }
  };
  const start = async () => {
    setBusy('start');
    try {
      const run = (await api<{ data: EvaluationRun }>('/label-evaluations', { method: 'POST', body: JSON.stringify(body()) })).data;
      setEstimate(null);
      toast({ title: t('Evaluation started'), body: t('It runs in the background. Progress shows here.') });
      onStarted(run.id);
      await refresh();
    } catch (cause) { setEstimate(null); fail(t('Could not start the evaluation'), cause); }
    finally { setBusy(null); }
  };
  const cancel = async () => {
    if (!active) return;
    setBusy('cancel');
    try {
      await api(`/label-evaluations/${active.id}/cancel`, { method: 'POST' });
      toast({ title: t('Cancelling the evaluation'), body: t('It stops after the corrections being classified now.') });
      await refresh();
    } catch (cause) { fail(t('Could not cancel the evaluation'), cause); }
    finally { setBusy(null); }
  };

  const policies = [
    { value: LIVE, label: options ? policyLabel({ kind: 'live', version: options.live.version }) : t('Live policy') },
    ...(options?.drafts ?? []).map((draft) => ({ value: String(draft.version), label: t('Draft v{0}{1}', draft.version, draft.note ? ` · ${draft.note}` : '') })),
  ];

  return <Card title={t('Run an evaluation')} icon={FlaskConical}
    subtitle={t('Sorts up to {0} approved corrections again and counts how many are right', options?.cap ?? 500)}>
    {error ? <Alert tone="critical" title={t('Evaluation options unavailable')}>{error.message}</Alert>
      : active ? <ActiveRun run={active} cancelling={busy === 'cancel' || active.cancel_requested} onCancel={() => void cancel()}/>
      : <div className="flex flex-wrap items-end gap-4">
          <Select label={t('Policy')} value={policy} onChange={(event) => setPolicy(event.target.value)} options={policies} disabled={loading} wrapperClassName="w-full sm:w-72"/>
          <Toggle checked={compare} onChange={setCompare} label={t('Also run without examples')}/>
          <div className="flex-1"/>
          <Button variant="advance" icon={PlayCircle} loading={busy === 'estimate'} disabled={loading || Boolean(busy)} onClick={() => void prepare()}>
            {busy === 'estimate' ? t('Estimating…') : t('Run evaluation')}
          </Button>
        </div>}
    {estimate && <ConfirmDialog title={t('Run this evaluation?')} tone="primary" confirmLabel={t('Start evaluation')} busy={busy === 'start'}
      body={<div className="flex flex-col gap-2">
        <p className="m-0 font-medium text-ink">{policyLabel(estimate.policy)}{compare ? t(', with and without examples') : ''}</p>
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5">{estimateLines(estimate).map((line) => <li key={line}>{line}</li>)}</ul>
      </div>}
      onConfirm={() => void start()} onCancel={() => setEstimate(null)}/>}
  </Card>;
}

function ActiveRun({ run, cancelling, onCancel }: { run: EvaluationRun; cancelling: boolean; onCancel(): void }) {
  const { label, percent } = progress(run);
  return <div className="flex flex-col gap-2.5" role="status" aria-live="polite">
    <div className="flex flex-wrap items-center gap-2">
      <StatusPill tone={runStatusTone(run.status)} dot>{RUN_STATUS_LABEL[run.status]}</StatusPill>
      <span className="text-body text-ink">{policyLabel(run.policy)}{run.compare_without_examples ? t(', with and without examples') : ''}</span>
      <span className="text-small text-muted tabular-nums">· {label}{' '}{t('classified · started by')}{' '}{run.started_by_email}</span>
      <div className="flex-1"/>
      <Button variant="outline" size="sm" icon={CircleSlash} disabled={cancelling} onClick={onCancel}>{cancelling ? t('Cancelling…') : t('Cancel')}</Button>
    </div>
    <div className="h-1.5 w-full overflow-hidden rounded-pill bg-subtle" aria-hidden="true">
      <div className="h-full rounded-pill bg-advance transition-[width] duration-fast" style={{ width: `${percent}%` }}/>
    </div>
    {run.capped && <p className="m-0 text-small text-muted">{t('Only the newest')}{' '}{run.total.toLocaleString()}{' '}{t('of')}{' '}{run.corrections_available.toLocaleString()}{' '}{t('approved corrections are in this run.')}</p>}
  </div>;
}

function RunsCard({ runs, loading, error, selectedId, onSelect }: {
  runs: EvaluationRun[]; loading: boolean; error: Error | null; selectedId: string | null; onSelect(id: string): void;
}) {
  const columns: Array<DataTableColumn<EvaluationRun>> = [
    { key: 'created_at', label: t('Started'), muted: true, render: (run) => formatDateTime(run.created_at) },
    { key: 'policy', label: t('Policy'), render: (run) => `${policyLabel(run.policy)}${run.compare_without_examples ? t(' · compared') : ''}` },
    { key: 'status', label: t('Status'), render: (run) => <StatusPill tone={runStatusTone(run.status)} dot>{RUN_STATUS_LABEL[run.status]}</StatusPill> },
    { key: 'accuracy', label: t('Accuracy'), align: 'right', render: (run) => formatShare(run.accuracy) },
    { key: 'without', label: t('Without examples'), align: 'right', render: (run) => (run.compare_without_examples ? formatShare(run.accuracy_without_examples) : '—') },
    { key: 'progress', label: t('Classified'), align: 'right', muted: true, render: (run) => progress(run).label },
  ];
  return <Card title={t('Runs')} icon={History} padding={0}>
    <div className="mt-3 border-t border-hairline">
      {error ? <Empty title={t('Runs unavailable')} body={error.message}/>
        : loading ? <div className="p-4 text-small text-muted" role="status">{t('Loading runs…')}</div>
        : <DataTable columns={columns} rows={runs} rowKey={(run) => run.id} onRowClick={(run) => onSelect(run.id)} selectedKey={selectedId ?? undefined}
            caption={t('Evaluation runs')} minWidth={720}
            empty={<Empty icon={FlaskConical} title={t('No evaluations yet')}/>}/>}
    </div>
  </Card>;
}

function RunDetail({ id, polling }: { id: string; polling: boolean }) {
  const detail = useQuery({
    queryKey: ['label-evaluations', 'run', id],
    queryFn: () => api<{ data: EvaluationDetail }>(`/label-evaluations/${id}`),
    refetchInterval: polling ? POLL_MS : false,
  });
  if (detail.isPending) return <Card className="p-6 text-small text-muted" role="status">{t('Loading the run…')}</Card>;
  if (detail.isError) return <Card><Empty title={t('Run unavailable')} body={detail.error.message}/></Card>;
  const run = detail.data.data;
  const withExamples = run.summary.with_examples;
  const without = run.summary.without_examples;
  const notCounted = (withExamples?.errors ?? 0) + (withExamples?.not_evaluable ?? 0);

  return <div className="flex flex-col gap-4">
    <div className="flex flex-wrap items-center gap-2 text-small text-muted">
      <StatusPill tone={runStatusTone(run.status)} dot>{RUN_STATUS_LABEL[run.status]}</StatusPill>
      <span className="text-ink">{policyLabel(run.policy)}</span>
      <span className="tabular-nums">{'· '}{t('started')}{' '}{formatDateTime(run.created_at)}{' '}{t('by')}{' '}{run.started_by_email}</span>
      {run.finished_at && <span className="tabular-nums">{'· '}{t('finished')}{' '}{formatDateTime(run.finished_at)}</span>}
    </div>
    {run.capped && <Alert tone="info" title={t('Capped')}>{t('Only the newest')}{' '}{run.total.toLocaleString()}{' '}{t('of')}{' '}{run.corrections_available.toLocaleString()}{' '}{t('approved corrections were evaluated.')}</Alert>}
    {run.error && <Alert tone={run.status === 'failed' ? 'critical' : 'warning'} title={RUN_STATUS_LABEL[run.status]}>{run.error}</Alert>}

    <section className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(200px,1fr))]">
      <StatTile label={t('Accuracy')} value={formatShare(withExamples?.accuracy)} accent="advance"
        caption={withExamples ? t('{0} of {1} right, with examples', withExamples.correct.toLocaleString(), withExamples.evaluated.toLocaleString()) : t('Nothing classified yet')}
        {...(run.comparison?.accuracy_delta != null ? { delta: t('{0} vs previous run', formatDelta(run.comparison.accuracy_delta)), deltaTone: deltaTone(run.comparison.accuracy_delta) } : {})}/>
      {without && <StatTile label={t('Without examples')} value={formatShare(without.accuracy)} accent="commit"
        caption={t('{0} of {1} right, same corrections', without.correct.toLocaleString(), without.evaluated.toLocaleString())}/>}
      <StatTile label={t('OTHERS reason agreement')} value={formatShare(withExamples?.others_reason.agreement)} accent="none"
        caption={withExamples?.others_reason.expected ? t('{0} of {1} corrections filed as OTHERS', withExamples.others_reason.agreed, withExamples.others_reason.expected) : t('No correction filed as OTHERS')}/>
      <StatTile label={t('Not counted')} value={notCounted.toLocaleString()} accent={notCounted ? 'amber' : 'none'}
        caption={t('{0} without text, {1} the classifier failed on', withExamples?.not_evaluable ?? 0, withExamples?.errors ?? 0)}/>
    </section>

    <section className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <Card title={t('By category')} icon={Table2} padding={0}>
        <div className="mt-3 border-t border-hairline">
          <CategoryTable rows={withExamples?.per_category ?? []}/>
        </div>
      </Card>
      <Card title={t('Most confused')} subtitle={t('Expected → predicted')} icon={ArrowRight} padding={0}>
        <div className="mt-3 border-t border-hairline">
          {withExamples?.confusion.length
            ? <ul className="m-0 list-none p-0">{withExamples.confusion.map((pair) => <li key={`${pair.expected}-${pair.predicted}`}
                className="flex items-center gap-2 border-b border-hairline px-4 py-2.5 last:border-b-0">
                <StatusPill tone={categoryTone(pair.expected)}>{pair.expected}</StatusPill>
                <ArrowRight size={14} aria-hidden="true" className="text-muted"/><span className="sr-only">{t('classified as')}</span>
                <StatusPill tone={categoryTone(pair.predicted)}>{pair.predicted}</StatusPill>
                <span className="ml-auto text-body text-ink tabular-nums">{pair.count.toLocaleString()}</span>
              </li>)}</ul>
            : <Empty title={t('No confusion')} body={t('Every classified correction got its category right.')}/>}
        </div>
      </Card>
    </section>

    {run.comparison && <Card title={t('Changed since the previous run')} icon={History}
      subtitle={t('{0}, finished {1} · {2} corrections in both runs', policyLabel(run.comparison.previous_policy), formatDateTime(run.comparison.previous_finished_at), run.comparison.compared.toLocaleString())}>
      {run.comparison.right_to_wrong.length || run.comparison.wrong_to_right.length
        ? <div className="flex flex-col gap-4">
            {run.comparison.right_to_wrong.length > 0 && <ItemList title={t('Right before, wrong now')} items={run.comparison.right_to_wrong}/>}
            {run.comparison.wrong_to_right.length > 0 && <ItemList title={t('Wrong before, right now')} items={run.comparison.wrong_to_right}/>}
          </div>
        : <p className="m-0 text-body text-muted">{t('Every correction in both runs got the same verdict.')}</p>}
    </Card>}

    <Card title={t('Still wrong')} icon={ListX} padding={0}>
      <div className="mt-3 border-t border-hairline">
        {run.wrong.length
          ? <ul className="m-0 list-none p-0">{run.wrong.map((item) => <li key={`${item.correction_id}-${item.mode}`} className="border-b border-hairline last:border-b-0">
              <ItemRow item={item}/>
            </li>)}</ul>
          : <Empty title={withExamples?.evaluated ? t('Nothing wrong') : t('Nothing classified yet')}
              body={withExamples?.evaluated ? t('The classifier agreed with every correction it classified.') : t('Results appear here as the run goes.')}/>}
      </div>
    </Card>
  </div>;
}

function CategoryTable({ rows }: { rows: CategoryFigures[] }) {
  const columns: Array<DataTableColumn<CategoryFigures>> = [
    { key: 'category', label: t('Category'), render: (row) => <StatusPill tone={categoryTone(row.category)}>{row.category}</StatusPill> },
    { key: 'count', label: t('Corrections'), align: 'right', render: (row) => row.count.toLocaleString() },
    { key: 'correct', label: t('Right'), align: 'right', render: (row) => row.correct.toLocaleString() },
    { key: 'recall', label: <span title={t('Right / corrections a person put in this category')}>{t('Recall')}</span>, align: 'right', render: (row) => formatShare(row.recall) },
    { key: 'precision', label: <span title={t('Right / everything the classifier put in this category')}>{t('Precision')}</span>, align: 'right', render: (row) => formatShare(row.precision) },
  ];
  return <DataTable columns={columns} rows={rows} rowKey={(row) => row.category} caption={t('Figures by category')} minWidth={480}
    empty={<Empty title={t('No figures yet')} body={t('They appear once corrections have been classified.')}/>}/>;
}

function ItemList({ title, items }: { title: string; items: EvaluationItem[] }) {
  return <div>
    <div className="text-label text-muted">{title}</div>
    <ul className="m-0 mt-1 list-none rounded-md border border-hairline p-0">{items.map((item) => <li key={`${item.correction_id}-${item.mode}`} className="border-b border-hairline last:border-b-0">
      <ItemRow item={item}/>
    </li>)}</ul>
  </div>;
}

function ItemRow({ item }: { item: EvaluationItem }) {
  return <div className="flex flex-col gap-1.5 px-4 py-3">
    <div className="flex flex-wrap items-center gap-1.5 text-small">
      <span className="text-muted">{t('Expected')}</span>
      <StatusPill tone={categoryTone(item.expected.category)}>{item.expected.category}</StatusPill>
      {item.expected.others_reason && <span className="text-muted">{othersReasonName(item.expected.others_reason)}</span>}
      <ArrowRight size={14} aria-hidden="true" className="text-muted"/>
      <span className="text-muted">{t('predicted')}</span>
      {item.predicted ? <>
        <StatusPill tone={categoryTone(item.predicted.category)}>{item.predicted.category}</StatusPill>
        {item.predicted.others_reason && <span className="text-muted">{othersReasonName(item.predicted.others_reason)}</span>}
        {item.predicted.confidence && <span className="text-muted">· {t('{0} confidence', t(item.predicted.confidence))}</span>}
      </> : <span className="text-muted">{t('nothing')}</span>}
      {item.mode === 'without_examples' && <StatusPill tone="neutral">{t('Without examples')}</StatusPill>}
    </div>
    <p className="m-0 line-clamp-3 whitespace-pre-wrap break-words text-body leading-[1.45] text-ink">{item.message_text}</p>
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted">
      {noExamplesNote(item) ? <span>{noExamplesNote(item)}</span> : <LabelledExamplesUsed examples={item.examples} linked/>}
      {item.correction_id && <Link to={correctionLink(item.correction_id)}
        className="rounded-xs font-medium text-ink hover:underline focus-visible:shadow-focus focus-visible:outline-none">{t('Open correction')}</Link>}
    </div>
  </div>;
}
