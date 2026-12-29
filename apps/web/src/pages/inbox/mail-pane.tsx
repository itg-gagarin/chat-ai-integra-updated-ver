import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { UseQueryResult } from '@tanstack/react-query';
import { ArrowLeft, Bot, ChevronDown, ChevronLeft, ChevronRight, Ellipsis, FileText, Headset, History, PanelRight, RefreshCw, Reply } from 'lucide-react';
import { Alert, Avatar, Button, CategoryPill, Empty, FileCard, IconButton, Locked, StatusPill } from '../../components';
import { cn } from '../../lib';
import { ExportConversationButton } from '../conversation-export-button';
import {
  clarifiedBy, deliveryPresentation, escalatedBy, formatTime, heldLine, inboundEvents, inlineMedia, latestDelivery, messageKind, newestCategorized, sessionPresentation, shortTime,
  type ConversationThread, type ThreadMessage, type Tone,
} from '../conversation-thread';
import { placeModelCalls, type ConversationModelCalls, type ModelCallGroup } from '../model-usage';
import { ago, foldedMails, mailBody, mailFiles, mailSubject, openMails, recipientsLine } from './mail';
import { SessionNote } from './bubble';
import { ThreadDivider } from './parts';
import { ReplyComposer, useAgentReplies } from './reply-composer';
import { AGENT_REPLY_LABEL, agentReplyState, canTakeOver, unsettledReplies, type PendingReply } from './takeover';
import { Categorization, DeliveryError, DetailsButton, ErrorState, InlineImage, LoadingState, sessionBanner } from './thread-pane';
import { ReviewBar } from './mark-reviewed';
import { t } from '../../i18n/t.ts';

/**
 * An email conversation, laid out like Gmail's: the subject on top with its labels, then every mail
 * under each other, older ones as one line until they are clicked, and the reply under the last.
 * What the AI made of a customer mail and where it went sits under that mail, as on WhatsApp.
 */
