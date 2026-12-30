import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import {
  ArrowLeft, Bot, ChevronUp, CircleCheck, ClipboardList, Clock3, Contact, FileSpreadsheet, Forward, Headset, Info, MessagesSquare, PanelRight, Paperclip,
  PenLine, RefreshCw, TriangleAlert, UserCheck, type LucideIcon, X,
} from 'lucide-react';
import { Alert, Avatar, Button, ButtonLink, CategoryPill, DropdownMenu, Empty, FileCard, IconButton, Locked, StatusPill, formatClock } from '../../components';
import { useAuth } from '../../auth';
import { ApiError, api, cn } from '../../lib';
import { ExportConversationButton, useConversationExport } from '../conversation-export-button';
import {
  canResendForward, categoryChanges, channelMark, clarifiedBy, deliveryPresentation, escalatedBy, heldLine, describeContent, fileLink, flagLabel, formatTime, forwardAttention, forwardBroken, forwardProblem, inboundEvents,
  inlineMedia, isQuietFollowUp, languageLabel, latestDelivery, messageKind, othersReasonLabel, pipelineLabel, pipelineTone, sessionPresentation,
  type ConversationThread, type InlineMedia, type PreviousConversation, type ThreadEscalation, type ThreadEvent, type ThreadMessage, type ThreadRefinement,
} from '../conversation-thread';
import { placeModelCalls, type ConversationModelCalls, type ModelCallGroup } from '../model-usage';
import { ModelUsagePanel } from './model-calls';
import { CorrectLabelDialog } from './label-dialog';
import { aiLabelText, canCorrect, canLabelMessages, canReviewLabels, correctionStatusLabel, labellerName } from './manual-label';
import { Bubble, BubbleText, DayDivider, Note, SessionNote, Ticks } from './bubble';
import { ClarifiedMarker, EscalatedMarker, LabelledExamplesUsed, ManualLabelMarker, ThreadDivider } from './parts';
import { ReplyComposer, useAgentReplies } from './reply-composer';
import { placeMessages, type MessagePlace } from './thread-layout';
import { ReviewBar } from './mark-reviewed';
import { AGENT_REPLY_LABEL, agentByline, agentReplyState, canActOnConversations, canTakeOver, unsettledReplies, type PendingReply } from './takeover';
import { t } from '../../i18n/t.ts';

type ThreadQuery = UseQueryResult<{ data: ConversationThread }, Error>;

/**
 * The centre pane: contact header, the session's messages oldest first (customer on the left, AI
 * auto-replies and agent replies on the right, deliveries and system messages as thin
 * dividers), and a banner saying who has the conversation.
 *
 * Two things here reach the customer, both only after a person chose them: "Take over" (the bot
 * stops; confirmed in a dialog) and, once taken over, the reply composer. "Resend forward"
 * re-sends a forward to the PIC.
 */
