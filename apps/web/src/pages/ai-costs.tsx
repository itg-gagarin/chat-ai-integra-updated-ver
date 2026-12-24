import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import {
  Alert, BarChart, Card, DataTable, Empty, LineChart, PageBar, Segmented, Skeleton, StatRow, StatTile, StatusPill, type DataTableColumn,
} from '../components';
import { api } from '../lib';
import {
  compactTokens, dailyTokenSeries, formatLatency, formatTokens, formatUsd, purposeLabel,
  type AiCost, type ModelUsage, type UsageFigures,
} from './model-usage';
import { t } from '../i18n/t.ts';

const WINDOWS = ['7', '30', '90'] as const;
type Breakdown = 'purpose' | 'model';
const BREAKDOWNS: ReadonlyArray<{ id: Breakdown; label: string }> = [{ id: 'purpose', label: t('By purpose') }, { id: 'model', label: t('By model') }];

type Row = UsageFigures & { key: string; name: string; title?: string; cost: number | null };

const COLUMNS: ReadonlyArray<DataTableColumn<Row>> = [
  { key: 'cost', label: t('Cost'), align: 'right', render: (row) => <span className="font-semibold">{formatUsd(row.cost)}</span> },
  { key: 'calls', label: t('Calls'), align: 'right', phone: 'aside', render: (row) => formatTokens(row.calls) },
  { key: 'failed', label: t('Failed'), align: 'right', render: (row) => row.failed > 0 ? <StatusPill plain tone="red">{formatTokens(row.failed)}</StatusPill> : <span className="text-muted">0</span> },
  { key: 'input_tokens', label: t('Input'), align: 'right', muted: true, render: (row) => formatTokens(row.input_tokens) },
  { key: 'output_tokens', label: t('Output'), align: 'right', muted: true, render: (row) => formatTokens(row.output_tokens) },
  { key: 'cache_read_input_tokens', label: <span title={t('Input tokens read from the prompt cache')}>{t('Cache read')}</span>, align: 'right', muted: true, render: (row) => formatTokens(row.cache_read_input_tokens) },
  { key: 'cache_creation_input_tokens', label: <span title={t('Input tokens written to the prompt cache')}>{t('Cache write')}</span>, align: 'right', muted: true, render: (row) => formatTokens(row.cache_creation_input_tokens) },
  { key: 'p50', label: <span title={t('Median time per successful call, retries included')}>{t('Typical time')}</span>, align: 'right', muted: true, render: (row) => formatLatency(row.latency_ms.p50) },
];

/**
 * What the assistant's model calls cost and used. The money comes from Langfuse, which knows the
 * price per model; calls and tokens are this system's own count, so they show without Langfuse too.
 */
