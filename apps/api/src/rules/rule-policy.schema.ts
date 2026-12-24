import { reportTypesOf } from './topics';
import { z } from 'zod';
import {
  GENERAL_SALES_ROUTING_KEY,
  MESSAGE_CATEGORIES,
  MESSAGE_FLAGS,
  OTHERS_REASONS,
  OTHERS_REPLY_REASONS,
  PRODUCT_GROUP_CODE_PATTERN,
  PRODUCT_MINIMUM_CONFIDENCE_LEVELS,
  PRODUCT_ROUTING_CATEGORY,
  PRODUCT_ROUTING_KEY_PATTERN,
} from '@integra/shared';
import { CATEGORY_CODE, CORE_CATEGORIES, RESERVED_CATEGORY_CODES, collidingCategory, isBuiltInCategory } from './category-list';

/**
 * The single definition of what a valid rule document is.
 *
 * These schemas were lifted out of rule-source-adapter.service.ts unchanged so that the YAML
 * bootstrap path and the database policy path validate against exactly the same rules. Nothing
 * here may be duplicated or relaxed for the database: a policy edited in the dashboard is held
 * to every invariant the committed YAML is held to.
 */

export const VersionSchema = z.object({ version: z.union([z.string(), z.number()]) }).passthrough();
/** A category code. Which codes exist is the policy's own list; `policyConsistencyIssues` ties the documents to it. */
export const CategorySchema = z.string().regex(CATEGORY_CODE, 'category must be UPPER_SNAKE_CASE, 2 to 40 characters');
export const LanguageSchema = z.enum(['id', 'en', 'zh']);
export const ConfidenceSchema = z.enum(['high', 'medium', 'low']);
export const OthersReasonKeySchema = z.enum(OTHERS_REASONS);
export const MessageFlagKeySchema = z.enum(MESSAGE_FLAGS);
/** The career link shipped with the code, used until one is set in Settings. */
export const CAREER_LINK = 'https://career.integragroup-indonesia.com/career';
/** Where the career link goes in a JOB reply template; filled from Settings at send time. */
export const CAREER_LINK_PLACEHOLDER = '{career_link}';

/**
 * Reasons that must never carry a reply, whatever a policy says. Answering spam or a bare
 * greeting tells a list broker the number is live; answering `unclear` means guessing at a
 * sender who was already hard to read, and "please resend" is the fastest way to lose them.
 *
 * Derived here rather than declared in @integra/shared on purpose: the dev container mounts only
 * apps/api/src, so a constant added to the shared package stays undefined at runtime until the
 * image is rebuilt — and an undefined constant here would fail every policy load.
 */
export const SILENT_OTHERS_REASONS = OTHERS_REASONS.filter(
  (reason) => !OTHERS_REPLY_REASONS.includes(reason as (typeof OTHERS_REPLY_REASONS)[number]),
);

/**
 * Which OTHERS messages reach the General PIC, by reason (2026-10-20). Greetings and thanks,
 * messages nobody could place, spam such as loan promotions, and automated traffic such as
 * one-time passwords stay on the dashboard instead; a request for something Integra does not
 * sell and a file sent without a word still go to a person.
 *
 * Whatever the switch says, a message with a warning label, a complaint, or an attachment is
 * forwarded, and so is one the classifier only failed to place: a low-confidence business guess,
 * or a provider outage. Those are decided in CategoryRouterService, not here.
 */
export const DEFAULT_OTHERS_FORWARDS: Record<(typeof OTHERS_REASONS)[number], boolean> = {
  out_of_scope: true,
  spam: false,
  greeting: false,
  media_no_caption: true,
  admin: false,
  unclear: false,
};

/** A file always goes to a person: it may be a CV or a purchase order, and nobody has read it. */
export const ALWAYS_FORWARDED_OTHERS_REASONS = ['media_no_caption'] as const;

/**
 * The forward reason of an OTHERS message the policy keeps from the PIC. The channel layer
 * records it as WITHHELD, which is neither a failure nor a skip by accident.
 */
export const OTHERS_NOT_FORWARDED = 'others_reason_not_forwarded';

/**
 * The vocabulary the classifier is given when a policy document carries none — an older
 * published version, or a rollback to one. Which reasons and labels exist is fixed in code; only
 * these descriptions are editable, and a policy without them would otherwise leave the prompt
 * with bare enum values and no idea what they mean.
 */
export const DEFAULT_OTHERS_REASON_HINTS: Record<string, string> = {
  out_of_scope: 'A real request for something Integra does not supply. Use it only when certain: a wrongly declined enquiry is a lost customer nobody hears about again.',
  spam: 'Broadcasts, promotions, wrong numbers, and vendor pitches outside the business domains.',
  greeting: 'A bare hello, a test, or an acknowledgement carrying no business subject.',
  media_no_caption: 'A photo, document, or voice note sent with nothing said about it.',
  admin: 'Automated or administrative traffic: one-time passwords, receipts, system notices.',
  unclear: 'Anything that cannot be placed with medium or better confidence. Always the safe answer.',
};

export const DEFAULT_FLAG_HINTS: Record<string, string> = {
  legal_threat_or_abuse: 'A lawyer, a threat to sue or report, or abusive language.',
  repeated_chasing: 'The sender already asked this and is chasing an answer.',
  money_dispute: 'A contested invoice, a missing payment, a refund demanded, or a debt being collected.',
  human_requested: 'The sender explicitly asks to speak to a person.',
  employee_inquiry: 'An outsider asking about a specific person said to work here.',
  misconduct_report: 'Someone, an employee or an outsider, reporting misconduct by an Integra employee: fraud, theft, an illegal fee, abuse of authority, harassment, intimidation or other mistreatment, leaked confidential data, or a breach of workers\' rights or safety.',
};

export const DEFAULT_COMPLAINT_POLICY =
  'Set is_complaint when the sender is unhappy about something already delivered, ordered, or invoiced. '
  + 'Dissatisfaction is enough; the sender does not have to use the word "complaint".';

/** Dropping one of these from must_not_promise is what a compromised auto-reply looks like. */
export const CORE_MUST_NOT_PROMISE = ['price', 'stock_availability', 'delivery_schedule', 'order_confirmation'] as const;

/**
 * Bans the prompt layer applies whatever the policy document says, in the sender's own words
 * rather than as field names. They are code, not YAML, because each one is a promise the company
 * cannot take back once a customer has it in writing on WhatsApp — a refund offered by a bot, an
 * admitted mistake, a date nobody agreed to, or a detail about a named person.
 *
 * The YAML list stays as well: it is what an editor reads and extends. This is the floor beneath
 * it, so an edit can add to the bans but never remove one.
 */
