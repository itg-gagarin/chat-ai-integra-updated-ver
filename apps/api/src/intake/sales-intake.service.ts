import { Injectable, Logger, Optional } from '@nestjs/common';
import type { CategoryClassification } from '@integra/shared';
import { emailQuestionLabel, emailQuestions, emailRules, useCategoryQuestions } from '../email/email-rules';
import { LlmService } from '../llm/llm.service';
import { errorText, logEvent } from '../observability/structured-log';
import { RuleRegistryService } from '../rules/rule-registry.service';
import { AUDIT_CATEGORY, reportCategory, type ReportType } from '../orchestrator/misconduct-report';
import { DEFAULT_CHECKLIST_MESSAGES, writtenQuestion } from './checklist-defaults';

export type IntakeScope = 'full' | 'short';

/** The four approved lines in sales-intake.yaml. */
export type IntakeMessageKey = 'opening' | 'follow_up' | 'handover' | 'handover_early';
export type ReplyLanguage = 'id' | 'en' | 'zh';

/**
 * Why an intake ended. Every one of these forwards the enquiry; they differ only in what the
 * salesperson is told about how complete it is.
 */
export type IntakeHandoverReason =
  | 'complete'
  | 'buyer_cannot_answer'
  | 'human_requested'
  | 'flagged'
  | 'complaint'
  | 'max_turns'
  | 'idle_timeout'
  | 'max_duration'
  | 'staff_replied'
  /** The buyer started asking about something else, so this enquiry goes as it stands. */
  | 'subject_changed'
  /** The buyer asked for something only Sales can give: a catalogue, prices, a quotation… */
  | 'buyer_request'
  /** The buyer went two turns without answering, or every open question was asked twice. */
  | 'unanswered'
  /** Email: forwarded in the same turn as the answer, whatever the sender still sends (2026-12-22). */
  | 'forwarded_now'
  /** The gateway was down and the assistant's reply never reached the buyer (2026-12-24). */
  | 'reply_undelivered';

/**
 * What a buyer can ask Integra for that the assistant cannot provide in a chat. Asking for any of
 * them ends the intake at once (2026-10-20): the buyer wants to see something before saying more,
 * and a questionnaire in front of that request is what made the assistant feel pushy.
 */
export const BUYER_REQUESTS = ['catalog', 'price', 'quotation', 'sample', 'company_profile', 'factory_visit', 'other'] as const;
export type BuyerRequest = (typeof BUYER_REQUESTS)[number];

export const BUYER_REQUEST_LABEL: Record<BuyerRequest, string> = {
  catalog: 'katalog produk',
  price: 'daftar harga',
  quotation: 'penawaran harga',
  sample: 'sampel',
  company_profile: 'profil perusahaan',
  factory_visit: 'kunjungan atau pertemuan',
  other: 'informasi dari tim Sales',
};

/** The checklist key that holds what the buyer wants; fixed by the system, as all field keys are. */
const PRODUCT_FIELD = 'items';

/** What helps Sales most when the enquiry leaves early, in this order: what, how much, where to. */
const HANDOVER_QUESTIONS: readonly string[] = [PRODUCT_FIELD, 'quantity', 'volume_containers', 'export_market'];

/** A question is asked at most this often; after that the intake moves past it. */
const MAX_ASKS_PER_FIELD = 2;
/** This many replies in a row that answer nothing, and the enquiry goes to a person. */
const MAX_UNANSWERED_TURNS = 2;

/** Somebody who reported misconduct and does not answer: the report goes to its PIC after this long. */
const REPORT_IDLE_HOURS = 1;
const MAX_REPORT_MESSAGES = 8;
const MAX_REPORT_MESSAGE = 1500;

/** The category an intake collects for. States written before 2026-12-22 carry none: they are SALES. */
export const SALES = 'SALES';
export const intakeCategory = (state: Pick<IntakeState, 'category'> | null | undefined): string => state?.category ?? SALES;

/** Internal Audit's questions on WhatsApp, which only somebody reporting misconduct is asked. */
const collectsForAudit = (state: IntakeState): boolean => intakeCategory(state) === AUDIT_CATEGORY && state.channel !== 'email';

/** A label beside the report that means a person should read it before anything more is asked. */
export const reportNeedsPersonNow = (flags?: readonly string[] | null): boolean =>
  (flags ?? []).some((flag) => ['human_requested', 'legal_threat_or_abuse', 'repeated_chasing'].includes(flag));

/** The answer to a question of the reporter's own, when the model has not written one. */
const REPORT_ACKNOWLEDGEMENT: Record<ReplyLanguage, string> = {
  id: 'Baik, pertanyaan Anda kami catat. Tim terkait akan menjelaskannya saat menghubungi Anda.',
  en: 'Thank you, we have noted your question. The relevant team will explain it when they contact you.',
  zh: '好的，您的问题已记录，相关团队与您联系时会向您说明。',
};

/** What to ask, in this language or else in Indonesian: a category's own list may leave the others empty. */
export const questionIn = (field: IntakeField, language: ReplyLanguage): string =>
  field.questions[language]?.trim() || field.questions.id?.trim() || field.label;

