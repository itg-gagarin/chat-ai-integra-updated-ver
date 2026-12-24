/**
 * Types and presentation decisions for the conversation list and thread views, kept free of React
 * so they can be tested under Node (see conversation-thread.test.ts). The two foundation helpers it
 * uses are plain TypeScript too, imported with their `.ts` extension so Node can load them.
 */
import { categoryTone as sharedCategoryTone } from '../ui/category.ts';
import { formatDateTime, formatRecent } from '../ui/format.ts';
import { t } from '../i18n/t.ts';

/**
 * Pill tones: the same names as the design system's StatusPill (`PillTone` in src/ui/status.tsx),
 * so a presentation can go straight into `<StatusPill tone>` or `<Badge tone>`. Spelled out here
 * because this module stays free of React imports.
 */
export type Tone = 'neutral' | 'advance' | 'commit' | 'sales' | 'amber' | 'emerald' | 'red';

export type MessageContent = {
  type: string | null; text: string | null; mime_type: string | null; has_media: boolean;
  /** The sender's own file name, when WhatsApp passed one on. */
  filename?: string | null;
  /** A link the API cleared for opening (https, allowlisted media host, no credential); otherwise null. */
  file_link?: string | null;
  /** Email: the history and signature under what was written now. */
  quoted?: string;
  /** Email: the names of its files, when there are several. */
  files?: string[];
  /** Email: who it is from and to, and its subject. */
  mail?: MailEnvelope;
};

export type MailEnvelope = { from: string | null; from_name: string | null; to: string[]; cc: string[]; subject: string | null };

export type ThreadDelivery = {
  id: string; kind: string; status: string; attempted_at: string; last_ack_at: string | null;
  gateway_tracked: boolean; target_name: string | null; error: string | null;
};

export type ThreadCategorization = {
  category: string | null; confidence: string | null; language: string | null; has_cv: boolean; needs_manual_review: boolean;
  summary: string | null; routing_key: string | null; product_category: string | null;
  /** OTHERS only: which of the six piles, and so whether the sender heard anything back. */
  others_reason?: string | null;
  /** Warning labels. They never changed the desk; they say a human should look sooner. */
  flags?: string[];
  is_complaint?: boolean;
  /**
   * `conversation`: the category was taken from the conversation, not read from this message.
   * `manual`: a super admin corrected it; `manual_label` then says what the AI had said.
   */
  label_source?: 'classifier' | 'conversation' | 'manual';
  manual_label?: ManualLabel | null;
  /** Approved corrections the classifier was shown as examples for this message, closest first. */
  labelled_examples?: Array<{ id: string; similarity: number }>;
  pic_name: string | null; pic_category: string | null;
  auto_reply_status: string | null; forward_status: string | null;
  classified_at: string | null; auto_replied_at: string | null; forwarded_at: string | null;
  /** Email: what the channel's setting kept from being sent, and why. */
  held?: { reason: string; reply: string | null; forward_to: string | null } | null;
};

export type ThreadMessage = {
  id: string; created_at: string; direction: string; role: string; message_type: string;
  content: MessageContent; detected_language: string | null; classification: Record<string, unknown> | null;
  reply_to_message_id: string | null; categorization: ThreadCategorization | null; deliveries: ThreadDelivery[];
  /** Sent in a burst: the later message whose categorization covers this one too. */
  merged_into_message_id?: string | null;
  /** Set on a reply an admin sent from the dashboard; null for the assistant and the customer. */
  author?: MessageAuthor | null;
  /** For a dashboard reply: the id it was sent with, reused to retry it. */
  client_message_id?: string | null;
};

export type MessageAuthor = { kind: 'agent'; name: string | null; email: string | null };

/** A label a super admin put on a customer message (2026-11-04), with the AI's own label it replaced. */
export type ManualLabel = {
  correction_id: string;
  /** Review status of the correction. The label applies whatever it is. */
  status: 'pending' | 'approved' | 'rejected' | 'disabled';
  note: string | null;
  labelled_at: string | null;
  labelled_by: { id: string | null; name: string | null; email: string | null };
  ai: { category: string; others_reason: string | null; product_category: string | null; confidence: string; label_source: 'classifier' | 'conversation' };
};