/**
 * The most times a SALES intake may come back with questions. Six since 2026-10-16, when the export
 * checklist grew to six entries and the local one to five: at one question per reply, four rounds
 * left the last entry never asked. A ceiling, not a count — the intake ends as soon as it is complete.
 */
export const MAX_INTAKE_ASK_TURNS = 6;

export const ALWAYS_FORBIDDEN_IN_REPLIES = [
  'offering or discussing a refund, compensation, or a discount',
  'admitting fault, apologising for a mistake, or confirming that an error occurred',
  'confirming that an invoice, a price, or a delivery was wrong',
  'naming a specific day, date, or hour for the follow-up',
  'signalling interest in, or rejection of, a supplier offer',
  'sharing any detail about a person named by the sender, or confirming whether anyone works here',
  'saying the message was unclear, or asking the sender to repeat or resend it',
  // Added 2026-10-14: asked "do you have FSC certified balsa?", the intake reply answered yes. It
  // is not. Which certificates a product holds is for Sales to state, never the assistant.
  'stating or implying that any product holds a certification (FSC, SVLK, ISO, or any other), or that one can be provided',
  'promising that a message, a document or a name is kept confidential or secret',
] as const;

/**
 * Wording used when a policy document predates these fields — an older published version, or a
 * rollback to one. The behaviour must not depend on the document having been re-saved: a decline
 * that silently disappeared because a field was missing is worse than a stale sentence.
 */
export const DEFAULT_COMPLAINT_TONE =
  'The sender is unhappy. Acknowledge the inconvenience plainly and show the complaint is taken seriously. '
  + 'Never admit fault, never agree that something went wrong, never confirm an error, and never offer a refund, '
  + 'a replacement, or compensation. Establishing what happened is the team\'s job, not this reply\'s.';

/** The decline names what the company does sell; without that it just sends a buyer elsewhere. */
export const DEFAULT_OTHERS_MESSAGES = {
  out_of_scope: {
    id: 'Mohon maaf, Integra tidak menyediakan barang tersebut. Kami memproduksi furnitur kayu, plywood, pintu, lantai kayu, dan balsa block. Bila kebutuhan Anda ada di lini tersebut, silakan sampaikan kepada kami.',
    en: 'We are sorry, Integra does not supply that item. We manufacture wood furniture, plywood, doors, wood flooring, and balsa block. If you need anything in those lines, please let us know.',
    zh: '抱歉，Integra 不提供该商品。我们生产木制家具、胶合板、木门、木地板和轻木芯材。如果您需要这些产品，欢迎告知我们。',
  },
  media_no_caption: {
    id: 'Terima kasih, berkas Anda sudah kami terima. Mohon sampaikan secara singkat kebutuhan Anda agar dapat kami arahkan ke tim yang tepat.',
    en: 'Thank you, we have received your file. Please tell us briefly what you need so we can pass it to the right team.',
    zh: '谢谢，我们已收到您的文件。请简要说明您的需求，以便我们转交给合适的团队。',
  },
  /**
   * Asks for more, promises nothing, and names no team — because at this point nobody knows which
   * team it is. That is the whole content of the message: the classifier could not place it, so
   * the only honest thing to say is "tell us a little more".
   */
  unclear: {
    id: 'Terima kasih sudah menghubungi Integra Group. Agar bisa kami arahkan ke tim yang tepat, boleh dijelaskan sedikit lebih rinci kebutuhan Anda?',
    en: 'Thank you for contacting Integra Group. So we can direct this to the right team, could you tell us a little more about what you need?',
    zh: '感谢您联系 Integra Group。为了转交给合适的团队，可以请您再详细说明一下您的需求吗？',
  },
  /**
   * The answer to a bare salutation ("halo", "selamat pagi") left on its own for the whole quiet
   * period. Only a salutation earns it: thanks and acknowledgements share the `greeting` reason
   * but stay silent, so this is decided by `isPureSalutation`, not by the reason (2026-10-14).
   */
  salutation: {
    id: 'Halo, terima kasih sudah menghubungi Integra Group. Ada yang bisa kami bantu?',
    en: 'Hello, thank you for contacting Integra Group. How can we help you?',
    zh: '您好，感谢您联系 Integra Group。请问有什么可以帮您？',
  },
} as const;

/**
 * The approved reply to a report of misconduct by an employee (2026-12-11), used when the
 * generated one fails its checks and as the meaning the model keeps, for a policy that predates
 * `response_policy.misconduct_report`. The user's own wording (2026-12-11): thanks, received and
 * will be handled, the relevant team will contact the sender. Nothing asked of the sender, no
 * question, no team named, no name, no contact detail, no time, no outcome.
 */
export const DEFAULT_MISCONDUCT_REPORT_MESSAGES: Record<'id' | 'en' | 'zh', string> = {
  id: 'Terima kasih sudah mempercayakan laporan ini kepada kami. Laporan Anda sudah kami terima dan akan ditangani, dan tim terkait akan menghubungi Anda untuk informasi lebih lanjut.',
  en: 'Thank you for trusting us with this report. Your report has been received and will be handled, and the relevant team will contact you for further information.',
  zh: '感谢您信任我们并反映此事。您的举报已收到并将得到处理，相关团队会与您联系，以了解进一步的情况。',
};

/**
 * The clarifying questions for a message nobody could place, several per language (2026-10-30).
 * The first is the single sentence every policy published before then carries. A conversation
 * never receives the same one twice: the first unclear turn takes the first, the second takes the
 * next, and a policy that still holds one string is topped up from here so it cannot repeat.
 * The second asks from another angle (what the customer wants to do) rather than "say more" again.
 */
export const DEFAULT_UNCLEAR_VARIANTS: Record<'id' | 'en' | 'zh', readonly string[]> = {
  id: [
    DEFAULT_OTHERS_MESSAGES.unclear.id,
    'Baik, terima kasih. Boleh kami tahu apakah Anda ingin membeli produk, menawarkan barang atau jasa, melamar pekerjaan, atau ada keperluan lain?',
    'Terima kasih. Boleh disebutkan produk atau keperluan apa yang sedang Anda cari?',
  ],
  en: [
    DEFAULT_OTHERS_MESSAGES.unclear.en,
    'Thank you. May we know whether you would like to buy a product, offer goods or services, apply for a job, or something else?',
    'Thank you. Could you tell us which product or matter you are asking about?',
  ],
  zh: [
    DEFAULT_OTHERS_MESSAGES.unclear.zh,
    '谢谢。请问您是想购买产品、提供商品或服务、应聘工作，还是有其他需求？',
    '谢谢。请问您咨询的是哪一类产品或事项？',
  ],
};

