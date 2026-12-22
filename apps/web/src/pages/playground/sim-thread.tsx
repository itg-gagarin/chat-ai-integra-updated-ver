import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import {
  ArrowLeft, Bot, ChevronRight, Clock, FlaskConical, Forward, Headset, Info, MessagesSquare, PanelRight, Play, SendHorizontal, User, type LucideIcon,
} from 'lucide-react';
import { Alert, Button, Empty, IconButton, StatusPill, Textarea, categoryTone, formatDateTime } from '../../components';
import { cn } from '../../lib';
import { clarifiedBy, escalatedBy, flagLabel, sessionPresentation } from '../conversation-thread';
import { sessionBanner } from '../inbox/thread-pane';
import { useAuth } from '../../auth';
import { canLabelMessages } from '../inbox/manual-label';
import { Avatar, ClarifiedMarker, EscalatedMarker, LabelledExamplesUsed } from '../inbox/parts';
import { REPLY_MAX_LENGTH, canTakeOver, composerKeyAction, replyProblem } from '../inbox/takeover';
import { MODE_LABEL, SIMULATION_NOTICE, eventLabel, reasonLabel, wouldLabel } from './sim-labels';
import {
  offsetLabel, secondsLeft, sortedMessages, threadStamps, type ContactEntry, type PendingBurst, type SimConversation, type SimMessage, quietUntilOf,
} from './sim-store';

/**
 * Ready-made customer messages. A chip only fills the box; sending is still a deliberate press, so
 * a chip pressed mid-conversation never adds a bubble nobody meant to send.
 */
const SAMPLES: ReadonlyArray<readonly [label: string, text: string]> = [
  ['Door order', 'Butuh 120 unit pintu kamar hotel lengkap dengan kusen, bisa dibantu?'],
  ['Internship', 'Permisi, apakah ada lowongan magang?'],
  ['Vendor offer', 'Kami menawarkan kayu sengon log 200 m³ per bulan.'],
  ['Container', 'Do you handle export container shipment to Rotterdam?'],
  ['Greeting', 'halo'],
  ['Thanks', 'baik pak, terima kasih'],
];

/**
 * The centre pane: the selected simulated conversation, oldest first, laid out like the inbox
 * thread (customer on the left, the assistant and agents on the right, events as small centred
 * lines), with the session banner the inbox shows, then the composers. The customer composer types
 * as the contact; which conversation the message joins is the server's decision.
 */
