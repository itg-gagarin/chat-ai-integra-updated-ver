import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Archive, ArchiveRestore, CloudUpload, FileText, RefreshCw, RotateCcw, Search, Tags, Trash2, Upload,
} from 'lucide-react';
import {
  Alert, Button, Card, ConfirmDialog, DataTable, Dialog, DropdownMenu, Empty, Field, IconButton, Input, Locked, Select, StatTile,
  StatusPill, TableToolbar, formatDate, type DataTableColumn, type MenuItem, type PillTone,
} from '../components';
import { useAuth } from '../auth';
import { canWriteKnowledgeDocument, departmentPhrase, isLimited, limitOf, writableKnowledgeDepartments } from '../departments';
import { api } from '../lib';
import {
  CATEGORY_OPTIONS, LANGUAGE_OPTIONS, LabelEditor, useDepartmentOptions,
  categoryName, isArchived, isProductEvidence, labelOf, type KnowledgeDoc as Doc,
} from './knowledge-labels';
import { t } from '../i18n/t.ts';

/**
 * The two ways to stop using a document, and why both exist.
 *
 * Archiving is the one to reach for: it deletes the embeddings — which is what actually stops the
 * document being read, since retrieval searches the vectors and not the document row — while the
 * file, its labels and its checksum stay put. That last part matters more than it looks: because
 * the checksum survives, an archived document cannot be quietly resurrected by re-uploading the
 * same bytes, and bringing it back is a deliberate act that re-embeds it.
 *
 * Deleting is for when the file itself should not be on the server any more. Nothing survives it.
 */
type Pending = { doc: Doc; action: 'archive' | 'delete' };

/** Ingestion states still on their way to READY. */
const IN_PROGRESS = new Set(['UPLOADED', 'QUEUED', 'PROCESSING']);

const STATUS: Record<string, { label: string; tone: PillTone }> = {
  READY: { label: t('Ready'), tone: 'emerald' },
  FAILED: { label: t('Failed'), tone: 'red' },
  PROCESSING: { label: t('Processing'), tone: 'amber' },
  QUEUED: { label: t('Queued'), tone: 'amber' },
  UPLOADED: { label: t('Uploaded'), tone: 'amber' },
};

const statusOf = (doc: Doc): { label: string; tone: PillTone } => isArchived(doc)
  ? { label: t('Archived'), tone: 'neutral' }
  : STATUS[doc.processing_status] ?? { label: doc.processing_status.charAt(0) + doc.processing_status.slice(1).toLowerCase(), tone: 'amber' };


/**
 * Archived rows are dimmed rather than hidden or moved to a second table: an archived document is
 * still on the server, and it has to stay findable by the person who wants it back. The row
 * actions stay at full strength.
 */
const DIMMED = '[&>td:not(:last-child)]:opacity-60';

