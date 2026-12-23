import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileSpreadsheet, History } from 'lucide-react';
import { selectableCodes, categoryLabel } from '../../categories';
import {
  Alert, Button, Card, DataTable, Input, StatusPill, Toggle, categoryTone, formatDateTime, type DataTableColumn,
} from '../../components';
import { api, download } from '../../lib';
import { useToast } from '../../toast';
import { useCategories } from '../../use-categories';
import { defaultPeriod, exportStatus, isActive, periodProblem, previewText, type BulkExport, type BulkExportPreview } from './bulk-exports';
import { t } from '../../i18n/t.ts';

const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

/**
 * Settings → Exports, super admin only (the API refuses everyone else): many conversations in one
 * Excel file, made in the background, and the record of every export anyone made.
 */
export function BulkExportsCard() {
  const client = useQueryClient();
  const toast = useToast();
  const categories = useCategories();
  const [period, setPeriod] = useState(() => defaultPeriod(new Date()));
  const [chosen, setChosen] = useState<string[]>([]);
  const [confidential, setConfidential] = useState(false);

  const list = useQuery({
    queryKey: ['bulk-exports'],
    queryFn: () => api<{ data: BulkExport[] }>('/bulk-exports'),
    // Only while a file is being made; it is idle otherwise.
    refetchInterval: (query) => query.state.data?.data.some(isActive) ? 2_000 : false,
  });
  const exports = list.data?.data ?? [];
  const busy = exports.some(isActive);

  const problem = periodProblem(period.from, period.to);
  const filters = { date_from: period.from, date_to: period.to, categories: chosen, include_confidential: confidential };
  const preview = useQuery({
    queryKey: ['bulk-exports', 'preview', filters],
    queryFn: () => api<{ data: BulkExportPreview }>('/bulk-exports/preview', { method: 'POST', body: JSON.stringify(filters) }),
    enabled: !problem,
  });
  const size = !problem && preview.data ? previewText(preview.data.data) : null;

  const start = useMutation({
    mutationFn: () => api<{ data: BulkExport }>('/bulk-exports', { method: 'POST', body: JSON.stringify(filters) }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['bulk-exports'], exact: true });
      toast({ tone: 'info', title: t('Export started'), body: t('The file appears in the list below when it is ready. You can leave this page.') });
    },
    onError: (cause) => toast({ tone: 'error', title: t('Export not started'), body: message(cause) }),
  });

  const save = useMutation({
    mutationFn: (entry: BulkExport) => download(`/bulk-exports/${entry.id}/file`, entry.file_name ?? 'conversations.xlsx'),
    onSuccess: (name) => {
      void client.invalidateQueries({ queryKey: ['bulk-exports'], exact: true });
      toast({ title: t('Export downloaded'), body: t('{0}. The download is recorded under your name.', name) });
    },
    onError: (cause) => toast({ tone: 'error', title: t('Could not download the export'), body: message(cause) }),
  });

  const columns: ReadonlyArray<DataTableColumn<BulkExport>> = [
    { key: 'created_at', label: t('Requested'), render: (entry) => <div className="min-w-0">
      <div className="leading-[1.3] text-ink">{formatDateTime(entry.created_at)}</div>
      <div className="max-w-[200px] truncate text-small leading-[1.3] text-muted" title={entry.admin_email}>{entry.admin_email}</div>
    </div> },
    { key: 'period', label: t('Started between'), render: (entry) => <div className="leading-[1.3]"><div>{entry.date_from}</div><div>{entry.date_to}</div></div> },
    { key: 'categories', label: t('Categories'), wrap: true, render: (entry) => <div className="flex flex-wrap items-center gap-1">
      {entry.categories?.length
        ? entry.categories.map((code) => <StatusPill key={code} tone={categoryTone(code)}>{code}</StatusPill>)
        : <span className="text-muted">{t('All')}</span>}
      {entry.include_confidential && <StatusPill tone="amber">{t('With confidential')}</StatusPill>}
    </div> },
    { key: 'conversations_total', label: t('Conversations'), align: 'right' },
    { key: 'status', label: t('Status'), render: (entry) => {
      const state = exportStatus(entry);
      return <div className="flex items-center gap-1.5">
        <StatusPill tone={state.tone} title={entry.error ?? undefined}>{state.label}</StatusPill>
        {entry.download_count > 0 && <span className="text-small text-muted">{entry.download_count === 1 ? t('1 download') : t('{0} downloads', entry.download_count)}</span>}
      </div>;
    } },
    { key: 'actions', label: <span className="sr-only">{t('Actions')}</span>, sticky: 'right', render: (entry) => entry.downloadable
      ? <Button variant="outline" size="sm" icon={Download} disabled={save.isPending} title={t('Available until {0}', formatDateTime(entry.expires_at))}
          onClick={() => save.mutate(entry)}>{t('Download')}</Button> : null },
  ];

  return <>
    <Card title={t('Export conversations')} subtitle={t('One Excel file, with full numbers and messages. Every export is recorded.')} icon={FileSpreadsheet}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-start gap-4">
          <Input label={t('First day')} type="date" wrapperClassName="w-44" value={period.from} onChange={(event) => setPeriod({ ...period, from: event.target.value })}/>
          <Input label={t('Last day')} type="date" wrapperClassName="w-44" value={period.to} error={problem ?? undefined}
            onChange={(event) => setPeriod({ ...period, to: event.target.value })}/>
        </div>
        <div className="flex flex-col gap-2">
          <div className="text-label text-ink">{t('Categories')}</div>
          <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
            {selectableCodes(categories, chosen).map((code) => <Toggle key={code} checked={chosen.includes(code)}
              label={<span className="break-all" title={categoryLabel(categories, code)}>{code}</span>}
              onChange={(on) => setChosen(on ? [...chosen, code] : chosen.filter((other) => other !== code))}/>)}
          </div>
          <span className="text-small text-muted">{t('None selected: all')}</span>
        </div>
        <Toggle checked={confidential} onChange={setConfidential} label={t('Include confidential conversations')}/>
        {preview.isError && <Alert tone="critical" title={t('Could not count the conversations')}>{message(preview.error)}</Alert>}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="commit" disabled={!size?.ok || busy || start.isPending} onClick={() => start.mutate()}>
            {start.isPending ? t('Starting…') : t('Make export')}
          </Button>
          <span role="status" className="min-w-0 flex-1 text-small text-muted tabular-nums">
            {busy ? t('An export is being made. One runs at a time.') : problem ? '' : size?.text ?? (preview.isError ? '' : t('Counting…'))}
          </span>
        </div>
      </div>
    </Card>

    <Card title={t('Export history')} icon={History} padding={0}>
      {list.isError
        ? <div className="px-4 pb-4"><Alert tone="critical" title={t('Could not load the exports')}>{message(list.error)}</Alert></div>
        : <div className="mt-3 border-t border-hairline"><DataTable columns={columns} rows={exports} rowKey={(entry) => entry.id} rowHeight={56} minWidth={680}
            caption={t('Bulk exports, newest first')} paginate empty={list.isPending ? t('Loading exports…') : t('No bulk export has been made yet.')}/></div>}
    </Card>
  </>;
}