export function SimThread({
  entry, conversation, clock, quietHours, pending, outbox, busy, error, onBack, detailsOpen, onToggleDetails,
  onSend, onReply, onProcessNow, onRequestTakeOver, onSelectConversation, className,
}: {
  entry: ContactEntry;
  conversation: SimConversation | undefined;
  /** The contact's simulated time, epoch ms. */
  clock: number;
  quietHours: number;
  pending: PendingBurst[];
  /** Messages typed while another step for this contact was still running. */
  outbox: string[];
  busy: string | null;
  error: string | null;
  onBack(): void;
  detailsOpen: boolean;
  onToggleDetails(): void;
  onSend(text: string): void;
  onReply(text: string): Promise<boolean>;
  onProcessNow(): void;
  onRequestTakeOver(): void;
  onSelectConversation(id: string): void;
  className?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const messages = conversation ? sortedMessages(conversation) : [];
  const stamps = conversation ? threadStamps(conversation, messages) : new Map<string, string>();
  const shown = messages.length + outbox.length;
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [shown, conversation?.id, busy]);

  const status = conversation ? sessionPresentation(conversation.status) : null;
  const waiting = pending.reduce((total, burst) => total + burst.waiting, 0);
  const firstDue = pending[0];
  const quietUntil = conversation ? quietUntilOf(conversation, quietHours) : null;

  return <section aria-label="Simulated conversation" className={cn('min-w-0 flex-1 flex-col bg-page', className)}>
    <header className="flex h-14 flex-none items-center gap-2.5 border-b border-hairline bg-card px-4">
      <IconButton icon={ArrowLeft} label="Back to contacts" variant="ghost" className="lg:hidden" onClick={onBack}/>
      <Avatar name={entry.contact.name}/>
      <div className="min-w-0 flex-1">
        <h2 className="m-0 truncate text-h4 text-ink">{entry.contact.name}</h2>
        <div className="truncate text-small text-muted tabular-nums" title="The contact's simulated clock">
          {entry.contact.number} · <Clock size={12} aria-hidden="true" className="inline align-[-1px]"/> {formatDateTime(clock)}
          {offsetLabel(entry.offset_ms) && ` (${offsetLabel(entry.offset_ms)})`}
        </div>
      </div>
      {status && <StatusPill tone={status.tone} dot className="hidden sm:inline-flex">{status.label}</StatusPill>}
      {conversation && canTakeOver(conversation.status) &&
        <Button variant="outline" size="sm" icon={Headset} disabled={Boolean(busy)} onClick={onRequestTakeOver}>Take over</Button>}
      <IconButton icon={PanelRight} label={detailsOpen ? 'Hide details' : 'Show details'} variant="ghost" className="xl:hidden"
        aria-expanded={detailsOpen} aria-controls="simulation-context" onClick={onToggleDetails}/>
    </header>

    <div ref={scroller} aria-live="polite" className="scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-5 sm:px-6">
      <div className="mx-auto flex max-w-xl items-center gap-1.5 rounded-pill bg-subtle px-2.5 py-1 text-caption font-medium text-muted">
        <FlaskConical size={12} aria-hidden="true"/>{SIMULATION_NOTICE}
      </div>
      {error && <Alert tone="critical" title="The simulation could not continue">{error}</Alert>}
      {!conversation && !outbox.length
        ? <Empty icon={MessagesSquare} title="No conversation yet"
            body="Type as this customer below. The first message opens a conversation, exactly as a WhatsApp message would."/>
        : <ol className="m-0 flex list-none flex-col gap-4 p-0" aria-label="Messages, oldest first">
            {messages.map((message) => <li key={message.id} className="flex flex-col gap-2">
              <SimItem message={message} stamp={stamps.get(message.id) ?? formatDateTime(message.at)} customer={entry.contact.name} clock={clock} pending={pending}
                clarified={clarifiedBy(conversation?.refined, message.id)} escalated={escalatedBy(conversation?.escalated, message.id)}
                onSelectConversation={onSelectConversation}/>
            </li>)}
            {outbox.map((text, index) => <li key={`outbox-${index}`} className="flex flex-col gap-2">
              <Bubble side="start" icon={User} byline={`${entry.contact.name} · queued`}>
                <p className="m-0 whitespace-pre-wrap break-words text-body text-ink">{text}</p>
              </Bubble>
            </li>)}
          </ol>}
      {busy && <div className="flex justify-end">
        <span role="status" className="rounded-pill bg-subtle px-2.5 py-1 text-caption font-medium text-muted">{busy}</span>
      </div>}
    </div>

    {conversation && <Banner conversation={conversation} quietUntil={quietUntil}/>}

    {firstDue && <div className="flex flex-none flex-wrap items-center gap-2 border-t border-hairline bg-card px-4 py-2.5" aria-live="polite">
      <Clock size={14} aria-hidden="true" className="shrink-0 text-muted"/>
      <span className="min-w-0 flex-1 text-small text-ink tabular-nums">
        {busy ? `${waiting} ${waiting === 1 ? 'message waits' : 'messages wait'} for the current step…`
          : `Waiting ${secondsLeft(firstDue, clock)} s to merge ${waiting} ${waiting === 1 ? 'message' : 'messages'}…`}
      </span>
      <Button variant="outline" size="sm" icon={Play} disabled={Boolean(busy)} onClick={onProcessNow}>Process now</Button>
    </div>}

    {conversation?.status === 'TAKEN_OVER' && <AgentComposer key={conversation.id} onReply={onReply} disabled={Boolean(busy)}/>}
    <CustomerComposer key={entry.contact.id} name={entry.contact.name} onSend={onSend}/>
  </section>;
}