/** What the model is told to find out. The Indonesian text is the one the team edits; the others are backup. */
export const contextOf = (field: IntakeField, language: ReplyLanguage, category: string): string =>
  category === SALES ? questionIn(field, language) : field.questions.id?.trim() || field.label;

/** Whoever is reported works in HR: the model said so, or the answer to "which department" does. */
const reportIsAboutHr = (state: IntakeState): boolean =>
  state.reports_hr === true || /\b(hr|hrd|hrga|human resources?|personalia)\b|人力资源|人事/i.test(state.fields.reported_department ?? '');

/** Whether a report Internal Audit was still asking about turned out to be one of HR's. */
export const heldReportIsHr = (state: IntakeState | null | undefined): boolean =>
  Boolean(state?.report_type && collectsForAudit(state) && reportCategory(state.report_type, reportIsAboutHr(state)) !== AUDIT_CATEGORY);

/** Lives in `conversations.conversation_state` under `intake`. */
export interface IntakeState {
  /** Absent means SALES. */
  category?: string;
  /** Set on an enquiry that came by email: its questions are the ones in Email rules. */
  channel?: 'email';
  /** Email: which questions it collects, the category's own or COMPLAINT_LIST. */
  list?: string;
  /** Email: the enquiry is for a building project, so the project desk has it. */
  project?: boolean;
  scope: IntakeScope;
  /** Collected answers, keyed by the field key from sales-intake.yaml. */
  fields: Record<string, string>;
  /** How many times the assistant has come back with questions. */
  asked_turns: number;
  /** How often each field has been asked, so a question is not put a third time. */
  asked_fields?: Record<string, number>;
  /** Consecutive buyer replies, after a question, that added nothing to the checklist. */
  unanswered_turns?: number;
  /** What the buyer asked Integra for, when that is what ended the intake. */
  buyer_request?: BuyerRequest | null;
  /** Internal Audit: the kind of report, once a message told it. */
  report_type?: ReportType | null;
  /** Internal Audit: the person reported works in HR, once a message said so. */
  reports_hr?: boolean;
  /** Internal Audit: what the reporter wrote, message by message. The forward quotes only the last one. */
  said?: string[];
  started_at: string;
  updated_at: string;
  handover_reason?: IntakeHandoverReason | null;
  handed_over_at?: string | null;
}

export interface IntakeField {
  key: string;
  label: string;
  scope: 'any' | 'full' | 'short';
  questions: Record<string, string>;
}

/** The list one category other than SALES asks for (Phase 2, item 15). Its pace is the shared `limits`. */
export interface CategoryChecklist {
  enabled: boolean;
  fields: Array<Omit<IntakeField, 'scope'>>;
  messages: Record<string, Record<string, string>>;
}

interface RoutingDocument {
  routing?: { rules?: Array<{ category: string; auto_reply?: boolean; include_pic_contact?: boolean; forward?: { enabled?: boolean } }> };
}

interface SalesIntakeDocument {
  sales_intake?: {
    enabled?: boolean;
    limits?: {
      max_ask_turns?: number;
      max_questions_per_message?: number;
      min_questions_per_message?: number;
      idle_handover_hours?: number;
      max_intake_hours?: number;
    };
    scope_policy?: string;
    fields?: IntakeField[];
    messages?: Record<string, Record<string, string>>;
    checklists?: Record<string, CategoryChecklist>;
  };
}

/** What the model is asked to read out of one customer message. */
export interface IntakeExtraction {
  scope: IntakeScope;
  fields: Record<string, string | null>;
  /** The buyer said they do not know, cannot say yet, or would rather not answer. */
  buyer_cannot_answer: boolean;
  /** Something the buyer asked Integra to send or arrange, which only Sales can. */
  buyer_request?: BuyerRequest | null;
  /** The buyer asked a question or raised a point of their own instead of answering. */
  buyer_asked?: boolean;
  /** Email: the enquiry is for a building project. */
  project?: boolean;
}

export type IntakeDecision =
  | { action: 'ask'; state: IntakeState; text: string; asked: IntakeField[] }
  /** Answer what the buyer said and ask nothing this turn; the checklist waits for the next one. */
  | { action: 'acknowledge'; state: IntakeState; text: string }
  /** `asked`: one question sent along with it, whose answer reaches the PIC as a follow-up. */
  | { action: 'handover'; state: IntakeState; text: string; reason: IntakeHandoverReason; summary: string; asked?: IntakeField };

const DEFAULT_LIMITS = {
  max_ask_turns: 3,
  max_questions_per_message: 3,
  min_questions_per_message: 2,
  idle_handover_hours: 6,
  max_intake_hours: 24,
};

/** One answer is a line in a WhatsApp forward, not an essay. */
const MAX_FIELD_VALUE = 300;

/**
 * Collects what a salesperson would otherwise chase by hand, then hands the enquiry over.
 *
 * Two boundaries hold this together and are worth stating plainly:
 *
 *   - The model NEVER writes a question. It reads the customer's reply and returns values for a
 *     fixed set of keys; the questions themselves come from rule/sales-intake.yaml, verbatim.
 *     A bot that composes its own questions is a bot that can talk itself into quoting a price.
 *   - EVERY EXIT FORWARDS. Complete, refused, flagged, timed out: each one produces a handover
 *     with whatever was collected. Deferring the forward is only safe because leaving intake is
 *     the one thing that cannot be skipped.
 */
