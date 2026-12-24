import { ArrowLeftRight, CircleX, ClipboardList, Contact, History, ScanSearch, X } from 'lucide-react';
import { Button, IconButton, Locked, StatusPill } from '../../components';
import { useAuth } from '../../auth';
import { cn } from '../../lib';
import { HiddenIdentity } from './hidden-identity';
import {
  buyerRequestLabel, categoryTone, flagLabel, formatTime, handoverReasonLabel, intakeFieldLabel, intakeTitle, isEmail, languageLabel, newestCategorized,
  othersReasonLabel, pipelineLabel, pipelineTone, sessionPresentation,
  type CarriedContext, type ConversationThread, type ThreadIntake,
} from '../conversation-thread';
import { ModelUsageSummary, type ModelCallsQuery } from './model-calls';
import { aiLabelText, labellerName } from './manual-label';
import { Fact, Facts, PanelSection } from './parts';
import { Resolution } from './resolution';
import { t } from '../../i18n/t.ts';

/**
 * The right-hand panel (300px): what the customer wants and who has it, what the assistant collected,
 * whether it is settled, and the contact. Every fact stands here once, and only when it says
 * something: "No CV" or a routing key equal to the category would only be read past. The enquiry
 * describes the newest classified customer message; everything about one message is under it in the thread.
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
  // Tokens and model names are for whoever runs the assistant, not for a department.
  const expert = useAuth().user?.role === 'SUPER_ADMIN';
  return <aside id="conversation-context" aria-label={t('Conversation details')}
    className={cn('scrollbar w-full flex-none flex-col overflow-y-auto border-l border-hairline bg-card lg:w-[300px]', className)}>
    <div className="flex h-14 flex-none items-center gap-2 border-b border-hairline px-4 xl:hidden">
      <span className="flex-1 text-h4 text-ink">{t('Details')}</span>
      <IconButton icon={X} label={t('Hide details')} variant="ghost" onClick={onHide}/>
    </div>
    {thread ? <>
      <Enquiry thread={thread}/>
      <Progress thread={thread}/>
      {thread.intake && <Intake intake={thread.intake} status={thread.status}/>}
      <Resolution key={thread.id} thread={thread} canAct={canClose}/>
      {thread.carried && <LastConversation carried={thread.carried}/>}
      <ContactSection thread={thread} onRequestClose={onRequestClose} closing={closing} canClose={canClose}/>
      {expert && <ModelUsageSummary query={modelCalls}/>}
    </> : <div className="p-4 text-small text-muted" role="status">{t('Loading details…')}</div>}
  </aside>;
}

function Enquiry({ thread }: { thread: ConversationThread }) {
  const categorization = newestCategorized(thread.messages)?.categorization;
  if (!categorization) {
    return <PanelSection icon={ScanSearch} title={t('Enquiry')}><p className="m-0 text-body text-muted">{t('Not sorted yet.')}</p></PanelSection>;
  }
  const flags = categorization.flags ?? [];
  const manual = categorization.label_source === 'manual' ? categorization.manual_label : null;
  // The list judges the opening message, so any message still waiting shows the mark here.
  const review = thread.messages.some((message) => message.categorization?.needs_manual_review);
  return <PanelSection icon={ScanSearch} title={t('Enquiry')}>
    {categorization.summary && <p className="m-0 text-body leading-[1.6] text-ink">{categorization.summary}</p>}
    {(flags.length > 0 || categorization.is_complaint || review) && <div className="flex flex-wrap gap-1.5">
      {review && <StatusPill tone="amber">{t('Needs review')}</StatusPill>}
      {categorization.is_complaint && <StatusPill tone="amber">{t('Complaint')}</StatusPill>}
      {flags.map((flag) => <StatusPill key={flag} tone="red">{flagLabel(flag)}</StatusPill>)}
    </div>}
    <Facts>
      <Fact label={t('Category')}><StatusPill tone={categoryTone(categorization.category)}>{categorization.category ?? t('Unknown')}</StatusPill></Fact>
      {categorization.product_category && <Fact label={t('Product')}>{categorization.product_category}</Fact>}
      {categorization.others_reason && <Fact label={t('Why OTHERS')}>{othersReasonLabel(categorization.others_reason)}</Fact>}
      <Fact label={t('Confidence')}><span className="capitalize">{t(categorization.confidence ?? '—')}</span></Fact>
      <Fact label={t('Language')}>{languageLabel(categorization.language)}</Fact>
      {categorization.has_cv && <Fact label="CV">{t('Attached')}</Fact>}
      {manual && <Fact label={t('Label by')}>{labellerName(manual)}</Fact>}
      {manual && <Fact label={t('AI label')}>{aiLabelText(manual)}</Fact>}
    </Facts>
  </PanelSection>;
}

/** Who has the conversation, and whether the last enquiry got where it should. */
function Progress({ thread }: { thread: ConversationThread }) {
  const categorization = newestCategorized(thread.messages)?.categorization;
  const session = sessionPresentation(thread.status);
  const { matter, takeover } = thread;
  const pic = categorization?.pic_name ?? matter?.pic_name;
  const routingKey = matter?.routing_key ?? categorization?.routing_key;
  return <PanelSection icon={ArrowLeftRight} title={t('Progress')}>
    <Facts>
      <Fact label={t('Status')}><StatusPill plain tone={session.tone} dot>{session.label}</StatusPill></Fact>
      {takeover && <Fact label={t('Taken over')}><span title={formatTime(takeover.at)}>{takeover.by_name || takeover.by_email || '—'}</span></Fact>}
      <Fact label="PIC">{pic ?? '—'}</Fact>
      {matter?.pic_name && pic !== matter.pic_name && <Fact label={t('First PIC')}>{matter.pic_name}</Fact>}
      {matter && matter.category !== categorization?.category && <Fact label={t('Matter')}><StatusPill tone={categoryTone(matter.category)}>{matter.category}</StatusPill></Fact>}
      {routingKey && routingKey !== (matter?.category ?? categorization?.category) && <Fact label={t('Team')}><span className="break-all font-mono text-[12px] font-medium">{routingKey}</span></Fact>}
      {categorization && <Fact label={t('Auto-reply')}><StatusPill plain tone={pipelineTone(categorization.auto_reply_status)}>{pipelineLabel(categorization.auto_reply_status)}</StatusPill></Fact>}
      {categorization && <Fact label={t('Forward')}><StatusPill plain tone={pipelineTone(categorization.forward_status)}>{pipelineLabel(categorization.forward_status)}</StatusPill></Fact>}
      {matter && <Fact label={t('Handed over')}>{formatTime(matter.handed_over_at)}</Fact>}
      {thread.status === 'CONTACT_SENT' && thread.quiet_until && <Fact label={t('Quiet until')}>{formatTime(thread.quiet_until)}</Fact>}
      {thread.closed_at && <Fact label={t('Closed')}>{formatTime(thread.closed_at)}</Fact>}
    </Facts>
  </PanelSection>;
}

