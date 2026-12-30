import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Alert, BarChart, Card, DataTable, Empty, LineChart, PageBar, Segmented, Skeleton, StatRow, StatTile, StatusPill, type DataTableColumn,
} from '../components';
import { api } from '../lib';
import {
  compactTokens, dailyTokenSeries, formatLatency, formatTokens, formatUsd, formatPrice, purposeLabel, sourceLabel,
  type AiCost, type ModelPrice, type ModelUsage, type UsageFigures,
} from './model-usage';
import { t } from '../i18n/t.ts';

const WINDOWS = ['7', '30', '90', 'all'] as const;
type Breakdown = 'purpose' | 'source' | 'model';
const BREAKDOWNS: ReadonlyArray<{ id: Breakdown; label: string }> = [{ id: 'purpose', label: t('By purpose') }, { id: 'source', label: t('By source') }, { id: 'model', label: t('By model') }];

type Row = UsageFigures & { key: string; name: string; title?: string; cost: number | null };

const BREAKDOWN_TEXT: Record<Breakdown, { column: string; caption: string }> = {
  purpose: { column: t('Purpose'), caption: t('Model calls by purpose') },
  source: { column: t('Source'), caption: t('Model calls by source') },
  model: { column: t('Model'), caption: t('Model calls by model') },
};

const COLUMNS: ReadonlyArray<DataTableColumn<Row>> = [
  { key: 'cost', label: t('Cost'), align: 'right', phone: 'aside', render: (row) => <span className="font-semibold">{formatUsd(row.cost)}</span> },
  { key: 'calls', label: t('Calls'), align: 'right', render: (row) => formatTokens(row.calls) },
  { key: 'failed', label: t('Failed'), align: 'right', render: (row) => row.failed > 0 ? <StatusPill plain tone="red">{formatTokens(row.failed)}</StatusPill> : <span className="text-muted">0</span> },
  { key: 'input_tokens', label: t('Input'), align: 'right', muted: true, render: (row) => formatTokens(row.input_tokens) },
  { key: 'output_tokens', label: t('Output'), align: 'right', muted: true, render: (row) => formatTokens(row.output_tokens) },
  { key: 'cache_read_input_tokens', label: <span title={t('Input tokens read from the prompt cache')}>{t('Cache read')}</span>, align: 'right', muted: true, render: (row) => formatTokens(row.cache_read_input_tokens) },
  { key: 'cache_creation_input_tokens', label: <span title={t('Input tokens written to the prompt cache')}>{t('Cache write')}</span>, align: 'right', muted: true, render: (row) => formatTokens(row.cache_creation_input_tokens) },
  { key: 'p50', label: <span title={t('Median time per successful call, retries included')}>{t('Typical time')}</span>, align: 'right', muted: true, render: (row) => formatLatency(row.latency_ms.p50) },
];

const priceColumn = (key: Exclude<keyof ModelPrice, 'model'>, label: string): DataTableColumn<ModelPrice> =>
  ({ key, label, align: 'right', render: (row) => <span className="tabular-nums">{formatPrice(row[key])}</span> });
const PRICE_COLUMNS: ReadonlyArray<DataTableColumn<ModelPrice>> = [
  { key: 'model', label: t('Model'), render: (row) => row.model },
  priceColumn('input', t('Input')), priceColumn('output', t('Output')), priceColumn('cache_read', t('Cache read')), priceColumn('cache_write_5m', t('Cache write')),
];