@Injectable()
export class SalesIntakeService {
  private readonly logger = new Logger(SalesIntakeService.name);

  constructor(
    private readonly llm: LlmService,
    @Optional() private readonly rules?: RuleRegistryService,
  ) {
    useCategoryQuestions((category) => category === SALES || category === 'OTHERS' || !this.enabled(category) ? []
      : this.fields(category).map((field) => ({ key: field.key, label: field.label, ask: { id: field.questions.id?.trim() || field.label, en: field.questions.en ?? '' }, on: true })));
  }

  /**
   * Whether this category's customers are asked its checklist. Outside SALES the questions travel in
   * the auto-reply and end in a forward, so a category with either switched off asks nothing.
   */
  enabled(category: string = SALES): boolean {
    if (category === SALES) return this.policy()?.enabled === true && this.fields().length > 0;
    const rule = this.rule(category);
    return this.checklist(category)?.enabled === true && this.fields(category).length > 0
      && rule?.auto_reply === true && rule.forward?.enabled === true;
  }

  /** Whether the closing line carries the PIC's contact. Always for SALES, else the category's switch. */
  sharesContact(category: string): boolean {
    // Internal Audit's questions are put to somebody reporting misconduct, who is never given a contact.
    return category === SALES || (category !== AUDIT_CATEGORY && this.rule(category)?.include_pic_contact === true);
  }

  /**
   * Whether the model words the intake replies, for every category that asks. On unless
   * SALES_INTAKE_REPLY_MODE=template, which sends the lead-in and question from this policy as written.
   *
   * The decisions — what is still missing, when to hand
   * over, how many turns — stay here either way; only the wording moves to the model, and the
   * verbatim text remains the fallback whenever a generated reply fails or is rejected.
   */
  conversational(): boolean {
    return process.env.SALES_INTAKE_REPLY_MODE?.trim() !== 'template';
  }

  limits() {
    return { ...DEFAULT_LIMITS, ...(this.policy()?.limits ?? {}) };
  }

  fields(category: string = SALES): IntakeField[] {
    if (category === SALES) return this.policy()?.fields ?? [];
    return (this.checklist(category)?.fields ?? []).map((field) => ({ ...field, scope: 'any' as const }));
  }

  /** A checklist entry's label, or its key once an editor removed it. */
  fieldLabel(key: string, category: string = SALES): string {
    return this.fields(category).find((field) => field.key === key)?.label ?? key;
  }

  /** The fields one checklist asks for, in the order the policy lists them. */
  fieldsFor(scope: IntakeScope, category: string = SALES): IntakeField[] {
    return this.fields(category).filter((field) => field.scope === 'any' || field.scope === scope);
  }

  /** What this enquiry asks for: its scope's checklist, or on email the questions in Email rules. */
  private checklistOf(state: IntakeState): IntakeField[] {
    const category = intakeCategory(state);
    return state.channel === 'email' ? emailFields(state.list ?? category) : this.fieldsFor(state.scope, category);
  }

  /** What an enquiry has so far, by label. */
  collected(state: IntakeState): Array<{ label: string; value: string }> {
    return this.checklistOf(state).map((field) => ({ label: field.label, value: (state.fields[field.key] ?? '').trim() })).filter((entry) => entry.value);
  }

  /** A fresh state for a conversation that has not started collecting anything yet. */
  start(scope: IntakeScope = 'short', now = new Date(), category: string = SALES): IntakeState {
    const at = now.toISOString();
    return { ...(category === SALES ? {} : { category }), scope, fields: {}, asked_turns: 0, started_at: at, updated_at: at, handover_reason: null, handed_over_at: null };
  }

  // --- reading the customer's reply ---------------------------------------------------------

  /**
   * Pulls values for the checklist out of one message.
   *
   * Never throws for the pipeline: a failed extraction means "learned nothing from this message",
   * which costs one turn and no more. The alternative — failing the whole message — would strand
   * an enquiry that the deferred forward has not yet delivered to anyone.
   */
  async extract(input: { message: string; state: IntakeState; history?: string[]; strict?: boolean }): Promise<IntakeExtraction> {
    const category = intakeCategory(input.state);
    const byEmail = input.state.channel === 'email';
    const fields = byEmail ? emailFields(input.state.list ?? category) : this.fields(category);
    const empty: IntakeExtraction = { scope: input.state.scope, fields: {}, buyer_cannot_answer: false };
    if (!fields.length && !byEmail) return empty;
    const project = byEmail && category === SALES && emailRules().project.on;

    try {
      const result = await this.llm.structuredChat(
        [
          { role: 'system', content: byEmail ? emailExtractionPrompt(fields, project ? emailRules().project.description : null) : category === SALES ? this.extractionPrompt(fields) : this.checklistPrompt(fields) },
          { role: 'user', content: this.extractionInput(input.message, input.history, byEmail ? 10 : 6) },
        ],
        (value) => this.parseExtraction(value, fields),
        { purpose: 'intake_extract', json_schema: byEmail ? emailExtractionSchema(fields, project) : intakeJsonSchema(fields, category === SALES), max_tokens: byEmail ? 1200 : 600 },
      );
      return result.content;
    } catch (error) {
      // Treated as no new information this turn.
      logEvent(this.logger, 'warn', 'intake_extraction_unavailable', { error: errorText(error) });
      if (input.strict) throw error;
      return empty;
    }
  }