function Bubble({ side, icon, byline, tone = 'card', children, footer }: {
  side: 'start' | 'end'; icon: LucideIcon; byline: string; tone?: 'card' | 'subtle' | 'tint'; children: ReactNode; footer?: ReactNode;
}) {
  const Icon = icon;
  return <div className={cn('flex max-w-[88%] flex-col gap-1.5 sm:max-w-[72%]', side === 'start' ? 'items-start self-start' : 'items-end self-end')}>
    <div className={cn('flex items-center gap-1 text-caption font-medium text-muted tabular-nums', side === 'end' && 'justify-end')}>
      <Icon size={12} aria-hidden="true" className="shrink-0"/><span>{byline}</span>
    </div>
    <div className={cn('max-w-full rounded-lg px-3 py-2.5',
      tone === 'card' && 'border border-hairline bg-card', tone === 'subtle' && 'bg-subtle', tone === 'tint' && 'border border-hairline bg-tint')}>
      {children}
    </div>
    {footer}
  </div>;
}

function Text({ children }: { children: string }) {
  return <p className="m-0 whitespace-pre-wrap break-words text-body text-ink">{children}</p>;
}

function SimItem({ message, stamp, customer, clock, pending, clarified, escalated, onSelectConversation }: {
  message: SimMessage; stamp: string; customer: string; clock: number; pending: PendingBurst[];
  /** Set on the message that clarified an OTHERS conversation. */
  clarified: { from: string; to: string } | null;
  /** Set on the message whose turn handed an unclear conversation to the General PIC: why, in words. */
  escalated: string | null;
  onSelectConversation(id: string): void;
}) {
  switch (message.kind) {
    case 'customer': return <CustomerMessage message={message} stamp={stamp} customer={customer} clock={clock} pending={pending} clarified={clarified} escalated={escalated}/>;
    case 'assistant': return <Bubble side="end" icon={Bot} tone="subtle" byline={`AI auto-reply · ${stamp}`}
      footer={<StatusPill tone="emerald">Would send</StatusPill>}><Text>{message.text}</Text></Bubble>;
    case 'handover_line': return <Bubble side="end" icon={Bot} tone="subtle" byline={`Handover line from the sweeper · ${stamp}`}
      footer={<StatusPill tone="emerald">Would send</StatusPill>}><Text>{message.text}</Text></Bubble>;
    case 'agent': return <Bubble side="end" icon={Headset} tone="tint" byline={`${message.author ?? 'Agent'} (agent) · ${stamp}`}
      footer={<StatusPill tone="neutral">Recorded, not sent</StatusPill>}><Text>{message.text}</Text></Bubble>;
    case 'event': return message.event ? <div className="mx-auto flex max-w-xl items-start gap-1.5 rounded-md bg-subtle px-2.5 py-1.5 text-caption text-muted">
      <Info size={12} aria-hidden="true" className="mt-0.5 shrink-0"/>
      <div className="min-w-0">
        <span className="tabular-nums">{stamp}</span> · <span className="text-ink">{eventLabel(message.event)}</span>
        {message.event.conversation_id && (message.event.code === 'moved_out' || message.event.code === 'moved_in') &&
          <button type="button" onClick={() => onSelectConversation(message.event!.conversation_id!)}
            className="ml-1.5 rounded-xs font-medium text-ink underline focus-visible:shadow-focus focus-visible:outline-none">
            {message.event.code === 'moved_out' ? 'Open the new conversation' : 'Open the earlier one'}
          </button>}
      </div>
    </div> : null;
    default: return null;
  }
}

