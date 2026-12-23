import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import {
  ArrowLeft, ChevronRight, Clock, FlaskConical, Forward, Headset, Info, MessagesSquare, PanelRight, TriangleAlert, Play, SendHorizontal,
} from 'lucide-react';
import { Avatar, Alert, Button, Empty, IconButton, StatusPill, Textarea, categoryTone, formatDateTime } from '../../components';
import { cn } from '../../lib';
import { clarifiedBy, escalatedBy, flagLabel, sessionPresentation } from '../conversation-thread';
import { sessionBanner } from '../inbox/thread-pane';
import { useAuth } from '../../auth';
import { canLabelMessages } from '../inbox/manual-label';
import { Bubble, BubbleText, MessageNotes, Note, SessionNote } from '../inbox/bubble';
import { ClarifiedMarker, EscalatedMarker, LabelledExamplesUsed } from '../inbox/parts';
import { placeMessages } from '../inbox/thread-layout';
import { REPLY_MAX_LENGTH, canTakeOver, composerKeyAction, replyProblem } from '../inbox/takeover';
import { MODE_LABEL, SIMULATION_NOTICE, eventLabel, reasonLabel, wouldLabel } from './sim-labels';
import {
  offsetLabel, secondsLeft, sortedMessages, threadStamps, type ContactEntry, type PendingBurst, type SimConversation, type SimMessage, quietUntilOf,
} from './sim-store';
import { t } from '../../i18n/t.ts';

/**
 * Ready-made customer messages. A chip only fills the box; sending is still a deliberate press, so
 * a chip pressed mid-conversation never adds a bubble nobody meant to send.
 */