  /** Merge is one-way: a value already collected is never cleared by a later silence. */
  merge(state: IntakeState, extraction: IntakeExtraction, now = new Date()): IntakeState {
    const fields = { ...state.fields };
    let learned = false;
    for (const [key, value] of Object.entries(extraction.fields ?? {})) {
      const text = (value ?? '').trim();
      if (!text) continue;
      if (!(state.channel === 'email' ? this.checklistOf(state) : this.fields(intakeCategory(state))).some((field) => field.key === key)) continue;
      if (!(fields[key] ?? '').trim()) learned = true;
      fields[key] = text.length > MAX_FIELD_VALUE ? `${text.slice(0, MAX_FIELD_VALUE - 1)}…` : text;
    }
    // The scope may widen once — a buyer who turns out to be exporting gets the full checklist —
    // but it never narrows, because the answers already collected would be thrown away.
    const scope: IntakeScope = state.scope === 'full' || extraction.scope === 'full' ? 'full' : 'short';
    // Only a reply to a question can leave it unanswered, so the opening message never counts.
    const unanswered = learned || state.asked_turns === 0 ? 0 : (state.unanswered_turns ?? 0) + 1;
    return {
      ...state, scope, fields, unanswered_turns: unanswered,
      buyer_request: extraction.buyer_request ?? state.buyer_request ?? null,
      ...(state.project || extraction.project ? { project: true } : {}),
      updated_at: now.toISOString(),
    };
  }

  /**
   * Adds one message to a report being collected: its words, and its kind when it tells one. Fraud
   * and leaked data win over the kinds that are HR's, as they do within one message.
   */
  noteReport(state: IntakeState, message: string, type: ReportType | null | undefined, aboutHr = false): IntakeState {
    const known = state.report_type ?? null;
    const text = message.trim();
    return {
      ...state,
      ...(state.reports_hr || aboutHr ? { reports_hr: true } : {}),
      report_type: known && (!type || reportCategory(type) !== AUDIT_CATEGORY || reportCategory(known) === AUDIT_CATEGORY) ? known : type ?? null,
      said: [...(state.said ?? []), ...(text ? [text.length > MAX_REPORT_MESSAGE ? `${text.slice(0, MAX_REPORT_MESSAGE - 1)}…` : text] : [])].slice(-MAX_REPORT_MESSAGES),
    };
  }

  // --- deciding what happens next -----------------------------------------------------------

  /**
   * Ask again, or hand over. The order of the checks is the policy: anything that says "a person
   * should be handling this" wins over collecting one more field.
   */
  decide(input: {
    state: IntakeState;
    classification: Pick<CategoryClassification, 'language' | 'flags' | 'is_complaint'>;
    extraction?: Pick<IntakeExtraction, 'buyer_cannot_answer' | 'buyer_request' | 'buyer_asked'>;
    now?: Date;
  }): IntakeDecision {
    const { state, classification } = input;
    const now = input.now ?? new Date();
    const language = classification.language;

    const forced = this.forcedHandover(state, classification, input.extraction, now);
    if (forced) return this.handover(state, forced, language, now);

    const missing = this.missing(state);
    if (!missing.length) return this.handover(state, 'complete', language, now);

    const limits = this.limits();
    // The ceiling is set for the Sales list. Another list goes one question at a time, so its own
    // length decides, with room to put two again.
    const own = intakeCategory(state) !== SALES;
    if (state.asked_turns >= (own ? this.checklistOf(state).length + 2 : limits.max_ask_turns)) return this.handover(state, 'max_turns', language, now);

    // A questionnaire the buyer is not answering is a questionnaire in the way (2026-10-20):
    // two replies in a row that answer nothing, or no question left that has not been put twice,
    // and the enquiry goes to a person with what there is.
    if ((state.unanswered_turns ?? 0) >= MAX_UNANSWERED_TURNS) return this.handover(state, 'unanswered', language, now);
    const askable = missing.filter((field) => (state.asked_fields?.[field.key] ?? 0) < MAX_ASKS_PER_FIELD);
    if (!askable.length) return this.handover(state, 'unanswered', language, now);

    // The buyer asked something of their own instead of answering: answer that, and ask nothing
    // this turn. The checklist picks up again with their next message, if they send one.
    if (input.extraction?.buyer_asked && (state.unanswered_turns ?? 0) > 0) {
      const next: IntakeState = { ...state, asked_turns: state.asked_turns + 1, updated_at: now.toISOString() };
      // A report's follow-up line leads into its questions, so without them it says nothing.
      return { action: 'acknowledge', state: next, text: collectsForAudit(state) ? REPORT_ACKNOWLEDGEMENT[language] : this.message('follow_up', language, intakeCategory(state)) };
    }

    // One question a message, as a person would, for every category that asks (the user, 2026-12-23).
    const asked = askable.slice(0, own ? 1 : Math.max(1, limits.max_questions_per_message));
    const askedFields = { ...state.asked_fields };
    for (const field of asked) askedFields[field.key] = (askedFields[field.key] ?? 0) + 1;
    const next: IntakeState = { ...state, asked_turns: state.asked_turns + 1, asked_fields: askedFields, updated_at: now.toISOString() };
    return { action: 'ask', state: next, asked, text: this.questionText(asked, language, state.asked_turns === 0, intakeCategory(state)) };
  }

