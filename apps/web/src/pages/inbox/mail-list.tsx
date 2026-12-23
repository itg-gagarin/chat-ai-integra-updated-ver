import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, FileText, Inbox as InboxIcon, Paperclip, RefreshCw, Search } from 'lucide-react';
import { Avatar, Empty, IconButton, Input, StatusPill } from '../../components';
import { cn } from '../../lib';
import { categoryTone, formatTime, sessionPresentation, shortTime, type ConversationSummary } from '../conversation-thread';
import { EmptyList } from './conversation-list';
import type { ListState } from './list-state';
import { awaitingAnswer, mailSnippet, mailSubject } from './mail';
import { t } from '../../i18n/t.ts';

/** File names shown under a row before the rest is counted. */
const FILES_SHOWN = 2;

/**
 * The Email inbox, laid out like Gmail's: a search bar, then one line per thread across the whole
 * page with the sender, the subject and the start of the newest mail. Bold means the customer
 * wrote last. A row opens the thread in place of the list.
 */
export function MailList({ list, linkTo, className }: { list: ListState; linkTo(id: string): string; className?: string }) {
  const { rows, meta, query } = list;
  const first = meta ? (meta.page - 1) * meta.page_size : 0;
  return <section aria-label={t('Email inbox')} className={cn('min-w-0 flex-1 flex-col bg-card', className)}>
    <div className="flex flex-none flex-wrap items-center gap-2 border-b border-hairline px-4 py-2 sm:px-6">
      <Input compact icon={Search} value={list.typed} onChange={(event) => list.setTyped(event.target.value)}
        placeholder={t('Search mail')} aria-label={t('Search conversations')} wrapperClassName="min-w-0 flex-1" className="w-full max-w-[640px]"/>
      <IconButton icon={RefreshCw} label={t('Refresh')} variant="ghost" loading={query.isFetching} disabled={query.isFetching} onClick={() => void query.refetch()}/>
      {meta && meta.total > 0 && <div className="flex items-center gap-1 text-small text-muted">
        <span className="whitespace-nowrap tabular-nums">{meta.count ? t('{0}–{1} of ', first + 1, first + meta.count) : ''}{meta.total.toLocaleString()}</span>
        <IconButton icon={ChevronLeft} label={t('Newer')} variant="ghost" size={28} disabled={query.isFetching || meta.page <= 1} onClick={() => list.setPage(meta.page - 1)}/>
        <IconButton icon={ChevronRight} label={t('Older')} variant="ghost" size={28} disabled={query.isFetching || meta.page >= meta.total_pages} onClick={() => list.setPage(meta.page + 1)}/>
      </div>}
    </div>
    <div className="scrollbar min-h-0 flex-1 overflow-y-auto">
      {query.isPending ? <div className="p-6 text-small text-muted" role="status">{t('Loading mail…')}</div>
        : query.isError ? <Empty icon={InboxIcon} title={t('Mail unavailable')} body={query.error.message}/>
        : rows.length ? <>
            <ul className="m-0 list-none p-0" aria-label={t('Conversations')}>
              {rows.map((conversation) => <li key={conversation.id}><Row conversation={conversation} to={linkTo(conversation.id)}/></li>)}
            </ul>
            <p className="m-0 px-4 py-3 text-caption text-muted sm:px-6">{t('Bold: the customer wrote last.')}</p>
          </>
        : <EmptyList list={list}/>}
    </div>
  </section>;
}

function Row({ conversation, to }: { conversation: ConversationSummary; to: string }) {
  const waiting = awaitingAnswer(conversation);
  const session = sessionPresentation(conversation.status);
  const name = conversation.display_name ?? conversation.external_id ?? t('Unknown sender');
  const files = conversation.mail?.files ?? [];
  const count = conversation.mail?.count ?? 0;
  const strong = waiting ? 'font-semibold text-ink' : 'text-ink';
  const labels = <>
    {conversation.category && <StatusPill tone={categoryTone(conversation.category)}>{conversation.category}</StatusPill>}
    {conversation.needs_manual_review && <StatusPill tone="amber">{t('Needs review')}</StatusPill>}
  </>;
  const time = <span className={cn('shrink-0 whitespace-nowrap text-small tabular-nums', waiting ? 'font-semibold text-ink' : 'text-muted')}
    title={formatTime(conversation.last_message_at)}>{shortTime(conversation.last_message_at)}</span>;
  const sender = <span className="flex min-w-0 items-baseline gap-1.5" title={conversation.external_id ?? undefined}>
    <span className={cn('truncate text-body', strong)}>{name}</span>
    {count > 1 && <span className="shrink-0 text-small text-muted tabular-nums"><span className="sr-only">{t(', mails:')}{' '}</span>{count}</span>}
  </span>;

  return <Link to={to} className={cn('flex gap-3 border-b border-hairline px-4 py-2.5 text-ink no-underline transition-colors duration-fast ease-standard sm:px-6',
    'hover:bg-hover hover:text-ink hover:no-underline focus-visible:shadow-focus focus-visible:outline-none md:py-2', !waiting && 'bg-page')}>
    {waiting && <span className="sr-only">{t('Waiting for an answer.')}</span>}
    {/* Below 768px: the picture, then sender, subject and text on their own lines, as on a phone. */}
    <span className="md:hidden"><Avatar name={conversation.display_name}/></span>
    <span className="flex min-w-0 flex-1 flex-col gap-0.5 md:hidden">
      <span className="flex items-baseline justify-between gap-2">{sender}{time}</span>
      <span className={cn('truncate text-small', strong)}>{mailSubject(conversation.mail?.subject)}</span>
      <span className="truncate text-small text-muted">{mailSnippet(conversation)}</span>
      <span className="mt-0.5 flex flex-wrap items-center gap-1">{labels}<StatusPill tone={session.tone} dot>{session.label}</StatusPill>
        {files.length > 0 && <Paperclip size={12} aria-label={t('Has files')} className="text-muted"/>}</span>
    </span>
    <span className="hidden w-40 shrink-0 pt-px md:block xl:w-52">{sender}</span>
    <span className="hidden min-w-0 flex-1 flex-col gap-1.5 md:flex">
      <span className="flex min-w-0 items-center gap-1.5">
        {labels}
        <span className="min-w-0 flex-1 truncate text-body text-muted">
          <span className={strong}>{mailSubject(conversation.mail?.subject)}</span>{mailSnippet(conversation) && ` – ${mailSnippet(conversation)}`}
        </span>
      </span>
      {files.length > 0 && <span className="flex min-w-0 items-center gap-1.5">
        {files.slice(0, FILES_SHOWN).map((file, index) => <span key={index} title={file}
          className="inline-flex h-6 min-w-0 max-w-[180px] items-center gap-1 rounded-pill border border-hairline px-2 text-caption text-muted">
          <FileText size={12} aria-hidden="true" className="shrink-0"/><span className="truncate">{file}</span>
        </span>)}
        {files.length > FILES_SHOWN && <span className="shrink-0 text-caption text-muted">+{files.length - FILES_SHOWN}</span>}
      </span>}
    </span>
    <span className="hidden shrink-0 pt-px lg:block"><StatusPill tone={session.tone} dot>{session.label}</StatusPill></span>
    <span className="hidden w-[76px] shrink-0 pt-px text-right md:block">{time}</span>
  </Link>;
}