function CustomerMessage({ message, stamp, customer, clock, pending, clarified, escalated }: {
  message: SimMessage; stamp: string; customer: string; clock: number; pending: PendingBurst[]; clarified: { from: string; to: string } | null;
  escalated: string | null;
}) {
  const [open, setOpen] = useState(false);
  const { user } = useAuth();
  const result = message.result;
  const burst = pending.find((entry) => entry.anchor_id === message.id);
  let note: ReactNode = null;
  if (!message.processed_in) {
    note = <span>{burst ? `Waiting ${secondsLeft(burst, clock)} s to merge…` : 'Waiting to merge with the next message…'}</span>;
  } else if (message.processed_in !== message.id) {
    note = <span>Merged with a later message and processed with it.</span>;
  }
  const panelId = `sim-result-${message.id}`;
  return <>
    <Bubble side="start" icon={User} byline={`${customer} · ${stamp}`}><Text>{message.text}</Text></Bubble>
    {note && <div className="flex items-start gap-1.5 text-caption text-muted"><Info size={12} aria-hidden="true" className="mt-0.5 shrink-0"/>{note}</div>}
    {result && <div className="flex w-full flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5 text-caption text-muted">
        <StatusPill tone={categoryTone(result.category)}>{result.category}</StatusPill>
        <span>{MODE_LABEL[result.mode]}</span>
        {clarified && <ClarifiedMarker from={clarified.from} to={clarified.to}/>}
        {escalated && <EscalatedMarker label={escalated}/>}
        {result.merged > 1 && <span>· {result.merged} messages merged</span>}
        {result.label_source === 'conversation' && <span>· label from the conversation</span>}
        {result.needs_manual_review && <StatusPill tone="amber">Needs review</StatusPill>}
        {result.is_complaint && <StatusPill tone="amber">Complaint</StatusPill>}
        {result.flags.map((flag) => <StatusPill key={flag} tone="red">{flagLabel(flag)}</StatusPill>)}
        {result.new_matter && <StatusPill tone="commit">New matter</StatusPill>}
        <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}
          className="inline-flex h-6 items-center gap-1 rounded-xs px-1.5 text-caption font-medium text-muted transition-colors duration-fast hover:bg-subtle hover:text-ink focus-visible:shadow-focus focus-visible:outline-none">
          <ChevronRight size={12} aria-hidden="true" className={cn('transition-transform duration-fast', open && 'rotate-90')}/>{open ? 'Hide details' : 'Details'}
        </button>
      </div>
      <ForwardChip result={result}/>
      <div id={panelId} hidden={!open} className="rounded-md border border-hairline bg-card p-3">
        <dl className="m-0 grid gap-x-6 gap-y-2.5 text-small sm:grid-cols-2">
          <Detail label="Confidence"><span className="capitalize">{result.confidence}</span></Detail>
          <Detail label="Routing key"><span className="font-mono text-[12px] font-medium">{result.routing_key}</span></Detail>
          {result.alert && <Detail label="Alert">Would be raised in Overview · {reasonLabel(result.alert)}</Detail>}
          <Detail label="Auto-reply">{wouldLabel(result.auto_reply.status, 'reply').label}{reasonLabel(result.auto_reply.reason) ? ` · ${reasonLabel(result.auto_reply.reason)}` : ''}</Detail>
          <Detail label="Conversation after">{result.session_state.replace(/_/g, ' ')}</Detail>
          {result.model && <Detail label="Model">{result.model}</Detail>}
          {result.latency_ms != null && <Detail label="Latency"><span className="tabular-nums">{result.latency_ms} ms</span></Detail>}
          <Detail label="Summary" wide>{result.summary || 'No summary'}</Detail>
          {result.forward.summary && <Detail label="Forward summary" wide><span className="whitespace-pre-wrap">{result.forward.summary}</span></Detail>}
          {(result.labelled_examples?.length ?? 0) > 0 && <Detail label="Labelled examples" wide>
            <LabelledExamplesUsed examples={result.labelled_examples!} linked={canLabelMessages(user?.role)}/>
          </Detail>}
        </dl>
      </div>
    </div>}
  </>;
}

function ForwardChip({ result }: { result: NonNullable<SimMessage['result']> }) {
  const state = wouldLabel(result.forward.status, 'forward');
  const title = result.forward.status === 'SENT'
    ? `Forward to ${result.forward.pic_name ?? 'the PIC'}${result.forward.pic_email ? ` (${result.forward.pic_email})` : ''} by email`
    : result.forward.status === 'WITHHELD' ? 'Kept on the dashboard, not forwarded'
    : result.forward.status === 'UNROUTED' ? 'No PIC with an email address on this desk'
    : `Not forwarded${reasonLabel(result.forward.reason) ? `: ${reasonLabel(result.forward.reason)}` : ''}`;
  return <div className="flex flex-col items-center">
    <div className="inline-flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-pill bg-subtle py-1 pl-2.5 pr-1.5 text-caption font-medium text-muted">
      <Forward size={12} aria-hidden="true" className="shrink-0"/><span className="text-ink">{title}</span>
      <StatusPill tone={state.tone}>{state.label}</StatusPill>
    </div>
  </div>;
}