  /** The checks that end an intake regardless of how much is still missing. */
  private forcedHandover(
    state: IntakeState,
    classification: Pick<CategoryClassification, 'flags' | 'is_complaint'>,
    extraction: Pick<IntakeExtraction, 'buyer_cannot_answer' | 'buyer_request'> | undefined,
    now: Date,
  ): IntakeHandoverReason | null {
    // A warning label means a person should already be reading this. Carrying on with a
    // questionnaire in front of someone who is angry, chasing, or asking for a human is the
    // single most expensive thing this feature could do.
    if ((classification.flags ?? []).includes('human_requested')) return 'human_requested';
    // Everybody Internal Audit's questions are put to carries the report's own label.
    const report = collectsForAudit(state);
    if (report ? reportNeedsPersonNow(classification.flags) : (classification.flags ?? []).length) return 'flagged';
    if (classification.is_complaint && !report) return 'complaint';
    // A buyer who wants to see the catalogue first is not going to fill in a form first.
    if (extraction?.buyer_request) return 'buyer_request';
    if (extraction?.buyer_cannot_answer) return 'buyer_cannot_answer';
    return this.expired(state, now);
  }

  /** Whether an intake has run out of time. Also used by the sweeper, without a new message. */
  expired(state: IntakeState, now = new Date()): IntakeHandoverReason | null {
    const limits = this.limits();
    const hours = (from: string) => (now.getTime() - new Date(from).getTime()) / 3_600_000;
    // People answer mail days apart, so only silence counts, and by its own clock.
    if (state.channel === 'email') return hours(state.updated_at) >= emailRules().idle_hours ? 'idle_timeout' : null;
    if (hours(state.started_at) >= limits.max_intake_hours) return 'max_duration';
    if (hours(state.updated_at) >= (collectsForAudit(state) ? Math.min(REPORT_IDLE_HOURS, limits.idle_handover_hours) : limits.idle_handover_hours)) return 'idle_timeout';
    return null;
  }

  /**
   * Whether the intake recorded what the buyer wants. Without a product there is no Sales lead
   * to pass on, only a conversation that began looking like one. For another category any answer
   * is worth passing on.
   */
  namesProduct(state: IntakeState): boolean {
    if (intakeCategory(state) !== SALES) return Object.values(state.fields).some((value) => value.trim());
    return Boolean((state.fields[PRODUCT_FIELD] ?? '').trim());
  }

  /** Checklist fields with nothing collected yet, in policy order. */
  missing(state: IntakeState): IntakeField[] {
    return this.checklistOf(state).filter((field) => !(state.fields[field.key] ?? '').trim());
  }

  private handover(state: IntakeState, reason: IntakeHandoverReason, language: ReplyLanguage, now: Date): IntakeDecision {
    const next: IntakeState = { ...state, handover_reason: reason, handed_over_at: now.toISOString(), updated_at: now.toISOString() };
    // Who only asks for a catalogue has it on the way, and is asked the one thing Sales needs to send
    // the right one (2026-12-24): whatever they answer goes to the same PIC.
    const asked = reason === 'buyer_request' && intakeCategory(state) === SALES && state.channel !== 'email'
      ? this.missing(state).find((field) => HANDOVER_QUESTIONS.includes(field.key)) : undefined;
    const text = this.message(reason === 'complete' ? 'handover' : 'handover_early', language, intakeCategory(state));
    return {
      action: 'handover',
      state: next,
      reason,
      // "complete" is the only ending the customer is told about in those terms; the rest use the
      // shorter line, because "you did not answer my questions" is not something to say to a buyer.
      text: asked ? `${text} ${questionIn(asked, language)}` : text,
      summary: this.summary(next),
      ...(asked ? { asked } : {}),
    };
  }

  // --- what the PIC receives ------------------------------------------------------------------

  /**
   * The collected checklist as the salesperson reads it. Missing entries are listed too: knowing
   * that the destination country was never given is as useful as knowing the material.
   */
  summary(state: IntakeState): string {
    const category = intakeCategory(state);
    const checklist = this.checklistOf(state);
    const known = state.channel === 'email' ? checklist : this.fields(category);
    const lines = checklist.map((field) => {
      const value = (state.fields[field.key] ?? '').trim();
      return `- ${field.label}: ${value || 'belum disebutkan'}`;
    });
    // An answer to a question the policy has dropped since is still an answer the PIC should read.
    for (const [key, value] of Object.entries(state.fields)) {
      if (!value.trim() || known.some((field) => field.key === key)) continue;
      const label = (state.channel === 'email' ? emailQuestionLabel(state.list ?? category, key) : null) ?? key.replace(/_/g, ' ');
      lines.push(`- ${label}: ${value.trim()}`);
    }
    const collected = checklist.length - this.missing(state).length;
    const count = checklist.length ? `${collected}/${checklist.length} terisi, ` : '';
    const header = `Ringkasan ${category === SALES ? 'kebutuhan' : 'informasi'} (${count}${handoverLabel(state.handover_reason ?? 'complete', category)})`;
    // The one thing the salesperson has to do first, so it goes at the top.
    const request = state.buyer_request ? [`- Pembeli meminta: ${BUYER_REQUEST_LABEL[state.buyer_request]}`] : [];
    const project = state.project ? ['- Untuk proyek: ya'] : [];
    // The forward quotes the newest message, which may be no more than "di gudang 2".
    const said = (state.said ?? []).slice(0, -1);
    const report = said.length ? ['Pesan sebelumnya:', ...said.map((text) => `"${text}"`)] : [];
    return [header, ...request, ...project, ...lines, ...report].join('\n');
  }