/**
 * What the customer is told when the conversation goes to a person after the clarifying questions
 * ran out (2026-10-30). Names no team and no person, because nobody yet knows which one it is,
 * and promises no time.
 */
export const DEFAULT_UNCLEAR_HANDOVER_VARIANTS: Record<'id' | 'en' | 'zh', readonly string[]> = {
  id: [
    'Baik, pesan Anda kami teruskan ke tim kami agar dapat ditindaklanjuti langsung.',
    'Terima kasih atas penjelasannya. Pesan Anda sudah kami teruskan kepada tim kami untuk ditindaklanjuti.',
    'Baik, terima kasih. Pesan Anda kami sampaikan kepada tim kami agar dapat ditangani lebih lanjut.',
  ],
  en: [
    'Thank you, we have passed your message to our team so it can be followed up directly.',
    'Thank you for the details. Your message has been passed to our team for follow-up.',
    'Thank you. We have forwarded your message to our team so it can be handled further.',
  ],
  zh: [
    '好的，我们已将您的信息转交给我们的团队，以便直接跟进。',
    '感谢您的说明。您的信息已转交给我们的团队跟进。',
    '好的，谢谢。我们已将您的信息转达给团队，以便进一步处理。',
  ],
};

/**
 * How often a message nobody could place is answered with a question before the conversation is
 * handed to the General PIC, and who words the question (2026-10-30). The block in routing.yaml is
 * optional: a policy published before it existed runs on these values, unchanged.
 */
export const UNCLEAR_REPLY_MODES = ['llm', 'template'] as const;
export type UnclearReplyMode = (typeof UNCLEAR_REPLY_MODES)[number];
export const MAX_UNCLEAR_ASKS = 5;
export const DEFAULT_UNCLEAR_FOLLOW_UP: { max_asks: number; reply_mode: UnclearReplyMode } = { max_asks: 2, reply_mode: 'llm' };

/**
 * Approved manual corrections shown to the classifier as reference examples (2026-11-04,
 * docs/MANUAL-LABELING-PLAN.md Tahap B). The block in categories.yaml is optional, and so is each
 * key: a policy published before it existed runs on these values.
 *
 * min_similarity is a cosine similarity for the configured embedding model. 0.6 is calibrated for
 * openai/text-embedding-3-small: paraphrases of the same request scored 0.70-0.90, messages about a
 * different subject at most 0.52. Revisit it when the embedding model changes.
 */
export const MAX_LABELLED_EXAMPLES = 10;
export interface LabelledExamplesConfig { enabled: boolean; max_examples: number; min_similarity: number }
export const DEFAULT_LABELLED_EXAMPLES: LabelledExamplesConfig = { enabled: true, max_examples: 5, min_similarity: 0.6 };

/**
 * How many approved corrections of the same AI -> human pair make a rule suggestion on the Label
 * corrections page (Tahap D). Read only by that page; the classifier ignores it.
 */
export const DEFAULT_SUGGEST_AFTER = 3;
export const MIN_SUGGEST_AFTER = 2;
export const MAX_SUGGEST_AFTER = 20;

export const LabelledExamplesSchema = z.object({
  enabled: z.boolean(),
  max_examples: z.number().int().min(1).max(MAX_LABELLED_EXAMPLES),
  min_similarity: z.number().min(0).max(1),
  suggest_after: z.number().int().min(MIN_SUGGEST_AFTER).max(MAX_SUGGEST_AFTER),
}).partial();

/** The suggestion threshold from the policy block, the default when it is absent or out of range. */
export function suggestAfter(configured: unknown): number {
  const parsed = LabelledExamplesSchema.safeParse(configured ?? {});
  return (parsed.success ? parsed.data.suggest_after : undefined) ?? DEFAULT_SUGGEST_AFTER;
}

/** Each key falls back to the default on its own, so half a block behaves as shipped for the rest. */
export function labelledExamplesConfig(configured: unknown): LabelledExamplesConfig {
  const parsed = LabelledExamplesSchema.safeParse(configured ?? {});
  const value = parsed.success ? parsed.data : {};
  return {
    enabled: value.enabled ?? DEFAULT_LABELLED_EXAMPLES.enabled,
    max_examples: value.max_examples ?? DEFAULT_LABELLED_EXAMPLES.max_examples,
    min_similarity: value.min_similarity ?? DEFAULT_LABELLED_EXAMPLES.min_similarity,
  };
}

/**
 * What a category created in the dashboard starts with. It is silent until someone switches the
 * reply on, and by then there is an acceptable text in all three languages to start from.
 */
export const NEW_CATEGORY_REPLY = {
  tone: 'polite, brief and professional',
  messages: {
    id: 'Terima kasih telah menghubungi Integra. Pesan Anda sudah kami terima dan kami teruskan ke tim terkait.',
    en: 'Thank you for contacting Integra. We have received your message and passed it on to the relevant team.',
    zh: '感谢您联系 Integra。我们已收到您的信息，并已转交相关团队处理。',
  },
} as const;

/** The forward reason of a conversation handed to the General PIC after its clarifying questions. */
export const UNCLEAR_ESCALATED = 'unclear_escalated';

/**
 * A text with variants, as a policy stores it: one string (every policy written before
 * 2026-10-30) or a list. Anything else, and blanks, yield nothing.
 */
export function variantsOf(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [value];
  return list.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).map((entry) => entry.trim());
}

/** The built-in categories are always present: one that is no longer wanted is archived, not removed. */
const coversEveryCategory = (keys: string[], ctx: z.RefinementCtx, path: string) => {
  const missing = MESSAGE_CATEGORIES.filter((category) => !keys.includes(category));
  if (missing.length) ctx.addIssue({ code: 'custom', path: [path], message: `missing categories: ${missing.join(', ')}` });
};

// --- categories.yaml -> CATEGORY_POLICY -------------------------------------------------

export const CategoryExampleSchema = z.object({
  text: z.string().min(1),
  language: LanguageSchema,
  category: CategorySchema.optional(),
  why: z.string().min(1),
});