export function ThreadPane({
  conversationId, query, modelCalls, backTo, detailsOpen, onToggleDetails, closeError, className,
  canAct, actorName, onRequestTakeOver, onRequestHandBack, takingOver, takeOverError, linkTo,
}: {
  conversationId: string;
  query: ThreadQuery;
  /** This conversation's model calls, shown under the customer message each one served. */
  modelCalls?: ConversationModelCalls;
  /** The list, with the current filters: the back button on narrow screens. */
  backTo: string;
  /** A conversation's own page, with the list's filters kept. */
  linkTo(conversationId: string): string;
  detailsOpen: boolean;
  onToggleDetails(): void;
  closeError?: string | null;
  className?: string;
  /** The signed-in role may take over, reply and close (every role but VIEWER). */
  canAct: boolean;
  /** Who a reply goes out as, for the composer's caption. */
  actorName: string;
  onRequestTakeOver(): void;
  onRequestHandBack(): void;
  takingOver: boolean;
  takeOverError?: { title: string; message: string } | null;
}) {
  const thread = query.data?.data;
  const scroller = useRef<HTMLDivElement>(null);
  /** Whether the reader is at the newest message, so new ones keep them there. */
  const atBottom = useRef(true);
  /** Distance from the newest message, so an earlier conversation loading above moves nothing. */
  const fromBottom = useRef(0);
  const loadedId = thread?.id;
  const replies = useAgentReplies(conversationId);
  const exporting = useConversationExport();
  const pending = thread ? unsettledReplies(replies.pending, thread.messages) : [];
  const shown = (thread?.messages.length ?? 0) + pending.length;

  // A chat reads from the bottom: open each conversation at its newest message.
  useLayoutEffect(() => {
    atBottom.current = true;
    fromBottom.current = 0;
    if (loadedId && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [loadedId]);

  // A taken-over thread refetches every few seconds. A new message keeps a reader who was at the
  // bottom there, and leaves one who scrolled up to read history where they were.
  useEffect(() => {
    if (atBottom.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [shown]);

  // An inline image that finishes loading makes the thread taller; keep a reader who was at the
  // newest message there. `load` does not bubble, so it is caught on the way down.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const stick = (event: Event) => {
      if (event.target instanceof HTMLImageElement && atBottom.current) element.scrollTop = element.scrollHeight;
    };
    element.addEventListener('load', stick, true);
    return () => element.removeEventListener('load', stick, true);
  }, []);

  const keepPlace = useCallback(() => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight - element.clientHeight - fromBottom.current;
  }, []);

  const takeOverAvailable = Boolean(thread && canAct && canTakeOver(thread.status));
  const handBackAvailable = canAct && thread?.status === 'TAKEN_OVER';

  const back = <Link to={backTo} aria-label={t('Back to conversations')} title={t('Back to conversations')}
    className="grid h-8 w-8 shrink-0 place-items-center rounded-sm text-muted no-underline transition-colors duration-fast hover:bg-subtle hover:text-ink hover:no-underline focus-visible:shadow-focus focus-visible:outline-none lg:hidden">
    <ArrowLeft size={15} aria-hidden="true"/>
  </Link>;

  return <section aria-label={t('Conversation thread')} className={cn('min-w-0 flex-1 flex-col bg-page', className)}>
    <header className="flex h-14 flex-none items-center gap-2.5 border-b border-hairline bg-card px-4">
      {back}
      {thread ? <>
        <Avatar name={thread.contact.display_name} id={thread.contact.external_id} channel={channelMark(thread.channel)}/>
        <div className="min-w-0 flex-1">
          <h2 className="m-0 truncate text-h4 text-ink">{thread.contact.display_name ?? thread.contact.external_id ?? t('Unknown contact')}</h2>
          <div className="truncate text-small text-muted tabular-nums">
            {thread.contact.display_name && !thread.contact.hidden && `${thread.contact.external_id ?? t('No number')} · `}{thread.previous ? t('Returning customer') : <>{thread.meta.total_messages} {thread.meta.total_messages === 1 ? t('message') : t('messages')}</>}
          </div>
        </div>
        <StatusPill tone={sessionPresentation(thread.status).tone} dot className="hidden sm:inline-flex xl:hidden">{sessionPresentation(thread.status).label}</StatusPill>
        {takeOverAvailable && <Button variant="advance" size="sm" icon={Headset} className="max-sm:hidden" disabled={takingOver} onClick={onRequestTakeOver}>
          {takingOver ? t('Taking over…') : t('Take over')}
        </Button>}
        {handBackAvailable && <Button variant="outline" size="sm" icon={Bot} className="max-sm:hidden" disabled={takingOver} onClick={onRequestHandBack}>{t('Hand back to AI')}</Button>}
        <IconButton icon={RefreshCw} label={t('Refresh')} variant="ghost" className="max-sm:hidden" loading={query.isFetching} disabled={query.isFetching} onClick={() => void query.refetch()}/>
        <span className="max-sm:hidden"><ExportConversationButton conversationId={thread.id} compact/></span>
        <span className="sm:hidden"><DropdownMenu label={t('More')} items={[
          ...(handBackAvailable ? [{ label: t('Hand back to AI'), icon: Bot, disabled: takingOver, onSelect: onRequestHandBack }] : []),
          { label: t('Refresh'), icon: RefreshCw, disabled: query.isFetching, onSelect: () => void query.refetch() },
          { label: t('Export to Excel'), icon: FileSpreadsheet, disabled: exporting.busy, onSelect: () => void exporting.run(thread.id) },
        ]}/></span>
        <IconButton icon={PanelRight} label={detailsOpen ? t('Hide details') : t('Show details')} variant="ghost" className="xl:hidden"
          aria-expanded={detailsOpen} aria-controls="conversation-context" onClick={onToggleDetails}/>
      </> : <div className="min-w-0 flex-1 text-h4 text-muted">{query.isPending ? t('Loading conversation…') : t('Conversation')}</div>}
    </header>
    {thread && <ReviewBar key={thread.id} thread={thread} canAct={canAct} className="flex-none items-center rounded-none border-b border-hairline"/>}

    <div ref={scroller} className="scrollbar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-6 sm:px-6"
      onScroll={(event) => {
        const element = event.currentTarget;
        fromBottom.current = Math.max(0, element.scrollHeight - element.scrollTop - element.clientHeight);
        atBottom.current = fromBottom.current < 80;
      }}>
      {closeError && <Alert tone="critical" title={t('Could not close this session')}>{closeError}</Alert>}
      {takeOverError && <Alert tone="critical" title={takeOverError.title}>{takeOverError.message}</Alert>}
      {query.isPending ? <LoadingState/>
        : query.isError ? <ErrorState error={query.error} retrying={query.isFetching} onRetry={() => void query.refetch()} backTo={backTo}/>
        : thread && <>
            {thread.previous && <>
              <EarlierConversation key={thread.previous.id} previous={thread.previous} linkTo={linkTo} onGrow={keepPlace} initiallyOpen/>
              <ConversationDivider><span className="font-medium text-ink">{t('This conversation')}</span>{' · '}{t('started')}{' '}{formatTime(thread.started_at)}</ConversationDivider>
            </>}
            <Messages thread={thread} conversationId={conversationId} pending={pending} modelCalls={modelCalls}
              canRetry={canAct && thread.status === 'TAKEN_OVER'} retrying={replies.retrying}
              onRetry={(clientMessageId, text) => void replies.retry(clientMessageId, text)}/>
          </>}
    </div>

    {thread?.next && <div className="flex flex-none justify-center border-t border-hairline bg-card px-4 py-2 text-small">
      <Link to={linkTo(thread.next.id)}>{t('Go to the newest messages')}</Link>
    </div>}
    {thread && <SessionNote {...sessionBanner(thread)} className="border-t border-hairline bg-card px-5 py-2.5"/>}
    {/* On a phone the header has no room for it: it stands where the reply box will be. */}
    {takeOverAvailable && <div className="flex-none border-t border-hairline bg-card px-4 py-2.5 sm:hidden">
      <Button variant="advance" size="lg" icon={Headset} className="w-full" disabled={takingOver} onClick={onRequestTakeOver}>{takingOver ? t('Taking over…') : t('Take over')}</Button>
    </div>}
    {thread?.status === 'TAKEN_OVER' && (canAct
      ? <ReplyComposer key={thread.id} lastCustomerMessageAt={thread.last_customer_message_at} author={actorName} onSend={replies.send}/>
      : <div className="flex-none border-t border-hairline bg-card px-4 py-3">
          <Locked>{t('Your role can read this conversation only. An admin in any other role can reply to the customer or close the session.')}</Locked>
        </div>)}
  </section>;
}