export function MailPane({
  conversationId, query, modelCalls, backTo, alwaysBack, neighbours, linkTo, detailsOpen, onToggleDetails, closeError, className,
  canAct, actorName, onRequestTakeOver, onRequestHandBack, takingOver, takeOverError,
}: {
  conversationId: string;
  query: UseQueryResult<{ data: ConversationThread }, Error>;
  modelCalls?: ConversationModelCalls;
  backTo: string;
  /** The list is not beside the thread, so Back shows on every screen. */
  alwaysBack: boolean;
  /** The threads before and after this one on the list's page. */
  neighbours: { newer?: string; older?: string };
  linkTo(conversationId: string): string;
  detailsOpen: boolean;
  onToggleDetails(): void;
  closeError?: string | null;
  className?: string;
  canAct: boolean;
  actorName: string;
  onRequestTakeOver(): void;
  onRequestHandBack(): void;
  takingOver: boolean;
  takeOverError?: { title: string; message: string } | null;
}) {
  const thread = query.data?.data;
  const replies = useAgentReplies(conversationId);
  const category = thread && (newestCategorized(thread.messages)?.categorization?.category ?? null);
  const session = thread && sessionPresentation(thread.status);
  const takeOverAvailable = Boolean(thread && canAct && canTakeOver(thread.status));
  const handBackAvailable = canAct && thread?.status === 'TAKEN_OVER';

  return <section aria-label={t('Conversation thread')} className={cn('min-w-0 flex-1 flex-col bg-card', className)}>
    <header className="flex h-12 flex-none items-center gap-1.5 border-b border-hairline px-3 sm:px-4">
      <Step to={backTo} label={t('Back to the inbox')} className={alwaysBack ? undefined : 'lg:hidden'}><ArrowLeft size={16} aria-hidden="true"/></Step>
      <div className="flex-1"/>
      {thread && <>
        {takeOverAvailable && <Button variant="advance" size="sm" icon={Headset} disabled={takingOver} onClick={onRequestTakeOver}>
          {takingOver ? t('Taking over…') : t('Take over')}
        </Button>}
        {handBackAvailable && <Button variant="outline" size="sm" icon={Bot} disabled={takingOver} onClick={onRequestHandBack}>{t('Hand back to AI')}</Button>}
        <IconButton icon={RefreshCw} label={t('Refresh')} variant="ghost" loading={query.isFetching} disabled={query.isFetching} onClick={() => void query.refetch()}/>
        <ExportConversationButton conversationId={thread.id} compact/>
        <IconButton icon={PanelRight} label={detailsOpen ? t('Hide details') : t('Show details')} variant="ghost" className="xl:hidden"
          aria-expanded={detailsOpen} aria-controls="conversation-context" onClick={onToggleDetails}/>
      </>}
      {(neighbours.newer || neighbours.older) && <span className="hidden items-center sm:flex">
        <Step to={neighbours.newer && linkTo(neighbours.newer)} label={t('Newer')}><ChevronLeft size={16} aria-hidden="true"/></Step>
        <Step to={neighbours.older && linkTo(neighbours.older)} label={t('Older')}><ChevronRight size={16} aria-hidden="true"/></Step>
      </span>}
    </header>
    {thread && <ReviewBar key={thread.id} thread={thread} canAct={canAct} className="flex-none items-center rounded-none border-b border-hairline"/>}

    <div className="scrollbar min-h-0 flex-1 overflow-y-auto">
      {(closeError || takeOverError) && <div className="flex flex-col gap-2 px-4 pt-4 sm:px-6">
        {closeError && <Alert tone="critical" title={t('Could not close this session')}>{closeError}</Alert>}
        {takeOverError && <Alert tone="critical" title={takeOverError.title}>{takeOverError.message}</Alert>}
      </div>}
      {!thread
        ? <div className="p-4 sm:p-6">{query.isError
            ? <ErrorState error={query.error} retrying={query.isFetching} onRetry={() => void query.refetch()} backTo={backTo}/> : <LoadingState/>}</div>
        : <>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-4 pb-3 pt-4 sm:pl-[76px] sm:pr-6">
              <h2 className="m-0 min-w-0 break-words text-h2 text-ink">{mailSubject(subjectOf(thread))}</h2>
              {category && <CategoryPill code={category}/>}
              {session && <StatusPill tone={session.tone} dot>{session.label}</StatusPill>}
            </div>
            {thread.previous && <Link to={linkTo(thread.previous.id)}
              className="mb-2 ml-4 inline-flex items-center gap-1.5 rounded-xs text-small text-muted hover:text-ink focus-visible:shadow-focus focus-visible:outline-none sm:ml-[76px]">
              <History size={14} aria-hidden="true"/>{t('Earlier thread from this sender')}{' · '}{formatTime(thread.previous.started_at)}
            </Link>}
            <Mails key={thread.id} thread={thread} pending={unsettledReplies(replies.pending, thread.messages)} modelCalls={modelCalls}
              canRetry={canAct && thread.status === 'TAKEN_OVER'} retrying={replies.retrying} onRetry={(id, text) => void replies.retry(id, text)}/>
            <div className="flex flex-col gap-4 px-4 pb-8 pt-4 sm:pl-[76px] sm:pr-6">
              <Session thread={thread}/>
              {thread.status === 'TAKEN_OVER' ? canAct
                ? <ReplyComposer key={thread.id} email replyTo={thread.reply_to} lastCustomerMessageAt={thread.last_customer_message_at} author={actorName} onSend={replies.send}/>
                : <Locked>{t('Your role can read this conversation only. An admin in any other role can reply to the customer or close the session.')}</Locked>
                : takeOverAvailable && <div><Button variant="outline" size="lg" icon={Reply} disabled={takingOver} onClick={onRequestTakeOver}
                    title={t('Takes the conversation over from the assistant first, after you confirm')}>{t('Write a reply')}</Button></div>}
            </div>
          </>}
    </div>
  </section>;
}

function subjectOf(thread: ConversationThread): string | null {
  return thread.messages.find((message) => message.content.mail?.subject)?.content.mail?.subject ?? null;
}

