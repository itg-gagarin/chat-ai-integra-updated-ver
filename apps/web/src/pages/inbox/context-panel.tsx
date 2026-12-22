import { ArrowLeftRight, CircleX, Contact, GitFork, History, ScanSearch, X } from 'lucide-react';
import { Button, IconButton, Locked, StatusPill } from '../../components';
import { cn } from '../../lib';
import {
  buyerRequestLabel, categoryTone, flagLabel, formatTime, handoverReasonLabel, intakeFieldLabel, intakeTitle, isEmail, languageLabel, newestCategorized,
  othersReasonLabel, pipelineLabel, pipelineTone, sessionPresentation,
  type CarriedContext, type ConversationThread, type ThreadIntake,
} from '../conversation-thread';
import { ModelUsageSummary, type ModelCallsQuery } from './model-calls';
import { aiLabelText, labellerName } from './manual-label';
import { Fact, Facts, PanelSection } from './parts';
import { Resolution } from './resolution';

/**
 * The right-hand panel (300px): what the AI decided, where it was routed and whether it got
 * there, who has the conversation now, its model usage in one line, and the contact. Classification
 * and routing describe the newest classified customer message, which is what the assistant last
 * acted on. Model usage per message is in the thread, under each customer message.
 */
export function ContextPanel({ thread, modelCalls, onHide, onRequestClose, closing, canClose, className }: {
  thread: ConversationThread | undefined;
  /** Shared with the thread: one request per conversation. */
  modelCalls: ModelCallsQuery;
  /** Closes the panel where it is a toggle (below 1280px). */
  onHide(): void;
  onRequestClose(): void;
  closing: boolean;
  /** The role may close a session and mark it resolved (every role but VIEWER). */
  canClose: boolean;
  className?: string;
}) {
  return <aside id="conversation-context" aria-label="Conversation details"
    className={cn('scrollbar w-full flex-none flex-col overflow-y-auto border-l border-hairline bg-card lg:w-[300px]', className)}>
    <div className="flex h-14 flex-none items-center gap-2 border-b border-hairline px-4 xl:hidden">
      <span className="flex-1 text-h4 text-ink">Details</span>
      <IconButton icon={X} label="Hide details" variant="ghost" onClick={onHide}/>
    </div>
    {thread ? <>
      <Classification thread={thread}/>
      <Routing thread={thread}/>
      <Handover thread={thread}/>
      <Resolution key={thread.id} thread={thread} canAct={canClose}/>
      {thread.carried && <LastConversation carried={thread.carried}/>}
      <ModelUsageSummary query={modelCalls}/>
      <ContactSection thread={thread} onRequestClose={onRequestClose} closing={closing} canClose={canClose}/>
    </> : <div className="p-4 text-small text-muted" role="status">Loading details…</div>}
  </aside>;
}

function Classification({ thread }: { thread: ConversationThread }) {
  const categorization = newestCategorized(thread.messages)?.categorization;
  if (!categorization) {
    return <PanelSection icon={ScanSearch} title="AI classification">
      <p className="m-0 text-small text-muted">No customer message in this session has been classified yet.</p>
    </PanelSection>;
  }
  const flags = categorization.flags ?? [];
  return <PanelSection icon={ScanSearch} title="AI classification"
    caption={`Newest classified message${categorization.classified_at ? `, ${formatTime(categorization.classified_at)}` : ''}`}>
    <Facts>
      <Fact label="Category"><StatusPill tone={categoryTone(categorization.category)}>{categorization.category ?? 'Unknown'}</StatusPill></Fact>
      <Fact label="Confidence"><span className="capitalize">{categorization.confidence ?? '—'}</span></Fact>
      <Fact label="Language">{languageLabel(categorization.language)}</Fact>
      <Fact label="Product group">{categorization.product_category ?? '—'}</Fact>
      <Fact label="CV signal">{categorization.has_cv ? 'CV detected' : 'No CV'}</Fact>
      <Fact label="Manual review">{categorization.needs_manual_review ? <StatusPill tone="amber">Required</StatusPill> : 'Not required'}</Fact>
      {categorization.label_source === 'conversation' && <Fact label="Label source">From the conversation</Fact>}
      {categorization.label_source === 'manual' && categorization.manual_label && <Fact label="Label source">
        Manual · {labellerName(categorization.manual_label)}
      </Fact>}
      {categorization.label_source === 'manual' && categorization.manual_label && <Fact label="AI label">{aiLabelText(categorization.manual_label)}</Fact>}
      {categorization.others_reason && <Fact label="Why OTHERS">{othersReasonLabel(categorization.others_reason)}</Fact>}
    </Facts>
    {(flags.length > 0 || categorization.is_complaint) && <div className="flex flex-wrap gap-1">
      {categorization.is_complaint && <StatusPill tone="amber">Complaint</StatusPill>}
      {flags.map((flag) => <StatusPill key={flag} tone="red">{flagLabel(flag)}</StatusPill>)}
    </div>}
    {categorization.summary && <div className="rounded-md border border-hairline px-2.5 py-2 text-small text-muted">{categorization.summary}</div>}
  </PanelSection>;
}