function ConversationDivider({ children }: { children: ReactNode }) {
  return <div className="my-2"><ThreadDivider><span>{children}</span></ThreadDivider></div>;
}

const NO_RETRIES: ReadonlySet<string> = new Set();

/**
 * The customer's conversation before the one below it, read-only, so a returning customer reads as
 * one history (2026-12-22). The first is loaded with the thread; older ones wait for a click. Only
 * conversations the signed-in departments may open are ever named by the API.
 */
function EarlierConversation({ previous, linkTo, onGrow, initiallyOpen = false }: {
  previous: PreviousConversation; linkTo(id: string): string; onGrow(): void; initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  // The key the page of that conversation uses: opening it, or correcting a label here, shares the data.
  const query = useQuery({
    queryKey: ['conversation', previous.id],
    queryFn: () => api<{ data: ConversationThread }>(`/channels/conversations/${previous.id}`),
    enabled: open,
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 1,
  });
  const thread = query.data?.data;
  const height = `${open}-${query.status}-${thread?.messages.length ?? 0}`;
  useLayoutEffect(() => { onGrow(); }, [height, onGrow]);

  if (!open) {
    return <div className="flex justify-center">
      <Button variant="outline" size="sm" icon={ChevronUp} onClick={() => setOpen(true)}>{t('Show the conversation of')}{' '}{formatTime(previous.started_at)}</Button>
    </div>;
  }
  return <>
    {thread?.previous && <EarlierConversation key={thread.previous.id} previous={thread.previous} linkTo={linkTo} onGrow={onGrow}/>}
    <ConversationDivider>
      <span className="font-medium text-ink">{t('Earlier conversation')}</span> · {formatTime(previous.started_at)}
      {previous.category && <> · {previous.category}</>} · {sessionPresentation(previous.status).label} · <Link to={linkTo(previous.id)}>{t('Open')}</Link>
    </ConversationDivider>
    {query.isPending ? <p role="status" className="m-0 text-center text-small text-muted">{t('Loading the earlier conversation…')}</p>
      : query.isError ? <Alert tone="warning" title={t('Earlier conversation not loaded')}
          action={<Button variant="outline" size="sm" icon={RefreshCw} disabled={query.isFetching} onClick={() => void query.refetch()}>{t('Try again')}</Button>}>{query.error.message}</Alert>
      : thread && <Messages thread={thread} conversationId={thread.id} pending={[]} canRetry={false} retrying={NO_RETRIES} onRetry={() => undefined}/>}
  </>;
}

export function LoadingState() {
  return <div role="status" aria-live="polite" className="flex flex-col gap-4">
    <span className="sr-only">{t('Loading conversation…')}</span>
    <div aria-hidden="true" className="flex animate-pulse flex-col gap-4">
      <div className="h-14 w-2/3 rounded-lg bg-subtle"/>
      <div className="ml-auto h-16 w-2/3 rounded-lg bg-subtle"/>
      <div className="mx-auto h-6 w-56 rounded-pill bg-subtle"/>
      <div className="h-10 w-1/2 rounded-lg bg-subtle"/>
    </div>
  </div>;
}

export function ErrorState({ error, retrying, onRetry, backTo }: { error: Error; retrying: boolean; onRetry(): void; backTo: string }) {
  if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
    return <Empty icon={MessagesSquare} title={t('Conversation not found')} body={t('This session does not exist, or the link is incorrect.')}
      action={<ButtonLink to={backTo} variant="outline" icon={ArrowLeft}>{t('Back to conversations')}</ButtonLink>}/>;
  }
  return <div className="flex flex-col items-start gap-3">
    <Alert tone="critical" title={t('Could not load this conversation')} className="w-full">{error.message}</Alert>
    <Button variant="outline" icon={RefreshCw} loading={retrying} onClick={onRetry} disabled={retrying}>{t('Try again')}</Button>
  </div>;
}

