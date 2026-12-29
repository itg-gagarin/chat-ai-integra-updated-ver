import { Injectable, Logger, Optional } from '@nestjs/common';
import type { CategoryClassification, MessageCategory } from '@integra/shared';
import {
  changesMatter, clarifiesMatter, collectsReport, escalationSummary, pickVariant, quietStep, explainsItself, repeatsReply, unclearStep,
  type ConversationAlertReason, type EarlierTurns,
} from '../channels/conversation-rules';
import { ClassifierService, type MessageAttachment } from '../classifier/classifier.service';
import { asksSomething, asksWhoWeAre, isPureSalutation } from '../classifier/salutation';
import { carriedBackground, withCarriedNote } from '../channels/carried-context';
import { ConversationSessionService, SESSION_STATUS, isQuietWindow, type SessionSnapshot } from '../intake/conversation-session.service';
import { BUYER_REQUEST_LABEL, SALES, SalesIntakeService, heldReportIsHr, contextOf, intakeCategory, reportNeedsPersonNow, type IntakeDecision, type IntakeHandoverReason, type IntakeState } from '../intake/sales-intake.service';
import { LlmService } from '../llm/llm.service';
import { REPORT_LIST, emailLanguage, emailQuestions, emailRules } from '../email/email-rules';
import { bareReply } from '../email/email-wording';
import { writtenQuestion } from '../intake/checklist-defaults';
import { requestContext } from '../observability/request-context';
import { errorText, logEvent } from '../observability/structured-log';
import { PromptService, UNCLEAR_REPLY_MAX_CHARACTERS, type PicContactDetails, type ReplyLanguage } from '../prompt/prompt.service';
import { RetrievalService } from '../rag/retrieval.service';
import { OTHERS_NOT_FORWARDED, SILENT_OTHERS_REASONS, UNCLEAR_ESCALATED, type UnclearReplyMode } from '../rules/rule-policy.schema';
import { CategoryRouterService, type CategoryRoute } from './category-router.service';
import { EmailTurnService } from './email-turn.service';
import { chasesUs, notContacted, notContactedNote, waitsPatiently } from './not-contacted';
import { MAX_GREETINGS, MAX_REPLIES_AFTER_HANDOVER, addsNothing, alreadyAcknowledged, asksForContact, isBareAcknowledgement, repliesAfterHandover } from '../channels/quiet-follow-up';
import { AUDIT_CATEGORY, HR_MISCONDUCT_DESK, MISCONDUCT_FLAG, isMisconductDesk, misconductReplyProblems, reportQuestionProblems, reportsMisconduct, type MisconductDesk } from './misconduct-report';
import { OutputValidatorService } from './output-validator.service';

export interface ProcessInput {
  message: string;
  chatbot_id?: string;
  conversation_id?: string;
  message_id?: string;
  attachment?: MessageAttachment | null;
  sender?: { wa_number?: string; name?: string | null };
  /**
   * Earlier turns of this conversation, oldest first ("Customer: …" / "Assistant: …"). Lets the
   * classifier place a follow-up like "please guide us" that means nothing on its own.
   */
  history?: string[];
  /**
   * A session supplied by the caller instead of read from the database.
   *
   * Only the playground sets it: it simulates a conversation without creating one, so there is no
   * row to load. Passing `null` explicitly still means "no session", which is how a preview asks
   * for a first contact. Undefined keeps the old behaviour of looking the conversation up.
   */
  session?: SessionSnapshot | null;
  /**
   * The clock an intake is stamped with. Only the playground simulation sets it, because its
   * conversations run on a simulated clock that "Advance time" moves; everything else is now.
   */
  now?: Date;
}

/**
 * What the channel layer must carry out. The orchestrator decides; it does not send.
 *
 * There is no separate contact leg: since 2026-09-02 the PIC's details ride inside the
 * auto-reply text, so the sender receives one message rather than two.
 */
export interface DeliveryPlan {
  auto_reply: {
    send: boolean; text: string | null; language: ReplyLanguage; includes_pic_contact: boolean; reason?: string;
    /** True when an intake reply was worded by the model rather than taken from the policy. */
    generated?: boolean;
  };
  forward: {
    send: boolean; pic_id: string | null; pic_name: string | null; pic_wa_number: string | null; reason?: string;
    /** The collected checklist, added to what the PIC receives when an intake hands over. */
    summary?: string | null;
  };
}

/**
 * What the channel layer must do to the CONVERSATION, as opposed to the message.
 *
 *   single_shot  the pre-intake behaviour: reply, forward, hand over
 *   intake_ask   a SALES enquiry still being collected. Nothing is forwarded yet
 *   handover     the enquiry leaves the assistant; this is the only exit an intake has
 *   relay        a PIC already owns this matter, so the message is passed on in silence
 *   redirect     a follow-up in the quiet window after the PIC's contact was sent
 *   taken_over   an admin took the conversation over: classified for the reports, nothing sent
 *
 * `new_matter` is separate from the mode: it says the sender changed the subject, so this burst
 * belongs in a conversation of its own before anything else is carried out. `refined_from` is its
 * opposite: the message says what an OTHERS conversation was about, so the conversation stays one
 * and its matter is replaced (2026-10-30).
 */
export interface ConversationPlan {
  mode: 'single_shot' | 'intake_ask' | 'handover' | 'relay' | 'redirect' | 'taken_over';
  new_matter: boolean;
  /**
   * The category of the matter this message clarifies — OTHERS — when it does. The message is
   * handled as the first message of its own category, and the matter it replaces is named here so
   * the channel layer can record the change.
   */
  refined_from?: MessageCategory | null;
  /**
   * The forward carries the files the customer sent before the conversation was clarified, with
   * this message's own: on the turn that clarifies it, or on the handover of the intake it began.
   */
  earlier_attachments?: boolean;
  intake_state?: IntakeState | null;
  handover_reason?: IntakeHandoverReason | null;
  /** The checklist as the PIC reads it, when there is one. */
  summary?: string | null;
  /**
   * `conversation` when the category was taken from the conversation's matter rather than from
   * the classifier: a relayed follow-up, or a message in the quiet window after the contact.
   */
  label_source?: 'classifier' | 'conversation';
  /**
   * Set on the turn that hands an unclear conversation to the General PIC after its clarifying
   * questions (2026-10-30). The channel layer records it with the handover, once the forward went.
   */
  escalation?: { reason: 'unclear_escalated'; asked: number } | null;
  /** Raise the conversation in Overview "Needs attention" and by email (docs/PHASE-2-PLAN.md item 1). */
  alert?: ConversationAlertReason | null;
}

export interface ProcessResult {
  conversation_id?: string;
  message_id?: string;
  classification: CategoryClassification;
  route: {
    category: MessageCategory;
    pic: { id: string; name: string; wa_number: string; email: string | null; source: string } | null;
    special_action: CategoryRoute['special_action'];
    /** The desk the message was delivered to: the category, or a SALES product narrowing. */
    routing_key: string;
    product_group: { code: string; label: string } | null;
    /** Why the general Sales desk was used instead of a product desk. Null when one was used. */
    product_fallback_reason: CategoryRoute['product_fallback_reason'];
    /** Set when nobody active staffs the desk reports of misconduct go to. */
    desk_fallback_reason?: CategoryRoute['desk_fallback_reason'];
  };
  plan: DeliveryPlan;
  /** What happens to the conversation itself: intake, handover, relay, or the old single shot. */
  conversation: ConversationPlan;
  validation: { valid: boolean; errors: string[]; warnings: string[] };
  debug: {
    knowledge_hits: number;
    model?: string;
    usage?: Record<string, number | undefined>;
    latency_ms: number;
  };
}

const KNOWLEDGE_TOP_K = 4;
const KNOWLEDGE_MAX_CHARS = 4000;
/**
 * Adaptive thinking bills against max_tokens, so the old 450 ceiling would have been spent on
 * reasoning before a single reply token appeared. 2048 leaves the model room to think and still
 * finish a three-sentence acknowledgement; `effort: low` keeps that thinking proportionate to a
 * task this small.
 */
const AUTO_REPLY_MAX_TOKENS = 2048;
/** Eight or more digits, allowing the spaces and dashes people write numbers with. */
const PHONE_NUMBER = /\+?\d[\d\s-]{6,}\d/;
/**
 * The clarifying question is one or two sentences and is asked without thinking: the decision is
 * already made, and the answer is short. The same model and provider timeout as every reply.
 */
const UNCLEAR_REPLY_MAX_TOKENS = 300;
const EMAIL_ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const LINK = /\bhttps?:\/\/|\bwww\.|\b[\w-]+\.(?:com|co\.id|id|net|org|biz|info)\b/i;
/**
 * Words that call the customer's message unclear or ask them to clarify it, which the prompt
 * forbids: a concrete question about what they need is asked instead (2026-10-30).
 */