  // --- wording --------------------------------------------------------------------------------

  /**
   * Questions come from policy, verbatim; only their order and their setting are decided here.
   *
   * One question runs on from the lead-in as ordinary speech, because that is what a person
   * would send. A bulleted list is kept for the case where the policy allows more than one at a
   * time: three questions in a row need the separation, and by then it already reads as a form.
   */
  private questionText(fields: IntakeField[], language: ReplyLanguage, first: boolean, category: string): string {
    const lead = this.message(first ? 'opening' : 'follow_up', language, category);
    const questions = fields.map((field) => (category === SALES ? questionIn(field, language) : writtenQuestion(field, language)));
    return questions.length === 1
      ? `${lead} ${questions[0]}`
      : [lead, ...questions.map((question) => `- ${question}`)].join('\n');
  }

  message(key: IntakeMessageKey, language: ReplyLanguage, category: string = SALES): string {
    const configured = (category === SALES ? this.policy() : this.checklist(category))?.messages?.[key];
    const fallback = (category === SALES ? FALLBACK_MESSAGES : DEFAULT_CHECKLIST_MESSAGES)[key];
    return configured?.[language] ?? configured?.id ?? fallback[language] ?? fallback.id;
  }

  // --- extraction prompt ------------------------------------------------------------------------

  private extractionPrompt(fields: IntakeField[]): string {
    const checklist = fields
      .map((field) => `${field.key} (${field.scope}): ${field.label} — ${field.questions.id ?? ''}`)
      .join('\n');
    return [
      'You read one WhatsApp message from a buyer contacting an Indonesian furniture and wood-products manufacturer, and record what it tells you. You never write a reply and you never ask a question.',
      'Return one JSON object with keys scope, fields, buyer_cannot_answer, buyer_request, buyer_asked.',
      `fields has one key per checklist entry below. Put the buyer's own words, shortened, or null when the message does not say. Never guess, never fill a field from a previous assumption, and never invent a quantity, a country, or a date.\n${checklist}`,
      // "Tidak ada" to the certification question was being read as "the message says nothing",
      // so the field stayed empty and the intake never completed (2026-10-16).
      'A plain no is an answer, not silence. When the buyer replies to the assistant\'s last question with "tidak ada", "tidak perlu", "belum ada", "no", "none", "not needed" or the like, put that answer in the field the question asked about, in their words (for example "Tidak ada"). null means the message did not address the field at all.',
      // Somebody who has not decided yet is still a buyer (2026-12-24): take the answer and ask the next thing.
      'Not knowing yet is an answer too: when the buyer says they are not sure, have not decided or do not know what the assistant\'s last question asked ("belum tahu", "nanti dikabari", "not sure yet"), put "Belum pasti" in that field and leave buyer_cannot_answer false.',
      'Put an amount in whichever volume or quantity entry the list has, in the buyer\'s own unit: pieces, sets, m2, m3, pallets or containers, per order or per month. Never convert it.',
      // A returning customer is asked "is it still for the 200 doors?" (item 16); their yes confirms it.
      'A plain yes to an assistant question that named a specific detail ("masih untuk 200 pintu?") confirms that detail: record the detail the assistant named.',
      this.policy()?.scope_policy?.trim()
        ? `scope is full or short. ${this.policy()!.scope_policy!.trim()}`
        : 'scope is full for export or wholesale enquiries and short for ordinary domestic orders. When unsure, answer short.',
      'buyer_cannot_answer is true when the buyer does not want any more questions, asks to speak to a person, or answers something other than what was asked twice over. It is the signal that questioning should stop.',
      // The buyer who asked for the catalogue three times while being asked about containers
      // (2026-10-18) is why this exists: a request only Sales can meet ends the questions.
      `buyer_request names what the buyer asks Integra to send or arrange, if anything: catalog (a catalogue, product list, product photos, "produk apa saja"), price (a price list or "harganya berapa"), quotation (a quotation or offer), sample, company_profile, factory_visit (a visit, meeting or call), or other (any other material only a salesperson can provide). Also set it when the buyer says they are waiting for such material from us ("kami tunggu katalognya", "kami tunggu informasinya"). null when the message asks for nothing of the kind. Questions the assistant can simply acknowledge, such as "bisa kirim ke Jerman?", are not requests.`,
      'buyer_asked is true when the buyer asks a question or raises a point of their own instead of answering what the assistant asked, for example "Integra bisa kapan?" in reply to a question about timing. False when the message answers the question, even if it also asks something.',
    ].join('\n\n');
  }