/** One line of what a category's messages are about, for the reports (rules/topics.ts). */
export const TopicSchema = z.object({
  /** Stable: it is stored on every message counted under it. */
  code: z.string().min(2).max(40).regex(/^[a-z][a-z0-9_]*$/, 'topic code must be lower_snake_case'),
  label: z.string().trim().min(1).max(60),
  /** The kind of misconduct report it is, or none for an ordinary message. */
  report_type: z.enum(['employment', 'safety', 'conduct', 'fraud', 'data_leak']).nullish(),
});
export const TopicsSchema = z.array(TopicSchema).max(40).superRefine((topics, ctx) => {
  const codes = topics.map((topic) => topic.code);
  const repeated = codes.findIndex((code, index) => codes.indexOf(code) !== index);
  if (repeated >= 0) ctx.addIssue({ code: 'custom', path: [repeated, 'label'], message: `two topics share the code "${codes[repeated]}"` });
});

export const CategoryDefinitionSchema = z.object({
  /** What people call it. Optional: a built-in category without one keeps its shipped name. */
  label: z.string().trim().min(1).max(60).optional(),
  /**
   * False archives it: the classifier stops offering it, while its routing and replies stay, so a
   * conversation already in it finishes normally and history stays readable. Absent means active.
   */
  active: z.boolean().optional(),
  summary: z.string().min(1),
  includes: z.array(z.string().min(1)).min(1),
  excludes: z.array(z.string().min(1)).default([]),
  examples: z.array(CategoryExampleSchema).min(1),
  /** Absent means the shipped list (DEFAULT_TOPICS); an empty one means none. */
  topics: TopicsSchema.optional(),
});

/** Short enough for one person to keep right. */
export const MAX_FACTS = 30;

export const CategoryPolicySchema = VersionSchema.extend({
  categories: z.object({
    id: z.string().min(1),
    responsibility: z.object({
      classify_only: z.literal(true),
      generate_customer_reply: z.literal(false),
    }),
    output: z.object({
      /** Every category of this policy, archived ones included, in the order they are shown. */
      category: z.array(CategorySchema).min(MESSAGE_CATEGORIES.length).max(40),
      language: z.array(LanguageSchema).length(3),
      confidence: z.array(ConfidenceSchema).length(3),
    }),
    business_domains: z.array(z.string().min(1)).min(1),
    business_contexts: z.array(z.string().min(1)).min(1),
    subject_precedence: z.string().min(1),
    // Carried over from the v1 router.yaml material_request_policy: the SALES/SUPPLIER test.
    direction_policy: z.string().min(1),
    purchase_policy: z.string().min(1),
    history_usage: z.string().min(1),
    confidence_policy: z.string().min(1),
    /**
     * How the classifier is told to separate the six OTHERS reasons, the five warning labels, and
     * a complaint from an ordinary message. Optional so a policy published before these existed
     * still validates on the way back in; the classifier falls back to its built-in wording.
     */
    others_reasons: z.record(OthersReasonKeySchema, z.string().min(1)).optional(),
    flags: z.record(MessageFlagKeySchema, z.string().min(1)).optional(),
    complaint_policy: z.string().min(1).optional(),
    /** Approved corrections as reference examples. Optional: absent means DEFAULT_LABELLED_EXAMPLES. */
    labelled_examples: LabelledExamplesSchema.optional(),
    definitions: z.record(CategoryDefinitionSchema),
    discriminators: z.array(z.object({
      pair: z.tuple([CategorySchema, CategorySchema]),
      test: z.string().min(1),
      examples: z.array(CategoryExampleSchema.required({ category: true })).min(2),
    })).min(1),
  }).superRefine((value, ctx) => {
    coversEveryCategory(Object.keys(value.definitions), ctx, 'definitions');
    const listed = value.output.category;
    const repeated = listed.filter((code, index) => listed.indexOf(code) !== index);
    if (repeated.length) ctx.addIssue({ code: 'custom', path: ['output', 'category'], message: `duplicate categories: ${[...new Set(repeated)].join(', ')}` });
    const unknown = Object.keys(value.definitions).filter((key) => !listed.includes(key));
    if (unknown.length) ctx.addIssue({ code: 'custom', path: ['definitions'], message: `unknown categories: ${unknown.join(', ')}` });
    const undefinedCodes = listed.filter((code) => !isBuiltInCategory(code) && !value.definitions[code]);
    for (const code of undefinedCodes) ctx.addIssue({ code: 'custom', path: ['definitions', code], message: `${code} has no definition` });
    for (const [code, definition] of Object.entries(value.definitions)) {
      for (const [index, topic] of (definition.topics ?? []).entries()) {
        if (topic.report_type && !reportTypesOf(code).includes(topic.report_type)) {
          ctx.addIssue({ code: 'custom', path: ['definitions', code, 'topics', index], message: `${code} does not receive reports of the kind ${topic.report_type}` });
        }
      }
    }
    for (const code of CORE_CATEGORIES) {
      if (value.definitions[code]?.active === false) {
        ctx.addIssue({ code: 'custom', path: ['definitions', code, 'active'], message: `${code} cannot be archived; the system depends on it` });
      }
    }
    for (const code of listed) {
      if (isBuiltInCategory(code)) continue;
      if (RESERVED_CATEGORY_CODES.includes(code)) {
        ctx.addIssue({ code: 'custom', path: ['definitions', code], message: `${code} is a reserved word; choose another code` });
      }
      const clash = collidingCategory(code, listed);
      if (clash) {
        ctx.addIssue({ code: 'custom', path: ['definitions', code], message: `${code} and ${clash} would share teams; one code may not start with the other plus "_"` });
      }
      if (!value.definitions[code]?.label) {
        ctx.addIssue({ code: 'custom', path: ['definitions', code, 'label'], message: `${code} needs a name` });
      }
    }
    for (const [index, discriminator] of value.discriminators.entries()) {
      const stray = [...discriminator.pair, ...discriminator.examples.map((example) => example.category)].filter((code) => !listed.includes(code));
      if (stray.length) {
        ctx.addIssue({ code: 'custom', path: ['discriminators', index], message: `unknown categories: ${[...new Set(stray)].join(', ')}` });
      }
      if (discriminator.pair[0] === discriminator.pair[1]) {
        ctx.addIssue({ code: 'custom', path: ['discriminators', index, 'pair'], message: 'discriminator pair must name two different categories' });
      }
    }
  }),
});

// --- routing.yaml -> EXECUTABLE ---------------------------------------------------------

export const SPECIAL_ACTIONS = ['MANUAL_REVIEW'] as const;

/**
 * ai: the model words the reply from the approved text. exact: the approved text is sent as
 * written, in the sender's language, and nothing is generated.
 */
export const REPLY_MODES = ['ai', 'exact'] as const;
export type ReplyMode = (typeof REPLY_MODES)[number];