/** What the assistant was told about the customer's last conversation when this one started. */
export function LastConversation({ carried }: { carried: CarriedContext }) {
  return <PanelSection icon={History} title={t('Last conversation')}>
    <Facts>
      <Fact label={t('Category')}><StatusPill tone={categoryTone(carried.category)}>{carried.category}</StatusPill></Fact>
      <Fact label="PIC">{carried.pic_name ?? t('None recorded')}</Fact>
      <Fact label={t('Last message')}><span className="tabular-nums">{formatTime(carried.last_message_at)}</span></Fact>
      {Object.entries(carried.fields).map(([key, value]) => <Fact key={key} label={intakeFieldLabel(key)}>{value}</Fact>)}
    </Facts>
    {Object.keys(carried.fields).length > 0 && <p className="m-0 text-caption text-muted">{t('Not confirmed by the customer in this conversation.')}</p>}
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
  return <PanelSection icon={ClipboardList} title={intakeTitle(intake)}>
    <div className="flex flex-wrap gap-1.5">
      {!intake.channel && (intake.category ?? 'SALES') === 'SALES' && <StatusPill tone={intake.scope === 'full' ? 'commit' : 'neutral'}>{intake.scope === 'full' ? t('Export checklist') : t('Short checklist')}</StatusPill>}
      <StatusPill>{intake.asked_turns === 1 ? t('1 question asked') : t('{0} questions asked', intake.asked_turns)}</StatusPill>
      {status === 'INTAKE' && <StatusPill tone="amber">{t('Not forwarded yet')}</StatusPill>}
      {request && <StatusPill tone="commit">{t('Asked for')}{' '}{request}</StatusPill>}
    </div>
    {entries.length
      ? <Facts>{entries.map(([key, value]) => <Fact key={key} label={intakeFieldLabel(key)}>{value}</Fact>)}</Facts>
      : <p className="m-0 text-body text-muted">{t('Nothing collected yet.')}</p>}
    {reason && <p className="m-0 text-small text-muted">{t('Handed over because')}{' '}{reason}.</p>}
  </PanelSection>;
}

function ContactSection({ thread, onRequestClose, closing, canClose }: { thread: ConversationThread; onRequestClose(): void; closing: boolean; canClose: boolean }) {
  return <PanelSection icon={Contact} title={t('Contact')}>
    <Facts>
      <Fact label={isEmail(thread.channel) ? 'Email' : t('Number')}><span className="break-all tabular-nums">{thread.contact.external_id ?? t('No number')}</span></Fact>
      <Fact label={t('Channel')}>{isEmail(thread.channel) ? 'Email' : thread.channel === 'whatsapp' ? 'WhatsApp' : thread.channel}</Fact>
      <Fact label={t('Started')}><span className="tabular-nums">{formatTime(thread.started_at)}</span></Fact>
      <Fact label={t('Last activity')}><span className="tabular-nums">{formatTime(thread.last_message_at)}</span></Fact>
    </Facts>
    {thread.contact.hidden && <HiddenIdentity key={thread.id} conversationId={thread.id}/>}
    {thread.status !== 'CLOSED' && (canClose
      ? <div className="mt-1 flex gap-2">
          <Button variant="outline" size="sm" icon={CircleX} disabled={closing} onClick={onRequestClose}>{t('Close session')}</Button>
        </div>
      : <Locked>{t('Your role can view conversations only.')}</Locked>)}
  </PanelSection>;
}