/** An icon link in the toolbar; without a target it is shown faded and does nothing. */
function Step({ to, label, children, className }: { to?: string; label: string; children: ReactNode; className?: string }) {
  if (!to) return <span aria-hidden="true" className={cn('grid h-8 w-8 place-items-center text-hairline-strong', className)}>{children}</span>;
  return <Link to={to} aria-label={label} title={label}
    className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-pill text-muted no-underline transition-colors duration-fast hover:bg-subtle hover:text-ink hover:no-underline focus-visible:shadow-focus focus-visible:outline-none', className)}>
    {children}
  </Link>;
}

function Session({ thread }: { thread: ConversationThread }) {
  const { icon, title, ...banner } = sessionBanner(thread);
  // A mail thread stays one conversation, and its questions go out together.
  const body = thread.status === 'HANDED_OVER' ? t('New mail in this thread is forwarded to the PIC without an answer.')
    : thread.status === 'INTAKE' ? t('Goes to the PIC once the missing details are in, or when the customer stays silent.')
    : thread.status === 'CLOSED' ? t('A new mail from the customer is handled by the assistant again.') : banner.body;
  return <SessionNote icon={icon} title={title} body={body} className="rounded-lg border border-hairline px-4 py-3.5"/>;
}

function Mails({ thread, pending, modelCalls, canRetry, retrying, onRetry }: {
  thread: ConversationThread; pending: PendingReply[]; modelCalls?: ConversationModelCalls;
  canRetry: boolean; retrying: ReadonlySet<string>; onRetry(clientMessageId: string, text: string): void;
}) {
  const { messages } = thread;
  /** What was clicked open or shut; anything else follows `openMails`, so a new mail opens itself. */
  const [clicked, setClicked] = useState<ReadonlyMap<string, boolean>>(new Map());
  const initially = useMemo(() => openMails(messages), [messages]);
  const answered = useMemo(() => new Set(messages.flatMap((message) => message.reply_to_message_id ?? [])), [messages]);
  const calls = useMemo(() => placeModelCalls(modelCalls?.groups ?? [], messages.map((message) => ({
    id: message.id, created_at: message.created_at, customer: messageKind(message) === 'customer',
  }))).byMessage, [modelCalls, messages]);
  const [unfolded, setUnfolded] = useState(false);
  const folded = useMemo(() => new Set(unfolded ? [] : foldedMails(messages.map((message) => message.id), initially)), [messages, initially, unfolded]);
  const start = useRef<HTMLLIElement>(null);
  // Open the thread on the first mail that is not folded, as Gmail does.
  const firstOpen = messages.find((message, index) => index > 0 && initially.has(message.id) && !initially.has(messages[0]!.id))?.id;
  useEffect(() => { start.current?.scrollIntoView({ block: 'nearest' }); }, []);

  if (!messages.length && !pending.length) return <Empty title={t('No mail in this thread')} body={t('Mails stored for this conversation will appear here.')}/>;
  return <>
    {thread.meta.truncated && <div className="px-4 pb-3 sm:px-6"><Alert tone="info" title={t('Showing the most recent mails')}>{t('Only the latest')}{' '}{thread.meta.message_limit}{' '}{t('of')}{' '}{thread.meta.total_messages}{' '}{t('mails in this thread are shown.')}</Alert></div>}
    <ol className="m-0 list-none border-t border-hairline p-0" aria-label={t('Messages, oldest first')}>
      {messages.map((message, index) => {
        if (folded.has(message.id)) {
          if (folded.has(messages[index - 1]!.id)) return null;
          // Between two lines, the number of mails behind it, as in Gmail.
          return <li key="folded" className="border-b border-hairline"><button type="button" onClick={() => setUnfolded(true)} aria-label={t('Show {0} earlier mails', folded.size)} title={t('Show {0} earlier mails', folded.size)}
            className="group/fold flex h-9 w-full items-center px-4 focus-visible:shadow-focus focus-visible:outline-none sm:px-6">
            <span className="z-[1] grid h-10 w-10 place-items-center rounded-full border border-hairline bg-card text-small font-medium text-muted tabular-nums transition-colors duration-fast group-hover/fold:bg-subtle group-hover/fold:text-ink">{folded.size}</span>
            <span aria-hidden="true" className="-ml-1 h-[5px] flex-1 border-y border-hairline"/>
          </button></li>;
        }
        const open = clicked.get(message.id) ?? initially.has(message.id);
        return <li key={message.id} ref={message.id === firstOpen ? start : undefined} className="border-b border-hairline">
          <StoredMail thread={thread} message={message} open={open} superseded={index < messages.length - 1} answered={answered} calls={calls.get(message.id)}
            onToggle={() => setClicked((current) => new Map(current).set(message.id, !open))}
            canRetry={canRetry} retrying={Boolean(message.client_message_id && retrying.has(message.client_message_id))} onRetry={onRetry}/>
        </li>;
      })}
      {pending.map((reply) => <li key={reply.client_message_id} className="border-b border-hairline">
        <Mail name={t('You')} initials={t('You')} address={null} to={thread.reply_to ? [thread.reply_to.to] : []} cc={thread.reply_to?.cc ?? []} at={null} snippet={reply.text} open
          status={{ label: AGENT_REPLY_LABEL[reply.status], tone: reply.status === 'failed' ? 'red' : 'amber' }}>
          <Body text={reply.text}/>
          {reply.error && <DeliveryError>{reply.error}</DeliveryError>}
          {reply.status === 'failed' && canRetry && <Retry busy={retrying.has(reply.client_message_id)} run={() => onRetry(reply.client_message_id, reply.text)}/>}
        </Mail>
      </li>)}
    </ol>
  </>;
}