const CALLS_IT_UNCLEAR = [
  /\b(?:di|mem)?perjelas|\b(?:kurang|tidak|belum)\s+jelas|\bunclear\b|\bnot\s+clear\b|\bclarif(?:y|ication)\b|不清楚|澄清/i,
  // "boleh diceritakan kembali", "dijelaskan ulang", "say that again": asking them to repeat it.
  /\b(?:di)?(?:cerita|jelas|ulang|sampai|tulis|kirim|ketik)(?:kan|i)?\s+(?:kembali|ulang|lagi)\b/i,
  /\b(?:say|tell|explain|write|send)\b[^.?!]{0,20}\bagain\b|\brepeat\b|\brephrase\b|重复|再说一遍/i,
];
/** Sentence ends, for "one or two sentences"; a decimal or an abbreviation without a space is not one. */
const SENTENCE_END = /[.!?。！？]+(?=\s|$)/g;

/**
 * What is wrong with a generated clarifying question beyond the general reply checks, in the codes
 * the validation result records (2026-10-30). Each one sends the policy's variant instead.
 */
export function unclearReplyProblems(
  validated: { text: string; warnings: string[] }, earlierReplies: readonly string[], picNames: readonly string[],
): string[] {
  const text = validated.text.trim();
  const problems: string[] = [];
  // A cut-off question is no question: the truncation removed the very end that matters.
  if (validated.warnings.includes('response_truncated')) problems.push('response_too_long');
  if (text.length < 8) problems.push('response_too_short');
  if (!/[?？]$/.test(text)) problems.push('missing_question');
  if ((text.match(/[?？]/g) ?? []).length > 1) problems.push('more_than_one_question');
  if ((text.match(SENTENCE_END) ?? []).length > 2) problems.push('too_many_sentences');
  if (PHONE_NUMBER.test(text)) problems.push('contains_phone_number');
  if (EMAIL_ADDRESS.test(text)) problems.push('contains_email');
  if (LINK.test(text)) problems.push('contains_url');
  if (CALLS_IT_UNCLEAR.some((pattern) => pattern.test(text))) problems.push('calls_message_unclear');
  const lower = text.toLowerCase();
  if (picNames.some((name) => lower.includes(name.trim().toLowerCase()))) problems.push('names_a_pic');
  if (repeatsReply(text, earlierReplies)) problems.push('repeats_earlier_reply');
  return problems;
}

/**
 * Whether the message carries a file a person has to open. A sticker does not: it is a greeting,
 * and counting it here would forward every sticker the greeting policy means to keep back.
 */
function hasFile(attachment?: MessageAttachment | null): boolean {
  return Boolean(attachment?.type && attachment.type !== 'text' && attachment.type !== 'sticker');
}

@Injectable()
export class OrchestratorService {
  private readonly logger = new Logger(OrchestratorService.name);

  constructor(
    private readonly classifier: ClassifierService,
    private readonly router: CategoryRouterService,
    private readonly llm: LlmService,
    private readonly prompts: PromptService,
    private readonly output: OutputValidatorService,
    @Optional() private readonly retrieval?: RetrievalService,
    @Optional() private readonly intake?: SalesIntakeService,
    @Optional() private readonly sessions?: ConversationSessionService,
    @Optional() private readonly email?: EmailTurnService,
  ) {}

  /**
   * One inbound message, one pass:
   *   retrieve knowledge -> classify -> resolve PIC -> branch on the category action matrix
   *   -> generate the auto-reply -> validate -> hand a delivery plan to the channel layer.
   *
   * There is no conversation state, no workflow, and no follow-up turn. Nothing here sends
   * anything; the plan says what should be sent and the channel layer carries it out.
   */
  async process(input: ProcessInput): Promise<ProcessResult> {
    const started = performance.now();

    // Where this conversation already stood before the message arrived. The playground hands its
    // own simulated session in, because it has no conversation row to read one from.
    const session = input.session !== undefined
      ? input.session
      : (input.conversation_id && this.sessions ? await this.sessions.load(input.conversation_id) : null);

    // An admin holds the conversation: classified so the reports stay true, nothing else.
    if (session?.status === SESSION_STATUS.takenOver) return this.heldByAgent(input, session, started);

    const result = await this.decide(input, session, started);
    // The PIC reads what the last conversation was about, when this forward is about the same category.
    const { mode, new_matter } = result.conversation;
    if (session?.carried && this.intake && !new_matter && result.plan.forward.send && (mode === 'single_shot' || mode === 'handover')
      && !reportsMisconduct(result.classification.flags)) {
      result.plan.forward.summary = withCarriedNote(
        result.plan.forward.summary ?? null, session.carried, result.classification.category, (key) => this.intake!.fieldLabel(key, session.carried!.category));
    }
    // Nobody called them back: whoever has it now is told so before anything else.
    if (result.plan.forward.send && notContacted(input.message, result.classification, session)) {
      result.plan.forward.summary = [notContactedNote(session), result.plan.forward.summary].filter(Boolean).join('\n');
      result.conversation.alert = 'not_contacted';
    }
    return result;
  }

  private async decide(input: ProcessInput, session: SessionSnapshot | null, started: number): Promise<ProcessResult> {
    const background = this.background(session);
    const knowledge = await this.knowledgeContext(input.message);
    const plain = await this.classifier.classifyMessage({
      message: input.message,
      attachment: input.attachment,
      history: input.history,
      ...(background ? { background } : {}),
      knowledge_context: knowledge.context,
    });
    // "Belum ada yang menghubungi saya" is for a person, whatever the model made of it.
    const chasing = chasesUs(input.message, plain.category, session);
    const read = chasing && !plain.flags?.includes('repeated_chasing') ? { ...plain, flags: [...(plain.flags ?? []), 'repeated_chasing' as const] } : plain;
    // The decline is one line about an item we do not sell. Who wrote a whole proposal gets a person instead.
    const placed = read.category === 'OTHERS' && read.others_reason === 'out_of_scope' && explainsItself(input.message)
      // Nor is a question a greeting: filed as one it would never be answered (2026-12-29).
      || read.category === 'OTHERS' && read.others_reason === 'greeting' && !session?.matter && asksSomething(input.message)
      ? { ...read, others_reason: 'unclear' as const } : read;
    const classified = filedAsReport(placed, this.router.reportDesk(placed.category));

    const newMatter = changesMatter(session, classified);
    // The customer explained what an OTHERS conversation was about: no relay, no new conversation,
    // but the path a first message of that category takes. Both rules live in conversation-rules.
    const refined = clarifiesMatter(session, classified);
    // Either way nothing from the conversation so far carries into this turn's intake.
    const fresh = newMatter || refined;
    // The customer already holds the PIC's contact and is still on the same matter.
    if (isQuietWindow(session) && !fresh) return this.afterContact(input, classified, session!, started, knowledge);

    const classification = this.inContext(classified, session, newMatter);

    // The product signal only ever narrows SALES; CategoryRouterService ignores it otherwise.
    const routed = await this.router.route(
      classification.category,
      { product_category: classification.product_category, product_confidence: classification.product_confidence },
      {
        others_reason: classification.others_reason, confidence: classification.confidence, flags: classification.flags,
        is_complaint: classification.is_complaint,
        has_attachment: hasFile(input.attachment),
        low_confidence_guess: classified.low_confidence_guess ?? null,
        classification_failed: classified.classification_failed ?? false,
      },
    );
    const route = session?.carried && !newMatter ? await this.router.returning(routed, session.carried) : routed;

    // A PIC already owns this matter: pass the message on and say nothing. Answering again would
    // talk over the person who is handling it.
    if (session && !fresh && session.status === SESSION_STATUS.handedOver) {
      // The desk and the label both come from the matter, not from this message. A follow-up
      // reads as OTHERS more often than not ("oh ya, finishing walnut"): routed on its own it
      // would reach the General PIC instead of the salesperson holding the enquiry, and labelled
      // on its own it would count as a second, unrelated conversation in every report.
      const labelled = this.labelFromConversation(classification, session.matter);
      const matterRoute = labelled.category === classification.category ? route : await this.router.route(labelled.category);
      const deskOfRecord: CategoryRoute = session.matter
        ? { ...matterRoute, routing_key: session.matter.routing_key }
        : matterRoute;
      // The one message here that is answered: they wrote because nobody did. Email is left to the PIC's own mail.
      const report = isMisconductDesk(deskOfRecord.routing_key) || reportsMisconduct(labelled.flags);
      const told = !chasing || requestContext()?.channel === 'email'
        || repliesAfterHandover((await this.earlierTurns(input)).turns, session.released?.at) >= MAX_REPLIES_AFTER_HANDOVER;
      const answer = told ? null
        : report ? await this.misconductReply(labelled, input.message)
          : await this.autoReply(labelled, { ...deskOfRecord, include_pic_contact: false }, input.message, knowledge.context, { chasing: true });
      // Thanks, "ok", a greeting, spam: kept in the conversation, but no email for the PIC (2026-12-29).
      // Only the bare thanks of somebody reporting misconduct: the rest of theirs a person reads.
      const nothingNew = !chasing && !hasFile(input.attachment) && !classification.flags?.length && !classification.is_complaint && !classified.classification_failed
        && (isBareAcknowledgement(input.message) || (!report && classification.category === 'OTHERS' && !classification.needs_manual_review && !asksSomething(input.message)
          && (SILENT_OTHERS_REASONS as readonly string[]).includes(classification.others_reason ?? '')));
      return this.assemble(input, labelled, deskOfRecord, started, knowledge.hits, {
        auto_reply: answer ?? { send: false, text: null, language: labelled.language, includes_pic_contact: false, reason: 'handed_over_relay' },
        forward: nothingNew ? { send: false, pic_id: null, pic_name: null, pic_wa_number: null, reason: 'follow_up_nothing_new' } : {
          send: true,
          pic_id: session.matter?.pic_id ?? matterRoute.pic?.id ?? null,
          pic_name: session.matter?.pic_name ?? matterRoute.pic?.name ?? null,
          pic_wa_number: matterRoute.pic?.wa_number ?? null,
        },
      }, {
        mode: 'relay', new_matter: false, intake_state: session.intake ?? null,
        ...(session.matter ? { label_source: 'conversation' as const } : {}),
      }, answer?.validation, answer ? { model: answer.model, usage: answer.usage } : {});
    }

    // Email has rules of its own (Settings, Email rules). A report of misconduct and a question about
    // an employee keep their approved answers there too, in the reply's language and with no contact.
    if (this.email && requestContext()?.channel === 'email') {
      const asked = route.misconduct_reply ? await this.reportByEmail(input, classification) : null;
      if (asked) {
        return this.assemble(input, classification, route, started, knowledge.hits, { auto_reply: asked.reply, forward: this.forwardPlan(route, asked.summary) },
          { mode: 'single_shot', new_matter: newMatter }, asked.reply.validation, { model: asked.reply.model, usage: asked.reply.usage });
      }
      if (route.misconduct_reply || route.privacy_reply) {
        const reply = await this.autoReply({ ...classification, language: emailLanguage(classification.language) }, { ...route, include_pic_contact: false }, input.message, knowledge.context);
        return this.assemble(input, classification, route, started, knowledge.hits, { auto_reply: reply, forward: this.forwardPlan(route, null) },
          { mode: 'single_shot', new_matter: newMatter }, reply.validation, { model: reply.model, usage: reply.usage });
      }
      const answered = await this.email.run({
        input, classification, route, session, newMatter, fresh, others_reason: classified.others_reason ?? null,
        desk: (state) => this.deskForHandover(state, classification, route),
      });
      return this.assemble(input, classification, answered.route, started, knowledge.hits, answered.plan,
        this.clarified(answered.conversation, answered.plan, session, refined), answered.validation, answered.trace);
    }

    // A complaint or a warning label skips the questionnaire entirely and takes the ordinary
    // acknowledgement path, which is the one that carries the complaint tone. Interrogating
    // someone whose table arrived broken is worse than not collecting anything at all.
    const bypass = this.intakeBypass(classification, session, newMatter, fresh, input.now ?? new Date());
    if (!bypass) {
      const collected = await this.runIntake(input, classification, route, session, newMatter, fresh);
      if (collected) {
        return this.assemble(input, collected.classification, collected.route, started, knowledge.hits, collected.plan,
          this.clarified(collected.conversation, collected.plan, session, refined), collected.validation, collected.trace);
      }
    }

    const salutation = await this.salutationReply(classification, input);

    // A message nobody could place: asked about up to max_asks times, then handed to the General
    // PIC (2026-10-30). The count and the step are conversation-rules', shared with the simulation.
    const followUp = salutation ? null : await this.unclearFollowUp(input, classification, route, session);
    if (followUp) {
      return this.assemble(input, classification, followUp.route, started, knowledge.hits, followUp.plan,
        followUp.conversation, followUp.validation, followUp.trace);
    }

    const reply = salutation ?? await this.autoReply(classification, route, input.message, knowledge.context, { chasing, ...(newMatter ? {} : { background }) });

    const plan: DeliveryPlan = {
      auto_reply: reply,
      // Whatever the intake managed to collect before it was cut short still travels with it.
      forward: this.forwardPlan(route, bypass?.summary ?? null),
    };

    return this.assemble(input, classification, route, started, knowledge.hits, plan,
      this.clarified(bypass ?? { mode: 'single_shot', new_matter: newMatter }, plan, session, refined),
      reply.validation, { model: reply.model, usage: reply.usage });
  }