function Messages({ thread, conversationId, pending, modelCalls, canRetry, retrying, onRetry }: {
  thread: ConversationThread; conversationId: string;
  modelCalls?: ConversationModelCalls;
  /** Dashboard replies still on their way, after the stored messages. */
  pending: PendingReply[];
  /** A failed reply can be retried: the conversation is taken over and the role may reply. */
  canRetry: boolean;
  retrying: ReadonlySet<string>;
  onRetry(clientMessageId: string, text: string): void;
}) {
  const repliedInboundIds = useMemo(
    () => new Set(thread.messages.map((message) => message.reply_to_message_id).filter((value): value is string => Boolean(value))),
    [thread.messages],
  );
  // Which customer message each group of model calls belongs to (model-usage.ts placeModelCalls).
  const callsByMessage = useMemo(() => placeModelCalls(modelCalls?.groups ?? [], thread.messages.map((message) => ({
    id: message.id, created_at: message.created_at, customer: messageKind(message) === 'customer',
  }))).byMessage, [modelCalls, thread.messages]);
  const labelled = useMemo(() => categoryChanges(thread.messages), [thread.messages]);
  const places = useMemo(() => placeMessages(thread.messages.map((message) => ({
    id: message.id, at: message.created_at, sender: messageKind(message) === 'agent' ? t('agent {0}', message.author?.via ?? message.author?.email ?? message.author?.name ?? '') : messageKind(message),
  }))), [thread.messages]);
  return <>
    {thread.meta.truncated && <Alert tone="info" title={t('Showing the most recent messages')}>{t('Only the latest')}{' '}{thread.meta.message_limit}{' '}{t('of')}{' '}{thread.meta.total_messages}{' '}{t('messages in this session are shown.')}</Alert>}
    {thread.messages.length || pending.length
      ? <ol className="m-0 flex list-none flex-col gap-4 p-0" aria-label={t('Messages, oldest first')}>
          {thread.messages.map((message) => {
            const place = places.get(message.id)!;
            return <li key={message.id} className={cn('flex flex-col gap-1.5', !place.first && '-mt-2.5')}>
              {place.day && <DayDivider>{place.day}</DayDivider>}
              {messageKind(message) === 'agent'
                ? <AgentMessage message={message} first={place.first} canRetry={canRetry} retrying={Boolean(message.client_message_id && retrying.has(message.client_message_id))} onRetry={onRetry}/>
                : <ThreadItem message={message} place={place} showCategory={labelled.has(message.id)} conversationId={conversationId} repliedInboundIds={repliedInboundIds} modelCalls={callsByMessage.get(message.id)}
                    takenOver={thread.status === 'TAKEN_OVER'} heldByAgent={Boolean(thread.takeover)} refined={thread.refined} escalated={thread.escalated}/>}
            </li>;
          })}
          {pending.map((reply) => <li key={reply.client_message_id} className="flex flex-col gap-2.5">
            <PendingAgentMessage reply={reply} canRetry={canRetry} retrying={retrying.has(reply.client_message_id)} onRetry={onRetry}/>
          </li>)}
        </ol>
      : <Empty icon={MessagesSquare} title={t('No messages in this session')} body={t('Messages stored for this conversation will appear here.')}/>}
  </>;
}

function ThreadItem({ message, place, showCategory, conversationId, repliedInboundIds, takenOver, heldByAgent, modelCalls, refined, escalated }: {
  message: ThreadMessage; place: MessagePlace; showCategory: boolean; conversationId: string; repliedInboundIds: ReadonlySet<string>;
  takenOver: boolean; heldByAgent: boolean; modelCalls?: ModelCallGroup[]; refined?: ThreadRefinement | null; escalated?: ThreadEscalation | null;
}) {
  const kind = messageKind(message);
  if (kind === 'customer') return <CustomerMessage message={message} showCategory={showCategory} conversationId={conversationId} repliedInboundIds={repliedInboundIds} modelCalls={modelCalls}
    takenOver={takenOver} heldByAgent={heldByAgent} clarified={clarifiedBy(refined, message.id)} escalated={escalatedBy(escalated, message.id)}/>;
  if (kind === 'assistant') return <AssistantMessage message={message} first={place.first}/>;
  return <SystemMessage message={message}/>;
}

function CustomerMessage({ message, showCategory, conversationId, repliedInboundIds, takenOver, heldByAgent, modelCalls, clarified, escalated }: {
  message: ThreadMessage; showCategory: boolean; conversationId: string; repliedInboundIds: ReadonlySet<string>;
  takenOver: boolean; heldByAgent: boolean;
  /** Set on the message that clarified an OTHERS conversation: the categories it moved between. */
  clarified?: { from: string; to: string } | null;
  /** Set on the message whose turn handed an unclear conversation to the General PIC: why, in words. */
  escalated?: string | null;
  /** The model calls made for this message, when it has any. */
  modelCalls?: ModelCallGroup[];
}) {
  const [open, setOpen] = useState(false);
  return <div className="flex flex-col gap-1.5">
    <Bubble tone="customer" time={formatClock(message.created_at)} timeTitle={formatTime(message.created_at)}
      aside={message.categorization && <DetailsButton messageId={message.id} open={open} onToggle={() => setOpen(!open)}/>}>
      <MessageBody message={message} showMedia/>
    </Bubble>
    <Categorization message={message} conversationId={conversationId} takenOver={takenOver} heldByAgent={heldByAgent} modelCalls={modelCalls} clarified={clarified} escalated={escalated}
      events={inboundEvents(message, repliedInboundIds)} showCategory={showCategory} open={open} onClose={() => setOpen(false)}/>
  </div>;
}

function AssistantMessage({ message, first }: { message: ThreadMessage; first: boolean }) {
  const delivery = latestDelivery(message.deliveries, ['AUTO_REPLY']);
  const state = deliveryPresentation(delivery);
  const repliedAs = typeof message.classification?.category === 'string' ? message.classification.category : null;
  // When it was tried and last acknowledged is for whoever is chasing a delivery: on the status itself.
  const trail = [
    repliedAs && t('Replied as {0}', repliedAs),
    delivery && t('Attempted {0}', formatTime(delivery.attempted_at)), delivery?.last_ack_at && t('last receipt {0}', formatTime(delivery.last_ack_at)), state.hint,
  ].filter(Boolean).join(' · ');
  return <Bubble tone="assistant" name={first && t('AI assistant')} time={formatClock(message.created_at)} timeTitle={formatTime(message.created_at)}
    status={delivery && <Ticks status={delivery.status} label={state.label}/>} statusTitle={[state.label, trail].filter(Boolean).join(' · ')} failed={state.tone === 'red'} footer={delivery?.error && <DeliveryError>{delivery.error}</DeliveryError>}>
    <MessageBody message={message}/>
  </Bubble>;
}

export function DeliveryError({ children }: { children: ReactNode }) {
  return <div className="flex items-start gap-1.5 text-small text-status-red">
    <TriangleAlert size={14} aria-hidden="true" className="mt-0.5 shrink-0"/>{children}
  </div>;
}

/**
 * A reply an admin sent from the dashboard: on the right like the AI's, but marked with their name
 * and a different surface, so nobody mistakes a person's words for the bot's.
 */
