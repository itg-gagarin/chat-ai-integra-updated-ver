import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import {
  ArrowLeft, Bot, ChevronUp, ChevronRight, CircleCheck, ClipboardList, Contact, ExternalLink, Forward, Headset, Info, MessagesSquare, PanelRight, Paperclip,
  PenLine, RefreshCw, TriangleAlert, User, UserCheck, type LucideIcon,
} from 'lucide-react';
import { Alert, Button, ButtonLink, Empty, IconButton, Locked, StatusPill } from '../../components';
import { useAuth } from '../../auth';
import { ApiError, api, cn } from '../../lib';
import { ExportConversationButton } from '../conversation-export-button';
import {
  canResendForward, categoryTone, clarifiedBy, deliveryPresentation, escalatedBy, heldLine, isEmail, describeContent, fileLink, flagLabel, formatTime, forwardAttention, inboundEvents,
  inlineMedia, isQuietFollowUp, languageLabel, latestDelivery, messageKind, othersReasonLabel, pipelineLabel, pipelineTone, sessionPresentation,
  type ConversationThread, type InlineMedia, type PreviousConversation, type ThreadEscalation, type ThreadEvent, type ThreadMessage, type ThreadRefinement,
} from '../conversation-thread';
import { placeModelCalls, type ConversationModelCalls, type ModelCallGroup } from '../model-usage';
import { ModelUsagePanel, ModelUsageToggle } from './model-calls';
import { CorrectLabelDialog } from './label-dialog';
import { aiLabelText, canCorrect, canLabelMessages, correctionStatusLabel, labellerName } from './manual-label';
import { Avatar, ClarifiedMarker, EscalatedMarker, LabelledExamplesUsed, ManualLabelMarker, ThreadDivider } from './parts';
import { ReplyComposer, useAgentReplies } from './reply-composer';
import { AGENT_REPLY_LABEL, agentByline, agentReplyState, canActOnConversations, canTakeOver, unsettledReplies, type PendingReply } from './takeover';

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
  canAct, actorName, onRequestTakeOver, takingOver, takeOverError, linkTo,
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
  takingOver: boolean;
  takeOverError?: string | null;
}) {
  const thread = query.data?.data;
  const scroller = useRef<HTMLDivElement>(null);
  /** Whether the reader is at the newest message, so new ones keep them there. */
  const atBottom = useRef(true);
  /** Distance from the newest message, so an earlier conversation loading above moves nothing. */
  const fromBottom = useRef(0);
  const loadedId = thread?.id;
  const replies = useAgentReplies(conversationId);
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

  const back = <Link to={backTo} aria-label="Back to conversations" title="Back to conversations"
    className="grid h-8 w-8 shrink-0 place-items-center rounded-sm text-muted no-underline transition-colors duration-fast hover:bg-subtle hover:text-ink hover:no-underline focus-visible:shadow-focus focus-visible:outline-none lg:hidden">
    <ArrowLeft size={15} aria-hidden="true"/>
  </Link>;

  return <section aria-label="Conversation thread" className={cn('min-w-0 flex-1 flex-col bg-page', className)}>
    <header className="flex h-14 flex-none items-center gap-2.5 border-b border-hairline bg-card px-4">
      {back}
      {thread ? <>
        <Avatar name={thread.contact.display_name}/>
        <div className="min-w-0 flex-1">
          <h2 className="m-0 truncate text-h4 text-ink">{thread.contact.display_name ?? 'Unknown contact'}</h2>
          <div className="truncate text-small text-muted tabular-nums">
            {isEmail(thread.channel) && 'Email · '}{thread.contact.external_id ?? 'No number'} · {thread.meta.total_messages} {thread.meta.total_messages === 1 ? 'message' : 'messages'}
          </div>
        </div>
        <StatusPill tone={sessionPresentation(thread.status).tone} dot className="hidden sm:inline-flex">{sessionPresentation(thread.status).label}</StatusPill>
        {takeOverAvailable && <Button variant="advance" size="sm" icon={Headset} disabled={takingOver} onClick={onRequestTakeOver}>
          {takingOver ? 'Taking over…' : 'Take over'}
        </Button>}
        <IconButton icon={RefreshCw} label="Refresh" variant="ghost" loading={query.isFetching} disabled={query.isFetching} onClick={() => void query.refetch()}/>
        <ExportConversationButton conversationId={thread.id} compact/>
        <IconButton icon={PanelRight} label={detailsOpen ? 'Hide details' : 'Show details'} variant="ghost" className="xl:hidden"
          aria-expanded={detailsOpen} aria-controls="conversation-context" onClick={onToggleDetails}/>
      </> : <div className="min-w-0 flex-1 text-h4 text-muted">{query.isPending ? 'Loading conversation…' : 'Conversation'}</div>}
    </header>

    <div ref={scroller} className="scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-5 sm:px-6"
      onScroll={(event) => {
        const element = event.currentTarget;
        fromBottom.current = Math.max(0, element.scrollHeight - element.scrollTop - element.clientHeight);
        atBottom.current = fromBottom.current < 80;
      }}>
      {closeError && <Alert tone="critical" title="Could not close this session">{closeError}</Alert>}
      {takeOverError && <Alert tone="critical" title="Could not take over this conversation">{takeOverError}</Alert>}
      {query.isPending ? <LoadingState/>
        : query.isError ? <ErrorState error={query.error} retrying={query.isFetching} onRetry={() => void query.refetch()} backTo={backTo}/>
        : thread && <>
            {thread.previous && <>
              <EarlierConversation key={thread.previous.id} previous={thread.previous} linkTo={linkTo} onGrow={keepPlace} initiallyOpen/>
              <ConversationDivider><span className="font-medium text-ink">This conversation</span> · started {formatTime(thread.started_at)}</ConversationDivider>
            </>}
            <Messages thread={thread} conversationId={conversationId} pending={pending} modelCalls={modelCalls}
              canRetry={canAct && thread.status === 'TAKEN_OVER'} retrying={replies.retrying}
              onRetry={(clientMessageId, text) => void replies.retry(clientMessageId, text)}/>
          </>}
    </div>

    {thread && <StatusBanner thread={thread}/>}
    {thread?.status === 'TAKEN_OVER' && (canAct
      ? <ReplyComposer key={thread.id} email={isEmail(thread.channel)} lastCustomerMessageAt={thread.last_customer_message_at} author={actorName} onSend={replies.send}/>
      : <div className="flex-none border-t border-hairline bg-card px-4 py-3">
          <Locked>Your role can read this conversation only. An admin in any other role can reply to the customer or close the session.</Locked>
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
      <Button variant="outline" size="sm" icon={ChevronUp} onClick={() => setOpen(true)}>Show the conversation of {formatTime(previous.started_at)}</Button>
    </div>;
  }
  return <>
    {thread?.previous && <EarlierConversation key={thread.previous.id} previous={thread.previous} linkTo={linkTo} onGrow={onGrow}/>}
    <ConversationDivider>
      <span className="font-medium text-ink">Earlier conversation</span> · {formatTime(previous.started_at)}
      {previous.category && <> · {previous.category}</>} · {sessionPresentation(previous.status).label} · <Link to={linkTo(previous.id)}>Open</Link>
    </ConversationDivider>
    {query.isPending ? <p role="status" className="m-0 text-center text-small text-muted">Loading the earlier conversation…</p>
      : query.isError ? <Alert tone="warning" title="Earlier conversation not loaded"
          action={<Button variant="outline" size="sm" icon={RefreshCw} disabled={query.isFetching} onClick={() => void query.refetch()}>Try again</Button>}>{query.error.message}</Alert>
      : thread && <Messages thread={thread} conversationId={thread.id} pending={[]} canRetry={false} retrying={NO_RETRIES} onRetry={() => undefined}/>}
  </>;
}

function LoadingState() {
  return <div role="status" aria-live="polite" className="flex flex-col gap-4">
    <span className="sr-only">Loading conversation…</span>
    <div aria-hidden="true" className="flex animate-pulse flex-col gap-4">
      <div className="h-14 w-2/3 rounded-lg bg-subtle"/>
      <div className="ml-auto h-16 w-2/3 rounded-lg bg-subtle"/>
      <div className="mx-auto h-6 w-56 rounded-pill bg-subtle"/>
      <div className="h-10 w-1/2 rounded-lg bg-subtle"/>
    </div>
  </div>;
}

function ErrorState({ error, retrying, onRetry, backTo }: { error: Error; retrying: boolean; onRetry(): void; backTo: string }) {
  if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
    return <Empty icon={MessagesSquare} title="Conversation not found" body="This session does not exist, or the link is incorrect."
      action={<ButtonLink to={backTo} variant="outline" icon={ArrowLeft}>Back to conversations</ButtonLink>}/>;
  }
  return <div className="flex flex-col items-start gap-3">
    <Alert tone="critical" title="Could not load this conversation" className="w-full">{error.message}</Alert>
    <Button variant="outline" icon={RefreshCw} loading={retrying} onClick={onRetry} disabled={retrying}>Try again</Button>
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
  const customer = thread.contact.display_name ?? 'Customer';
  return <>
    {thread.meta.truncated && <Alert tone="info" title="Showing the most recent messages">
      Only the latest {thread.meta.message_limit} of {thread.meta.total_messages} messages in this session are shown.
    </Alert>}
    {thread.messages.length
      ? <ol className="m-0 flex list-none flex-col gap-4 p-0" aria-label="Messages, oldest first">
          {thread.messages.map((message) => <li key={message.id} className="flex flex-col gap-2">
            {messageKind(message) === 'agent'
              ? <AgentMessage message={message} canRetry={canRetry} retrying={Boolean(message.client_message_id && retrying.has(message.client_message_id))} onRetry={onRetry}/>
              : <ThreadItem message={message} customer={customer} conversationId={conversationId} repliedInboundIds={repliedInboundIds} modelCalls={callsByMessage.get(message.id)}
                  takenOver={thread.status === 'TAKEN_OVER'} heldByAgent={Boolean(thread.takeover)} refined={thread.refined} escalated={thread.escalated}/>}
          </li>)}
          {pending.map((reply) => <li key={reply.client_message_id} className="flex flex-col gap-2">
            <PendingAgentMessage reply={reply} canRetry={canRetry} retrying={retrying.has(reply.client_message_id)} onRetry={onRetry}/>
          </li>)}
        </ol>
      : pending.length
        ? <ol className="m-0 flex list-none flex-col gap-4 p-0" aria-label="Messages, oldest first">
            {pending.map((reply) => <li key={reply.client_message_id} className="flex flex-col gap-2">
              <PendingAgentMessage reply={reply} canRetry={canRetry} retrying={retrying.has(reply.client_message_id)} onRetry={onRetry}/>
            </li>)}
          </ol>
        : <Empty icon={MessagesSquare} title="No messages in this session" body="Messages stored for this conversation will appear here."/>}
  </>;
}

