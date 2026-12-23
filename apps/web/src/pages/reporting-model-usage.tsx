import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Cpu } from 'lucide-react';
import { Card, DataTable, Empty, LineChart, Segmented, StatusPill, type DataTableColumn } from '../components';
import { api } from '../lib';
import {
  compactTokens, dailyTokenSeries, formatLatency, formatTokens, purposeLabel,
  type ModelUsage, type UsageFigures,
} from './model-usage';
import { t } from '../i18n/t.ts';

type Breakdown = 'purpose' | 'model';
const BREAKDOWNS: ReadonlyArray<{ id: Breakdown; label: string }> = [{ id: 'purpose', label: t('By purpose') }, { id: 'model', label: t('By model') }];

type Row = UsageFigures & { key: string; name: string; title?: string };

const NAME_COLUMN: Record<Breakdown, DataTableColumn<Row>> = {
  purpose: { key: 'name', label: t('Purpose'), render: (row) => <span title={row.title}>{row.name}</span> },
  model: { key: 'name', label: t('Model'), mono: true, render: (row) => row.name },
};

const FIGURE_COLUMNS: ReadonlyArray<DataTableColumn<Row>> = [
  { key: 'calls', label: t('Calls'), align: 'right', render: (row) => <span className="font-semibold">{formatTokens(row.calls)}</span> },
  {
    key: 'failed', label: t('Failed'), align: 'right',
    render: (row) => row.failed > 0 ? <StatusPill tone="red">{formatTokens(row.failed)}</StatusPill> : <span className="text-muted">0</span>,
  },
  { key: 'input_tokens', label: t('Input'), align: 'right', muted: true, render: (row) => formatTokens(row.input_tokens) },
  { key: 'output_tokens', label: t('Output'), align: 'right', muted: true, render: (row) => formatTokens(row.output_tokens) },
  { key: 'cache_read_input_tokens', label: <span title={t('Input tokens read from the prompt cache')}>{t('Cache read')}</span>, align: 'right', muted: true, render: (row) => formatTokens(row.cache_read_input_tokens) },
  { key: 'cache_creation_input_tokens', label: <span title={t('Input tokens written to the prompt cache')}>{t('Cache write')}</span>, align: 'right', muted: true, render: (row) => formatTokens(row.cache_creation_input_tokens) },
  { key: 'p50', label: <span title={t('Median time per successful call, retries included')}>p50</span>, align: 'right', muted: true, render: (row) => formatLatency(row.latency_ms.p50) },
  { key: 'p95', label: <span title={t('95th percentile per successful call, retries included')}>p95</span>, align: 'right', muted: true, render: (row) => formatLatency(row.latency_ms.p95) },
];

/** One figure of the summary strip: muted label, value, muted note. */
function Figure({ label, value, note }: { label: string; value: string; note: string }) {
  return <div className="min-w-0">
    <div className="text-label text-muted">{label}</div>
    <div className="text-h3 font-semibold tabular-nums text-ink">{value}</div>
    <div className="truncate text-caption leading-[1.3] text-muted" title={note}>{note}</div>
  </div>;
}

/**
 * Reporting's "Model usage" card: every model call in the same window as the rest of the page,
 * WhatsApp and Playground alike. Tokens only; there is no price table (decided 2026-10-29).
 */
export function ModelUsageCard({ days }: { days: number }) {
  const [breakdown, setBreakdown] = useState<Breakdown>('purpose');
  const query = useQuery({ queryKey: ['reporting', 'model-usage', days], queryFn: () => api<{ data: ModelUsage }>(`/reporting/model-usage?days=${days}`) });
  const usage = query.data?.data;

  const card = (children: ReactNode, padded = true) => <Card title={t('Model usage')} icon={Cpu} padding={padded ? undefined : 0}
    subtitle={t('AI calls and tokens')}
    actions={usage && usage.totals.calls > 0 ? <Segmented<Breakdown> size="sm" label={t('Break down model usage')} value={breakdown} onChange={setBreakdown} options={BREAKDOWNS}/> : undefined}>
    {children}
  </Card>;

  if (query.isError) return card(<Empty title={t('Model usage unavailable')} body={query.error.message}/>);
  if (!usage) return card(<p className="m-0 text-body text-muted" role="status">{t('Loading model usage…')}</p>);
  if (usage.totals.calls === 0) {
    return card(<Empty icon={Cpu} title={t('No model calls in this window')}/>);
  }

  const { totals } = usage;
  const chart = dailyTokenSeries(usage);
  const rows: Row[] = breakdown === 'purpose'
    ? usage.by_purpose.map((entry) => ({ ...entry, key: entry.purpose, name: purposeLabel(entry.purpose), title: entry.purpose }))
    : usage.by_model.map((entry) => ({ ...entry, key: entry.model ?? 'unknown', name: entry.model ?? t('Unknown model') }));

  return card(<>
    <div className="flex flex-col gap-5 p-5">
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(160px,1fr))]">
        <Figure label={t('Calls')} value={formatTokens(totals.calls)} note={totals.failed ? t('{0} failed', formatTokens(totals.failed)) : t('None failed')}/>
        <Figure label={t('Tokens')} value={compactTokens(totals.total_tokens)} note={t('{0} in · {1} out', formatTokens(totals.input_tokens), formatTokens(totals.output_tokens))}/>
        <Figure label={t('Cached input')} value={compactTokens(totals.cache_read_input_tokens + totals.cache_creation_input_tokens)}
          note={t('{0} read · {1} written', formatTokens(totals.cache_read_input_tokens), formatTokens(totals.cache_creation_input_tokens))}/>
        <Figure label={t('Typical time')} value={formatLatency(totals.latency_ms.p50)} note={`p95 ${formatLatency(totals.latency_ms.p95)}`}/>
      </div>
      <div>
        <div className="mb-2 text-label text-muted">{t('Tokens per day, input, output and cache')}{' ('}{usage.timezone})</div>
        <LineChart height={220} data={chart.rows} series={chart.series} format={compactTokens}
          ariaLabel={t('Model tokens per day by purpose, last {0} days', usage.window_days)}/>
      </div>
    </div>
    <div className="border-t border-hairline">
      <DataTable columns={[NAME_COLUMN[breakdown], ...FIGURE_COLUMNS]} rows={rows} rowKey={(row) => row.key} minWidth={760}
        caption={breakdown === 'purpose' ? t('Model calls by purpose') : t('Model calls by model')}/>
    </div>
  </>, false);
}