export const RoutingRuleSchema = z.object({
  id: z.string().min(1),
  category: CategorySchema,
  auto_reply: z.boolean(),
  /** The PIC's name and number are carried inside the auto-reply text, not as a second message. */
  include_pic_contact: z.boolean().default(false),
  forward: z.object({
    enabled: z.boolean(),
    pic_category: CategorySchema,
  }),
  special_action: z.enum(SPECIAL_ACTIONS).nullable().default(null),
  /** Optional: a policy published before the choice existed means `ai`, which is what it did. */
  reply_mode: z.enum(REPLY_MODES).optional(),
  /**
   * Only this category's own PICs ever receive it, never the General PIC, and only super admins
   * and accounts with this department see its conversations (Phase 2, item 8). Absent means no.
   */
  confidential: z.boolean().optional(),
  /** Staff can mark its conversations resolved (item 14). Absent means no. */
  resolvable: z.boolean().optional(),
});

export const RoutingSchema = VersionSchema.extend({
  routing: z.object({
    default_category: CategorySchema,
    rules: z.array(RoutingRuleSchema).min(MESSAGE_CATEGORIES.length).max(40),
    /**
     * The exceptions to "OTHERS never replies", one per reason. Three of the six may be switched
     * on; spam, bare greetings and administrative traffic are refused below, because replying to
     * any of them confirms the number is live and earns nothing.
     * Optional: a policy published before this existed falls back to the built-in defaults.
     */
    others_replies: z.record(OthersReasonKeySchema, z.boolean()).optional(),
    /**
     * Answer a bare salutation left on its own ("halo", "selamat pagi"). Narrower than
     * `others_replies.greeting`, which stays locked: that reason also covers thanks and "oke",
     * which are still never answered. Optional; absent means on.
     */
    salutation_reply: z.boolean().optional(),
    /**
     * Which OTHERS reasons are forwarded to the General PIC. Optional: absent, or a reason left
     * out, means DEFAULT_OTHERS_FORWARDS. Overridden for flagged, complained, attached and
     * unplaceable-by-failure messages, which always forward.
     */
    others_forwards: z.record(OthersReasonKeySchema, z.boolean()).optional(),
    /**
     * A message nobody could place is asked about at most `max_asks` times; the next unclear turn
     * hands the conversation to the General PIC (2026-10-30). `reply_mode: llm` lets the model word
     * the question from what the customer wrote; `template` sends the policy's variants only.
     * Optional, and so are both keys: absent means DEFAULT_UNCLEAR_FOLLOW_UP.
     */
    unclear_follow_up: z.object({
      max_asks: z.number().int().min(1).max(MAX_UNCLEAR_ASKS),
      reply_mode: z.enum(UNCLEAR_REPLY_MODES),
    }).partial().optional(),
  }).superRefine((value, ctx) => {
    for (const reason of SILENT_OTHERS_REASONS) {
      if (value.others_replies?.[reason]) {
        ctx.addIssue({
          code: 'custom', path: ['others_replies', reason],
          message: `OTHERS/${reason} must stay silent; replying to it confirms the number is live`,
        });
      }
    }
    for (const reason of ALWAYS_FORWARDED_OTHERS_REASONS) {
      if (value.others_forwards?.[reason] === false) {
        ctx.addIssue({
          code: 'custom', path: ['others_forwards', reason],
          message: `OTHERS/${reason} must always be forwarded; nobody has read the file it carries`,
        });
      }
    }
    const categories = value.rules.map((rule) => rule.category);
    coversEveryCategory(categories, ctx, 'rules');
    const duplicates = categories.filter((category, index) => categories.indexOf(category) !== index);
    if (duplicates.length) ctx.addIssue({ code: 'custom', path: ['rules'], message: `duplicate categories: ${[...new Set(duplicates)].join(', ')}` });
    for (const [index, rule] of value.rules.entries()) {
      const at = (field: string) => ({ code: 'custom' as const, path: ['rules', index, field] });
      // What stays fixed since the switches became editable (2026-12-22): OTHERS is silent, SALES
      // always answers, the three core categories always reach a person, and the contact is only
      // given to someone whose message was actually passed on.
      if (rule.category === 'OTHERS' && rule.auto_reply) {
        ctx.addIssue({ ...at('auto_reply'), message: 'OTHERS must not auto-reply (FR-07)' });
      }
      // The Sales intake asks its questions through the reply, so there is no silent SALES.
      if (rule.category === 'SALES' && !rule.auto_reply) {
        ctx.addIssue({ ...at('auto_reply'), message: 'SALES must auto-reply; the intake asks its questions that way' });
      }
      if (CORE_CATEGORIES.includes(rule.category) && !rule.forward.enabled) {
        ctx.addIssue({ ...at('forward'), message: `${rule.category} must forward; a message is never dropped` });
      }
      if (rule.category !== 'OTHERS' && rule.include_pic_contact && !rule.auto_reply) {
        ctx.addIssue({ ...at('include_pic_contact'), message: `${rule.category} does not auto-reply, so it cannot include a PIC contact` });
      }
      if (rule.category !== 'OTHERS' && rule.include_pic_contact && !rule.forward.enabled) {
        ctx.addIssue({ ...at('include_pic_contact'), message: `${rule.category} is not forwarded, so it cannot hand out a PIC contact` });
      }
      if (rule.confidential && rule.category === 'OTHERS') {
        ctx.addIssue({ ...at('confidential'), message: 'OTHERS cannot be confidential; it is where every unplaced message lands' });
      }
      // Another team's PICs would receive what only this one may read.
      if (rule.confidential && rule.forward.pic_category !== rule.category) {
        ctx.addIssue({ ...at('confidential'), message: `${rule.category} is confidential, so it must be sent to its own team` });
      }
      if (rule.category === 'OTHERS' && rule.include_pic_contact) {
        ctx.addIssue({ ...at('include_pic_contact'), message: 'OTHERS has no auto-reply, so it cannot include a PIC contact' });
      }
    }
  }),
});

// --- pic.yaml -> PIC_REGISTRY -----------------------------------------------------------

export const PicEntrySchema = z.object({
  name: z.string().min(1).max(120),
  wa_number: z.string().min(1).max(32),
  priority: z.number().int().nonnegative().default(100),
  active: z.boolean().default(true),
});

