import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, MessagesSquare, Search } from 'lucide-react';
import { Empty, IconButton, Input, StatusPill } from '../../components';
import { useAuth } from '../../auth';
import { inScope } from '../../departments';
import { cn } from '../../lib';
import { categoryTone, formatTime, isEmail, lastMessagePreview, sessionPresentation, shortTime, type ConversationSummary } from '../conversation-thread';
import { Avatar } from './parts';
import type { ListState } from './list-state';
import { mailSnippet, mailSubject } from './mail';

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
        placeholder="Search name, number, email, PIC or status" aria-label="Search conversations"/>
    </div>
    <div className="scrollbar min-h-0 flex-1 overflow-y-auto border-t border-hairline">
      {query.isPending ? <div className="p-4 text-small text-muted" role="status">Loading conversations…</div>
        : query.isError ? <Empty title="Conversations unavailable" body={query.error.message}/>
        : rows.length ? <ul className="m-0 list-none p-0" aria-label="Conversations">
            {rows.map((conversation) => <li key={conversation.id}>
              <Row conversation={conversation} selected={conversation.id === selectedId} to={linkTo(conversation.id)}/>
            </li>)}
          </ul>
        : <EmptyList list={list}/>}
    </div>
    {meta && meta.total > 0 && <div className="flex flex-none items-center gap-2 border-t border-hairline px-3 py-2 text-small text-muted">
      <span className="flex-1 tabular-nums">{meta.count
        ? `${(meta.page - 1) * meta.page_size + 1}–${(meta.page - 1) * meta.page_size + meta.count} of ${meta.total.toLocaleString()}`
        : `${meta.total.toLocaleString()} in total`}</span>
      <IconButton icon={ChevronLeft} label="Previous page" size={28} disabled={query.isFetching || meta.page <= 1} onClick={() => list.setPage(meta.page - 1)}/>
      <span className="tabular-nums" aria-current="page">{meta.page} / {meta.total_pages}</span>
      <IconButton icon={ChevronRight} label="Next page" size={28} disabled={query.isFetching || meta.page >= meta.total_pages} onClick={() => list.setPage(meta.page + 1)}/>
    </div>}
  </div>;
}

export function EmptyList({ list }: { list: ListState }) {
  // A limited account's list holds only its departments (the server filters it); say so.
  const scope = inScope(useAuth().user);
  if (list.meta && list.meta.total > 0) {
    return <Empty title="No conversations on this page" body={`${list.meta.total.toLocaleString()} in total. Go back a page to see them.`}/>;
  }
  if (list.channel === 'email' && !list.filtered) {
    return <Empty icon={MessagesSquare} title={`No email conversations yet${scope}`}
      body="Customers' mail appears here once a super admin switches on the email channel in Settings."/>;
  }
  return list.filtered
    ? <Empty icon={MessagesSquare} title="No conversations match" body="Nothing matches this search or filter. Clear it to see the whole list."/>
    : <Empty icon={MessagesSquare} title={`No conversations yet${scope}`} body={scope
      ? 'Conversations appear here once a customer message is filed under one of your departments.'
      : 'Messages from WhatsApp and the customer mailbox appear here with their category and delivery state.'}/>;
}

function Row({ conversation, selected, to }: { conversation: ConversationSummary; selected: boolean; to: string }) {
  const session = sessionPresentation(conversation.status);
  const preview = conversation.mail ? `${mailSubject(conversation.mail.subject)} – ${mailSnippet(conversation)}` : lastMessagePreview(conversation.last_message);
  const name = conversation.display_name ?? 'Unknown contact';
  return <Link to={to} aria-current={selected ? 'true' : undefined}
    className={cn('flex gap-2.5 border-b border-hairline p-3 text-ink no-underline transition-colors duration-fast ease-standard',
      'hover:bg-hover hover:text-ink hover:no-underline focus-visible:shadow-focus focus-visible:outline-none',
      selected && 'bg-hover shadow-[inset_3px_0_0_var(--brand-advance)]')}>
    <Avatar name={conversation.display_name}/>
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-body font-medium">{name}</span>
        <span className="shrink-0 text-caption text-muted tabular-nums" title={formatTime(conversation.last_message_at)}>{shortTime(conversation.last_message_at)}</span>
      </div>
      <span className="truncate text-small text-muted">{preview ?? conversation.external_id ?? 'No messages'}</span>
      <div className="flex flex-wrap items-center gap-1">
        {isEmail(conversation.channel) && <StatusPill>Email</StatusPill>}
        {conversation.category && <StatusPill tone={categoryTone(conversation.category)}>{conversation.category}</StatusPill>}
        <StatusPill tone={session.tone} dot>{session.label}</StatusPill>
        {conversation.needs_manual_review && <StatusPill tone="amber">Needs review</StatusPill>}
        {conversation.manually_labelled && <span className="text-caption text-muted" title="A super admin corrected the label of at least one message">Manual label</span>}
        {conversation.unclassified_newer_inbound > 0 && <span className="text-caption text-muted" title="Newer inbound messages whose worker job is pending or failed">
          +{conversation.unclassified_newer_inbound} not classified
        </span>}
      </div>
    </div>
  </Link>;
}
