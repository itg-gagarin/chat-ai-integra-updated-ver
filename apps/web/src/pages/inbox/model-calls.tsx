import { useEffect, useRef } from 'react';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { ChevronRight, Cpu, TriangleAlert } from 'lucide-react';
import { StatusPill, formatClock } from '../../components';
import { ApiError, api, cn } from '../../lib';
import {
  callSummary, callTotals, formatLatency, formatTokens, purposeLabel, shortModelName,
  type ConversationModelCalls, type ModelCall, type ModelCallGroup,
} from '../model-usage';
import { PanelSection } from './parts';

export type ModelCallsQuery = UseQueryResult<{ data: ConversationModelCalls }, Error>;

/**
 * Every model call of one conversation, fetched once and shared by the thread (a toggle under each
 * customer message) and the context panel (one total line). Tokens and timings only — no prompt
 * and no answer is stored.
 *
 * It refreshes with the thread: when the thread's data is newer than the calls (the Refresh button,
 * a taken-over thread polling for new messages), the calls are fetched again.
 */
export function useConversationModelCalls(conversationId: string | undefined, threadUpdatedAt: number): ModelCallsQuery {
  const query = useQuery({
    queryKey: ['conversation', conversationId, 'model-calls'],
    queryFn: () => api<{ data: ConversationModelCalls }>(`/observability/conversations/${conversationId}/model-calls`),
    enabled: Boolean(conversationId),
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 1,
  });
  // The thread this conversation last showed. Its first load is not a refresh (the calls are
  // loading alongside it); a later, newer one is.
  const seen = useRef<{ id: string | undefined; at: number }>({ id: conversationId, at: threadUpdatedAt });
  const { refetch } = query;
  useEffect(() => {
    const previous = seen.current;
    seen.current = { id: conversationId, at: threadUpdatedAt };
    if (previous.id === conversationId && previous.at && threadUpdatedAt > previous.at) void refetch();
    // Only a newer thread should trigger this, not the calls' own refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, threadUpdatedAt]);
  return query;
}

/**
 * The toggle in a customer message's meta row: "4 calls · 17.5k tokens". It appears while the
 * message is hovered or holds keyboard focus, and always on a device without hover, while open,
 * and when a call failed — a failure should not hide behind a hover.
 */
export function ModelUsageToggle({ groups, open, panelId, onToggle }: {
  groups: ReadonlyArray<ModelCallGroup>; open: boolean; panelId: string; onToggle(): void;
}) {
  const totals = callTotals(groups);
  const summary = callSummary(totals);
  const failed = totals.failed > 0;
  return <button type="button" aria-expanded={open} aria-controls={panelId} onClick={onToggle}
    aria-label={`${open ? 'Hide' : 'Show'} model usage for this message: ${summary}${failed ? `, ${totals.failed} failed` : ''}`}
    className={cn('inline-flex h-6 items-center gap-1 rounded-xs px-1.5 text-caption font-medium tabular-nums transition-[color,background-color,opacity] duration-fast',
      'hover:bg-subtle hover:text-ink focus-visible:shadow-focus focus-visible:outline-none',
      failed ? 'text-status-red' : 'text-muted',
      open || failed ? 'opacity-100' : 'opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100 [@media(hover:none)]:opacity-100')}>
    {failed ? <TriangleAlert size={12} aria-hidden="true" className="shrink-0"/> : <Cpu size={12} aria-hidden="true" className="shrink-0"/>}
    <span>{summary}</span>
    <ChevronRight size={12} aria-hidden="true" className={cn('shrink-0 transition-transform duration-fast', open && 'rotate-90')}/>
  </button>;
}

/** One label / value pair of a call's figures. Values never truncate; the row wraps instead. */
function Figure({ label, value, title }: { label: string; value: string; title?: string }) {
  return <div className="inline-flex min-w-0 max-w-full items-baseline gap-1">
    <dt className="shrink-0 text-muted">{label}</dt>
    <dd className="m-0 min-w-0 break-words text-ink tabular-nums" title={title}>{value}</dd>
  </div>;
}

function CallFigures({ call }: { call: Pick<ModelCall, 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens' | 'latency_ms'> }) {
  return <>
    <Figure label="In" value={formatTokens(call.input_tokens)}/>
    <Figure label="Out" value={formatTokens(call.output_tokens)}/>
    <Figure label="Cache read" value={formatTokens(call.cache_read_input_tokens ?? 0)}/>
    {Boolean(call.cache_creation_input_tokens) && <Figure label="Cache write" value={formatTokens(call.cache_creation_input_tokens)}/>}
    <Figure label="Latency" value={formatLatency(call.latency_ms)}/>
  </>;
}

/**
 * The calls behind one customer message, opened under its meta row: per call the purpose, the
 * model, tokens, latency, time and outcome, then a totals row. Several can be open at once.
 */
export function ModelUsagePanel({ id, groups }: { id: string; groups: ReadonlyArray<ModelCallGroup> }) {
  const calls = groups.flatMap((group) => group.calls);
  const totals = callTotals(groups);
  return <div id={id} role="region" aria-label="Model usage for this message" className="w-full rounded-md border border-hairline bg-card text-small">
    <ol className="m-0 flex list-none flex-col p-0">
      {calls.map((call) => <li key={call.id} className="flex flex-col gap-1 border-b border-hairline px-3 py-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium text-ink" title={call.purpose}>{purposeLabel(call.purpose)}</span>
          {call.status === 'error' && <StatusPill tone="red">Failed</StatusPill>}
          <span className="ml-auto text-caption text-muted tabular-nums">{formatClock(call.created_at)}</span>
        </div>
        <dl className="m-0 flex flex-wrap gap-x-3 gap-y-0.5 text-caption">
          <Figure label="Model" value={shortModelName(call.model)} title={call.model ?? undefined}/>
          <CallFigures call={call}/>
        </dl>
        {call.status === 'error' && <p className="m-0 line-clamp-2 break-words text-caption leading-[1.3] text-muted" title={call.error ?? undefined}>
          {call.error ?? 'No detail recorded'}
        </p>}
      </li>)}
    </ol>
    <div className="flex flex-col gap-1 rounded-b-md bg-subtle px-3 py-2">
      <span className="font-medium text-ink">Total · {totals.calls} {totals.calls === 1 ? 'call' : 'calls'}{totals.failed ? ` · ${totals.failed} failed` : ''}</span>
      <dl className="m-0 flex flex-wrap gap-x-3 gap-y-0.5 text-caption">
        <CallFigures call={totals}/>
      </dl>
    </div>
  </div>;
}

/**
 * The context panel's one line for the whole conversation. The per-message detail lives in the
 * thread, under each customer message.
 */
export function ModelUsageSummary({ query }: { query: ModelCallsQuery }) {
  const data = query.data?.data;
  let line: string;
  if (query.isError) line = `Unavailable: ${query.error.message}`;
  else if (!data) line = 'Loading…';
  else if (data.totals.calls === 0) line = 'No model calls recorded for this session.';
  else {
    line = `${formatTokens(data.totals.calls)} ${data.totals.calls === 1 ? 'call' : 'calls'} · ${formatTokens(data.totals.input_tokens)} in · ${formatTokens(data.totals.output_tokens)} out`;
    if (data.truncated) line += ' (first calls only)';
  }
  return <PanelSection icon={Cpu} title="Model usage">
    <p className="m-0 text-small text-muted tabular-nums" role={data ? undefined : 'status'}>
      {line}
      {data && data.totals.failed > 0 && <> · <span className="text-status-red">{formatTokens(data.totals.failed)} failed</span></>}
    </p>
    {data && data.totals.calls > 0 && <p className="m-0 text-caption text-muted">Per message: hover a customer message and open its model usage.</p>}
  </PanelSection>;
}
