import { randomUUID } from 'node:crypto';
import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  abandonedIntake, agentReplyAllowed, alertDue, clarifiedReason, closableBySweeper, closeHandsOverIntake,
  contactSentInTurn, contactWindowOver, deliveryStatus, escalationRecord, failedSteps, forwardAction, forwardMessage, handoverLineDue, instant,
  pickOpenConversation, planBurstClaim, quietWindowFrom, refinementRecord, relayWindowOver, replyDue, splitsIntoNewMatter,
  staleForwardSummary, staleHandoverMatter, staleHandoverState, staleIntakeReason, stateAfterHandover, stateAfterIntake,
  takeoverDecision, takeoverHandover, takeoverWindowOver, turnSession, uuidOrNull,
  type BurstCandidate, type ConversationAlertReason, type ConversationHead, type DeliveryStatus, type EarlierTurns,
} from '../channels/conversation-rules';
import {
  HISTORY_TURNS, HISTORY_WINDOW_MS, combineBurst, formatHistory, inboundDebounceMs, type BurstMessageRow, type HistoryRow,
} from '../channels/inbound-burst.service';
import { carriedContext, withCarriedNote, type CarriedContext } from '../channels/carried-context';
import {
  SESSION_STATUS, followUpRedirectHours, handoverStatus, heldByPerson,
  type SessionAdvance, type SessionEscalation, type SessionMatter, type SessionRefinement, type SessionSnapshot, type StoredState,
} from '../intake/conversation-session.service';
import { unansweredNote } from '../channels/reply-recovery';
import { SalesIntakeService, intakeCategory, type IntakeHandoverReason, type IntakeState } from '../intake/sales-intake.service';
import { storedExamples } from '../labels/label-examples.prompt';
import { PicForwardPreviewService } from '../pic/pic-forward-preview.service';
import { sessionWindows } from '../settings/session-windows';
import { PromptService } from '../prompt/prompt.service';
import { reportsMisconduct } from './misconduct-report';
import { OrchestratorService, type ProcessResult } from './orchestrator.service';
import {
  SIM_LIMITS, type SimContact, type SimConversation, type SimEvent, type SimMessage, type SimResult,
} from './playground-simulation.schema';

const HOUR_MS = 3_600_000;
/** Enough for weeks of simulated time; only a bound on a loop that should end long before it. */
const MAX_SWEEPS_PER_CALL = 60;

/** The admin acting from the playground, for a take over or an agent reply. */
export interface SimActor { id: string; email: string; name: string }

type Outcome = { auto_reply: DeliveryStatus; forward: DeliveryStatus };

/**
 * The WhatsApp path, run over a contact the browser holds instead of over the database.
 *
 * Every decision comes from the functions the real path calls (conversation-rules, the
 * orchestrator, planSessionAdvance, the intake policy, the PIC chain); this class only does what
 * ChannelMessageService does around them — read the state, ask, write the answer — with the state
 * being the snapshot in the request. It has no database, no queue, no gateway and no mailer to
 * reach for: its only collaborators are the orchestrator (which plans and calls the model), the
 * intake policy, the prompt wording and a read-only view of the PIC chain. So a send cannot happen
 * from here, and nothing is written anywhere except the response.
 *
 * Model calls are real, as they always were in the playground. Deliveries are assumed to succeed:
 * "SENT" on a simulated message means the step would have gone out.
 */
@Injectable()
export class PlaygroundSimulationService {
  private readonly logger = new Logger(PlaygroundSimulationService.name);

  constructor(
    private readonly orchestrator: OrchestratorService,
    private readonly intake: SalesIntakeService,
    private readonly prompts: PromptService,
    private readonly forwards: PicForwardPreviewService,
  ) {}

  /** The real path's timings, so the playground shows and uses the same numbers. */
  config() {
    const limits = this.intake.limits();
    return {
      debounce_ms: inboundDebounceMs(),
      quiet_hours: followUpRedirectHours(),
      relay_hours: sessionWindows().relay_hours,
      takeover_hours: sessionWindows().takeover_hours,
      intake: { enabled: this.intake.enabled(), idle_hours: limits.idle_handover_hours, max_hours: limits.max_intake_hours },
      limits: SIM_LIMITS,
    };
  }

  // --- accepting a message (ChannelMessageService.accept) ---------------------------------------