  /** The customer's last conversation as the model reads it, until this one has a matter of its own. */
  private background(session: SessionSnapshot | null): string | null {
    return session?.matter ? null : carriedBackground(session?.carried, (key) => this.intake?.fieldLabel(key, session?.carried?.category) ?? key);
  }

  // --- steps ------------------------------------------------------------------------------

  /** The forward of an ordinary turn: to the routed desk, or kept on the dashboard when the policy says so. */
  private forwardPlan(route: CategoryRoute, summary: string | null): DeliveryPlan['forward'] {
    return {
      // Sent even when the routed desk has no PIC: the channel layer widens the search to the
      // category desk and then General PIC, and records UNROUTED if all of them are empty.
      // Skipping here is how messages used to disappear without a trace.
      send: route.forward,
      pic_id: route.pic?.id ?? null,
      pic_name: route.pic?.name ?? null,
      pic_wa_number: route.pic?.wa_number ?? null,
      summary,
      ...(route.forward && !route.pic ? { reason: 'no_active_pic' } : {}),
      // A greeting, spam, OTP or unplaceable message the policy keeps on the dashboard.
      ...(route.forward_withheld ? { reason: OTHERS_NOT_FORWARDED } : {}),
    };
  }

  /**
   * A message nobody could place, in a conversation the assistant holds (2026-10-30).
   *
   * Before this, every such message got the same sentence and none of them reached anyone: three
   * in a row read as a broken bot, and the customer never got a person. Now the first max_asks
   * unclear turns are each asked one question about what the customer wrote, every one different,
   * and kept on the dashboard while the customer still has the chance to explain. The turn after
   * that tells them it is going to the team, and goes: to the General PIC, with what they wrote,
   * and the conversation is handed over like any other OTHERS forward.
   *
   * Returns null when this is not that case: another category or reason, the unclear reply
   * switched off in the policy, or a conversation the assistant does not hold.
   */
  private async unclearFollowUp(
    input: ProcessInput, classification: CategoryClassification, route: CategoryRoute, session: SessionSnapshot | null,
  ): Promise<{
    route: CategoryRoute; plan: DeliveryPlan; conversation: ConversationPlan; validation: ProcessResult['validation'];
    trace: { model?: string; usage?: Record<string, number | undefined> };
  } | null> {
    if (classification.category !== 'OTHERS' || route.others_reply !== 'unclear') return null;
    const config = this.router.unclearFollowUp();
    const earlier = await this.earlierTurns(input);
    const step = unclearStep({ session, earlier: earlier.turns, max_asks: config.max_asks, forwarded: route.forward, explained: explainsItself(input.message) });
    if (!step) return null;
    const language = classification.language;
    logEvent(this.logger, 'info', 'unclear_follow_up', {
      conversation_id: input.conversation_id ?? null, inbound_message_id: input.message_id ?? null,
      step: step.action, turn: step.turn, max_asks: config.max_asks, reply_mode: config.reply_mode,
    });

    if (step.action === 'ask') {
      const worded = await this.unclearQuestion(input, language, step.turn, earlier.replies, config.reply_mode, this.background(session));
      return {
        route,
        plan: {
          auto_reply: { send: true, text: worded.text, language, includes_pic_contact: false, reason: 'others_unclear', generated: worded.generated },
          // Still the policy's call: kept on the dashboard unless something makes it worth a person now.
          forward: this.forwardPlan(route, null),
        },
        conversation: { mode: 'single_shot', new_matter: false },
        validation: worded.validation,
        trace: { model: worded.model, usage: worded.usage },
      };
    }

    // Forwarded anyway by the existing rules (a warning label, a complaint, a file…): a person has
    // it now and the conversation is handed over, so a question would only have its answer relayed
    // in silence. The customer is told it went to the team; the forward and its reason are the
    // routing's own, and nothing is recorded as an escalation.
    if (step.action === 'forwarded') {
      const text = pickVariant(this.prompts.unclearHandoverVariants(language), 0, earlier.replies);
      return {
        route,
        plan: {
          auto_reply: text
            ? { send: true, text, language, includes_pic_contact: false, reason: 'others_unclear_handover' }
            : { send: false, text: null, language, includes_pic_contact: false, reason: 'no_reply_available' },
          forward: this.forwardPlan(route, null),
        },
        conversation: { mode: 'single_shot', new_matter: false },
        validation: { valid: true, errors: [], warnings: [] },
        trace: {},
      };
    }

    // The questions ran out. The General PIC is resolved here because the route withheld the
    // forward and so never looked one up.
    const desk = route.pic ? route : await this.router.route('OTHERS');
    const escalated: CategoryRoute = { ...route, pic: desk.pic, routing_key: desk.routing_key, forward: true, forward_withheld: false };
    const text = pickVariant(this.prompts.unclearHandoverVariants(language), step.turn - config.max_asks - 1, earlier.replies);
    return {
      route: escalated,
      plan: {
        auto_reply: text
          ? { send: true, text, language, includes_pic_contact: false, reason: 'others_unclear_handover' }
          : { send: false, text: null, language, includes_pic_contact: false, reason: 'no_reply_available' },
        forward: {
          send: true,
          pic_id: desk.pic?.id ?? null,
          pic_name: desk.pic?.name ?? null,
          pic_wa_number: desk.pic?.wa_number ?? null,
          summary: escalationSummary({ asked: step.asked, earlier: earlier.turns, current: input.message }),
          reason: UNCLEAR_ESCALATED,
        },
      },
      conversation: { mode: 'single_shot', new_matter: false, escalation: { reason: UNCLEAR_ESCALATED, asked: step.asked } },
      validation: { valid: true, errors: [], warnings: [] },
      trace: {},
    };
  }

