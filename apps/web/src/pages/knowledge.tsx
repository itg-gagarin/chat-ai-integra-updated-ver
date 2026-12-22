import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Archive, ArchiveRestore, CloudUpload, FileText, RefreshCw, RotateCcw, Search, Tags, Trash2, Upload,
} from 'lucide-react';
import {
  Alert, Button, Card, ConfirmDialog, DataTable, Dialog, DropdownMenu, Empty, Field, IconButton, Input, Locked, Select, StatTile,
  StatusPill, formatDate, type DataTableColumn, type MenuItem, type PillTone,
} from '../components';
import { useAuth } from '../auth';
import { canWriteKnowledgeDocument, departmentPhrase, isLimited, limitOf, writableKnowledgeDepartments } from '../departments';
import { api } from '../lib';
import {
  CATEGORY_OPTIONS, LANGUAGE_OPTIONS, LabelEditor, useDepartmentOptions,
  categoryName, isArchived, isProductEvidence, labelOf, type KnowledgeDoc as Doc,
} from './knowledge-labels';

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
  READY: { label: 'Ready', tone: 'emerald' },
  FAILED: { label: 'Failed', tone: 'red' },
  PROCESSING: { label: 'Processing', tone: 'amber' },
  QUEUED: { label: 'Queued', tone: 'amber' },
  UPLOADED: { label: 'Uploaded', tone: 'amber' },
};

