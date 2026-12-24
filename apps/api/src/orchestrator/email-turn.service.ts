import { Injectable, Logger } from '@nestjs/common';
import type { CategoryClassification } from '@integra/shared';
import {
  COMPLAINT_LIST, emailLanguage, emailQuestions, emailRules, emailTeam, workingTeam, type EmailLanguage, type EmailQuestion,
} from '../email/email-rules';
import { EMAIL_REPLY_MAX_CHARACTERS, bareReply, emailReplyProblems, emailReplyPrompt, fixedReply, type EmailTask } from '../email/email-wording';
import type { SessionSnapshot } from '../intake/conversation-session.service';
import { SALES, SalesIntakeService, intakeCategory, type IntakeHandoverReason, type IntakeState } from '../intake/sales-intake.service';
import { LlmService } from '../llm/llm.service';
import { errorText, logEvent } from '../observability/structured-log';
import { PromptService } from '../prompt/prompt.service';
import { CategoryRouterService, type CategoryRoute } from './category-router.service';
import type { ConversationPlan, DeliveryPlan, ProcessInput, ProcessResult } from './orchestrator.service';
import { OutputValidatorService } from './output-validator.service';

export interface EmailTurnInput {
  input: ProcessInput;
  classification: CategoryClassification;
  route: CategoryRoute;
  session: SessionSnapshot | null;
  newMatter: boolean;
  /** Nothing collected before belongs to this message. */
  fresh: boolean;
  /** Why the mail on its own was OTHERS, before the running enquiry claimed it. */
  others_reason: string | null;
  /** The Sales desk for what was collected. */
  desk: (state: IntakeState) => Promise<CategoryRoute>;
}

export interface EmailTurn {
  route: CategoryRoute;
  plan: DeliveryPlan;
  conversation: ConversationPlan;
  validation: ProcessResult['validation'];
  trace: { model?: string; usage?: Record<string, number | undefined> };
}

/** Kept on the dashboard: nobody has to act on them. */
const NOT_WORTH_FORWARDING: ReadonlyArray<string | null> = ['spam', 'greeting', 'admin'];
/** Thinking counts against this too, and an answer that asks seven things is longer than a chat message. */
const EMAIL_REPLY_MAX_TOKENS = 3000;
const FINE: ProcessResult['validation'] = { valid: true, errors: [], warnings: [] };

type Worded = Pick<EmailTurn, 'validation' | 'trace'> & { text: string; generated: boolean };

/**
 * One turn of an email conversation (2026-12-22), after the message was classified and routed.
 *
 * Email works by its own rules (Settings, Email rules), which follow the n8n workflow it replaces:
 * everything missing is asked for in one mail, the enquiry goes to its desk when it is complete or
 * with the last answer allowed, and a category that answers once is forwarded with that answer. A
 * PIC's contact line is never added: the PIC is copied in on the answer instead.
 */
@Injectable()
export class EmailTurnService {
  private readonly logger = new Logger(EmailTurnService.name);

  constructor(
    private readonly intake: SalesIntakeService,
    private readonly router: CategoryRouterService,
    private readonly llm: LlmService,
    private readonly prompts: PromptService,
    private readonly output: OutputValidatorService,
  ) {}