  /**
   * The conversation's earlier turns and replies: from the caller when it holds the conversation
   * itself (the playground), otherwise from the database. Unreadable means none, logged: the
   * customer still gets an answer, at worst the first question again.
   */
  private async earlierTurns(input: ProcessInput): Promise<EarlierTurns> {
    const none: EarlierTurns = { turns: [], replies: [] };
    if (input.session !== undefined) return input.session?.earlier ?? none;
    if (!input.conversation_id || !this.sessions) return none;
    try {
      return await this.sessions.earlierTurns(input.conversation_id, input.message_id ?? null);
    } catch (error) {
      logEvent(this.logger, 'warn', 'unclear_history_unavailable', { conversation_id: input.conversation_id, error: errorText(error) });
      return none;
    }
  }

  /**
   * The clarifying question for this unclear turn. With reply_mode llm the model words it from what
   * the customer wrote; whatever it writes that breaks a rule, or a failed call, falls back to the
   * policy's variant for this turn, which is never one already sent in this conversation.
   */
  private async unclearQuestion(
    input: ProcessInput, language: ReplyLanguage, turn: number, replies: string[], mode: UnclearReplyMode, background: string | null = null,
  ): Promise<{ text: string; generated: boolean; validation: ProcessResult['validation']; model?: string; usage?: Record<string, number | undefined> }> {
    const template = pickVariant(this.prompts.unclearVariants(language), turn - 1, replies)
      ?? this.prompts.othersReply('unclear', language) ?? '';
    const verbatim = (errors: string[], warnings: string[] = []) => ({
      text: template, generated: false,
      validation: errors.length ? { valid: false, errors, warnings } : { valid: true, errors: [], warnings },
    });
    if (mode === 'template') return verbatim([]);

    try {
      const response = await this.llm.chat(
        this.prompts.buildUnclearReply({ language, senderMessage: input.message, history: input.history, turn, previousReplies: replies, ...(background ? { background } : {}) }),
        { purpose: 'unclear_reply', max_tokens: UNCLEAR_REPLY_MAX_TOKENS },
      );
      const validated = this.output.process(response.content, { expectedLanguage: language, maxLength: UNCLEAR_REPLY_MAX_CHARACTERS });
      const errors = [...validated.errors, ...unclearReplyProblems(validated, replies, await this.router.picNames())];
      const usage = response.usage as Record<string, number | undefined> | undefined;
      if (!errors.length) {
        return { text: validated.text, generated: true, validation: { valid: true, errors: [], warnings: validated.warnings }, model: response.model, usage };
      }
      logEvent(this.logger, 'warn', 'unclear_reply_rejected', { errors, fallback: 'template', turn });
      return { ...verbatim(errors, validated.warnings), model: response.model, usage };
    } catch (error) {
      logEvent(this.logger, 'error', 'unclear_reply_unavailable', { fallback: 'template', turn, error: errorText(error) });
      return verbatim(['generation_failed']);
    }
  }

  /**
   * Marks a plan made in a conversation that is being, or was, clarified from OTHERS (2026-10-30).
   *
   * On the clarifying turn the plan names the matter it replaces, and a forward carries the files
   * sent before it: the General PIC has them already, the desk that now owns the conversation does
   * not. An intake begun that way forwards nothing on that turn, so the files wait for its
   * handover, which is the first time that desk hears of the conversation.
   */
  private clarified(conversation: ConversationPlan, plan: DeliveryPlan, session: SessionSnapshot | null, refined: boolean): ConversationPlan {
    if (refined) return { ...conversation, refined_from: session!.matter!.category, earlier_attachments: plan.forward.send };
    const intakeHandover = session?.refined && session.status === SESSION_STATUS.intake
      && conversation.mode === 'handover' && !conversation.new_matter && plan.forward.send;
    return intakeHandover ? { ...conversation, earlier_attachments: true } : conversation;
  }

  /**
   * A bare salutation, left on its own for the whole quiet period, is greeted back (2026-10-14).
   *
   * Only a salutation: "halo", "selamat pagi kak", "您好". A thank-you or an "oke" shares the
   * classifier's `greeting` reason but is not one, and stays silent. Asking whether this is Integra
   * is greeted back too (asksWhoWeAre). A salutation followed within
   * the quiet period by the real question never reaches here on its own — the burst is merged and
   * classified as the question. The message is still forwarded, as every OTHERS message is.
   */
  private async salutationReply(classification: CategoryClassification, input: ProcessInput): Promise<(DeliveryPlan['auto_reply'] & {
    validation: ProcessResult['validation']; model?: string; usage?: Record<string, number | undefined>;
  }) | null> {
    if (classification.category !== 'OTHERS' || !this.router.salutationReplyEnabled()) return null;
    if ((classification.flags ?? []).length || !(isPureSalutation(input.message) || asksWhoWeAre(input.message))) return null;
    const text = this.prompts.salutationReply(classification.language);
    const greeted = (await this.earlierTurns(input)).replies.filter((reply) => reply === text).length;
    if (greeted >= MAX_GREETINGS) {
      return {
        send: false, text: null, language: classification.language, includes_pic_contact: false, reason: 'greeted_enough',
        validation: { valid: true, errors: [], warnings: [] },
      };
    }
    return {
      send: true, text, language: classification.language,
      includes_pic_contact: false, reason: 'others_salutation',
      validation: { valid: true, errors: [], warnings: [] },
    };
  }

  /**
   * A message about the same matter, written after the PIC's contact was sent (2026-12-22).
   *
   * Until then everything in this window was filed unread, a complaint included. Now it is
   * classified like any other message, and quietStep decides: a complaint, a warning label, a new
   * detail or a question is answered and goes to the same PIC, a message the classifier could not
   * read goes to the PIC unanswered, and thanks, greetings and spam are filed. The label stays the conversation's, as with a
   * relayed follow-up, so one enquiry never counts as two.
   *
   * It ends (2026-12-29): MAX_REPLIES_AFTER_HANDOVER answers, the last one pointing to the PIC, then
   * silence while the messages still reach the PIC. Past that only a request for the contact is
   * answered, once it has scrolled away. An applicant's repeated "belum ada kabar" is forwarded once.
   */
  private async afterContact(
    input: ProcessInput, classified: CategoryClassification & { classification_failed?: boolean },
    session: SessionSnapshot, started: number, knowledge: { context: string; hits: number },
  ): Promise<ProcessResult> {
    const matter = session.matter!;
    const chasing = chasesUs(input.message, matter.category, session);
    const earlier = await this.earlierTurns(input);
    const sent = repliesAfterHandover(earlier.turns, session.released?.at);
    const patient = waitsPatiently(matter.category, classified);
    const read = quietStep(patient ? { ...classified, flags: [] } : classified);
    const calm = read.action === 'answer' && !read.alert && !chasing;
    const step = calm && isBareAcknowledgement(input.message) ? { action: 'file' as const } : read;
    // Told "received" a moment ago, and asking nothing now: it still reaches the PIC.
    const acknowledged = calm && step.action === 'answer' && alreadyAcknowledged(input.message, earlier.turns, input.now ?? new Date());
    const labelled = this.labelFromConversation(classified, matter);
    const route = await this.router.route(matter.category, undefined, {
      flags: labelled.flags, is_complaint: labelled.is_complaint, others_reason: labelled.others_reason,
    });
    const conversation: ConversationPlan = {
      mode: 'redirect', new_matter: false, intake_state: session.intake ?? null, label_source: 'conversation',
      ...(step.action !== 'file' && step.alert ? { alert: step.alert } : {}),
    };
    const silent = {
      send: false, text: null, language: labelled.language, includes_pic_contact: false,
      reason: step.action === 'forward' ? 'closed_follow_up_unread' : step.action === 'answer' && sent >= MAX_REPLIES_AFTER_HANDOVER ? 'closed_follow_up_limit' : acknowledged ? 'closed_follow_up_acknowledged' : 'closed_follow_up_silent',
    };
    // Filed, nobody is sent it, so no PIC is named on the record.
    const desk: CategoryRoute = { ...route, routing_key: matter.routing_key, ...(step.action === 'file' ? { pic: null } : {}) };
    if (step.action === 'file') {
      return this.assemble(input, labelled, desk, started, knowledge.hits, {
        auto_reply: silent,
        forward: { send: false, pic_id: null, pic_name: null, pic_wa_number: null, reason: 'closed_after_contact' },
      }, conversation);
    }

    // They ask how to reach somebody, or this is the last answer: the contact they were given goes out
    // again, the same PIC's.
    const asked = asksForContact(input.message);
    const last = sent === MAX_REPLIES_AFTER_HANDOVER - 1 && requestContext()?.channel !== 'email';
    const contact = step.action === 'answer' && !acknowledged && desk.include_pic_contact && !desk.misconduct_reply && !desk.privacy_reply && (asked || last)
      ? await this.router.activePic(matter.pic_id) : null;
    const answers = sent < MAX_REPLIES_AFTER_HANDOVER
      || Boolean(asked && contact && !earlier.replies.slice(-MAX_REPLIES_AFTER_HANDOVER).some((text) => text.includes(contact.name)));
    const reply = step.action === 'answer' && !acknowledged && answers
      ? await this.autoReply(labelled, { ...desk, pic: contact ?? desk.pic, include_pic_contact: Boolean(contact) }, input.message, knowledge.context, { contactAlreadySent: true, chasing, last, said: earlier.replies })
      : null;
    return this.assemble(input, labelled, desk, started, knowledge.hits, {
      auto_reply: reply ?? silent,
      forward: patient && sent > 0 && addsNothing(input.message) ? {
        send: false, pic_id: null, pic_name: null, pic_wa_number: null, reason: 'chase_already_forwarded',
      } : {
        send: true,
        pic_id: matter.pic_id ?? route.pic?.id ?? null,
        pic_name: matter.pic_name ?? route.pic?.name ?? null,
        pic_wa_number: route.pic?.wa_number ?? null,
        reason: step.alert ?? 'quiet_follow_up',
      },
    }, conversation, reply?.validation, reply ? { model: reply.model, usage: reply.usage } : {});
  }