export const PicRegistrySchema = VersionSchema.extend({
  pic: z.object({
    resolution: z.object({
      strategy: z.literal('sequential_by_priority'),
      skip_inactive: z.boolean(),
      // One destination per message with a priority fallback chain, never a fan-out.
      broadcast: z.literal(false),
    }),
    placeholder_number: z.string().min(1).optional(),
    contacts: z.record(z.array(PicEntrySchema).min(1)),
  }).superRefine((value, ctx) => {
    coversEveryCategory(Object.keys(value.contacts), ctx, 'contacts');
    for (const [category, entries] of Object.entries(value.contacts)) {
      if (!isBuiltInCategory(category)) {
        // A category added in the dashboard gets its PICs in Settings, never from this file.
        ctx.addIssue({ code: 'custom', path: ['contacts', category], message: 'unknown category' });
        continue;
      }
      // Mirrors UNIQUE (category, wa_number) on pic_contacts, so a bad registry fails here
      // instead of at seed time.
      const numbers = entries.map((entry) => entry.wa_number);
      const duplicate = numbers.find((number, index) => numbers.indexOf(number) !== index);
      if (duplicate) ctx.addIssue({ code: 'custom', path: ['contacts', category], message: `duplicate wa_number in category: ${duplicate}` });
      if (!entries.some((entry) => entry.active)) {
        ctx.addIssue({ code: 'custom', path: ['contacts', category], message: 'category needs at least one active PIC' });
      }
    }
  }),
});

// --- response-policy.yaml -> RESPONSE_POLICY --------------------------------------------

export const LocalizedMessagesSchema = z.object({
  id: z.string().min(1),
  en: z.string().min(1),
  zh: z.string().min(1),
});

/**
 * A text with variants: one string, as every policy before 2026-10-30 has it, or a list of them.
 * A conversation never receives the same variant twice.
 */
const VariantsSchema = z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(10)]);

export const LocalizedVariantsSchema = z.object({
  id: VariantsSchema,
  en: VariantsSchema,
  zh: VariantsSchema,
});

export const ResponsePolicySchema = VersionSchema.extend({
  response_policy: z.object({
    limits: z.object({
      max_sentences: z.number().int().positive(),
      max_characters: z.number().int().positive(),
      emoji: z.boolean(),
    }),
    reply_language: z.object({
      rule: z.string().min(1),
      supported: z.array(LanguageSchema).length(3),
      fallback: LanguageSchema,
    }),
    must_not_promise: z.array(z.string().min(1)).min(1),
    must_not_contain: z.array(z.string().min(1)).min(1),
    must_convey: z.array(z.string().min(1)).min(1),
    /** Appended verbatim after generation; {name} and {number} are filled from pic_contacts. */
    pic_contact_line: LocalizedMessagesSchema,
    /**
     * Added on top of the category tone when the sender is complaining. Empathy about the
     * inconvenience, never an admission that anything went wrong — those two are easy to blur in
     * a hurry, which is why the wording lives here rather than in someone's head.
     */
    complaint_tone: z.string().min(1).optional(),
    /**
     * The OTHERS replies that exist. They are sent verbatim rather than generated: a decline, a
     * "tell us what this file is", and a "tell us a little more" have no room for improvisation,
     * and a template cannot drift into promising something.
     */
    others_messages: z.object({
      out_of_scope: LocalizedMessagesSchema,
      media_no_caption: LocalizedMessagesSchema,
      /** The clarifying question, as variants (a single string is one variant). */
      unclear: LocalizedVariantsSchema,
      /** The line that tells the customer the conversation went to a person after the questions. */
      unclear_handover: LocalizedVariantsSchema,
      salutation: LocalizedMessagesSchema,
    }).partial().optional(),
    /**
     * The approved reply to a report of misconduct by an employee (2026-12-11). The reply itself is
     * written by the model; this is what goes out when that fails its checks. Optional: a policy
     * that predates it runs on DEFAULT_MISCONDUCT_REPORT_MESSAGES.
     */
    misconduct_report: LocalizedMessagesSchema.optional(),
    categories: z.record(z.object({
      tone: z.string().min(1),
      messages: LocalizedMessagesSchema,
      /** What the department approved for the assistant to state (2026-12-24). Absent means nothing. */
      facts: z.array(z.string().min(1)).max(MAX_FACTS).optional(),
    })),
  }).superRefine((value, ctx) => {
    coversEveryCategory(Object.keys(value.categories), ctx, 'categories');
    for (const [language, line] of Object.entries(value.pic_contact_line)) {
      if (!line.includes('{name}') || !line.includes('{number}')) {
        ctx.addIssue({ code: 'custom', path: ['pic_contact_line', language], message: 'pic_contact_line needs both {name} and {number}' });
      }
    }
    // The career link is the whole point of a JOB reply now that no CV is required. The link itself
    // is set in Settings and put in at send time (2026-10-21); a policy written before that, with
    // the old link spelled out, is still accepted because the literal is replaced the same way.
    for (const [language, message] of Object.entries(value.categories.JOB?.messages ?? {})) {
      if (!message.includes(CAREER_LINK_PLACEHOLDER) && !message.includes(CAREER_LINK)) {
        ctx.addIssue({ code: 'custom', path: ['categories', 'JOB', 'messages', language], message: `JOB reply must contain ${CAREER_LINK_PLACEHOLDER}` });
      }
    }
    // Sent as written to someone reporting misconduct, never with a contact: a number or an address
    // typed into it would be the one contact detail this reply must not carry.
    for (const [language, message] of Object.entries(value.misconduct_report ?? {})) {
      if (/\+?\d[\d\s-]{6,}\d|[\w.+-]+@[\w-]+\.[\w.-]+|\{(?:name|number|email)\}/.test(message)) {
        ctx.addIssue({ code: 'custom', path: ['misconduct_report', language], message: 'misconduct_report must not contain a phone number, an email address or a contact placeholder' });
      }
    }
    for (const promise of CORE_MUST_NOT_PROMISE) {
      if (!value.must_not_promise.includes(promise)) {
        ctx.addIssue({ code: 'custom', path: ['must_not_promise'], message: `must_not_promise is missing ${promise}` });
      }
    }
  }),
});

// --- fallback.yaml -> FALLBACK_POLICY ---------------------------------------------------

// Every fallback branch ends the same way: OTHERS, flagged for review, no reply, still forwarded.
export const FallbackBranchSchema = z.object({
  when: z.record(z.unknown()),
  category: z.literal('OTHERS'),
  needs_manual_review: z.literal(true),
  auto_reply: z.literal(false),
  forward: z.literal(true),
  reason: z.string().min(1),
}).passthrough();

export const FallbackPolicySchema = VersionSchema.extend({
  fallback: z.object({
    others_auto_ack: z.boolean(),
    low_confidence: FallbackBranchSchema,
    provider_unavailable: FallbackBranchSchema,
    invalid_output: FallbackBranchSchema,
    guarantees: z.object({
      never_drop_message: z.literal(true),
      always_forward: z.literal(true),
      always_record_categorization: z.literal(true),
    }),
  }),
});