function AgentMessage({ message, first, canRetry, retrying, onRetry }: {
  message: ThreadMessage; first: boolean; canRetry: boolean; retrying: boolean; onRetry(clientMessageId: string, text: string): void;
}) {
  const { state, delivery } = agentReplyState(message.deliveries);
  const text = message.content.text ?? '';
  return <AgentBubble name={first && agentByline(message.author)} time={formatClock(message.created_at)} timeTitle={formatTime(message.created_at)} body={<MessageBody message={message}/>}
    state={state === 'failed' ? 'failed' : state === 'sending' ? 'sending' : 'sent'} label={<Ticks status={state.toUpperCase()} label={AGENT_REPLY_LABEL[state]}/>}
    error={delivery?.error ?? null} detail={delivery?.last_ack_at ? t('Last receipt {0}', formatTime(delivery.last_ack_at)) : null}
    retry={state === 'failed' && canRetry && message.client_message_id && text
      ? { busy: retrying, run: () => onRetry(message.client_message_id!, text) } : null}/>;
}

/** A reply on its way out, before the thread holds the stored message. */
function PendingAgentMessage({ reply, canRetry, retrying, onRetry }: {
  reply: PendingReply; canRetry: boolean; retrying: boolean; onRetry(clientMessageId: string, text: string): void;
}) {
  return <AgentBubble name={t('You')} time={t('Now')}
    body={<BubbleText>{reply.text}</BubbleText>}
    state={reply.status} label={<Ticks status={reply.status.toUpperCase()} label={AGENT_REPLY_LABEL[reply.status]}/>} error={reply.error} detail={null}
    retry={reply.status === 'failed' && canRetry ? { busy: retrying, run: () => onRetry(reply.client_message_id, reply.text) } : null}/>;
}

function AgentBubble({ name, time, timeTitle, body, state, label, error, detail, retry }: {
  name: ReactNode; time: string; timeTitle?: string; body: ReactNode; state: 'sending' | 'sent' | 'failed'; label: ReactNode;
  error: string | null; detail: string | null; retry: { busy: boolean; run(): void } | null;
}) {
  return <Bubble tone="agent" name={name} time={time} timeTitle={timeTitle} status={label} statusTitle={detail ?? undefined} failed={state === 'failed'}
    footer={(error || retry) && <div className="flex flex-wrap items-center justify-end gap-2">
      {error && <DeliveryError>{error}</DeliveryError>}
      {retry && <Button variant="outline" size="sm" icon={RefreshCw} loading={retry.busy} disabled={retry.busy} onClick={retry.run}>
        {retry.busy ? t('Retrying…') : t('Retry')}
      </Button>}
    </div>}>{body}</Bubble>;
}

function SystemMessage({ message }: { message: ThreadMessage }) {
  const { text, attachment } = describeContent(message.content, message.message_type);
  const role = message.role ? `${message.role[0]}${message.role.slice(1).toLowerCase()}` : t('System');
  return <ThreadDivider>
    <Info size={12} aria-hidden="true" className="shrink-0"/>
    <span className="font-medium text-ink">{t('{0} message', t(role))}</span><span>· {formatTime(message.created_at)}</span>
    <span className="min-w-0 basis-full whitespace-pre-wrap break-words">{text ?? attachment ?? t('No displayable content')}</span>
  </ThreadDivider>;
}

/**
 * A message's attachment and text. With `showMedia` (customer bubbles), an image or sticker with a
 * cleared link is shown as the picture itself; any other file, or a picture that fails to load,
 * is a file card.
 */
function MessageBody({ message, showMedia = false }: { message: ThreadMessage; showMedia?: boolean }) {
  const { text, attachment } = describeContent(message.content, message.message_type);
  const link = fileLink(message.content);
  const media = showMedia ? inlineMedia(message.content, message.message_type) : null;
  /** The link that failed to load, so a new link for the same message is tried again. */
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const inline = media && failedSrc !== media.src ? media : null;
  // A sticker has no caption of its own; shown inline it stands alone.
  const caption = inline?.kind === 'sticker' ? null : text;
  return <div className="flex flex-col gap-2">
    {inline ? <InlineImage key={inline.src} media={inline} onError={() => setFailedSrc(inline.src)}/>
      : attachment && <Attachments message={message} attachment={attachment} link={link}/>}
    {caption ? <BubbleText>{caption}</BubbleText>
      : !attachment && <p className="m-0 text-body italic text-muted">{t('No text content')}</p>}
  </div>;
}

/** What the message carries besides its text: a card per file, a line for what is not a file (a location). */
function Attachments({ message, attachment, link }: { message: ThreadMessage; attachment: string; link: string | null }) {
  const { files, filename, mime_type, type } = message.content;
  const kind = type ?? message.message_type;
  if (!FILE_MESSAGES.has(kind)) {
    return <div className="inline-flex min-w-0 max-w-full items-center gap-1.5 self-start rounded-sm border border-hairline bg-card px-2 py-1 text-caption text-muted">
      <Paperclip size={12} aria-hidden="true" className="shrink-0"/><span className="min-w-0 break-all">{attachment}</span>
    </div>;
  }
  const several = files && files.length > 1 ? files : null;
  return <>{(several ?? [filename ?? null]).map((name, index) =>
    <FileCard key={index} name={name} mime={several ? null : mime_type} messageType={kind} href={several ? null : link} note={t('no file link')}/>)}</>;
}

const FILE_MESSAGES: ReadonlySet<string> = new Set(['document', 'image', 'audio', 'video', 'sticker']);

/**
 * The customer's image (at most 280px wide, or the bubble's width, and 320px tall) or sticker
 * (120px square), opening the full file in a new tab. A muted box holds the space while it loads.
 * Keyed by its link by the caller, so the loading state starts over when the link changes.
 */