  /**
   * A message in a conversation an admin took over (2026-10-23).
   *
   * Nothing is answered, forwarded or asked — no intake, no salutation —
   * and a change of subject does not split the conversation: the person holding it reads the
   * whole exchange. The message is still classified, under its own label,
   * because the person answering it has not told the reports what it was about.
   */
  private async heldByAgent(input: ProcessInput, session: SessionSnapshot, started: number): Promise<ProcessResult> {
    const knowledge = await this.knowledgeContext(input.message);
    const classification = await this.classifier.classifyMessage({
      message: input.message,
      attachment: input.attachment,
      history: input.history,
      knowledge_context: knowledge.context,
    });
    const route = await this.router.route(
      classification.category,
      { product_category: classification.product_category, product_confidence: classification.product_confidence },
      {
        others_reason: classification.others_reason, confidence: classification.confidence, flags: classification.flags,
        is_complaint: classification.is_complaint,
        has_attachment: hasFile(input.attachment),
      },
    );
    // No PIC on the record: nobody was sent this message, so nobody is named as its recipient.
    const deskOfRecord: CategoryRoute = { ...route, pic: null };
    return this.assemble(input, classification, deskOfRecord, started, knowledge.hits, {
      auto_reply: { send: false, text: null, language: classification.language, includes_pic_contact: false, reason: 'taken_over' },
      forward: { send: false, pic_id: null, pic_name: null, pic_wa_number: null, reason: 'taken_over' },
    }, { mode: 'taken_over', new_matter: false, intake_state: session.intake ?? null, label_source: 'classifier' });
  }

  /**
   * A follow-up filed under the matter it belongs to. The classifier's reading of the message on
   * its own is replaced where it would contradict the conversation: the category, and the review
   * flag that a low-confidence "oke" would otherwise raise. Warning labels and the complaint flag
   * are kept, because those are about the message, not about what it is filed under.
   */
  private labelFromConversation(classification: CategoryClassification, matter: SessionSnapshot['matter']): CategoryClassification {
    if (!matter) return classification;
    return {
      ...classification,
      category: matter.category,
      needs_manual_review: false,
      others_reason: matter.category === 'OTHERS' ? classification.others_reason : null,
      product_category: matter.category === 'SALES' ? classification.product_category : null,
    };
  }

  /**
   * Builds the result and logs the decision. Every path through `process` ends here, so one line
   * in the log describes a relay, an intake question and an ordinary acknowledgement alike.
   */
  private assemble(
    input: ProcessInput,
    classification: CategoryClassification,
    route: CategoryRoute,
    started: number,
    knowledgeHits: number,
    plan: DeliveryPlan,
    conversation: ConversationPlan,
    validation: ProcessResult['validation'] = { valid: true, errors: [], warnings: [] },
    trace: { model?: string; usage?: Record<string, number | undefined> } = {},
  ): ProcessResult {
    const result: ProcessResult = {
      conversation_id: input.conversation_id,
      message_id: input.message_id,
      classification,
      route: {
        category: classification.category,
        pic: route.pic ? { id: route.pic.id, name: route.pic.name, wa_number: route.pic.wa_number, email: route.pic.email ?? null, source: route.pic.source } : null,
        special_action: route.special_action,
        routing_key: route.routing_key,
        product_group: route.product_group ? { code: route.product_group.code, label: route.product_group.label } : null,
        product_fallback_reason: route.product_fallback_reason,
        desk_fallback_reason: route.desk_fallback_reason ?? null,
      },
      plan,
      conversation,
      validation,
      debug: {
        knowledge_hits: knowledgeHits,
        model: trace.model,
        usage: trace.usage,
        latency_ms: Math.round(performance.now() - started),
      },
    };

    logEvent(this.logger, 'info', 'orchestrator_single_shot', {
      // Explicit, because the playground calls this without the worker's ids in its context.
      conversation_id: input.conversation_id ?? null,
      inbound_message_id: input.message_id ?? null,
      mode: conversation.mode,
      new_matter: conversation.new_matter,
      refined_from: conversation.refined_from ?? null,
      handover_reason: conversation.handover_reason ?? null,
      escalation: conversation.escalation?.reason ?? null,
      intake_turns: conversation.intake_state?.asked_turns ?? null,
      category: classification.category,
      others_reason: classification.others_reason,
      flags: classification.flags,
      is_complaint: classification.is_complaint,
      reply_suppression: route.reply_suppression,
      routing_key: route.routing_key,
      product_category: classification.product_category,
      product_confidence: classification.product_confidence,
      product_fallback_reason: route.product_fallback_reason,
      desk_fallback_reason: route.desk_fallback_reason ?? null,
      language: classification.language,
      confidence: classification.confidence,
      has_cv: classification.has_cv,
      needs_manual_review: classification.needs_manual_review,
      special_action: route.special_action,
      pic: route.pic?.name ?? null,
      auto_reply: plan.auto_reply.send,
      auto_reply_has_contact: plan.auto_reply.includes_pic_contact,
      forward: plan.forward.send,
      knowledge_hits: knowledgeHits,
      // Zero on a repeated request means something is invalidating the cached system prefix.
      cache_read_input_tokens: trace.usage?.cache_read_input_tokens ?? null,
      latency_ms: result.debug.latency_ms,
    });

    return result;
  }

  /**
   * A message read in the light of the conversation it arrived in.
   *
   * "20 set, sebelum akhir Desember" is an answer, not an enquiry: on its own the classifier
   * files it as OTHERS, and the intake that asked the question would stall until the sweeper
   * released it hours later. While an intake is running, an unplaceable message belongs to that
   * intake — the same rule the relay window already uses for a follow-up. A message that clearly
   * belongs to another category is a new matter and is left exactly as classified.
   */
  private inContext(
    classification: CategoryClassification,
    session: SessionSnapshot | null,
    newMatter: boolean,
  ): CategoryClassification {
    // An answer to Internal Audit's questions is part of the report: its desk, its marked subject and
    // its confidentiality, whatever the words read as on their own.
    if (collectsReport(session)) {
      return {
        ...classification, category: AUDIT_CATEGORY, others_reason: null, needs_manual_review: false,
        flags: reportsMisconduct(classification.flags) ? classification.flags : [...(classification.flags ?? []), MISCONDUCT_FLAG],
        product_category: null, product_confidence: 'unknown', product_reason: '',
      };
    }
    if (newMatter || session?.status !== SESSION_STATUS.intake) return classification;
    // A report of misconduct is never an answer to the intake's question, however unsure the model
    // was: it keeps its own category (conversation-rules makes it a new matter, so this is only a second lock).
    const current = intakeCategory(session.intake);
    if (classification.category === current || reportsMisconduct(classification.flags)) return classification;
    if (classification.category !== 'OTHERS' && classification.confidence !== 'low') return classification;
    return { ...classification, category: current as MessageCategory, others_reason: null, needs_manual_review: false };
  }