function Routing({ thread }: { thread: ConversationThread }) {
  const categorization = newestCategorized(thread.messages)?.categorization;
  return <PanelSection icon={GitFork} title="Routing and delivery">
    {categorization ? <Facts>
      <Fact label="Routing key"><span className="font-mono text-[12px] font-medium">{categorization.routing_key ?? '—'}</span></Fact>
      <Fact label="PIC">{categorization.pic_name ? `${categorization.pic_name}${categorization.pic_category ? ` · ${categorization.pic_category}` : ''}` : 'None recorded'}</Fact>
      <Fact label="Auto-reply"><StatusPill tone={pipelineTone(categorization.auto_reply_status)}>{pipelineLabel(categorization.auto_reply_status)}</StatusPill></Fact>
      <Fact label="Forward"><StatusPill tone={pipelineTone(categorization.forward_status)}>{pipelineLabel(categorization.forward_status)}</StatusPill></Fact>
      {categorization.forwarded_at && <Fact label="Forwarded"><span className="tabular-nums">{formatTime(categorization.forwarded_at)}</span></Fact>}
    </Facts> : <p className="m-0 text-small text-muted">Nothing routed yet.</p>}
  </PanelSection>;
}

function Handover({ thread }: { thread: ConversationThread }) {
  const session = sessionPresentation(thread.status);
  const matter = thread.matter;
  return <PanelSection icon={ArrowLeftRight} title="Handover">
    <Facts>
      <Fact label="Session"><StatusPill tone={session.tone} dot>{session.label}</StatusPill></Fact>
      {matter && <>
        <Fact label="Matter"><StatusPill tone={categoryTone(matter.category)}>{matter.category}</StatusPill></Fact>
        <Fact label="Routing key"><span className="font-mono text-[12px] font-medium">{matter.routing_key}</span></Fact>
        <Fact label="PIC">{matter.pic_name ?? 'None recorded'}</Fact>
        <Fact label="Handed over"><span className="tabular-nums">{formatTime(matter.handed_over_at)}</span></Fact>
      </>}
      {thread.status === 'CONTACT_SENT' && thread.quiet_until && <Fact label="Quiet until"><span className="tabular-nums">{formatTime(thread.quiet_until)}</span></Fact>}
      {thread.takeover && <>
        <Fact label="Taken over by">{thread.takeover.by_name || thread.takeover.by_email || '—'}</Fact>
        <Fact label="Taken over"><span className="tabular-nums">{formatTime(thread.takeover.at)}</span></Fact>
      </>}
      {thread.closed_at && <Fact label="Closed"><span className="tabular-nums">{formatTime(thread.closed_at)}</span></Fact>}
    </Facts>
    {!matter && !thread.intake && !thread.takeover && <p className="m-0 text-small text-muted">No handover recorded for this session.</p>}
    {thread.intake && <Intake intake={thread.intake} status={thread.status}/>}
  </PanelSection>;
}