// --- product-routing.yaml -> PRODUCT_ROUTING ---------------------------------------------

/**
 * A Sales product desk. Note what is absent: there is no action list, no condition list, no
 * auto-reply flag, and no forward switch. A product group can express exactly one thing — which
 * Sales desk a recognised product goes to — so no amount of editing here can change what the
 * pipeline does to a message, only who receives it.
 */
export const ProductGroupSchema = z.object({
  /** Stable for the life of the group. Archiving sets `active: false`; the code never changes. */
  code: z.string().min(2).max(64).regex(PRODUCT_GROUP_CODE_PATTERN, 'product group code must be UPPER_SNAKE_CASE'),
  label: z.string().min(1).max(120),
  description: z.string().min(1).max(2000),
  /** Sample customer messages, shown to the classifier as worked examples. */
  examples: z.array(z.string().min(1).max(600)).max(24).default([]),
  /** Vocabulary used to pull this group's catalogue pages out of RAG. */
  retrieval_terms: z.array(z.string().min(1).max(120)).max(60).default([]),
  /**
   * Always a narrowing of SALES. This single rule is what stops a product group from redirecting
   * a customer to the HR desk, and it is enforced here rather than in the UI.
   */
  routing_key: z.string().min(2).max(64).regex(PRODUCT_ROUTING_KEY_PATTERN, 'routing_key must be a SALES_* key'),
  active: z.boolean().default(true),
});

export const ProductRoutingSchema = VersionSchema.extend({
  product_routing: z.object({
    // Literals, not enums: product routing narrows SALES to a Sales desk, and nothing else.
    applies_to_category: z.literal(PRODUCT_ROUTING_CATEGORY),
    default_routing_key: z.literal(GENERAL_SALES_ROUTING_KEY),
    enabled: z.boolean().default(true),
    /** `low` is deliberately not a member: a low-confidence guess never picks a product desk. */
    minimum_confidence: z.enum(PRODUCT_MINIMUM_CONFIDENCE_LEVELS).default('medium'),
    groups: z.array(ProductGroupSchema).max(200).default([]),
  }).superRefine((value, ctx) => {
    const codes = value.groups.map((group) => group.code);
    const duplicateCode = codes.find((code, index) => codes.indexOf(code) !== index);
    if (duplicateCode) {
      ctx.addIssue({ code: 'custom', path: ['groups'], message: `duplicate product group code: ${duplicateCode}` });
    }
    for (const [index, group] of value.groups.entries()) {
      // Two groups pointing at one desk is fine; a group pointing at the general desk is not,
      // because that is the fallback and routing to it explicitly hides a misconfiguration.
      if (group.routing_key === value.default_routing_key) {
        ctx.addIssue({
          code: 'custom', path: ['groups', index, 'routing_key'],
          message: `${group.code} may not target the general fallback key ${value.default_routing_key} directly`,
        });
      }
      if (!group.active) continue;
      if (!group.examples.length && !group.retrieval_terms.length) {
        ctx.addIssue({
          code: 'custom', path: ['groups', index],
          message: `${group.code} is active but gives the classifier nothing to recognise it by: add an example or a retrieval term`,
        });
      }
    }
  }),
});

// --- sales-intake.yaml -> SALES_INTAKE ---------------------------------------------------

/** Which checklist a field belongs to. `any` is asked in both. */
export const INTAKE_FIELD_SCOPES = ['any', 'full', 'short'] as const;

/** Without these three nobody can act on the enquiry, so the short checklist is exactly them. */
export const REQUIRED_INTAKE_FIELDS = ['items', 'lead_time'] as const;

export const IntakeFieldSchema = z.object({
  /** Stable: it keys the collected value in conversation_state and in the PIC's summary. */
  key: z.string().min(2).max(40).regex(/^[a-z][a-z0-9_]*$/, 'field key must be lower_snake_case'),
  label: z.string().min(1).max(80),
  scope: z.enum(INTAKE_FIELD_SCOPES),
  /** Written here, never composed by the model. That is what keeps a chatty bot on policy. */
  questions: LocalizedMessagesSchema,
});

/**
 * What to ask, for a category's own list: context for the model, which words it for each customer
 * (the user, 2026-12-23). Only a reply the model could not write sends it as it stands, in
 * Indonesian where a language was left empty.
 */
const ChecklistQuestionSchema = z.object({ id: z.string().trim().min(1), en: z.string().default(''), zh: z.string().default('') });

/** How many questions a category's own list may hold, asked one at a time. */
export const MAX_CHECKLIST_FIELDS = 8;

/** What a category other than SALES asks before it is forwarded (Phase 2, item 15). */
export const CategoryChecklistSchema = z.object({
  enabled: z.boolean(),
  fields: z.array(IntakeFieldSchema.omit({ scope: true }).extend({ questions: ChecklistQuestionSchema })).max(MAX_CHECKLIST_FIELDS),
  messages: z.object({
    opening: LocalizedMessagesSchema,
    follow_up: LocalizedMessagesSchema,
    handover: LocalizedMessagesSchema,
    handover_early: LocalizedMessagesSchema,
  }),
}).superRefine((value, ctx) => {
  const keys = value.fields.map((field) => field.key);
  const duplicate = keys.findIndex((key, index) => keys.indexOf(key) !== index);
  if (duplicate >= 0) ctx.addIssue({ code: 'custom', path: ['fields', duplicate, 'label'], message: `two questions share the name "${keys[duplicate]}"` });
  if (value.enabled && !keys.length) ctx.addIssue({ code: 'custom', path: ['fields'], message: 'add at least one question, or switch the checklist off' });
});