  /**
   * When an enquiry with a checklist must NOT be met with questions.
   *
   * A complaint or a warning label means a person should be reading this now, so the message
   * takes the ordinary acknowledgement path — the empathetic one — and is forwarded immediately.
   * Anything already collected still travels with it: the salesperson should not lose three
   * answers because the buyer lost patience on the fourth.
   *
   * Returns null when intake applies as normal. `fresh` is a new matter or a clarified OTHERS
   * conversation: either way nothing collected before belongs to this enquiry.
   */
  private intakeBypass(
    classification: CategoryClassification,
    session: SessionSnapshot | null,
    newMatter: boolean,
    fresh: boolean,
    now: Date,
  ): ConversationPlan | null {
    const { category } = classification;
    // Internal Audit's questions are for reports, so a label is no reason to skip them (runIntake).
    if (!this.intake?.enabled(category) || category === AUDIT_CATEGORY) return null;
    const reason: IntakeHandoverReason | null = classification.is_complaint
      ? 'complaint'
      : (classification.flags ?? []).length ? 'flagged' : null;
    if (!reason) return null;

    const collected = fresh || intakeCategory(session?.intake) !== category ? null : session?.intake ?? null;
    // Outside SALES there is nothing to hand over before the first answer: the message takes the
    // category's ordinary path, as it does with no checklist.
    if (!collected && category !== SALES) return null;
    const state = collected ? { ...collected, handover_reason: reason, handed_over_at: now.toISOString() } : null;
    return {
      mode: 'handover',
      new_matter: newMatter,
      intake_state: state,
      handover_reason: reason,
      summary: state ? this.intake.summary(state) : null,
    };
  }

  /**
   * Which Sales desk a finished intake belongs to.
   *
   * The product signal on the handover message is usually empty, because the handover lands on
   * whatever the buyer typed last. The collected answers name the product, so they are what the
   * product pass reads. Anything inconclusive leaves the original routing alone, which is the
   * general Sales desk — always staffed, and the answer the product router already gives.
   */
  private async deskForHandover(
    state: IntakeState,
    classification: CategoryClassification,
    route: CategoryRoute,
  ): Promise<CategoryRoute> {
    if (classification.product_category || classification.category !== SALES) return route;
    const collected = Object.values(state.fields).join(' ').trim();
    if (!collected) return route;

    const product = await this.classifier.classifyProduct(collected);
    if (!product.product_category) return route;

    return this.router.route(
      classification.category,
      { product_category: product.product_category, product_confidence: product.product_confidence },
      { others_reason: classification.others_reason, confidence: classification.confidence, flags: classification.flags },
    );
  }

  private returning(route: CategoryRoute, session: SessionSnapshot | null, fresh: boolean): Promise<CategoryRoute> | CategoryRoute {
    return session?.carried && !fresh ? this.router.returning(route, session.carried) : route;
  }

  /**
   * The intake: ask for what a salesperson would otherwise chase, then hand over. Since 2026-12-22
   * any category can have a checklist (Phase 2, item 15); SALES keeps its own rules for desks.
   *
   * Returns null when intake does not apply — no checklist, the feature switched off, or a
   * message that is not the start or continuation of an enquiry — and the caller falls through to
   * the single acknowledgement that came before this feature.
   */
  private async runIntake(
    input: ProcessInput,
    classification: CategoryClassification,
    route: CategoryRoute,
    session: SessionSnapshot | null,
    newMatter: boolean,
    fresh: boolean,
  ): Promise<{
    plan: DeliveryPlan; conversation: ConversationPlan; validation: ProcessResult['validation']; route: CategoryRoute;
    trace: { model?: string; usage?: Record<string, number | undefined> };
    classification: CategoryClassification;
  } | null> {
    const { category } = classification;
    if (!this.intake?.enabled(category)) return null;
    // SALES was answered by intakeBypass. For the rest: a complaint or a warning label is for a
    // person, and a route that is silent or kept on the dashboard has no way to ask.
    // Internal Audit is the exception (2026-12-23): its questions are who, which department and where,
    // so only a report is asked them, and an ordinary question to it is answered as before.
    const report = category === AUDIT_CATEGORY && reportsMisconduct(classification.flags);
    if (category === AUDIT_CATEGORY ? !report : category !== SALES && (classification.is_complaint || (classification.flags ?? []).length)) return null;
    if (category !== SALES && (!route.auto_reply || !route.forward)) return null;

    // A new matter starts from nothing: the previous enquiry's answers describe a different order.
    // So does a clarified OTHERS conversation, which never had an enquiry to collect for.
    const previous = fresh || intakeCategory(session?.intake) !== category ? null : session?.intake ?? null;
    if (report && !previous && reportNeedsPersonNow(classification.flags)) return null;
    const now = input.now ?? new Date();
    const opening = previous && !previous.handover_reason ? previous : this.intake.start(undefined, now, category);

    const extraction = await this.intake.extract({ message: input.message, state: opening, history: input.history });
    const merged = this.intake.merge(opening, extraction, now);
    const decision = this.intake.decide({
      state: report ? this.intake.noteReport(merged, input.message, classification.report_type, classification.reports_hr) : merged, classification, extraction, now,
    });

    // The desk is decided from what was COLLECTED, not from the last thing typed. An intake
    // usually hands over on "Desember" or "200 unit", which names no product, so routing on that
    // message alone dropped every collected lead on the general Sales desk.
    // "Mau lapor" says no kind, so Internal Audit asks; harassment told in the answer is still HR's.
    const hr = decision.action === 'handover' && heldReportIsHr(decision.state);
    const filed = hr ? { ...classification, category: HR_MISCONDUCT_DESK.category } : classification;
    const desk = hr ? await this.router.route(HR_MISCONDUCT_DESK.category, undefined, { flags: classification.flags })
      : decision.action === 'handover'
      ? await this.returning(await this.deskForHandover(decision.state, classification, route), session, fresh)
      : route;

    const pic = decision.action === 'handover' && this.intake.sharesContact(category) ? desk.pic : null;
    const worded = await this.intakeWording(input, classification, decision, pic, opening.asked_turns === 0, fresh ? null : this.background(session));
    const text = pic ? this.prompts.withPicContact(worded.text, classification.language, pic) : worded.text;

    return {
      classification: filed,
      route: desk,
      plan: {
        auto_reply: {
          send: true, text, language: classification.language,
          includes_pic_contact: Boolean(pic),
          reason: decision.action === 'handover' ? `intake_handover_${decision.reason}`
            : decision.action === 'acknowledge' ? 'intake_acknowledge' : 'intake_question',
          generated: worded.generated,
        },
        forward: {
          // The whole point of intake: nothing reaches a PIC until there is something worth
          // reading. Leaving intake always forwards, and the sweeper guarantees leaving it.
          send: decision.action === 'handover',
          pic_id: desk.pic?.id ?? null,
          pic_name: desk.pic?.name ?? null,
          pic_wa_number: desk.pic?.wa_number ?? null,
          summary: decision.action === 'handover' ? decision.summary : null,
          ...(decision.action === 'handover' && !desk.pic ? { reason: 'no_active_pic' } : {}),
        },
      },
      conversation: {
        mode: decision.action === 'handover' ? 'handover' : 'intake_ask',
        new_matter: newMatter,
        intake_state: decision.state,
        handover_reason: decision.action === 'handover' ? decision.reason : null,
        summary: decision.action === 'handover' ? decision.summary : null,
        // A CV or a price list usually comes with the first message, long before the last answer.
        ...(decision.action === 'handover' && category !== SALES ? { earlier_attachments: true } : {}),
      },
      validation: worded.validation,
      trace: { model: worded.model, usage: worded.usage },
    };
  }

