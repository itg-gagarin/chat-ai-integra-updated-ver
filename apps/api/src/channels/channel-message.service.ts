import { isStaffNumberSql } from '../settings/staff-numbers.service';
import { BadGatewayException, BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { ZodError } from 'zod';
import { QUEUES, type CategoryClassification, type IncomingMessage, type MessageCategory } from '@integra/shared';
import { DatabaseService } from '../database/database.service';
import { storedExamples } from '../labels/label-examples.prompt';
import { requestContext, updateRequestContext } from '../observability/request-context';
import {
  PENDING_TURNS_SQL, RECOVERY_FAILURES_IN_A_ROW, UNANSWERED_UNCLEAR_SQL, UNDELIVERED_NOTE, recoveryStep, resumedIntake, unansweredNote,
} from './reply-recovery';
import { ConversationAlertsService } from '../observability/conversation-alerts.service';
import { errorText, logEvent } from '../observability/structured-log';
import {
  ConversationSessionService, SESSION_STATUS, followUpRedirectHours, heldByPerson, type SessionEscalation, type SessionRefinement,
  type SessionSnapshot,
} from '../intake/conversation-session.service';
import { SALES, SalesIntakeService, heldReportIsHr, intakeCategory, type IntakeHandoverReason, type IntakeState } from '../intake/sales-intake.service';
import { PromptService } from '../prompt/prompt.service';
import { PicForwardingService, deliveryKeys, type DeliveryKind, type ForwardAttachment } from '../pic/pic-forwarding.service';
import { TestingModeService } from '../settings/testing-mode.service';
import { CARRY_DAYS, carriedContext, withCarriedNote, type ClosedConversation } from './carried-context';
import { CLOSED_CONVERSATIONS_SQL } from './carried-context.sql';
import { EmailChannelService } from '../settings/email-channel.service';
import { permittedPlan, type HeldPlan } from '../email/email-policy';
import { SessionWindowsService } from '../settings/session-windows.service';
import { sessionWindows } from '../settings/session-windows';
import { maskWaNumber } from './wa-number-mask';
import { sanitizeDeliveryError } from './conversation-history.service';
import { EmailReplyService, type SentEnvelope, type StoredFile, type StoredMail } from './email-reply.service';
import { GatewayClientService } from './gateway-client.service';
import { ContactNamesService } from './contact-names.service';
import { InboundBurstService, inboundDebounceMs } from './inbound-burst.service';
import { nonDirectChat, parseChannelRequest } from './channel-webhook.mapper';
import {
  abandonedIntake, agentReplyAllowed, clarifiedReason, closeHandsOverIntake, contactSentInTurn, takeoverHandover, type UnansweredMessage,
  deliveryStatus, escalationRecord, failedSteps, forwardAction, forwardMessage, handoverLineDue, pickOpenConversation, refinementRecord, replyDue,
  splitsIntoNewMatter, staleForwardSummary, staleHandoverMatter, staleHandoverState, staleIntakeReason, turnSession, uuidOrNull,
  type ConversationAlertReason, type ConversationHead, type DeliveryStatus,
} from './conversation-rules';
import { HR_MISCONDUCT_DESK, isMisconductDesk } from '../orchestrator/misconduct-report';

/** The delivery plan produced by the orchestrator, as it arrives over the internal HTTP hop. */
interface OrchestratorResult {
  classification?: CategoryClassification;
  route?: {
    category?: MessageCategory; pic?: { id?: string; name?: string } | null; special_action?: string | null;
    routing_key?: string; product_group?: { code: string; label: string } | null; product_fallback_reason?: string | null;
  };
  plan?: {
    auto_reply?: { send?: boolean; text?: string | null; language?: string; includes_pic_contact?: boolean; reason?: string };
    forward?: { send?: boolean; pic_id?: string | null; reason?: string; summary?: string | null };
  };
  /** What happens to the conversation: intake, handover, relay, or the pre-intake single shot. */
  conversation?: {
    mode?: 'single_shot' | 'intake_ask' | 'handover' | 'relay' | 'redirect' | 'taken_over';
    new_matter?: boolean;
    /** The matter this message clarifies (OTHERS): the conversation stays one and its matter is replaced. */
    refined_from?: MessageCategory | null;
    /** The forward carries the files sent before the conversation was clarified. */
    earlier_attachments?: boolean;
    intake_state?: IntakeState | null;
    handover_reason?: string | null;
    summary?: string | null;
    /** `conversation` when the category was taken from the conversation rather than the classifier. */
    label_source?: 'classifier' | 'conversation';
    /** This turn hands an unclear conversation to the General PIC after its clarifying questions. */
    escalation?: { reason?: string; asked?: number } | null;
    /** A person should look at this conversation now. */
    alert?: ConversationAlertReason | null;
  };
  debug?: Record<string, unknown>;
}

/**
 * The kinds of send this service records. AGENT_REPLY (migration 021) is a reply an admin typed
 * in the dashboard; it is local to the API rather than in @integra/shared, because nothing
 * outside this service writes or validates it.
 */
type ChannelDeliveryKind = DeliveryKind | 'AGENT_REPLY';

/** One processed turn, as the worker hands it over and as it is kept when a step fails. */
interface PendingTurn { inbound_message_id: string; payload: IncomingMessage; result: OrchestratorResult }

/** The signed-in admin acting on a conversation from the dashboard. */
export interface AgentActor { id: string; email: string; name: string }

/** The idempotency key of an agent reply, and the external id of its stored message. */
export const agentReplyKey = (clientMessageId: string) => `agent-${clientMessageId}`;

/**
 * SKIPPED is included for rows written before UNROUTED existed, when an unstaffed desk was
 * skipped. WITHHELD is included because the policy's judgement can be wrong about one message.
 */
const RESENDABLE_FORWARD_STATUSES: readonly string[] = ['FAILED', 'UNROUTED', 'SKIPPED', 'WITHHELD'];

/** A message as it is stored; the last two only on email. */
type StoredContent = Partial<IncomingMessage['message']> & { mail?: StoredMail; attachments?: StoredFile[] };

export const EMAIL = 'email';

/** An email the mail filters took for a customer's, ready to store. */
export interface InboundEmail {
  gmail_id: string;
  thread_id: string;
  received_at: Date;
  subject: string;
  /** What the sender wrote now, and the quoted history and signature under it. */
  text: string;
  quoted: string | null;
  mail: StoredMail;
  files: StoredFile[];
}

/** An answer someone at Integra sent from Gmail itself. */
export interface StaffEmail {
  gmail_id: string;
  thread_id: string;
  from: string;
  from_name: string | null;
  customers: string[];
  text: string;
  quoted: string | null;
  files: StoredFile[];
}

/** Who wrote a message: on email the mail's own sender, since a colleague may answer in the same thread. */
function writtenBy(content: StoredContent | null | undefined, externalId: string, displayName: string | null) {
  return content?.mail?.from
    ? { wa_number: content.mail.from, name: content.mail.from_name }
    : { wa_number: externalId, name: displayName };
}

/** Every file of one stored message; WhatsApp messages have at most one. */
function filesOf(content: StoredContent | null, type: string): ForwardAttachment[] {
  if (content?.attachments?.length) return content.attachments.map((file) => ({ ...file }));
  return content?.media_url ? [{
    type: content.type ?? type, mime_type: content.mime_type ?? null, media_url: content.media_url, filename: content.filename ?? null,
  }] : [];
}

/** Rows read for a clarified conversation's forward; the forward itself attaches at most ten. */
const FORWARD_FILES_LIMIT = 20;

/** Where a turn that moved the conversation left it: the states in which a clarification took effect. */
const MOVED_STATES: readonly string[] = ['intake', 'handed_over', 'contact_sent'];

/**
 * A retried job writes the categorization again. A label a super admin set by hand
 * (label_source = 'manual', docs/MANUAL-LABELING-PLAN.md) is kept: the classifier's second
 * reading does not overwrite a person's, and "Undo correction" still restores the first one.
 */
export const KEEP_MANUAL_LABEL = (column: string) =>
  `${column} = CASE WHEN message_categorizations.label_source = 'manual' THEN message_categorizations.${column} ELSE EXCLUDED.${column} END`;

/** A turn with a step that was not delivered. The job throws it so the queue tries again. */
export class DeliveryIncompleteError extends Error {
  constructor(inboundMessageId: string, readonly steps: readonly string[]) {
    super(`Delivery incomplete for ${inboundMessageId}: ${steps.join(', ')} failed`);
  }
}

@Injectable()
export class ChannelMessageService {
  private readonly logger = new Logger(ChannelMessageService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly gateway: GatewayClientService,
    @InjectQueue(QUEUES.incoming) private readonly queue: Queue,
    @Optional() private readonly forwarding?: PicForwardingService,
    @Optional() private readonly bursts?: InboundBurstService,
    @Optional() private readonly sessions?: ConversationSessionService,
    @Optional() private readonly intake?: SalesIntakeService,
    @Optional() private readonly prompts?: PromptService,
    @Optional() private readonly testing?: TestingModeService,
    @Optional() private readonly alerts?: ConversationAlertsService,
    @Optional() private readonly windows?: SessionWindowsService,
    @Optional() private readonly email?: EmailChannelService,
    @Optional() private readonly emailReplies?: EmailReplyService,
    @Optional() private readonly names?: ContactNamesService,
  ) {}

  async accept(input: unknown) {
    let parsed: ReturnType<typeof parseChannelRequest>;
    try {
      parsed = parseChannelRequest(input);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new BadRequestException({
          message: 'Invalid channel webhook payload',
          errors: error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
        });
      }
      throw error;
    }
    if (parsed.kind === 'message.ack') return this.acceptDeliveryAck(parsed.event);
    if (parsed.kind === 'connection.update') return this.acceptConnectionUpdate(parsed.event);
    if (parsed.kind === 'unsupported') {
      // Acknowledged on purpose. Nothing is stored, because there is no table for an event we do
      // not model, and nothing is retried, because a retry would deliver the same thing again.
      logEvent(this.logger, 'warn', 'webhook_event_unsupported', { event_type: parsed.eventType });
      return { accepted: true, processed: false, reason: 'unsupported_event', event: parsed.eventType };
    }

    const message = parsed.message;

    // Not a conversation with one buyer, so nothing in it is a lead. Checked before testing mode
    // because it is structural rather than operational: a group is never a customer, whatever the
    // allowlist says. Recorded rather than dropped silently — the message did arrive.
    const chatKind = nonDirectChat(message.sender.id);
    if (chatKind) {
      await this.recordWebhookEvent({
        eventKey: `message.ignored:${message.session_id}:${message.external_message_id}`,
        eventType: 'message.ignored',
        sessionId: message.session_id,
        messageId: message.external_message_id,
        status: chatKind,
        timestamp: message.timestamp,
        payload: { sender: message.sender.id, type: message.message.type },
      });
      logEvent(this.logger, 'warn', 'message_ignored', {
        reason: chatKind, external_message_id: message.external_message_id, sender: maskWaNumber(message.sender.id),
      });
      return { accepted: true, processed: false, reason: chatKind, event: 'message', external_message_id: message.external_message_id };
    }

    // Testing mode, checked before anything is stored or queued. A refused message leaves a
    // webhook record and nothing else: no conversation, no classification, no reply, no forward.
    // Switching testing mode off later does not process it — it was never taken in.
    const decision = this.testing ? await this.testing.allows(message.sender.id) : { allowed: true as const };
    if (!decision.allowed) {
      await this.recordWebhookEvent({
        eventKey: `message.ignored:${message.session_id}:${message.external_message_id}`,
        eventType: 'message.ignored',
        sessionId: message.session_id,
        messageId: message.external_message_id,
        status: 'testing_mode',
        timestamp: message.timestamp,
        payload: { sender: message.sender.id, type: message.message.type },
      });
      logEvent(this.logger, 'warn', 'message_ignored', {
        reason: decision.reason, external_message_id: message.external_message_id, sender: maskWaNumber(message.sender.id),
      });
      return { accepted: true, processed: false, reason: decision.reason, event: 'message', external_message_id: message.external_message_id };
    }

    return this.store(message);
  }

  /**
   * An email from a customer. The mail filters have already decided that it is one, and it goes on
   * as a WhatsApp message would. One Gmail thread holds one open conversation, whoever in the
   * thread wrote, and the subject opens the text of the first message.
   */
  async acceptEmail(input: InboundEmail) {
    const first = input.files[0];
    const subject = input.subject.trim();
    const file = first ? { type: first.type, media_url: first.media_url, mime_type: first.mime_type, filename: first.filename } : { type: 'text' };
    return this.store({
      channel: EMAIL, session_id: input.thread_id, external_message_id: input.gmail_id,
      sender: { id: input.mail.from, ...(input.mail.from_name ? { name: input.mail.from_name } : {}) },
      message: { ...file, text: input.text } as IncomingMessage['message'],
      timestamp: input.received_at.toISOString(),
    }, (opens) => ({
      ...file, text: opens && subject ? `Subject: ${subject}\n\n${input.text}`.trim() : input.text, mail: input.mail,
      ...(input.quoted ? { quoted: input.quoted } : {}),
      ...(input.files.length > 1 ? { attachments: input.files } : {}),
    }));
  }

  /** The name the gateway gave since the message was queued, for the PIC's email. */
  private async contactName(message: IncomingMessage): Promise<string | null> {
    if (!this.names) return null;
    const row = (await this.database.query<{ display_name: string | null }>(
      'SELECT display_name FROM contacts WHERE channel = $1 AND external_id = $2', [message.channel, message.sender.id])).rows[0];
    return row?.display_name?.trim() || null;
  }

  /**
   * Stores one inbound message with its contact and conversation, and queues it. `content` is what
   * the message keeps, told whether it opens a conversation; without it, the message as received.
   */
  private async store(message: IncomingMessage, content: (opens: boolean) => unknown = () => message.message) {
    await this.windows?.refresh();
    let unnamed: string | null = null;
    try {
      const stored = await this.database.transaction(async (client) => {
        const chatbot = await client.query<{ id: string }>(`SELECT id FROM chatbots WHERE code='INTEGRA_DEFAULT'`);
        const contact = await client.query<{ id: string; display_name?: string | null }>(`INSERT INTO contacts(channel,external_id,display_name,is_staff) VALUES($1,$2,$3,$1='whatsapp' AND ${isStaffNumberSql('$2')})
          ON CONFLICT(channel,external_id) DO UPDATE SET display_name=COALESCE(EXCLUDED.display_name,contacts.display_name),updated_at=now() RETURNING id,display_name`,
          [message.channel, message.sender.id, message.sender.name ?? null]);
        // The open conversation, if there is one, chosen by pickOpenConversation — the rule the
        // playground simulation applies too. A CONTACT_SENT conversation counts as open only while
        // its quiet window lasts: one the sweeper has not reached yet is already over, and the
        // message starts a fresh enquiry rather than being filed silently under the old one.
        const candidates = await client.query<ConversationHead>(`SELECT id,status,started_at,last_message_at,
            conversation_state->'matter'->>'handed_over_at' AS handed_over_at
          FROM conversations
          WHERE chatbot_id=$1 AND ${message.channel === EMAIL ? `($2::uuid IS NOT NULL AND channel='email')` : 'contact_id=$2'} AND external_session_id=$3 AND status <> 'CLOSED'
          ORDER BY started_at DESC LIMIT 50`, [chatbot.rows[0]!.id, contact.rows[0]!.id, message.session_id]);
        const existing = pickOpenConversation(candidates.rows, new Date(), followUpRedirectHours());
        // A new conversation starts with what the customer's last one was about (item 16): as
        // background for the model and the PIC, never as answers.
        const carried = existing ? null : carriedContext(
          (await client.query<ClosedConversation>(CLOSED_CONVERSATIONS_SQL, [chatbot.rows[0]!.id, contact.rows[0]!.id, CARRY_DAYS])).rows, new Date());
        const conversation = existing ?? (await client.query<{ id: string; status: string }>(`INSERT INTO conversations(chatbot_id,contact_id,channel,external_session_id,conversation_state) VALUES($1,$2,$3,$4,$5) RETURNING id,status`, [chatbot.rows[0]!.id, contact.rows[0]!.id, message.channel, message.session_id, JSON.stringify(carried ? { carried } : {})])).rows[0]!;
        const inserted = await client.query<{ id: string }>(`INSERT INTO conversation_messages(conversation_id,channel,external_message_id,direction,role,message_type,content)
          VALUES($1,$2,$3,'INBOUND','USER',$4,$5) RETURNING id`, [conversation.id, message.channel, message.external_message_id, message.message.type, JSON.stringify(content(!existing))]);
        // The customer wrote again, so whatever was marked settled here is open once more.
        await client.query('UPDATE conversations SET last_message_at=$2, resolved_at=NULL, resolved_by=NULL, resolved_by_name=NULL WHERE id=$1', [conversation.id, message.timestamp]);
        if (message.channel === 'whatsapp' && !contact.rows[0]!.display_name?.trim()) unnamed = contact.rows[0]!.id;
        return { conversation_id: conversation.id, conversation_status: conversation.status, message_id: inserted.rows[0]!.id };
      });
      if (unnamed) void this.names?.lookup(unnamed, message.sender.id);
      // One correlation id per inbound message: the webhook request's own, carried in the job so
      // the worker sends it on every hop and every model call for this message is filed under it.
      // A webhook carries one message, so the request's id is already that message's.
      const correlationId = requestContext()?.correlation_id ?? randomUUID();
      updateRequestContext({ conversation_id: stored.conversation_id, inbound_message_id: stored.message_id });
      const jobId = `incoming-${message.channel}-${message.external_message_id}`;
      // Delayed so a customer typing several bubbles is processed once, after they pause: each
      // job that finds a newer unprocessed message in its conversation steps aside for it
      // (InboundBurstService.claim).
      await this.queue.add('process-incoming', { ...stored, payload: message, correlation_id: correlationId }, { jobId, delay: inboundDebounceMs(), attempts: 4, backoff: { type: 'exponential', delay: 1000 }, removeOnComplete: 500, removeOnFail: 1000 });
      logEvent(this.logger, 'info', 'message_accepted', {
        correlation_id: correlationId, conversation_id: stored.conversation_id, inbound_message_id: stored.message_id,
        job_id: jobId, type: message.message.type,
      });
      return { accepted: true, duplicate: false, event: 'message', ...stored };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') return { accepted: true, duplicate: true, event: 'message', external_message_id: message.external_message_id };
      throw error;
    }
  }

  /**
   * An answer sent from Gmail instead of the dashboard, stored as a staff message. When the channel
   * is live it also takes the conversation over, as an answer from the dashboard would: the person
   * who wrote is handling it. While it only reads, other tools may still answer from this mailbox,
   * so nothing is taken over. Returns null when no conversation matches.
   */
  async recordStaffEmail(input: StaffEmail): Promise<{ conversation_id: string; taken_over: boolean } | null> {
    const conversation = (await this.database.query<{ id: string; status: string }>(
      `SELECT c.id, c.status FROM conversations c JOIN contacts ct ON ct.id = c.contact_id
       WHERE c.channel = 'email' AND (c.external_session_id = $1 OR (c.status <> 'CLOSED' AND ct.external_id = ANY($2::text[])))
       ORDER BY (c.external_session_id = $1) DESC, c.started_at DESC LIMIT 1`,
      [input.thread_id, input.customers],
    )).rows[0];
    if (!conversation) return null;
    const first = input.files[0];
    const inserted = await this.database.query<{ id: string }>(
      `INSERT INTO conversation_messages(conversation_id,channel,external_message_id,direction,role,message_type,content)
       VALUES($1,'email',$2,'OUTBOUND','ASSISTANT',$3,$4)
       ON CONFLICT (channel, external_message_id) WHERE external_message_id IS NOT NULL DO NOTHING RETURNING id`,
      [conversation.id, input.gmail_id, first?.type ?? 'text', JSON.stringify({
        ...(first ?? { type: 'text' }), text: input.text, ...(input.quoted ? { quoted: input.quoted } : {}),
        author: { kind: 'agent', admin_id: null, email: input.from, name: input.from_name ?? input.from },
      })],
    );
    if (!inserted.rows[0]) return { conversation_id: conversation.id, taken_over: false };
    await this.database.query('UPDATE conversations SET last_message_at = now() WHERE id = $1', [conversation.id]);
    let taken = false;
    if (conversation.status !== 'CLOSED' && (await this.email?.get())?.mode === 'live') {
      const result = await this.sessions?.takeOver(conversation.id, { id: 'gmail', email: input.from, name: input.from_name ?? input.from });
      taken = result?.outcome === 'taken_over';
    }
    logEvent(this.logger, 'info', 'staff_email_recorded', { conversation_id: conversation.id, message_id: inserted.rows[0].id, taken_over: taken });
    return { conversation_id: conversation.id, taken_over: taken };
  }

  /** Mail that is not a customer's: recorded with the reason, never processed. */
  async ignoreEmail(input: { gmail_id: string; thread_id: string; received_at: Date; from: string | null; subject: string; reason: string }): Promise<void> {
    await this.recordWebhookEvent({
      channel: EMAIL, eventKey: `email.ignored:${input.gmail_id}`, eventType: 'message.ignored', sessionId: input.thread_id,
      messageId: input.gmail_id, status: input.reason, timestamp: input.received_at.toISOString(),
      payload: { sender: input.from, subject: input.subject.slice(0, 200) },
    });
  }

  /** The one place a customer is written to, by the channel the conversation is on. */
  private async deliver(input: {
    channel: string; conversation_id: string; inbound_message_id: string | null; to: string; text: string; key: string;
    automatic?: { language: string | null | undefined };
  }): Promise<{ status: number; body: unknown; sent?: SentEnvelope }> {
    if (input.channel === EMAIL) {
      if (!this.emailReplies) throw new Error('Email replies are not available on this server');
      return this.emailReplies.send(input);
    }
    const recipient = input.to.includes('@') ? input.to : `${input.to}@s.whatsapp.net`;
    return this.gateway.send({ to: recipient, type: 'text', text: input.text }, input.key);
  }

  private endpoint(channel: string): string {
    return channel === EMAIL ? this.emailReplies?.endpoint() ?? '' : process.env.WA_GATEWAY_BASE_URL ?? '';
  }

  /**
   * Closing a conversation by hand from the dashboard.
   *
   * An intake still collecting is handed over first. Its answers describe a real enquiry that
   * has deliberately not been forwarded yet, and the sweeper only ever looks at conversations
   * still marked INTAKE — so closing one without this would put a lead beyond the reach of the
   * one thing built to rescue it.
   */
  async closeConversation(conversationId: string) {
    if (this.sessions && this.intake) {
      const session = await this.sessions.load(conversationId);
      if (session && closeHandsOverIntake(session)) {
        try {
          await this.handOverStaleIntake(session, 'staff_replied', new Date(), { notifyBuyer: false });
        } catch (error) {
          logEvent(this.logger, 'error', 'intake_handover_failed', { conversation_id: conversationId, when: 'closing', error: errorText(error) });
        }
      }
    }
    const result = await this.database.query<{ id: string; status: string }>(`UPDATE conversations
      SET status='CLOSED',handoff_status=false
      WHERE id=$1
      RETURNING id,status`, [conversationId]);
    if (!result.rows[0]) throw new NotFoundException(`Conversation ${conversationId} not found`);
    return result.rows[0];
  }

  /**
   * An admin takes the conversation over from the dashboard (2026-10-23). From here the assistant
   * sends nothing for it — no reply, no PIC forward, no intake question, no handover line — until
   * a person closes it or hands it back (handBackConversation).
   */
  async takeOverConversation(conversationId: string, actor: AgentActor) {
    if (!this.sessions) throw new ConflictException('Take over is not available on this server');
    const result = await this.sessions.takeOver(conversationId, actor);
    if (result.outcome === 'missing') throw new NotFoundException(`Conversation ${conversationId} not found`);
    if (result.outcome === 'closed') throw new ConflictException('This conversation is closed. A closed conversation cannot be taken over.');
    if (result.outcome === 'not_allowed') throw new ConflictException(`A ${result.status} conversation cannot be taken over`);
    return { id: conversationId, status: result.status, takeover: result.takeover, already: result.outcome === 'already' };
  }

  /** The assistant holds the conversation again, from the customer's next message (2026-12-29). Nothing is sent. */
  async handBackConversation(conversationId: string, actor: AgentActor) {
    if (!this.sessions) throw new ConflictException('Handing back is not available on this server');
    const result = await this.sessions.handBack(conversationId, actor);
    if (result.outcome === 'missing') throw new NotFoundException(`Conversation ${conversationId} not found`);
    if (result.outcome === 'not_taken_over') throw new ConflictException('This conversation is not taken over, so there is nothing to hand back.');
    return { id: conversationId, status: result.status, takeover: null };
  }

  /**
   * A reply typed by the admin who holds the conversation, sent from the business WhatsApp number
   * through the same gateway as the auto-reply (2026-10-23).
   *
   * Idempotent on `client_message_id`, which the browser makes once per reply and reuses on a
   * retry: the stored message and the delivery attempt are both keyed on it, and a send is claimed
   * before it is made, so a double click or a resubmitted request never reaches the customer
   * twice. A failed send is stored as FAILED and can be retried with the same id.
   */
  async replyAsAgent(conversationId: string, input: { text: string; client_message_id: string }, actor: AgentActor) {
    const text = input.text.trim();
    const key = agentReplyKey(input.client_message_id);

    const conversation = (await this.database.query<{ id: string; status: string; channel: string; external_id: string | null }>(
      `SELECT c.id, c.status, c.channel, ct.external_id
       FROM conversations c LEFT JOIN contacts ct ON ct.id = c.contact_id
       WHERE c.id = $1`,
      [conversationId],
    )).rows[0];
    if (!conversation) throw new NotFoundException(`Conversation ${conversationId} not found`);

    // A reply that already left is answered as such whatever happened to the conversation since:
    // the browser is only asking again because it never saw the first answer.
    const earlier = (await this.database.query<{ id: string; conversation_id: string; created_at: Date | string; status: string | null }>(
      `SELECT m.id, m.conversation_id, m.created_at, da.status
       FROM conversation_messages m
       LEFT JOIN delivery_attempts da ON da.idempotency_key = $2 AND da.kind = 'AGENT_REPLY'
       WHERE m.channel = $1 AND m.external_message_id = $2`,
      [conversation.channel, key],
    )).rows[0];
    if (earlier && earlier.conversation_id !== conversationId) {
      throw new ConflictException('This client_message_id was already used in another conversation');
    }
    if (earlier && earlier.status && earlier.status !== 'FAILED') {
      return this.agentReplyResult(earlier.id, earlier.created_at, earlier.status, true);
    }

    if (!agentReplyAllowed(conversation.status)) {
      throw new ConflictException('Replies can only be sent from the dashboard while the conversation is taken over');
    }
    if (!conversation.external_id) throw new ConflictException('This conversation has no customer number to reply to');

    // Development guard: the configured gateway is the production customer line, so a server that
    // is not production replies only to the team's testing-mode numbers, whether testing mode is
    // switched on or not.
    // Email has its own switch, off on every server until a super admin turns it on.
    if (conversation.channel === EMAIL) {
      if ((await this.email?.get())?.mode !== 'live') {
        throw new ConflictException('Email replies are off. A super admin sets the email channel to live in Settings');
      }
    } else if (process.env.NODE_ENV !== 'production' && !(this.testing && await this.testing.listed(conversation.external_id))) {
      throw new ConflictException('Replies from a development server only go to testing-mode numbers');
    }

    const stored = (await this.database.query<{ id: string; created_at: Date | string; content: { text?: unknown } | null }>(
      `INSERT INTO conversation_messages(conversation_id,channel,external_message_id,direction,role,message_type,content)
       VALUES($1,$2,$3,'OUTBOUND','ASSISTANT','text',$4)
       ON CONFLICT (channel, external_message_id) WHERE external_message_id IS NOT NULL
         DO UPDATE SET content = conversation_messages.content
       RETURNING id, created_at, content`,
      [conversationId, conversation.channel, key, JSON.stringify({
        type: 'text', text,
        author: { kind: 'agent', admin_id: actor.id, email: actor.email, name: actor.name },
      })],
    )).rows[0]!;
    // A retry sends what was stored the first time, not whatever the second request carried.
    const body = typeof stored.content?.text === 'string' ? stored.content.text : text;

    // Claim the send. Only a new attempt, a FAILED one, or one stuck in flight for minutes may
    // proceed; a concurrent duplicate finds the claim taken and does not send.
    const claimed = await this.database.query<{ id: string }>(
      `INSERT INTO delivery_attempts(message_id, idempotency_key, endpoint, status, kind)
       VALUES ($1, $2, $3, 'PENDING', 'AGENT_REPLY')
       ON CONFLICT (idempotency_key, kind) DO UPDATE SET status = 'PENDING', error_message = NULL, attempted_at = now()
         WHERE delivery_attempts.status = 'FAILED'
            OR (delivery_attempts.status = 'PENDING' AND delivery_attempts.attempted_at < now() - interval '2 minutes')
       RETURNING id`,
      [stored.id, key, this.endpoint(conversation.channel)],
    );
    if (!claimed.rows[0]) {
      const current = (await this.database.query<{ status: string }>(
        `SELECT status FROM delivery_attempts WHERE idempotency_key = $1 AND kind = 'AGENT_REPLY'`, [key],
      )).rows[0];
      return this.agentReplyResult(stored.id, stored.created_at, current?.status ?? 'PENDING', true);
    }

    const endpoint = this.endpoint(conversation.channel);
    try {
      const response = await this.deliver({
        channel: conversation.channel, conversation_id: conversationId, inbound_message_id: null, to: conversation.external_id, text: body, key,
      });
      await this.recordEnvelope(stored.id, response);
      await this.recordDelivery(key, 'AGENT_REPLY', 'SENT', stored.id, { endpoint, responseCode: response.status, gatewayMessageId: this.gatewayMessageId(response.body) });
      logEvent(this.logger, 'info', 'agent_reply_sent', { conversation_id: conversationId, message_id: stored.id, by: actor.id });
      return this.agentReplyResult(stored.id, stored.created_at, 'SENT', false);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await this.recordDelivery(key, 'AGENT_REPLY', 'FAILED', stored.id, { endpoint, error: detail });
      logEvent(this.logger, 'error', 'agent_reply_failed', { conversation_id: conversationId, idempotency_key: key, error: detail });
      throw new BadGatewayException({
        message: `${conversation.channel === EMAIL ? 'Gmail' : 'WhatsApp'} did not accept the reply: ${sanitizeDeliveryError(detail) ?? 'gateway error'}`,
        message_id: stored.id,
        status: 'FAILED',
      });
    }
  }

  private agentReplyResult(id: string, createdAt: Date | string, status: string, duplicate: boolean) {
    return { message_id: id, created_at: new Date(createdAt).toISOString(), status, duplicate };
  }

  private async recordWebhookEvent(input: {
    channel?: string;
    eventKey: string;
    eventType: string;
    sessionId: string;
    messageId?: string;
    status: string;
    timestamp: string;
    payload: unknown;
  }): Promise<boolean> {
    const result = await this.database.query<{ id: string }>(`INSERT INTO channel_webhook_events(channel,event_key,event_type,external_session_id,external_message_id,status,payload,occurred_at)
      VALUES($8,$1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(event_key) DO NOTHING RETURNING id`, [input.eventKey, input.eventType, input.sessionId, input.messageId ?? null, input.status, JSON.stringify(input.payload), input.timestamp, input.channel ?? 'whatsapp']);
    return Boolean(result.rows[0]);
  }

  private async acceptDeliveryAck(event: { event: 'message.ack'; sessionId: string; messageId: string; status: 'failed' | 'sent' | 'delivered' | 'read'; timestamp: string }) {
    const inserted = await this.recordWebhookEvent({
      eventKey: `${event.event}:${event.sessionId}:${event.messageId}:${event.status}`,
      eventType: event.event,
      sessionId: event.sessionId,
      messageId: event.messageId,
      status: event.status,
      timestamp: event.timestamp,
      payload: event,
    });
    if (!inserted) return { accepted: true, duplicate: true, event: event.event, message_id: event.messageId, status: event.status };

    const updated = await this.database.query<{ id: string }>(`UPDATE delivery_attempts
      SET status = CASE
        WHEN status='FAILED' OR $2='FAILED' THEN $2
        WHEN (CASE status WHEN 'READ' THEN 4 WHEN 'DELIVERED' THEN 3 WHEN 'SENT' THEN 2 ELSE 0 END)
           <= (CASE $2 WHEN 'READ' THEN 4 WHEN 'DELIVERED' THEN 3 WHEN 'SENT' THEN 2 ELSE 0 END) THEN $2
        ELSE status END
      WHERE gateway_message_id=$1 RETURNING id`, [event.messageId, event.status.toUpperCase()]);
    return { accepted: true, duplicate: false, event: event.event, message_id: event.messageId, status: event.status, matched_delivery: Boolean(updated.rows[0]) };
  }

  private async acceptConnectionUpdate(event: { event: 'connection.update'; sessionId: string; status: 'connecting' | 'qr_required' | 'open' | 'close' | 'logged_out'; timestamp: string }) {
    const inserted = await this.recordWebhookEvent({
      eventKey: `${event.event}:${event.sessionId}:${event.status}:${event.timestamp}`,
      eventType: event.event,
      sessionId: event.sessionId,
      status: event.status,
      timestamp: event.timestamp,
      payload: event,
    });
    if (!inserted) return { accepted: true, duplicate: true, event: event.event, session_id: event.sessionId, status: event.status };

    await this.database.query(`INSERT INTO channel_sessions(channel,external_session_id,connection_status,last_event_at)
      VALUES('whatsapp',$1,$2,$3)
      ON CONFLICT(channel,external_session_id) DO UPDATE SET
        connection_status=CASE WHEN EXCLUDED.last_event_at >= channel_sessions.last_event_at THEN EXCLUDED.connection_status ELSE channel_sessions.connection_status END,
        last_event_at=GREATEST(channel_sessions.last_event_at,EXCLUDED.last_event_at),updated_at=now()`, [event.sessionId, event.status, event.timestamp]);
    return { accepted: true, duplicate: false, event: event.event, session_id: event.sessionId, status: event.status };
  }

  /**
   * Carries out the orchestrator's delivery plan for one inbound message, in order:
   *   record the categorization
   *   -> auto-reply to the sender (unless the category has none; the PIC's contact details are
   *      already inside that text, so there is no second message)
   *   -> forward the content to the PIC
   *   -> record the delivery outcome.
   *
   * Every step is independently idempotent and every failure is recorded rather than thrown, so
   * a retried job re-attempts only what actually failed and never duplicates what succeeded.
   * The job still throws at the end if anything is outstanding, so BullMQ retries it.
   */
  async complete(input: { conversation_id: string; inbound_message_id: string; payload: IncomingMessage; result: OrchestratorResult }) {
    const read = this.readPlan(input.result);
    const { classification, route } = read;
    let { plan } = read;
    if (!classification) return { completed: false, reason: 'no_classification' };
    let session: NonNullable<OrchestratorResult['conversation']> = input.result.conversation ?? { mode: 'single_shot' as const };

    // Race guard (2026-10-23): an admin may have taken the conversation over while this message
    // waited in the queue or while the model was thinking. The plan was made for a conversation
    // the assistant still owned, so it is re-checked here, and again right before each send.
    let heldPlan: HeldPlan | null = null;
    let heldByAgent = session.mode === 'taken_over' || await this.takenOver(input.conversation_id);

    // Email sends only what Settings allows for this category. What is held back is kept with the
    // message, so the dashboard shows what would have gone out. When nothing may leave, the
    // conversation does not move either: nobody was asked and nobody was told.
    if (input.payload.channel === EMAIL && !heldByAgent) {
      const permission = await this.email?.permission(classification.category, input.conversation_id, input.inbound_message_id)
        ?? { forward: false, reply: false, reason: 'email_off' as const };
      const permitted = permittedPlan(plan, session, route, permission, new Date());
      plan = permitted.plan;
      session = permitted.session;
      if (permitted.blocked) {
        await this.recordCategorization(input.conversation_id, input.inbound_message_id, classification, null, route, session.label_source);
        await this.recordHeldPlan(input.inbound_message_id, permitted.held);
        await this.updateCategorizationStatus(input.inbound_message_id, { auto_reply: 'SKIPPED', forward: 'SKIPPED' }, null);
        logEvent(this.logger, 'info', 'email_held', { conversation_id: input.conversation_id, inbound_message_id: input.inbound_message_id, category: classification.category, reason: permission.reason });
        return { completed: true, message_id: null, auto_reply: 'SKIPPED' as DeliveryStatus, forward: 'SKIPPED' as DeliveryStatus, held: permission.reason };
      }
      heldPlan = permitted.held;
    }

    // The sender changed the subject, so this burst belongs in a conversation of its own before
    // anything is recorded against the one a PIC already owns. An intake that was still running
    // in that conversation is handed over first: the answers already given describe a real
    // enquiry, and closing the conversation around them would lose it. Never while a person
    // holds the conversation: they read the whole exchange, whatever it turns to.
    const conversationId = this.sessions && splitsIntoNewMatter({ new_matter: session.new_matter, held: heldByAgent })
      ? await this.handOverAndMove(input.conversation_id, input.inbound_message_id)
      : input.conversation_id;
    input = { ...input, conversation_id: conversationId };

    const picId = plan.forward?.pic_id ?? null;
    // Held by a person, nobody is sent it, so no PIC is named on the record.
    await this.recordCategorization(conversationId, input.inbound_message_id, classification, heldByAgent ? null : picId, route, session.label_source);
    if (heldPlan) await this.recordHeldPlan(input.inbound_message_id, heldPlan);

    const sender = { wa_number: input.payload.sender.id, name: input.payload.sender.name ?? await this.contactName(input.payload) };
    const outcome = {
      auto_reply: 'SKIPPED' as DeliveryStatus,
      forward: 'SKIPPED' as DeliveryStatus,
    };
    let outboundMessageId: string | null = null;

    // 1. Auto-reply to the sender, carrying the PIC's contact details inside it. OTHERS has none.
    if (replyDue(plan, heldByAgent)) {
      heldByAgent = await this.takenOver(conversationId);
      if (!heldByAgent) {
        outboundMessageId = await this.persistAssistantMessage(input, plan.auto_reply!.text!, classification);
        outcome.auto_reply = await this.sendAutoReply(input, plan.auto_reply!.text!, outboundMessageId);
      }
    }

    // 2. Forward the content to the desk the orchestrator routed to — a SALES product desk when
    //    one was chosen. Every category forwards, JOB included, with or without a CV; the one
    //    exception is an OTHERS reason the policy keeps on the dashboard, recorded as WITHHELD.
    let deliveredPicId: string | null = null;
    let deliveredPicName: string | null = null;
    // While a person holds the conversation the forward stays SKIPPED: paused on purpose, not
    // failed, so nothing retries it and nothing asks for attention.
    const forwarding = forwardAction(plan, heldByAgent);
    if (forwarding === 'withhold') {
      outcome.forward = 'WITHHELD';
    } else if (forwarding === 'send' && this.forwarding) {
      // Re-checked here too: taken over between the reply and the forward, the PIC is not sent it.
      heldByAgent = await this.takenOver(conversationId);
      if (!heldByAgent) {
        // A conversation clarified from OTHERS: the desk that now owns it also gets the files the
        // customer sent before explaining them, which so far only the General PIC has (2026-10-30).
        const files = await this.filesToForward(input.payload.channel, conversationId, input.inbound_message_id, Boolean(session.earlier_attachments));
        const delivery = await this.forwarding.forwardToCategory(forwardMessage({
          inbound_message_id: input.inbound_message_id, conversation_id: conversationId, message: input.payload.message,
          classification, route, pic_id: picId, intake_summary: plan.forward!.summary, attachments: files, alert: session.alert,
        }), sender);
        outcome.forward = deliveryStatus(delivery);
        if (outcome.forward === 'SENT') {
          deliveredPicId = delivery.pic?.id ?? null;
          deliveredPicName = delivery.pic?.name ?? null;
        }
      }
    }

    await this.updateCategorizationStatus(input.inbound_message_id, outcome, deliveredPicId);

    // 3. Move the conversation itself along: still collecting, handed to a PIC, or unchanged
    //    because a PIC already had it. A handover whose reply gave the customer the PIC's contact
    //    moves to CONTACT_SENT, where follow-ups are filed but neither answered nor forwarded until
    //    the sweeper closes it (2026-10-19); one without a contact stays open to relay follow-ups
    //    until a person closes it or its relay window runs out.
    const failed = failedSteps(outcome);
    // The customer explained an OTHERS conversation: the same conversation now holds this matter,
    // recorded with whatever this turn moves it to — and only once it actually moves.
    const refined = session.refined_from && !heldByAgent && !failed.length && this.sessions
      ? refinementRecord({
          from: session.refined_from, to: classification.category, inbound_message_id: input.inbound_message_id,
          others_reason: await this.clarifiedReason(conversationId, input.inbound_message_id), now: new Date(),
        })
      : null;
    // The questions ran out and the General PIC has it now (2026-10-30): recorded with the handover,
    // so the thread can say why this conversation was forwarded.
    const escalated = session.escalation && !heldByAgent && !failed.length
      ? escalationRecord({ asked: session.escalation.asked ?? 0, inbound_message_id: input.inbound_message_id, now: new Date() })
      : null;
    // A person holds it now: the conversation is theirs to move, not the assistant's.
    const sessionState = heldByAgent ? 'taken_over' : await this.advanceSession(conversationId, session, classification, route, outcome, failed, {
      pic_id: deliveredPicId ?? picId, pic_name: deliveredPicName ?? route?.pic?.name ?? null,
    }, contactSentInTurn(plan, outcome), refined, escalated);

    if (escalated && MOVED_STATES.includes(sessionState)) {
      logEvent(this.logger, 'info', 'unclear_escalated', {
        conversation_id: conversationId, inbound_message_id: input.inbound_message_id, asked: escalated.asked,
        forward: outcome.forward, pic: deliveredPicName, session_state: sessionState,
      });
    }
    if (refined && MOVED_STATES.includes(sessionState)) {
      logEvent(this.logger, 'info', 'conversation_refined', {
        conversation_id: conversationId, inbound_message_id: input.inbound_message_id,
        from: refined.from, others_reason: refined.others_reason, to: refined.to, session_state: sessionState,
      });
    }
    logEvent(this.logger, 'info', 'channel_complete', {
      conversation_id: conversationId, inbound_message_id: input.inbound_message_id,
      category: classification.category, ...outcome, failed,
      mode: session.mode ?? 'single_shot', session_state: sessionState,
      new_matter: Boolean(session.new_matter) && !heldByAgent,
      refined_from: refined ? refined.from : null,
      ...(heldByAgent ? { skipped_reason: 'taken_over' } : {}),
    });
    if (outcome.forward === 'UNROUTED') {
      // Deliberately not a retry: no PIC exists anywhere in the chain, so another attempt seconds
      // from now would fail the same way. The row waits on the dashboard for a resend instead.
      logEvent(this.logger, 'error', 'forward_unrouted', {
        conversation_id: input.conversation_id, inbound_message_id: input.inbound_message_id,
        category: classification.category, routing_key: route?.routing_key ?? classification.category,
      });
    }

    // Before the throw: a complaint whose forward just failed needs a person more, not less. A
    // retry of the same message finds this alert and raises no second one.
    if (session.alert && !heldByAgent) {
      await this.alerts?.raise({
        conversation_id: conversationId, inbound_message_id: input.inbound_message_id, reason: session.alert,
        category: classification.category, pic_name: deliveredPicName,
      });
    }

    // Kept for the sweep: the queue gives up after seconds, an outage lasts longer.
    await this.keepPendingTurn(input, failed.length > 0);

    if (failed.length) {
      // Throwing hands the job back to BullMQ. The per-kind idempotency above means the retry
      // repeats only the failed steps.
      throw new DeliveryIncompleteError(input.inbound_message_id, failed);
    }
    return { completed: true, message_id: outboundMessageId, ...outcome };
  }

  /** What a failed turn was going to send, for the sweep; cleared once it is all delivered. */
  private async keepPendingTurn(input: PendingTurn & { conversation_id: string }, failed: boolean): Promise<void> {
    if (!failed) {
      await this.clearPendingTurn(input.inbound_message_id);
      return;
    }
    // The burst already moved to a conversation of its own, so it must not move again.
    const { conversation } = input.result;
    const kept = { ...input, result: { ...input.result, ...(conversation ? { conversation: { ...conversation, new_matter: false } } : {}) } };
    await this.database.query(
      `UPDATE message_categorizations SET pending_turn = $2::jsonb, pending_since = COALESCE(pending_since, now()), pending_tried_at = now()
       WHERE inbound_message_id = $1`,
      [input.inbound_message_id, JSON.stringify(kept)],
    );
  }

  private async clearPendingTurn(inboundMessageId: string): Promise<void> {
    await this.database.query(
      `UPDATE message_categorizations SET pending_turn = NULL, pending_since = NULL, pending_tried_at = NULL
       WHERE inbound_message_id = $1 AND pending_since IS NOT NULL`,
      [inboundMessageId],
    );
  }

  /**
   * Replies that never left (docs/AI-QUALITY-PLAN.md, step 1): sent now that the gateway answers, or,
   * once they are too old to send, handed to the PIC with a note that the customer heard nothing.
   */
  private async recoverReplies(now: Date): Promise<{ recovered: number; handed_over: number; failed: number }> {
    const rows = (await this.database.query<{
      inbound_message_id: string; conversation_id: string; pending_turn: PendingTurn; pending_since: Date | string;
      others_reason: string | null; category: MessageCategory; status: string; channel: string; pic_name: string | null;
      superseded: boolean; waiting: boolean; earlier_pending: boolean;
    }>(PENDING_TURNS_SQL, [50])).rows;
    const total = { recovered: 0, handed_over: 0, failed: 0 };
    const failures = new Map<string, number>();
    for (const row of rows) {
      const intake = row.pending_turn.result.conversation?.intake_state ?? null;
      const step = recoveryStep({ ...row, mode: row.pending_turn.result.conversation?.mode, pending_since: new Date(row.pending_since), now });
      if (step === 'wait') continue;
      if (step === 'drop') { await this.clearPendingTurn(row.inbound_message_id); continue; }
      const undelivered = (pic: string | null) => this.alerts?.raise({
        conversation_id: row.conversation_id, inbound_message_id: row.inbound_message_id, reason: 'reply_undelivered', category: row.category, pic_name: pic,
      });
      try {
        if (step === 'give_up') {
          await undelivered(row.pic_name);
          await this.clearPendingTurn(row.inbound_message_id);
        } else if (step === 'hand_over') {
          const session = await this.sessions!.load(row.conversation_id);
          const forwarded = session && await this.handOverStaleIntake({ ...session, intake: session.intake ?? intake }, 'reply_undelivered', now, {
            anchor_id: row.inbound_message_id, note: UNDELIVERED_NOTE,
          });
          if (!forwarded) continue;
          await undelivered(row.pic_name);
          await this.clearPendingTurn(row.inbound_message_id);
          total.handed_over += 1;
        } else {
          if ((failures.get(row.channel) ?? 0) >= RECOVERY_FAILURES_IN_A_ROW) continue;
          const { conversation } = row.pending_turn.result;
          await this.complete({
            ...row.pending_turn, conversation_id: row.conversation_id,
            result: { ...row.pending_turn.result, ...(conversation && intake ? { conversation: { ...conversation, intake_state: resumedIntake(intake, now) } } : {}) },
          });
          failures.set(row.channel, 0);
          total.recovered += 1;
        }
      } catch (error) {
        total.failed += 1;
        if (step === 'resend') failures.set(row.channel, (failures.get(row.channel) ?? 0) + 1);
        logEvent(this.logger, 'error', 'reply_recovery_failed', { conversation_id: row.conversation_id, inbound_message_id: row.inbound_message_id, step, error: errorText(error) });
      }
    }
    if (rows.length) logEvent(this.logger, 'info', 'reply_recovery', { ...total, candidates: rows.length });
    return total;
  }

  /** A customer who never answered the question about a message nobody could place: the General PIC looks. */
  private async forwardUnansweredUnclear(now: Date, withEmail: boolean): Promise<number> {
    const hours = sessionWindows().unclear_hours;
    if (!hours) return 0;
    let forwarded = 0;
    for (const { id } of (await this.database.query<{ id: string }>(UNANSWERED_UNCLEAR_SQL, [hours, withEmail])).rows) {
      try {
        const session = await this.sessions!.load(id);
        if (session?.status !== SESSION_STATUS.active) continue;
        if (await this.handOverStaleIntake(session, 'unanswered', now, { note: unansweredNote(hours) })) forwarded += 1;
      } catch (error) {
        logEvent(this.logger, 'error', 'unclear_forward_failed', { conversation_id: id, error: errorText(error) });
      }
    }
    return forwarded;
  }

  /**
   * Manual resend of one inbound message's forward, for a row left FAILED or UNROUTED (or SKIPPED
   * by a release older than UNROUTED). It rebuilds the forward from what was stored — the
   * categorization and the original message — so no model is called and the category cannot
   * change. Idempotency keys still apply: a PIC who already has the message is not sent it again.
   */
  async resendForward(conversationId: string, inboundMessageId: string) {
    if (!this.forwarding) throw new ConflictException('Forwarding is not configured on this server');
    const found = await this.database.query<{
      category: MessageCategory; routing_key: string | null; summary: string; needs_manual_review: boolean;
      language: 'id' | 'en' | 'zh'; forward_status: string; content: IncomingMessage['message'];
      external_id: string; display_name: string | null; conversation_status?: string; refined_message_id?: string | null; channel?: string;
    }>(
      `SELECT mc.category, mc.routing_key, mc.summary, mc.needs_manual_review, mc.language, mc.forward_status,
              cm.content, cm.channel, ct.external_id, ct.display_name, cv.status AS conversation_status,
              cv.conversation_state->'refined'->>'inbound_message_id' AS refined_message_id
       FROM message_categorizations mc
       JOIN conversation_messages cm ON cm.id = mc.inbound_message_id
       JOIN conversations cv ON cv.id = mc.conversation_id
       JOIN contacts ct ON ct.id = cv.contact_id
       WHERE mc.inbound_message_id = $1 AND mc.conversation_id = $2`,
      [inboundMessageId, conversationId],
    );
    const row = found.rows[0];
    if (!row) throw new NotFoundException(`No categorized message ${inboundMessageId} in conversation ${conversationId}`);
    // Forwards are paused while a person holds the conversation (2026-10-23).
    if (row.conversation_status === SESSION_STATUS.takenOver) {
      throw new ConflictException('Forwards to the PIC are paused while this conversation is taken over');
    }
    if (row.channel === EMAIL && !await this.email?.sends()) {
      throw new ConflictException('Email is not live, so nothing is forwarded for it. A super admin changes this in Settings');
    }
    if (!RESENDABLE_FORWARD_STATUSES.includes(row.forward_status)) {
      throw new ConflictException(`Forward is ${row.forward_status}; only ${RESENDABLE_FORWARD_STATUSES.join(', ')} can be resent`);
    }

    // A message that anchored a burst is resent with the whole burst, exactly as first forwarded.
    const content = (await this.bursts?.coveredBy(inboundMessageId)) ?? row.content ?? ({ type: 'text' } as IncomingMessage['message']);
    // The message that clarified an OTHERS conversation is resent with the earlier files, as it was first sent.
    const files = await this.filesToForward(row.channel, conversationId, inboundMessageId, row.refined_message_id === inboundMessageId);
    const delivery = await this.forwarding.forwardToCategory({
      inbound_message_id: inboundMessageId,
      conversation_id: conversationId,
      category: row.category,
      routing_key: row.routing_key ?? row.category,
      by_person: true,
      text: content.text ?? `[${content.type}]`,
      summary: row.summary,
      needs_manual_review: row.needs_manual_review,
      language: row.language,
      attachment: { type: content.type, mime_type: content.mime_type ?? null, media_url: content.media_url ?? null, filename: content.filename ?? null },
      ...(files ? { attachments: files } : {}),
    }, writtenBy(row.content, row.external_id, row.display_name));

    const status = deliveryStatus(delivery);
    await this.database.query(
      `UPDATE message_categorizations SET
         forward_status = $2,
         pic_id = COALESCE($3, pic_id),
         forwarded_at = CASE WHEN $2 = 'SENT' THEN COALESCE(forwarded_at, now()) ELSE forwarded_at END
       WHERE inbound_message_id = $1`,
      [inboundMessageId, status, status === 'SENT' ? uuidOrNull(delivery.pic?.id ?? null) : null],
    );
    logEvent(this.logger, 'info', 'forward_resent', { conversation_id: conversationId, inbound_message_id: inboundMessageId, forward: status, pic: delivery.pic?.name ?? null });
    return { forward_status: status, pic_name: delivery.pic?.name ?? null, error: delivery.error ?? null };
  }

  /**
   * Releases an intake the buyer walked away from, then moves this burst into a conversation of
   * its own.
   *
   * Order matters: the handover reads the conversation's newest categorized message, so it has
   * to run before this one is recorded against it. Both steps are best-effort in the sense that
   * a failed forward leaves the enquiry where the sweeper will find it again — what must not
   * happen is the move going ahead while the collected answers are still unsent.
   */
  private async handOverAndMove(conversationId: string, anchorMessageId: string): Promise<string> {
    const previous = await this.sessions!.load(conversationId);
    const abandoned = this.intake ? abandonedIntake(previous, (state) => this.intake!.namesProduct(state)) : 'none';
    if (abandoned === 'not_forwarded') {
      // Nothing was learned about a product, so there is no Sales lead, only a conversation that
      // began looking like one: a forwarder who asked "do you export to the US?" and then wanted
      // to talk logistics (2026-10-20). Sales is not sent an empty enquiry; the old conversation
      // is closed with its history intact when the burst moves out.
      logEvent(this.logger, 'info', 'abandoned_intake_not_forwarded', { conversation_id: conversationId, reason: 'no_product' });
    } else if (abandoned === 'hand_over') {
      try {
        await this.handOverStaleIntake(previous!, 'subject_changed', new Date(), { notifyBuyer: false });
      } catch (error) {
        // The new matter still gets its own conversation; the abandoned intake stays in INTAKE
        // and the sweeper retries it, which is better than blocking the message in front of us.
        logEvent(this.logger, 'error', 'intake_handover_failed', { conversation_id: conversationId, when: 'subject_changed', error: errorText(error) });
      }
    }
    return this.sessions!.startNewMatter(conversationId, anchorMessageId);
  }

  /**
   * Hands over every intake the buyer has stopped answering, and archives handed-over
   * conversations whose relay window has run out.
   *
   * This is the safety net that makes deferring the forward survivable. While an intake runs,
   * nobody has the enquiry: not the PIC, not the dashboard's forward queue. A buyer who answers
   * two questions and then goes to lunch must not cost the company the lead, so leaving intake
   * cannot depend on the buyer doing anything at all.
   *
   * Called on a schedule by the worker. Safe to run concurrently with live traffic: every send
   * it makes carries an idempotency key, and a conversation that moved on in the meantime is no
   * longer in the INTAKE state this reads.
   *
   * Testing mode is deliberately NOT consulted here (decided 2026-09-26). It filters inbound
   * messages; an intake that was already running when testing mode was switched on still hands
   * over on time, which means its buyer receives the closing line during the test window. The
   * alternative — holding those leads until testing mode is off — was judged the worse trade,
   * because a lead that waits is a lead nobody is working.
   */
  async sweepIntakes(input: { limit?: number; relay_window_hours?: number; now?: Date } = {}) {
    if (!this.sessions || !this.intake) return { handed_over: 0, closed: 0, failed: 0 };
    const now = input.now ?? new Date();
    await this.windows?.refresh();
    await this.email?.refreshRules();
    // Email conversations wait while email may not send: they are left out here, not skipped one by
    // one, or a pile of them would keep the WhatsApp ones behind it from ever being reached.
    const withEmail = await this.email?.sends() ?? false;
    // First, so an intake whose question only leaves now is not taken for one the buyer ignored.
    const recovery = await this.recoverReplies(now);
    const stale = await this.sessions.staleIntakes(input.limit ?? 50, withEmail);

    let handedOver = 0;
    let failed = 0;
    for (const session of stale) {
      // No state at all means an intake that never recorded anything; treat it as idle rather
      // than leaving it in a status nothing else will ever look at again.
      const reason = staleIntakeReason(session, now, (state, at) => this.intake!.expired(state, at));
      if (!reason) continue;
      try {
        await this.handOverStaleIntake(session, reason, now, { notifyBuyer: true });
        handedOver += 1;
      } catch (error) {
        // One conversation's gateway failure must not stop the rest of the sweep; the next run
        // picks it up again, because it is still in INTAKE.
        failed += 1;
        logEvent(this.logger, 'error', 'intake_handover_failed', { conversation_id: session.conversation_id, when: 'sweep', error: errorText(error) });
      }
    }

    handedOver += recovery.handed_over + await this.forwardUnansweredUnclear(now, withEmail);

    // Relays whose window ran out, and conversations whose quiet window after the PIC's contact
    // did. Either way the next message from the customer starts a fresh enquiry.
    const quietHours = followUpRedirectHours();
    const expired = [
      ...await this.sessions.expiredRelays(input.relay_window_hours ?? sessionWindows().relay_hours),
      ...await this.sessions.expiredContactWindows(quietHours),
    ];
    let closed = 0;
    for (const conversationId of expired) {
      if (await this.sessions.close(conversationId)) closed += 1;
    }

    // Conversations staff took over and then went quiet in. Whatever the customer still waits for
    // goes to a PIC first; a failed send leaves the conversation open for the next run.
    const takeoverHours = sessionWindows().takeover_hours;
    for (const conversationId of await this.sessions.expiredTakeovers(takeoverHours, 50, now, withEmail)) {
      try {
        if (await this.endTakeover(conversationId, takeoverHours, now)) closed += 1;
      } catch (error) {
        failed += 1;
        logEvent(this.logger, 'error', 'takeover_close_failed', { conversation_id: conversationId, error: errorText(error) });
      }
    }

    if (handedOver || closed || failed) {
      logEvent(this.logger, 'info', 'intake_sweep', { handed_over: handedOver, closed, failed, candidates: stale.length });
    }
    return { handed_over: handedOver, closed, failed };
  }

  /** Closes a taken-over conversation staff left quiet, sending its unanswered messages to a PIC. */
  private async endTakeover(conversationId: string, hours: number, now: Date): Promise<boolean> {
    const session = await this.sessions!.load(conversationId);
    if (session?.status !== SESSION_STATUS.takenOver) return false;
    // A reply that failed to send answered nobody, so only delivered staff messages count.
    const rows = (await this.database.query<UnansweredMessage & { content: StoredContent | null; external_id: string; display_name: string | null }>(
      `SELECT m.id, COALESCE(m.processed_in_message_id, m.id) AS anchor_id, m.content->>'text' AS text,
              COALESCE(m.content->>'type', m.message_type) AS type, m.content,
              mc.category, mc.routing_key, mc.others_reason, mc.flags, mc.language, mc.forward_status,
              ct.external_id, ct.display_name
       FROM conversation_messages m
       JOIN conversations cv ON cv.id = m.conversation_id
       JOIN contacts ct ON ct.id = cv.contact_id
       LEFT JOIN message_categorizations mc ON mc.inbound_message_id = COALESCE(m.processed_in_message_id, m.id)
       WHERE m.conversation_id = $1 AND m.direction = 'INBOUND'
         AND m.created_at > COALESCE((
           SELECT max(s.created_at) FROM conversation_messages s
           LEFT JOIN delivery_attempts da ON da.idempotency_key = s.external_message_id AND da.kind = 'AGENT_REPLY'
           WHERE s.conversation_id = $1 AND s.direction = 'OUTBOUND' AND s.content->'author'->>'kind' = 'agent'
             AND da.status IS DISTINCT FROM 'FAILED'), '-infinity'::timestamptz)
       ORDER BY m.created_at ASC, m.id ASC`,
      [conversationId],
    )).rows;
    const collected = session.intake && !session.intake.handover_reason && !session.matter ? this.intake!.summary(session.intake) : null;
    const handover = takeoverHandover(rows, { matter: session.matter, intake_summary: collected, hours });

    if (handover) {
      const covered = new Set(handover.anchor_ids);
      const files = rows.filter((row) => covered.has(row.anchor_id) && row.content?.media_url && row.type !== 'sticker').slice(-FORWARD_FILES_LIMIT);
      const delivery = await this.forwarding?.forwardToCategory({
        inbound_message_id: handover.anchor_id, conversation_id: conversationId, category: handover.category,
        routing_key: handover.routing_key, preferred_pic_id: handover.pic_id, text: handover.text, summary: handover.summary,
        needs_manual_review: false, language: handover.language,
        attachments: files.flatMap((row) => filesOf(row.content, row.type)),
      }, writtenBy(rows[rows.length - 1]!.content, rows[0]!.external_id, rows[0]!.display_name));
      const forwarded: DeliveryStatus = delivery ? deliveryStatus(delivery) : 'SKIPPED';
      await this.database.query(
        `UPDATE message_categorizations SET forward_status = $2, pic_id = COALESCE($3, pic_id),
           forwarded_at = CASE WHEN $2 = 'SENT' THEN COALESCE(forwarded_at, now()) ELSE forwarded_at END
         WHERE inbound_message_id = ANY($1::uuid[])`,
        [handover.anchor_ids, forwarded, forwarded === 'SENT' ? uuidOrNull(delivery?.pic?.id ?? null) : null],
      );
      await this.alerts?.raise({
        conversation_id: conversationId, inbound_message_id: handover.anchor_id, reason: 'takeover_unanswered',
        category: handover.category, pic_name: forwarded === 'SENT' ? delivery?.pic?.name ?? null : null,
      });
      if (forwarded === 'FAILED') throw new Error(`Unanswered messages of ${conversationId} could not be forwarded`);
    }
    const closed = await this.sessions!.closeTakenOver(conversationId, hours, now);
    if (closed) logEvent(this.logger, 'info', 'takeover_window_closed', { conversation_id: conversationId, hours, unanswered: Boolean(handover) });
    return closed;
  }

  /**
   * Forwards what an abandoned intake managed to collect, tells the buyer it is with a person
   * now, and marks the conversation handed over — the same three steps a normal handover takes,
   * driven by the clock instead of by a message.
   */
  private async handOverStaleIntake(
    session: SessionSnapshot, reason: IntakeHandoverReason, now: Date,
    /** `note` opens the summary the PIC reads; `anchor_id` names the message, else the newest one. */
    options: { notifyBuyer?: boolean; note?: string; anchor_id?: string } = {},
  ): Promise<DeliveryStatus | null> {
    // The sweep read this conversation as INTAKE a moment ago; an admin may have taken it over
    // since. A person holding it means no forward and no handover line (2026-10-23).
    if (await this.takenOver(session.conversation_id)) {
      logEvent(this.logger, 'info', 'intake_handover_skipped', { conversation_id: session.conversation_id, reason: 'taken_over' });
      return null;
    }
    const anchor = (await this.database.query<{
      inbound_message_id: string; category: MessageCategory; routing_key: string | null; summary: string | null;
      language: 'id' | 'en' | 'zh'; needs_manual_review: boolean; content: IncomingMessage['message'] | null;
      external_id: string; display_name: string | null; channel: string;
    }>(
      `SELECT mc.inbound_message_id, mc.category, mc.routing_key, mc.summary, mc.language, mc.needs_manual_review,
              cm.content, cm.channel, ct.external_id, ct.display_name
       FROM message_categorizations mc
       JOIN conversation_messages cm ON cm.id = mc.inbound_message_id
       JOIN conversations cv ON cv.id = mc.conversation_id
       JOIN contacts ct ON ct.id = cv.contact_id
       WHERE mc.conversation_id = $1 AND ($2::uuid IS NULL OR mc.inbound_message_id = $2::uuid)
       ORDER BY mc.classified_at DESC
       LIMIT 1`,
      [session.conversation_id, options.anchor_id ?? null],
    )).rows[0];

    if (!anchor) {
      // An INTAKE row with nothing classified under it cannot be forwarded to anyone. Closing it
      // is the honest outcome: leaving it would make the sweep retry it forever.
      await this.sessions!.close(session.conversation_id);
      logEvent(this.logger, 'warn', 'intake_closed_unclassified', { conversation_id: session.conversation_id });
      return null;
    }

    // An enquiry already being collected goes out with email live, whatever its category allows by
    // now: it was started under the old setting and must not be lost to the new one.
    const byEmail = anchor.channel === EMAIL;
    if (byEmail && !await this.email?.sends()) {
      logEvent(this.logger, 'warn', 'intake_handover_skipped', { conversation_id: session.conversation_id, reason: 'email_not_live' });
      return null;
    }

    // A report that opened without its kind and turned out to be HR's goes there, as a live handover of it would.
    if (heldReportIsHr(session.intake)) Object.assign(anchor, HR_MISCONDUCT_DESK);
    const state = staleHandoverState(session, reason, now, () => this.intake!.start(undefined, now, anchor.category));
    const summary = session.intake ? this.intake!.summary(state) : null;
    const content = anchor.content ?? ({ type: 'text' } as IncomingMessage['message']);
    // An intake begun by clarifying an OTHERS conversation hands over with the files sent before it,
    // as a live handover of it would. So does any checklist outside Sales.
    const category = intakeCategory(session.intake);
    const told = withCarriedNote(staleForwardSummary(summary, anchor.summary), isMisconductDesk(anchor.routing_key) ? null : session.carried, anchor.category, (key) => this.intake!.fieldLabel(key, session.carried?.category));
    const files = this.forwarding ? await this.filesToForward(anchor.channel, session.conversation_id, anchor.inbound_message_id, Boolean(byEmail || session.refined || category !== SALES)) : null;

    const delivery = this.forwarding
      ? await this.forwarding.forwardToCategory({
          inbound_message_id: anchor.inbound_message_id,
          conversation_id: session.conversation_id,
          category: anchor.category,
          routing_key: anchor.routing_key ?? anchor.category,
          text: content.text ?? `[${content.type}]`,
          summary: [options.note, told].filter(Boolean).join('\n') || null,
          needs_manual_review: anchor.needs_manual_review,
          language: anchor.language,
          attachment: { type: content.type, mime_type: content.mime_type ?? null, media_url: content.media_url ?? null, filename: content.filename ?? null },
          ...(files ? { attachments: files } : {}),
        }, writtenBy(anchor.content, anchor.external_id, anchor.display_name))
      : null;

    const forwarded: DeliveryStatus = delivery ? deliveryStatus(delivery) : 'SKIPPED';
    await this.database.query(
      `UPDATE message_categorizations SET
         forward_status = $2,
         pic_id = COALESCE($3, pic_id),
         category = $4, routing_key = $5,
         forwarded_at = CASE WHEN $2 = 'SENT' THEN COALESCE(forwarded_at, now()) ELSE forwarded_at END
       WHERE inbound_message_id = $1`,
      [anchor.inbound_message_id, forwarded, forwarded === 'SENT' ? uuidOrNull(delivery?.pic?.id ?? null) : null, anchor.category, anchor.routing_key],
    );

    // The buyer hears once that a person has it, with a name and a number to call. Silence would
    // leave them waiting on questions that are never coming. The person-holds-it check is read
    // fresh, and only when everything else already says the line is due.
    let contactSent = false;
    // By email the PIC, who was copied in or is now sent the enquiry, writes next: no second mail.
    const notify = options.notifyBuyer && !byEmail;
    if (handoverLineDue({ forwarded, has_pic: Boolean(delivery?.pic), notify_buyer: notify, held: false })
      && !await this.takenOver(session.conversation_id)) {
      const line = this.intake!.message('handover_early', anchor.language, category);
      const withContact = Boolean(this.prompts) && (category === SALES || this.intake!.sharesContact(category));
      const text = withContact ? this.prompts!.withPicContact(line, anchor.language, delivery!.pic) : line;
      contactSent = await this.sendHandoverLine(session.conversation_id, anchor, text) && withContact;
    }

    // Same rule as a live handover: once the buyer has the PIC's contact, the conversation is over,
    // and marked so that the quiet window applies to it as it does to every other contact sent.
    await this.sessions!.saveHandover(session.conversation_id, {
      close: contactSent,
      // Outside a checklist there is none to record.
      intake: options.note && !session.intake ? null : state,
      summary,
      matter: staleHandoverMatter({
        category: anchor.category, routing_key: anchor.routing_key, language: anchor.language,
        pic: delivery?.pic, now, contact_sent: contactSent,
      }),
    });
    logEvent(this.logger, 'info', 'intake_handover_swept', {
      conversation_id: session.conversation_id, reason,
      forward: forwarded, pic: delivery?.pic?.name ?? null,
    });
    return forwarded;
  }

  /** True when the buyer has the line, sent now or on an earlier run. */
  private async sendHandoverLine(
    conversationId: string, anchor: { inbound_message_id: string; external_id: string; channel: string; language: string }, text: string,
  ): Promise<boolean> {
    const inboundMessageId = anchor.inbound_message_id;
    const endpoint = this.endpoint(anchor.channel);
    const key = deliveryKeys.handover(inboundMessageId);
    if (await this.alreadyDelivered(key, 'AUTO_REPLY')) return true;
    try {
      const response = await this.deliver({
        channel: anchor.channel, conversation_id: conversationId, inbound_message_id: inboundMessageId, to: anchor.external_id, text, key,
        automatic: { language: anchor.language },
      });
      await this.recordDelivery(key, 'AUTO_REPLY', 'SENT', null, { endpoint, responseCode: response.status, gatewayMessageId: this.gatewayMessageId(response.body) });
      return true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await this.recordDelivery(key, 'AUTO_REPLY', 'FAILED', null, { endpoint, error: detail });
      // Not rethrown: the PIC already has the enquiry, which is the part that must not be lost.
      logEvent(this.logger, 'error', 'handover_line_failed', { inbound_message_id: inboundMessageId, idempotency_key: key, error: detail });
      return false;
    }
  }

  /**
   * Whether a person holds this conversation right now: TAKEN_OVER, or taken over and since
   * closed. Read fresh every time, because it is the guard in front of every send the assistant
   * makes on its own, and the dashboard can change it at any moment.
   */
  private async takenOver(conversationId: string): Promise<boolean> {
    const row = (await this.database.query<{ status: string; taken_over: boolean | null }>(
      `SELECT status, (conversation_state ? 'takeover') AS taken_over FROM conversations WHERE id = $1`,
      [conversationId],
    )).rows[0];
    return heldByPerson(row?.status, row?.taken_over);
  }

  /** The files a forward lists one by one, or null when the message's own single file says it all. */
  private async filesToForward(channel: string | undefined, conversationId: string, anchorId: string, earlier: boolean): Promise<ForwardAttachment[] | null> {
    if (earlier) return this.forwardFiles(conversationId, anchorId);
    if (channel !== EMAIL) return null;
    // One email may carry several files, where a WhatsApp message carries one.
    const files = await this.forwardFiles(conversationId, anchorId, false);
    return files.length > 1 ? files : null;
  }

  /**
   * The files a clarified OTHERS conversation's forward carries, oldest first: every file the
   * customer sent in a message filed as OTHERS before, then the files of this burst. The bubbles
   * are read one by one, because a burst carries only its newest file: three videos sent together
   * reached the General PIC as one, and reach the new desk as three.
   */
  private async forwardFiles(conversationId: string, anchorId: string, earlier = true): Promise<ForwardAttachment[]> {
    const rows = (await this.database.query<{ content: StoredContent | null; message_type: string; earlier: boolean }>(
      `SELECT m.content, m.message_type, (COALESCE(m.processed_in_message_id, m.id) <> $2::uuid) AS earlier
       FROM conversation_messages m
       LEFT JOIN message_categorizations mc ON mc.inbound_message_id = COALESCE(m.processed_in_message_id, m.id)
       WHERE m.conversation_id = $1 AND m.direction = 'INBOUND'
         AND COALESCE(m.content->>'media_url', '') <> ''
         AND COALESCE(m.content->>'type', m.message_type) NOT IN ('text', 'sticker')
         AND (COALESCE(m.processed_in_message_id, m.id) = $2::uuid${earlier
           ? ` OR mc.category = 'OTHERS' OR mc.category = (SELECT category FROM message_categorizations WHERE inbound_message_id = $2::uuid)` : ''})
       ORDER BY m.created_at ASC, m.id ASC
       LIMIT $3`,
      [conversationId, anchorId, FORWARD_FILES_LIMIT],
    )).rows;
    return rows.flatMap((row) => filesOf(row.content, row.message_type).map((file) => ({ ...file, earlier: Boolean(row.earlier) })));
  }

  /** Why the conversation this message clarifies had been OTHERS, read by clarifiedReason. */
  private async clarifiedReason(conversationId: string, anchorId: string): Promise<string | null> {
    const rows = (await this.database.query<{ category: string; others_reason: string | null; label_source: string | null; at: Date | string }>(
      `SELECT mc.category, mc.others_reason, mc.label_source, m.created_at AS at
       FROM message_categorizations mc
       JOIN conversation_messages m ON m.id = mc.inbound_message_id
       WHERE mc.conversation_id = $1 AND mc.category = 'OTHERS' AND mc.inbound_message_id <> $2::uuid
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT 20`,
      [conversationId, anchorId],
    )).rows;
    return clarifiedReason(rows);
  }

  private readPlan(result: OrchestratorResult) {
    return { classification: result.classification, plan: result.plan ?? {}, route: result.route };
  }

  /**
   * Where the conversation stands once this message has been dealt with.
   *
   * Three rules decide everything here. An intake advances only when the buyer actually received
   * the questions — otherwise the turn counter would run down against a reply nobody saw. A
   * conversation becomes HANDED_OVER only when a PIC actually has the message, so a failed
   * forward stays retryable. And nothing moves at all while any step is still failing: a
   * conversation marked handed over would put the retry into relay mode, and the customer would
   * never receive the acknowledgement that failed the first time.
   */
  private async advanceSession(
    conversationId: string,
    session: NonNullable<OrchestratorResult['conversation']>,
    classification: CategoryClassification,
    route: OrchestratorResult['route'],
    outcome: { auto_reply: DeliveryStatus; forward: DeliveryStatus },
    failed: string[],
    pic: { pic_id: string | null; pic_name: string | null },
    contactSent = false,
    refined: SessionRefinement | null = null,
    escalated: SessionEscalation | null = null,
  ): Promise<string> {
    if (!this.sessions) return 'not_tracked';

    // Delivery gating and the shape of the new state are decided by turnSession, shared with the
    // playground simulation so a preview cannot drift from it. Only the writes happen here.
    const { state, advance } = turnSession({
      mode: session.mode ?? 'single_shot',
      intake_state: session.intake_state ?? null,
      summary: session.summary ?? null,
      category: classification.category,
      routing_key: route?.routing_key ?? null,
      pic: { pic_id: uuidOrNull(pic.pic_id), pic_name: pic.pic_name },
      contact_sent: contactSent,
      language: classification.language,
      refined,
      escalated,
      outcome,
      failed,
      now: new Date(),
    });

    if (advance.kind === 'intake') await this.sessions.saveIntake(conversationId, advance.intake, advance.refined ?? null);
    if (advance.kind === 'handover') {
      await this.sessions.saveHandover(conversationId, {
        intake: advance.intake, summary: advance.summary, matter: advance.matter, close: advance.close,
        refined: advance.refined ?? null,
        ...(advance.escalated ? { escalated: advance.escalated } : {}),
      });
    }
    return state;
  }

  /**
   * Bug (b): the outbound row carries a deterministic external_message_id, so the partial unique
   * index conversation_messages_external_unique makes a retried job update the existing row
   * instead of inserting a second ASSISTANT message.
   */
  private async persistAssistantMessage(
    input: { conversation_id: string; inbound_message_id: string; payload: IncomingMessage; result: OrchestratorResult },
    text: string,
    classification: CategoryClassification,
  ): Promise<string> {
    const debug = input.result.debug ?? {};
    const usage = debug.usage as Record<string, number | undefined> | undefined;
    const stored = await this.database.query<{ id: string }>(
      `INSERT INTO conversation_messages(conversation_id,channel,external_message_id,direction,role,message_type,content,classification,detected_language,token_input,token_output,model,latency_ms)
       VALUES($1,$2,$3,'OUTBOUND','ASSISTANT','text',$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (channel, external_message_id) WHERE external_message_id IS NOT NULL DO UPDATE SET content = conversation_messages.content || EXCLUDED.content
       RETURNING id`,
      [
        input.conversation_id, input.payload.channel, deliveryKeys.reply(input.inbound_message_id),
        JSON.stringify({ type: 'text', text }), JSON.stringify(classification), input.result.plan?.auto_reply?.language ?? classification.language,
        usage?.input_tokens ?? null, usage?.output_tokens ?? null, debug.model ?? null, debug.latency_ms ?? null,
      ],
    );
    return stored.rows[0]!.id;
  }

  private async sendAutoReply(
    input: { conversation_id: string; inbound_message_id: string; payload: IncomingMessage; result: OrchestratorResult },
    text: string,
    outboundMessageId: string,
  ): Promise<DeliveryStatus> {
    const key = deliveryKeys.reply(input.inbound_message_id);
    if (await this.alreadyDelivered(key, 'AUTO_REPLY')) return 'SENT';
    const endpoint = this.endpoint(input.payload.channel);
    try {
      const response = await this.deliver({
        channel: input.payload.channel, conversation_id: input.conversation_id, inbound_message_id: input.inbound_message_id,
        to: input.payload.sender.id, text, key,
        automatic: { language: input.result.plan?.auto_reply?.language ?? input.result.classification?.language },
      });
      await this.recordEnvelope(outboundMessageId, response);
      await this.recordDelivery(key, 'AUTO_REPLY', 'SENT', outboundMessageId, { endpoint, responseCode: response.status, gatewayMessageId: this.gatewayMessageId(response.body) });
      return 'SENT';
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await this.recordDelivery(key, 'AUTO_REPLY', 'FAILED', outboundMessageId, { endpoint, error: detail });
      logEvent(this.logger, 'error', 'auto_reply_failed', { inbound_message_id: input.inbound_message_id, idempotency_key: key, error: detail });
      return 'FAILED';
    }
  }

  /** Who an email went to and as what, for the thread. The mail has left: failing to note it is no failure to send. */
  private async recordEnvelope(messageId: string, response: { sent?: SentEnvelope }): Promise<void> {
    if (!response.sent) return;
    try {
      await this.database.query(`UPDATE conversation_messages SET content = content || jsonb_build_object('sent', $2::jsonb) WHERE id = $1`, [messageId, JSON.stringify(response.sent)]);
    } catch (error) {
      logEvent(this.logger, 'warn', 'email_envelope_not_recorded', { message_id: messageId, error: errorText(error) });
    }
  }

  /**
   * Bug (a) and (c): a FAILED attempt is NOT a duplicate, so a transient gateway outage stays
   * retryable, and the probe is scoped to the delivery kind now that the unique key on
   * delivery_attempts is composite (idempotency_key, kind).
   */
  private async alreadyDelivered(key: string, kind: ChannelDeliveryKind): Promise<boolean> {
    const result = await this.database.query(
      `SELECT 1 FROM delivery_attempts WHERE idempotency_key = $1 AND kind = $2 AND status <> 'FAILED' LIMIT 1`,
      [key, kind],
    );
    return Boolean(result.rowCount);
  }

  private async recordDelivery(
    key: string, kind: ChannelDeliveryKind, status: 'SENT' | 'FAILED', messageId: string | null,
    detail: { endpoint: string; responseCode?: number; gatewayMessageId?: string | null; error?: string },
  ) {
    await this.database.query(
      `INSERT INTO delivery_attempts(message_id, idempotency_key, endpoint, status, response_code, error_message, gateway_message_id, kind)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (idempotency_key, kind) DO UPDATE SET
         status = EXCLUDED.status,
         response_code = EXCLUDED.response_code,
         error_message = EXCLUDED.error_message,
         gateway_message_id = COALESCE(EXCLUDED.gateway_message_id, delivery_attempts.gateway_message_id),
         attempted_at = now()`,
      [messageId, key, detail.endpoint, status, detail.responseCode ?? null, detail.error ?? null, detail.gatewayMessageId ?? null, kind],
    );
  }

  private async recordHeldPlan(inboundMessageId: string, held: HeldPlan | null) {
    await this.database.query('UPDATE message_categorizations SET held_plan = $2::jsonb WHERE inbound_message_id = $1', [inboundMessageId, held ? JSON.stringify(held) : null]);
  }

  /** UNIQUE (inbound_message_id) from migration 005 makes this the retry anchor for the message. */
  /**
   * The product columns record what was detected AND where it actually went, including why the
   * general desk was used. Without the reason, "the Doors desk is quiet" is unanswerable after
   * the fact — you cannot tell an unstaffed desk from an unrecognised product.
   */
  private async recordCategorization(
    conversationId: string, inboundMessageId: string, classification: CategoryClassification, picId: string | null,
    route?: OrchestratorResult['route'], labelSource: 'classifier' | 'conversation' = 'classifier',
  ) {
    await this.database.query(
      `INSERT INTO message_categorizations(conversation_id, inbound_message_id, category, confidence, language, has_cv, needs_manual_review, summary, pic_id,
         product_category, product_confidence, product_reason, routing_key, product_fallback_reason,
         others_reason, flags, is_complaint, label_source, labelled_examples, topic)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20)
       ON CONFLICT (inbound_message_id) DO UPDATE SET
         ${KEEP_MANUAL_LABEL('label_source')},
         ${KEEP_MANUAL_LABEL('category')}, ${KEEP_MANUAL_LABEL('confidence')}, language = EXCLUDED.language,
         has_cv = EXCLUDED.has_cv, ${KEEP_MANUAL_LABEL('needs_manual_review')},
         summary = EXCLUDED.summary, pic_id = COALESCE(EXCLUDED.pic_id, message_categorizations.pic_id),
         ${KEEP_MANUAL_LABEL('product_category')}, product_confidence = EXCLUDED.product_confidence,
         product_reason = EXCLUDED.product_reason, routing_key = EXCLUDED.routing_key,
         product_fallback_reason = EXCLUDED.product_fallback_reason,
         ${KEEP_MANUAL_LABEL('others_reason')}, flags = EXCLUDED.flags, is_complaint = EXCLUDED.is_complaint,
         labelled_examples = EXCLUDED.labelled_examples, topic = EXCLUDED.topic`,
      [
        conversationId, inboundMessageId, classification.category, classification.confidence, classification.language,
        classification.has_cv, classification.needs_manual_review, classification.summary,
        // A rule-sourced PIC has no uuid; the column is a FK, so only a database id is stored.
        uuidOrNull(picId),
        // The CHECK constraint allows a product only on SALES, so this mirrors the router rather
        // than trusting whatever the classifier attached.
        classification.category === 'SALES' ? classification.product_category ?? null : null,
        classification.product_confidence ?? 'unknown',
        classification.product_reason ?? '',
        route?.routing_key ?? classification.category,
        route?.product_fallback_reason ?? null,
        // The CHECK constraint ties a reason to OTHERS, so this mirrors the category rather than
        // trusting a stray reason attached to something else.
        classification.category === 'OTHERS' ? classification.others_reason ?? 'unclear' : null,
        classification.flags ?? [],
        classification.is_complaint ?? false,
        labelSource === 'conversation' ? 'conversation' : 'classifier',
        JSON.stringify(storedExamples(classification)),
        classification.topic ?? null,
      ],
    );
  }

  /**
   * `pic_id` is overwritten with the PIC that actually received the forward: when the planned PIC
   * was unreachable and a standby or the general desk took it, reporting must name who got it.
   */
  private async updateCategorizationStatus(
    inboundMessageId: string, outcome: { auto_reply: DeliveryStatus; forward: DeliveryStatus }, deliveredPicId: string | null = null,
  ) {
    await this.database.query(
      // A step that already went out stays SENT: a retry that now skips it (the conversation was
      // taken over in between) must not make a delivered reply or forward look as if it never left.
      `UPDATE message_categorizations SET
         auto_reply_status = CASE WHEN auto_reply_status = 'SENT' AND $2 = 'SKIPPED' THEN auto_reply_status ELSE $2 END,
         forward_status = CASE WHEN forward_status = 'SENT' AND $3 = 'SKIPPED' THEN forward_status ELSE $3 END,
         pic_id = COALESCE($4, pic_id),
         auto_replied_at = CASE WHEN $2 = 'SENT' THEN COALESCE(auto_replied_at, now()) ELSE auto_replied_at END,
         forwarded_at = CASE WHEN $3 = 'SENT' THEN COALESCE(forwarded_at, now()) ELSE forwarded_at END
       WHERE inbound_message_id = $1`,
      [inboundMessageId, outcome.auto_reply, outcome.forward, uuidOrNull(deliveredPicId)],
    );
  }

  private gatewayMessageId(body: unknown): string | null {
    if (!body || typeof body !== 'object') return null;
    const value = body as Record<string, unknown>;
    const direct = value.messageId ?? value.message_id ?? value.id;
    if (typeof direct === 'string' && direct) return direct;
    const data = value.data;
    if (data && typeof data === 'object') {
      const nested = (data as Record<string, unknown>).messageId ?? (data as Record<string, unknown>).message_id ?? (data as Record<string, unknown>).id;
      if (typeof nested === 'string' && nested) return nested;
    }
    return null;
  }
}
