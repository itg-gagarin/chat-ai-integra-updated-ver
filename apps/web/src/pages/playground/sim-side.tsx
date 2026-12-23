import { useState, type FormEvent } from 'react';
import { ArrowLeftRight, CircleX, Clock, Contact, FastForward, GitFork, Pencil, ScanSearch, Trash2, UserPlus, Users, X } from 'lucide-react';
import {
  Alert, Avatar, Button, Dialog, DropdownMenu, Empty, IconButton, Input, Select, StatusPill, categoryTone, formatDateTime, formatRecent,
} from '../../components';
import { cn } from '../../lib';
import {
  buyerRequestLabel, flagLabel, handoverReasonLabel, intakeFieldLabel, intakeTitle, languageLabel, othersReasonLabel, sessionPresentation,
} from '../conversation-thread';
import { LastConversation } from '../inbox/context-panel';
import { Fact, Facts, PanelSection } from '../inbox/parts';
import { MODE_LABEL, reasonLabel, wouldLabel } from './sim-labels';
import {
  QUICK_ADVANCES, contactProblem, conversationCategory, lastSaid, newestResult, offsetLabel, parseAdvance, sortedConversations,
  type ContactEntry, type DurationUnit, type SimConversation, quietUntilOf,
} from './sim-store';
import { t } from '../../i18n/t.ts';

/**
 * The left pane: the simulated contacts, each with its conversations under it, newest first — the
 * inbox's list, grouped by customer, since the point here is to watch one customer's messages
 * become conversations.
 */
export function ContactList({ entries, selectedContact, selectedConversation, busy, onSelect, onAdd, onEdit, onDelete, className }: {
  entries: ContactEntry[];
  selectedContact: string | null;
  selectedConversation: string | null;
  busy: Record<string, string>;
  onSelect(contactId: string, conversationId: string | null): void;
  onAdd(): void;
  onEdit(entry: ContactEntry): void;
  onDelete(entry: ContactEntry): void;
  className?: string;
}) {
  return <div className={cn('w-full flex-none flex-col border-hairline bg-card lg:w-[280px] lg:border-r xl:w-[320px]', className)}>
    <div className="flex flex-none items-center gap-2 p-3">
      <span className="min-w-0 flex-1 text-label text-muted">{t('Simulated contacts')}</span>
      <Button variant="outline" size="sm" icon={UserPlus} onClick={onAdd}>{t('Add contact')}</Button>
    </div>
    <div className="scrollbar min-h-0 flex-1 overflow-y-auto border-t border-hairline">
      {entries.length === 0
        ? <Empty icon={Users} title={t('No contacts yet')}/>
        : <ul className="m-0 list-none p-0" aria-label={t('Simulated contacts')}>
            {entries.map((entry) => {
              const conversations = sortedConversations(entry.contact);
              const contactSelected = entry.contact.id === selectedContact;
              return <li key={entry.contact.id} className="border-b border-hairline">
                <div className={cn('flex items-center gap-2.5 px-3 pb-2 pt-3', contactSelected && !selectedConversation && 'bg-hover')}>
                  <button type="button" onClick={() => onSelect(entry.contact.id, conversations[0]?.id ?? null)}
                    aria-current={contactSelected ? 'true' : undefined}
                    className="flex min-w-0 flex-1 items-center gap-2.5 rounded-sm text-left focus-visible:shadow-focus focus-visible:outline-none">
                    <Avatar name={entry.contact.name}/>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-body font-medium text-ink">{entry.contact.name}</span>
                      <span className="truncate text-caption text-muted tabular-nums">
                        {entry.contact.number}{offsetLabel(entry.offset_ms) ? t(' · clock {0}', offsetLabel(entry.offset_ms)) : ''}
                      </span>
                    </span>
                  </button>
                  {busy[entry.contact.id] && <StatusPill tone="amber" dot>{t('Working')}</StatusPill>}
                  <DropdownMenu label={t('Actions for {0}', entry.contact.name)} items={[
                    { label: t('Edit contact'), icon: Pencil, onSelect: () => onEdit(entry) },
                    { label: t('Delete contact'), icon: Trash2, destructive: true, onSelect: () => onDelete(entry), disabled: Boolean(busy[entry.contact.id]) },
                  ]}/>
                </div>
                {conversations.length > 0 && <ul className="m-0 list-none p-0 pb-1.5" aria-label={t('Conversations of {0}', entry.contact.name)}>
                  {conversations.map((conversation) => <li key={conversation.id}>
                    <ConversationRow conversation={conversation} selected={conversation.id === selectedConversation}
                      onSelect={() => onSelect(entry.contact.id, conversation.id)}/>
                  </li>)}
                </ul>}
              </li>;
            })}
          </ul>}
    </div>
  </div>;
}