/** Who took the conversation over from the dashboard, and when. Kept after it closes. */
export type ConversationTakeover = { by_admin_id: string | null; by_email: string | null; by_name: string | null; at: string | null };

export type ThreadIntake = {
  /** Whose checklist it is; absent means SALES. */
  category?: string;
  /** Set on an email intake: its questions are the email rules', not a checklist's. */
  channel?: 'email';
  scope: 'full' | 'short';
  fields: Record<string, string>;
  asked_turns: number;
  started_at: string;
  updated_at: string;
  handover_reason?: string | null;
  handed_over_at?: string | null;
  /** What the buyer asked Integra for (catalogue, quotation…), when that ended the intake. */
  buyer_request?: string | null;
};

/**
 * An OTHERS conversation the customer then explained: which of their messages did it, and the
 * category it moved from and to. The conversation stayed one; its matter was replaced.
 */
export type ThreadRefinement = {
  inbound_message_id: string; from: string; to: string; others_reason?: string | null; at?: string | null;
};

/**
 * The "Clarified: OTHERS → SUPPLIER" marker for one message: the categories when this message is
 * the one that clarified its conversation, else null. The playground's simulated conversations
 * carry the same record, so both threads ask this.
 */
export function clarifiedBy(
  refined: ThreadRefinement | null | undefined, messageId: string,
): { from: string; to: string } | null {
  return refined && refined.inbound_message_id === messageId && refined.from && refined.to
    ? { from: refined.from, to: refined.to } : null;
}

export type ThreadMatter = {
  category: string; routing_key: string; pic_id: string | null; pic_name: string | null; handed_over_at: string;
  contact_closed?: boolean;
};

/** What the customer's last conversation was about, kept as background for 30 days (2026-12-22). */
export type CarriedContext = {
  conversation_id: string; category: string; pic_name: string | null;
  /** Checklist answers given then; the assistant does not count them as given now. */
  fields: Record<string, string>; last_message_at: string;
};

/** The customer's conversation before this one, when the signed-in departments may open it. */
export type PreviousConversation = { id: string; status: string; started_at: string; last_message_at: string | null; category: string | null };

export type ConversationResolution = { at: string; by_name: string | null };

export type ConversationThread = {
  id: string; status: string; channel: string; started_at: string; last_message_at: string;
  /** What the assistant collected before handing the enquiry over, when it collected anything. */
  intake?: ThreadIntake | null;
  matter?: ThreadMatter | null;
  /** CONTACT_SENT only: when the quiet window ends and the conversation closes. */
  quiet_until?: string | null;
  takeover?: ConversationTakeover | null;
  closed_at?: string | null;
  /** A person marked the matter settled. Cleared when the customer writes in this conversation again. */
  resolved?: ConversationResolution | null;
  /** This category has the Resolved button (Category routing). */
  resolvable?: boolean;
  /** Set when a customer message said what an OTHERS conversation was about (2026-10-30). */
  refined?: ThreadRefinement | null;
  /** Set when the conversation went to the General PIC after its clarifying questions (2026-10-30). */
  escalated?: ThreadEscalation | null;
  /** The customer's newest message: WhatsApp lets a business write freely for 24 hours after it. */
  last_customer_message_at?: string | null;
  /** `hidden`: a confidential category, so both are stand-ins for the real name and number. */
  contact: { display_name: string | null; external_id: string | null; hidden?: boolean };
  carried?: CarriedContext | null;
  previous?: PreviousConversation | null;
  /** Email: whom a reply typed here goes to, copies included. */
  reply_to?: { to: string; cc: string[] } | null;
  messages: ThreadMessage[];
  meta: { message_limit: number; total_messages: number; truncated: boolean };
};