function StoredMail({ thread, message, open, superseded, onToggle, answered, calls, canRetry, retrying, onRetry }: {
  thread: ConversationThread; message: ThreadMessage; open: boolean;
  /** Something came after this mail, so a reply that was only prepared for it is history. */
  superseded: boolean;
  onToggle(): void; answered: ReadonlySet<string>; calls?: ModelCallGroup[];
  canRetry: boolean; retrying: boolean; onRetry(clientMessageId: string, text: string): void;
}) {
  const kind = messageKind(message);
  const envelope = message.content.mail;
  const text = mailBody(message.content.text);
  const base = { at: message.created_at, to: envelope?.to ?? [], cc: envelope?.cc ?? [], snippet: text, open, onToggle, files: mailFiles(message) };

  if (kind === 'customer') {
    const name = envelope?.from_name ?? thread.contact.display_name ?? envelope?.from ?? t('Customer');
    const held = message.categorization?.held;
    return <>
      <Mail {...base} name={name} address={envelope?.from ?? thread.contact.external_id}>
        <Files message={message}/>
        <Body text={text} quoted={message.content.quoted}/>
        <Analysis thread={thread} message={message} calls={calls} answered={answered}/>
      </Mail>
      {/* While the channel only reads, the answer that would have gone out is what there is to judge. */}
      {open && held?.reply && <div className="px-4 pb-4 sm:pl-[76px] sm:pr-6">
        <details open={!superseded} className="group/draft max-w-[760px] rounded-lg border border-dashed border-hairline-strong">
          <summary title={heldLine(held) ?? undefined} className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-small text-muted hover:text-ink focus-visible:shadow-focus focus-visible:outline-none [&::-webkit-details-marker]:hidden">
            <Bot size={14} aria-hidden="true"/><span className="min-w-0 flex-1">{t('Reply the assistant prepared')}</span><StatusPill tone="amber">{t('Not sent')}</StatusPill>
            <ChevronDown size={14} aria-hidden="true" className="transition-transform duration-fast group-open/draft:rotate-180"/>
          </summary>
          <div className="px-3 pb-3 pt-1"><Body text={held.reply}/></div>
        </details>
      </div>}
    </>;
  }
  if (kind === 'system') return <div className="px-4 py-3 sm:px-6"><ThreadDivider><span>{text || t('System message')} · {formatTime(message.created_at)}</span></ThreadDivider></div>;

  if (kind === 'assistant') {
    const delivery = latestDelivery(message.deliveries, ['AUTO_REPLY']);
    // It went out: the mail itself says so. Only what did not is worth a label.
    const state = delivery?.status === 'FAILED' ? deliveryPresentation(delivery) : undefined;
    return <Mail {...base} name={t('AI assistant')} bot address={envelope?.from ?? null} status={state}>
      <Files message={message}/><Body text={text} quoted={message.content.quoted}/>
      {delivery?.error && <DeliveryError>{delivery.error}</DeliveryError>}
    </Mail>;
  }

  // Written in Gmail itself and only recorded here: this platform never had to deliver it.
  const fromMailbox = !message.client_message_id && !message.deliveries.length;
  const { state, delivery } = agentReplyState(message.deliveries);
  const failed = !fromMailbox && state === 'failed';
  // Mail from Gmail is stored without its recipients; it was matched to this customer.
  const to = base.to.length || !thread.contact.external_id ? base.to : [thread.contact.external_id];
  return <Mail {...base} to={to} name={message.author?.name || message.author?.email || t('Agent')} address={message.author?.email ?? null}
    via={fromMailbox ? t('Sent from Gmail') : undefined}
    status={failed || (!fromMailbox && state === 'sending') ? { label: AGENT_REPLY_LABEL[state], tone: failed ? 'red' : 'amber' } : undefined}>
    <Files message={message}/><Body text={text} quoted={message.content.quoted}/>
    {!fromMailbox && delivery?.error && <DeliveryError>{delivery.error}</DeliveryError>}
    {failed && canRetry && message.client_message_id && text && <Retry busy={retrying} run={() => onRetry(message.client_message_id!, message.content.text!)}/>}
  </Mail>;
}