function Detail({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <div className={cn('min-w-0', wide && 'sm:col-span-2')}>
    <dt className="text-label text-muted">{label}</dt>
    <dd className="m-0 mt-0.5 break-words text-ink">{children}</dd>
  </div>;
}

function Banner({ conversation, quietUntil }: { conversation: SimConversation; quietUntil: string | null }) {
  const { icon: Icon, title, body } = sessionBanner({
    status: conversation.status, matter: conversation.matter, quiet_until: quietUntil,
    takeover: conversation.takeover,
  });
  return <div role="note" aria-label="Session status" className="flex flex-none items-start gap-3 border-t border-hairline bg-card px-4 py-3">
    <Icon size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-muted"/>
    <div className="min-w-0 flex-1">
      <div className="text-body font-medium text-ink">{title}</div>
      {body && <div className="text-small text-muted">{body}</div>}
    </div>
  </div>;
}

/** Types as the simulated customer. Enter sends, Shift+Enter adds a line. */
function CustomerComposer({ name, onSend }: { name: string; onSend(text: string): void }) {
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const length = text.trim().length;
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!length || length > REPLY_MAX_LENGTH) return;
    onSend(text.trim());
    setText('');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composerKeyAction({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing }) !== 'send') return;
    event.preventDefault();
    submit();
  };
  return <form onSubmit={submit} aria-label={`Message as ${name}`} className="flex flex-none flex-col gap-2 border-t border-hairline bg-card px-4 py-3">
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Sample messages">
      {SAMPLES.map(([label, sample]) => <button key={label} type="button" onClick={() => { setText(sample); box.current?.focus(); }}
        className="inline-flex h-6 items-center rounded-pill border border-hairline bg-card px-2.5 text-small font-medium leading-none text-ink transition-colors duration-fast hover:bg-subtle focus-visible:shadow-focus focus-visible:outline-none">
        {label}
      </button>)}
    </div>
    <div className="flex items-end gap-2">
      <Textarea ref={box} rows={1} value={text} aria-label={`Message as ${name}`} className="max-h-40 min-h-9 resize-none"
        placeholder={`Type as ${name}`} onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown}
        error={length > REPLY_MAX_LENGTH ? `Messages are limited to ${REPLY_MAX_LENGTH.toLocaleString()} characters.` : undefined}/>
      <Button type="submit" variant="advance" size="lg" icon={SendHorizontal} disabled={!length || length > REPLY_MAX_LENGTH}>Send</Button>
    </div>
    <div className="text-caption text-muted">Arrives as a WhatsApp message from {name}. Enter sends, Shift+Enter adds a line.</div>
  </form>;
}

/** The admin's reply while the simulated conversation is taken over. Recorded only. */
function AgentComposer({ onReply, disabled }: { onReply(text: string): Promise<boolean>; disabled: boolean }) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const invalid = replyProblem(text);
    if (invalid) { setProblem(invalid); return; }
    setProblem(null);
    const draft = text;
    setText('');
    if (!await onReply(draft.trim())) setText(draft);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composerKeyAction({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing }) !== 'send') return;
    event.preventDefault();
    void submit();
  };
  return <form onSubmit={(event) => void submit(event)} aria-label="Reply as the agent" className="flex flex-none flex-col gap-2 border-t border-hairline bg-card px-4 py-3">
    {problem && <Alert tone="critical" title="Reply not recorded">{problem}</Alert>}
    <Textarea value={text} rows={2} aria-label="Agent reply" placeholder="Reply as the agent. Recorded in the simulation only."
      onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown} className="max-h-48 min-h-[60px]"/>
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 flex-1 text-caption text-muted">You hold this conversation. The reply is recorded here and never sent.</span>
      <Button type="submit" variant="outline" size="sm" icon={Headset} disabled={disabled || !text.trim()}>Record reply</Button>
    </div>
  </form>;
}
