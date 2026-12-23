import { useNavigate } from 'react-router-dom';
import { CircleX, FileSpreadsheet, Search } from 'lucide-react';
import { Avatar, Alert, Card, DataTable, DropdownMenu, Empty, Input, Pager, StatusPill, TableToolbar, type DataTableColumn } from '../../components';
import {
  categoryTone, attentionNotes, formatTime, isEmail, languageLabel, lastMessagePreview, sessionPresentation, shortTime, type ConversationSummary,
} from '../conversation-thread';
import { useConversationExport } from '../conversation-export-button';
import { EmptyList } from './conversation-list';
import { PAGE_SIZES, type ListState } from './list-state';
import type { CloseTarget } from './close-session';

/**
 * The Table layout: the same server-paged list as a table, with the per-row actions (export,
 * close session). A row opens the conversation in the List layout.
 */
export function ConversationTable({ list, linkTo, onRequestClose, canClose, closingId, closeError }: {
  list: ListState;
  linkTo(id: string): string;
  onRequestClose(target: CloseTarget): void;
  /** The role may close a session (every role but VIEWER). */
  canClose: boolean;
  closingId: string | undefined;
  closeError: string | null;
}) {
  const navigate = useNavigate();
  const { rows, meta, query } = list;
  const exporting = useConversationExport();

  const columns: DataTableColumn<ConversationSummary>[] = [
    { key: 'contact', label: 'Contact', render: (conversation) => <div className="flex items-center gap-3" title={lastMessagePreview(conversation.last_message) ?? undefined}>
      <Avatar name={conversation.display_name}/>
      <div className="min-w-0">
        <div className="max-w-60 truncate font-medium leading-[1.4] text-ink">{conversation.display_name ?? 'Unknown contact'}</div>
        <div className="max-w-60 truncate text-small text-muted tabular-nums">{isEmail(conversation.channel) && 'Email · '}{conversation.external_id ?? '—'}</div>
      </div>
    </div> },
    { key: 'category', label: 'Category', render: (conversation) => conversation.category
      ? <StatusPill tone={categoryTone(conversation.category)} title={[`${conversation.confidence ?? 'unknown'} confidence`, languageLabel(conversation.language),
          conversation.has_cv && 'with a CV', conversation.manually_labelled && 'label corrected by hand'].filter(Boolean).join(' · ')}>{conversation.category}</StatusPill>
      : <span className="text-muted">Not sorted</span> },
    { key: 'pic', label: 'PIC', render: (conversation) => conversation.pic_name ?? <span className="text-muted">—</span> },
    { key: 'status', label: 'Status', render: (conversation) => {
      const session = sessionPresentation(conversation.status);
      return <StatusPill plain tone={session.tone} dot>{session.label}</StatusPill>;
    } },
    { key: 'attention', label: 'Needs attention', wrap: true, render: (conversation) => {
      const notes = attentionNotes(conversation);
      return notes.length ? <div className="flex flex-wrap gap-1.5 py-1.5">{notes.map((note) => <StatusPill key={note.label} tone={note.tone} title={note.title}>{note.label}</StatusPill>)}</div>
        : <span className="text-muted">—</span>;
    } },
    { key: 'last', label: 'Last activity', align: 'right', muted: true, render: (conversation) => <span title={formatTime(conversation.last_message_at)}>{shortTime(conversation.last_message_at)}</span> },
    { key: 'actions', label: <span className="sr-only">Actions</span>, align: 'right', sticky: 'right', width: 64, className: '!px-3', render: (conversation) =>
      // The row itself opens the conversation; its menu must not.
      <div onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
        <DropdownMenu label={`Actions for ${conversation.display_name ?? 'this conversation'}`} items={[
          { label: 'Export to Excel', icon: FileSpreadsheet, disabled: exporting.busy, onSelect: () => void exporting.run(conversation.id) },
          ...(canClose && conversation.status !== 'CLOSED' ? [{ label: 'Close session', icon: CircleX, destructive: true, disabled: closingId === conversation.id,
            onSelect: () => onRequestClose({ id: conversation.id, name: conversation.display_name ?? conversation.external_id ?? 'this customer' }) }] : []),
        ]}/>
      </div> },
  ];

  return <Card padding={0}>
    <TableToolbar>
      <div className="w-full sm:w-80"><Input compact icon={Search} value={list.typed} onChange={(event) => list.setTyped(event.target.value)}
        placeholder="Search" aria-label="Search conversations by name, number, email, category, PIC or status"/></div>
    </TableToolbar>
    {closeError && <div className="border-b border-hairline p-3"><Alert tone="critical" title="Could not close this session">{closeError}</Alert></div>}
    {query.isPending ? <div className="p-6 text-small text-muted" role="status">Loading conversations…</div>
      : query.isError ? <Empty title="Conversations unavailable" body={query.error.message}/>
      : <DataTable columns={columns} rows={rows} rowKey={(conversation) => conversation.id} rowHeight={56} minWidth={880}
          caption="Conversations" onRowClick={(conversation) => navigate(linkTo(conversation.id))}
          empty={<EmptyList list={list}/>}
          footer={meta && meta.total > 0 && <div className="border-t border-hairline">
            <Pager page={meta.page} pageSize={meta.page_size} total={meta.total} pageSizes={[...PAGE_SIZES]} busy={query.isFetching}
              onPageChange={list.setPage} onPageSizeChange={list.setPageSize}/>
          </div>}/>}
  </Card>;
}