  async inbound(input: { contact: SimContact; text: string; at: string; swept_until: string | null }) {
    const contact = structuredClone(input.contact);
    const at = new Date(input.at);
    await this.catchUp(contact, input.swept_until, at);

    const open = pickOpenConversation(contact.conversations.map(head), at, followUpRedirectHours());
    const conversation = open ? this.find(contact, open.id) : this.startConversation(contact, at, carriedContext(contact.conversations.map(closedView), at));
    const message: SimMessage = {
      id: randomUUID(), at: at.toISOString(), kind: 'customer', text: input.text,
      processed_in: null, reply_to: null, result: null, author: null, event: null,
    };
    conversation.messages.push(message);
    conversation.last_message_at = at.toISOString();
    return {
      contact, swept_until: latest(input.swept_until, at),
      report: { conversation_id: conversation.id, message_id: message.id, created: !open },
    };
  }

  // --- processing a burst (worker: claim -> orchestrator -> complete) ----------------------------

  async process(input: { contact: SimContact; conversation_id: string; message_id: string; now: string; swept_until: string | null }) {
    const contact = structuredClone(input.contact);
    const now = new Date(input.now);
    await this.catchUp(contact, input.swept_until, now);
    const swept = latest(input.swept_until, now);

    const conversation = this.find(contact, input.conversation_id);
    const inbound = conversation.messages.filter((message) => message.kind === 'customer');
    const anchor = inbound.find((message) => message.id === input.message_id);
    if (!anchor) throw new NotFoundException(`Inbound message ${input.message_id} not found in conversation ${input.conversation_id}`);
    // A completed run is never repeated: the real path retries a job only while a step failed, and
    // nothing fails in a simulation. Without this a second click would answer the same burst twice.
    if (anchor.processed_in === anchor.id && anchor.result) {
      return { contact, swept_until: swept, report: { skipped: 'already_processed' as const } };
    }

    const plan = planBurstClaim(candidate(anchor), inbound.map(candidate));
    if (plan.action === 'skip') return { contact, swept_until: swept, report: { skipped: plan.reason } };

    const byId = new Map(inbound.map((message) => [message.id, message]));
    const burst = plan.message_ids.map((id) => byId.get(id)!).filter(Boolean);
    for (const message of burst) message.processed_in = anchor.id;
    const combined = combineBurst(burst.map(burstRow));
    const history = formatHistory(simHistory(contact, burst[0]!));

    const result = await this.orchestrator.process({
      message: combined.text ?? `[${combined.type}]`,
      chatbot_id: 'INTEGRA_DEFAULT',
      conversation_id: conversation.id,
      message_id: anchor.id,
      history,
      attachment: { type: combined.type, mime_type: combined.mime_type ?? null, media_url: combined.media_url ?? null },
      sender: { wa_number: contact.number, name: contact.name },
      // The earlier turns and replies the unclear follow-up counts, read from the snapshot as the
      // real path reads them from message_categorizations.
      session: { ...snapshot(conversation), earlier: earlierTurns(conversation, anchor.id) },
      now,
    });

    const turn = await this.complete(contact, conversation, anchor, combined, result, burst.length, now);
    return {
      contact, swept_until: swept,
      report: { conversation_id: turn.conversation_id, burst: plan.message_ids, merged_text: combined.text ?? null, session_state: turn.session_state },
    };
  }