  async run(turn: EmailTurnInput): Promise<EmailTurn> {
    const { classification } = turn;
    if (classification.category === 'OTHERS') return this.unplaced(turn);

    const rules = emailRules();
    const team = workingTeam(classification.category, rules);
    const flagged = (classification.flags ?? []).length > 0;
    // Only Sales sold something that can arrive broken; another desk's complaint gets a person.
    const complaint = classification.is_complaint && classification.category === SALES;
    const list = complaint ? COMPLAINT_LIST : classification.category;
    const now = turn.input.now ?? new Date();
    const previous = turn.fresh ? null : this.running(turn.session, classification.category);
    const kept = previous && (previous.list ?? intakeCategory(previous)) === list ? previous : null;
    const opening = kept ?? this.start(list, classification.category, previous, now);

    const questions = emailQuestions(list, rules);
    let state = opening;
    let unread = false;
    if (questions.length || (rules.project.on && classification.category === SALES)) {
      try {
        const read = await this.intake.extract({ message: turn.input.message, state: opening, history: turn.input.history, strict: true });
        state = this.intake.merge(opening, read, now);
      } catch {
        // Unread, everything would be asked for again, what they already wrote included.
        unread = true;
      }
      if (state.project) turn = { ...turn, route: await this.router.projectDesk(turn.route) };
    }

    const missing = questions.filter((entry) => !(state.fields[entry.key] ?? '').trim());
    const first = opening.asked_turns === 0;
    const holding = flagged || (classification.is_complaint && !complaint);
    // A route that may not forward has nobody to collect for.
    const collects = !complaint && team.flow === 'collect' && turn.route.forward && turn.route.auto_reply;
    const last = !collects || opening.asked_turns + 1 >= rules.max_replies;
    const ask = holding || unread ? [] : missing;
    const task: EmailTask = holding ? 'holding' : complaint ? 'complaint' : ask.length ? 'ask' : 'close';

    // Thanks, or "I will come back to you", while questions are open: nothing to answer, still waiting.
    if (!holding && !complaint && collects && kept && ask.length && turn.others_reason === 'greeting') {
      return this.waiting(turn, opening);
    }

    const reason: IntakeHandoverReason | null = (classification.flags ?? []).includes('human_requested') ? 'human_requested'
      : holding ? (flagged ? 'flagged' : 'complaint')
        : questions.length && !missing.length ? 'complete'
          : unread || !collects ? 'forwarded_now'
            : last ? 'max_turns' : null;
    const next: IntakeState = {
      ...state, asked_turns: state.asked_turns + 1, updated_at: now.toISOString(),
      ...(reason ? { handover_reason: reason, handed_over_at: now.toISOString() } : {}),
    };

    const language = emailLanguage(classification.language, rules);
    const worded = turn.route.auto_reply
      ? await this.wording(turn, { language, task, ask, first, state, exact: rules.wording === 'fixed' || turn.route.reply_mode === 'exact' }) : null;
    const reply: DeliveryPlan['auto_reply'] = worded
      ? { send: true, text: worded.text, language, includes_pic_contact: false, reason: `email_${task}`, generated: worded.generated }
      : { send: false, text: null, language, includes_pic_contact: false, reason: 'category_has_no_auto_reply' };

    const desk = reason && classification.category === SALES && !state.project ? await turn.desk(state) : turn.route;
    const summary = questions.length || state.project ? this.intake.summary(next) : null;
    return {
      route: desk,
      plan: { auto_reply: reply, forward: this.forward(desk, Boolean(reason) && desk.forward, reason ? summary : null) },
      conversation: {
        mode: reason ? (questions.length ? 'handover' : 'single_shot') : 'intake_ask',
        new_matter: turn.newMatter,
        intake_state: reason && !questions.length ? null : next,
        handover_reason: reason, summary,
        // The drawing usually comes with the first mail, and the desk hears of it with the last.
        ...(reason && kept ? { earlier_attachments: true } : {}),
      },
      validation: worded?.validation ?? FINE,
      trace: worded?.trace ?? {},
    };
  }

  /** The enquiry this thread is collecting for, if one is running. */
  private running(session: SessionSnapshot | null, category: string): IntakeState | null {
    const intake = session?.intake;
    return intake && intake.channel === 'email' && !intake.handover_reason && intakeCategory(intake) === category ? intake : null;
  }

  private start(list: string, category: string, previous: IntakeState | null, now: Date): IntakeState {
    return { ...this.intake.start(undefined, now, category), channel: 'email', list, ...(previous?.project ? { project: true } : {}) };
  }

  private waiting(turn: EmailTurnInput, state: IntakeState): EmailTurn {
    return {
      route: turn.route,
      plan: {
        auto_reply: { send: false, text: null, language: emailLanguage(turn.classification.language), includes_pic_contact: false, reason: 'email_nothing_to_answer' },
        forward: this.forward(turn.route, false, null),
      },
      conversation: { mode: 'relay', new_matter: false, intake_state: state },
      validation: FINE, trace: {},
    };
  }