const SAMPLES: ReadonlyArray<readonly [label: string, text: string]> = [
  [t('Door order'), 'Butuh 120 unit pintu kamar hotel lengkap dengan kusen, bisa dibantu?'],
  [t('Internship'), 'Permisi, apakah ada lowongan magang?'],
  [t('Vendor offer'), 'Kami menawarkan kayu sengon log 200 m³ per bulan.'],
  [t('Container'), 'Do you handle export container shipment to Rotterdam?'],
  [t('Greeting'), 'halo'],
  [t('Thanks'), 'baik pak, terima kasih'],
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
  const places = placeMessages(messages.map((message) => ({ id: message.id, at: message.at, sender: `${message.kind} ${message.author ?? ''}` })));
  const shown = messages.length + outbox.length;
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [shown, conversation?.id, busy]);

  const status = conversation ? sessionPresentation(conversation.status) : null;
  const waiting = pending.reduce((total, burst) => total + burst.waiting, 0);
  const firstDue = pending[0];
  const quietUntil = conversation ? quietUntilOf(conversation, quietHours) : null;

  return <section aria-label={t('Simulated conversation')} className={cn('min-w-0 flex-1 flex-col bg-page', className)}>
    <header className="flex h-14 flex-none items-center gap-2.5 border-b border-hairline bg-card px-4">
      <IconButton icon={ArrowLeft} label={t('Back to contacts')} variant="ghost" className="lg:hidden" onClick={onBack}/>
      <Avatar name={entry.contact.name}/>
      <div className="min-w-0 flex-1">
        <h2 className="m-0 truncate text-h4 text-ink">{entry.contact.name}</h2>
        <div className="truncate text-small text-muted tabular-nums" title={t('The contact\'s simulated clock')}>
          {entry.contact.number} · <Clock size={12} aria-hidden="true" className="inline align-[-1px]"/> {formatDateTime(clock)}
          {offsetLabel(entry.offset_ms) && ` (${offsetLabel(entry.offset_ms)})`}
        </div>
      </div>
      {status && <StatusPill tone={status.tone} dot className="hidden sm:inline-flex">{status.label}</StatusPill>}
      {conversation && canTakeOver(conversation.status) &&
        <Button variant="outline" size="sm" icon={Headset} disabled={Boolean(busy)} onClick={onRequestTakeOver}>{t('Take over')}</Button>}
      <IconButton icon={PanelRight} label={detailsOpen ? t('Hide details') : t('Show details')} variant="ghost" className="xl:hidden"
        aria-expanded={detailsOpen} aria-controls="simulation-context" onClick={onToggleDetails}/>
    </header>

    <div ref={scroller} aria-live="polite" className="scrollbar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto flex max-w-xl items-center gap-1.5 rounded-pill bg-subtle px-2.5 py-1 text-caption font-medium text-muted">
        <FlaskConical size={12} aria-hidden="true"/>{SIMULATION_NOTICE}
      </div>
      {error && <Alert tone="critical" title={t('The simulation could not continue')}>{error}</Alert>}
      {!conversation && !outbox.length
        ? <Empty icon={MessagesSquare} title={t('No conversation yet')} body={t('Type as this customer below.')}/>
        : <ol className="m-0 flex list-none flex-col gap-5 p-0" aria-label={t('Messages, oldest first')}>
            {messages.map((message) => <li key={message.id} className={cn('flex flex-col gap-2.5', !places.get(message.id)!.first && '-mt-2.5')}>
              <SimItem message={message} first={places.get(message.id)!.first} stamp={stamps.get(message.id) ?? formatDateTime(message.at)} customer={entry.contact.name} clock={clock} pending={pending}
                clarified={clarifiedBy(conversation?.refined, message.id)} escalated={escalatedBy(conversation?.escalated, message.id)}
                onSelectConversation={onSelectConversation}/>
            </li>)}
            {outbox.map((text, index) => <li key={`outbox-${index}`} className="flex flex-col gap-2">
              <Bubble tone="customer" name={index === 0 && entry.contact.name} time={t('Queued')}><BubbleText>{text}</BubbleText></Bubble>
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
        {busy ? t('{0} {1} for the current step…', waiting, waiting === 1 ? t('message waits') : t('messages wait'))
          : t('Waiting {0} s to merge {1} {2}…', secondsLeft(firstDue, clock), waiting, waiting === 1 ? t('message') : t('messages'))}
      </span>
      <Button variant="outline" size="sm" icon={Play} disabled={Boolean(busy)} onClick={onProcessNow}>{t('Process now')}</Button>
    </div>}

    {conversation?.status === 'TAKEN_OVER' && <AgentComposer key={conversation.id} onReply={onReply} disabled={Boolean(busy)}/>}
    <CustomerComposer key={entry.contact.id} name={entry.contact.name} onSend={onSend}/>
  </section>;
}

function SimItem({ message, first, stamp, customer, clock, pending, clarified, escalated, onSelectConversation }: {
  message: SimMessage;
  /** The first of a run by one sender, which carries the name. */
  first: boolean;
  stamp: string; customer: string; clock: number; pending: PendingBurst[];
  /** Set on the message that clarified an OTHERS conversation. */
  clarified: { from: string; to: string } | null;
  /** Set on the message whose turn handed an unclear conversation to the General PIC: why, in words. */
  escalated: string | null;
  onSelectConversation(id: string): void;
}) {
  switch (message.kind) {
    case 'customer': return <CustomerMessage message={message} stamp={stamp} name={first ? customer : undefined} clock={clock} pending={pending} clarified={clarified} escalated={escalated}/>;
    case 'assistant': return <Bubble tone="assistant" name={first && t('AI assistant')} time={stamp} status={t('Would send')}><BubbleText>{message.text}</BubbleText></Bubble>;
    case 'handover_line': return <Bubble tone="assistant" name={first && t('AI assistant · handover line')} time={stamp} status={t('Would send')}><BubbleText>{message.text}</BubbleText></Bubble>;
    case 'agent': return <Bubble tone="agent" name={first && t('{0} (agent)', message.author ?? t('Agent'))} time={stamp} status={t('Recorded, not sent')}><BubbleText>{message.text}</BubbleText></Bubble>;
    case 'event': return message.event ? <div className="mx-auto flex max-w-xl items-start gap-1.5 rounded-md bg-subtle px-2.5 py-1.5 text-caption text-muted">
      <Info size={12} aria-hidden="true" className="mt-0.5 shrink-0"/>
      <div className="min-w-0">
        <span className="tabular-nums">{stamp}</span> · <span className="text-ink">{eventLabel(message.event)}</span>
        {message.event.conversation_id && (message.event.code === 'moved_out' || message.event.code === 'moved_in') &&
          <button type="button" onClick={() => onSelectConversation(message.event!.conversation_id!)}
            className="ml-1.5 rounded-xs font-medium text-ink underline focus-visible:shadow-focus focus-visible:outline-none">
            {message.event.code === 'moved_out' ? t('Open the new conversation') : t('Open the earlier one')}
          </button>}
      </div>
    </div> : null;
    default: return null;
  }
}

function CustomerMessage({ message, stamp, name, clock, pending, clarified, escalated }: {
  message: SimMessage; stamp: string; name?: string; clock: number; pending: PendingBurst[]; clarified: { from: string; to: string } | null;
  escalated: string | null;
}) {
  const [open, setOpen] = useState(false);
  const { user } = useAuth();
  const result = message.result;
  const burst = pending.find((entry) => entry.anchor_id === message.id);
  let note: ReactNode = null;
  if (!message.processed_in) {
    note = <span>{burst ? t('Waiting {0} s to merge…', secondsLeft(burst, clock)) : t('Waiting to merge with the next message…')}</span>;
  } else if (message.processed_in !== message.id) {
    note = <span>{t('Read together with a later message')}</span>;
  }
  const panelId = `sim-result-${message.id}`;
  return <>
    <Bubble tone="customer" name={name} time={stamp}><BubbleText>{message.text}</BubbleText></Bubble>
    {note && <MessageNotes><Note icon={Info}>{note}</Note></MessageNotes>}
    {result && <MessageNotes>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-small text-muted">
        <StatusPill tone={categoryTone(result.category)}>{result.category}</StatusPill>
        <span>{MODE_LABEL[result.mode]}</span>
        {clarified && <ClarifiedMarker from={clarified.from} to={clarified.to}/>}
        {escalated && <EscalatedMarker label={escalated}/>}
        {result.merged > 1 && <span>· {result.merged}{' '}{t('messages merged')}</span>}
        {result.label_source === 'conversation' && <span>{'· '}{t('label from the conversation')}</span>}
        {result.needs_manual_review && <StatusPill tone="amber">{t('Needs review')}</StatusPill>}
        {result.is_complaint && <StatusPill tone="amber">{t('Complaint')}</StatusPill>}
        {result.flags.map((flag) => <StatusPill key={flag} tone="red">{flagLabel(flag)}</StatusPill>)}
        {result.new_matter && <StatusPill tone="commit">{t('New matter')}</StatusPill>}
        <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}
          className="inline-flex h-6 items-center gap-1 rounded-xs px-1.5 text-small font-medium text-muted transition-colors duration-fast hover:bg-subtle hover:text-ink focus-visible:shadow-focus focus-visible:outline-none">
          <ChevronRight size={12} aria-hidden="true" className={cn('transition-transform duration-fast', open && 'rotate-90')}/>{open ? t('Hide details') : t('Details')}
        </button>
      </div>
      <ForwardNote result={result}/>
      <div id={panelId} hidden={!open} className="rounded-md border border-hairline bg-card p-4">
        <dl className="m-0 grid gap-x-6 gap-y-3.5 text-small sm:grid-cols-2">
          <Detail label={t('Confidence')}><span className="capitalize">{t(result.confidence)}</span></Detail>
          <Detail label={t('Routing key')}><span className="font-mono text-[12px] font-medium">{result.routing_key}</span></Detail>
          {result.alert && <Detail label={t('Alert')}>{t('Would be raised in Overview')}{' · '}{reasonLabel(result.alert)}</Detail>}
          <Detail label={t('Auto-reply')}>{wouldLabel(result.auto_reply.status, 'reply').label}{reasonLabel(result.auto_reply.reason) ? ` · ${reasonLabel(result.auto_reply.reason)}` : ''}</Detail>
          <Detail label={t('Conversation after')}>{result.session_state.replace(/_/g, ' ')}</Detail>
          {result.model && <Detail label={t('Model')}>{result.model}</Detail>}
          {result.latency_ms != null && <Detail label={t('Latency')}><span className="tabular-nums">{result.latency_ms} ms</span></Detail>}
          <Detail label={t('Summary')} wide>{result.summary || t('No summary')}</Detail>
          {result.forward.summary && <Detail label={t('Forward summary')} wide><span className="whitespace-pre-wrap">{result.forward.summary}</span></Detail>}
          {(result.labelled_examples?.length ?? 0) > 0 && <Detail label={t('Labelled examples')} wide>
            <LabelledExamplesUsed examples={result.labelled_examples!} linked={canLabelMessages(user?.role)}/>
          </Detail>}
        </dl>
      </div>
    </MessageNotes>}
  </>;
}