  /**
   * ChannelMessageService.complete over the snapshot: the same decisions in the same order, with
   * the sends replaced by what they would have been.
   */
  private async complete(
    contact: SimContact, conversation: SimConversation, anchor: SimMessage,
    message: ReturnType<typeof combineBurst>, result: ProcessResult, merged: number, now: Date,
  ) {
    const { classification, plan, route } = result;
    const session = result.conversation;
    // No race to guard against here: the snapshot is the only state, read once.
    const held = session.mode === 'taken_over' || heldByPerson(conversation.status, conversation.takeover);

    const target = splitsIntoNewMatter({ new_matter: session.new_matter, held })
      ? await this.handOverAndMove(contact, conversation, anchor.id, now)
      : conversation;

    const picId = plan.forward.pic_id ?? null;
    const outcome: Outcome = { auto_reply: 'SKIPPED', forward: 'SKIPPED' };

    if (replyDue(plan, held)) {
      target.messages.push({
        id: randomUUID(), at: now.toISOString(), kind: 'assistant', text: plan.auto_reply.text!,
        processed_in: null, reply_to: anchor.id, result: null, author: null, event: null,
      });
      outcome.auto_reply = 'SENT';
    }

    let delivered: { id: string; name: string; email?: string | null } | null = null;
    let forwardError: string | null = null;
    let unroutedAlert: ConversationAlertReason | null = null;
    const action = forwardAction(plan, held);
    if (action === 'withhold') {
      outcome.forward = 'WITHHELD';
    } else if (action === 'send') {
      const preview = await this.forwards.preview(forwardMessage({
        inbound_message_id: anchor.id, conversation_id: target.id, message, classification, route,
        pic_id: picId, intake_summary: plan.forward.summary, alert: result.conversation.alert,
      }));
      outcome.forward = deliveryStatus(preview);
      if (preview.unrouted && preview.confidential) unroutedAlert = 'confidential_unrouted';
      if (outcome.forward === 'SENT') delivered = preview.pic;
      forwardError = preview.error;
    }

    let sessionState = 'taken_over';
    if (!held) {
      // The customer explained an OTHERS conversation: the same conversation holds the new matter.
      const refined = session.refined_from
        ? refinementRecord({
            from: session.refined_from, to: classification.category, inbound_message_id: anchor.id, now,
            others_reason: clarifiedReason(target.messages
              .filter((entry) => entry.kind === 'customer' && entry.result && entry.id !== anchor.id)
              .map((entry) => ({ category: entry.result!.category, others_reason: entry.result!.others_reason, label_source: entry.result!.label_source, at: entry.at }))),
          })
        : null;
      // The questions ran out and the General PIC has it: recorded with the handover.
      const escalated = session.escalation
        ? escalationRecord({ asked: session.escalation.asked, inbound_message_id: anchor.id, now })
        : null;
      const turn = turnSession({
        mode: session.mode,
        intake_state: session.intake_state ?? null,
        summary: session.summary ?? null,
        category: classification.category,
        routing_key: route.routing_key ?? null,
        pic: { pic_id: uuidOrNull(delivered?.id ?? picId), pic_name: delivered?.name ?? route.pic?.name ?? null },
        contact_sent: contactSentInTurn(plan, outcome),
        language: classification.language,
        refined,
        escalated,
        outcome,
        failed: failedSteps(outcome),
        now,
      });
      sessionState = turn.state;
      applyAdvance(target, turn.advance);
    }

    // ConversationAlertsService.record: at most one an hour for this conversation.
    const lastAlert = Math.max(0, ...target.messages.filter((entry) => entry.result?.alert && entry.id !== anchor.id)
      .map((entry) => instant(entry.result!.classified_at) ?? 0));
    const raised = unroutedAlert ?? (held ? null : session.alert);
    const alert = raised && alertDue(lastAlert ? new Date(lastAlert) : null, now) ? raised : null;

    anchor.result = {
      classified_at: now.toISOString(),
      category: classification.category,
      confidence: classification.confidence ?? 'low',
      language: classification.language,
      has_cv: classification.has_cv,
      needs_manual_review: classification.needs_manual_review,
      summary: clip(classification.summary ?? '', 2000),
      others_reason: classification.others_reason ?? null,
      flags: classification.flags ?? [],
      is_complaint: classification.is_complaint ?? false,
      product_category: classification.category === 'SALES' ? classification.product_category ?? null : null,
      routing_key: route.routing_key ?? classification.category,
      product_fallback_reason: route.product_fallback_reason ?? null,
      special_action: route.special_action ?? null,
      label_source: session.label_source === 'conversation' ? 'conversation' : 'classifier',
      mode: session.mode,
      new_matter: Boolean(session.new_matter) && !held,
      handover_reason: session.handover_reason ?? null,
      session_state: sessionState,
      // Held by a person, nobody is sent it, so no PIC is named on the record.
      pic_name: held ? null : delivered?.name ?? plan.forward.pic_name ?? null,
      auto_reply: { status: outcome.auto_reply, reason: plan.auto_reply.reason ?? null, generated: Boolean(plan.auto_reply.generated) },
      forward: {
        status: outcome.forward,
        reason: plan.forward.reason ?? null,
        pic_name: delivered?.name ?? null,
        pic_email: delivered?.email ?? null,
        summary: plan.forward.send ? clip(forwardMessage({
          inbound_message_id: anchor.id, conversation_id: target.id, message, classification, route, pic_id: picId,
          intake_summary: plan.forward.summary,
        }).summary ?? '', 4000) : null,
        error: forwardError ? clip(forwardError, 400) : null,
      },
      alert,
      merged,
      validation_errors: result.validation.valid ? [] : result.validation.errors.slice(0, 10),
      model: result.debug.model ?? null,
      latency_ms: result.debug.latency_ms ?? null,
      knowledge_hits: result.debug.knowledge_hits ?? null,
      // The same ids and similarities the WhatsApp pipeline stores with the message.
      labelled_examples: storedExamples(classification),
    } satisfies SimResult;

    return { conversation_id: target.id, session_state: sessionState };
  }