  /**
   * The words of one intake turn.
   *
   * The model writes them, for every category that asks (a report to Internal Audit in
   * reportWording), unless SALES_INTAKE_REPLY_MODE=template sends the policy's own: answering what the buyer actually
   * said — but the decision it words was made above and does not change, and anything it writes
   * that the validator rejects, or that carries a phone number, falls back to the verbatim text.
   */
  private async intakeWording(
    input: ProcessInput,
    classification: CategoryClassification,
    decision: IntakeDecision,
    pic: PicContactDetails | null,
    firstReply: boolean,
    background: string | null = null,
  ): Promise<{ text: string; generated: boolean; validation: ProcessResult['validation']; model?: string; usage?: Record<string, number | undefined> }> {
    const verbatim = { text: decision.text, generated: false };
    if (!this.intake?.conversational()) return { ...verbatim, validation: { valid: true, errors: [], warnings: [] } };
    const { category } = classification;
    if (category === AUDIT_CATEGORY) return this.reportWording(input, classification, decision, firstReply);

    const language = classification.language;
    const contactLength = pic ? this.prompts.picContactLine(language, pic).length + 2 : 0;
    const maxLength = Math.max(120, Number(process.env.MAX_RESPONSE_LENGTH ?? 480) - contactLength);
    const collected = this.intake.fieldsFor(decision.state.scope, category)
      .map((field) => ({ label: field.label, value: (decision.state.fields[field.key] ?? '').trim() }))
      .filter((field) => field.value);
    const ask = decision.action === 'ask'
      ? decision.asked.map((field) => ({ label: field.label, question: contextOf(field, language, category) }))
      : decision.action === 'handover' && decision.asked
        ? [{ label: decision.asked.label, question: contextOf(decision.asked, language, category) }]
        : [];

    try {
      const response = await this.llm.chat(
        this.prompts.buildIntakeReply({
          ...(category === SALES ? {} : { category, approved: decision.text }),
          language, task: decision.action, senderMessage: input.message, history: input.history,
          collected, ask, firstReply, ...(background ? { background } : {}), complete: decision.action === 'handover' && decision.reason === 'complete',
          appendsContact: Boolean(pic),
          buyerRequest: decision.state.buyer_request ? BUYER_REQUEST_LABEL[decision.state.buyer_request] : null,
        }),
        { purpose: 'reply', max_tokens: AUTO_REPLY_MAX_TOKENS, thinking: true, effort: 'low' },
      );
      const validated = this.output.process(response.content, { expectedLanguage: language, maxLength });
      // The contact line is the system's to write. A number in the model's text is invented.
      const errors = [...validated.errors];
      if (PHONE_NUMBER.test(validated.text)) errors.push('contains_phone_number');
      // A turn that asks must contain a question. A model that decides the buyer has already
      // answered writes a closing instead, and the buyer then waits on a handover that never comes.
      if (decision.action === 'ask' && !/[?？]/.test(validated.text)) errors.push('missing_question');
      if (category !== SALES && (validated.text.match(/[?？]/g) ?? []).length > 1) errors.push('several_questions');
      if (category !== SALES && decision.action === 'handover' && /[?？]/.test(validated.text)) errors.push('unexpected_question');
      // And a turn that only answers the buyer must not slip a question back in: that is exactly
      // the habit this turn exists to break.
      if (decision.action === 'acknowledge' && /[?？]/.test(validated.text)) errors.push('unexpected_question');
      if (!errors.length) {
        return {
          text: validated.text, generated: true,
          validation: { valid: true, errors: [], warnings: validated.warnings },
          model: response.model, usage: response.usage as Record<string, number | undefined> | undefined,
        };
      }
      logEvent(this.logger, 'warn', 'intake_reply_rejected', { errors, fallback: 'policy_wording' });
      return { ...verbatim, validation: { valid: false, errors, warnings: validated.warnings } };
    } catch (error) {
      logEvent(this.logger, 'error', 'intake_reply_unavailable', { fallback: 'policy_wording', error: errorText(error) });
      return { ...verbatim, validation: { valid: false, errors: ['generation_failed'], warnings: [] } };
    }
  }

  /**
   * The words of one turn with somebody reporting misconduct to Internal Audit (2026-12-23), under the
   * checks every reply to a report passes. Whatever fails them goes out in the approved wording.
   */
  private async reportWording(
    input: ProcessInput, classification: CategoryClassification, decision: IntakeDecision, firstReply: boolean,
  ): Promise<{ text: string; generated: boolean; validation: ProcessResult['validation']; model?: string; usage?: Record<string, number | undefined> }> {
    const { language } = classification;
    const { state, text: approved } = decision;
    const verbatim = { text: approved, generated: false };
    const asked = decision.action === 'ask' ? decision.asked : [];
    const known = this.intake!.fields(AUDIT_CATEGORY).filter((field) => state.fields[field.key]?.trim()).map((field) => field.label);
    try {
      const response = await this.llm.chat(
        decision.action === 'handover'
          ? this.prompts.buildMisconductReply({ language, senderMessage: input.message, closing: { approved, complete: decision.reason === 'complete' } })
          : this.prompts.buildReportQuestion({
            language, senderMessage: input.message, history: input.history, known, approved, firstReply,
            ask: asked.map((field) => contextOf(field, language, AUDIT_CATEGORY)),
          }),
        { purpose: 'reply', max_tokens: AUTO_REPLY_MAX_TOKENS, thinking: true, effort: 'low' },
      );
      const validated = this.output.process(response.content, { expectedLanguage: language, maxLength: Math.max(120, Number(process.env.MAX_RESPONSE_LENGTH ?? 480)) });
      const context = {
        language, approved, picNames: await this.router.picNames(), reported: state.fields.reported_person,
        // A name given three messages ago is as little to be repeated as one given now.
        senderMessage: [...(state.said ?? []), input.message].join('\n'),
      };
      const errors = [...new Set([
        ...validated.errors,
        ...(validated.warnings.includes('response_truncated') ? ['response_too_long'] : []),
        ...(decision.action === 'handover' ? misconductReplyProblems(validated.text, context) : reportQuestionProblems(validated.text, context, asked.map((field) => field.key))),
      ])];
      const trace = { model: response.model, usage: response.usage as Record<string, number | undefined> | undefined };
      if (!errors.length) return { text: validated.text, generated: true, validation: { valid: true, errors: [], warnings: validated.warnings }, ...trace };
      logEvent(this.logger, 'warn', 'report_reply_rejected', { errors, fallback: 'policy_wording' });
      return { ...verbatim, validation: { valid: false, errors, warnings: validated.warnings }, ...trace };
    } catch (error) {
      logEvent(this.logger, 'error', 'report_reply_unavailable', { fallback: 'policy_wording', error: errorText(error) });
      return { ...verbatim, validation: { valid: false, errors: ['generation_failed'], warnings: [] } };
    }
  }

  /**
   * A report to Internal Audit by email (2026-12-23): its questions go out with the answer, all in one
   * mail, while the report itself goes to the PIC at once. The answers reach the PIC as any later
   * mail of the thread does. Null when there is nothing to ask, and the approved reply is sent.
   */
  private async reportByEmail(input: ProcessInput, classification: CategoryClassification): Promise<{
    reply: DeliveryPlan['auto_reply'] & { validation: ProcessResult['validation']; model?: string; usage?: Record<string, number | undefined> }; summary: string | null;
  } | null> {
    if (classification.category !== AUDIT_CATEGORY || !this.intake?.enabled(AUDIT_CATEGORY) || reportNeedsPersonNow(classification.flags)) return null;
    const now = input.now ?? new Date();
    const opening: IntakeState = { ...this.intake.start(undefined, now, AUDIT_CATEGORY), channel: 'email', list: REPORT_LIST };
    const state = this.intake.merge(opening, await this.intake.extract({ message: input.message, state: opening, history: input.history }), now);
    const missing = emailQuestions(REPORT_LIST).filter((entry) => !state.fields[entry.key]?.trim());
    const known = this.intake.collected(state);
    const summary = known.length ? this.intake.summary({ ...state, handover_reason: 'forwarded_now' }) : null;
    if (!missing.length) return null;

    const language = emailLanguage(classification.language);
    const questions = missing.map((entry) => writtenQuestion({ label: entry.label, questions: entry.ask }, language)).join(' ');
    const approved = `${this.prompts.misconductReply(language)}\n\n${language === 'id'
      ? `Bila Anda mengetahuinya, mohon balas email ini dengan jawaban atas pertanyaan berikut. ${questions}`
      : `If you know them, please reply to this email with the answers to the following. ${questions}`}`;
    const reply = { send: true, language, includes_pic_contact: false, reason: 'misconduct_report_questions' };
    const fallback = (validation: ProcessResult['validation']) => ({ summary, reply: { ...reply, text: approved, generated: false, validation } });
    if (emailRules().wording === 'fixed') return fallback({ valid: true, errors: [], warnings: [] });
    try {
      const response = await this.llm.chat(this.prompts.buildReportQuestion({
        language, senderMessage: input.message, history: input.history, known: known.map((entry) => entry.label), approved, firstReply: true, email: true,
        ask: missing.map((entry) => entry.ask.id),
      }), { purpose: 'reply', max_tokens: AUTO_REPLY_MAX_TOKENS, thinking: true, effort: 'low' });
      const validated = this.output.process(bareReply(response.content), { expectedLanguage: language, maxLength: 900 });
      const errors = [...new Set([
        ...validated.errors,
        ...(validated.warnings.includes('response_truncated') ? ['response_too_long'] : []),
        ...reportQuestionProblems(validated.text, {
          language, approved, senderMessage: input.message, picNames: await this.router.picNames(), reported: state.fields.reported_person,
        }, missing.map((entry) => entry.key), true),
      ])];
      if (errors.length) {
        logEvent(this.logger, 'warn', 'report_reply_rejected', { errors, fallback: 'policy_wording' });
        return fallback({ valid: false, errors, warnings: validated.warnings });
      }
      return { summary, reply: {
        ...reply, text: validated.text, generated: true, validation: { valid: true, errors: [], warnings: validated.warnings },
        model: response.model, usage: response.usage as Record<string, number | undefined> | undefined,
      } };
    } catch (error) {
      logEvent(this.logger, 'error', 'report_reply_unavailable', { fallback: 'policy_wording', error: errorText(error) });
      return fallback({ valid: false, errors: ['generation_failed'], warnings: [] });
    }
  }

  /**
   * Retrieval is context, never the answer. The excerpts help the classifier recognise company
   * terminology and help the acknowledgement sound informed; they are never quoted at the sender
   * as a reply (rag/ and knowledge/ stay intact for future use).
   */
  private async knowledgeContext(message: string): Promise<{ context: string; hits: number }> {
    if (!this.retrieval) return { context: '', hits: 0 };
    try {
      const hits = await this.retrieval.retrieve(message, { topK: KNOWLEDGE_TOP_K });
      const context = hits.map((hit) => hit.document.pageContent).filter(Boolean).join('\n---\n').slice(0, KNOWLEDGE_MAX_CHARS);
      return { context, hits: hits.length };
    } catch (error) {
      this.logger.warn(`Knowledge retrieval unavailable: ${error instanceof Error ? error.message : String(error)}`);
      return { context: '', hits: 0 };
    }
  }