export function AiCosts() {
  const [days, setDays] = useState<typeof WINDOWS[number]>('30');
  const [breakdown, setBreakdown] = useState<Breakdown>('purpose');
  const usageQuery = useQuery({ queryKey: ['reporting', 'model-usage', Number(days)], queryFn: () => api<{ data: ModelUsage }>(`/reporting/model-usage?days=${days}`) });
  const costQuery = useQuery({ queryKey: ['reporting', 'ai-cost', Number(days)], queryFn: () => api<{ data: AiCost }>(`/reporting/ai-cost?days=${days}`), refetchInterval: 60_000 });
  const usage = usageQuery.data?.data;
  const cost = costQuery.data?.data;
  const money = cost?.status === 'ok' ? cost : null;

  const rows: Row[] = !usage ? [] : breakdown === 'purpose'
    ? usage.by_purpose.map((entry) => ({ ...entry, key: entry.purpose, name: purposeLabel(entry.purpose), title: entry.purpose, cost: money?.by_purpose[entry.purpose] ?? null }))
    : usage.by_model.map((entry) => ({ ...entry, key: entry.model ?? '', name: entry.model ?? t('Unknown model'), cost: money && !money.unpriced_models.includes(entry.model ?? '') ? money.by_model[entry.model ?? ''] ?? null : null }));
  if (money) rows.sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1));
  const chart = usage && dailyTokenSeries(usage);

  return <div className="flex flex-col gap-6">
    <PageBar note={money && money.waiting > 0 ? t('{0} calls on their way to Langfuse', money.waiting.toLocaleString()) : undefined}
      actions={cost?.url ? <a href={cost.url} target="_blank" rel="noreferrer"
        className="inline-flex h-8 items-center gap-2 rounded-sm border border-hairline bg-card px-3 text-body font-medium text-ink hover:bg-hover hover:text-ink hover:no-underline focus-visible:shadow-focus focus-visible:outline-none">
        {t('Open Langfuse')}<ExternalLink size={14} aria-hidden="true" className="text-muted"/>
      </a> : undefined}>
      <Segmented label={t('Date range')} value={days} onChange={setDays} options={WINDOWS.map((window) => ({ id: window, label: t('{0} days', window) }))}/>
    </PageBar>

    {cost?.status === 'not_connected' && <Connect/>}
    {(cost?.status === 'unavailable' || costQuery.isError) && <Alert tone="critical" title={t('The cost could not be read from Langfuse')}>{cost?.error ?? costQuery.error?.message}</Alert>}
    {money?.error && <Alert tone="warning" title={t('New calls are not reaching Langfuse')}>{money.error}</Alert>}
    {money && money.unpriced_models.length > 0 && <Alert tone="warning" title={t('Langfuse has no price for {0}', money.unpriced_models.join(', '))}>
      {t('The total is too low until it does. Add the price in Langfuse under Settings, Models.')}
    </Alert>}

    {usageQuery.isError ? <Card><Empty title={t('Model usage unavailable')} body={usageQuery.error.message}/></Card>
      : !usage ? <Card padding={20}><Skeleton label={t('Loading model usage…')} lines={5}/></Card>
      : usage.totals.calls === 0 ? <Card><Empty title={t('No model calls in this window')}/></Card>
      : <>
        <StatRow>
          {money && <StatTile label={t('Cost')} value={formatUsd(money.total)}
            caption={t('US dollars, {0} a day', formatUsd((money.total ?? 0) / money.window_days))}/>}
          <StatTile label={t('Calls')} value={formatTokens(usage.totals.calls)} caption={usage.totals.failed ? t('{0} failed', formatTokens(usage.totals.failed)) : t('None failed')}/>
          <StatTile label={t('Tokens')} value={compactTokens(usage.totals.total_tokens)} caption={t('{0} in · {1} out', compactTokens(usage.totals.input_tokens), compactTokens(usage.totals.output_tokens))}/>
          <StatTile label={t('Cached input')} value={compactTokens(usage.totals.cache_read_input_tokens + usage.totals.cache_creation_input_tokens)}
            caption={t('{0} read · {1} written', compactTokens(usage.totals.cache_read_input_tokens), compactTokens(usage.totals.cache_creation_input_tokens))}/>
          <StatTile label={t('Typical time')} value={formatLatency(usage.totals.latency_ms.p50)} caption={t('95% within {0}', formatLatency(usage.totals.latency_ms.p95))}/>
        </StatRow>

        {money && <Card title={t('Cost per day')} subtitle={t('US dollars')}>
          <BarChart height={220} axisWidth={56} format={formatUsd} valueLabel={t('Cost')} data={money.daily.map((day) => ({ label: day.day.slice(5), value: day.cost }))}
            ariaLabel={t('Cost per day, last {0} days', money.window_days)}/>
        </Card>}

        <Card title={t('Where it goes')} padding={0} actions={<Segmented<Breakdown> size="sm" label={t('Break down model usage')} value={breakdown} onChange={setBreakdown} options={BREAKDOWNS}/>}>
          <div className="mt-4 border-t border-hairline">
            <DataTable rows={rows} rowKey={(row) => row.key} phoneQuiet={(row) => !row.calls} minWidth={880} caption={breakdown === 'purpose' ? t('Model calls by purpose') : t('Model calls by model')}
              columns={[{ key: 'name', label: breakdown === 'purpose' ? t('Purpose') : t('Model'), render: (row) => <span title={row.title}>{row.name}</span> }, ...COLUMNS.filter((column) => money || column.key !== 'cost')]}/>
          </div>
        </Card>

        <Card title={t('Tokens per day')} subtitle={t('Input, output and cache')}>
          <LineChart height={220} data={chart!.rows} series={chart!.series} format={compactTokens} ariaLabel={t('Model tokens per day by purpose, last {0} days', usage.window_days)}/>
        </Card>
      </>}
  </div>;
}

/** Shown until the server has Langfuse's keys. The keys go in the server's .env and never through the browser. */
function Connect() {
  return <Card title={t('Connect Langfuse to see the cost')} subtitle={t('It prices every AI call. Messages, names and numbers are not sent, only the purpose, model, tokens, time and conversation ID.')}>
    <ol className="m-0 flex list-decimal flex-col gap-2 pl-5 text-body text-ink">
      <li>{t('Create a project on langfuse.com or on your own Langfuse server, version 4 or later.')}</li>
      <li>{t('In that project, open Settings, API keys, and create a key.')}</li>
      <li>{t('Put these in the server’s .env file, then restart the API:')}
        <span className="mt-2 block w-fit max-w-full break-all rounded-sm bg-subtle px-3 py-2 font-mono text-[12px] leading-[1.7]">LANGFUSE_BASE_URL<br/>LANGFUSE_PUBLIC_KEY<br/>LANGFUSE_SECRET_KEY</span>
      </li>
    </ol>
  </Card>;
}