const statusOf = (doc: Doc): { label: string; tone: PillTone } => isArchived(doc)
  ? { label: 'Archived', tone: 'neutral' }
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
      setNotice('Document uploaded. It is processed in the background and used once its status is Ready.');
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
        ? 'Labels saved. The document is queued for reprocessing so every chunk carries the new labels.'
        : 'Title saved. No reprocessing is needed because the title is not used to filter search.');
      query.refetch();
    },
    onError: fail,
  });

  const reindex = useMutation({
    mutationFn: (id: string) => api(`/knowledge/${id}/reindex`, { method: 'POST', body: '{}' }),
    onSuccess: () => { setError(''); setNotice('The document is queued for reprocessing.'); query.refetch(); },
    onError: fail,
  });

  const { user } = useAuth();
  const canRemove = user?.role === 'SUPER_ADMIN';
  // Uploading, relabelling, reprocessing and retrying, as the API enforces (2026-11-19).
  const canWrite = canRemove || user?.role === 'KNOWLEDGE_EDITOR';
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
    onSuccess: (result) => settle(`Document archived. ${result.chunks_removed} chunks were removed from the index; the file is still stored.`),
    onError: fail,
  });

  const restore = useMutation({
    mutationFn: (id: string) => api(`/knowledge/${id}/restore`, { method: 'POST', body: '{}' }),
    onSuccess: () => settle('Document restored and queued to be indexed again. It is not used until its status is Ready.'),
    onError: fail,
  });

  const remove = useMutation({
    mutationFn: (id: string) => api<{ chunks_removed: number; file_removed: boolean }>(`/knowledge/${id}/delete`, { method: 'POST', body: '{}' }),
    // A stored file that refused to go is worth saying out loud rather than hiding behind a tick:
    // the document is already unreachable, but somebody has to know an orphan was left behind.
    onSuccess: (result) => settle(result.file_removed
      ? `Document deleted permanently, with its ${result.chunks_removed} index chunks.`
      : 'Document removed from the index and the database, but its file could not be deleted from storage. Check the API log.'),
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
    if (canChange(doc)) actions.push({ label: 'Edit labels', icon: Tags, onSelect: () => { setNotice(''); setEditing(doc); } });
    if (canChange(doc) && !archived && doc.processing_status === 'READY') actions.push({
      label: 'Reprocess', icon: RefreshCw, disabled: reindex.isPending,
      hint: 'So every chunk carries the latest labels', onSelect: () => reindex.mutate(doc.id),
    });
    if (canChange(doc) && !archived && doc.processing_status === 'FAILED') actions.push({
      label: retry.isPending ? 'Queueing…' : 'Retry', icon: RotateCcw, disabled: retry.isPending, onSelect: () => retry.mutate(doc.id),
    });
    if (canRemove) actions.push(archived
      ? { label: 'Restore', icon: ArchiveRestore, disabled: busy, hint: 'Use this document again and rebuild its index',
          onSelect: () => { setNotice(''); restore.mutate(doc.id); } }
      : { label: 'Archive', icon: Archive, disabled: busy, hint: 'Stop using it; the file stays stored',
          onSelect: () => { setNotice(''); setPending({ doc, action: 'archive' }); } });
    if (canRemove) actions.push({
      label: 'Delete permanently', icon: Trash2, disabled: busy, destructive: true,
      onSelect: () => { setNotice(''); setPending({ doc, action: 'delete' }); },
    });
    return actions;
  };

  const columns: ReadonlyArray<DataTableColumn<Doc>> = [
    {
      key: 'document', label: 'Document', wrap: true, render: (doc) => <div className="flex min-w-0 items-center gap-2.5">
        <FileText size={16} aria-hidden="true" className="shrink-0 text-muted"/>
        <div className="min-w-0 py-1">
          <div className="max-w-[280px] truncate text-body font-medium text-ink" title={doc.title}>{doc.title}</div>
          {doc.original_filename !== doc.title &&
            <div className="max-w-[280px] truncate text-caption text-muted" title={doc.original_filename}>{doc.original_filename}</div>}
        </div>
      </div>,
    },
    {
      key: 'label', label: 'Label', wrap: true, render: (doc) => <div className="flex items-center gap-2">
        <span className={doc.category ? 'text-ink' : 'text-muted'}>{categoryName(doc.category) ?? 'Unlabelled'}</span>
        {isProductEvidence(doc) && <StatusPill tone="advance" title="Read when the product group of a Sales message is guessed">Product routing</StatusPill>}
      </div>,
    },
    {
      key: 'department', label: 'Department', wrap: true,
      render: (doc) => <span className={doc.department ? undefined : 'text-muted'}>{labelOf(departmentOptions, doc.department) ?? doc.department ?? '—'}</span>,
    },
    { key: 'language', label: 'Language', muted: true, wrap: true, render: (doc) => labelOf(LANGUAGE_OPTIONS, doc.language) ?? doc.language ?? '—' },
    { key: 'size', label: 'Size', align: 'right', muted: true, render: (doc) => formatBytes(doc.file_size) },
    {
      key: 'status', label: 'Status', wrap: true, render: (doc) => {
        const archived = isArchived(doc);
        const status = statusOf(doc);
        return <div className="flex flex-col items-start gap-1 py-1.5">
          <StatusPill tone={status.tone} dot>{status.label}</StatusPill>
          {archived && <div className="text-caption text-muted">
            Not used for answers{doc.archived_at ? ` · ${formatDate(doc.archived_at)}` : ''}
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
    { key: 'updated', label: 'Updated', align: 'right', muted: true, render: (doc) => formatDate(doc.updated_at ?? doc.created_at) },
    {
      key: 'actions', label: <span className="sr-only">Actions</span>, width: 48, align: 'right', className: '!px-2',
      render: (doc) => {
        const items = actionsFor(doc);
        return items.length ? <DropdownMenu label={`Actions for ${doc.title}`} items={items}/> : null;
      },
    },
  ];

  return <div className="flex flex-col gap-4">
    <div className="flex flex-wrap items-center gap-3">
      <p className="m-0 min-w-60 flex-1 text-body text-muted">
        {limited
          ? `Documents for ${ownDepartments}, and the GENERAL documents every department shares. The assistant reads all documents, whichever department they belong to.`
          : 'Approved documents the assistant reads as context when it drafts replies and guesses product groups.'}
      </p>
      <Input compact icon={Search} type="search" value={search} placeholder="Search documents" aria-label="Search documents"
        className="w-60" onChange={(event) => setSearch(event.target.value)}/>
      <IconButton icon={RefreshCw} label="Refresh" loading={query.isFetching} onClick={() => query.refetch()} disabled={query.isFetching}/>
      {canWrite && <Button variant="advance" icon={Upload} onClick={openUpload}>Upload file</Button>}
    </div>

    {query.data && <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(180px,1fr))]">
      <StatTile label="Documents in use" value={counts.active.toLocaleString()} accent="advance"
        caption={counts.archived ? `${counts.archived.toLocaleString()} archived` : undefined}/>
      <StatTile label="Product routing evidence" value={counts.evidence.toLocaleString()} accent="commit" caption="Product catalog + Sales"/>
      <StatTile label="Processing" value={counts.processing.length.toLocaleString()} accent="amber"
        caption={counts.processing.length === 1 ? counts.processing[0]!.title : undefined}/>
      <StatTile label="Failed" value={counts.failed.toLocaleString()} accent="red" caption={counts.failed ? 'Retry or relabel' : undefined}/>
    </div>}

    {notice && !uploadOpen && <Alert tone="success" title={notice}/>}
    {error && !uploadOpen && <Alert tone="critical" title="Something went wrong">{error}</Alert>}
    {query.error && <Alert tone="critical" title="The documents could not be loaded">
      {query.error instanceof Error ? query.error.message : String(query.error)}
    </Alert>}

    <Card padding={0}>
      {query.isLoading
        ? <div className="px-4 py-10 text-center text-body text-muted">Loading documents…</div>
        : docs.length === 0
          ? <Empty icon={FileText} title={limited ? `No ${ownDepartments} or GENERAL documents yet` : 'No documents yet'}
              body={canWrite
                ? 'Upload the first approved document so the assistant can use it as reference.'
                : 'Approved documents appear here once a super admin or knowledge editor uploads them.'}
              action={canWrite ? <Button variant="outline" icon={Upload} onClick={openUpload}>Upload file</Button> : undefined}/>
          : <DataTable rows={visible} rowKey={(doc) => doc.id} columns={columns} rowHeight={44} minWidth={880}
              caption="Knowledge documents" rowClassName={(doc) => isArchived(doc) ? DIMMED : undefined}
              empty={`No documents match “${search.trim()}”. Clear the search to see all ${docs.length.toLocaleString()} documents.`}/>}
      {!canRemove && docs.length
        ? <div className="border-t border-hairline px-4 py-3"><Locked>{!canWrite
            ? 'Only a super admin or knowledge editor can add or change documents.'
            : limited
              ? `This account changes ${ownDepartments} documents only. GENERAL documents are changed by an account without a department limit, and only a super admin can archive or delete documents.`
              : 'Only a super admin can archive or delete documents.'}</Locked></div>
        : null}
    </Card>

    {uploadOpen && <Dialog title="Upload document" width={640} busy={uploading}
      description="These labels travel with the document and are stored on every chunk, which is how search is filtered."
      onClose={() => { setUploadOpen(false); setError(''); }}
      footer={<Button variant="outline" onClick={() => { setUploadOpen(false); setError(''); }} disabled={uploading}>Cancel</Button>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Title" hint="Leave empty to use the file name." className="sm:col-span-2">
          <Input value={meta.title} placeholder="e.g. Door catalog 2026"
            onChange={(event) => setMeta({ ...meta, title: event.target.value })}/>
        </Field>
        <Field label="Document category" className="sm:col-span-2">
          <Select value={meta.category} onChange={(event) => setMeta({ ...meta, category: event.target.value })}>
            {CATEGORY_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        </Field>
        <Field label="Department">
          <Select value={meta.department} onChange={(event) => setMeta({ ...meta, department: event.target.value })}>
            {departmentOptions.filter(([value]) => uploadDepartments.includes(value))
              .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        </Field>
        <Field label="Document language">
          <Select value={meta.language} onChange={(event) => setMeta({ ...meta, language: event.target.value })}>
            {LANGUAGE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        </Field>
      </div>
      <p className="mb-0 mt-3 text-small text-muted">
        Only documents labelled <span className="font-semibold text-ink">Product catalog + Sales</span> are read when
        the system guesses the product group of a Sales message.
      </p>
      <div className="mt-4 flex flex-col items-center rounded-md border border-dashed border-hairline-strong px-4 py-6 text-center"
        onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (!uploading) upload(e.dataTransfer.files[0]); }}>
        <div className="grid h-9 w-9 place-items-center rounded-md bg-subtle text-muted"><CloudUpload size={17} aria-hidden="true"/></div>
        <div className="mt-3 text-h4 text-ink">Drop a file here</div>
        <div className="mt-1 text-small text-muted">PDF, DOCX, TXT or Markdown · up to 20 MB</div>
        <Button variant="commit" icon={Upload} className="mt-4" onClick={() => input.current?.click()} disabled={uploading}>
          {uploading ? 'Uploading…' : 'Choose file'}
        </Button>
        <input ref={input} hidden type="file" accept=".pdf,.docx,.txt,.md"
          onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; upload(file); }}/>
      </div>
      {error && <Alert tone="critical" title="The file could not be uploaded" className="mt-4">{error}</Alert>}
    </Dialog>}

    {editing && <LabelEditor doc={editing} saving={saveLabels.isPending} departments={limited ? uploadDepartments : undefined}
      onCancel={() => setEditing(null)} onSave={(labels) => saveLabels.mutate({ id: editing.id, labels })}/>}

    {pending?.action === 'archive' && <ConfirmDialog
      title="Stop using this document?"
      tone="primary"
      confirmLabel={archive.isPending ? 'Archiving…' : 'Archive'}
      busy={archive.isPending}
      onCancel={() => setPending(null)}
      onConfirm={() => archive.mutate(pending.doc.id)}
      body={<>
        <strong className="text-ink">{pending.doc.title}</strong> will no longer be read when the assistant drafts a
        reply or guesses a product group, starting now. Its index chunks are removed, but the file and its labels stay
        stored — so you can use it again at any time without uploading it again.
      </>} />}

    {pending?.action === 'delete' && <ConfirmDialog
      title="Delete this document permanently?"
      confirmLabel={remove.isPending ? 'Deleting…' : 'Delete permanently'}
      busy={remove.isPending}
      onCancel={() => setPending(null)}
      onConfirm={() => remove.mutate(pending.doc.id)}
      body={<>
        <strong className="text-ink">{pending.doc.title}</strong> will be deleted together with all its index chunks
        and the original file in storage. This cannot be undone, and the only way back is to upload the file again.
        {' '}If you only want to stop using it, choose <strong className="text-ink">Archive</strong> instead.
      </>} />}
  </div>;
}

function formatBytes(value: number) { if (value < 1024) return `${value} B`; if (value < 1048576) return `${(value / 1024).toFixed(1)} KB`; return `${(value / 1048576).toFixed(1)} MB`; }