function ThreadItem({ message, customer, conversationId, repliedInboundIds, takenOver, heldByAgent, modelCalls, refined, escalated }: {
  message: ThreadMessage; customer: string; conversationId: string; repliedInboundIds: ReadonlySet<string>;
  takenOver: boolean; heldByAgent: boolean; modelCalls?: ModelCallGroup[]; refined?: ThreadRefinement | null; escalated?: ThreadEscalation | null;
}) {
  const kind = messageKind(message);
  if (kind === 'customer') return <CustomerMessage message={message} customer={customer} conversationId={conversationId} repliedInboundIds={repliedInboundIds} modelCalls={modelCalls}
    takenOver={takenOver} heldByAgent={heldByAgent} clarified={clarifiedBy(refined, message.id)} escalated={escalatedBy(escalated, message.id)}/>;
  if (kind === 'assistant') return <AssistantMessage message={message}/>;
  return <SystemMessage message={message}/>;
}

function Byline({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return <div className="flex items-center gap-1 text-caption font-medium text-muted tabular-nums">
    <Icon size={12} aria-hidden="true" className="shrink-0"/><span>{children}</span>
  </div>;
}

function CustomerMessage({ message, customer, conversationId, repliedInboundIds, takenOver, heldByAgent, modelCalls, clarified, escalated }: {
  message: ThreadMessage; customer: string; conversationId: string; repliedInboundIds: ReadonlySet<string>;
  takenOver: boolean; heldByAgent: boolean;
  /** Set on the message that clarified an OTHERS conversation: the categories it moved between. */
  clarified?: { from: string; to: string } | null;
  /** Set on the message whose turn handed an unclear conversation to the General PIC: why, in words. */
  escalated?: string | null;
  /** The model calls made for this message, when it has any. */
  modelCalls?: ModelCallGroup[];
}) {
  const events = inboundEvents(message, repliedInboundIds);
  const [usageOpen, setUsageOpen] = useState(false);
  const usageId = `model-usage-${message.id}`;
  const usage = modelCalls?.length ? {
    toggle: <ModelUsageToggle groups={modelCalls} open={usageOpen} panelId={usageId} onToggle={() => setUsageOpen(!usageOpen)}/>,
    panel: usageOpen ? <ModelUsagePanel id={usageId} groups={modelCalls}/> : null,
  } : undefined;
  // `group/message`: the model usage toggle shows while this message is hovered or holds focus.
  return <>
    <div className="group/message flex max-w-full flex-col items-start gap-1.5 self-start">
      <Byline icon={User}>{customer} · {formatTime(message.created_at)}</Byline>
      <div className="max-w-[88%] rounded-lg border border-hairline bg-card px-3 py-2.5 sm:max-w-[72%]">
        <MessageBody message={message} showMedia/>
      </div>
      <Categorization message={message} conversationId={conversationId} takenOver={takenOver} heldByAgent={heldByAgent} usage={usage} clarified={clarified} escalated={escalated}/>
    </div>
    {events.length > 0 && <ul className="m-0 flex list-none flex-col gap-1.5 p-0" aria-label="Activity for this message">
      {events.map((event) => <li key={event.key}><EventDivider event={event}/></li>)}
    </ul>}
  </>;
}

function AssistantMessage({ message }: { message: ThreadMessage }) {
  const delivery = latestDelivery(message.deliveries, ['AUTO_REPLY']);
  const state = deliveryPresentation(delivery);
  const repliedAs = typeof message.classification?.category === 'string' ? message.classification.category : null;
  // When it was tried and last acknowledged is for whoever is chasing a delivery: on the status itself.
  const trail = [
    delivery && `Attempted ${formatTime(delivery.attempted_at)}`, delivery?.last_ack_at && `last receipt ${formatTime(delivery.last_ack_at)}`, state.hint,
  ].filter(Boolean).join(' · ');
  return <div className="flex max-w-[88%] flex-col items-end gap-1.5 self-end sm:max-w-[72%]">
    <div className="max-w-full rounded-lg bg-subtle px-3 py-2.5">
      <MessageBody message={message}/>
    </div>
    <OutgoingLine icon={Bot} byline={`AI auto-reply · ${formatTime(message.created_at)}`}>
      {repliedAs && <StatusPill tone={categoryTone(repliedAs)}>{repliedAs}</StatusPill>}
      <StatusPill tone={state.tone} title={trail || undefined}>{state.label}</StatusPill>
    </OutgoingLine>
    {delivery?.error && <DeliveryError>{delivery.error}</DeliveryError>}
  </div>;
}

/** Who sent it and when, its label and what became of it, on one line under an outgoing message. */
function OutgoingLine({ icon: Icon, byline, children }: { icon: LucideIcon; byline: string; children: ReactNode }) {
  return <div className="flex flex-wrap items-center justify-end gap-1.5 text-caption text-muted tabular-nums" aria-live="polite">
    <span className="inline-flex items-center gap-1 font-medium"><Icon size={12} aria-hidden="true" className="shrink-0"/>{byline}</span>
    {children}
  </div>;
}

function DeliveryError({ children }: { children: ReactNode }) {
  return <div className="flex items-start gap-1.5 text-caption text-status-red">
    <TriangleAlert size={12} aria-hidden="true" className="mt-0.5 shrink-0"/>{children}
  </div>;
}

/**
 * A reply an admin sent from the dashboard: on the right like the AI's, but marked with their name
 * and a different surface, so nobody mistakes a person's words for the bot's.
 */
function AgentMessage({ message, canRetry, retrying, onRetry }: {
  message: ThreadMessage; canRetry: boolean; retrying: boolean; onRetry(clientMessageId: string, text: string): void;
}) {
  // Written in Gmail itself and only recorded here: this platform never had to deliver it.
  const fromMailbox = !message.client_message_id && !message.deliveries.length;
  const settled = agentReplyState(message.deliveries);
  const state = fromMailbox ? 'sent' : settled.state;
  const { delivery } = settled;
  const text = message.content.text ?? '';
  return <AgentBubble byline={`${agentByline(message.author)} · ${formatTime(message.created_at)}`} body={<MessageBody message={message}/>}
    state={state === 'failed' ? 'failed' : state === 'sending' ? 'sending' : 'sent'} label={fromMailbox ? 'Sent from Gmail' : AGENT_REPLY_LABEL[state]}
    error={delivery?.error ?? null} detail={delivery?.last_ack_at ? `Last receipt ${formatTime(delivery.last_ack_at)}` : null}
    retry={state === 'failed' && canRetry && message.client_message_id && text
      ? { busy: retrying, run: () => onRetry(message.client_message_id!, text) } : null}/>;
}

/** A reply on its way out, before the thread holds the stored message. */
function PendingAgentMessage({ reply, canRetry, retrying, onRetry }: {
  reply: PendingReply; canRetry: boolean; retrying: boolean; onRetry(clientMessageId: string, text: string): void;
}) {
  return <AgentBubble byline="You (agent) · now"
    body={<p className="m-0 whitespace-pre-wrap break-words text-body text-ink">{reply.text}</p>}
    state={reply.status} label={AGENT_REPLY_LABEL[reply.status]} error={reply.error} detail={null}
    retry={reply.status === 'failed' && canRetry ? { busy: retrying, run: () => onRetry(reply.client_message_id, reply.text) } : null}/>;
}

function AgentBubble({ byline, body, state, label, error, detail, retry }: {
  byline: string; body: ReactNode; state: 'sending' | 'sent' | 'failed'; label: string;
  error: string | null; detail: string | null; retry: { busy: boolean; run(): void } | null;
}) {
  return <div className="flex max-w-[88%] flex-col items-end gap-1.5 self-end sm:max-w-[72%]">
    <div className={cn('max-w-full rounded-lg border px-3 py-2.5', state === 'failed' ? 'border-status-red/30 bg-card' : 'border-hairline bg-tint')}>
      {body}
    </div>
    <OutgoingLine icon={Headset} byline={byline}>
      <StatusPill tone={state === 'failed' ? 'red' : state === 'sending' ? 'amber' : 'emerald'} title={detail ?? undefined}>{label}</StatusPill>
      {retry && <Button variant="outline" size="sm" icon={RefreshCw} loading={retry.busy} disabled={retry.busy} onClick={retry.run}>
        {retry.busy ? 'Retrying…' : 'Retry'}
      </Button>}
    </OutgoingLine>
    {error && <DeliveryError>{error}</DeliveryError>}
  </div>;
}

function SystemMessage({ message }: { message: ThreadMessage }) {
  const { text, attachment } = describeContent(message.content, message.message_type);
  const role = message.role ? `${message.role[0]}${message.role.slice(1).toLowerCase()}` : 'System';
  return <ThreadDivider>
    <Info size={12} aria-hidden="true" className="shrink-0"/>
    <span className="font-medium text-ink">{role} message</span><span>· {formatTime(message.created_at)}</span>
    <span className="min-w-0 basis-full whitespace-pre-wrap break-words">{text ?? attachment ?? 'No displayable content'}</span>
  </ThreadDivider>;
}

/**
 * A message's attachment and text. With `showMedia` (customer bubbles), an image or sticker with a
 * cleared link is shown as the picture itself; any other file, or a picture that fails to load,
 * keeps the attachment chip.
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
      : attachment && <AttachmentChip attachment={attachment} link={link}/>}
    {caption ? <p className="m-0 whitespace-pre-wrap break-words text-body text-ink">{caption}</p>
      : !attachment && <p className="m-0 text-body italic text-muted">No text content</p>}
    {message.content.quoted && <QuotedText text={message.content.quoted}/>}
  </div>;
}

/** The earlier mails and the signature under an email, folded: the message above is what is new. */
function QuotedText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return <div className="flex flex-col items-start gap-1.5">
    <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide quoted text' : 'Show quoted text'}</Button>
    {open && <p className="m-0 max-w-full whitespace-pre-wrap break-words border-l border-hairline pl-3 text-small text-muted">{text}</p>}
  </div>;
}