export type ConversationSummary = {
  id: string; status: string; channel: string; started_at: string; last_message_at: string;
  display_name: string | null; external_id: string | null;
  last_message: { direction: string | null; role: string | null; type: string | null; text: string | null; has_media: boolean; agent?: boolean } | null;
  categorized_message_id: string | null; category: string | null; confidence: string | null; language: string | null;
  has_cv: boolean | null; needs_manual_review: boolean | null; summary: string | null;
  auto_reply_status: string | null; forward_status: string | null;
  pic_name: string | null; pic_category: string | null;
  unclassified_newer_inbound: number;
  takeover?: ConversationTakeover | null;
  /** At least one of its messages carries a manual label. */
  manually_labelled?: boolean;
  /** Email: the thread's subject, how many mails it has and the names of its files. */
  mail?: { subject: string | null; count: number; files: string[] };
};

export type ThreadEvent = {
  key: string; title: string; at: string | null;
  /** A real delivery attempt, when one is stored. */
  delivery: ThreadDelivery | null;
  /** A pipeline status reported by the categorization, used only when no attempt is stored. */
  status: string | null;
  detail: string | null;
};

export function messageKind(message: Pick<ThreadMessage, 'direction' | 'role'> & Partial<Pick<ThreadMessage, 'author'>>): 'customer' | 'assistant' | 'agent' | 'system' {
  if (message.direction === 'INBOUND' && message.role === 'USER') return 'customer';
  // A reply typed in the dashboard is stored as an ASSISTANT message, but a person wrote it.
  if (message.direction === 'OUTBOUND' && message.author?.kind === 'agent') return 'agent';
  if (message.direction === 'OUTBOUND' && message.role === 'ASSISTANT') return 'assistant';
  return 'system';
}

const TYPE_LABELS: Record<string, string> = { image: t('Image'), document: t('Document'), audio: t('Audio'), video: t('Video'), location: t('Location'), sticker: t('Sticker') };

export const isEmail = (channel: string | null | undefined) => channel === 'email';

/** The channel's mark on somebody's picture; anything else (the Playground) has none. */
export const channelMark = (channel: string | null | undefined): 'email' | 'whatsapp' | null => channel === 'email' || channel === 'whatsapp' ? channel : null;

/** A forward a person has to do something about. The rest was held back on purpose, or is still to come. */
export const forwardBroken = (status: string | null | undefined): boolean => status === 'FAILED' || status === 'UNROUTED';

/**
 * The messages whose category is worth a label in the thread: the first, and each that changed it.
 * Repeating "SUPPLIER" under every bubble says nothing new.
 */
export function categoryChanges(messages: ReadonlyArray<Pick<ThreadMessage, 'id' | 'categorization'>>): Set<string> {
  const shown = new Set<string>();
  let last: string | null = null;
  for (const { id, categorization } of messages) {
    if (!categorization?.category || categorization.category === last) continue;
    shown.add(id);
    last = categorization.category;
  }
  return shown;
}

const HELD_REASON: Record<string, string> = {
  email_off: t('the email channel is off'), email_read_only: t('the email channel only reads'), testing_mode: t('testing mode is on'),
  category_off: t('email is not switched on for this category'), reply_off: t('email replies are not switched on for this category'),
  reply_limit: t('this sender already had the most automatic replies allowed'),
  already_answered: t('this thread already had the one answer its category gives'),
  staff_in_thread: t('a colleague is already answering in this thread'),
};

/** Why an email was held back, in one line, or null when nothing was. */
export function heldLine(held: ThreadCategorization['held']): string | null {
  if (!held) return null;
  const reason = HELD_REASON[held.reason] ?? held.reason;
  const what = held.forward_to ? (held.reply ? t('Not forwarded or answered') : t('Not forwarded')) : t('Not answered');
  return `${what}: ${reason}.${held.forward_to ? t(' Would have gone to {0}.', held.forward_to) : ''}`;
}

/**
 * Media is described by type, file name and MIME type. Only an image or sticker with a cleared
 * link is shown inline (see `inlineMedia`); every other file stays a description and a link.
 */