  /** The same reading for another category: no export, no catalogue, nothing only Sales can send. */
  private checklistPrompt(fields: IntakeField[]): string {
    return [
      'You read one WhatsApp message sent to Integra Group, an Indonesian furniture and wood-products manufacturer, and record what it tells you. You never write a reply and you never ask a question.',
      'Return one JSON object with keys fields, buyer_cannot_answer, buyer_asked. "The buyer" in those names is whoever wrote the message.',
      `fields has one key per checklist entry below. Put the sender's own words, shortened, or null when the message does not say. Never guess, and never invent a name, a number or a date.\n${
        fields.map((field) => `${field.key}: ${field.label} — ${field.questions.id ?? ''}`).join('\n')}`,
      'A plain no is an answer, not silence. When the sender replies to the assistant\'s last question with "tidak ada", "belum ada", "no", "none" or the like, put that answer in the field the question asked about. null means the message did not address the field at all.',
      // One question at a time: not knowing the name is no reason to skip the place.
      'Not knowing is an answer too: when the sender says they do not know, or would rather not say, what the assistant\'s last question asked ("tidak tahu", "kurang tahu", "not sure"), put "Tidak tahu" or "Tidak bersedia menjawab" in that field, and leave buyer_cannot_answer false.',
      'buyer_cannot_answer is true only when the sender does not want any more questions, or asks to speak to a person. It is the signal that questioning should stop.',
      'buyer_asked is true when the sender asks a question or raises a point of their own instead of answering what the assistant asked. False when the message answers the question, even if it also asks something.',
    ].join('\n\n');
  }

  private extractionInput(message: string, history?: string[], turns = 6): string {
    const recent = (history ?? []).slice(-turns);
    return [
      `RECENT MESSAGES:\n${recent.join('\n') || '(none)'}`,
      `CURRENT MESSAGE:\n${message}`,
    ].join('\n\n');
  }

  private parseExtraction(value: unknown, fields: IntakeField[]): IntakeExtraction {
    const record = (value ?? {}) as Record<string, unknown>;
    const raw = (record.fields ?? {}) as Record<string, unknown>;
    const collected: Record<string, string | null> = {};
    for (const field of fields) {
      const answer = raw[field.key];
      collected[field.key] = typeof answer === 'string' && answer.trim() ? answer.trim() : null;
    }
    return {
      scope: record.scope === 'full' ? 'full' : 'short',
      fields: collected,
      buyer_cannot_answer: record.buyer_cannot_answer === true,
      buyer_request: BUYER_REQUESTS.includes(record.buyer_request as BuyerRequest) ? record.buyer_request as BuyerRequest : null,
      buyer_asked: record.buyer_asked === true,
      ...(record.is_project === true ? { project: true } : {}),
    };
  }

  private checklist(category: string): CategoryChecklist | undefined {
    return this.policy()?.checklists?.[category];
  }

  private rule(category: string) {
    return this.rules?.getPolicy<RoutingDocument>('EXECUTABLE')?.routing?.rules?.find((entry) => entry.category === category);
  }

  private policy() {
    return this.rules?.getPolicy<SalesIntakeDocument>('SALES_INTAKE')?.sales_intake;
  }
}

/** How each ending reads in the forward, so the salesperson knows what they are looking at. */
export const HANDOVER_LABEL: Record<IntakeHandoverReason, string> = {
  complete: 'lengkap',
  buyer_cannot_answer: 'pembeli belum bisa menjawab',
  human_requested: 'pembeli minta bicara dengan staf',
  flagged: 'ada penanda yang perlu perhatian',
  complaint: 'komplain, tidak ditanyai lebih lanjut',
  max_turns: 'batas pertanyaan tercapai',
  idle_timeout: 'pembeli berhenti membalas',
  max_duration: 'batas waktu intake tercapai',
  // The key stays as it is because running sessions carry it in conversation_state, but the
  // wording had to go: the only thing that raises this is someone closing the session from the
  // dashboard, and the PIC was reading "a colleague already answered your customer" when nobody had.
  staff_replied: 'sesi ditutup dari dashboard',
  subject_changed: 'pembeli beralih ke urusan lain',
  buyer_request: 'pembeli meminta materi dari tim Sales',
  unanswered: 'pertanyaan tidak dijawab',
  forwarded_now: 'diteruskan bersama balasan pertama',
  reply_undelivered: 'balasan otomatis tidak terkirim',
};

/** The same ending as another team reads it: only SALES deals with buyers. */
export function handoverLabel(reason: IntakeHandoverReason, category: string = SALES): string {
  return category === SALES ? HANDOVER_LABEL[reason] : HANDOVER_LABEL[reason].replace('pembeli', 'pengirim');
}