export function InlineImage({ media, onError }: { media: InlineMedia; onError(): void }) {
  const image = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(false);
  // A cached image can finish before React attaches its load handler.
  useLayoutEffect(() => {
    if (image.current?.complete && image.current.naturalWidth > 0) setLoaded(true);
  }, []);
  const sticker = media.kind === 'sticker';
  return <a href={media.src} target="_blank" rel="noopener noreferrer"
    aria-label={sticker ? t('Open sticker in a new tab') : t('Open image in a new tab')}
    className={cn('block self-start rounded-md focus-visible:shadow-focus focus-visible:outline-none',
      sticker ? 'max-w-full' : 'max-w-[min(100%,280px)]')}>
    <img ref={image} src={media.src} alt={media.alt} loading="lazy" decoding="async" referrerPolicy="no-referrer"
      onLoad={() => setLoaded(true)} onError={onError}
      className={cn('block max-w-full rounded-md object-contain',
        sticker ? 'h-[120px] w-[120px]'
          : loaded ? 'h-auto max-h-80 w-auto border border-hairline' : 'h-40 w-[220px] border border-hairline',
        !loaded && 'animate-pulse bg-subtle')}/>
  </a>;
}

/** Opens what is known about one customer message. The thread itself says only what somebody has to know. */
export function DetailsButton({ messageId, open, onToggle }: { messageId: string; open: boolean; onToggle(): void }) {
  const label = open ? t('Hide details') : t('Details');
  return <button type="button" aria-expanded={open} aria-controls={`categorization-${messageId}`} aria-label={label} title={label} onClick={onToggle}
    className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-full transition-colors duration-fast hover:bg-subtle hover:text-ink focus-visible:shadow-focus focus-visible:outline-none', open ? 'bg-subtle text-ink' : 'text-muted')}>
    <Info size={14} aria-hidden="true"/>
  </button>;
}

/**
 * What became of a customer message, under it: one quiet line with its category when that is new and
 * who received it, and a red one when a person has to act. Everything else is behind `DetailsButton`:
 * the enquiry and its forward for every role, how the AI came to it for a super admin.
 */