function ForwardNote({ result }: { result: NonNullable<SimMessage['result']> }) {
  const state = wouldLabel(result.forward.status, 'forward');
  const title = result.forward.status === 'SENT'
    ? t('Would go to {0}{1} by email', result.forward.pic_name ?? t('the PIC'), result.forward.pic_email ? ` (${result.forward.pic_email})` : '')
    : result.forward.status === 'WITHHELD' ? t('Kept on the dashboard, not forwarded')
    : result.forward.status === 'UNROUTED' ? t('No PIC with an email address on this desk')
    : t('Not forwarded{0}', reasonLabel(result.forward.reason) ? `: ${reasonLabel(result.forward.reason)}` : '');
  const bad = state.tone === 'red';
  return <Note icon={bad ? TriangleAlert : Forward} tone={bad ? 'red' : 'muted'}>
    <span className={cn('font-medium', !bad && 'text-ink')}>{title}</span>
  </Note>;
}

function Detail({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <div className={cn('min-w-0', wide && 'sm:col-span-2')}>
    <dt className="text-label text-muted">{label}</dt>
    <dd className="m-0 mt-0.5 break-words text-ink">{children}</dd>
  </div>;
}

function Banner({ conversation, quietUntil }: { conversation: SimConversation; quietUntil: string | null }) {
  const banner = sessionBanner({
    status: conversation.status, matter: conversation.matter, quiet_until: quietUntil,
    takeover: conversation.takeover, intake: conversation.intake,
  });
  return <SessionNote {...banner} className="border-t border-hairline bg-card px-5 py-3.5"/>;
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
  return <form onSubmit={submit} aria-label={t('Message as {0}', name)} className="flex flex-none flex-col gap-2 border-t border-hairline bg-card px-4 py-3">
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('Sample messages')}>
      {SAMPLES.map(([label, sample]) => <button key={label} type="button" onClick={() => { setText(sample); box.current?.focus(); }}
        className="inline-flex h-6 items-center rounded-pill border border-hairline bg-card px-2.5 text-small font-medium leading-none text-ink transition-colors duration-fast hover:bg-subtle focus-visible:shadow-focus focus-visible:outline-none">
        {label}
      </button>)}
    </div>
    <div className="flex items-end gap-2">
      <Textarea ref={box} rows={1} value={text} aria-label={t('Message as {0}', name)} className="max-h-40 min-h-9 resize-none"
        placeholder={t('Type as {0}', name)} onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown}
        error={length > REPLY_MAX_LENGTH ? t('Messages are limited to {0} characters.', REPLY_MAX_LENGTH.toLocaleString()) : undefined}/>
      <Button type="submit" variant="advance" size="lg" icon={SendHorizontal} disabled={!length || length > REPLY_MAX_LENGTH}>{t('Send')}</Button>
    </div>
    <div className="text-caption text-muted">{t('You type as')}{' '}{name}{t('. Enter sends.')}</div>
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
  return <form onSubmit={(event) => void submit(event)} aria-label={t('Reply as the agent')} className="flex flex-none flex-col gap-2 border-t border-hairline bg-card px-4 py-3">
    {problem && <Alert tone="critical" title={t('Reply not recorded')}>{problem}</Alert>}
    <Textarea value={text} rows={2} aria-label={t('Agent reply')} placeholder={t('Reply as the agent. Recorded in the simulation only.')}
      onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown} className="max-h-48 min-h-[60px]"/>
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 flex-1 text-caption text-muted">{t('Recorded here, never sent.')}</span>
      <Button type="submit" variant="outline" size="sm" icon={Headset} disabled={disabled || !text.trim()}>{t('Record reply')}</Button>
    </div>
  </form>;
}