/** Type, file name and MIME type of a file, with "Open file" when the API cleared its link. */
function AttachmentChip({ attachment, link }: { attachment: string; link: string | null }) {
  return <div className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5 self-start rounded-sm border border-hairline bg-card px-2 py-1 text-caption text-muted">
    <Paperclip size={12} aria-hidden="true" className="shrink-0"/> <span className="min-w-0 break-all">{attachment}</span>
    {link
      ? <a href={link} target="_blank" rel="noopener noreferrer"
        className="inline-flex items-center gap-1 rounded-xs font-medium text-ink hover:underline focus-visible:shadow-focus focus-visible:outline-none">
        Open file <ExternalLink size={12} aria-hidden="true"/>
      </a>
      : <span>· no file link</span>}
  </div>;
}

/**
 * The customer's image (at most 280px wide, or the bubble's width, and 320px tall) or sticker
 * (120px square), opening the full file in a new tab. A muted box holds the space while it loads.
 * Keyed by its link by the caller, so the loading state starts over when the link changes.
 */
function InlineImage({ media, onError }: { media: InlineMedia; onError(): void }) {
  const image = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(false);
  // A cached image can finish before React attaches its load handler.
  useLayoutEffect(() => {
    if (image.current?.complete && image.current.naturalWidth > 0) setLoaded(true);
  }, []);
  const sticker = media.kind === 'sticker';
  return <a href={media.src} target="_blank" rel="noopener noreferrer"
    aria-label={sticker ? 'Open sticker in a new tab' : 'Open image in a new tab'}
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

/**
 * The category line under a customer message, with its full classification behind "Details" and,
 * when the message has model calls, their toggle at the end of the line and their panel under it.
 */
function Categorization({ message, conversationId, takenOver, heldByAgent, usage, clarified, escalated }: {
  message: ThreadMessage; conversationId: string;
  /** TAKEN_OVER now: forwards are paused, so a skipped one is not offered for a resend. */
  takenOver: boolean;
  /** Taken over at some point, closed or not: a skipped forward was paused on purpose. */
  heldByAgent: boolean;
  usage?: { toggle: ReactNode; panel: ReactNode };
  clarified?: { from: string; to: string } | null;
  escalated?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [labelling, setLabelling] = useState(false);
  const { user } = useAuth();
  const categorization = message.categorization;
  if (!categorization) {
    return <div className="flex w-full flex-col gap-2">
      <div className="flex items-start gap-1.5 text-caption text-muted">
        <Info size={12} aria-hidden="true" className="mt-0.5 shrink-0"/>
        <span className="min-w-0 flex-1">{message.merged_into_message_id
          ? 'Sent in a burst. Classified and forwarded together with a later message, shown under that message.'
          : 'Not classified yet. Messages wait a few seconds in case the customer sends more; the worker job may also still be pending, or it may have failed.'}</span>
        {usage?.toggle}
      </div>
      {usage?.panel}
    </div>;
  }
  const held = heldLine(categorization.held);
  const panelId = `categorization-${message.id}`;
  const manual = categorization.label_source === 'manual' ? categorization.manual_label ?? null : null;
  // A super admin corrects the label from the category itself; every other role sees the pill only.
  const canLabel = canLabelMessages(user?.role) && canCorrect(message);
  const pill = <StatusPill tone={categoryTone(categorization.category)}>{categorization.category ?? 'Unknown'}</StatusPill>;
  return <div className="flex w-full flex-col gap-2">
    <div className="flex flex-wrap items-center gap-1.5 text-caption text-muted">
      {canLabel
        ? <button type="button" onClick={() => setLabelling(true)} title="Correct label" aria-haspopup="dialog"
            aria-label={`Category ${categorization.category ?? 'unknown'}. Correct label`}
            className="inline-flex h-6 items-center gap-1 rounded-pill pr-1.5 text-caption font-medium text-muted transition-colors duration-fast hover:bg-subtle hover:text-ink focus-visible:shadow-focus focus-visible:outline-none">
            {pill}<PenLine size={12} aria-hidden="true" className="shrink-0"/>
          </button>
        : pill}
      {manual && <ManualLabelMarker manual={manual}/>}
      {clarified && <ClarifiedMarker from={clarified.from} to={clarified.to}/>}
      {escalated && <EscalatedMarker label={escalated}/>}
      {categorization.label_source === 'conversation' && <span title="The category was taken from the conversation this message belongs to, not read from the message itself">Label from conversation</span>}
      {/* A forward that reached nobody says so itself, further along the line. */}
      {(categorization.pic_name || !canResendForward(categorization.forward_status)) && <span>{categorization.pic_name ? `PIC ${categorization.pic_name}` : 'No PIC recorded'}</span>}
      {categorization.needs_manual_review && <StatusPill tone="amber">Needs review</StatusPill>}
      {categorization.is_complaint && <StatusPill tone="amber">Complaint</StatusPill>}
      {/* Labels sit next to the category rather than inside Details: their whole purpose is to be
          seen without anyone opening the message first. */}
      {(categorization.flags ?? []).map((flag) => <StatusPill key={flag} tone="red">{flagLabel(flag)}</StatusPill>)}
      {takenOver && categorization.forward_status === 'SKIPPED'
        ? <span title="Not answered and not forwarded: this conversation is taken over.">Held for the agent</span>
        : !categorization.held?.forward_to && canResendForward(categorization.forward_status) && <ForwardAttention message={message} conversationId={conversationId} heldByAgent={heldByAgent}
            canResend={canActOnConversations(user?.role)}/>}
      <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}
        className="inline-flex h-6 items-center gap-1 rounded-xs px-1.5 text-caption font-medium text-muted transition-colors duration-fast hover:bg-subtle hover:text-ink focus-visible:shadow-focus focus-visible:outline-none">
        <ChevronRight size={12} aria-hidden="true" className={cn('transition-transform duration-fast', open && 'rotate-90')}/>{open ? 'Hide details' : 'Details'}
      </button>
      {usage?.toggle}
    </div>
    {held && <div className="flex items-start gap-1.5 text-caption text-muted">
      <Info size={12} aria-hidden="true" className="mt-0.5 shrink-0"/><span className="min-w-0">{held}</span>
    </div>}
    {usage?.panel}
    <div id={panelId} hidden={!open} className="rounded-md border border-hairline bg-card p-3">
      <dl className="m-0 grid gap-x-6 gap-y-2.5 text-small sm:grid-cols-2">
        <Detail label="Category">{categorization.category ?? '—'}{categorization.product_category ? ` · ${categorization.product_category}` : ''}</Detail>
        <Detail label="Label source">{manual ? `Manual · ${labellerName(manual)}, ${formatTime(manual.labelled_at)}`
          : categorization.label_source === 'conversation' ? 'From the conversation' : 'Classifier'}</Detail>
        {manual && <Detail label="AI label">{aiLabelText(manual)} · {manual.ai.confidence} confidence{manual.ai.label_source === 'conversation' ? ' · from the conversation' : ''}</Detail>}
        {manual && <Detail label="Correction">{correctionStatusLabel(manual.status)}</Detail>}
        {manual?.note && <Detail label="Correction note" wide>{manual.note}</Detail>}
        <Detail label="Confidence"><span className="capitalize">{categorization.confidence ?? '—'}</span></Detail>
        <Detail label="Language">{languageLabel(categorization.language)}</Detail>
        <Detail label="CV signal">{categorization.has_cv ? 'CV detected' : 'No CV'}</Detail>
        <Detail label="Manual review">{categorization.needs_manual_review ? 'Required' : 'Not required'}</Detail>
        <Detail label="Destination PIC">{categorization.pic_name ? `${categorization.pic_name}${categorization.pic_category ? ` · ${categorization.pic_category}` : ''}` : 'None recorded'}</Detail>
        <Detail label="Auto-reply"><StatusPill tone={pipelineTone(categorization.auto_reply_status)}>{pipelineLabel(categorization.auto_reply_status)}</StatusPill></Detail>
        <Detail label="Forward"><StatusPill tone={pipelineTone(categorization.forward_status)}>{pipelineLabel(categorization.forward_status)}</StatusPill></Detail>
        {categorization.held?.reply && <Detail label="Reply that was not sent" wide><span className="whitespace-pre-wrap">{categorization.held.reply}</span></Detail>}
        {!categorization.held?.forward_to && canResendForward(categorization.forward_status) && <Detail label="Why it was not forwarded" wide>
          {forwardAttention(categorization.forward_status, isQuietFollowUp(categorization), heldByAgent)}
        </Detail>}
        <Detail label="Classified">{formatTime(categorization.classified_at)}</Detail>
        <Detail label="Auto-replied">{formatTime(categorization.auto_replied_at)}</Detail>
        <Detail label="Forwarded">{formatTime(categorization.forwarded_at)}</Detail>
        {categorization.routing_key && categorization.routing_key !== categorization.category && <Detail label="Routing key"><span className="font-mono text-[12px] font-medium">{categorization.routing_key}</span></Detail>}
        {categorization.others_reason && <Detail label="Why OTHERS" wide>{othersReasonLabel(categorization.others_reason)}</Detail>}
        <Detail label="Summary" wide>{categorization.summary || 'No summary'}</Detail>
        {(categorization.labelled_examples?.length ?? 0) > 0 && <Detail label="Labelled examples" wide>
          <LabelledExamplesUsed examples={categorization.labelled_examples!} linked={canLabelMessages(user?.role)}/>
        </Detail>}
      </dl>
    </div>
    {labelling && <CorrectLabelDialog conversationId={conversationId} message={message} onClose={() => setLabelling(false)}/>}
  </div>;
}

function Detail({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <div className={cn('min-w-0', wide && 'sm:col-span-2')}>
    <dt className="text-label text-muted">{label}</dt>
    <dd className="m-0 mt-0.5 break-words text-ink tabular-nums">{children}</dd>
  </div>;
}

/**
 * A forward that reached nobody, on the label's own line rather than inside Details: it is the one
 * thing in the thread that needs a person. Its full explanation is there as well. The resend rebuilds the forward from what was stored, so it is
 * safe to press after assigning a PIC or once the gateway recovers. Resending is for every role
 * but VIEWER, like taking over (the API enforces it, 2026-11-19); a VIEWER still sees the notice.
 */
function ForwardAttention({ message, conversationId, heldByAgent, canResend }: {
  message: ThreadMessage; conversationId: string; heldByAgent: boolean; canResend: boolean;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ tone: 'success' | 'critical'; text: string } | null>(null);
  const status = message.categorization?.forward_status;
  // Held back on purpose, either after the PIC's contact or by the OTHERS forwarding switches.
  const quiet = isQuietFollowUp(message.categorization) || status === 'WITHHELD' || (heldByAgent && status === 'SKIPPED');

  const resend = async () => {
    setBusy(true); setOutcome(null);
    try {
      const result = await api<{ data: { forward_status: string; pic_name: string | null; error: string | null } }>(
        `/channels/conversations/${conversationId}/messages/${message.id}/resend-forward`, { method: 'POST' },
      );
      setOutcome(result.data.forward_status === 'SENT'
        ? { tone: 'success', text: `Forwarded to ${result.data.pic_name ?? 'PIC'}.` }
        : { tone: 'critical', text: result.data.error ?? `Still ${result.data.forward_status}.` });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] }),
        queryClient.invalidateQueries({ queryKey: ['conversations'] }),
      ]);
    } catch (cause) {
      setOutcome({ tone: 'critical', text: cause instanceof Error ? cause.message : String(cause) });
    } finally { setBusy(false); }
  };

  // Held back on purpose reads as information; a forward that failed says why underneath the line.
  const why = forwardAttention(status, quiet, heldByAgent);
  const broken = status === 'FAILED' || status === 'UNROUTED';
  return <>
    <StatusPill tone={quiet ? 'neutral' : 'red'} title={why ?? undefined}>{quiet ? 'Held back' : 'Not forwarded'}</StatusPill>
    {canResend && <button type="button" disabled={busy} onClick={() => void resend()} title={why ?? undefined}
      className="inline-flex h-6 items-center gap-1 rounded-xs px-1.5 text-caption font-medium text-muted transition-colors duration-fast hover:bg-subtle hover:text-ink focus-visible:shadow-focus focus-visible:outline-none disabled:cursor-not-allowed">
      <RefreshCw size={12} aria-hidden="true" className="shrink-0"/>{busy ? 'Resending…' : 'Resend forward'}
    </button>}
    {broken && !outcome && <span className="order-last basis-full text-status-red">{why}</span>}
    {outcome && <span role="status" className={cn('order-last basis-full', outcome.tone === 'success' ? 'text-status-emerald' : 'text-status-red')}>{outcome.text}</span>}
  </>;
}