export function Categorization({ message, conversationId, takenOver, heldByAgent, modelCalls, clarified, escalated, events = [], showCategory, open, onClose, toggle }: {
  message: ThreadMessage; conversationId: string;
  /** TAKEN_OVER now: forwards are paused, so a skipped one is not offered for a resend. */
  takenOver: boolean;
  /** Taken over at some point, closed or not: a skipped forward was paused on purpose. */
  heldByAgent: boolean;
  modelCalls?: ModelCallGroup[];
  clarified?: { from: string; to: string } | null;
  escalated?: string | null;
  /** What was sent because of this message: the forward, the contact card. */
  events?: ThreadEvent[];
  /** The category is new to the thread here. */
  showCategory: boolean;
  open: boolean;
  /** The box's own close button. */
  onClose(): void;
  /** The details button, where no bubble carries it (email). */
  toggle?: ReactNode;
}) {
  const [labelling, setLabelling] = useState(false);
  const { user } = useAuth();
  const categorization = message.categorization;
  if (!categorization) {
    const waiting = !message.merged_into_message_id;
    if (!waiting && !events.length) return null;
    return <div className="flex flex-col gap-1.5 pl-1">
      {waiting && <Note icon={Clock3} title={t('Messages wait a few seconds in case the customer sends more. If this stays, the worker job may have failed.')}>{t('Not sorted yet')}</Note>}
      {events.map((event) => <EventNote key={event.key} event={event}/>)}
    </div>;
  }
  const expert = user?.role === 'SUPER_ADMIN';
  const held = heldLine(categorization.held);
  const manual = categorization.label_source === 'manual' ? categorization.manual_label ?? null : null;
  const canLabel = canLabelMessages(user?.role) && canCorrect(message);
  const broken = !categorization.held?.forward_to && forwardBroken(categorization.forward_status);
  // Held back on purpose, or still to come: said in the details, with the resend for whoever wants it sent anyway.
  const quiet = !broken && !categorization.held?.forward_to && canResendForward(categorization.forward_status) && !(takenOver && categorization.forward_status === 'SKIPPED');
  // The red line already says that the last forward failed, and why.
  const failed = broken ? events.filter((event) => isForward(event) && forwardBroken(event.delivery?.status ?? event.status)).at(-1) : undefined;
  // A reply that went out is in the thread itself.
  const shown = events.filter((event) => event !== failed && !(event.key.endsWith('-auto-reply-status') && event.status === 'SENT'));
  const flags = categorization.flags ?? [];
  const line = showCategory || categorization.needs_manual_review || categorization.is_complaint || flags.length > 0 || shown.length > 0 || Boolean(toggle);
  if (!line && !broken && !open) return null;
  const pill = <CategoryPill code={categorization.category}>{categorization.category ?? t('Unknown')}</CategoryPill>;
  const resend = (mode: 'broken' | 'quiet') => <ForwardAttention message={message} conversationId={conversationId} heldByAgent={heldByAgent} quiet={mode === 'quiet'}
    error={failed?.delivery?.error ?? null} at={failed?.at ?? null} canResend={canActOnConversations(user?.role)}/>;
  return <div className="flex min-w-0 flex-col gap-1.5 pl-1">
    {line && <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-muted">
      {showCategory && pill}
      {categorization.needs_manual_review && <StatusPill tone="amber">{t('Needs review')}</StatusPill>}
      {categorization.is_complaint && <StatusPill tone="amber">{t('Complaint')}</StatusPill>}
      {flags.map((flag) => <StatusPill key={flag} tone="red">{flagLabel(flag)}</StatusPill>)}
      {shown.map((event) => <EventNote key={event.key} event={event}/>)}
      {toggle}
    </div>}
    {broken && resend('broken')}
    <div id={`categorization-${message.id}`} hidden={!open} className="relative max-w-[640px] rounded-md border border-hairline bg-card p-4">
      <IconButton icon={X} size={28} variant="ghost" label={t('Hide details')} className="absolute right-2 top-2" onClick={() => {
        onClose();
        // The box goes away with its button, so the keyboard goes back to the one that opened it.
        document.querySelector<HTMLElement>(`[aria-controls="categorization-${message.id}"]`)?.focus();
      }}/>
      <dl className="m-0 grid gap-x-6 gap-y-2 pr-8 text-small sm:grid-cols-2 sm:gap-y-3">
        <Detail label={t('Category')}>
          <span className="inline-flex flex-wrap items-center gap-1.5">{pill}{categorization.product_category}
            {canLabel && <Button variant="ghost" size="sm" icon={PenLine} aria-haspopup="dialog" onClick={() => setLabelling(true)}>{t('Correct label')}</Button>}</span>
        </Detail>
        <Detail label="PIC">{categorization.pic_name ?? t('None recorded')}</Detail>
        <Detail label={t('Auto-reply')}>{pipelineLabel(categorization.auto_reply_status)}{categorization.auto_replied_at && ` · ${formatTime(categorization.auto_replied_at)}`}</Detail>
        <Detail label={t('Forward')}>{pipelineLabel(categorization.forward_status)}{categorization.forwarded_at && ` · ${formatTime(categorization.forwarded_at)}`}</Detail>
        <Detail label={t('Summary')} wide>{categorization.summary || t('No summary')}</Detail>
        {categorization.others_reason && <Detail label={t('Why OTHERS')} wide>{othersReasonLabel(categorization.others_reason)}</Detail>}
        {held && <Detail label={t('Held back')} wide>{held}</Detail>}
        {categorization.held?.reply && !toggle && <Detail label={t('Reply that was not sent')} wide><span className="whitespace-pre-wrap">{categorization.held.reply}</span></Detail>}
        {takenOver && categorization.forward_status === 'SKIPPED' && <Detail label={t('Taken over')} wide>{t('Not answered and not forwarded: this conversation is taken over.')}</Detail>}
        {(clarified || escalated || manual) && <Detail label={t('Notes')} wide><span className="flex flex-col gap-1">
          {clarified && <ClarifiedMarker from={clarified.from} to={clarified.to}/>}
          {escalated && <EscalatedMarker label={escalated}/>}
          {manual && <ManualLabelMarker manual={manual}/>}
        </span></Detail>}
        {expert && <>
          <Detail label={t('Label source')}>{manual ? t('Manual · {0}, {1}', labellerName(manual), formatTime(manual.labelled_at))
            : categorization.label_source === 'conversation' ? t('From the conversation')
            : categorization.label_source === 'recheck' ? t('Read again, was OTHERS') : t('Classifier')}</Detail>
          <Detail label={t('Confidence')}><span className="capitalize">{t(categorization.confidence ?? '—')}</span></Detail>
          {manual && <Detail label={t('AI label')}>{aiLabelText(manual)} · {t('{0} confidence', t(manual.ai.confidence))}{manual.ai.label_source === 'conversation' ? t(' · from the conversation') : ''}</Detail>}
          {manual && <Detail label={t('Correction')}>{correctionStatusLabel(manual.status)}</Detail>}
          {manual?.note && <Detail label={t('Correction note')} wide>{manual.note}</Detail>}
          <Detail label={t('Language')}>{languageLabel(categorization.language)}</Detail>
          <Detail label={t('Classified')}>{formatTime(categorization.classified_at)}</Detail>
          {categorization.has_cv && <Detail label={t('CV signal')}>{t('CV detected')}</Detail>}
          {categorization.routing_key && categorization.routing_key !== categorization.category && <Detail label={t('Routing key')}><span className="font-mono text-[12px] font-medium">{categorization.routing_key}</span></Detail>}
          {(categorization.labelled_examples?.length ?? 0) > 0 && <Detail label={t('Labelled examples')} wide>
            <LabelledExamplesUsed examples={categorization.labelled_examples!} linked={canReviewLabels(user?.role)}/>
          </Detail>}
        </>}
      </dl>
      {open && quiet && <div className="mt-3 flex flex-col gap-2 border-t border-hairline pt-3">{resend('quiet')}</div>}
      {open && expert && modelCalls?.length ? <div className="mt-3"><ModelUsagePanel id={`model-usage-${message.id}`} groups={modelCalls}/></div> : null}
    </div>
    {labelling && <CorrectLabelDialog conversationId={conversationId} message={message} onClose={() => setLabelling(false)}/>}
  </div>;
}

