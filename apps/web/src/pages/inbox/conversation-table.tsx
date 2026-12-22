import { useNavigate } from 'react-router-dom';
import { CircleX, Search } from 'lucide-react';
import { Alert, Card, DataTable, Empty, IconButton, Input, Pager, StatusPill, type DataTableColumn } from '../../components';
import {
  categoryTone, formatTime, isEmail, lastMessagePreview, pipelineLabel, pipelineTone, sessionPresentation, type ConversationSummary,
} from '../conversation-thread';
import { ExportConversationButton } from '../conversation-export-button';
import { EmptyList } from './conversation-list';
import { Avatar } from './parts';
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

  const columns: DataTableColumn<ConversationSummary>[] = [
    { key: 'contact', label: 'Contact', render: (conversation) => {
      const preview = lastMessagePreview(conversation.last_message);
      return <div className="flex items-center gap-2.5">
        <Avatar name={conversation.display_name} size={28}/>
        <div className="min-w-0">
          <div className="max-w-64 truncate font-medium text-ink">{conversation.display_name ?? 'Unknown contact'}</div>
          <div className="max-w-64 truncate text-caption text-muted tabular-nums">{isEmail(conversation.channel) && 'Email · '}{conversation.external_id ?? '—'}</div>
          {preview && <div className="max-w-64 truncate text-caption text-muted">{preview}</div>}
        </div>
      </div>;
    } },
    { key: 'status', label: 'Status', render: (conversation) => {
      const session = sessionPresentation(conversation.status);
      return <StatusPill tone={session.tone} dot>{session.label}</StatusPill>;
    } },
    { key: 'category', label: 'Category', render: (conversation) => <div className="flex flex-col items-start gap-1">
      {conversation.category
        ? <div className="flex items-center gap-1.5">
            <StatusPill tone={categoryTone(conversation.category)}>{conversation.category}</StatusPill>
            <span className="text-caption text-muted">{conversation.confidence ?? '—'} · {conversation.language ?? '—'}{conversation.has_cv ? ' · CV' : ''}</span>
          </div>
        : <span className="text-small text-muted">Not classified</span>}
      {conversation.manually_labelled && <span className="text-caption text-muted" title="A super admin corrected the label of at least one message">Manual label</span>}
      {conversation.unclassified_newer_inbound > 0 && <span className="text-caption text-muted" title="Newer inbound messages whose worker job is pending or failed">
        +{conversation.unclassified_newer_inbound} newer not classified
      </span>}
    </div> },
    { key: 'pic', label: 'PIC', render: (conversation) => conversation.pic_name ?? <span className="text-muted">—</span> },
    { key: 'reply', label: <span title="Sent once the assistant replied in this conversation; failed while a reply is still failing">Auto-reply</span>,
      render: (conversation) => <StatusPill tone={pipelineTone(conversation.auto_reply_status)}>{pipelineLabel(conversation.auto_reply_status)}</StatusPill> },
    { key: 'forward', label: <span title="Sent once it reached a PIC; failed or unrouted while a forward is still failing; collecting while the assistant is still asking its questions; withheld when kept back by policy">Forward</span>,
      render: (conversation) => <StatusPill tone={pipelineTone(conversation.forward_status)}>{pipelineLabel(conversation.forward_status)}</StatusPill> },
    { key: 'review', label: <span title="The opening message, past any greeting, needs manual review">Review</span>,
      render: (conversation) => conversation.needs_manual_review ? <StatusPill tone="amber">Needs review</StatusPill> : <span className="text-muted">—</span> },
    { key: 'last', label: 'Last activity', align: 'right', muted: true, render: (conversation) => formatTime(conversation.last_message_at) },
    { key: 'actions', label: <span className="sr-only">Actions</span>, align: 'right', sticky: 'right', render: (conversation) =>
      // The row itself opens the conversation; these buttons must not.
      <div className="flex items-center justify-end gap-1" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
        <ExportConversationButton conversationId={conversation.id} compact/>
        {canClose && conversation.status !== 'CLOSED' && <IconButton icon={CircleX} label="Close this session" variant="ghost" disabled={closingId === conversation.id}
          onClick={() => onRequestClose({ id: conversation.id, name: conversation.display_name ?? conversation.external_id ?? 'this customer' })}/>}
      </div> },
  ];

  return <Card padding={0}>
    <div className="flex flex-wrap items-center gap-3 border-b border-hairline p-3">
      <Input compact icon={Search} value={list.typed} onChange={(event) => list.setTyped(event.target.value)}
        placeholder="Search name, number, email, category, PIC or status" aria-label="Search conversations" className="w-full sm:w-80"/>
    </div>
    {closeError && <div className="border-b border-hairline p-3"><Alert tone="critical" title="Could not close this session">{closeError}</Alert></div>}
    {query.isPending ? <div className="p-6 text-small text-muted" role="status">Loading conversations…</div>
      : query.isError ? <Empty title="Conversations unavailable" body={query.error.message}/>
      : <DataTable columns={columns} rows={rows} rowKey={(conversation) => conversation.id} rowHeight={48}
          caption="Conversations" onRowClick={(conversation) => navigate(linkTo(conversation.id))}
          empty={<EmptyList list={list}/>}
          footer={meta && meta.total > 0 && <div className="border-t border-hairline">
            <Pager page={meta.page} pageSize={meta.page_size} total={meta.total} pageSizes={[...PAGE_SIZES]} busy={query.isFetching}
              onPageChange={list.setPage} onPageSizeChange={list.setPageSize}/>
          </div>}/>}
  </Card>;
}