  /** ChannelMessageService.handOverAndMove + ConversationSessionService.startNewMatter. */
  private async handOverAndMove(contact: SimContact, conversation: SimConversation, anchorId: string, now: Date): Promise<SimConversation> {
    const abandoned = abandonedIntake(snapshot(conversation), (state) => this.intake.namesProduct(state));
    if (abandoned === 'not_forwarded') addEvent(conversation, now, { code: 'intake_not_forwarded', reason: 'no_product' });
    if (abandoned === 'hand_over') await this.staleHandover(conversation, 'subject_changed', now, { notifyBuyer: false });

    if (heldByPerson(conversation.status, conversation.takeover)) return conversation;
    const next = this.startConversation(contact, now);
    next.last_message_at = now.toISOString();
    // The whole burst moves, not just the anchor.
    const moving = (message: SimMessage) => message.id === anchorId || message.processed_in === anchorId;
    next.messages.push(...conversation.messages.filter(moving));
    conversation.messages = conversation.messages.filter((message) => !moving(message));
    conversation.status = SESSION_STATUS.closed;
    addEvent(conversation, now, { code: 'moved_out', conversation_id: next.id });
    addEvent(next, now, { code: 'moved_in', conversation_id: conversation.id });
    return next;
  }

  /**
   * ChannelMessageService.handOverStaleIntake: forward what the intake collected, tell the buyer a
   * person has it (when asked to), and mark the conversation handed over.
   */
  private async staleHandover(conversation: SimConversation, reason: IntakeHandoverReason, now: Date, options: { notifyBuyer: boolean; note?: string }) {
    if (heldByPerson(conversation.status, conversation.takeover)) {
      addEvent(conversation, now, { code: 'handover_skipped', reason: 'taken_over' });
      return;
    }
    const anchor = newestCategorized(conversation);
    if (!anchor?.result) {
      // Nothing classified to forward: closed rather than retried forever, as the real path does.
      if (closableBySweeper(conversation.status)) {
        conversation.status = SESSION_STATUS.closed;
        addEvent(conversation, now, { code: 'closed', reason: 'nothing_classified' });
      }
      return;
    }
    const record = anchor.result;
    const session = snapshot(conversation);
    const state = staleHandoverState(session, reason, now, () => this.intake.start(undefined, now, record.category));
    const summary = session.intake ? this.intake.summary(state) : null;
    const told = withCarriedNote(staleForwardSummary(summary, record.summary), session.carried, record.category, (key) => this.intake.fieldLabel(key, session.carried?.category));

    const forwardSummary = [options.note, told].filter(Boolean).join('\n') || null;

    const preview = await this.forwards.preview({ category: record.category, routing_key: record.routing_key ?? record.category });
    const forwarded = deliveryStatus(preview);
    record.forward = {
      ...record.forward,
      status: forwarded,
      pic_name: forwarded === 'SENT' ? preview.pic!.name : record.forward.pic_name,
      pic_email: forwarded === 'SENT' ? preview.pic!.email ?? null : record.forward.pic_email,
      summary: clip(forwardSummary ?? '', 4000) || null,
      error: preview.error ? clip(preview.error, 400) : null,
    };
    if (forwarded === 'SENT') record.pic_name = preview.pic!.name;
    if (preview.unrouted && preview.confidential) record.alert = 'confidential_unrouted';

    let contactSent = false;
    if (handoverLineDue({ forwarded, has_pic: Boolean(preview.pic), notify_buyer: options.notifyBuyer, held: heldByPerson(conversation.status, conversation.takeover) })) {
      const category = intakeCategory(session.intake);
      const line = this.intake.message('handover_early', record.language, category);
      const withContact = this.intake.sharesContact(category);
      const text = withContact ? this.prompts.withPicContact(line, record.language, preview.pic!) : line;
      conversation.messages.push({
        id: randomUUID(), at: now.toISOString(), kind: 'handover_line', text: clip(text, SIM_LIMITS.text),
        processed_in: null, reply_to: anchor.id, result: null, author: null, event: null,
      });
      contactSent = withContact;
    }

    addEvent(conversation, now, {
      code: options.note ? 'unanswered_forwarded' : 'intake_handed_over', reason, status: forwarded,
      pic_name: preview.pic?.name ?? null, pic_email: preview.pic?.email ?? null,
    });
    applyHandover(conversation, {
      close: contactSent, intake: options.note && !session.intake ? null : state, summary,
      matter: staleHandoverMatter({
        category: record.category, routing_key: record.routing_key, language: record.language,
        pic: preview.pic, now, contact_sent: contactSent,
      }),
    });
  }

  // --- the clock (worker: the intake sweep every few minutes) -------------------------------------

  /** "Advance time": every sweep that would have run between `from` and `to`, at the moment it was due. */
  async sweep(input: { contact: SimContact; from: string | null; to: string }) {
    const contact = structuredClone(input.contact);
    const to = new Date(input.to);
    await this.catchUp(contact, input.from, to);
    return { contact, swept_until: latest(input.from, to), report: {} };
  }

