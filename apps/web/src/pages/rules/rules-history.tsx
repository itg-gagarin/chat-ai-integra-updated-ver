import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { GitBranch, History, Undo2 } from 'lucide-react';
import { Alert, Button, Card, ConfirmDialog, DataTable, Empty, Segmented, StatusPill, type DataTableColumn } from '../../components';
import { api } from '../../lib';
import { roleLabel } from '../settings/admin-users';
import { ACTION_LABEL, formatMoment, type AuditEntry, type VersionSummary } from '../rules-policy.types';
import { PaneCaption } from './rules-shared';
import type { RulesPolicy } from './use-rules-policy';

const asMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

const STATUS = {
  PUBLISHED: { label: 'Published', tone: 'emerald' },
  DRAFT: { label: 'Draft', tone: 'amber' },
  ARCHIVED: { label: 'Archived', tone: 'neutral' },
} as const;

/**
 * Version history and the audit trail, separated.
 *
 * They answer different questions — "what was live when?" versus "who touched this?" — so each
 * has its own view. Both keep every field they had; the tables scroll sideways inside their card
 * on narrow screens rather than the page.
 */
export function RulesHistory({ policy: state }: { policy: RulesPolicy }) {
  const { overview, capabilities, refresh } = state;
  const [view, setView] = useState<'versions' | 'activity'>('versions');
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [confirm, setConfirm] = useState<VersionSummary | null>(null);

  const audit = useQuery({
    queryKey: ['rule-policy-audit'],
    queryFn: () => api<{ data: AuditEntry[] }>('/rules/policy/audit?limit=60'),
  });

  const rollback = useMutation({
    mutationFn: (version: number) => api(`/rules/policy/versions/${version}/rollback`, {
      // The note is stored with the version as sent before the redesign; it is data, not UI text.
      method: 'POST', body: JSON.stringify({ note: `Kembalikan ke v${version}` }),
    }),
    onSuccess: async (_result, version) => {
      setError(''); setOk(`The contents of v${version} are published as a new version.`);
      await refresh();
    },
    onError: (cause) => { setOk(''); setError(asMessage(cause)); },
  });

  if (!overview) return null;
  const versions = overview.versions;

  const versionColumns: DataTableColumn<VersionSummary>[] = [
    {
      key: 'version', label: 'Version', width: 120, render: (version) => <div>
        <div className="font-medium text-ink">v{version.version}</div>
        {version.rolled_back_from !== null && <div className="text-caption text-muted">copy of v{version.rolled_back_from}</div>}
      </div>,
    },
    {
      key: 'status', label: 'Status', width: 150, render: (version) => <div className="flex flex-wrap items-center gap-1.5">
        <StatusPill tone={STATUS[version.status].tone}>{STATUS[version.status].label}</StatusPill>
        {version.is_active && <StatusPill tone="emerald" dot>Live</StatusPill>}
      </div>,
    },
    {
      key: 'note', label: 'Note', wrap: true, render: (version) => version.note
        ? <span className="line-clamp-2 max-w-[320px]" title={version.note}>{version.note}</span>
        : <span className="text-muted">—</span>,
    },
    {
      key: 'created', label: 'Created', render: (version) => <div className="text-small text-muted">
        <div className="tabular-nums">{formatMoment(version.created_at)}</div><div>{version.created_by_email}</div>
      </div>,
    },
    {
      key: 'published', label: 'Published', render: (version) => version.published_at
        ? <div className="text-small text-muted"><div className="tabular-nums">{formatMoment(version.published_at)}</div><div>{version.published_by_email}</div></div>
        : <span className="text-muted">—</span>,
    },
    {
      key: 'actions', label: <span className="sr-only">Actions</span>, align: 'right', sticky: 'right', render: (version) =>
        capabilities.publish && version.status !== 'DRAFT' && !version.is_active
          ? <Button variant="outline" size="sm" icon={Undo2} disabled={rollback.isPending} onClick={() => setConfirm(version)}>Restore</Button>
          : null,
    },
  ];

  const activityColumns: DataTableColumn<AuditEntry>[] = [
    { key: 'time', label: 'Time', muted: true, render: (entry) => formatMoment(entry.created_at) },
    { key: 'action', label: 'Action', render: (entry) => <span className="font-medium text-ink">{ACTION_LABEL[entry.action] ?? entry.action}</span> },
    { key: 'version', label: 'Version', muted: true, render: (entry) => (entry.policy_version === null ? '—' : `v${entry.policy_version}`) },
    {
      key: 'actor', label: 'By', render: (entry) => <div className="text-small">
        <div className="text-ink">{entry.actor_email}</div><div className="text-muted">{roleLabel(entry.actor_role)}</div>
      </div>,
    },
    {
      key: 'detail', label: 'Detail', wrap: true, render: (entry) =>
        <code className="break-words font-mono text-[11px] text-muted">{summariseMetadata(entry.metadata)}</code>,
    },
  ];

  return <div className="flex flex-col gap-4">
    <PaneCaption actions={<Segmented label="History view" value={view} onChange={setView} options={[
      { id: 'versions', label: 'Rule versions', count: versions.length },
      { id: 'activity', label: 'User activity', count: audit.data?.data.length },
    ]} />}>
    </PaneCaption>

    {error && <Alert tone="critical" title="Could not restore the version">{error}</Alert>}
    {ok && <Alert tone="success" title={ok} />}

    {view === 'versions' && <Card padding={0}>
      {versions.length
        ? <DataTable columns={versionColumns} rows={versions} rowKey={(version) => version.id} rowHeight={48} caption="Rule version history" />
        : <Empty icon={GitBranch} title="No versions yet"
          body="The first one appears with the first draft." />}
    </Card>}

    {view === 'activity' && <Card padding={0}>
      {audit.data?.data.length
        ? <DataTable columns={activityColumns} rows={audit.data.data} rowKey={(entry) => entry.id} rowHeight={48}
          maxHeight={560} caption="User activity trail" />
        : <Empty icon={History} title="No activity yet"
          body="Drafts, publishing and restores are recorded here." />}
    </Card>}

    {confirm && <ConfirmDialog
      title={`Restore the contents of v${confirm.version}?`}
      body="They are published as a new version and apply to the next message."
      confirmLabel="Restore" tone="primary" busy={rollback.isPending}
      onCancel={() => setConfirm(null)}
      onConfirm={() => { const target = confirm.version; setConfirm(null); rollback.mutate(target); }}
    />}

  </div>;
}

function summariseMetadata(metadata: Record<string, unknown>): string {
  const labels: Record<string, string> = {
    note: 'note',
    previous_version: 'previous version',
    rolled_back_from: 'restored from version',
    valid: 'valid',
    issue_count: 'issues',
    seeded_from: 'created from',
    from_version: 'from version',
    unchanged: 'unchanged',
    document_hash: 'document fingerprint',
    changed_documents: 'changed documents',
    mode: 'test mode',
    category: 'category',
    message_length: 'message length',
  };
  const displayValue = (value: unknown) => {
    if (value === true) return 'yes';
    if (value === false) return 'no';
    return Array.isArray(value) ? value.join('/') : String(value);
  };
  const parts = Object.entries(metadata)
    .filter(([, value]) => value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && !value.length))
    .map(([key, value]) => `${labels[key] ?? key}=${displayValue(value)}`);
  return parts.join(' · ') || '—';
}

