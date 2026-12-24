import { useNavigate } from 'react-router-dom';
import { Check, CircleX, FileSpreadsheet, Search } from 'lucide-react';
import { Alert, Avatar, Card, CategoryPill, CountBadge, DataTable, type DataTableColumn, DropdownMenu, Empty, Input, Pager, StatusPill, TableToolbar } from '../../components';
import {
  attentionNotes, channelMark, formatTime, languageLabel, lastMessagePreview, sessionPresentation, shortTime, type ConversationSummary,
} from '../conversation-thread';
import { cn } from '../../lib';
import { useConversationExport } from '../conversation-export-button';
import { EmptyList } from './conversation-list';
import { PAGE_SIZES, type ListState } from './list-state';
import type { CloseTarget } from './close-session';
import { useMarkReviewed } from './mark-reviewed';
import { t } from '../../i18n/t.ts';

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
  const reviewed = useMarkReviewed();

  const columns: DataTableColumn<ConversationSummary>[] = [
    { key: 'contact', label: t('Contact'), render: (conversation) => <div className="flex items-center gap-3" title={lastMessagePreview(conversation.last_message) ?? undefined}>
      <Avatar name={conversation.display_name} id={conversation.external_id} channel={channelMark(conversation.channel)}/>
      <div className="min-w-0">
        <div className="flex max-w-60 items-center gap-2">
          <span className={cn('truncate leading-[1.4] text-ink', conversation.unread ? 'font-semibold' : 'font-medium')}>{conversation.display_name ?? conversation.external_id ?? t('Unknown contact')}</span>
          <CountBadge count={conversation.unread} max={99} tone="advance" label={t('{0} unread', conversation.unread)}/>
        </div>
        <div className="max-w-60 truncate text-small text-muted tabular-nums">{conversation.display_name ? conversation.external_id ?? '—' : ''}</div>
      </div>
    </div> },
    { key: 'category', label: t('Category'), width: 160, render: (conversation) => conversation.category
      ? <CategoryPill code={conversation.category} title={[t('{0} confidence', t(conversation.confidence ?? 'unknown')), languageLabel(conversation.language),
          conversation.has_cv && t('with a CV'), conversation.manually_labelled && t('label corrected by hand')].filter(Boolean).join(' · ')}/>
      : <span className="text-muted">{t('Not sorted')}</span> },
    { key: 'pic', label: 'PIC', render: (conversation) => conversation.pic_name ?? <span className="text-muted">—</span> },
    { key: 'status', label: t('Status'), render: (conversation) => {
      const session = sessionPresentation(conversation.status);
      return <StatusPill plain tone={session.tone} dot>{session.label}</StatusPill>;
    } },
    { key: 'attention', label: t('Needs attention'), wrap: true, render: (conversation) => {
      const notes = attentionNotes(conversation);
      return notes.length ? <div className="flex flex-wrap gap-1.5 py-1.5">{notes.map((note) => <StatusPill key={note.label} tone={note.tone} title={note.title}>{note.label}</StatusPill>)}</div>
        : <span className="text-muted">—</span>;
    } },
    { key: 'last', label: t('Last activity'), align: 'right', muted: true, render: (conversation) => <span title={formatTime(conversation.last_message_at)}>{shortTime(conversation.last_message_at)}</span> },
    { key: 'actions', label: <span className="sr-only">{t('Actions')}</span>, align: 'right', sticky: 'right', width: 64, className: '!px-3', render: (conversation) =>
      // The row itself opens the conversation; its menu must not.
      <div onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
        <DropdownMenu label={t('Actions for {0}', conversation.display_name ?? t('this conversation'))} items={[
          ...(canClose && conversation.needs_manual_review ? [{ label: t('Mark as reviewed'), icon: Check, disabled: reviewed.isPending, onSelect: () => reviewed.mutate(conversation.id) }] : []),
          { label: t('Export to Excel'), icon: FileSpreadsheet, disabled: exporting.busy, onSelect: () => void exporting.run(conversation.id) },
          ...(canClose && conversation.status !== 'CLOSED' ? [{ label: t('Close session'), icon: CircleX, destructive: true, disabled: closingId === conversation.id,
            onSelect: () => onRequestClose({ id: conversation.id, name: conversation.display_name ?? conversation.external_id ?? t('this customer') }) }] : []),
        ]}/>
      </div> },
  ];

  return <Card padding={0}>
    <TableToolbar>
      <div className="w-full sm:w-80"><Input compact icon={Search} value={list.typed} onChange={(event) => list.setTyped(event.target.value)}
        placeholder={t('Search')} aria-label={t('Search conversations by name, number, email, category, PIC or status')}/></div>
    </TableToolbar>
    {closeError && <div className="border-b border-hairline p-3"><Alert tone="critical" title={t('Could not close this session')}>{closeError}</Alert></div>}
    {query.isPending ? <div className="p-6 text-small text-muted" role="status">{t('Loading conversations…')}</div>
      : query.isError ? <Empty title={t('Conversations unavailable')} body={query.error.message}/>
      : <DataTable columns={columns} rows={rows} rowKey={(conversation) => conversation.id} rowHeight={56} minWidth={880}
          caption={t('Conversations')} onRowClick={(conversation) => navigate(linkTo(conversation.id))}
          rowClassName={(conversation) => conversation.unread > 0 ? '[&>td]:bg-tint' : undefined}
          empty={<EmptyList list={list}/>}
          footer={meta && meta.total > 0 && <div className="border-t border-hairline">
            <Pager page={meta.page} pageSize={meta.page_size} total={meta.total} pageSizes={[...PAGE_SIZES]} busy={query.isFetching}
              onPageChange={list.setPage} onPageSizeChange={list.setPageSize}/>
          </div>}/>}
  </Card>;
}