/** A delivery hanging off a customer message (PIC forward, contact card, auto-reply attempt). */
function EventDivider({ event }: { event: ThreadEvent }) {
  const state = event.delivery ? deliveryPresentation(event.delivery) : null;
  return <>
    <ThreadDivider title={event.detail ?? undefined}>
      <Forward size={12} aria-hidden="true" className="shrink-0"/>
      <span className="font-medium text-ink">{event.title}</span>
      {event.at && <span>· {formatTime(event.at)}</span>}
      {state ? <StatusPill tone={state.tone}>{state.label}</StatusPill>
        : event.status && <StatusPill tone={pipelineTone(event.status)}>{pipelineLabel(event.status)}</StatusPill>}
    </ThreadDivider>
    {event.delivery?.error && <div className="mt-1 flex justify-center"><DeliveryError>{event.delivery.error}</DeliveryError></div>}
  </>;
}

function takeoverName(thread: BannerThread): string {
  return thread.takeover?.by_name || thread.takeover?.by_email || 'an admin';
}

/** What the status banner reads. The Playground simulation shows the same banner over its own state. */
export type BannerThread = Pick<ConversationThread, 'status' | 'matter' | 'quiet_until' | 'takeover'> & { intake?: { category?: string } | null };

/** Who has the conversation now, read-only. The words come from the session's own state. */
export function sessionBanner(thread: BannerThread): { icon: LucideIcon; title: string; body: string } {
  const pic = thread.matter?.pic_name;
  switch (thread.status) {
    case 'AI_ACTIVE': return {
      icon: Bot, title: 'The AI is handling this conversation',
      body: 'Each new message is classified, then answered and forwarded as Category routing sets for its category.',
    };
    case 'INTAKE': return {
      icon: ClipboardList, title: `Collecting details for ${thread.intake?.category ?? 'SALES'}`,
      body: 'The assistant is asking this category’s questions. Nothing is forwarded to a PIC until they end.',
    };
    case 'HANDED_OVER': return {
      icon: UserCheck, title: pic ? `${pic} has this enquiry` : 'A PIC has this enquiry',
      body: 'Follow-ups about the same matter are passed on without a reply, labelled with this conversation’s category. A message about something else starts a new conversation.',
    };
    case 'CONTACT_SENT': return {
      icon: Contact, title: `The customer was given ${pic ? `${pic}’s` : 'the PIC’s'} contact`,
      body: `Until ${thread.quiet_until ? formatTime(thread.quiet_until) : 'the quiet window ends'}, what they add about the same matter is filed as ${thread.matter?.category ?? 'its category'}, without a reply or a forward. A complaint or a warning is answered, forwarded to the same PIC and raised in Overview. A different subject starts a new conversation. Each message restarts the window.`,
    };
    case 'TAKEN_OVER': return {
      icon: Headset, title: `Taken over by ${takeoverName(thread)} · ${formatTime(thread.takeover?.at)}`,
      body: 'The bot does not reply and nothing is forwarded to a PIC until this session closes. It closes by itself some time after the last staff message (Settings, Conversation windows); customer messages nobody answered are then forwarded to the PIC.',
    };
    case 'CLOSED': return {
      icon: CircleCheck, title: 'Session closed',
      body: thread.takeover
        ? `Taken over by ${takeoverName(thread)} on ${formatTime(thread.takeover.at)}. The customer’s next message starts a new conversation that the bot handles. This history is kept.`
        : 'The customer’s next message starts a new conversation. This history is kept.',
    };
    default: return { icon: Info, title: sessionPresentation(thread.status).label, body: '' };
  }
}

function StatusBanner({ thread }: { thread: ConversationThread }) {
  const { icon: Icon, title, body } = sessionBanner(thread);
  return <div role="note" aria-label="Session status" className="flex flex-none items-start gap-3 border-t border-hairline bg-card px-4 py-3">
    <Icon size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-muted"/>
    <div className="min-w-0 flex-1">
      <div className="text-body font-medium text-ink">{title}</div>
      {body && <div className="text-small text-muted">{body}</div>}
    </div>
  </div>;
}