export function describeContent(content: MessageContent | null | undefined, messageType: string | null): { text: string | null; attachment: string | null } {
  const text = typeof content?.text === 'string' && content.text.trim() ? content.text : null;
  const type = content?.type ?? messageType ?? null;
  const isMedia = Boolean(content?.has_media) || (type !== null && type !== 'text');
  if (!isMedia) return { text, attachment: null };
  if (content?.files?.length) return { text, attachment: t('{0} files · {1}', content.files.length, content.files.join(', ')) };
  const label = type && type !== 'text' ? TYPE_LABELS[type] ?? t('Attachment ({0})', type) : t('Attachment');
  return { text, attachment: [label, content?.filename, content?.mime_type].filter(Boolean).join(' · ') };
}

/**
 * The "Open file" target for a message, or null. The API already allowlists the link; this only
 * refuses anything that is not a well-formed https URL, so a bad value can never become a
 * `javascript:` or plain-http link in the thread.
 */
export function fileLink(content: MessageContent | null | undefined): string | null {
  const value = content?.file_link;
  if (typeof value !== 'string' || !value) return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

/** An image or sticker the thread shows inline, with its alt text. */
export type InlineMedia = { kind: 'image' | 'sticker'; src: string; alt: string };

/** Longest caption used as alt text; the full caption is shown under the image anyway. */
const ALT_CAPTION_LIMIT = 140;

/**
 * Whether a message's attachment is shown as the picture itself, and how. An image is a message of
 * type `image` or a MIME type starting with `image/`; a sticker is type `sticker`. Either is shown
 * only when `fileLink` clears its link, the same rule as "Open file". Everything else (PDF, Word,
 * video, audio, an image without a link) returns null and keeps the attachment chip.
 */
export function inlineMedia(content: MessageContent | null | undefined, messageType: string | null): InlineMedia | null {
  const src = fileLink(content);
  if (!src) return null;
  const type = content?.type ?? messageType ?? null;
  if (type === 'sticker') return { kind: 'sticker', src, alt: t('Sticker from the customer') };
  const mime = typeof content?.mime_type === 'string' ? content.mime_type.trim().toLowerCase() : '';
  if (type !== 'image' && !mime.startsWith('image/')) return null;
  const caption = typeof content?.text === 'string' ? content.text.replace(/\s+/g, ' ').trim() : '';
  const alt = !caption ? t('Image from the customer')
    : caption.length > ALT_CAPTION_LIMIT ? `${caption.slice(0, ALT_CAPTION_LIMIT - 1).trimEnd()}…` : caption;
  return { kind: 'image', src, alt };
}

export function latestDelivery(deliveries: ThreadDelivery[], kinds: string[]): ThreadDelivery | undefined {
  return deliveries
    .filter((delivery) => kinds.includes(delivery.kind))
    .reduce<ThreadDelivery | undefined>((latest, delivery) => (!latest || new Date(delivery.attempted_at) >= new Date(latest.attempted_at) ? delivery : latest), undefined);
}

/**
 * SENT only means the gateway accepted the request. It is shown as informational rather than
 * success so it is never read as "the customer received it"; only a receipt says that.
 */
export function deliveryPresentation(delivery: ThreadDelivery | undefined | null): { label: string; tone: Tone; hint: string | null } {
  if (!delivery) {
    return { label: t('No delivery record'), tone: 'neutral', hint: t('No delivery attempt is stored for this message. It may still be pending, or it predates delivery tracking.') };
  }
  switch (delivery.status) {
    case 'READ': return { label: t('Read'), tone: 'emerald', hint: null };
    case 'DELIVERED': return { label: t('Delivered'), tone: 'emerald', hint: null };
    case 'FAILED': return { label: t('Failed'), tone: 'red', hint: null };
    case 'SENT': return {
      label: t('Sent'), tone: 'commit',
      hint: delivery.gateway_tracked
        ? t('Accepted by the WA Gateway. No delivered or read receipt has arrived yet.')
        : t('Accepted by the WA Gateway, but no gateway message ID was stored, so receipts cannot be matched to it.'),
    };
    default: return { label: delivery.status || t('Unknown'), tone: 'neutral', hint: null };
  }
}

/** Pipeline statuses on a categorization: PENDING / SENT / FAILED / SKIPPED / UNROUTED / WITHHELD. */
export function pipelineTone(status: string | null | undefined): Tone {
  switch (status) {
    case 'SENT': return 'emerald';
    case 'PENDING': return 'amber';
    case 'FAILED': return 'red';
    case 'UNROUTED': return 'red';
    // The conversation list's forward column while a Sales intake is still asking: expected, not stuck.
    case 'COLLECTING': return 'commit';
    default: return 'neutral';
  }
}

const PIPELINE_LABELS: Record<string, string> = {
  SENT: t('Sent'), PENDING: t('Pending'), FAILED: t('Failed'), UNROUTED: t('Unrouted'), SKIPPED: t('Skipped'),
  WITHHELD: t('Withheld'), COLLECTING: t('Collecting'),
};

/** A pipeline status as a short sentence-case pill label; an unknown one is shown as the API sent it. */
export function pipelineLabel(status: string | null | undefined): string {
  if (!status) return '—';
  return PIPELINE_LABELS[status] ?? status;
}

/**
 * The pill colour of each desk, from the dashboard-wide category map (src/ui/category.ts). Unknown
 * categories stay neutral. Kept under this name for the inbox and Overview.
 */
export function categoryTone(category: string | null | undefined): Tone {
  return sharedCategoryTone(category);
}

/**
 * Forward outcomes an admin can act on with a resend. SKIPPED is included because releases before
 * UNROUTED existed recorded an unstaffed desk that way. Mirrors RESENDABLE_FORWARD_STATUSES in the API.
 */
export function canResendForward(status: string | null | undefined): boolean {
  return status === 'FAILED' || status === 'UNROUTED' || status === 'SKIPPED' || status === 'WITHHELD';
}

/**
 * A follow-up filed after the PIC's contact was sent: labelled from the conversation and, by
 * design, neither answered nor forwarded. A complaint in the same window is both, so it is not one. Not a failure, so it is not shown as one.
 */
export function isQuietFollowUp(
  categorization: Pick<ThreadCategorization, 'label_source' | 'forward_status'> & Partial<Pick<ThreadCategorization, 'manual_label'>> | null | undefined,
): boolean {
  // A manual label changes the label only: a follow-up the AI filed from the conversation stays one.
  const fromConversation = categorization?.label_source === 'conversation' || categorization?.manual_label?.ai.label_source === 'conversation';
  return Boolean(fromConversation) && categorization?.forward_status === 'SKIPPED';
}

/** Why a conversation was raised in Overview "Needs attention" (ConversationAlertReason in the API). */
export function alertReasonLabel(reason: string): string {
  if (reason === 'quiet_complaint') return t('Complaint or warning after the PIC contact');
  if (reason === 'quiet_unread') return t('Message the AI could not read');
  if (reason === 'confidential_unrouted') return t('Confidential message with no PIC to receive it');
  if (reason === 'takeover_unanswered') return t('Take over ended with messages nobody answered');
  if (reason === 'reply_undelivered') return t('Reply never arrived: the PIC was asked to contact the customer');
  if (reason === 'not_contacted') return t('Customer says nobody contacted them');
  return reason.replace(/_/g, ' ');
}

/** Why a forward needs attention, in words an admin can act on. Null when it does not. */
export function forwardAttention(status: string | null | undefined, quiet = false, takenOver = false): string | null {
  if (status === 'SKIPPED' && takenOver) return t('Not forwarded on purpose: an admin had taken this conversation over. Resend only if the PIC needs to see this.');
  if (status === 'UNROUTED') return t('Not delivered: no active PIC with an email on any desk this message may go to. Assign a PIC with an email in Settings, then resend.');
  if (status === 'FAILED') return t('Not delivered: the email to every PIC failed. Check the SMTP settings or the PIC\'s address, then resend.');
  if (status === 'WITHHELD') return t('Not forwarded on purpose: forwarding is switched off for this kind of message in Category routing. Resend if the PIC does need to see it.');
  if (status === 'SKIPPED' && quiet) return t('Not forwarded on purpose: the customer already has the PIC\'s contact. Resend only if the PIC needs to see this.');
  if (status === 'SKIPPED') return t('Not forwarded so far. While the assistant still asks questions the PIC gets everything together afterwards.');
  return null;
}

/** The same outcome in one short line for the thread; `forwardAttention` is the full explanation. */
export function forwardProblem(status: string | null | undefined, quiet: boolean): string {
  if (quiet) return t('Not forwarded, on purpose');
  if (status === 'UNROUTED') return t('Not forwarded: no active PIC with an email. Add one in Settings, then resend.');
  if (status === 'FAILED') return t('Not forwarded: the email could not be delivered.');
  return t('Not forwarded');
}

export function sessionPresentation(status: string): { label: string; tone: Tone } {
  if (status === 'AI_ACTIVE') return { label: t('Active'), tone: 'emerald' };
  // Collecting, so nothing has been forwarded yet. That is the expected state, not a stuck one.
  if (status === 'INTAKE') return { label: t('Collecting details'), tone: 'commit' };
  if (status === 'HANDED_OVER') return { label: t('With the PIC'), tone: 'emerald' };
  // The customer has the PIC's contact; ordinary follow-ups are filed in silence until it closes itself.
  if (status === 'CONTACT_SENT') return { label: t('Contact sent'), tone: 'commit' };
  // An admin holds it: the assistant neither answers nor forwards until it is closed.
  if (status === 'TAKEN_OVER') return { label: t('Taken over'), tone: 'advance' };
  if (status === 'CLOSED') return { label: t('Closed'), tone: 'neutral' };
  return { label: status.replace(/_/g, ' ').toLowerCase(), tone: 'amber' };
}

/**
 * The session statuses the list endpoint filters on (`status=`), in the order the inbox offers
 * them. Mirrors SESSION_STATUS in the API.
 */
export const SESSION_STATUSES = ['AI_ACTIVE', 'INTAKE', 'HANDED_OVER', 'CONTACT_SENT', 'TAKEN_OVER', 'CLOSED'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export function isSessionStatus(value: string | null | undefined): value is SessionStatus {
  return (SESSION_STATUSES as ReadonlyArray<string>).includes(value ?? '');
}

/** Why an intake stopped, in the words someone reading the dashboard needs. */
const HANDOVER_REASON_LABEL: Record<string, string> = {
  complete: t('the checklist was complete'),
  buyer_cannot_answer: t('the buyer could not answer yet'),
  human_requested: t('the buyer asked for a person'),
  flagged: t('the message carried a warning label'),
  complaint: t('it is a complaint, so no questions were asked'),
  max_turns: t('the question limit was reached'),
  idle_timeout: t('the buyer stopped replying'),
  reply_undelivered: t('the reply never arrived'),
  max_duration: t('the intake ran out of time'),
  // Raised only by closing the session from this dashboard. It never means anybody messaged the
  // buyer: a PIC answers from their own number, which this system cannot see.
  staff_replied: t('the session was closed from the dashboard'),
  subject_changed: t('the buyer moved on to something else'),
  buyer_request: t('the buyer asked for something only Sales can send'),
  unanswered: t('the buyer was not answering the questions'),
  forwarded_now: t('this kind of email goes to the PIC at once'),
};

/** What a buyer asked Integra for, when that ended the intake. */
const BUYER_REQUEST_LABEL: Record<string, string> = {
  catalog: t('catalogue'), price: t('price list'), quotation: t('quotation'), sample: t('samples'),
  company_profile: t('company profile'), factory_visit: t('a visit or meeting'), other: t('material from Sales'),
};

export function buyerRequestLabel(request: string | null | undefined): string | null {
  if (!request) return null;
  return BUYER_REQUEST_LABEL[request] ?? request.replace(/_/g, ' ');
}

/** The heading over what an intake collected. */
export function intakeTitle(intake: { category?: string }): string {
  return !intake.category || intake.category === 'SALES' ? t('Sales intake') : t('{0} questions', intake.category);
}

export function handoverReasonLabel(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return HANDOVER_REASON_LABEL[reason] ?? reason.replace(/_/g, ' ');
}

/** Field keys come from rule/sales-intake.yaml; these are their dashboard labels. */
const INTAKE_FIELD_LABEL: Record<string, string> = {
  items: t('Products'),
  quantity: t('Quantity'),
  lead_time: t('Needed by'),
  material: t('Material'),
  volume_containers: t('Volume (containers)'),
  certification: t('Certification'),
  export_market: t('Destination'),
  moq: t('MOQ expectation'),
};

export function intakeFieldLabel(key: string): string {
  return INTAKE_FIELD_LABEL[key] ?? key.replace(/_/g, ' ');
}

const LANGUAGES: Record<string, string> = { id: t('Indonesian'), en: t('English'), zh: t('Chinese') };
export function languageLabel(code: string | null | undefined): string {
  if (!code) return '—';
  return LANGUAGES[code] ? `${LANGUAGES[code]} (${code})` : code;
}

/** The title says how it went, so a forward that failed never reads as "Forwarded". */
function forwardTitle(status: string | null, name: string | null | undefined): string {
  const who = name ?? t('the PIC');
  if (status === 'FAILED' || status === 'UNROUTED') return t('Not forwarded to {0}', who);
  return status === 'PENDING' ? t('Forwarding to {0}', who) : t('Forwarded to {0}', who);
}

/**
 * The activity hanging off one inbound message: its PIC forwards, plus any auto-reply attempt
 * whose reply text was never stored. When the categorization reports a settled outcome but no
 * attempt row exists (older data), that is shown as what it is instead of being dropped.
 */
export function inboundEvents(message: ThreadMessage, repliedInboundIds: ReadonlySet<string>): ThreadEvent[] {
  const events: ThreadEvent[] = message.deliveries.map((delivery) => ({
    key: delivery.id,
    title: delivery.kind === 'PIC_FORWARD' ? forwardTitle(delivery.status, delivery.target_name)
      : delivery.kind === 'PIC_CONTACT' ? t('Contact card of {0}', delivery.target_name ?? t('the PIC'))
      : delivery.kind === 'AUTO_REPLY' ? t('Auto-reply attempt')
      : t('Delivery ({0})', delivery.kind),
    at: delivery.attempted_at,
    delivery,
    status: null,
    detail: delivery.kind === 'AUTO_REPLY' ? t('The reply text was not stored as a message in this session.') : null,
  }));

  const categorization = message.categorization;
  const settled = (status: string | null) => status === 'SENT' || status === 'FAILED' || status === 'UNROUTED';
  if (categorization && settled(categorization.forward_status) && !message.deliveries.some((delivery) => delivery.kind === 'PIC_FORWARD')) {
    events.push({
      key: `${message.id}-forward-status`, title: forwardTitle(categorization.forward_status, categorization.pic_name),
      at: categorization.forwarded_at, delivery: null, status: categorization.forward_status,
      detail: t('Reported by the pipeline; no delivery attempt record was found for it.'),
    });
  }
  if (categorization && settled(categorization.auto_reply_status) && !repliedInboundIds.has(message.id)
    && !message.deliveries.some((delivery) => delivery.kind === 'AUTO_REPLY')) {
    events.push({
      key: `${message.id}-auto-reply-status`, title: t('Auto-reply'),
      at: categorization.auto_replied_at, delivery: null, status: categorization.auto_reply_status,
      detail: t('Reported by the pipeline; the reply message is not stored in this session.'),
    });
  }
  return events.sort((a, b) => (a.at ? new Date(a.at).getTime() : Infinity) - (b.at ? new Date(b.at).getTime() : Infinity));
}

/** What somebody should look at in a conversation, for its row in the table. Empty when all went as it should. */
export function attentionNotes(conversation: Pick<ConversationSummary, 'forward_status' | 'auto_reply_status' | 'needs_manual_review' | 'unclassified_newer_inbound'>): Array<{ label: string; tone: Tone; title: string }> {
  const notes: Array<{ label: string; tone: Tone; title: string }> = [];
  if (conversation.forward_status === 'FAILED' || conversation.forward_status === 'UNROUTED') notes.push({ label: t('Not forwarded'), tone: 'red', title: t('A message has not reached a PIC') });
  if (conversation.auto_reply_status === 'FAILED') notes.push({ label: t('Reply failed'), tone: 'red', title: t('An automatic reply did not reach the customer') });
  if (conversation.needs_manual_review) notes.push({ label: t('Needs review'), tone: 'amber', title: t('The AI was not sure about the opening message') });
  const waiting = conversation.unclassified_newer_inbound;
  if (waiting > 0) notes.push({ label: t('{0} not sorted', waiting), tone: 'neutral', title: t('Newer messages whose worker job is pending or failed') });
  return notes;
}

export function lastMessagePreview(preview: ConversationSummary['last_message']): string | null {
  if (!preview) return null;
  const prefix = preview.agent ? t('Agent: ') : preview.role === 'ASSISTANT' ? 'AI: ' : '';
  const body = preview.text?.trim() || (preview.type && preview.type !== 'text' ? `[${preview.type}]` : '');
  return body ? `${prefix}${body}` : null;
}

/** "2026-10-23 13:15", local time; "—" when there is none. The shared `formatDateTime`, kept under this name. */
export function formatTime(value: string | null | undefined): string {
  return formatDateTime(value);
}

/**
 * The inbox list's compact time: "09:42" today, the ISO date ("2026-10-21") before that. Local
 * time; `now` is a parameter so the rule can be tested. The shared `formatRecent`.
 */
export function shortTime(value: string | null | undefined, now: Date = new Date()): string {
  return formatRecent(value, now);
}

export { contactInitials } from '../ui/initials.ts';

/** The newest inbound message that has a categorization: what the context panel describes. */
export function newestCategorized(messages: ReadonlyArray<ThreadMessage>): ThreadMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.categorization && messageKind(message) === 'customer') return message;
  }
  return undefined;
}