/** What the assistant was told about the customer's last conversation when this one started. */
export function LastConversation({ carried }: { carried: CarriedContext }) {
  return <PanelSection icon={History} title="Last conversation" caption="Given to the assistant as background when this conversation started">
    <Facts>
      <Fact label="Category"><StatusPill tone={categoryTone(carried.category)}>{carried.category}</StatusPill></Fact>
      <Fact label="PIC">{carried.pic_name ?? 'None recorded'}</Fact>
      <Fact label="Last message"><span className="tabular-nums">{formatTime(carried.last_message_at)}</span></Fact>
      {Object.entries(carried.fields).map(([key, value]) => <Fact key={key} label={intakeFieldLabel(key)}>{value}</Fact>)}
    </Facts>
    {Object.keys(carried.fields).length > 0 && <p className="m-0 text-caption text-muted">Not confirmed by the customer in this conversation.</p>}
  </PanelSection>;
}

/**
 * What the assistant collected before a salesperson took over.
 *
 * It answers the question this feature otherwise makes unanswerable: while an intake is running,
 * nothing has been forwarded to anyone, and without this block that looks exactly like a message
 * that went missing.
 */
function Intake({ intake, status }: { intake: ThreadIntake; status: string }) {
  const entries = Object.entries(intake.fields).filter(([, value]) => value?.trim());
  const reason = handoverReasonLabel(intake.handover_reason);
  const request = buyerRequestLabel(intake.buyer_request);
  return <div className="flex flex-col gap-2 rounded-md border border-hairline p-2.5">
    <div className="text-small font-semibold text-ink">{intakeTitle(intake)}</div>
    <div className="flex flex-wrap gap-1">
      {!intake.channel && (intake.category ?? 'SALES') === 'SALES' && <StatusPill tone={intake.scope === 'full' ? 'commit' : 'neutral'}>{intake.scope === 'full' ? 'Export checklist' : 'Short checklist'}</StatusPill>}
      <StatusPill>{intake.asked_turns === 1 ? '1 question asked' : `${intake.asked_turns} questions asked`}</StatusPill>
      {status === 'INTAKE' && <StatusPill tone="amber">Not forwarded yet</StatusPill>}
      {request && <StatusPill tone="commit">Asked for {request}</StatusPill>}
    </div>
    {entries.length
      ? <Facts>{entries.map(([key, value]) => <Fact key={key} label={intakeFieldLabel(key)}>{value}</Fact>)}</Facts>
      : <p className="m-0 text-small text-muted">Nothing collected yet.</p>}
    {reason && <p className="m-0 text-caption text-muted">Handed over because {reason}.</p>}
  </div>;
}

function ContactSection({ thread, onRequestClose, closing, canClose }: { thread: ConversationThread; onRequestClose(): void; closing: boolean; canClose: boolean }) {
  return <PanelSection icon={Contact} title="Contact">
    <Facts>
      <Fact label="Name">{thread.contact.display_name ?? 'Unknown contact'}</Fact>
      <Fact label={isEmail(thread.channel) ? 'Email' : 'Number'}><span className="break-all tabular-nums">{thread.contact.external_id ?? 'No number'}</span></Fact>
      <Fact label="Channel">{isEmail(thread.channel) ? 'Email' : thread.channel === 'whatsapp' ? 'WhatsApp' : thread.channel}</Fact>
      <Fact label="Started"><span className="tabular-nums">{formatTime(thread.started_at)}</span></Fact>
      <Fact label="Last activity"><span className="tabular-nums">{formatTime(thread.last_message_at)}</span></Fact>
    </Facts>
    {thread.status !== 'CLOSED' && (canClose
      ? <div className="mt-1 flex gap-2">
          <Button variant="destructive" size="sm" icon={CircleX} disabled={closing} onClick={onRequestClose}>Close session</Button>
        </div>
      : <Locked>Your role can view conversations only. Closing a session needs any other role.</Locked>)}
  </PanelSection>;
}
