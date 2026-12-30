import { Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { SESSION_STATUS, followUpRedirectHours, quietWindowFrom } from '../intake/conversation-session.service';
import { storedExamples } from '../labels/label-examples.prompt';
import { ACTIVE_CORRECTION, MANUAL_LABEL_COLUMNS, toManualLabel, type ManualLabel, type ManualLabelRow } from '../labels/manual-label';
import { openableMediaUrl } from '../pic/media-download';
import { conversationCategoryJoins } from '../reporting/conversation-category.sql';
import type { DataScope } from '../auth/departments';
import type { CarriedContext } from './carried-context';
import { customerKeySql, markEarlierRead, markRead, unreadConversations, unreadMessages } from './conversation-reads';
import { assertConversationVisible, teamInScope, categoryInScopeSql, scopeParameter } from './conversation-scope';
import { notAnsweredSql } from './reply-recovery';
import { emailLanguage, emailTeam } from '../email/email-rules';
import { splitMail } from '../email/mail-split';
import { emailReplyText } from '../email/email-text';
import { hiddenContact, identityScrubber, namelessGreeting, scrubDeep, type ContactIdentity } from './hidden-identity';
import { displayNumber } from './wa-number-mask';

/**
 * Read-only views of stored conversations for the dashboard: the session list and one session's
 * thread. Nothing here writes, sends, or touches the intake pipeline; it only reassembles what the
 * pipeline already persisted.
 */

/** The largest page the list serves, and the size it uses when none is asked for. */
export const CONVERSATION_LIST_LIMIT = 100;
export const CONVERSATION_PAGE_SIZE = 25;

/** The channels the dashboard lists apart from each other. */
export const LIST_CHANNELS = ['whatsapp', 'email'] as const;
export type ListChannel = (typeof LIST_CHANNELS)[number];

export interface ConversationListQuery {
  status?: string;
  /** 1-based. */
  page?: number;
  page_size?: number;
  /** Name, full number, category, PIC or status. */
  search?: string;
  /** Only conversations whose opening message needs manual review. */
  review_only?: boolean;
  /** Only conversations with at least one message a super admin labelled by hand. */
  manual_only?: boolean;
  /** Only conversations whose reply never arrived and that no PIC has (reply-recovery.ts). */
  not_answered?: boolean;
  /** One channel only; anything that is not a channel means all of them. */
  channel?: string;
  /**
   * The caller's departments (Tahap 2 of docs/DEPARTMENT-SCOPING-PLAN.md). Required, so no list
   * can be read without deciding what the caller may see; `{ all: true }` for everything.
   */
  scope: DataScope;
  /** The account reading the list, whose unread messages are counted. Absent for the service token. */
  reader?: string | null;
}
/** A thread keeps the newest messages when a session is longer than this. */
export const THREAD_MESSAGE_LIMIT = 500;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** deliveryKeys.reply(inboundId): the auto-reply's idempotency key and its outbound external id. */
const REPLY_KEY = new RegExp(`^reply-(${UUID})$`, 'i');
/** agentReplyKey(clientMessageId): a dashboard reply's idempotency key and its outbound external id. */
const AGENT_KEY = new RegExp(`^agent-(${UUID})$`, 'i');
/** deliveryKeys.forward(inboundId, picId). PIC_FORWARD rows are stored with message_id NULL. */
const FORWARD_KEY = new RegExp(`^forward-(${UUID})-`, 'i');
const MAX_ERROR_LENGTH = 160;
const MAX_PREVIEW_LENGTH = 140;

type Timestamp = Date | string;

export interface ConversationRow {
  id: string; status: string; channel: string; started_at: Timestamp; last_message_at: Timestamp;
  display_name: string | null; external_id: string | null;
  /** The conversation's own state: how far the SALES intake got, and what the matter is. */
  conversation_state?: {
    intake?: ThreadIntake | null; matter?: ThreadMatter | null; takeover?: ThreadTakeover | null; refined?: unknown; escalated?: unknown;
    carried?: CarriedContext | null;
  } | null;
  conversation_summary?: string | null;
  closed_at?: Timestamp | null; resolved_at?: Timestamp | null; resolved_by_name?: string | null;
  resolvable?: boolean;
  /** The conversation's own category is confidential: its sender is not named. */
  confidential?: boolean;
  /** The category the carried context came from is confidential now. */
  carried_confidential?: boolean;
}

/** The collected checklist, as the dashboard shows it. Mirrors IntakeState in the intake module. */
export interface ThreadIntake {
  /** Whose checklist it is; absent means SALES. */
  category?: string;
  scope: 'full' | 'short';
  fields: Record<string, string>;
  asked_turns: number;
  started_at: string;
  updated_at: string;
  handover_reason?: string | null;
  handed_over_at?: string | null;
  buyer_request?: string | null;
}

export interface ThreadMatter {
  category: string;
  routing_key: string;
  pic_id: string | null;
  pic_name: string | null;
  handed_over_at: string;
  contact_closed?: boolean;
}

/** Who took the conversation over from the dashboard, and when (2026-10-23). Kept after it closes. */
export interface ThreadTakeover {
  by_admin_id: string | null;
  by_email: string | null;
  by_name: string | null;
  at: string | null;
}

/** Only the fields the dashboard shows; anything else stored there stays in the database. */
export function toTakeover(value: unknown): ThreadTakeover | null {
  if (!isRecord(value)) return null;
  const text = (field: unknown) => (typeof field === 'string' && field ? field : null);
  return { by_admin_id: text(value.by_admin_id), by_email: text(value.by_email), by_name: text(value.by_name), at: text(value.at) };
}

/**
 * The customer message that said what an OTHERS conversation was about, and the matter it
 * replaced (2026-10-30). The thread marks that message "Clarified: OTHERS → SUPPLIER".
 */
export interface ThreadRefinement {
  inbound_message_id: string;
  from: string;
  to: string;
  others_reason: string | null;
  at: string | null;
}

export function toRefinement(value: unknown): ThreadRefinement | null {
  if (!isRecord(value)) return null;
  const text = (field: unknown) => (typeof field === 'string' && field ? field : null);
  const inbound = text(value.inbound_message_id);
  const from = text(value.from);
  const to = text(value.to);
  if (!inbound || !from || !to) return null;
  return { inbound_message_id: inbound, from, to, others_reason: text(value.others_reason), at: text(value.at) };
}

/**
 * The customer message whose turn handed an unclear conversation to the General PIC, after the
 * clarifying questions it had been asked (2026-10-30). The thread labels that message.
 */
export interface ThreadEscalation {
  reason: string;
  asked: number;
  inbound_message_id: string;
  at: string | null;
}

export function toEscalation(value: unknown): ThreadEscalation | null {
  if (!isRecord(value)) return null;
  const inbound = typeof value.inbound_message_id === 'string' && value.inbound_message_id ? value.inbound_message_id : null;
  const reason = typeof value.reason === 'string' && value.reason ? value.reason : null;
  if (!inbound || !reason) return null;
  const asked = Number(value.asked);
  return { reason, asked: Number.isInteger(asked) && asked >= 0 ? asked : 0, inbound_message_id: inbound, at: typeof value.at === 'string' ? value.at : null };
}

/** Who wrote an outbound message, when it was not the assistant: an admin replying from the dashboard. */
export interface MessageAuthor {
  kind: 'agent'; name: string | null; email: string | null;
  /** Sent from WhatsApp itself, or by another system on the same number; absent when sent from here. */
  via?: 'whatsapp' | 'api';
}

export function authorOf(raw: unknown): MessageAuthor | null {
  const author = isRecord(raw) && isRecord(raw.author) ? raw.author : null;
  if (!author || author.kind !== 'agent') return null;
  return {
    kind: 'agent',
    name: typeof author.name === 'string' && author.name ? author.name : null,
    email: typeof author.email === 'string' && author.email ? author.email : null,
    ...(author.via === 'whatsapp' || author.via === 'api' ? { via: author.via } : {}),
  };
}

function quietUntil(conversation: ConversationRow): string | null {
  const handedOverAt = conversation.conversation_state?.matter?.handed_over_at;
  if (conversation.status !== SESSION_STATUS.contactSent || !handedOverAt) return null;
  const from = quietWindowFrom({ handed_over_at: handedOverAt, last_message_at: conversation.last_message_at });
  const at = (from ?? NaN) + followUpRedirectHours() * 3_600_000;
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

export interface MessageRow extends Partial<ManualLabelRow> {
  id: string; created_at: Timestamp; direction: string; role: string; message_type: string;
  content: unknown; detected_language: string | null; classification: unknown; external_message_id: string | null;
  processed_in_message_id?: string | null;
  categorization_id: string | null; category: string | null; confidence: string | null; language: string | null;
  has_cv: boolean | null; needs_manual_review: boolean | null; summary: string | null;
  others_reason: string | null; flags: string[] | null; is_complaint: boolean | null;
  label_source?: string | null;
  labelled_examples?: unknown;
  held_plan?: unknown;
  routing_key: string | null; product_category: string | null;
  auto_reply_status: string | null; forward_status: string | null;
  classified_at: Timestamp | null; auto_replied_at: Timestamp | null; forwarded_at: Timestamp | null;
  pic_name: string | null; pic_category: string | null;
  total_count: string | number;
}

export interface DeliveryRow {
  id: string; message_id: string | null; idempotency_key: string; kind: string; status: string;
  attempted_at: Timestamp; error_message: string | null; gateway_tracked: boolean;
  last_ack_at: Timestamp | null; target_name: string | null;
}

interface ListRow {
  id: string; status: string; channel: string; started_at: Timestamp; last_message_at: Timestamp;
  external_id: string | null; display_name: string | null;
  last_message_direction: string | null; last_message_role: string | null; last_message_type: string | null; last_message_content: unknown;
  categorized_message_id: string | null; categorized_message_at: Timestamp | null;
  category: string | null; confidence: string | null; language: string | null; has_cv: boolean | null;
  needs_manual_review: boolean | null; summary: string | null;
  auto_reply_status: string | null; forward_status: string | null;
  classified_at: Timestamp | null; auto_replied_at: Timestamp | null; forwarded_at: Timestamp | null;
  pic_name: string | null; pic_category: string | null;
  unclassified_newer_inbound: string | number | null;
  manually_labelled?: boolean | null;
  takeover?: unknown;
  confidential?: boolean | null;
  mail_subject?: string | null; mail_count?: number | null; mail_files?: unknown;
  total_count?: string | number | null;
  thread_ids?: string[];
}

/**
 * Only the parts of a stored message that are safe to show. The stored `media_url` itself never
 * leaves the API; `file_link` is that link only when it is an https link on the media allowlist
 * that opens without a credential (INBOUND-MEDIA-PLAN §2.3), and null otherwise.
 */
export interface SafeContent {
  type: string | null; text: string | null; mime_type: string | null; has_media: boolean;
  filename: string | null; file_link: string | null;
  /** Email only: the history and signature under what was written now. */
  quoted?: string;
  /** Email only: the names of its files when there are several. */
  files?: string[];
  /** Email only. */
  mail?: MailEnvelope;
}

export interface ThreadDelivery {
  id: string;
  kind: string;
  /** The latest known state: SENT (accepted by the gateway), DELIVERED, READ, or FAILED. */
  status: string;
  attempted_at: Timestamp;
  /** When the most recent gateway receipt for this send arrived, if any did. */
  last_ack_at: Timestamp | null;
  /** False when no gateway message id was stored, so receipts can never be matched to this send. */
  gateway_tracked: boolean;
  /** The PIC a forward actually went to, which can be a fallback rather than the planned PIC. */
  target_name: string | null;
  error: string | null;
}

export interface ThreadMessage {
  id: string; created_at: Timestamp; direction: string; role: string; message_type: string;
  content: SafeContent; detected_language: string | null; classification: Record<string, unknown> | null;
  /** For an AI auto-reply: the inbound message it answers. */
  reply_to_message_id: string | null;
  /**
   * For an inbound message sent in a burst: the later message whose run processed it. Such a
   * message has no categorization of its own — it is part of that message's.
   */
  merged_into_message_id: string | null;
  /** Set on a reply an admin sent from the dashboard; null for the assistant and the customer. */
  author: MessageAuthor | null;
  /**
   * For a dashboard reply: the id the browser sent it with. A failed reply is retried with the same
   * id, so it can be retried from the thread even after the page was reloaded.
   */
  client_message_id: string | null;
  categorization: {
    category: string | null; confidence: string | null; language: string | null; has_cv: boolean; needs_manual_review: boolean;
    summary: string | null; routing_key: string | null; product_category: string | null;
    /** Why an OTHERS message was filed where it was, and so whether the sender heard anything. */
    others_reason: string | null; flags: string[]; is_complaint: boolean;
    /**
     * `conversation` when the category was taken from the conversation the message belongs to
     * rather than read from the message: a relayed follow-up, or one in the quiet window after
     * the PIC's contact was sent. `manual` when a super admin corrected it (2026-11-04).
     */
    label_source: 'classifier' | 'conversation' | 'manual' | 'recheck';
    /** For a manual label: the AI's own label, who corrected it and when, and its review status. */
    manual_label: ManualLabel | null;
    /** Approved corrections the classifier was shown as examples for this message, closest first. */
    labelled_examples: Array<{ id: string; similarity: number }>;
    pic_name: string | null; pic_category: string | null;
    auto_reply_status: string | null; forward_status: string | null;
    classified_at: Timestamp | null; auto_replied_at: Timestamp | null; forwarded_at: Timestamp | null;
    /** Email: what Settings kept from being sent, and why. */
    held: { reason: string; reply: string | null; forward_to: string | null } | null;
  } | null;
  /**
   * Delivery attempts caused by this message. An outbound auto-reply carries its AUTO_REPLY send;
   * an inbound message carries its PIC_FORWARD / PIC_CONTACT sends, which are events, not bubbles.
   */
  deliveries: ThreadDelivery[];
}

const MESSAGES_SQL = `
  SELECT * FROM (
    SELECT m.id, m.created_at, m.direction, m.role, m.message_type, m.content, m.detected_language,
           m.classification, m.external_message_id, m.processed_in_message_id,
           mc.id AS categorization_id, mc.category, mc.confidence, mc.language, mc.has_cv, mc.needs_manual_review,
           mc.summary, mc.others_reason, mc.flags, mc.is_complaint, mc.label_source, mc.labelled_examples,
           mc.routing_key, mc.product_category, mc.auto_reply_status, mc.forward_status, mc.held_plan,
           mc.classified_at, mc.auto_replied_at, mc.forwarded_at,
           pic.name AS pic_name, pic.category AS pic_category,
           ${MANUAL_LABEL_COLUMNS},
           count(*) OVER () AS total_count
    FROM conversation_messages m
    LEFT JOIN message_categorizations mc ON mc.inbound_message_id = m.id AND m.direction = 'INBOUND'
    LEFT JOIN pic_contacts pic ON pic.id = mc.pic_id
    LEFT JOIN label_corrections lc ON lc.inbound_message_id = mc.inbound_message_id AND mc.label_source = 'manual' AND ${ACTIVE_CORRECTION}
    WHERE m.conversation_id = $1
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT $2
  ) newest
  ORDER BY created_at ASC, id ASC`;

// A forward key is 'forward-' + inbound uuid + '-' + pic id, so the PIC id starts at character 46.
// The raw gateway_message_id is deliberately not selected; only whether one exists.
const DELIVERIES_SQL = `
  SELECT da.id, da.message_id, da.idempotency_key, da.kind, da.status, da.attempted_at, da.error_message,
         (da.gateway_message_id IS NOT NULL) AS gateway_tracked,
         ack.last_ack_at,
         fp.name AS target_name
  FROM delivery_attempts da
  LEFT JOIN LATERAL (
    SELECT max(e.occurred_at) AS last_ack_at
    FROM channel_webhook_events e
    WHERE e.channel = 'whatsapp' AND e.event_type = 'message.ack' AND e.external_message_id = da.gateway_message_id
  ) ack ON da.gateway_message_id IS NOT NULL
  LEFT JOIN pic_contacts fp ON da.kind <> 'AUTO_REPLY' AND fp.id::text = substring(da.idempotency_key from 46)
  WHERE da.message_id = ANY($1::uuid[])
     OR da.idempotency_key = ANY($2::text[])
     OR da.idempotency_key LIKE ANY($3::text[])
  ORDER BY da.attempted_at ASC`;

/**
 * Three steps: `summarized` works out what each conversation is (the columns the list filters on),
 * `matching` applies the status, search and review filters, and `page` cuts one page out of that,
 * newest activity first, carrying the total so the dashboard can say "page 3 of 12" (2026-10-21).
 * The per-message lookups (last message, newest categorization, pending count) run for that one
 * page only.
 *
 * Search looks at the contact's name and full number, the conversation's category and PIC, and
 * its status ("contact sent" finds CONTACT_SENT).
 *
 * Category, PIC, reply, forward and review describe the CONVERSATION (2026-10-21), the way
 * Overview and Reporting count it, not its newest message: a Sales enquiry closed by a quiet
 * "terima kasih" used to show SKIPPED / SKIPPED and no PIC although it had been answered and
 * forwarded.
 *
 *   category  the matter it was handed over or closed with, SALES while in intake, else the newest
 *             business category among its messages, else OTHERS. Once a super admin labelled any
 *             of its messages by hand (2026-11-04) the matter is not trusted: the newest business
 *             category among the current labels, else SALES while in intake, else OTHERS. One
 *             rule for the list and the reports: conversationCategoryJoins
 *             (reporting/conversation-category.sql.ts)
 *   pic       who actually received it: the PIC of the latest forward that went out, else the
 *             matter's PIC
 *   reply     FAILED while any reply is still failing, SENT once one went out, else nothing
 *   forward   UNROUTED or FAILED while any forward is still failing, so a problem is never hidden
 *             behind an older success; then SENT; COLLECTING while the intake runs; WITHHELD
 *             when the policy kept it back; else the newest message's own state
 *   review    the opening message, the first that is not a bare greeting, as Reporting judges it;
 *             a message a person labelled is not in review
 *   manual    whether any of its messages carries a manual label (the "Manually labelled" filter)
 *
 * Confidence, language, CV and summary still come from the NEWEST CATEGORIZED inbound message. A
 * newer inbound message whose worker job is pending or failed has no categorization yet; it is
 * counted in unclassified_newer_inbound rather than hidden.
 */
interface ListOptions { manualOnly: boolean; notAnswered: boolean; channel: ListChannel | null; perCustomer: boolean }

function listCtes(options: ListOptions) {
  return `
  WITH summarized AS (
    SELECT c.id, c.contact_id, c.status, c.channel, c.started_at, c.last_message_at,
           ct.external_id, ct.display_name,
           CASE WHEN agg.messages > 0 THEN labelled.category END AS category,
           CASE WHEN agg.messages > 0 THEN COALESCE(opening.needs_manual_review, false) END AS needs_manual_review,
           COALESCE(delivered.name, c.conversation_state->'matter'->>'pic_name') AS pic_name,
           COALESCE(delivered.category, CASE WHEN c.conversation_state->'matter'->>'pic_name' IS NOT NULL THEN c.conversation_state->'matter'->>'category' END) AS pic_category,
           agg.reply_sent, agg.reply_failed, agg.forward_sent, agg.forward_failed, agg.unrouted, agg.withheld,
           COALESCE(agg.manual_labels > 0, false) AS manually_labelled,
           c.conversation_state->'takeover' AS takeover
    FROM conversations c
    LEFT JOIN contacts ct ON ct.id = c.contact_id
    LEFT JOIN LATERAL (
      SELECT
        count(*)::int AS messages,
        bool_or(x.auto_reply_status = 'SENT') AS reply_sent,
        bool_or(x.auto_reply_status = 'FAILED') AS reply_failed,
        bool_or(x.forward_status = 'SENT') AS forward_sent,
        bool_or(x.forward_status = 'FAILED') AS forward_failed,
        bool_or(x.forward_status = 'UNROUTED') AS unrouted,
        bool_or(x.forward_status = 'WITHHELD') AS withheld,
        count(*) FILTER (WHERE x.label_source = 'manual')::int AS manual_labels
      FROM message_categorizations x
      WHERE x.conversation_id = c.id
    ) agg ON true
    -- labelled.category: the conversation's one category, the same rule as the reports.
    ${conversationCategoryJoins('c')}
    LEFT JOIN LATERAL (
      -- The opening as Reporting judges it (conversation-facts.sql.ts): in a conversation about a
      -- real category, its first message of a real category.
      SELECT x.needs_manual_review FROM message_categorizations x
      JOIN conversation_messages m ON m.id = x.inbound_message_id
      WHERE x.conversation_id = c.id
      ORDER BY (labelled.category <> 'OTHERS' AND x.category = 'OTHERS') ASC,
               COALESCE(x.others_reason = 'greeting', false) ASC, m.created_at ASC, m.id ASC LIMIT 1
    ) opening ON true
    LEFT JOIN LATERAL (
      SELECT dp.name, dp.category FROM message_categorizations x
      JOIN pic_contacts dp ON dp.id = x.pic_id
      WHERE x.conversation_id = c.id AND x.forward_status = 'SENT'
      ORDER BY x.forwarded_at DESC NULLS LAST LIMIT 1
    ) delivered ON true
    WHERE ($1::text IS NULL OR c.status = $1)${options.channel ? `
      AND c.channel = '${options.channel}'` : ''}${options.notAnswered ? `
      AND ${notAnsweredSql('c')}` : ''}
  ),
  matching AS (
    SELECT s.*, open_to_all.confidential FROM summarized s
    CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM message_categories hidden WHERE hidden.code = s.category AND hidden.confidential) AS confidential) open_to_all
    WHERE ($2::text IS NULL
        -- A confidential conversation is never found by who wrote it: a hit would name its sender.
        OR (NOT open_to_all.confidential AND s.display_name ILIKE $2) OR s.category ILIKE $2 OR s.pic_name ILIKE $2
        OR replace(lower(s.status), '_', ' ') ILIKE $2
        OR ($3::text IS NOT NULL AND NOT open_to_all.confidential AND s.external_id LIKE $3)
        OR (s.channel = 'email' AND NOT open_to_all.confidential AND (s.external_id ILIKE $2 OR EXISTS (
          SELECT 1 FROM conversation_messages sm WHERE sm.conversation_id = s.id AND sm.content->'mail'->>'subject' ILIKE $2))))
      AND (NOT $4::boolean OR s.needs_manual_review)
      -- The caller's departments; null is no limit. A conversation with no category yet, or an
      -- OTHERS one, is in no department, so only a caller without a limit sees it.
      AND ($5::text[] IS NULL OR ${categoryInScopeSql('s.category', '$5', 's.id')})${options.manualOnly ? `
      AND s.manually_labelled` : ''}
  ),
  -- A WhatsApp customer is one row, however often they came back (2026-12-30): their newest
  -- conversation, with the earlier ones above it in the thread. A confidential one keeps its own row:
  -- beside the others it would say who sent it. A filter looks for single conversations, so it lists those.
  customers AS (${options.perCustomer ? `
    SELECT * FROM (
      SELECT m.*, row_number() OVER customer_order AS newest_first, array_agg(m.id) OVER (PARTITION BY ${customerKeySql('m', 'm.confidential')}) AS thread_ids
      FROM matching m
      WINDOW customer_order AS (PARTITION BY ${customerKeySql('m', 'm.confidential')} ORDER BY m.started_at DESC, m.id DESC)
    ) ranked WHERE newest_first = 1` : `
    SELECT m.*, ARRAY[m.id] AS thread_ids FROM matching m`}
  )`;
}

/** How many conversations match, for a page past the end, where the page query returns no row. */
const countSql = (options: ListOptions) => `${listCtes(options)}
  SELECT count(*)::int AS total FROM customers`;

const listSql = (options: ListOptions) => `${listCtes(options)},
  page AS (
    SELECT customers.*, count(*) OVER () AS total_count
    FROM customers
    ORDER BY customers.last_message_at DESC, customers.id DESC
    LIMIT $6 OFFSET $7
  )
  SELECT p.id, p.status, p.channel, p.started_at, p.last_message_at,
         p.external_id, p.display_name,
         lm.direction AS last_message_direction, lm.role AS last_message_role,
         lm.message_type AS last_message_type, lm.content AS last_message_content,
         mc.inbound_message_id AS categorized_message_id, mc.message_created_at AS categorized_message_at,
         p.category,
         mc.confidence, mc.language, mc.has_cv,
         p.needs_manual_review,
         mc.summary,
         CASE WHEN p.reply_failed THEN 'FAILED' WHEN p.reply_sent THEN 'SENT' END AS auto_reply_status,
         CASE
           WHEN p.unrouted THEN 'UNROUTED'
           WHEN p.forward_failed THEN 'FAILED'
           WHEN p.forward_sent THEN 'SENT'
           WHEN p.status = 'INTAKE' THEN 'COLLECTING'
           WHEN p.withheld THEN 'WITHHELD'
           ELSE mc.forward_status
         END AS forward_status,
         mc.classified_at, mc.auto_replied_at, mc.forwarded_at,
         p.pic_name, p.pic_category,
         pending.unclassified_newer_inbound,
         p.takeover,
         p.manually_labelled, p.confidential,
         mail.subject AS mail_subject, mail.count AS mail_count, mail.files AS mail_files,
         p.thread_ids, p.total_count
  FROM page p
  LEFT JOIN LATERAL (
    SELECT m.direction, m.role, m.message_type, m.content
    FROM conversation_messages m
    WHERE m.conversation_id = p.id
    ORDER BY m.created_at DESC, m.id DESC LIMIT 1
  ) lm ON true
  LEFT JOIN LATERAL (
    SELECT x.inbound_message_id, x.category, x.confidence, x.language, x.has_cv, x.needs_manual_review, x.summary,
           x.auto_reply_status, x.forward_status, x.classified_at, x.auto_replied_at, x.forwarded_at, x.pic_id,
           m.created_at AS message_created_at
    FROM message_categorizations x
    JOIN conversation_messages m ON m.id = x.inbound_message_id
    WHERE x.conversation_id = p.id
    ORDER BY m.created_at DESC, m.id DESC LIMIT 1
  ) mc ON true
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS unclassified_newer_inbound
    FROM conversation_messages u
    WHERE u.conversation_id = p.id AND u.direction = 'INBOUND'
      AND (mc.message_created_at IS NULL OR u.created_at > mc.message_created_at)
      AND u.processed_in_message_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM message_categorizations ux WHERE ux.inbound_message_id = u.id)
  ) pending ON true
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS count,
           (array_agg(m.content->'mail'->>'subject' ORDER BY m.created_at, m.id) FILTER (WHERE m.content->'mail'->>'subject' <> ''))[1] AS subject,
           jsonb_agg(m.content->'attachments' ORDER BY m.created_at, m.id) FILTER (WHERE jsonb_typeof(m.content->'attachments') = 'array') AS files
    FROM conversation_messages m WHERE p.channel = 'email' AND m.conversation_id = p.id
  ) mail ON true
  ORDER BY p.last_message_at DESC, p.id DESC`;

/** What the dashboard's sidebar says about the WhatsApp line. */
export interface ChannelStatus {
  /** True only while the latest connection event says the session is `open`. */
  connected: boolean;
  /** The latest `connection_status` as stored (connecting, qr_required, open, close, logged_out); null before any event. */
  status: string | null;
  last_event_at: string | null;
}

/**
 * The most recent WhatsApp session row. ChannelMessageService keeps one row per gateway session
 * and only lets a newer `connection.update` overwrite its status, so the row with the latest event
 * is the line's current state.
 */
const CHANNEL_STATUS_SQL = `
  SELECT connection_status, last_event_at
  FROM channel_sessions
  WHERE channel = 'whatsapp'
  ORDER BY last_event_at DESC, updated_at DESC
  LIMIT 1`;

@Injectable()
export class ConversationHistoryService {
  constructor(private readonly database: DatabaseService) {}

  /** Read-only. No session row yet (no connection event ever received) reads as not connected, status null. */
  async channelStatus(): Promise<ChannelStatus> {
    const row = (await this.database.query<{ connection_status: string; last_event_at: Timestamp }>(CHANNEL_STATUS_SQL)).rows[0];
    if (!row) return { connected: false, status: null, last_event_at: null };
    return {
      connected: row.connection_status === 'open',
      status: row.connection_status,
      last_event_at: new Date(row.last_event_at).toISOString(),
    };
  }

  async list(query: ConversationListQuery) {
    const pageSize = clampInt(query.page_size, CONVERSATION_PAGE_SIZE, 1, CONVERSATION_LIST_LIMIT);
    const page = clampInt(query.page, 1, 1, 100_000);
    const search = (query.search ?? '').trim().slice(0, 100);
    // Typed text is matched literally: % and _ would otherwise act as wildcards.
    const pattern = search ? `%${search.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : null;
    const digits = search.replace(/\D/g, '');
    const values = [
      query.status || null, pattern, digits.length >= 3 ? `%${digits}%` : null, Boolean(query.review_only),
      scopeParameter(query.scope),
      pageSize, (page - 1) * pageSize,
    ];
    // Both are fixed clauses rather than parameters, so the parameters are the same either way. The
    // channel comes out of the constant list, never from the request itself.
    const options: ListOptions = { manualOnly: Boolean(query.manual_only), notAnswered: Boolean(query.not_answered), channel: LIST_CHANNELS.find((channel) => channel === query.channel) ?? null,
      perCustomer: !query.status && !query.review_only && !query.manual_only && !query.not_answered };
    const result = await this.database.query<ListRow>(listSql(options), values);
    // A page past the end returns no row to carry the total, so it is counted on its own.
    const total = result.rows.length
      ? Number(result.rows[0]!.total_count ?? 0)
      : page > 1 ? Number((await this.database.query<{ total: number }>(countSql(options), values.slice(0, 5))).rows[0]?.total ?? 0) : 0;
    const unread = query.reader && result.rows.length ? await unreadMessages(this.database, query.reader, result.rows.flatMap(threadIds)) : null;
    return {
      data: result.rows.map((row) => ({ ...toListItem(row), unread: threadIds(row).reduce((sum, id) => sum + (unread?.get(id) ?? 0), 0) })),
      meta: { page, page_size: pageSize, total, total_pages: Math.max(1, Math.ceil(total / pageSize)), count: result.rows.length },
    };
  }

  /** What the menu shows beside each channel: conversations with a message this account has not opened. */
  async unreadCounts(adminId: string | null, scope: DataScope): Promise<Record<ListChannel, number>> {
    const unread = adminId ? await unreadConversations(this.database, adminId, scope) : new Map<string, number>();
    return { whatsapp: unread.get('whatsapp') ?? 0, email: unread.get('email') ?? 0 };
  }

  /** The account has seen this conversation up to and including this message, and the customer's earlier ones with it. */
  async markRead(id: string, adminId: string, messageId: string, scope: DataScope = { all: true }) {
    await markRead(this.database, adminId, id, messageId);
    await markEarlierRead(this.database, adminId, id, scope);
  }

  /** 404 unless the caller's departments include this conversation (Tahap 2). */
  assertVisible(id: string, scope: DataScope) {
    return assertConversationVisible(this.database, id, scope);
  }

  async detail(id: string, scope: DataScope = { all: true }) {
    const conversation = (await this.database.query<ConversationRow>(
      `SELECT c.id, c.status, c.channel, c.started_at, c.last_message_at, c.conversation_state, c.conversation_summary,
              ct.display_name, ct.external_id, c.closed_at, c.resolved_at, c.resolved_by_name,
              EXISTS (SELECT 1 FROM message_categories mc WHERE mc.code = labelled.category AND mc.resolvable) AS resolvable,
              EXISTS (SELECT 1 FROM message_categories mc WHERE mc.code = labelled.category AND mc.confidential) AS confidential,
              EXISTS (SELECT 1 FROM message_categories mc
                WHERE mc.code = c.conversation_state->'carried'->>'category' AND mc.confidential) AS carried_confidential
       FROM conversations c
       LEFT JOIN contacts ct ON ct.id = c.contact_id
       ${conversationCategoryJoins('c')}
       WHERE c.id = $1`,
      [id],
    )).rows[0];
    if (!conversation) throw new NotFoundException(`Conversation ${id} not found`);

    const messages = (await this.database.query<MessageRow>(MESSAGES_SQL, [id, THREAD_MESSAGE_LIMIT])).rows;
    // Another conversation of the same person would say who this is.
    const previous = conversation.confidential ? null : await this.previous(id, scope);
    const next = conversation.confidential || conversation.channel !== 'whatsapp' ? null : await this.next(id, scope);
    if (!messages.length) return { ...buildThread(conversation, [], [], scope), previous, next };

    const inboundIds = messages.filter((message) => message.direction === 'INBOUND').map((message) => message.id);
    const deliveries = (await this.database.query<DeliveryRow>(DELIVERIES_SQL, [
      messages.map((message) => message.id),
      inboundIds.map((inboundId) => `reply-${inboundId}`),
      inboundIds.map((inboundId) => `forward-${inboundId}-%`),
    ])).rows;
    return { ...buildThread(conversation, messages, deliveries, scope), previous, next };
  }

  /** Who wrote a confidential conversation. Kept on record with whoever asked, before it is shown. */
  async identity(id: string, actor: { id: string; email: string }): Promise<ContactIdentity & { seen_before: Array<{ admin_email: string; viewed_at: Timestamp }> }> {
    const contact = (await this.database.query<ContactIdentity>(
      'SELECT ct.display_name, ct.external_id FROM conversations c JOIN contacts ct ON ct.id = c.contact_id WHERE c.id = $1', [id])).rows[0];
    if (!contact) throw new NotFoundException(`Conversation ${id} not found`);
    const seenBefore = (await this.database.query<{ admin_email: string; viewed_at: Timestamp }>(
      'SELECT admin_email, viewed_at FROM identity_views WHERE conversation_id = $1 ORDER BY viewed_at DESC LIMIT 5', [id])).rows;
    await this.database.query('INSERT INTO identity_views(conversation_id, admin_id, admin_email) VALUES ($1, $2, $3)', [id, actor.id, actor.email]);
    return { display_name: contact.display_name?.trim() || null, external_id: displayNumber(contact.external_id), seen_before: seenBefore };
  }

  /**
   * The customer's conversation before this one, for the joined thread (item 16). The scope is
   * applied to it on its own: a Sales viewer reading a customer's Sales conversation is not shown
   * that the same person also wrote to HR.
   */
  private async previous(id: string, scope: DataScope): Promise<PreviousConversation | null> {
    return (await this.database.query<PreviousConversation>(
      `SELECT c.id, c.status, c.started_at, c.last_message_at, labelled.category
       FROM conversations self
       JOIN conversations c ON c.contact_id = self.contact_id AND c.chatbot_id = self.chatbot_id
         AND (c.started_at, c.id) < (self.started_at, self.id)
       ${conversationCategoryJoins('c')}
       WHERE self.id = $1 AND ($2::text[] IS NULL OR ${categoryInScopeSql('labelled.category', '$2', 'c.id')})
         AND NOT EXISTS (SELECT 1 FROM message_categories hidden WHERE hidden.code = labelled.category AND hidden.confidential)
         AND EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id)
       ORDER BY c.started_at DESC, c.id DESC LIMIT 1`,
      [id, scopeParameter(scope)],
    )).rows[0] ?? null;
  }

  /** The customer's newest conversation, when it is not this one: the chat goes on there. Same limits as `previous`. */
  private async next(id: string, scope: DataScope): Promise<{ id: string; started_at: Timestamp } | null> {
    return (await this.database.query<{ id: string; started_at: Timestamp }>(
      `SELECT c.id, c.started_at
       FROM conversations self
       JOIN conversations c ON c.contact_id = self.contact_id AND c.chatbot_id = self.chatbot_id AND c.channel = 'whatsapp'
         AND (c.started_at, c.id) > (self.started_at, self.id)
       ${conversationCategoryJoins('c')}
       WHERE self.id = $1 AND ($2::text[] IS NULL OR ${categoryInScopeSql('labelled.category', '$2', 'c.id')})
         AND NOT EXISTS (SELECT 1 FROM message_categories hidden WHERE hidden.code = labelled.category AND hidden.confidential)
         AND EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id)
       ORDER BY c.started_at DESC, c.id DESC LIMIT 1`,
      [id, scopeParameter(scope)],
    )).rows[0] ?? null;
  }
}

/** The conversations one row of the list stands for. */
const threadIds = (row: Pick<ListRow, 'id' | 'thread_ids'>): string[] => row.thread_ids ?? [row.id];

export interface PreviousConversation { id: string; status: string; started_at: Timestamp; last_message_at: Timestamp; category: string | null }

/** The carried context, only for a caller whose departments include the category it came from. */
function carriedFor(carried: CarriedContext | null | undefined, scope: DataScope, confidential: boolean): CarriedContext | null {
  if (!carried) return null;
  const visible = scope.all ? !(scope.hide_confidential && confidential) : scope.categories.includes(carried.category) && teamInScope(scope, carried.category, carried.routing_key);
  return visible ? carried : null;
}

export function buildThread(conversation: ConversationRow, messageRows: MessageRow[], deliveryRows: DeliveryRow[], scope: DataScope = { all: true }) {
  const messages = [...messageRows].sort((a, b) => time(a.created_at) - time(b.created_at)).map(toThreadMessage);
  const byId = new Map(messages.map((message) => [message.id, message]));
  const replyByInbound = new Map(messages.filter((message) => message.reply_to_message_id).map((message) => [message.reply_to_message_id!, message]));

  for (const row of [...deliveryRows].sort((a, b) => time(a.attempted_at) - time(b.attempted_at))) {
    deliveryTarget(row, byId, replyByInbound)?.deliveries.push(toDelivery(row));
  }

  const total = Number(messageRows[0]?.total_count ?? messageRows.length);
  const thread = {
    id: conversation.id,
    status: conversation.status,
    channel: conversation.channel,
    started_at: conversation.started_at,
    last_message_at: conversation.last_message_at,
    /**
     * What the assistant collected before a salesperson took over, and who took it over. Shown
     * so "why has nobody been forwarded this yet?" has an answer on the screen rather than only
     * in the logs — while an intake runs, that is the expected state, not a stuck one.
     */
    intake: conversation.conversation_state?.intake ?? null,
    matter: conversation.conversation_state?.matter ?? null,
    /** What the customer's last conversation was about, copied in when this one started. */
    carried: conversation.confidential ? null : carriedFor(conversation.conversation_state?.carried, scope, Boolean(conversation.carried_confidential)),
    /** For a CONTACT_SENT conversation: when its quiet window ends and the sweeper closes it. */
    quiet_until: quietUntil(conversation),
    /** Who took it over from the dashboard, and when. Stays after it closes. */
    takeover: toTakeover(conversation.conversation_state?.takeover),
    closed_at: conversation.closed_at ?? null,
    /** A person marked the matter settled. Separate from closed, and cleared when the customer writes here again. */
    resolved: conversation.resolved_at ? { at: conversation.resolved_at, by_name: conversation.resolved_by_name ?? null } : null,
    /** Whether this conversation's category has the Resolved button (Category routing). */
    resolvable: Boolean(conversation.resolvable),
    /** Set when a customer message clarified this conversation out of OTHERS: which one, and into what. */
    refined: toRefinement(conversation.conversation_state?.refined),
    /** Set when the conversation went to the General PIC after its clarifying questions: which message, after how many. */
    escalated: toEscalation(conversation.conversation_state?.escalated),
    /**
     * The customer's newest message. WhatsApp only lets a business write freely within 24 hours
     * of it, so the dashboard warns before a reply that falls outside that window.
     */
    last_customer_message_at: lastInboundAt(messages),
    summary: conversation.conversation_summary || null,
    contact: {
      display_name: conversation.display_name?.trim() || null,
      external_id: displayNumber(conversation.external_id),
      /** The category is confidential, so the name and number here are stand-ins. */
      hidden: Boolean(conversation.confidential),
    },
    messages,
    meta: { message_limit: THREAD_MESSAGE_LIMIT, total_messages: total, truncated: total > messageRows.length },
  };
  if (!conversation.confidential) return thread;
  const scrub = identityScrubber({ display_name: conversation.display_name, external_id: conversation.external_id }, messages.map((message) => message.content.mail?.from_name));
  return { ...scrubDeep({ ...thread, messages: messages.map(withoutSender) }, scrub), contact: { ...hiddenContact(conversation), hidden: true } };
}

/** An email's addresses, its quoted history (which repeats them and the signature) and our "Hello Diana,". */
function withoutSender(message: ThreadMessage): ThreadMessage {
  const { quoted: _quoted, mail, ...content } = message.content;
  const ours = message.direction === 'OUTBOUND';
  const held = message.categorization?.held;
  return {
    ...message,
    content: {
      ...content, text: ours && content.text ? namelessGreeting(content.text) : content.text,
      ...(mail ? { mail: ours ? { ...mail, to: [], cc: [] } : { ...mail, from: null, from_name: null, cc: [] } } : {}),
    },
    categorization: message.categorization && held?.reply
      ? { ...message.categorization, held: { ...held, reply: namelessGreeting(held.reply) } } : message.categorization,
  };
}

/**
 * A forward belongs to the inbound message that caused it, named in its key, even if a message id
 * is ever stored on it. An auto-reply belongs to its stored outbound message, and falls back to
 * the inbound message only when the reply text was never persisted.
 */
function deliveryTarget(row: DeliveryRow, byId: Map<string, ThreadMessage>, replyByInbound: Map<string, ThreadMessage>) {
  if (row.kind !== 'AUTO_REPLY') {
    const inboundId = FORWARD_KEY.exec(row.idempotency_key)?.[1];
    if (inboundId && byId.has(inboundId)) return byId.get(inboundId);
    return row.message_id ? byId.get(row.message_id) : undefined;
  }
  if (row.message_id && byId.has(row.message_id)) return byId.get(row.message_id);
  const inboundId = REPLY_KEY.exec(row.idempotency_key)?.[1];
  return inboundId ? replyByInbound.get(inboundId) ?? byId.get(inboundId) : undefined;
}

/** What an email would have been sent, had Settings allowed it. */
function toHeldPlan(value: unknown): { reason: string; reply: string | null; forward_to: string | null } | null {
  if (!isRecord(value) || typeof value.reason !== 'string') return null;
  const text = (entry: unknown) => typeof entry === 'string' && entry ? entry : null;
  return { reason: value.reason, reply: text(value.reply), forward_to: text(value.forward_to) };
}

/** An email that was not sent, shown as the customer would have read it: greeting and signature included. */
function framed(held: ReturnType<typeof toHeldPlan>, row: MessageRow): ReturnType<typeof toHeldPlan> {
  const mail = isRecord(row.content) ? mailEnvelope(row.content) : null;
  if (!held?.reply || !mail) return held;
  return { ...held, reply: emailReplyText(held.reply, emailLanguage(row.language), mail.from_name, row.category ? emailTeam(row.category).signature : '') };
}

function toThreadMessage(row: MessageRow): ThreadMessage {
  return {
    id: row.id,
    created_at: row.created_at,
    direction: row.direction,
    role: row.role,
    message_type: row.message_type,
    content: safeContent(row.content, row.message_type),
    detected_language: row.detected_language,
    classification: isRecord(row.classification) ? row.classification : null,
    reply_to_message_id: row.direction === 'OUTBOUND' ? REPLY_KEY.exec(row.external_message_id ?? '')?.[1] ?? null : null,
    merged_into_message_id: row.direction === 'INBOUND' && row.processed_in_message_id && row.processed_in_message_id !== row.id
      ? row.processed_in_message_id : null,
    author: row.direction === 'OUTBOUND' ? authorOf(row.content) : null,
    client_message_id: row.direction === 'OUTBOUND' ? AGENT_KEY.exec(row.external_message_id ?? '')?.[1] ?? null : null,
    categorization: row.direction === 'INBOUND' && row.categorization_id ? {
      category: row.category,
      confidence: row.confidence,
      language: row.language,
      has_cv: Boolean(row.has_cv),
      needs_manual_review: Boolean(row.needs_manual_review),
      summary: row.summary,
      others_reason: row.others_reason,
      flags: row.flags ?? [],
      is_complaint: Boolean(row.is_complaint),
      label_source: row.label_source === 'manual' ? 'manual' : row.label_source === 'conversation' || row.label_source === 'recheck' ? row.label_source : 'classifier',
      manual_label: row.label_source === 'manual' ? toManualLabel({ ...row, correction_id: row.correction_id ?? null }) : null,
      labelled_examples: storedExamples({ labelled_examples: row.labelled_examples }),
      routing_key: row.routing_key,
      product_category: row.product_category,
      pic_name: row.pic_name,
      pic_category: row.pic_category,
      auto_reply_status: row.auto_reply_status,
      forward_status: row.forward_status,
      classified_at: row.classified_at,
      auto_replied_at: row.auto_replied_at,
      forwarded_at: row.forwarded_at,
      held: framed(toHeldPlan(row.held_plan), row),
    } : null,
    deliveries: [],
  };
}

function toDelivery(row: DeliveryRow): ThreadDelivery {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    attempted_at: row.attempted_at,
    last_ack_at: row.last_ack_at,
    gateway_tracked: Boolean(row.gateway_tracked),
    target_name: row.target_name,
    error: sanitizeDeliveryError(row.error_message),
  };
}

function toListItem(row: ListRow) {
  const content = row.last_message_role ? safeContent(row.last_message_content, row.last_message_type) : null;
  const item = listItem(row, content);
  if (!row.confidential) return item;
  const text = item.last_message?.text;
  return {
    ...scrubDeep({ ...item, last_message: item.last_message && { ...item.last_message, text: text && row.last_message_direction === 'OUTBOUND' ? namelessGreeting(text) : text ?? null } }, identityScrubber(row)),
    ...hiddenContact(row), identity_hidden: true,
  };
}

function listItem(row: ListRow, content: SafeContent | null) {
  return {
    id: row.id,
    status: row.status,
    channel: row.channel,
    started_at: row.started_at,
    last_message_at: row.last_message_at,
    display_name: row.display_name?.trim() || null,
    identity_hidden: false,
    external_id: displayNumber(row.external_id),
    last_message: content ? {
      direction: row.last_message_direction,
      role: row.last_message_role,
      type: content.type,
      text: content.text && content.text.length > MAX_PREVIEW_LENGTH ? `${content.text.slice(0, MAX_PREVIEW_LENGTH - 1)}…` : content.text,
      has_media: content.has_media,
      /** Written by an admin from the dashboard rather than by the assistant. */
      agent: Boolean(authorOf(row.last_message_content)),
    } : null,
    categorized_message_id: row.categorized_message_id,
    categorized_message_at: row.categorized_message_at,
    category: row.category,
    confidence: row.confidence,
    language: row.language,
    has_cv: row.has_cv,
    needs_manual_review: row.needs_manual_review,
    summary: row.summary,
    auto_reply_status: row.auto_reply_status,
    forward_status: row.forward_status,
    classified_at: row.classified_at,
    auto_replied_at: row.auto_replied_at,
    forwarded_at: row.forwarded_at,
    pic_name: row.pic_name,
    pic_category: row.pic_category,
    unclassified_newer_inbound: Number(row.unclassified_newer_inbound ?? 0),
    takeover: toTakeover(row.takeover),
    /** At least one message carries a manual label. */
    manually_labelled: Boolean(row.manually_labelled),
    ...(row.channel === 'email' ? { mail: {
      subject: row.mail_subject?.trim() || null, count: Number(row.mail_count ?? 0),
      files: (Array.isArray(row.mail_files) ? row.mail_files.flat() : []).flatMap((file) => isRecord(file) && typeof file.filename === 'string' ? [file.filename.slice(0, 255)] : []),
    } } : {}),
  };
}

function lastInboundAt(messages: ThreadMessage[]): string | null {
  let newest: number | null = null;
  for (const message of messages) {
    if (message.direction !== 'INBOUND') continue;
    const at = time(message.created_at);
    if (at && (newest === null || at > newest)) newest = at;
  }
  return newest === null ? null : new Date(newest).toISOString();
}

export function safeContent(raw: unknown, messageType: string | null): SafeContent {
  const value: Record<string, unknown> = isRecord(raw) ? raw : typeof raw === 'string' ? { text: raw } : {};
  const sent = isRecord(value.sent) && typeof value.sent.text === 'string' ? value.sent.text : null;
  // An answer by email is stored bare; what left had a greeting and a signature.
  const stored = sent ?? (typeof value.text === 'string' ? value.text : typeof value.caption === 'string' ? value.caption : null);
  const quoted = typeof value.quoted === 'string' && value.quoted ? value.quoted : null;
  // Mail taken in while the history under it was not recognised yet.
  // A colleague's own mail, sent from Gmail, has no `mail` of its own.
  const fromGmail = isRecord(value.author) && value.author.kind === 'agent' && value.author.admin_id === null;
  const split = !quoted && stored && (isRecord(value.mail) || fromGmail) ? splitMail(stored) : null;
  const text = split?.rest ? split.newest : stored;
  const history = quoted ?? split?.rest;
  return {
    type: typeof value.type === 'string' ? value.type : messageType,
    text,
    mime_type: typeof value.mime_type === 'string' ? value.mime_type.slice(0, 100) : null,
    has_media: typeof value.media_url === 'string' && value.media_url.length > 0,
    filename: typeof value.filename === 'string' && value.filename.trim() ? value.filename.trim().slice(0, 255) : null,
    file_link: openableMediaUrl(value.media_url),
    ...(history ? { quoted: history } : {}),
    ...(mailEnvelope(value) ? { mail: mailEnvelope(value)! } : {}),
    ...(Array.isArray(value.attachments) ? { files: value.attachments.flatMap((file) => isRecord(file) && typeof file.filename === 'string' ? [file.filename.slice(0, 255)] : []) } : {}),
  };
}

/** Who an email is from and to, and its subject: as received, or as it left. Null for WhatsApp. */
export interface MailEnvelope { from: string | null; from_name: string | null; to: string[]; cc: string[]; subject: string | null }

function mailEnvelope(value: Record<string, unknown>): MailEnvelope | null {
  const source = isRecord(value.sent) ? value.sent : isRecord(value.mail) ? value.mail : null;
  if (!source) return null;
  const text = (entry: unknown) => typeof entry === 'string' && entry.trim() ? entry.trim() : null;
  const list = (entry: unknown) => (Array.isArray(entry) ? entry : [entry]).flatMap((item) => text(item) ?? []);
  return { from: text(source.from), from_name: text(source.from_name), to: list(source.to), cc: list(source.cc), subject: text(source.subject) };
}

/**
 * Delivery errors are written from gateway exceptions, and GatewayRejection quotes up to 200
 * characters of the gateway's own message. That text is not ours, so anything that could be a
 * URL, a credential, a response body, or a phone number is replaced before it reaches a browser.
 */
export function sanitizeDeliveryError(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value
    .replace(/\{[\s\S]*\}/g, '[details omitted]')
    .replace(/\bhttps?:\/\/\S+/gi, '[url]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\S+@s\.whatsapp\.net/gi, '[number]')
    .replace(/\+?\d[\d\s().-]{5,}\d/g, '[number]')
    .replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.length > MAX_ERROR_LENGTH ? `${cleaned.slice(0, MAX_ERROR_LENGTH - 1)}…` : cleaned;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function time(value: Timestamp | null): number {
  return value ? new Date(value).getTime() : 0;
}

/** A whole number within bounds; anything missing or unreadable becomes the fallback. */
function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Math.trunc(Number(value));
  return Number.isFinite(parsed) && parsed >= min ? Math.min(parsed, max) : fallback;
}