/**
 * The six OTHERS piles in the words someone reading the dashboard needs. Two of them are answered
 * and four are not, so the label says which, and "why did nobody reply to this?" stops being a
 * question anybody has to ask.
 */
const OTHERS_REASON_LABELS: Record<string, string> = {
  out_of_scope: t('Out of scope, sender was told what we do supply'),
  spam: t('Spam or unrelated pitch, no reply sent'),
  greeting: t('Greeting only, no reply sent'),
  media_no_caption: t('File with no caption, sender was asked what it is for'),
  admin: t('Automated or administrative message, no reply sent'),
  unclear: t('Could not be placed, sender was asked what they need'),
};

/**
 * The turn that handed an unclear conversation to the General PIC after its clarifying questions
 * (2026-10-30), from conversation_state.escalated. The playground's simulated conversations carry
 * the same record, so both threads ask this.
 */
export type ThreadEscalation = { reason: string; asked: number; inbound_message_id: string; at?: string | null };

/** "Forwarded after 2 unanswered clarification questions" on the message whose turn did it, else null. */
export function escalatedBy(escalated: ThreadEscalation | null | undefined, messageId: string): string | null {
  if (!escalated || escalated.inbound_message_id !== messageId) return null;
  return forwardReasonLabel(escalated.reason, escalated.asked);
}

/** Why a forward went out when the reason is worth saying. Unknown codes read as words. */
export function forwardReasonLabel(reason: string | null | undefined, asked?: number | null): string | null {
  if (!reason) return null;
  if (reason === 'unclear_escalated') {
    if (!asked) return t('Forwarded after the clarifying questions went unanswered');
    return t('Forwarded after {0} unanswered clarification question{1}', asked, asked === 1 ? '' : 's');
  }
  return reason.replace(/_/g, ' ');
}

const FLAG_LABELS: Record<string, string> = {
  legal_threat_or_abuse: t('legal or abusive'),
  repeated_chasing: t('chasing again'),
  money_dispute: t('money dispute'),
  human_requested: t('wants a person'),
  employee_inquiry: t('asking about an employee'),
  misconduct_report: t('misconduct report'),
};

export function othersReasonLabel(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return OTHERS_REASON_LABELS[reason] ?? reason;
}

export function flagLabel(flag: string): string {
  return FLAG_LABELS[flag] ?? flag.replace(/_/g, ' ');
}