  /**
   * A mail nobody could place. No question is asked: whoever sorts this mail reads it instead, and
   * the sender hears back only where Settings lets OTHERS answer.
   */
  private async unplaced(turn: EmailTurnInput): Promise<EmailTurn> {
    const { classification, route } = turn;
    const language = emailLanguage(classification.language);
    const forward = route.forward || !NOT_WORTH_FORWARDING.includes(classification.others_reason);
    // A route that withholds the forward looked nobody up.
    const desk = route.pic || !forward ? route : { ...route, ...await this.deskOf('OTHERS'), forward: true, forward_withheld: false };
    const text = NOT_WORTH_FORWARDING.includes(classification.others_reason) ? null
      : route.others_reply === 'out_of_scope' ? this.prompts.othersReply('out_of_scope', language)
        : fixedReply({ language, task: 'holding', ask: [], first: true });
    return {
      route: desk,
      plan: {
        auto_reply: text
          ? { send: true, text, language, includes_pic_contact: false, reason: 'email_unplaced', generated: false }
          : { send: false, text: null, language, includes_pic_contact: false, reason: 'others_reason_is_silent' },
        forward: this.forward(desk, forward, null),
      },
      conversation: { mode: 'single_shot', new_matter: turn.newMatter },
      validation: FINE, trace: {},
    };
  }

  private async deskOf(category: 'OTHERS'): Promise<Pick<CategoryRoute, 'pic' | 'routing_key'>> {
    const { pic, routing_key } = await this.router.route(category);
    return { pic, routing_key };
  }

  private forward(route: CategoryRoute, send: boolean, summary: string | null): DeliveryPlan['forward'] {
    return {
      send, pic_id: route.pic?.id ?? null, pic_name: route.pic?.name ?? null, pic_wa_number: route.pic?.wa_number ?? null, summary,
      ...(send && !route.pic ? { reason: 'no_active_pic' } : {}),
      ...(!send && route.forward_withheld ? { reason: 'others_not_forwarded' } : {}),
    };
  }

  private async wording(turn: EmailTurnInput, context: {
    language: EmailLanguage; task: EmailTask; ask: EmailQuestion[]; first: boolean; state: IntakeState; exact: boolean;
  }): Promise<Worded> {
    const { category } = turn.classification;
    const { language, task, ask, first, state } = context;
    const team = emailTeam(category);
    // The category's own approved text says what it has to when nothing is asked, the careers link included.
    const approved = first && task === 'close' ? this.prompts.templateReply(category, language) : null;
    const link = category === 'JOB' && task !== 'holding' ? this.prompts.careerLink() : null;
    const written = approved ?? fixedReply({ language, task, ask, first });
    const text = link && !written.includes(link) ? `${written}\n\n${link}` : written;
    const fallback = (validation: ProcessResult['validation']): Worded => ({ text, generated: false, validation, trace: {} });
    if (context.exact) return fallback(FINE);

    try {
      const rules = emailRules();
      const response = await this.llm.chat(emailReplyPrompt({
        language, task, team: team.signature, message: turn.input.message, history: turn.input.history, ask, first, link,
        collected: this.intake.collected(state), facts: this.prompts.approvedFacts(category),
        guidance: [rules.guidance, task === 'complaint' ? rules.complaint.guidance : team.guidance],
      }), { purpose: 'reply', max_tokens: EMAIL_REPLY_MAX_TOKENS, thinking: true, effort: 'low' });
      const checked = this.output.process(bareReply(response.content), {
        expectedLanguage: language, maxLength: EMAIL_REPLY_MAX_CHARACTERS, ...(link ? { requiredLink: link } : {}),
      });
      const errors = [
        ...checked.errors,
        ...(checked.warnings.includes('response_truncated') ? ['response_too_long'] : []),
        ...emailReplyProblems(checked.text, { task, ask, link, message: turn.input.message }, await this.router.picNames()),
      ];
      if (!errors.length) {
        return {
          text: checked.text, generated: true, validation: { valid: true, errors: [], warnings: checked.warnings },
          trace: { model: response.model, usage: response.usage as Record<string, number | undefined> | undefined },
        };
      }
      logEvent(this.logger, 'warn', 'email_reply_rejected', { errors, fallback: 'fixed_text' });
      return fallback({ valid: false, errors, warnings: checked.warnings });
    } catch (error) {
      logEvent(this.logger, 'error', 'email_reply_unavailable', { fallback: 'fixed_text', error: errorText(error) });
      return fallback({ valid: false, errors: ['generation_failed'], warnings: [] });
    }
  }
}