export function Knowledge() {
  const input = useRef<HTMLInputElement>(null); const [uploading, setUploading] = useState(false); const [error, setError] = useState('');
  const [meta, setMeta] = useState({ title: '', category: 'PRODUCT_CATALOG', department: 'SALES', language: 'id' });
  const [uploadOpen, setUploadOpen] = useState(false);
  const [search, setSearch] = useState('');
  const query = useQuery({ queryKey: ['knowledge'], queryFn: () => api<{ data: Doc[] }>('/knowledge') });
  const upload = async (file?: File) => {
    if (!file) return;
    setUploading(true); setError('');
    const form = new FormData();
    form.append('file', file);
    form.append('chatbot_id', 'INTEGRA_DEFAULT');
    // Tags travel with the document and end up on every chunk, which is what makes retrieval
    // filtering possible. Title falls back to the file name, exactly as the API already did.
    form.append('title', meta.title.trim() || file.name);
    form.append('category', meta.category);
    form.append('department', meta.department);
    form.append('language', meta.language);
    try {
      await api('/knowledge/upload', { method: 'POST', body: form });
      setMeta((current) => ({ ...current, title: '' }));
      setUploadOpen(false);
      setNotice(t('Document uploaded. It is processed in the background and used once its status is Ready.'));
      await query.refetch();
    }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setUploading(false); }
  };
  const fail = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause));
  const retry = useMutation({ mutationFn: (id: string) => api(`/knowledge/${id}/retry`, { method: 'POST', body: '{}' }), onSuccess: () => { setError(''); query.refetch(); }, onError: fail });

  const [editing, setEditing] = useState<Doc | null>(null);
  const [notice, setNotice] = useState('');

  const saveLabels = useMutation({
    mutationFn: ({ id, labels }: { id: string; labels: Record<string, string | null> }) =>
      api<{ reindex_queued: boolean }>(`/knowledge/${id}/labels`, { method: 'POST', body: JSON.stringify(labels) }),
    onSuccess: (result) => {
      setError(''); setEditing(null);
      setNotice(result.reindex_queued
        ? t('Labels saved. The document is queued for reprocessing so every chunk carries the new labels.')
        : t('Title saved. No reprocessing is needed because the title is not used to filter search.'));
      query.refetch();
    },
    onError: fail,
  });

  const reindex = useMutation({
    mutationFn: (id: string) => api(`/knowledge/${id}/reindex`, { method: 'POST', body: '{}' }),
    onSuccess: () => { setError(''); setNotice(t('The document is queued for reprocessing.')); query.refetch(); },
    onError: fail,
  });

  const { user } = useAuth();
  const canRemove = user?.role === 'SUPER_ADMIN';
  // Uploading, relabelling, reprocessing and retrying, as the API enforces (2026-11-19).
  const canWrite = canRemove || user?.role === 'KNOWLEDGE_EDITOR' || user?.role === 'DEPARTMENT_ADMIN';
  // An account limited to departments sees its departments plus GENERAL, and changes only its
  // own departments' documents (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 4; the server enforces it).
  const limited = isLimited(user);
  const ownDepartments = departmentPhrase(limitOf(user));
  const departmentOptions = useDepartmentOptions();
  const uploadDepartments = writableKnowledgeDepartments(user, departmentOptions.map(([value]) => value));
  const canChange = (doc: Doc) => canWrite && canWriteKnowledgeDocument(user, doc.department);
  const [pending, setPending] = useState<Pending | null>(null);

  const settle = (message: string) => { setError(''); setPending(null); setNotice(message); query.refetch(); };

  const archive = useMutation({
    mutationFn: (id: string) => api<{ chunks_removed: number }>(`/knowledge/${id}/archive`, { method: 'POST', body: '{}' }),
    onSuccess: (result) => settle(t('Document archived. The file is kept.')),
    onError: fail,
  });

  const restore = useMutation({
    mutationFn: (id: string) => api(`/knowledge/${id}/restore`, { method: 'POST', body: '{}' }),
    onSuccess: () => settle(t('Document restored and queued to be indexed again. It is not used until its status is Ready.')),
    onError: fail,
  });

  const remove = useMutation({
    mutationFn: (id: string) => api<{ chunks_removed: number; file_removed: boolean }>(`/knowledge/${id}/delete`, { method: 'POST', body: '{}' }),
    // A stored file that refused to go is worth saying out loud rather than hiding behind a tick:
    // the document is already unreachable, but somebody has to know an orphan was left behind.
    onSuccess: (result) => settle(result.file_removed
      ? t('Document deleted permanently.')
      : t('Document removed from the index and the database, but its file could not be deleted from storage. Check the API log.')),
    onError: fail,
  });

  const busy = archive.isPending || restore.isPending || remove.isPending;
  const docs = query.data?.data ?? [];

  const counts = useMemo(() => {
    const active = docs.filter((doc) => !isArchived(doc));
    const processing = active.filter((doc) => IN_PROGRESS.has(doc.processing_status));
    return {
      active: active.length,
      archived: docs.length - active.length,
      evidence: active.filter(isProductEvidence).length,
      processing,
      failed: active.filter((doc) => doc.processing_status === 'FAILED').length,
    };
  }, [docs]);

  const needle = search.trim().toLowerCase();
  const visible = needle
    ? docs.filter((doc) => [doc.title, doc.original_filename, categoryName(doc.category), labelOf(departmentOptions, doc.department)]
        .some((value) => value?.toLowerCase().includes(needle)))
    : docs;

  const openUpload = () => {
    setError(''); setNotice('');
    // A limited editor may only label an upload with one of its own departments.
    if (!uploadDepartments.includes(meta.department)) setMeta((current) => ({ ...current, department: uploadDepartments[0] ?? current.department }));
    setUploadOpen(true);
  };

  const actionsFor = (doc: Doc): MenuItem[] => {
    const archived = isArchived(doc);
    const actions: MenuItem[] = [];
    if (canChange(doc)) actions.push({ label: t('Edit labels'), icon: Tags, onSelect: () => { setNotice(''); setEditing(doc); } });
    if (canChange(doc) && !archived && doc.processing_status === 'READY') actions.push({
      label: t('Reprocess'), icon: RefreshCw, disabled: reindex.isPending,
      onSelect: () => reindex.mutate(doc.id),
    });
    if (canChange(doc) && !archived && doc.processing_status === 'FAILED') actions.push({
      label: retry.isPending ? t('Queueing…') : t('Retry'), icon: RotateCcw, disabled: retry.isPending, onSelect: () => retry.mutate(doc.id),
    });
    // Archiving can be undone, so whoever changes a document may do it; deleting stays with a super admin.
    if (user?.role !== 'KNOWLEDGE_EDITOR' && canChange(doc)) actions.push(archived
      ? { label: t('Restore'), icon: ArchiveRestore, disabled: busy,
          onSelect: () => { setNotice(''); restore.mutate(doc.id); } }
      : { label: t('Archive'), icon: Archive, disabled: busy, hint: t('Can be undone'),
          onSelect: () => { setNotice(''); setPending({ doc, action: 'archive' }); } });
    if (canRemove) actions.push({
      label: t('Delete permanently'), icon: Trash2, disabled: busy, destructive: true,
      onSelect: () => { setNotice(''); setPending({ doc, action: 'delete' }); },
    });
    return actions;
  };

  const columns: ReadonlyArray<DataTableColumn<Doc>> = [
    {
      key: 'document', label: t('Document'), wrap: true, render: (doc) => <div className="flex min-w-0 items-center gap-2.5">
        <FileText size={16} aria-hidden="true" className="shrink-0 text-muted"/>
        <div className="min-w-0 py-1">
          <div className="max-w-[280px] truncate text-body font-medium text-ink" title={doc.title}>{doc.title}</div>
          {doc.original_filename !== doc.title &&
            <div className="max-w-[280px] truncate text-caption text-muted" title={doc.original_filename}>{doc.original_filename}</div>}
        </div>
      </div>,
    },
    {
      key: 'label', label: t('Label'), wrap: true, render: (doc) => <div className="flex items-center gap-2">
        <span className={doc.category ? 'text-ink' : 'text-muted'}>{categoryName(doc.category) ?? t('Unlabelled')}</span>
        {isProductEvidence(doc) && <StatusPill tone="advance" title={t('Read when the product group of a Sales message is guessed')}>{t('Product routing')}</StatusPill>}
      </div>,
    },
    {
      key: 'department', label: t('Department'), wrap: true,
      render: (doc) => <span className={doc.department ? undefined : 'text-muted'}>{labelOf(departmentOptions, doc.department) ?? doc.department ?? '—'}</span>,
    },
    { key: 'language', label: t('Language'), muted: true, wrap: true, render: (doc) => labelOf(LANGUAGE_OPTIONS, doc.language) ?? doc.language ?? '—' },
    { key: 'size', label: t('Size'), align: 'right', muted: true, render: (doc) => formatBytes(doc.file_size) },
    {
      key: 'status', label: t('Status'), wrap: true, render: (doc) => {
        const archived = isArchived(doc);
        const status = statusOf(doc);
        return <div className="flex flex-col items-start gap-1 py-1.5">
          <StatusPill plain tone={status.tone} dot>{status.label}</StatusPill>
          {archived && <div className="text-caption text-muted">{t('Not used for answers')}{doc.archived_at ? ` · ${formatDate(doc.archived_at)}` : ''}
            {doc.archived_by ? ` · ${doc.archived_by}` : ''}
          </div>}
          {/* The reason was already recorded on the row and simply never shown, so a
              failed upload read as "FAILED" and nothing else — nowhere to go but the
              container logs. */}
          {!archived && doc.processing_status === 'FAILED' && doc.error_message &&
            <div className="max-w-xs text-caption leading-relaxed text-status-red">{doc.error_message}</div>}
        </div>;
      },
    },
    { key: 'updated', label: t('Updated'), align: 'right', muted: true, render: (doc) => formatDate(doc.updated_at ?? doc.created_at) },
    {
      key: 'actions', label: <span className="sr-only">{t('Actions')}</span>, width: 64, align: 'right', sticky: 'right', className: '!px-3',
      render: (doc) => {
        const items = actionsFor(doc);
        return items.length ? <DropdownMenu label={t('Actions for {0}', doc.title)} items={items}/> : null;
      },
    },
  ];

  return <div className="flex flex-col gap-6">
    <div className="flex flex-wrap items-center gap-3">
      <p className="m-0 min-w-60 flex-1 text-body text-muted">{t('Documents the assistant reads before it answers')}</p>
      <IconButton icon={RefreshCw} label={t('Refresh')} loading={query.isFetching} onClick={() => query.refetch()} disabled={query.isFetching}/>
      {canWrite && <Button variant="advance" icon={Upload} onClick={openUpload}>{t('Upload file')}</Button>}
    </div>

    {query.data && <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(180px,1fr))]">
      <StatTile label={t('Documents in use')} value={counts.active.toLocaleString()} accent="advance"
        caption={counts.archived ? t('{0} archived', counts.archived.toLocaleString()) : undefined}/>
      <StatTile label={t('Product routing evidence')} value={counts.evidence.toLocaleString()} accent="commit" />
      <StatTile label={t('Processing')} value={counts.processing.length.toLocaleString()} accent="amber"
        caption={counts.processing.length === 1 ? counts.processing[0]!.title : undefined}/>
      <StatTile label={t('Failed')} value={counts.failed.toLocaleString()} accent="red" caption={counts.failed ? t('Retry or relabel') : undefined}/>
    </div>}

    {notice && !uploadOpen && <Alert tone="success" title={notice}/>}
    {error && !uploadOpen && <Alert tone="critical" title={t('Something went wrong')}>{error}</Alert>}
    {query.error && <Alert tone="critical" title={t('The documents could not be loaded')}>
      {query.error instanceof Error ? query.error.message : String(query.error)}
    </Alert>}

    <Card padding={0}>
      {query.isLoading
        ? <div className="px-4 py-10 text-center text-body text-muted">{t('Loading documents…')}</div>
        : docs.length === 0
          ? <Empty icon={FileText} title={limited ? t('No {0} or GENERAL documents yet', ownDepartments) : t('No documents yet')}
              body={canWrite
                ? t('Upload the first one.')
                : undefined}
              action={canWrite ? <Button variant="outline" icon={Upload} onClick={openUpload}>{t('Upload file')}</Button> : undefined}/>
          : <><TableToolbar><div className="w-full sm:w-72"><Input compact icon={Search} type="search" value={search} placeholder={t('Search')} aria-label={t('Search documents')}
              onChange={(event) => setSearch(event.target.value)}/></div></TableToolbar>
            <DataTable rows={visible} rowKey={(doc) => doc.id} columns={columns} rowHeight={56} paginate minWidth={880}
              caption={t('Knowledge documents')} rowClassName={(doc) => isArchived(doc) ? DIMMED : undefined}
              empty={t('No documents match “{0}”. Clear the search to see all {1} documents.', search.trim(), docs.length.toLocaleString())}/></>}
      {!canWrite && docs.length > 0 && <div className="border-t border-hairline px-5 py-4"><Locked>{t('Only a department admin or super admin can change documents.')}</Locked></div>}
    </Card>

    {uploadOpen && <Dialog title={t('Upload document')} width={640} busy={uploading}
      onClose={() => { setUploadOpen(false); setError(''); }}
      footer={<Button variant="outline" onClick={() => { setUploadOpen(false); setError(''); }} disabled={uploading}>{t('Cancel')}</Button>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('Title')} hint={t('Leave empty to use the file name.')} className="sm:col-span-2">
          <Input value={meta.title} placeholder={t('e.g. Door catalog 2026')}
            onChange={(event) => setMeta({ ...meta, title: event.target.value })}/>
        </Field>
        <Field label={t('Document category')} className="sm:col-span-2">
          <Select value={meta.category} onChange={(event) => setMeta({ ...meta, category: event.target.value })}>
            {CATEGORY_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        </Field>
        <Field label={t('Department')}>
          <Select value={meta.department} onChange={(event) => setMeta({ ...meta, department: event.target.value })}>
            {departmentOptions.filter(([value]) => uploadDepartments.includes(value))
              .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        </Field>
        <Field label={t('Document language')}>
          <Select value={meta.language} onChange={(event) => setMeta({ ...meta, language: event.target.value })}>
            {LANGUAGE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        </Field>
      </div>
      <p className="mb-0 mt-3 text-small text-muted">
        <span className="font-semibold text-ink">{t('Product catalog + Sales')}</span>{' '}{t('also helps to find the product team.')}</p>
      <div className="mt-4 flex flex-col items-center rounded-md border border-dashed border-hairline-strong px-4 py-6 text-center"
        onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (!uploading) upload(e.dataTransfer.files[0]); }}>
        <div className="grid h-9 w-9 place-items-center rounded-md bg-subtle text-muted"><CloudUpload size={17} aria-hidden="true"/></div>
        <div className="mt-3 text-h4 text-ink">{t('Drop a file here')}</div>
        <div className="mt-1 text-small text-muted">{t('PDF, DOCX, TXT or Markdown · up to 20 MB')}</div>
        <Button variant="commit" icon={Upload} className="mt-4" onClick={() => input.current?.click()} disabled={uploading}>
          {uploading ? t('Uploading…') : t('Choose file')}
        </Button>
        <input ref={input} hidden type="file" accept=".pdf,.docx,.txt,.md"
          onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; upload(file); }}/>
      </div>
      {error && <Alert tone="critical" title={t('The file could not be uploaded')} className="mt-4">{error}</Alert>}
    </Dialog>}

    {editing && <LabelEditor doc={editing} saving={saveLabels.isPending} departments={limited ? uploadDepartments : undefined}
      onCancel={() => setEditing(null)} onSave={(labels) => saveLabels.mutate({ id: editing.id, labels })}/>}

    {pending?.action === 'archive' && <ConfirmDialog
      title={t('Stop using this document?')}
      tone="primary"
      confirmLabel={archive.isPending ? t('Archiving…') : t('Archive')}
      busy={archive.isPending}
      onCancel={() => setPending(null)}
      onConfirm={() => archive.mutate(pending.doc.id)}
      body={<>
        <strong className="text-ink">{pending.doc.title}</strong>{' '}{t('is no longer read by the assistant. The file stays and can be used again at any time.')}</>} />}

    {pending?.action === 'delete' && <ConfirmDialog
      title={t('Delete this document permanently?')}
      confirmLabel={remove.isPending ? t('Deleting…') : t('Delete permanently')}
      busy={remove.isPending}
      onCancel={() => setPending(null)}
      onConfirm={() => remove.mutate(pending.doc.id)}
      body={<>
        <strong className="text-ink">{pending.doc.title}</strong>{' '}{t('and its file are deleted. This cannot be undone. To only stop using it, choose')}{' '}<strong className="text-ink">{t('Archive')}</strong>.
      </>} />}
  </div>;
}

function formatBytes(value: number) { if (value < 1024) return `${value} B`; if (value < 1048576) return `${(value / 1024).toFixed(1)} KB`; return `${(value / 1048576).toFixed(1)} MB`; }