  /**
   * Runs the sweeper at each moment something falls due up to `to`, oldest first. The real sweeper
   * polls every few minutes; running it exactly when a window ends is the same decision a few
   * minutes earlier, and keeps the order of events right across a long jump (an intake handed over
   * at +6h, its quiet window closing a day after that).
   */
  private async catchUp(contact: SimContact, from: string | null, to: Date) {
    let cursor = instant(from);
    if (cursor !== null && cursor >= to.getTime()) return;
    let after: number | null = null;
    for (let index = 0; index < MAX_SWEEPS_PER_CALL; index += 1) {
      const due = this.nextDue(contact, after, to.getTime());
      if (due === null) return;
      const at = Math.max(due, cursor ?? due);
      await this.sweepAt(contact, new Date(at));
      cursor = at;
      after = at;
    }
    this.logger.warn(`Simulation sweep for contact ${contact.id} stopped after ${MAX_SWEEPS_PER_CALL} runs`);
  }

  /** When the sweeper next has something to do: the earliest window ending after `after`, up to `to`. */
  private nextDue(contact: SimContact, after: number | null, to: number): number | null {
    const limits = this.intake.limits();
    const quiet = followUpRedirectHours();
    const times: number[] = [];
    for (const conversation of contact.conversations) {
      if (conversation.status === SESSION_STATUS.intake) {
        if (!conversation.intake) times.push(instant(conversation.started_at) ?? to);
        else {
          const started = instant(conversation.intake.started_at);
          const updated = instant(conversation.intake.updated_at);
          if (started !== null) times.push(started + limits.max_intake_hours * HOUR_MS);
          if (updated !== null) times.push(updated + limits.idle_handover_hours * HOUR_MS);
        }
      }
      const unanswered = unansweredSince(conversation);
      if (unanswered !== null) times.push(unanswered);
      if (conversation.status === SESSION_STATUS.handedOver) {
        const last = instant(conversation.last_message_at);
        if (last !== null) times.push(last + sessionWindows().relay_hours * HOUR_MS + 1);
      }
      if (conversation.status === SESSION_STATUS.takenOver) {
        const from = Math.max(instant(conversation.takeover?.at) ?? 0, lastStaffMessage(conversation) ?? 0);
        if (from) times.push(from + sessionWindows().takeover_hours * HOUR_MS);
      }
      if (conversation.status === SESSION_STATUS.contactSent) {
        const from = quietWindowFrom(head(conversation));
        if (from !== null) times.push(from + quiet * HOUR_MS);
      }
    }
    const due = times.filter((time) => Number.isFinite(time) && time <= to && (after === null || time > after));
    return due.length ? Math.min(...due) : null;
  }

  /** ChannelMessageService.sweepIntakes at one moment. */
  private async sweepAt(contact: SimContact, now: Date) {
    const stale = contact.conversations
      .filter((conversation) => conversation.status === SESSION_STATUS.intake)
      .sort((a, b) => (instant(a.last_message_at) ?? 0) - (instant(b.last_message_at) ?? 0));
    for (const conversation of stale) {
      const reason = staleIntakeReason(snapshot(conversation), now, (state, at) => this.intake.expired(state, at));
      if (reason) await this.staleHandover(conversation, reason, now, { notifyBuyer: true });
    }
    for (const conversation of contact.conversations) {
      const due = unansweredSince(conversation);
      if (due !== null && due <= now.getTime()) await this.staleHandover(conversation, 'unanswered', now, { notifyBuyer: false, note: unansweredNote(sessionWindows().unclear_hours) });
    }
    const quiet = followUpRedirectHours();
    const expired = [
      ...contact.conversations.filter((conversation) => relayWindowOver(head(conversation), now, sessionWindows().relay_hours)).map((c) => [c, 'relay_window'] as const),
      ...contact.conversations.filter((conversation) => contactWindowOver(head(conversation), now, quiet)).map((c) => [c, 'quiet_window'] as const),
    ];
    for (const [conversation, reason] of expired) {
      if (!closableBySweeper(conversation.status)) continue;
      conversation.status = SESSION_STATUS.closed;
      addEvent(conversation, now, { code: 'closed', reason });
    }
    const hours = sessionWindows().takeover_hours;
    for (const conversation of contact.conversations) {
      const lastStaff = lastStaffMessage(conversation);
      const head = { status: conversation.status, taken_over_at: conversation.takeover?.at ?? null, last_staff_message_at: lastStaff === null ? null : new Date(lastStaff) };
      if (takeoverWindowOver(head, now, hours)) await this.endTakeover(conversation, hours, now);
    }
  }