function ConversationRow({ conversation, selected, onSelect }: { conversation: SimConversation; selected: boolean; onSelect(): void }) {
  const session = sessionPresentation(conversation.status);
  const category = conversationCategory(conversation);
  const last = lastSaid(conversation);
  return <button type="button" onClick={onSelect} aria-current={selected ? 'true' : undefined}
    className={cn('flex w-full flex-col gap-1 py-2 pl-[54px] pr-3 text-left transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus focus-visible:outline-none',
      selected && 'bg-hover shadow-[inset_3px_0_0_var(--brand-advance)]')}>
    <span className="flex items-center gap-1.5">
      <span className="min-w-0 flex-1 truncate text-small text-muted">{last?.text ?? t('No messages')}</span>
      <span className="shrink-0 text-caption text-muted tabular-nums" title={formatDateTime(conversation.last_message_at ?? conversation.started_at)}>
        {formatRecent(conversation.last_message_at ?? conversation.started_at)}
      </span>
    </span>
    <span className="flex flex-wrap items-center gap-1">
      {category && <StatusPill tone={categoryTone(category)}>{category}</StatusPill>}
      <StatusPill tone={session.tone} dot>{session.label}</StatusPill>
    </span>
  </button>;
}

/**
 * The right panel, as in the inbox: what the AI decided about the newest classified message, what
 * would have been sent and to whom, who has the conversation, and the contact with its clock.
 */
export function SimContext({
  entry, conversation, clock, quietHours, busy, onHide, onAdvance, onRequestClose, className,
}: {
  entry: ContactEntry;
  conversation: SimConversation | undefined;
  clock: number;
  quietHours: number;
  busy: boolean;
  onHide(): void;
  onAdvance(ms: number): void;
  onRequestClose(): void;
  className?: string;
}) {
  const newest = conversation ? newestResult(conversation)?.result : undefined;
  return <aside id="simulation-context" aria-label={t('Simulation details')}
    className={cn('scrollbar w-full flex-none flex-col overflow-y-auto border-l border-hairline bg-card lg:w-[300px]', className)}>
    <div className="flex h-14 flex-none items-center gap-2 border-b border-hairline px-4 xl:hidden">
      <span className="flex-1 text-h4 text-ink">{t('Details')}</span>
      <IconButton icon={X} label={t('Hide details')} variant="ghost" onClick={onHide}/>
    </div>

    <PanelSection icon={ScanSearch} title={t('AI classification')}
      caption={newest ? t('Newest classified message, {0}', formatDateTime(newest.classified_at)) : undefined}>
      {newest ? <>
        <Facts>
          <Fact label={t('Category')}><StatusPill tone={categoryTone(newest.category)}>{newest.category}</StatusPill></Fact>
          <Fact label={t('Confidence')}><span className="capitalize">{t(newest.confidence)}</span></Fact>
          <Fact label={t('Language')}>{languageLabel(newest.language)}</Fact>
          {newest.product_category && <Fact label={t('Product')}>{newest.product_category}</Fact>}
          <Fact label={t('Turn')}>{MODE_LABEL[newest.mode]}</Fact>
          {newest.label_source === 'conversation' && <Fact label={t('Label source')}>{t('From the conversation')}</Fact>}
          {newest.others_reason && <Fact label={t('Why OTHERS')}>{othersReasonLabel(newest.others_reason)}</Fact>}
        </Facts>
        {(newest.flags.length > 0 || newest.is_complaint || newest.needs_manual_review) && <div className="flex flex-wrap gap-1.5">
          {newest.needs_manual_review && <StatusPill tone="amber">{t('Needs review')}</StatusPill>}
          {newest.is_complaint && <StatusPill tone="amber">{t('Complaint')}</StatusPill>}
          {newest.flags.map((flag) => <StatusPill key={flag} tone="red">{flagLabel(flag)}</StatusPill>)}
        </div>}
        {newest.summary && <p className="m-0 text-body leading-[1.6] text-ink">{newest.summary}</p>}
      </> : <p className="m-0 text-small text-muted">{t('No message in this conversation has been processed yet.')}</p>}
    </PanelSection>

    <PanelSection icon={GitFork} title={t('Routing and delivery')} caption={t('What would be sent. Nothing is.')}>
      {newest ? <Facts>
        <Fact label={t('Routing key')}><span className="font-mono text-[12px] font-medium">{newest.routing_key}</span></Fact>
        <Fact label="PIC">{newest.pic_name ?? t('None recorded')}</Fact>
        <Fact label={t('Auto-reply')}>
          <StatusPill tone={wouldLabel(newest.auto_reply.status, 'reply').tone}>{wouldLabel(newest.auto_reply.status, 'reply').label}</StatusPill>
          {reasonLabel(newest.auto_reply.reason) && newest.auto_reply.status !== 'SENT' && <div className="mt-1 text-caption text-muted">{reasonLabel(newest.auto_reply.reason)}</div>}
        </Fact>
        <Fact label={t('Forward')}>
          <StatusPill tone={wouldLabel(newest.forward.status, 'forward').tone}>{wouldLabel(newest.forward.status, 'forward').label}</StatusPill>
          {newest.forward.status === 'SENT' && <div className="mt-1 break-all text-caption text-muted">{t('By email to')}{' '}{newest.forward.pic_name ?? t('the PIC')}{newest.forward.pic_email ? ` (${newest.forward.pic_email})` : ''}
          </div>}
          {newest.forward.status !== 'SENT' && (reasonLabel(newest.forward.reason) || newest.forward.error) &&
            <div className="mt-1 text-caption text-muted">{newest.forward.error ?? reasonLabel(newest.forward.reason)}</div>}
        </Fact>
      </Facts> : <p className="m-0 text-small text-muted">{t('Nothing routed yet.')}</p>}
    </PanelSection>

    <PanelSection icon={ArrowLeftRight} title={t('Handover')}>
      {conversation ? <Handover conversation={conversation} quietHours={quietHours}/> : <p className="m-0 text-small text-muted">{t('No conversation yet.')}</p>}
    </PanelSection>

    {conversation?.carried && <LastConversation carried={conversation.carried}/>}

    <PanelSection icon={Contact} title={t('Contact and clock')}>
      <Facts>
        <Fact label={t('Number')}><span className="tabular-nums">{entry.contact.number}</span></Fact>
        <Fact label={t('Clock')}><span className="tabular-nums">{formatDateTime(clock)}</span>
          {offsetLabel(entry.offset_ms) && <span className="text-muted"> ({offsetLabel(entry.offset_ms)})</span>}</Fact>
        {conversation && <Fact label={t('Started')}><span className="tabular-nums">{formatDateTime(conversation.started_at)}</span></Fact>}
      </Facts>
      <AdvanceTime busy={busy} onAdvance={onAdvance}/>
      {conversation && conversation.status !== 'CLOSED' && <div className="mt-1 flex gap-2">
        <Button variant="outline" size="sm" icon={CircleX} disabled={busy} onClick={onRequestClose}>{t('Close session')}</Button>
      </div>}
    </PanelSection>
  </aside>;
}