/** One mail: its header, which folds it, and, when open, who it went to and what it says. */
function Mail({ name, initials, bot, address, to, cc, at, snippet, open, onToggle, status, via, files = [], children }: {
  name: string; initials?: string; bot?: boolean; address: string | null; to: string[]; cc: string[]; at: string | null; snippet: string;
  open: boolean; onToggle?(): void; status?: { label: string; tone: Tone };
  /** How it was sent, in the details. */
  via?: string; files?: string[]; children: ReactNode;
}) {
  const [details, setDetails] = useState(false);
  const recipients = recipientsLine(to, cc);
  const header = <>
    {bot ? <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-tint-strong text-on-tint"><Bot size={18}/></span> : <Avatar name={initials ?? name} id={address} size={40}/>}
    <span className="flex min-w-0 flex-1 flex-col text-left">
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className="shrink-0 truncate text-body font-semibold text-ink max-sm:shrink">{name}</span>
        {open && address && <span className="hidden truncate text-small text-muted sm:inline">&lt;{address}&gt;</span>}
      </span>
      {!open && <span className="truncate text-small text-muted">{snippet || t('No text')}</span>}
    </span>
    {!open && files.length > 0 && <FileText size={14} aria-label={t('Has files')} className="shrink-0 text-muted"/>}
    {status && <StatusPill tone={status.tone} className="max-sm:hidden">{status.label}</StatusPill>}
    <span className="shrink-0 whitespace-nowrap text-small text-muted tabular-nums" title={at ? formatTime(at) : undefined}>{at ? open ? <>{formatTime(at)}{ago(at) && <span className="max-sm:hidden"> ({ago(at)})</span>}</> : shortTime(at) : t('Now')}</span>
  </>;
  const row = 'flex w-full items-center gap-3 px-4 py-3 sm:px-6';
  return <article aria-label={t('Mail from {0}', name)}>
    {onToggle
      ? <button type="button" aria-expanded={open} onClick={onToggle}
          className={cn(row, 'transition-colors duration-fast focus-visible:shadow-focus focus-visible:outline-none', !open && 'hover:bg-hover')}>{header}</button>
      : <div className={row}>{header}</div>}
    {open && <div className="flex flex-col gap-3 px-4 pb-4 sm:pl-[76px] sm:pr-6">
      {recipients && <div className="-mt-3 flex flex-col items-start gap-2">
        <button type="button" aria-expanded={details} onClick={() => setDetails(!details)} title={t('Show details')}
          className="inline-flex max-w-full items-center gap-1 rounded-xs text-small text-muted hover:text-ink focus-visible:shadow-focus focus-visible:outline-none">
          <span className="truncate">{recipients}</span><ChevronDown size={12} aria-hidden="true" className={cn('shrink-0 transition-transform duration-fast', details && 'rotate-180')}/>
        </button>
        {details && <dl className="m-0 grid max-w-full grid-cols-[40px_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border border-hairline p-3 text-small">
          {address && <><dt className="text-muted">{t('From')}</dt><dd className="m-0 break-all text-ink">{address}</dd></>}
          <dt className="text-muted">{t('To')}</dt><dd className="m-0 break-all text-ink">{to.join(', ') || '—'}</dd>
          {cc.length > 0 && <><dt className="text-muted">{t('Cc')}</dt><dd className="m-0 break-all text-ink">{cc.join(', ')}</dd></>}
          <dt className="text-muted">{t('Date')}</dt><dd className="m-0 text-ink tabular-nums">{formatTime(at)}</dd>
          {via && <><dt className="text-muted">{t('Via')}</dt><dd className="m-0 text-ink">{via}</dd></>}
        </dl>}
      </div>}
      {children}
    </div>}
  </article>;
}

/** The mail's own text, with the history under it behind "…". */
function Body({ text, quoted }: { text: string; quoted?: string }) {
  const [open, setOpen] = useState(false);
  return <div className="flex max-w-[760px] flex-col items-start gap-2">
    {text ? <p className="m-0 max-w-full whitespace-pre-wrap break-words text-body leading-relaxed text-ink">{text}</p> : <p className="m-0 text-body italic text-muted">{t('No text')}</p>}
    {quoted && <>
      <button type="button" aria-expanded={open} aria-label={open ? t('Hide quoted text') : t('Show quoted text')} title={open ? t('Hide quoted text') : t('Show quoted text')} onClick={() => setOpen(!open)}
        className="grid h-4 w-7 place-items-center rounded-pill bg-subtle text-muted hover:text-ink focus-visible:shadow-focus focus-visible:outline-none"><Ellipsis size={14} aria-hidden="true"/></button>
      {open && <p className="m-0 max-w-full whitespace-pre-wrap break-words border-l border-hairline pl-3 text-small text-muted">{quoted}</p>}
    </>}
  </div>;
}

function Files({ message }: { message: ThreadMessage }) {
  const [broken, setBroken] = useState(false);
  const media = inlineMedia(message.content, message.message_type);
  const files = mailFiles(message);
  if (media && !broken) return <InlineImage media={media} onError={() => setBroken(true)}/>;
  if (!files.length) return null;
  return <ul aria-label={t('Files')} className="m-0 flex list-none flex-wrap gap-2 p-0">
    {files.map((file, index) => <li key={index} className="min-w-0 max-w-full">
      <FileCard name={file} mime={files.length === 1 ? message.content.mime_type : null} note={t('Open it in Gmail')}/>
    </li>)}
  </ul>;
}

function Analysis({ thread, message, calls, answered }: { thread: ConversationThread; message: ThreadMessage; calls?: ModelCallGroup[]; answered: ReadonlySet<string> }) {
  const [open, setOpen] = useState(false);
  // The thread's own category stands beside its subject.
  const own = newestCategorized(thread.messages)?.categorization?.category;
  return <Categorization message={message} conversationId={thread.id} events={inboundEvents(message, answered)} takenOver={thread.status === 'TAKEN_OVER'} heldByAgent={Boolean(thread.takeover)}
    clarified={clarifiedBy(thread.refined, message.id)} escalated={escalatedBy(thread.escalated, message.id)} modelCalls={calls}
    showCategory={message.categorization?.category !== own} open={open} onClose={() => setOpen(false)}
    toggle={message.categorization && <DetailsButton messageId={message.id} open={open} onToggle={() => setOpen(!open)}/>}/>;
}

function Retry({ busy, run }: { busy: boolean; run(): void }) {
  return <div><Button variant="outline" size="sm" icon={RefreshCw} loading={busy} disabled={busy} onClick={run}>{busy ? t('Retrying…') : t('Retry')}</Button></div>;
}