  /** ChannelMessageService.endTakeover: unanswered messages go to a PIC, then the conversation closes. */
  private async endTakeover(conversation: SimConversation, hours: number, now: Date) {
    const since = lastStaffMessage(conversation) ?? -Infinity;
    const customer = conversation.messages.filter((message) => message.kind === 'customer');
    const byId = new Map(customer.map((message) => [message.id, message]));
    const waiting = customer.filter((message) => (instant(message.at) ?? 0) > since).map((message) => {
      const anchor = byId.get(message.processed_in ?? message.id) ?? message;
      return {
        id: message.id, anchor_id: anchor.id, text: message.text, type: 'text', category: anchor.result?.category ?? null,
        routing_key: anchor.result?.routing_key ?? null, others_reason: anchor.result?.others_reason ?? null, flags: anchor.result?.flags ?? null,
        language: anchor.result?.language ?? null, forward_status: anchor.result?.forward.status ?? null,
      };
    });
    const session = snapshot(conversation);
    const collected = session.intake && !session.intake.handover_reason && !session.matter ? this.intake.summary(session.intake) : null;
    const handover = takeoverHandover(waiting, { matter: session.matter, intake_summary: collected, hours });
    if (handover) {
      const preview = await this.forwards.preview({ category: handover.category, routing_key: handover.routing_key, preferred_pic_id: handover.pic_id });
      const status = deliveryStatus(preview);
      for (const id of handover.anchor_ids) {
        const result = byId.get(id)?.result;
        if (!result) continue;
        result.forward = { ...result.forward, status, pic_name: preview.pic?.name ?? null, pic_email: preview.pic?.email ?? null, summary: clip(handover.summary, 4000) };
        if (id === handover.anchor_id) result.alert = preview.unrouted && preview.confidential ? 'confidential_unrouted' : 'takeover_unanswered';
      }
      addEvent(conversation, now, { code: 'unanswered_forwarded', status, pic_name: preview.pic?.name ?? null, pic_email: preview.pic?.email ?? null });
    }
    conversation.status = SESSION_STATUS.closed;
    addEvent(conversation, now, { code: 'closed', reason: 'takeover_window' });
  }

  // --- actions from the dashboard --------------------------------------------------------------