function Handover({ conversation, quietHours }: { conversation: SimConversation; quietHours: number }) {
  const session = sessionPresentation(conversation.status);
  const { matter, intake, takeover } = conversation;
  const entries = intake ? Object.entries(intake.fields).filter(([, value]) => value?.trim()) : [];
  const reason = handoverReasonLabel(intake?.handover_reason);
  const request = buyerRequestLabel(intake?.buyer_request);
  return <>
    <Facts>
      <Fact label={t('Session')}><StatusPill tone={session.tone} dot>{session.label}</StatusPill></Fact>
      {matter && <>
        <Fact label={t('Matter')}><StatusPill tone={categoryTone(matter.category)}>{matter.category}</StatusPill></Fact>
        <Fact label="PIC">{matter.pic_name ?? t('None recorded')}</Fact>
        <Fact label={t('Handed over')}><span className="tabular-nums">{formatDateTime(matter.handed_over_at)}</span></Fact>
      </>}
      {quietUntilOf(conversation, quietHours) && <Fact label={t('Quiet until')}>
        <span className="tabular-nums">{formatDateTime(quietUntilOf(conversation, quietHours))}</span>
      </Fact>}
      {takeover && <>
        <Fact label={t('Taken over by')}>{takeover.by_name || takeover.by_email || '—'}</Fact>
        <Fact label={t('Taken over')}><span className="tabular-nums">{formatDateTime(takeover.at)}</span></Fact>
      </>}
    </Facts>
    {intake && <div className="flex flex-col gap-2 rounded-md border border-hairline p-2.5">
      <div className="text-small font-semibold text-ink">{intakeTitle(intake)}</div>
      <div className="flex flex-wrap gap-1">
        {(intake.category ?? 'SALES') === 'SALES' && <StatusPill tone={intake.scope === 'full' ? 'commit' : 'neutral'}>{intake.scope === 'full' ? t('Export checklist') : t('Short checklist')}</StatusPill>}
        <StatusPill>{intake.asked_turns === 1 ? t('1 question asked') : t('{0} questions asked', intake.asked_turns)}</StatusPill>
        {conversation.status === 'INTAKE' && <StatusPill tone="amber">{t('Not forwarded yet')}</StatusPill>}
        {request && <StatusPill tone="commit">{t('Asked for')}{' '}{request}</StatusPill>}
      </div>
      {entries.length
        ? <Facts>{entries.map(([key, value]) => <Fact key={key} label={intakeFieldLabel(key)}>{value}</Fact>)}</Facts>
        : <p className="m-0 text-small text-muted">{t('Nothing collected yet.')}</p>}
      {reason && <p className="m-0 text-caption text-muted">{t('Handed over because')}{' '}{reason}.</p>}
    </div>}
    {!matter && !intake && !takeover && <p className="m-0 text-small text-muted">{t('No handover in this conversation.')}</p>}
  </>;
}