/** Used only if the policy document is missing wording; the YAML is the real source. */
const FALLBACK_MESSAGES: Record<IntakeMessageKey, Record<ReplyLanguage, string>> = {
  opening: {
    id: 'Terima kasih sudah menghubungi Integra Group. Agar tim Sales kami dapat menyiapkan penawaran yang tepat, boleh kami tanyakan beberapa hal berikut.',
    en: 'Thank you for contacting Integra Group. So our Sales team can prepare the right offer, may we ask you a few things.',
    zh: '感谢您联系 Integra Group。为了让销售团队准备合适的方案，想先请教您几个问题。',
  },
  follow_up: {
    id: 'Terima kasih atas informasinya. Beberapa hal lagi yang kami butuhkan.',
    en: 'Thank you for the details. Just a few more things we need.',
    zh: '感谢您提供的信息。我们还需要了解几点。',
  },
  handover: {
    id: 'Terima kasih, informasi Anda sudah kami teruskan ke tim Sales kami beserta catatan kebutuhan Anda. Tim kami akan menghubungi Anda untuk menindaklanjuti.',
    en: 'Thank you, we have passed your enquiry to our Sales team together with the details you gave us. They will contact you to follow up.',
    zh: '谢谢，我们已将您的需求连同细节转交销售团队，他们会与您联系跟进。',
  },
  handover_early: {
    id: 'Baik, kami teruskan kebutuhan Anda ke tim Sales kami sekarang. Tim kami akan menghubungi Anda untuk menindaklanjuti.',
    en: 'Of course, we are passing your enquiry to our Sales team now. They will contact you to follow up.',
    zh: '好的，我们现在就将您的需求转交销售团队，他们会与您联系跟进。',
  },
};

/**
 * Built per request from the policy's field keys, so the provider itself can only answer about
 * fields that exist. `anyOf` rather than a nullable enum, and no `maxItems` anywhere: both forms
 * are rejected outright by the Anthropic structured-output validator.
 */
export function intakeJsonSchema(fields: IntakeField[], sales = true): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: sales ? ['scope', 'fields', 'buyer_cannot_answer', 'buyer_request', 'buyer_asked'] : ['fields', 'buyer_cannot_answer', 'buyer_asked'],
    properties: {
      ...(sales ? { scope: { type: 'string', enum: ['full', 'short'] } } : {}),
      fields: {
        type: 'object',
        additionalProperties: false,
        required: fields.map((field) => field.key),
        properties: Object.fromEntries(fields.map((field) => [
          field.key,
          { anyOf: [{ type: 'string', maxLength: MAX_FIELD_VALUE }, { type: 'null' }] },
        ])),
      },
      buyer_cannot_answer: { type: 'boolean' },
      ...(sales ? { buyer_request: { anyOf: [{ type: 'string', enum: [...BUYER_REQUESTS] }, { type: 'null' }] } } : {}),
      buyer_asked: { type: 'boolean' },
    },
  };
}

/** The questions of one Email rules list, in the shape the intake works with. */
function emailFields(list: string): IntakeField[] {
  return emailQuestions(list).map((entry) => ({ key: entry.key, label: entry.label, scope: 'any' as const, questions: entry.ask }));
}

/** One mail usually answers several questions at once, and often in a file. */
function emailExtractionPrompt(fields: IntakeField[], project: string | null): string {
  return [
    'You read one email sent to Integra Group, an Indonesian furniture and wood-products manufacturer, and record what it tells you. You never write a reply and you never ask a question.',
    `Return one JSON object with keys fields, buyer_cannot_answer, buyer_request${project ? ', is_project' : ''}. "The buyer" in those names is whoever wrote the email.`,
    `fields has one key per entry below. Put the sender's own words, shortened, or null when nothing they wrote says it. Read the earlier mail of the thread too: what they gave there counts. Never guess, and never invent a name, a number, a country or a date.\n${
      fields.map((field) => `${field.key}: ${field.label} (${field.questions.en ?? field.questions.id ?? ''})`).join('\n') || '(no entries: return an empty object)'}`,
    'A plain no is an answer, not silence: when the sender says a detail is not needed or not decided ("no certification needed", "MOQ flexible", "belum ada"), or that they do not know it ("tidak tahu"), record that.',
    'Files appear as [document: name] or [image: name]; you cannot open them. When the sender says a detail is in an attached file, or a file name plainly shows it holds one (a catalogue or specification sheet for the products, a price list for the prices), record "see attachment" for that entry. A signature or letterhead gives a company name, never a requirement.',
    'buyer_cannot_answer is true when the sender says they cannot or will not give the details, or asks for a person.',
    `buyer_request names what the sender asks Integra to send or arrange, if anything: ${BUYER_REQUESTS.join(', ')}. null when they ask for nothing of the kind.`,
    ...(project ? [`is_project is true when this describes the enquiry: ${project} Judge by what the goods are for, never by a word in an address or a signature such as "Head Office".`] : []),
  ].join('\n\n');
}

function emailExtractionSchema(fields: IntakeField[], project: boolean): Record<string, unknown> {
  const base = intakeJsonSchema(fields, true) as { required: string[]; properties: Record<string, unknown> };
  const { scope: _scope, buyer_asked: _asked, ...properties } = base.properties;
  return {
    ...base,
    required: ['fields', 'buyer_cannot_answer', 'buyer_request', ...(project ? ['is_project'] : [])],
    properties: { ...properties, ...(project ? { is_project: { type: 'boolean' } } : {}) },
  };
}