/** Label and value on one line on a phone, stacked in two columns from there on. */
function Detail({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <div className={cn('grid min-w-0 grid-cols-[104px_minmax(0,1fr)] items-baseline gap-x-3 sm:block', wide && 'sm:col-span-2')}>
    <dt className="text-label text-muted">{label}</dt>
    <dd className="m-0 break-words sm:mt-0.5 text-ink tabular-nums">{children}</dd>
  </div>;
}

/**
 * A forward that reached nobody, under the message rather than inside Details: it is the one
 * thing in the thread that needs a person. The resend rebuilds the forward from what was stored, so it is
 * safe to press after assigning a PIC or once the gateway recovers. Resending is for every role
 * but VIEWER, like taking over (the API enforces it, 2026-11-19); a VIEWER still sees the notice.
 */
function ForwardAttention({ message, conversationId, heldByAgent, quiet, canResend, error, at }: {
  message: ThreadMessage; conversationId: string; heldByAgent: boolean; canResend: boolean;
  /** Nothing went wrong: held back on purpose, or still to come. */
  quiet: boolean;
  /** What the last attempt answered, and when it was made. */
  error: string | null; at: string | null;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ tone: 'success' | 'critical'; text: string } | null>(null);
  const status = message.categorization?.forward_status;

  const resend = async () => {
    setBusy(true); setOutcome(null);
    try {
      const result = await api<{ data: { forward_status: string; pic_name: string | null; error: string | null } }>(
        `/channels/conversations/${conversationId}/messages/${message.id}/resend-forward`, { method: 'POST' },
      );
      setOutcome(result.data.forward_status === 'SENT'
        ? { tone: 'success', text: t('Forwarded to {0}.', result.data.pic_name ?? 'PIC') }
        : { tone: 'critical', text: result.data.error ?? t('Still {0}.', result.data.forward_status) });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] }),
        queryClient.invalidateQueries({ queryKey: ['conversations'] }),
      ]);
    } catch (cause) {
      setOutcome({ tone: 'critical', text: cause instanceof Error ? cause.message : String(cause) });
    } finally { setBusy(false); }
  };

  // Held back on purpose reads as information; a forward that failed is the red line in the thread.
  const why = forwardAttention(status, isQuietFollowUp(message.categorization), heldByAgent) ?? undefined;
  return <>
    <Note icon={quiet ? Info : TriangleAlert} tone={quiet ? 'muted' : 'red'} title={quiet ? undefined : why}>
      <span className="min-w-0">{quiet ? why : forwardProblem(status, false)}{error && ` ${error}`}{at && <span title={formatTime(at)}> · {formatClock(at)}</span>}</span>
    </Note>
    {canResend && <div className="pl-[22px]"><Button variant="outline" size="sm" icon={RefreshCw} loading={busy} disabled={busy} title={why} onClick={() => void resend()}>
      {busy ? t('Resending…') : t('Resend')}
    </Button></div>}
    {outcome && <span role="status" className={cn('text-small', outcome.tone === 'success' ? 'text-status-emerald' : 'text-status-red')}>{outcome.text}</span>}
  </>;
}

/** Something sent because of a customer message: the forward to the PIC, the contact card, a reply that was not stored. */
const isForward = (event: ThreadEvent) => event.delivery?.kind === 'PIC_FORWARD' || event.key.endsWith('-forward-status');

export function EventNote({ event }: { event: ThreadEvent }) {
  const state = event.delivery ? deliveryPresentation(event.delivery) : event.status ? { label: pipelineLabel(event.status), tone: pipelineTone(event.status) } : null;
  const forward = isForward(event);
  const bad = state?.tone === 'red';
  return <Note icon={bad ? TriangleAlert : Forward} tone={bad ? 'red' : 'muted'} title={[event.at && formatTime(event.at), event.detail].filter(Boolean).join(' · ') || undefined}>
    <span>{event.title}</span>
    {/* A forward's title already says how it went. */}
    {state && !forward && <span>· {state.label}</span>}
    {event.delivery?.error && <span className="basis-full">{event.delivery.error}</span>}
  </Note>;
}

function takeoverName(thread: BannerThread): string {
  if (thread.takeover?.by_admin_id === 'whatsapp') return t('staff on WhatsApp');
  return thread.takeover?.by_name || thread.takeover?.by_email || t('an admin');
}

/** What the status banner reads. The Playground simulation shows the same banner over its own state. */
export type BannerThread = Pick<ConversationThread, 'status' | 'matter' | 'quiet_until' | 'takeover'> & { intake?: { category?: string } | null };

/** Who has the conversation now, read-only. The words come from the session's own state. */
export function sessionBanner(thread: BannerThread): { icon: LucideIcon; title: string; body: string } {
  const pic = thread.matter?.pic_name;
  switch (thread.status) {
    case 'AI_ACTIVE': return {
      icon: Bot, title: t('The AI is handling this conversation'),
      body: t('New messages are sorted, answered and forwarded for you.'),
    };
    case 'INTAKE': return {
      icon: ClipboardList, title: t('Collecting details for {0}', thread.intake?.category ?? 'SALES'),
      body: t('Goes to the PIC once the questions are answered.'),
    };
    case 'HANDED_OVER': return {
      icon: UserCheck, title: pic ? t('{0} has this enquiry', pic) : t('A PIC has this enquiry'),
      body: t('Follow-ups are passed on without a reply.'),
    };
    case 'CONTACT_SENT': return {
      icon: Contact, title: t('The customer was given {0} contact', pic ? t('{0}’s', pic) : t('the PIC’s')),
      body: t('Follow-ups are kept without a reply until {0}. Complaints still reach the PIC.', thread.quiet_until ? formatTime(thread.quiet_until) : t('the quiet window ends')),
    };
    case 'TAKEN_OVER': return {
      icon: Headset, title: t('Taken over by {0} · {1}', takeoverName(thread), formatTime(thread.takeover?.at)),
      body: t('The bot stays silent until you hand it back or close the session. If it closes, unanswered messages go to the PIC.'),
    };
    case 'CLOSED': return {
      icon: CircleCheck, title: t('Session closed'),
      body: thread.takeover
        ? t('Taken over by {0} on {1}. If the customer writes again, the AI answers.', takeoverName(thread), formatTime(thread.takeover.at))
        : t('If the customer writes again, the AI answers.'),
    };
    default: return { icon: Info, title: sessionPresentation(thread.status).label, body: '' };
  }
}
