import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, MessagesSquare, Search } from 'lucide-react';
import { Avatar, CategoryPill, CountBadge, Empty, IconButton, Input, StatusPill } from '../../components';
import { useAuth } from '../../auth';
import { inScope } from '../../departments';
import { cn } from '../../lib';
import { channelMark, formatTime, lastMessagePreview, sessionPresentation, shortTime, type ConversationSummary } from '../conversation-thread';
import type { ListState } from './list-state';
import { mailSnippet, mailSubject } from './mail';
import { t } from '../../i18n/t.ts';

/**
 * The left pane of the List layout: search, one row per conversation (initials, name, time,
 * last message, category and session status), and the server pages under it.
 */
export function ConversationList({ list, selectedId, linkTo, className }: {
  list: ListState;
  selectedId: string | undefined;
  linkTo(id: string): string;
  className?: string;
}) {
  const { rows, meta, query } = list;
  return <div className={cn('w-full flex-none flex-col border-hairline bg-card lg:w-[260px] lg:border-r xl:w-[320px]', className)}>
    <div className="flex-none p-3">
      <Input compact icon={Search} value={list.typed} onChange={(event) => list.setTyped(event.target.value)}
        placeholder={t('Search')} aria-label={t('Search conversations')}/>
    </div>
    <div className="scrollbar min-h-0 flex-1 overflow-y-auto border-t border-hairline">
      {query.isPending ? <div className="p-4 text-small text-muted" role="status">{t('Loading conversations…')}</div>
        : query.isError ? <Empty title={t('Conversations unavailable')} body={query.error.message}/>
        : rows.length ? <ul className="m-0 list-none p-0" aria-label={t('Conversations')}>
            {rows.map((conversation) => <li key={conversation.id}>
              <Row conversation={conversation} selected={conversation.id === selectedId} to={linkTo(conversation.id)}/>
            </li>)}
          </ul>
        : <EmptyList list={list}/>}
    </div>
    {meta && meta.total > 0 && <div className="flex flex-none items-center gap-2 border-t border-hairline px-3 py-2 text-small text-muted">
      <span className="flex-1 tabular-nums">{meta.count
        ? t('{0}–{1} of {2}', (meta.page - 1) * meta.page_size + 1, (meta.page - 1) * meta.page_size + meta.count, meta.total.toLocaleString())
        : t('{0} in total', meta.total.toLocaleString())}</span>
      <IconButton icon={ChevronLeft} label={t('Previous page')} size={28} disabled={query.isFetching || meta.page <= 1} onClick={() => list.setPage(meta.page - 1)}/>
      <span className="tabular-nums" aria-current="page">{meta.page} / {meta.total_pages}</span>
      <IconButton icon={ChevronRight} label={t('Next page')} size={28} disabled={query.isFetching || meta.page >= meta.total_pages} onClick={() => list.setPage(meta.page + 1)}/>
    </div>}
  </div>;
}

export function EmptyList({ list }: { list: ListState }) {
  // A limited account's list holds only its departments (the server filters it); say so.
  const scope = inScope(useAuth().user);
  if (list.meta && list.meta.total > 0) {
    return <Empty title={t('No conversations on this page')} body={t('{0} in total. Go back a page to see them.', list.meta.total.toLocaleString())}/>;
  }
  if (list.channel === 'email' && !list.filtered) {
    return <Empty icon={MessagesSquare} title={t('No email conversations yet{0}', scope)}
      body={t('A super admin switches email on in Settings.')}/>;
  }
  return list.filtered
    ? <Empty icon={MessagesSquare} title={t('No conversations match')}/>
    : <Empty icon={MessagesSquare} title={t('No conversations yet{0}', scope)} body={t('They appear here as soon as a customer writes.')}/>;
}

function Row({ conversation, selected, to }: { conversation: ConversationSummary; selected: boolean; to: string }) {
  const session = sessionPresentation(conversation.status);
  const preview = conversation.mail ? `${mailSubject(conversation.mail.subject)} – ${mailSnippet(conversation)}` : lastMessagePreview(conversation.last_message);
  const name = conversation.display_name ?? conversation.external_id ?? t('Unknown contact');
  return <Link to={to} aria-current={selected ? 'true' : undefined}
    className={cn('flex gap-3 border-b border-hairline px-4 py-3.5 text-ink no-underline transition-colors duration-fast ease-standard',
      'hover:bg-hover hover:text-ink hover:no-underline focus-visible:shadow-focus focus-visible:outline-none',
      conversation.unread > 0 && 'bg-tint hover:bg-tint-strong', selected && 'bg-brown hover:bg-brown')}>
    <Avatar name={conversation.display_name} id={conversation.external_id} channel={channelMark(conversation.channel)}/>
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        <span className={cn('min-w-0 flex-1 truncate text-body', conversation.unread ? 'font-semibold' : 'font-medium')}>{name}</span>
        <span className={cn('shrink-0 text-caption tabular-nums', conversation.unread ? 'font-semibold text-on-tint' : 'text-muted')} title={formatTime(conversation.last_message_at)}>{shortTime(conversation.last_message_at)}</span>
      </div>
      <div className="flex items-center gap-2">
        <span className={cn('min-w-0 flex-1 truncate text-small', conversation.unread ? 'font-medium text-ink' : 'text-muted')}>{preview ?? conversation.external_id ?? t('No messages')}</span>
        <CountBadge count={conversation.unread} max={99} tone="advance" label={t('{0} unread', conversation.unread)}/>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {conversation.category && <CategoryPill code={conversation.category}/>}
        <StatusPill tone={session.tone} dot>{session.label}</StatusPill>
        {conversation.needs_manual_review && <StatusPill tone="amber">{t('Needs review')}</StatusPill>}
        {conversation.manually_labelled && <span className="text-caption text-muted" title={t('A super admin corrected the label of at least one message')}>{t('Manual label')}</span>}
        {conversation.unclassified_newer_inbound > 0 && <span className="text-caption text-muted" title={t('Newer inbound messages whose worker job is pending or failed')}>
          +{conversation.unclassified_newer_inbound}{' '}{t('not sorted')}</span>}
      </div>
    </div>
  </Link>;
}