  private async autoReply(
    classification: CategoryClassification,
    route: CategoryRoute,
    senderMessage: string,
    knowledge: string,
    options: { contactAlreadySent?: boolean; background?: string | null; chasing?: boolean; last?: boolean; said?: string[] } = {},
  ): Promise<DeliveryPlan['auto_reply'] & { validation: ProcessResult['validation']; model?: string; usage?: Record<string, number | undefined> }> {
    const language = classification.language;
    const empty = { valid: true, errors: [], warnings: [] };
    if (!route.auto_reply) {
      // Two ways to get here: a category that never replies, and an OTHERS reason that must stay
      // silent. The second is the reason this says why rather than just "no".
      return {
        send: false, text: null, language, includes_pic_contact: false,
        reason: route.reply_suppression ?? 'category_has_no_auto_reply',
        validation: empty,
      };
    }

    // The two OTHERS replies are sent as written. A decline and a "tell us what this file is"
    // are the same every time, and a model asked to reword them can only make them worse — by
    // apologising into an admission, or by softening a decline into a maybe.
    if (route.others_reply) {
      const text = this.prompts.othersReply(route.others_reply, language);
      return text
        ? { send: true, text, language, includes_pic_contact: false, reason: `others_${route.others_reply}`, validation: empty }
        : { send: false, text: null, language, includes_pic_contact: false, reason: 'no_reply_available', validation: empty };
    }

    // A report of misconduct is answered personally, by the model, and checked before it goes.
    if (route.misconduct_reply) return this.misconductReply(classification, senderMessage);

    // An outsider asking about a named employee gets the approved wording as written. A model
    // asked to acknowledge "is Budi working there?" can slip into confirming or denying it, and
    // the template cannot. No contact line: the router already left it out.
    if (route.privacy_reply) {
      return this.templateReply(classification.category, language, null, empty, 'employee_inquiry_template');
    }

    const pic = route.include_pic_contact ? route.pic : null;
    // The category is set to send its approved text as written: nothing is generated.
    const followUp = (validation: ProcessResult['validation'], reason = 'follow_up_fallback') => ({
      send: true, text: this.prompts.withPicContact(this.prompts.followUpReply(language, Boolean(options.last), Boolean(pic)), language, pic), language,
      includes_pic_contact: Boolean(pic), reason, validation,
    });
    if (route.reply_mode === 'exact' && options.contactAlreadySent) return followUp(empty, 'exact_template');
    if (route.reply_mode === 'exact') return this.templateReply(classification.category, language, pic, empty, 'exact_template');

    // The contact line is appended, not generated, so its length is reserved out of the budget
    // rather than left to chance.
    const contactLength = pic ? this.prompts.picContactLine(language, pic).length + 2 : 0;
    const maxLength = Math.max(120, Number(process.env.MAX_RESPONSE_LENGTH ?? 480) - contactLength);
    // Given once, with the first reply: repeated under every follow-up it is all the customer reads.
    const requiredLink = classification.category === 'JOB' && !options.contactAlreadySent ? this.prompts.careerLink() : undefined;

    try {
      const response = await this.llm.chat(
        this.prompts.buildAutoReply({
          category: classification.category, language, senderMessage, knowledgeContext: knowledge, pic,
          isComplaint: classification.is_complaint,
          ...(options.contactAlreadySent ? { contactAlreadySent: true } : {}),
          ...(options.chasing ? { chasing: true } : {}),
          ...(options.last ? { last: true } : {}),
          ...(options.said?.length ? { said: options.said.slice(-3) } : {}),
          ...(options.background ? { background: options.background } : {}),
        }),
        { purpose: 'reply', max_tokens: AUTO_REPLY_MAX_TOKENS, thinking: true, effort: 'low' },
      );
      const validated = this.output.process(response.content, { expectedLanguage: language, maxLength, requiredLink });
      if (validated.valid && options.said && repeatsReply(validated.text, options.said)) {
        validated.valid = false;
        validated.errors.push('repeats_earlier_reply');
      }
      if (validated.valid) {
        return {
          send: true, text: this.prompts.withPicContact(validated.text, language, pic), language,
          includes_pic_contact: Boolean(pic),
          validation: { valid: true, errors: [], warnings: validated.warnings },
          model: response.model, usage: response.usage as Record<string, number | undefined> | undefined,
        };
      }
      logEvent(this.logger, 'warn', 'auto_reply_rejected', { errors: validated.errors, fallback: 'template' });
      const rejected = { valid: false, errors: validated.errors, warnings: validated.warnings };
      return options.contactAlreadySent ? followUp(rejected) : this.templateReply(classification.category, language, pic, rejected);
    } catch (error) {
      logEvent(this.logger, 'error', 'auto_reply_unavailable', { fallback: 'template', error: errorText(error) });
      const failed = { valid: false, errors: ['generation_failed'], warnings: [] };
      return options.contactAlreadySent ? followUp(failed) : this.templateReply(classification.category, language, pic, failed);
    }
  }

  /**
   * The reply to a report of misconduct by an employee (2026-12-11): written by the model for this
   * sender in their language, following the user's approved wording with at most one short line of
   * concern, and with no PIC contact. What it may and may not
   * say is in PromptService.buildMisconductReply; what can be checked is checked here
   * (misconductReplyProblems), and anything that fails, or a failed call, sends the approved
   * `misconduct_report` text from response-policy.yaml instead.
   *
   * Knowledge excerpts are not given to the model: nothing about the company helps here, and a
   * name in them is one more name it could repeat.
   */
  private async misconductReply(
    classification: CategoryClassification, senderMessage: string,
  ): Promise<DeliveryPlan['auto_reply'] & { validation: ProcessResult['validation']; model?: string; usage?: Record<string, number | undefined> }> {
    const language = classification.language;
    const approved = this.prompts.misconductReply(language);
    const fallback = (validation: ProcessResult['validation']) => approved
      ? { send: true, text: approved, language, includes_pic_contact: false, reason: 'misconduct_report_template', generated: false, validation }
      : { send: false, text: null, language, includes_pic_contact: false, reason: 'no_reply_available', validation };
    const maxLength = Math.max(120, Number(process.env.MAX_RESPONSE_LENGTH ?? 480));

    try {
      const response = await this.llm.chat(
        this.prompts.buildMisconductReply({ language, senderMessage }),
        { purpose: 'reply', max_tokens: AUTO_REPLY_MAX_TOKENS, thinking: true, effort: 'low' },
      );
      const validated = this.output.process(response.content, { expectedLanguage: language, maxLength });
      const errors = [
        ...validated.errors,
        // A cut-off reply may have lost the very sentence that says the team will be in touch.
        ...(validated.warnings.includes('response_truncated') ? ['response_too_long'] : []),
        ...misconductReplyProblems(validated.text, { language, senderMessage, picNames: await this.router.picNames(), approved }),
      ];
      const usage = response.usage as Record<string, number | undefined> | undefined;
      if (!errors.length) {
        return {
          send: true, text: validated.text, language, includes_pic_contact: false, reason: 'misconduct_report_reply', generated: true,
          validation: { valid: true, errors: [], warnings: validated.warnings }, model: response.model, usage,
        };
      }
      logEvent(this.logger, 'warn', 'misconduct_reply_rejected', { errors, fallback: 'template' });
      return { ...fallback({ valid: false, errors: [...new Set(errors)], warnings: validated.warnings }), model: response.model, usage };
    } catch (error) {
      logEvent(this.logger, 'error', 'misconduct_reply_unavailable', { fallback: 'template', error: errorText(error) });
      return fallback({ valid: false, errors: ['generation_failed'], warnings: [] });
    }
  }

  /**
   * The approved wording from response-policy.yaml. A failed generation must not cost the sender
   * their acknowledgement, and the template is already policy-compliant by construction.
   */
  private templateReply(
    category: MessageCategory, language: ReplyLanguage, pic: PicContactDetails | null,
    validation: ProcessResult['validation'], reason = 'template_fallback',
  ): DeliveryPlan['auto_reply'] & { validation: ProcessResult['validation'] } {
    const text = this.prompts.templateReply(category, language);
    return text
      ? { send: true, text: this.prompts.withPicContact(text, language, pic), language, includes_pic_contact: Boolean(pic), reason, validation }
      : { send: false, text: null, language, includes_pic_contact: false, reason: 'no_reply_available', validation };
  }
}

/**
 * A report of misconduct is filed with its own desk (misconductDeskFor). ClassifierService.settle already does so; this
 * holds the pipeline to it for any classification that did not come through settle, so neither
 * the intake nor the product desks ever see a report.
 */
function filedAsReport<T extends CategoryClassification>(classification: T, desk: MisconductDesk): T {
  if (!reportsMisconduct(classification.flags) || classification.category === desk.category) return classification;
  return {
    ...classification, category: desk.category, others_reason: null,
    product_category: null, product_confidence: 'unknown', product_reason: '',
  };
}
