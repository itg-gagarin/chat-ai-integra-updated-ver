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
      toast({ tone: 'info', title: 'Export started', body: 'The file appears in the list below when it is ready. You can leave this page.' });
    },
    onError: (cause) => toast({ tone: 'error', title: 'Export not started', body: message(cause) }),
  });

  const save = useMutation({
    mutationFn: (entry: BulkExport) => download(`/bulk-exports/${entry.id}/file`, entry.file_name ?? 'conversations.xlsx'),
    onSuccess: (name) => {
      void client.invalidateQueries({ queryKey: ['bulk-exports'], exact: true });
      toast({ title: 'Export downloaded', body: `${name}. The download is recorded under your name.` });
    },
    onError: (cause) => toast({ tone: 'error', title: 'Could not download the export', body: message(cause) }),
  });

  const columns: ReadonlyArray<DataTableColumn<BulkExport>> = [
    { key: 'created_at', label: 'Requested', render: (entry) => <div className="min-w-0">
      <div className="leading-[1.3] text-ink">{formatDateTime(entry.created_at)}</div>
      <div className="max-w-[200px] truncate text-small leading-[1.3] text-muted" title={entry.admin_email}>{entry.admin_email}</div>
    </div> },
    { key: 'period', label: 'Started between', render: (entry) => <div className="leading-[1.3]"><div>{entry.date_from}</div><div>{entry.date_to}</div></div> },
    { key: 'categories', label: 'Categories', wrap: true, render: (entry) => <div className="flex flex-wrap items-center gap-1">
      {entry.categories?.length
        ? entry.categories.map((code) => <StatusPill key={code} tone={categoryTone(code)}>{code}</StatusPill>)
        : <span className="text-muted">All</span>}
      {entry.include_confidential && <StatusPill tone="amber">With confidential</StatusPill>}
    </div> },
    { key: 'conversations_total', label: 'Conversations', align: 'right' },
    { key: 'status', label: 'Status', render: (entry) => {
      const state = exportStatus(entry);
      return <div className="flex items-center gap-1.5">
        <StatusPill tone={state.tone} title={entry.error ?? undefined}>{state.label}</StatusPill>
        {entry.download_count > 0 && <span className="text-small text-muted">{entry.download_count === 1 ? '1 download' : `${entry.download_count} downloads`}</span>}
      </div>;
    } },
    { key: 'actions', label: <span className="sr-only">Actions</span>, sticky: 'right', render: (entry) => entry.downloadable
      ? <Button variant="outline" size="sm" icon={Download} disabled={save.isPending} title={`Available until ${formatDateTime(entry.expires_at)}`}
          onClick={() => save.mutate(entry)}>Download</Button> : null },
  ];

  return <>
    <Card title="Export conversations" subtitle="Many conversations in one Excel file" icon={FileSpreadsheet}>
      <div className="flex flex-col gap-4">
        <p className="m-0 text-body leading-relaxed text-muted">
          The file holds full WhatsApp numbers and every message. Whole conversations are exported, by the day they started.
          It is made in the background, can be downloaded for 24 hours by the person who asked for it, and every export is recorded.
        </p>
        <div className="flex flex-wrap items-start gap-4">
          <Input label="First day" type="date" wrapperClassName="w-44" value={period.from} onChange={(event) => setPeriod({ ...period, from: event.target.value })}/>
          <Input label="Last day" type="date" wrapperClassName="w-44" value={period.to} error={problem ?? undefined}
            onChange={(event) => setPeriod({ ...period, to: event.target.value })}/>
        </div>
        <div className="flex flex-col gap-2">
          <div className="text-label text-muted">Categories</div>
          <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
            {selectableCodes(categories, chosen).map((code) => <Toggle key={code} checked={chosen.includes(code)}
              label={<span className="break-all" title={categoryLabel(categories, code)}>{code}</span>}
              onChange={(on) => setChosen(on ? [...chosen, code] : chosen.filter((other) => other !== code))}/>)}
          </div>
          <span className="text-small text-muted">None selected: every category.</span>
        </div>
        <Toggle checked={confidential} onChange={setConfidential} label="Include confidential conversations"
          hint="Confidential categories and misconduct reports. Left out unless this is on."/>
        {preview.isError && <Alert tone="critical" title="Could not count the conversations">{message(preview.error)}</Alert>}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="commit" disabled={!size?.ok || busy || start.isPending} onClick={() => start.mutate()}>
            {start.isPending ? 'Starting…' : 'Make export'}
          </Button>
          <span role="status" className="min-w-0 flex-1 text-small text-muted tabular-nums">
            {busy ? 'An export is being made. One runs at a time.' : problem ? '' : size?.text ?? (preview.isError ? '' : 'Counting…')}
          </span>
        </div>
      </div>
    </Card>

    <Card title="Export history" subtitle="Who exported what. The record stays after the file is removed" icon={History} padding={0}>
      {list.isError
        ? <div className="px-4 pb-4"><Alert tone="critical" title="Could not load the exports">{message(list.error)}</Alert></div>
        : <div className="mt-3 border-t border-hairline"><DataTable columns={columns} rows={exports} rowKey={(entry) => entry.id} rowHeight={48} minWidth={680}
            caption="Bulk exports, newest first" paginate empty={list.isPending ? 'Loading exports…' : 'No bulk export has been made yet.'}/></div>}
    </Card>
  </>;
}