const UNITS: ReadonlyArray<{ value: DurationUnit; label: string }> = [
  { value: 'minutes', label: t('minutes') }, { value: 'hours', label: t('hours') }, { value: 'days', label: t('days') },
];

/** Moves this contact's clock forward; the sweeper then runs over the time that passed. */
function AdvanceTime({ busy, onAdvance }: { busy: boolean; onAdvance(ms: number): void }) {
  const [amount, setAmount] = useState('');
  const [unit, setUnit] = useState<DurationUnit>('hours');
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseAdvance(amount, unit);
    if ('problem' in parsed) { setProblem(parsed.problem); return; }
    setProblem(null); setAmount('');
    onAdvance(parsed.ms);
  };
  return <div className="flex flex-col gap-2 rounded-md border border-hairline p-2.5">
    <div className="flex items-center gap-1.5 text-small font-semibold text-ink"><Clock size={14} aria-hidden="true" className="text-muted"/>{t('Advance time')}</div>
    <p className="m-0 text-caption text-muted">{t('Waiting messages and closing times follow this clock.')}</p>
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('Advance the clock')}>
      {QUICK_ADVANCES.map((step) => <Button key={step.label} variant="outline" size="sm" disabled={busy} onClick={() => onAdvance(step.ms)}>{step.label}</Button>)}
    </div>
    <form onSubmit={submit} className="flex items-start gap-1.5" aria-label={t('Advance by a chosen amount')}>
      <Input compact inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} aria-label={t('Amount of time')}
        placeholder={t('Amount')} wrapperClassName="w-20 flex-none" error={problem ?? undefined}/>
      <Select compact value={unit} onChange={(event) => setUnit(event.target.value as DurationUnit)} aria-label={t('Unit')}
        options={UNITS.map((entry) => ({ value: entry.value, label: entry.label }))} wrapperClassName="w-24 flex-none"/>
      <Button type="submit" variant="outline" size="sm" icon={FastForward} disabled={busy} className="mt-0.5">{t('Advance')}</Button>
    </form>
  </div>;
}

/** Add or edit a simulated contact: a name and a placeholder number. */
export function ContactDialog({ editing, entries, suggested, onSave, onClose }: {
  editing: ContactEntry | null;
  entries: ContactEntry[];
  suggested: string;
  onSave(input: { name: string; number: string }): void;
  onClose(): void;
}) {
  const [name, setName] = useState(editing?.contact.name ?? '');
  const [number, setNumber] = useState(editing?.contact.number ?? suggested);
  const [touched, setTouched] = useState(false);
  const problem = contactProblem({ name, number }, entries, editing?.contact.id);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!problem) onSave({ name, number });
  };
  return <Dialog width={440} title={editing ? t('Edit {0}', editing.contact.name) : t('Add contact')} onClose={onClose}
    description={t('A simulated WhatsApp customer, kept in this browser only.')}
    footer={<>
      <Button variant="outline" onClick={onClose}>{t('Cancel')}</Button>
      <Button type="submit" form="sim-contact-form" variant="commit">{editing ? t('Save changes') : t('Add contact')}</Button>
    </>}>
    <form id="sim-contact-form" onSubmit={submit} noValidate className="flex flex-col gap-3.5">
      <Input id="sim-contact-name" label={t('Name')} aria-label={t('Name')} value={name} onChange={(event) => setName(event.target.value)} maxLength={80} autoFocus
        error={touched && problem?.field === 'name' ? problem.message : undefined}/>
      <Input id="sim-contact-number" label={t('Number')} aria-label={t('Number')} mono value={number} onChange={(event) => setNumber(event.target.value.replace(/\s/g, ''))} inputMode="numeric"
        hint={t('A placeholder such as 628000000101. Never a real customer\'s number.')}
        error={touched && problem?.field === 'number' ? problem.message : undefined}/>
      {editing && <Alert tone="info" title={t('Only the label changes')}>{t('Conversations already simulated for this contact stay as they are.')}</Alert>}
    </form>
  </Dialog>;
}