/** What the assistant's model calls cost and used, by this system's own count and price list. */
export function AiCosts() {
  const [days, setDays] = useState<typeof WINDOWS[number]>('30');
  const [breakdown, setBreakdown] = useState<Breakdown>('purpose');
  const usageQuery = useQuery({ queryKey: ['reporting', 'model-usage', days], queryFn: () => api<{ data: ModelUsage }>(`/reporting/model-usage?days=${days}`) });
  const costQuery = useQuery({ queryKey: ['reporting', 'ai-cost', days], queryFn: () => api<{ data: AiCost }>(`/reporting/ai-cost?days=${days}`) });
  const usage = usageQuery.data?.data;
  const money = costQuery.data?.data;

  const rows: Row[] = !usage ? [] : breakdown === 'purpose'
    ? usage.by_purpose.map((entry) => ({ ...entry, key: entry.purpose, name: purposeLabel(entry.purpose), title: entry.purpose, cost: money?.by_purpose[entry.purpose] ?? null }))
    : breakdown === 'source'
    ? usage.by_source.map((entry) => ({ ...entry, key: entry.source, name: sourceLabel(entry.source), cost: money?.by_source[entry.source] ?? null }))
    : usage.by_model.map((entry) => ({ ...entry, key: entry.model ?? '', name: entry.model ?? t('Unknown model'), cost: money && !money.unpriced_models.includes(entry.model ?? '') ? money.by_model[entry.model ?? ''] ?? null : null }));
  if (money) rows.sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1));
  const users: Row[] = (usage?.playground_by_user ?? []).map((entry) => ({
    ...entry, key: entry.admin_id, name: entry.name || entry.email || (entry.admin_id ? t('Deleted user') : t('Not recorded')), title: entry.email ?? undefined,
    cost: money?.playground_by_user[entry.admin_id] ?? null,
  }));
  if (money) users.sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1));
  const chart = usage && dailyTokenSeries(usage);

  return <div className="flex flex-col gap-6">
    <PageBar>
      <Segmented label={t('Date range')} value={days} onChange={setDays} options={WINDOWS.map((window) => ({ id: window, label: window === 'all' ? t('All time') : t('{0} days', window) }))}/>
    </PageBar>

    {costQuery.isError && <Alert tone="critical" title={t('The cost could not be worked out')}>{costQuery.error.message}</Alert>}
    {money && money.unpriced_models.length > 0 && <Alert tone="warning" title={t('No price for {0}', money.unpriced_models.map((model) => model || t('Unknown model')).join(', '))}>
      {t('The total leaves it out. The server administrator adds it to the price list.')}
    </Alert>}

    {usageQuery.isError ? <Card><Empty title={t('Model usage unavailable')} body={usageQuery.error.message}/></Card>
      : !usage ? <Card padding={20}><Skeleton label={t('Loading model usage…')} lines={5}/></Card>
      : usage.totals.calls === 0 ? <Card><Empty title={t('No model calls in this window')}/></Card>
      : <>
        <StatRow>
          {money && <StatTile label={t('Cost')} value={formatUsd(money.total)}
            caption={days === 'all' && money.daily[0] ? t('US dollars since {0}', (money.daily.find((day) => day.cost > 0) ?? money.daily[0]).day) : t('US dollars, {0} a day', formatUsd(money.total / money.window_days))}/>}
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
            <DataTable rows={rows} rowKey={(row) => row.key} phoneQuiet={(row) => !row.calls} minWidth={880} caption={BREAKDOWN_TEXT[breakdown].caption}
              columns={[{ key: 'name', label: BREAKDOWN_TEXT[breakdown].column, render: (row) => <span title={row.title}>{row.name}</span> }, ...COLUMNS.filter((column) => money || column.key !== 'cost')]}/>
          </div>
        </Card>

        {users.length > 0 && <Card title={t('Playground by user')} subtitle={t('Rule tests included')} padding={0}>
          <div className="mt-4 border-t border-hairline">
            <DataTable rows={users} rowKey={(row) => row.key} minWidth={880} caption={t('Playground by user')}
              columns={[{ key: 'name', label: t('User'), render: (row) => <span title={row.title}>{row.name}</span> }, ...COLUMNS.filter((column) => money || column.key !== 'cost')]}/>
          </div>
        </Card>}

        <Card title={t('Tokens per day')} subtitle={t('Input, output and cache')}>
          <LineChart height={220} data={chart!.rows} series={chart!.series} format={compactTokens} ariaLabel={t('Model tokens per day by purpose, last {0} days', usage.window_days)}/>
        </Card>

        {money && money.prices.length > 0 && <Card title={t('Prices used')} subtitle={t('US dollars per million tokens, checked {0}', money.prices_checked_at)} padding={0}>
          <div className="mt-4 border-t border-hairline">
            <DataTable rows={money.prices} rowKey={(row) => row.model} minWidth={640} caption={t('Prices used')} columns={PRICE_COLUMNS}/>
          </div>
        </Card>}
      </>}
  </div>;
}