export const SalesIntakeSchema = VersionSchema.extend({
  sales_intake: z.object({
    enabled: z.boolean(),
    limits: z.object({
      /**
       * Capped at 4, not merely defaulted. A bot that asks a fifth time is not collecting
       * requirements any more, it is losing a customer who already told us what they wanted.
       */
      max_ask_turns: z.number().int().min(1).max(MAX_INTAKE_ASK_TURNS),
      max_questions_per_message: z.number().int().min(1).max(4),
      min_questions_per_message: z.number().int().min(1).max(4),
      /**
       * The forward is deferred while intake runs, so these two are the only thing standing
       * between a quiet buyer and an enquiry nobody ever sees. Both are required and bounded.
       */
      idle_handover_hours: z.number().min(0.25).max(48),
      max_intake_hours: z.number().min(1).max(72),
    }).superRefine((value, ctx) => {
      if (value.min_questions_per_message > value.max_questions_per_message) {
        ctx.addIssue({ code: 'custom', path: ['min_questions_per_message'], message: 'minimum cannot exceed maximum' });
      }
      if (value.idle_handover_hours > value.max_intake_hours) {
        ctx.addIssue({ code: 'custom', path: ['idle_handover_hours'], message: 'an idle intake cannot outlive the intake itself' });
      }
    }),
    scope_policy: z.string().min(1),
    fields: z.array(IntakeFieldSchema).min(1).max(12),
    messages: z.object({
      opening: LocalizedMessagesSchema,
      follow_up: LocalizedMessagesSchema,
      handover: LocalizedMessagesSchema,
      handover_early: LocalizedMessagesSchema,
    }),
    /** Per category, SALES excluded: its list is the document above. Absent means none. */
    checklists: z.record(CategorySchema, CategoryChecklistSchema).optional(),
  }).superRefine((value, ctx) => {
    for (const code of ['SALES', 'OTHERS']) {
      if (value.checklists?.[code]) ctx.addIssue({ code: 'custom', path: ['checklists', code], message: `${code} cannot have a checklist of its own here` });
    }
    const keys = value.fields.map((field) => field.key);
    const duplicate = keys.find((key, index) => keys.indexOf(key) !== index);
    if (duplicate) ctx.addIssue({ code: 'custom', path: ['fields'], message: `duplicate field key: ${duplicate}` });
    for (const required of REQUIRED_INTAKE_FIELDS) {
      // A summary without these is a summary the salesperson has to chase anyway, which defeats
      // the whole feature. They may be reworded; they may not be removed.
      if (!keys.includes(required)) {
        ctx.addIssue({ code: 'custom', path: ['fields'], message: `the checklist must keep the ${required} field` });
      }
    }
    if (!value.fields.some((field) => field.scope !== 'full')) {
      ctx.addIssue({ code: 'custom', path: ['fields'], message: 'the short checklist cannot be empty; mark at least one field any or short' });
    }
  }),
});

// --- the published snapshot --------------------------------------------------------------

/**
 * The four documents a dashboard-published policy carries. pic.yaml is deliberately absent:
 * PIC contacts are database-backed and edited under Settings, and a published snapshot must not
 * become a second, competing source for them.
 */
export const POLICY_DOCUMENT_KEYS = ['categories', 'routing', 'response_policy', 'fallback', 'product_routing', 'sales_intake'] as const;

/**
 * Documents a version may legitimately not carry.
 *
 * `sales_intake` joined the snapshot after versions had already been published, and a rollback
 * to one of those must still work. A version without it runs on the committed YAML, which is
 * exactly what every version did before the document existed.
 */
export const OPTIONAL_POLICY_DOCUMENT_KEYS: readonly PolicyDocumentKey[] = ['sales_intake'];
export type PolicyDocumentKey = (typeof POLICY_DOCUMENT_KEYS)[number];

/** Each member is the whole YAML document, so the adapter path is identical for both sources. */
export const RulePolicySnapshotSchema = z.object({
  categories: CategoryPolicySchema,
  routing: RoutingSchema,
  response_policy: ResponsePolicySchema,
  fallback: FallbackPolicySchema,
  product_routing: ProductRoutingSchema,
  /** Optional: see OPTIONAL_POLICY_DOCUMENT_KEYS. Absent means the committed YAML is used. */
  sales_intake: SalesIntakeSchema.optional(),
});

export type RulePolicySnapshot = z.infer<typeof RulePolicySnapshotSchema>;

/**
 * What no single document can check: every category the policy lists has a routing rule and a
 * reply, neither names one the policy does not have, and nothing is sent to an unknown team.
 */
export function policyConsistencyIssues(
  snapshot: Pick<RulePolicySnapshot, 'categories' | 'routing' | 'response_policy' | 'sales_intake'>,
): Array<{ document: PolicyDocumentKey; path: string; message: string }> {
  const issues: Array<{ document: PolicyDocumentKey; path: string; message: string }> = [];
  const codes = snapshot.categories.categories.output.category;
  const rules = snapshot.routing.routing.rules;
  const replies = snapshot.response_policy.response_policy.categories;
  for (const code of codes) {
    if (!rules.some((rule) => rule.category === code)) issues.push({ document: 'routing', path: `routing.rules.${code}`, message: `${code} has no routing rule` });
    if (!replies[code]) issues.push({ document: 'response_policy', path: `response_policy.categories.${code}`, message: `${code} has no reply text` });
  }
  for (const [index, rule] of rules.entries()) {
    if (!codes.includes(rule.category)) issues.push({ document: 'routing', path: `routing.rules.${index}.category`, message: `unknown category: ${rule.category}` });
    if (!codes.includes(rule.forward.pic_category)) {
      issues.push({ document: 'routing', path: `routing.pic_category.${rule.category}`, message: `${rule.category} is sent to an unknown team: ${rule.forward.pic_category}` });
    }
  }
  for (const code of Object.keys(replies)) {
    if (!codes.includes(code)) issues.push({ document: 'response_policy', path: `response_policy.categories.${code}`, message: `unknown category: ${code}` });
  }
  for (const [code, checklist] of Object.entries(snapshot.sales_intake?.sales_intake.checklists ?? {})) {
    const at = (message: string) => issues.push({ document: 'sales_intake' as const, path: `sales_intake.checklists.${code}`, message });
    const rule = rules.find((entry) => entry.category === code);
    if (!rule) at(`unknown category: ${code}`);
    // The questions are the auto-reply, and what they collect is only ever read in the forward.
    else if (checklist.enabled && (!rule.auto_reply || !rule.forward.enabled)) at(`${code} asks questions, so its auto-reply and its forwarding must both be on`);
  }
  return issues;
}

/** Maps a snapshot key onto the file name the adapter and the registry already speak. */
export const POLICY_DOCUMENT_SOURCE_FILE: Record<PolicyDocumentKey, string> = {
  categories: 'categories.yaml',
  routing: 'routing.yaml',
  response_policy: 'response-policy.yaml',
  fallback: 'fallback.yaml',
  product_routing: 'product-routing.yaml',
  sales_intake: 'sales-intake.yaml',
};

/** …and onto the source kind the compiled result is labelled with. */
export const POLICY_DOCUMENT_KIND = {
  categories: 'CATEGORY_POLICY',
  routing: 'EXECUTABLE',
  response_policy: 'RESPONSE_POLICY',
  fallback: 'FALLBACK_POLICY',
  product_routing: 'PRODUCT_ROUTING',
  sales_intake: 'SALES_INTAKE',
} as const satisfies Record<PolicyDocumentKey, string>;