  /** ChannelMessageService.closeConversation. */
  async close(input: { contact: SimContact; conversation_id: string; now: string; swept_until: string | null }) {
    const contact = structuredClone(input.contact);
    const now = new Date(input.now);
    await this.catchUp(contact, input.swept_until, now);
    const conversation = this.find(contact, input.conversation_id);
    if (closeHandsOverIntake(snapshot(conversation))) {
      try {
        await this.staleHandover(conversation, 'staff_replied', now, { notifyBuyer: false });
      } catch (error) {
        this.logger.error(`Simulated close could not hand over the intake: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    conversation.status = SESSION_STATUS.closed;
    addEvent(conversation, now, { code: 'closed', reason: 'manual' });
    return { contact, swept_until: latest(input.swept_until, now), report: { conversation_id: conversation.id, status: conversation.status } };
  }

  /** ChannelMessageService.takeOverConversation, with its refusals. */
  async takeOver(input: { contact: SimContact; conversation_id: string; now: string; swept_until: string | null }, actor: SimActor) {
    const contact = structuredClone(input.contact);
    const now = new Date(input.now);
    await this.catchUp(contact, input.swept_until, now);
    const conversation = this.find(contact, input.conversation_id);
    const decision = takeoverDecision(conversation.status);
    if (decision === 'closed') throw new ConflictException('This conversation is closed. A closed conversation cannot be taken over.');
    if (decision === 'not_allowed') throw new ConflictException(`A ${conversation.status} conversation cannot be taken over`);
    if (decision === 'take') {
      conversation.status = SESSION_STATUS.takenOver;
      conversation.takeover = { by_admin_id: actor.id, by_email: actor.email, by_name: actor.name, at: now.toISOString() };
      addEvent(conversation, now, { code: 'taken_over', by: actor.name });
    }
    return { contact, swept_until: latest(input.swept_until, now), report: { conversation_id: conversation.id, already: decision === 'already' } };
  }

  /** ChannelMessageService.replyAsAgent, minus the send: the reply is only recorded. */
  async agentReply(input: { contact: SimContact; conversation_id: string; text: string; now: string; swept_until: string | null }, actor: SimActor) {
    const contact = structuredClone(input.contact);
    const now = new Date(input.now);
    await this.catchUp(contact, input.swept_until, now);
    const conversation = this.find(contact, input.conversation_id);
    if (!agentReplyAllowed(conversation.status)) {
      throw new ConflictException('Replies can only be sent from the dashboard while the conversation is taken over');
    }
    conversation.messages.push({
      id: randomUUID(), at: now.toISOString(), kind: 'agent', text: input.text,
      processed_in: null, reply_to: null, result: null, author: actor.name, event: null,
    });
    return { contact, swept_until: latest(input.swept_until, now), report: { conversation_id: conversation.id } };
  }

  // --- helpers ---------------------------------------------------------------------------------

  private find(contact: SimContact, conversationId: string): SimConversation {
    const conversation = contact.conversations.find((entry) => entry.id === conversationId);
    if (!conversation) throw new NotFoundException(`Conversation ${conversationId} not found in this simulated contact`);
    return conversation;
  }

  /** A new conversations row: AI_ACTIVE, as the column's default makes it. */
  private startConversation(contact: SimContact, at: Date, carried: CarriedContext | null = null): SimConversation {
    const conversation: SimConversation = {
      id: randomUUID(), status: SESSION_STATUS.active, started_at: at.toISOString(), last_message_at: null,
      summary: null, intake: null, matter: null, takeover: null, refined: null, escalated: null, carried, messages: [],
    };
    contact.conversations.push(conversation);
    return conversation;
  }
}

// --- the snapshot, read and written the way the session service reads and writes rows -------------

function head(conversation: SimConversation): ConversationHead {
  return {
    id: conversation.id, status: conversation.status, started_at: conversation.started_at,
    last_message_at: conversation.last_message_at, handed_over_at: conversation.matter?.handed_over_at ?? null,
  };
}

/** UNANSWERED_UNCLEAR_SQL: when a question about an unclear message counts as never answered. */
function unansweredSince(conversation: SimConversation): number | null {
  const hours = sessionWindows().unclear_hours;
  const last = instant(conversation.last_message_at);
  const newest = newestCategorized(conversation)?.result;
  if (!hours || last === null || conversation.status !== SESSION_STATUS.active) return null;
  return newest?.others_reason === 'unclear' && newest.forward.status === 'WITHHELD' ? last + hours * HOUR_MS : null;
}

/** When staff last wrote in the conversation; null when they never did. */
function lastStaffMessage(conversation: SimConversation): number | null {
  const times = conversation.messages.filter((message) => message.kind === 'agent').map((message) => instant(message.at)).filter((time) => time !== null);
  return times.length ? Math.max(...times) : null;
}

/** One row of CLOSED_CONVERSATIONS_SQL, its category by the rule in conversation-category.sql.ts. */
function closedView(conversation: SimConversation) {
  const results = conversation.messages.map((message) => message.result).filter((result) => result !== null);
  return {
    id: conversation.id,
    last_message_at: conversation.last_message_at,
    category: conversation.matter?.category ?? (conversation.status === SESSION_STATUS.intake ? intakeCategory(conversation.intake) : null)
      ?? results.filter((result) => result.category !== 'OTHERS').at(-1)?.category ?? 'OTHERS',
    matter: conversation.matter as SessionMatter | null,
    fields: (conversation.intake?.fields ?? null) as Record<string, string> | null,
    fields_category: conversation.intake?.category ?? null,
    confidential: results.some((result) => reportsMisconduct(result.flags)),
  };
}

/** ConversationSessionService.load. */
function snapshot(conversation: SimConversation): SessionSnapshot {
  return {
    conversation_id: conversation.id,
    status: conversation.status,
    intake: conversation.intake as IntakeState | null,
    matter: conversation.matter as SessionMatter | null,
    last_message_at: conversation.last_message_at,
    takeover: conversation.takeover,
    refined: conversation.refined as SessionRefinement | null,
    escalated: (conversation.escalated ?? null) as SessionEscalation | null,
    carried: (conversation.carried ?? null) as CarriedContext | null,
  };
}

/**
 * ConversationSessionService.earlierTurns over the snapshot: every processed burst before this one
 * with how it was filed and what the customer wrote, and the assistant's replies in this
 * conversation. The anchor being processed is left out, as the real path leaves it out.
 */
export function earlierTurns(conversation: SimConversation, anchorId: string): EarlierTurns {
  const customer = conversation.messages.filter((message) => message.kind === 'customer');
  const turns = customer
    .filter((message) => message.result && message.id !== anchorId)
    .map((message) => ({
      inbound_message_id: message.id,
      category: message.result!.category,
      others_reason: message.result!.others_reason ?? null,
      label_source: message.result!.label_source,
      text: customer.filter((bubble) => bubble.processed_in === message.id || bubble.id === message.id)
        .sort((a, b) => (instant(a.at) ?? 0) - (instant(b.at) ?? 0))
        .map((bubble) => bubble.text).filter(Boolean).join('\n') || null,
      at: message.at,
      answered: message.result!.auto_reply.status === 'SENT',
    }));
  const replies = conversation.messages
    // A dashboard reply is an ASSISTANT row in the real table too.
    .filter((message) => (message.kind === 'assistant' || message.kind === 'agent') && message.reply_to !== anchorId && message.text)
    .map((message) => message.text);
  return { turns, replies };
}

function storedState(conversation: SimConversation): StoredState {
  return {
    intake: conversation.intake as IntakeState | null, matter: conversation.matter as SessionMatter | null, takeover: conversation.takeover,
    refined: conversation.refined as SessionRefinement | null,
    escalated: (conversation.escalated ?? null) as SessionEscalation | null,
  };
}

function writeState(conversation: SimConversation, status: string, state: StoredState, summary?: string | null) {
  conversation.status = status as SimConversation['status'];
  conversation.intake = (state.intake ?? null) as SimConversation['intake'];
  conversation.matter = (state.matter ?? null) as SimConversation['matter'];
  conversation.refined = (state.refined ?? null) as SimConversation['refined'];
  conversation.escalated = (state.escalated ?? null) as SimConversation['escalated'];
  conversation.summary = summary ?? conversation.summary;
}

/** ConversationSessionService.saveIntake / saveHandover: never once a person holds the conversation. */
function applyAdvance(conversation: SimConversation, advance: SessionAdvance) {
  if (advance.kind === 'intake') {
    if (heldByPerson(conversation.status, conversation.takeover)) return;
    writeState(conversation, SESSION_STATUS.intake, stateAfterIntake(storedState(conversation), advance.intake, advance.refined ?? null));
  }
  if (advance.kind === 'handover') {
    applyHandover(conversation, {
      intake: advance.intake, summary: advance.summary, matter: advance.matter, close: advance.close, refined: advance.refined ?? null,
      escalated: advance.escalated ?? null,
    });
  }
}

function applyHandover(conversation: SimConversation, input: {
  intake?: IntakeState | null; matter: SessionMatter; summary?: string | null; close?: boolean; refined?: SessionRefinement | null;
  escalated?: SessionEscalation | null;
}) {
  if (heldByPerson(conversation.status, conversation.takeover)) return;
  writeState(conversation, handoverStatus(input.close), stateAfterHandover(storedState(conversation), input), input.summary ?? null);
}

function addEvent(conversation: SimConversation, at: Date, event: Partial<SimEvent> & Pick<SimEvent, 'code'>) {
  conversation.messages.push({
    id: randomUUID(), at: at.toISOString(), kind: 'event', text: '',
    processed_in: null, reply_to: null, result: null, author: null,
    event: { reason: null, status: null, pic_name: null, pic_email: null, conversation_id: null, by: null, ...event },
  });
}

/** The newest categorized message: what handOverStaleIntake anchors a swept handover on. */
function newestCategorized(conversation: SimConversation): SimMessage | undefined {
  return conversation.messages
    .filter((message) => message.kind === 'customer' && message.result)
    .sort((a, b) => (instant(b.result!.classified_at) ?? 0) - (instant(a.result!.classified_at) ?? 0))[0];
}

function candidate(message: SimMessage): BurstCandidate {
  return { id: message.id, at_us: (instant(message.at) ?? 0) * 1000, processed_in_message_id: message.processed_in };
}

function burstRow(message: SimMessage): BurstMessageRow {
  return { id: message.id, created_at: message.at, message_type: 'text', content: { type: 'text', text: message.text } };
}

/**
 * The classifier's context: the contact's recent turns before the burst, across all its
 * conversations. The same window and count as InboundBurstService.historyRows (HISTORY_TURNS within
 * HISTORY_WINDOW_MS, oldest first), over the messages a real conversation would have stored —
 * customer messages, auto-replies and agent replies. The sweeper's handover line is a delivery,
 * not a stored message, so it is not context.
 */
export function simHistory(contact: SimContact, first: Pick<SimMessage, 'id' | 'at'>): HistoryRow[] {
  const firstAt = instant(first.at) ?? 0;
  const before = (message: SimMessage) => {
    const at = instant(message.at) ?? 0;
    return at < firstAt || (at === firstAt && message.id < first.id);
  };
  return contact.conversations
    .flatMap((conversation) => conversation.messages)
    .filter((message) => ['customer', 'assistant', 'agent'].includes(message.kind))
    .filter((message) => before(message) && (instant(message.at) ?? 0) >= firstAt - HISTORY_WINDOW_MS)
    .sort((a, b) => ((instant(a.at) ?? 0) - (instant(b.at) ?? 0)) || (a.id < b.id ? -1 : 1))
    .slice(-HISTORY_TURNS)
    .map((message) => ({
      direction: message.kind === 'customer' ? 'INBOUND' : 'OUTBOUND',
      role: message.kind === 'customer' ? 'USER' : 'ASSISTANT',
      message_type: 'text',
      content: { type: 'text', text: message.text },
    }));
}

function latest(sweptUntil: string | null, now: Date): string {
  const swept = instant(sweptUntil);
  return new Date(swept !== null && swept > now.getTime() ? swept : now.getTime()).toISOString();
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
