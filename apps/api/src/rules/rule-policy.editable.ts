import { z } from 'zod';
import {
  GENERAL_SALES_ROUTING_KEY,
  PRODUCT_GROUP_CODE_PATTERN,
  PRODUCT_MINIMUM_CONFIDENCE_LEVELS,
  PRODUCT_ROUTING_KEY_PATTERN,
  type MessageCategory,
} from '@integra/shared';
import {
  CAREER_LINK_PLACEHOLDER,
  CORE_MUST_NOT_PROMISE,
  CategoryExampleSchema,
  CategorySchema,
  DEFAULT_COMPLAINT_POLICY,
  DEFAULT_FLAG_HINTS,
  DEFAULT_MISCONDUCT_REPORT_MESSAGES,
  DEFAULT_OTHERS_REASON_HINTS,
  MessageFlagKeySchema,
  OthersReasonKeySchema,
  DEFAULT_COMPLAINT_TONE,
  DEFAULT_OTHERS_FORWARDS,
  DEFAULT_OTHERS_MESSAGES, MAX_FACTS,
  DEFAULT_UNCLEAR_HANDOVER_VARIANTS,
  DEFAULT_UNCLEAR_VARIANTS,
  LocalizedMessagesSchema,
  MAX_INTAKE_ASK_TURNS,
  NEW_CATEGORY_REPLY,
  REPLY_MODES,
  SILENT_OTHERS_REASONS,
  variantsOf,
  type ReplyMode,
  type RulePolicySnapshot,
  CategoryChecklistSchema,
  TopicsSchema,
} from './rule-policy.schema';
import { DEFAULT_CHECKLIST_MESSAGES } from '../intake/checklist-defaults';
import { topicsOf, type Topic } from './topics';
import { isBuiltInCategory, policyCategories } from './category-list';

type Localized = { id: string; en: string; zh: string };
const LANGUAGES = ['id', 'en', 'zh'] as const;

/**
 * Variants as the form edits them: one box per language, the variants separated by a blank line
 * (2026-10-30). The form keeps its plain-string shape, and saving a draft cannot collapse a list
 * of variants to its first entry.
 */
export const VARIANT_SEPARATOR = '\n\n';

function variantsForForm(stored: unknown, defaults: Record<string, readonly string[]>): Localized {
  const record = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  return Object.fromEntries(LANGUAGES.map((language) => {
    const variants = variantsOf(record[language]);
    return [language, (variants.length ? variants : defaults[language]!).join(VARIANT_SEPARATOR)];
  })) as Localized;
}

/** One box's text back into the stored list: a variant per paragraph, blanks dropped. */
function variantsFromForm(text: string): string[] {
  return text.split(/\n\s*\n/).map((entry) => entry.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
}

function mergeVariants(
  stored: unknown, submitted: Partial<Localized> | undefined, defaults: Record<string, readonly string[]>,
): Record<'id' | 'en' | 'zh', string[]> {
  const current = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  return Object.fromEntries(LANGUAGES.map((language) => {
    const fromForm = submitted?.[language] !== undefined ? variantsFromForm(submitted[language]!) : [];
    const kept = variantsOf(current[language]);
    return [language, fromForm.length ? fromForm : kept.length ? kept : [...defaults[language]!]];
  })) as Record<'id' | 'en' | 'zh', string[]>;
}

/**
 * What a non-engineer is allowed to change, and nothing else.
 *
 * This is the FIRST of two independent defences. It is a whitelist: a field that is not named
 * here cannot be reached by any request body, however that body is shaped, because the patch is
 * never merged wholesale into the snapshot — each editable path is copied across by hand below.
 * Sending `{"routing":{"rules":[{"auto_reply":false}]}}` does not fail validation; it simply has
 * no effect, because nothing reads it.
 *
 * The SECOND defence is rule-policy.schema.ts, which re-validates the resulting whole document
 * before it can be saved or published. A snapshot that reached the database by some other route
 * — a hand-written UPDATE, a restored backup — still has to pass it on the way into the runtime.
 * Neither defence depends on the dashboard behaving.
 */

const Text = (max: number) => z.string().trim().min(1).max(max);
const TextList = (max: number, items = 40) => z.array(Text(max)).min(1).max(items);

const ExampleSchema = CategoryExampleSchema.extend({
  text: Text(600),
  why: Text(400),
});

export const EditableCategoryDefinitionSchema = z.object({
  label: Text(60).optional(),
  /** False archives the category. It cannot be deleted once it has been published. */
  active: z.boolean().optional(),
  summary: Text(400),
  includes: TextList(300),
  excludes: z.array(Text(300)).max(40).default([]),
  examples: z.array(ExampleSchema).min(1).max(24),
  /** What its messages are counted under in the reports. */
  topics: TopicsSchema.optional(),
});

export const EditableDiscriminatorSchema = z.object({
  pair: z.tuple([CategorySchema, CategorySchema]),
  test: Text(1200),
  examples: z.array(ExampleSchema.required({ category: true })).min(2).max(12),
});

export const EditableCategoriesSchema = z.object({
  business_domains: TextList(120, 60),
  business_contexts: TextList(120, 60),
  subject_precedence: Text(1200),
  direction_policy: Text(1200),
  purchase_policy: Text(1200),
  history_usage: Text(1200),
  confidence_policy: Text(1200),
  /** A code the policy does not have yet creates the category, with its routing and reply. */
  definitions: z.record(CategorySchema, EditableCategoryDefinitionSchema),
  /** Categories to take out of the draft. Only ones never published; the service checks. */
  remove: z.array(CategorySchema).max(40),
  discriminators: z.array(EditableDiscriminatorSchema).min(1).max(20),
  /**
   * The vocabulary the classifier is given for the six OTHERS reasons, the five warning labels,
   * and what counts as a complaint. These reach the prompt verbatim, and which reasons and
   * labels EXIST is fixed in code — only their description is editable, so a wording change
   * cannot invent a seventh reason the router would not know what to do with.
   */
  others_reasons: z.record(OthersReasonKeySchema, Text(600)),
  flags: z.record(MessageFlagKeySchema, Text(600)),
  complaint_policy: Text(1200),
}).partial();

/** What a category does with a message. Which combinations are allowed is the stored schema's rule. */
export const EditableBehaviourSchema = z.object({
  auto_reply: z.boolean(),
  include_pic_contact: z.boolean(),
  forward: z.boolean(),
  reply_mode: z.enum(REPLY_MODES),
  confidential: z.boolean(),
  resolvable: z.boolean(),
});

/**
 * Routing as the form may change it: the team a category is sent to and its four switches. Rule
 * ids and special actions are absent by construction, and the stored schema still refuses the
 * combinations that would lose a message (rule-policy.schema.ts, RoutingSchema).
 */
export const EditableRoutingSchema = z.object({
  pic_category: z.record(CategorySchema, CategorySchema),
  behaviour: z.record(CategorySchema, EditableBehaviourSchema.partial()),
  /**
   * The one OTHERS reply that is a judgement call rather than a fixed rule.
   *
   * Only `unclear` is here. `out_of_scope` and `media_no_caption` answer a question the sender
   * actually asked, so switching them off would leave a real enquiry hanging; spam, greetings and
   * administrative traffic are refused by the stored schema and could not be switched on from here
   * even if the field allowed it. `unclear` is the catch-all, which makes it the only one whose
   * cost depends on what the inbox actually looks like — so it is the only one worth a switch, and
   * it has to be reachable without a deploy for that switch to mean anything.
   */
  others_replies: z.object({ unclear: z.boolean() }).partial(),
  /** Answer a bare salutation left on its own. Thanks and acknowledgements are never covered. */
  salutation_reply: z.boolean(),
  /**
   * Which OTHERS reasons reach the General PIC. `media_no_caption` is not here: a file nobody has
   * read always goes to a person, and the stored schema refuses to switch it off.
   */
  others_forwards: z.object({
    out_of_scope: z.boolean(), spam: z.boolean(), greeting: z.boolean(), admin: z.boolean(), unclear: z.boolean(),
  }).partial(),
}).partial();

export const EditableResponsePolicySchema = z.object({
  limits: z.object({
    max_sentences: z.number().int().min(1).max(10),
    max_characters: z.number().int().min(80).max(2000),
    emoji: z.boolean(),
  }).partial(),
  pic_contact_line: LocalizedMessagesSchema.extend({
    id: Text(300), en: Text(300), zh: Text(300),
  }).partial(),
  complaint_tone: Text(1200),
  /**
   * The three lists that reach the prompt verbatim. Opening them is safe in one direction only:
   * the stored schema still refuses a must_not_promise that has lost one of the core four, and the
   * bans in ALWAYS_FORBIDDEN_IN_REPLIES are added to every prompt whatever these say. So an edit
   * here can add a promise the assistant must never make; it cannot take one away.
   */
  must_not_promise: TextList(120, 40),
  must_not_contain: TextList(120, 40),
  must_convey: TextList(120, 20),
  /**
   * The two OTHERS replies. Which reasons may be answered at all is not here and never will be:
   * that is the schema's business. This only governs the wording of the two that are.
   */
  others_messages: z.object({
    out_of_scope: LocalizedMessagesSchema.extend({ id: Text(1200), en: Text(1200), zh: Text(1200) }).partial(),
    media_no_caption: LocalizedMessagesSchema.extend({ id: Text(1200), en: Text(1200), zh: Text(1200) }).partial(),
    // Variants, one paragraph each (VARIANT_SEPARATOR); the stored schema caps them at ten.
    unclear: LocalizedMessagesSchema.extend({ id: Text(6000), en: Text(6000), zh: Text(6000) }).partial(),
    unclear_handover: LocalizedMessagesSchema.extend({ id: Text(6000), en: Text(6000), zh: Text(6000) }).partial(),
    salutation: LocalizedMessagesSchema.extend({ id: Text(1200), en: Text(1200), zh: Text(1200) }).partial(),
  }).partial(),
  /**
   * The approved reply to a report of misconduct by an employee. The model writes the reply and
   * this goes out when its text fails the checks; the rules it follows are code, not this text.
   */
  misconduct_report: LocalizedMessagesSchema.extend({ id: Text(1200), en: Text(1200), zh: Text(1200) }).partial(),
  categories: z.record(CategorySchema, z.object({
    tone: Text(300),
    messages: LocalizedMessagesSchema.extend({ id: Text(1200), en: Text(1200), zh: Text(1200) }).partial(),
    facts: z.array(Text(300)).max(MAX_FACTS),
  }).partial()),
}).partial();

export const EditableFallbackSchema = z.object({
  others_auto_ack: z.boolean(),
}).partial();

/**
 * A product group as the form submits it. `applies_to_category` and `default_routing_key` are
 * absent by construction — they are the locked spine of product routing, so there is no request
 * body that can move them. `routing_key` is bounded to SALES_* by the same pattern the stored
 * schema enforces, which is what stops a Sales product desk from becoming an HR desk.
 */
export const EditableProductGroupSchema = z.object({
  code: z.string().trim().min(2).max(64).regex(PRODUCT_GROUP_CODE_PATTERN, 'kode grup harus HURUF_BESAR_SNAKE_CASE'),
  label: Text(120),
  description: Text(2000),
  examples: z.array(Text(600)).max(24).default([]),
  retrieval_terms: z.array(Text(120)).max(60).default([]),
  routing_key: z.string().trim().min(2).max(64).regex(PRODUCT_ROUTING_KEY_PATTERN, 'tujuan harus berupa kunci SALES_*'),
  active: z.boolean().default(true),
});

export const EditableProductRoutingSchema = z.object({
  enabled: z.boolean(),
  minimum_confidence: z.enum(PRODUCT_MINIMUM_CONFIDENCE_LEVELS),
  groups: z.array(EditableProductGroupSchema).max(200),
}).partial();

/**
 * The Sales intake, as a non-engineer may change it.
 *
 * Wording and pacing move; the shape does not. Field KEYS are absent by construction, so a form
 * cannot invent a checklist entry the summary and the extraction prompt know nothing about, and
 * it cannot drop `items` or `lead_time` — the two answers without which the forward is worth
 * no more than the raw message was.
 */
export const EditableIntakeFieldSchema = z.object({
  key: z.string().trim().min(2).max(40),
  label: Text(80),
  questions: LocalizedMessagesSchema.extend({ id: Text(400), en: Text(400), zh: Text(400) }).partial(),
});

export const EditableSalesIntakeSchema = z.object({
  enabled: z.boolean(),
  limits: z.object({
    max_ask_turns: z.number().int().min(1).max(MAX_INTAKE_ASK_TURNS),
    max_questions_per_message: z.number().int().min(1).max(4),
    min_questions_per_message: z.number().int().min(1).max(4),
    idle_handover_hours: z.number().min(0.25).max(48),
    max_intake_hours: z.number().min(1).max(72),
  }).partial(),
  scope_policy: Text(1200),
  fields: z.array(EditableIntakeFieldSchema).max(12),
  messages: z.object({
    opening: LocalizedMessagesSchema.extend({ id: Text(600), en: Text(600), zh: Text(600) }).partial(),
    follow_up: LocalizedMessagesSchema.extend({ id: Text(600), en: Text(600), zh: Text(600) }).partial(),
    handover: LocalizedMessagesSchema.extend({ id: Text(600), en: Text(600), zh: Text(600) }).partial(),
    handover_early: LocalizedMessagesSchema.extend({ id: Text(600), en: Text(600), zh: Text(600) }).partial(),
  }).partial(),
  /** Each category's checklist is replaced whole: its questions are added, removed and ordered here. */
  checklists: z.record(CategorySchema, CategoryChecklistSchema),
}).partial();

export const EditablePolicySchema = z.object({
  categories: EditableCategoriesSchema,
  routing: EditableRoutingSchema,
  response_policy: EditableResponsePolicySchema,
  fallback: EditableFallbackSchema,
  product_routing: EditableProductRoutingSchema,
  sales_intake: EditableSalesIntakeSchema,
}).partial();

export type EditablePolicyPatch = z.infer<typeof EditablePolicySchema>;

/** The same shape, fully populated — what the dashboard form binds to. */
export interface EditablePolicyView {
  categories: {
    business_domains: string[];
    business_contexts: string[];
    subject_precedence: string;
    direction_policy: string;
    purchase_policy: string;
    history_usage: string;
    confidence_policy: string;
    /** Every category, archived ones included, in the order they are shown. */
    definitions: Record<string, z.infer<typeof EditableCategoryDefinitionSchema> & { label: string; active: boolean; topics: Topic[] }>;
    discriminators: Array<z.infer<typeof EditableDiscriminatorSchema>>;
    others_reasons: Record<string, string>;
    flags: Record<string, string>;
    complaint_policy: string;
  };
  routing: {
    pic_category: Record<string, MessageCategory>;
    behaviour: Record<string, { auto_reply: boolean; include_pic_contact: boolean; forward: boolean; reply_mode: ReplyMode; confidential: boolean; resolvable: boolean }>;
    /** Whether a message nobody could place is asked for more detail. Shipped on in the rule files. */
    others_replies: { unclear: boolean };
    /** Whether a bare salutation ("halo", "selamat pagi") is answered. On unless switched off. */
    salutation_reply: boolean;
    /** Which OTHERS reasons are forwarded to the General PIC, every reason listed. */
    others_forwards: Record<string, boolean>;
  };
  response_policy: {
    limits: { max_sentences: number; max_characters: number; emoji: boolean };
    pic_contact_line: { id: string; en: string; zh: string };
    must_not_promise: string[];
    must_not_contain: string[];
    must_convey: string[];
    complaint_tone: string;
    others_messages: {
      out_of_scope: { id: string; en: string; zh: string };
      media_no_caption: { id: string; en: string; zh: string };
      /** Variants, separated by a blank line (VARIANT_SEPARATOR). */
      unclear: { id: string; en: string; zh: string };
      /** Variants, separated by a blank line (VARIANT_SEPARATOR). */
      unclear_handover: { id: string; en: string; zh: string };
      salutation: { id: string; en: string; zh: string };
    };
    /** Sent when the generated reply to a report of misconduct fails its checks. */
    misconduct_report: { id: string; en: string; zh: string };
    categories: Record<string, { tone: string; messages: { id: string; en: string; zh: string }; facts: string[] }>;
  };
  fallback: { others_auto_ack: boolean };
  /** Null when this version predates the document; the committed YAML runs instead. */
  sales_intake: {
    enabled: boolean;
    limits: { max_ask_turns: number; max_questions_per_message: number; min_questions_per_message: number; idle_handover_hours: number; max_intake_hours: number };
    scope_policy: string;
    fields: Array<{ key: string; label: string; scope: string; questions: { id: string; en: string; zh: string } }>;
    messages: Record<string, { id: string; en: string; zh: string }>;
    checklists: Record<string, z.infer<typeof CategoryChecklistSchema>>;
    /** Read-only: the wording a new checklist starts with. */
    checklist_messages: z.infer<typeof CategoryChecklistSchema>['messages'];
  } | null;
  product_routing: {
    enabled: boolean;
    minimum_confidence: 'high' | 'medium';
    /** Read-only in the form; shown so the editor can see where every fallback path ends. */
    default_routing_key: string;
    groups: Array<z.infer<typeof EditableProductGroupSchema>>;
  };
}

/** Projects a validated snapshot down to the fields the form owns. */
export function toEditableView(snapshot: RulePolicySnapshot): EditablePolicyView {
  const categories = snapshot.categories.categories;
  const response = snapshot.response_policy.response_policy;
  const list = policyCategories(snapshot.categories);
  return {
    categories: {
      business_domains: [...categories.business_domains],
      business_contexts: [...categories.business_contexts],
      subject_precedence: categories.subject_precedence,
      direction_policy: categories.direction_policy,
      purchase_policy: categories.purchase_policy,
      history_usage: categories.history_usage,
      confidence_policy: categories.confidence_policy,
      definitions: Object.fromEntries(list.map(({ code, label, active }) => {
        const definition = categories.definitions[code]!;
        return [code, {
          label,
          active,
          summary: definition.summary,
          includes: [...definition.includes],
          excludes: [...definition.excludes],
          examples: definition.examples.map((example) => ({ ...example })),
          topics: topicsOf(code, definition),
        }];
      })),
      discriminators: categories.discriminators.map((discriminator) => ({
        pair: [...discriminator.pair] as [MessageCategory, MessageCategory],
        test: discriminator.test,
        examples: discriminator.examples.map((example) => ({ ...example })),
      })),
      // Filled from the built-in wording when the stored policy predates these fields, so the
      // form shows what the classifier is actually being told rather than three empty boxes.
      others_reasons: { ...DEFAULT_OTHERS_REASON_HINTS, ...categories.others_reasons },
      flags: { ...DEFAULT_FLAG_HINTS, ...categories.flags },
      complaint_policy: categories.complaint_policy ?? DEFAULT_COMPLAINT_POLICY,
    },
    routing: {
      pic_category: Object.fromEntries(snapshot.routing.routing.rules.map((rule) => [rule.category, rule.forward.pic_category])),
      behaviour: Object.fromEntries(snapshot.routing.routing.rules.map((rule) => [rule.category, {
        auto_reply: rule.auto_reply,
        include_pic_contact: rule.include_pic_contact,
        forward: rule.forward.enabled,
        reply_mode: rule.reply_mode ?? 'ai',
        confidential: rule.confidential === true,
        resolvable: rule.resolvable === true,
      }])),
      // Defaults to off for a policy published before the reply existed, which is what those
      // versions did: the switch is new, the silence it replaced is not.
      others_replies: { unclear: snapshot.routing.routing.others_replies?.unclear === true },
      // On for a policy published before the switch existed: the reply ships enabled.
      salutation_reply: snapshot.routing.routing.salutation_reply !== false,
      // A policy published before the switches existed gets the shipped defaults, which is also
      // what the runtime does with it.
      others_forwards: { ...DEFAULT_OTHERS_FORWARDS, ...snapshot.routing.routing.others_forwards },
    },
    response_policy: {
      limits: { ...response.limits },
      pic_contact_line: { ...response.pic_contact_line },
      must_not_promise: [...response.must_not_promise],
      must_not_contain: [...response.must_not_contain],
      must_convey: [...response.must_convey],
      // Filled from the built-in wording when the stored document predates these fields, so the
      // form shows what the runtime will actually send rather than an empty box.
      complaint_tone: response.complaint_tone ?? DEFAULT_COMPLAINT_TONE,
      others_messages: {
        out_of_scope: { ...DEFAULT_OTHERS_MESSAGES.out_of_scope, ...response.others_messages?.out_of_scope },
        media_no_caption: { ...DEFAULT_OTHERS_MESSAGES.media_no_caption, ...response.others_messages?.media_no_caption },
        unclear: variantsForForm(response.others_messages?.unclear, DEFAULT_UNCLEAR_VARIANTS),
        unclear_handover: variantsForForm(response.others_messages?.unclear_handover, DEFAULT_UNCLEAR_HANDOVER_VARIANTS),
        salutation: { ...DEFAULT_OTHERS_MESSAGES.salutation, ...response.others_messages?.salutation },
      },
      misconduct_report: { ...DEFAULT_MISCONDUCT_REPORT_MESSAGES, ...response.misconduct_report },
      categories: Object.fromEntries(list.map(({ code }) => {
        const entry = response.categories[code]!;
        return [code, { tone: entry.tone, messages: { ...entry.messages }, facts: [...entry.facts ?? []] }];
      })),
    },
    fallback: { others_auto_ack: snapshot.fallback.fallback.others_auto_ack },
    sales_intake: snapshot.sales_intake ? {
      enabled: snapshot.sales_intake.sales_intake.enabled,
      limits: { ...snapshot.sales_intake.sales_intake.limits },
      scope_policy: snapshot.sales_intake.sales_intake.scope_policy,
      fields: snapshot.sales_intake.sales_intake.fields.map((field) => ({ ...field, questions: { ...field.questions } })),
      messages: Object.fromEntries(
        Object.entries(snapshot.sales_intake.sales_intake.messages).map(([key, value]) => [key, { ...value }]),
      ),
      checklists: structuredClone(snapshot.sales_intake.sales_intake.checklists ?? {}),
      checklist_messages: structuredClone(DEFAULT_CHECKLIST_MESSAGES),
    } : null,
    product_routing: {
      enabled: snapshot.product_routing.product_routing.enabled,
      minimum_confidence: snapshot.product_routing.product_routing.minimum_confidence,
      default_routing_key: snapshot.product_routing.product_routing.default_routing_key,
      groups: snapshot.product_routing.product_routing.groups.map((group) => ({
        ...group,
        examples: [...group.examples],
        retrieval_terms: [...group.retrieval_terms],
      })),
    },
  };
}

const sameTopics = (left: readonly Topic[], right: readonly Topic[]) => left.length === right.length
  && left.every((topic, index) => topic.code === right[index]!.code && topic.label === right[index]!.label && (topic.report_type ?? null) === (right[index]!.report_type ?? null));

/**
 * Copies the editable fields of `patch` onto a clone of `snapshot`, field by field. Anything the
 * caller sent that is not named here never reaches the clone.
 */
export function applyEditablePatch(snapshot: RulePolicySnapshot, patch: EditablePolicyPatch): RulePolicySnapshot {
  const next = structuredClone(snapshot) as RulePolicySnapshot;

  const categories = patch.categories;
  if (categories) {
    const target = next.categories.categories;
    if (categories.business_domains) target.business_domains = [...categories.business_domains];
    if (categories.business_contexts) target.business_contexts = [...categories.business_contexts];
    if (categories.subject_precedence !== undefined) target.subject_precedence = categories.subject_precedence;
    if (categories.direction_policy !== undefined) target.direction_policy = categories.direction_policy;
    if (categories.purchase_policy !== undefined) target.purchase_policy = categories.purchase_policy;
    if (categories.history_usage !== undefined) target.history_usage = categories.history_usage;
    if (categories.confidence_policy !== undefined) target.confidence_policy = categories.confidence_policy;
    for (const [category, definition] of Object.entries(categories.definitions ?? {})) {
      if (!definition) continue;
      const existing = target.definitions[category];
      if (!existing) addCategory(next, category);
      const shown = policyCategories(next.categories).find((entry) => entry.code === category);
      const label = definition.label ?? existing?.label;
      const active = definition.active ?? existing?.active;
      const topics = definition.topics ?? existing?.topics;
      target.definitions[category] = {
        // Written only when they say something: saving a policy that predates them changes nothing.
        ...(label && (existing?.label || !existing || label !== shown?.label) ? { label } : {}),
        ...(active !== undefined && (existing?.active !== undefined || active === false) ? { active } : {}),
        summary: definition.summary,
        includes: [...definition.includes],
        excludes: [...definition.excludes],
        examples: definition.examples.map((example) => ({ ...example })),
        ...(topics && (existing?.topics || !sameTopics(topics, topicsOf(category, existing))) ? { topics } : {}),
      };
    }
    if (categories.others_reasons) target.others_reasons = { ...target.others_reasons, ...categories.others_reasons };
    if (categories.flags) target.flags = { ...target.flags, ...categories.flags };
    if (categories.complaint_policy !== undefined) target.complaint_policy = categories.complaint_policy;
    if (categories.discriminators) {
      target.discriminators = categories.discriminators.map((discriminator) => ({
        pair: [...discriminator.pair] as [MessageCategory, MessageCategory],
        test: discriminator.test,
        examples: discriminator.examples.map((example) => ({ ...example })),
      }));
    }
  }

  // The team and the four switches move; the rule id and special_action are carried over.
  for (const [category, picCategory] of Object.entries(patch.routing?.pic_category ?? {})) {
    const rule = next.routing.routing.rules.find((candidate) => candidate.category === category);
    if (rule && picCategory) rule.forward.pic_category = picCategory;
  }
  for (const [category, behaviour] of Object.entries(patch.routing?.behaviour ?? {})) {
    const rule = next.routing.routing.rules.find((candidate) => candidate.category === category);
    if (!rule || !behaviour) continue;
    if (behaviour.auto_reply !== undefined) rule.auto_reply = behaviour.auto_reply;
    if (behaviour.include_pic_contact !== undefined) rule.include_pic_contact = behaviour.include_pic_contact;
    if (behaviour.forward !== undefined) rule.forward.enabled = behaviour.forward;
    if (behaviour.reply_mode !== undefined && behaviour.reply_mode !== (rule.reply_mode ?? 'ai')) rule.reply_mode = behaviour.reply_mode;
    // Written only when it changes, so saving an untouched form leaves the document as it was.
    for (const key of ['confidential', 'resolvable'] as const) {
      const value = behaviour[key];
      if (value !== undefined && value !== (rule[key] ?? false)) rule[key] = value;
    }
  }
  if (patch.routing?.others_replies?.unclear !== undefined) {
    // Written one key at a time: the other five belong to the stored schema, and a patch that
    // replaced the whole block could switch on a reason the schema then refuses at publish.
    next.routing.routing.others_replies = {
      ...next.routing.routing.others_replies,
      unclear: patch.routing.others_replies.unclear,
    };
  }
  if (patch.routing?.salutation_reply !== undefined) next.routing.routing.salutation_reply = patch.routing.salutation_reply;
  if (patch.routing?.others_forwards) {
    // Written out in full from the defaults: a policy that never had the block must not be left
    // with only the one reason someone touched, and media_no_caption is never taken from a patch.
    next.routing.routing.others_forwards = {
      ...DEFAULT_OTHERS_FORWARDS,
      ...next.routing.routing.others_forwards,
      ...patch.routing.others_forwards,
      media_no_caption: true,
    };
  }

  const response = patch.response_policy;
  if (response) {
    const target = next.response_policy.response_policy;
    if (response.limits) target.limits = { ...target.limits, ...response.limits };
    if (response.pic_contact_line) target.pic_contact_line = { ...target.pic_contact_line, ...response.pic_contact_line };
    if (response.complaint_tone !== undefined) target.complaint_tone = response.complaint_tone;
    // Replaced wholesale rather than merged: removing a ban the operator added has to be possible,
    // and the stored schema is what keeps the core four from going with it. An empty list is a
    // no-op, not a wipe — the whitelist already refuses one, and a body that skirted it should not
    // be able to hand the model a prompt with no rules in it at all.
    if (response.must_not_promise?.length) target.must_not_promise = [...response.must_not_promise];
    if (response.must_not_contain?.length) target.must_not_contain = [...response.must_not_contain];
    if (response.must_convey?.length) target.must_convey = [...response.must_convey];
    if (response.others_messages) {
      // Merged over the built-in wording, never replacing the block: a form that submits only the
      // Indonesian decline must not blank the English and Chinese ones.
      target.others_messages = {
        out_of_scope: {
          ...DEFAULT_OTHERS_MESSAGES.out_of_scope, ...target.others_messages?.out_of_scope, ...response.others_messages.out_of_scope,
        },
        media_no_caption: {
          ...DEFAULT_OTHERS_MESSAGES.media_no_caption, ...target.others_messages?.media_no_caption, ...response.others_messages.media_no_caption,
        },
        // Stored as lists of variants; a box left out keeps what was there.
        unclear: mergeVariants(target.others_messages?.unclear, response.others_messages.unclear, DEFAULT_UNCLEAR_VARIANTS),
        unclear_handover: mergeVariants(
          target.others_messages?.unclear_handover, response.others_messages.unclear_handover, DEFAULT_UNCLEAR_HANDOVER_VARIANTS,
        ),
        salutation: {
          ...DEFAULT_OTHERS_MESSAGES.salutation, ...target.others_messages?.salutation, ...response.others_messages.salutation,
        },
      };
    }
    if (response.misconduct_report) {
      // Over the shipped wording, like the OTHERS replies: one language submitted keeps the others.
      target.misconduct_report = { ...DEFAULT_MISCONDUCT_REPORT_MESSAGES, ...target.misconduct_report, ...response.misconduct_report };
    }
    for (const [category, entry] of Object.entries(response.categories ?? {})) {
      const existing = target.categories[category];
      if (!existing || !entry) continue;
      target.categories[category] = {
        tone: entry.tone ?? existing.tone,
        messages: { ...existing.messages, ...entry.messages },
        // Written only when there is or was one, so saving an untouched form changes nothing.
        ...(entry.facts?.length ? { facts: [...entry.facts] } : existing.facts && !entry.facts ? { facts: existing.facts } : {}),
      };
    }
  }

  if (patch.fallback?.others_auto_ack !== undefined) {
    next.fallback.fallback.others_auto_ack = patch.fallback.others_auto_ack;
  }

  const intake = patch.sales_intake;
  if (intake && next.sales_intake) {
    const target = next.sales_intake.sales_intake;
    if (intake.enabled !== undefined) target.enabled = intake.enabled;
    if (intake.limits) target.limits = { ...target.limits, ...intake.limits };
    if (intake.scope_policy !== undefined) target.scope_policy = intake.scope_policy;
    // Written only when there is one, so saving a policy without any leaves the document as it was.
    if (intake.checklists && (target.checklists || Object.keys(intake.checklists).length)) {
      target.checklists = { ...target.checklists, ...structuredClone(intake.checklists) };
    }
    for (const [key, value] of Object.entries(intake.messages ?? {})) {
      const existing = target.messages[key as keyof typeof target.messages];
      if (existing && value) target.messages[key as keyof typeof target.messages] = { ...existing, ...value };
    }
    // Matched by key, never appended: a checklist entry the extraction prompt does not know
    // about would be asked for and then quietly discarded.
    for (const field of intake.fields ?? []) {
      const existing = target.fields.find((candidate) => candidate.key === field.key);
      if (!existing) continue;
      existing.label = field.label;
      existing.questions = { ...existing.questions, ...field.questions };
    }
  }

  const products = patch.product_routing;
  if (products) {
    const target = next.product_routing.product_routing;
    if (products.enabled !== undefined) target.enabled = products.enabled;
    if (products.minimum_confidence !== undefined) target.minimum_confidence = products.minimum_confidence;
    if (products.groups) target.groups = mergeProductGroups(target.groups, products.groups);
    // applies_to_category and default_routing_key are never read from the patch: the spine of
    // product routing is not something the form can reach.
  }

  for (const code of patch.categories?.remove ?? []) removeCategory(next, code);
  return next;
}

/**
 * Gives a new code everything the other documents need for it, so that a category can never exist
 * in one and not another. It starts silent and forwards to its own team.
 */
function addCategory(snapshot: RulePolicySnapshot, code: string): void {
  // Before OTHERS, which stays last: it is what the classifier falls back to.
  const listed = snapshot.categories.categories.output.category;
  const others = listed.indexOf('OTHERS');
  listed.splice(others < 0 ? listed.length : others, 0, code);
  const rules = snapshot.routing.routing.rules;
  const othersRule = rules.findIndex((rule) => rule.category === 'OTHERS');
  rules.splice(othersRule < 0 ? rules.length : othersRule, 0, {
    id: `category-${code.toLowerCase().replaceAll('_', '-')}`,
    category: code,
    auto_reply: false,
    include_pic_contact: false,
    forward: { enabled: true, pic_category: code },
    special_action: null,
  });
  snapshot.response_policy.response_policy.categories[code] = {
    tone: NEW_CATEGORY_REPLY.tone, messages: { ...NEW_CATEGORY_REPLY.messages },
  };
}

/** Takes a category that was never published back out, with everything that names it. */
function removeCategory(snapshot: RulePolicySnapshot, code: string): void {
  if (isBuiltInCategory(code)) return;
  const categories = snapshot.categories.categories;
  categories.output.category = categories.output.category.filter((entry) => entry !== code);
  delete categories.definitions[code];
  categories.discriminators = categories.discriminators.filter((entry) => !entry.pair.includes(code));
  const routing = snapshot.routing.routing;
  routing.rules = routing.rules.filter((rule) => rule.category !== code);
  for (const rule of routing.rules) {
    if (rule.forward.pic_category === code) rule.forward.pic_category = rule.category;
  }
  delete snapshot.response_policy.response_policy.categories[code];
  delete snapshot.sales_intake?.sales_intake.checklists?.[code];
}

/**
 * Merges submitted groups over the stored ones, by code.
 *
 * Two properties come out of doing it this way rather than replacing the array wholesale:
 *
 *  - a code is immutable. Editing a group edits the row that already carries that code; there is
 *    no operation that renames one, so a code that appears in an old policy version, in a
 *    `message_categorizations` row, or in a saved report always means the same product.
 *
 *  - deleting is archiving. A group the form stopped sending is kept and forced inactive rather
 *    than dropped, so a message classified into it a second earlier still resolves — to
 *    `group_inactive`, and therefore to the general Sales desk, which is exactly the safe answer.
 *    Nothing dangles.
 */
function mergeProductGroups(
  existing: RulePolicySnapshot['product_routing']['product_routing']['groups'],
  submitted: Array<z.infer<typeof EditableProductGroupSchema>>,
): RulePolicySnapshot['product_routing']['product_routing']['groups'] {
  const submittedByCode = new Map(submitted.map((group) => [group.code, group]));
  const merged = existing.map((group) => {
    const update = submittedByCode.get(group.code);
    submittedByCode.delete(group.code);
    if (!update) return { ...group, active: false };
    return {
      ...update,
      code: group.code,
      examples: [...update.examples],
      retrieval_terms: [...update.retrieval_terms],
    };
  });
  // Whatever is left is genuinely new.
  for (const group of submittedByCode.values()) {
    merged.push({ ...group, examples: [...group.examples], retrieval_terms: [...group.retrieval_terms] });
  }
  return merged;
}

/**
 * What the dashboard shows as locked, in the words a non-engineer needs. These strings are
 * documentation of the schema, not the enforcement — the enforcement is rule-policy.schema.ts.
 */
export const LOCKED_INVARIANTS: Array<{ id: string; scope: string; label_id: string; label_en: string }> = [
  {
    id: 'always_forward',
    scope: 'routing',
    label_id: 'SALES, HR, dan OTHERS selalu diteruskan ke PIC, kecuali pesan Lain-lain yang alasannya dimatikan di Penerusan Lain-lain. Kategori lain bisa dimatikan penerusannya. Tidak ada pesan yang dibuang: yang tidak diteruskan tetap tersimpan dan bisa diteruskan manual dari dashboard, dan pesan dengan label peringatan, komplain, atau lampiran tetap diteruskan.',
    label_en: 'SALES, HR and OTHERS always forward to a PIC, except OTHERS reasons switched off under OTHERS forwarding. Other categories can have forwarding switched off. No message is ever dropped: one that is not forwarded is kept and can be resent from the dashboard, and a message with a warning label, a complaint or an attachment is still forwarded.',
  },
  {
    id: 'others_forward_overrides',
    scope: 'routing',
    label_id: 'Pesan Lain-lain tetap diteruskan apa pun sakelarnya bila membawa label peringatan, komplain, atau lampiran, bila AI sebenarnya menebak kategori bisnis tetapi ragu, atau bila klasifikasi gagal karena gangguan sistem.',
    label_en: 'An OTHERS message is forwarded whatever the switches say when it carries a warning label, a complaint or an attachment, when the classifier guessed a business category but was unsure, or when classification failed.',
  },
  {
    id: 'auto_reply_matrix',
    scope: 'routing',
    label_id: 'SALES selalu membalas otomatis karena pertanyaan kebutuhan dikirim lewat balasan itu. Kontak PIC hanya bisa disertakan bila kategori membalas dan meneruskan. Balasan untuk pihak luar yang menanyakan karyawan dan untuk laporan pelanggaran tidak pernah memuat kontak PIC.',
    label_en: 'SALES always auto-replies, because the intake asks its questions that way. The PIC contact can only be included when a category both replies and forwards. The replies to an outsider asking about an employee and to a report of misconduct never carry one.',
  },
  {
    id: 'core_categories',
    scope: 'categories',
    label_id: 'SALES, HR, dan OTHERS tidak bisa diarsipkan karena sistem bergantung padanya. Kode kategori permanen; kategori yang pernah dipublikasikan hanya bisa diarsipkan, bukan dihapus.',
    label_en: 'SALES, HR and OTHERS cannot be archived, because the system depends on them. A category code is permanent; once published a category can be archived but not deleted.',
  },
  {
    id: 'others_no_auto_reply',
    scope: 'routing',
    label_id: 'OTHERS tidak pernah membalas otomatis dan tidak pernah mengirim kontak PIC lewat routing.',
    label_en: 'OTHERS never auto-replies and never sends a PIC contact through routing.',
  },
  {
    id: 'others_silent_reasons',
    scope: 'routing',
    label_id: `Pesan berkategori Lain-lain dengan alasan ${SILENT_OTHERS_REASONS.join(', ')} tidak pernah dibalas. Membalas spam justru menandakan nomor ini aktif.`,
    label_en: `An OTHERS message filed as ${SILENT_OTHERS_REASONS.join(', ')} is never answered. Replying to spam confirms the number is live.`,
  },
  {
    id: 'decline_needs_certainty',
    scope: 'routing',
    label_id: 'Penolakan hanya dikirim bila AI sangat yakin. Bila ragu, pesan diteruskan tanpa balasan — calon pembeli yang salah ditolak tidak pernah kembali.',
    label_en: 'A decline is sent only at high confidence. When unsure the message is forwarded in silence, because a wrongly declined buyer never comes back.',
  },
  {
    id: 'employee_privacy',
    scope: 'routing',
    label_id: 'Pihak luar yang menanyakan karyawan tertentu hanya dibalas dengan teks baku apa adanya (bukan tulisan AI) dan tidak diberi nomor PIC. Pesannya tetap diteruskan ke HR. Bila pesan yang sama juga melaporkan pelanggaran, aturan laporan pelanggaran yang berlaku.',
    label_en: 'An outsider asking about a named employee is answered only with the approved wording as written (never generated) and receives no PIC number. HR still receives the message. When the same message also reports misconduct, the misconduct rule applies instead.',
  },
  {
    id: 'misconduct_report',
    scope: 'routing',
    label_id: 'Laporan pelanggaran oleh karyawan (label misconduct_report) dibagi menurut jenisnya, apa pun kategori dari AI. Ketenagakerjaan, K3, serta etika dan perilaku masuk HR: ke PIC pelanggaran (HR_MISCONDUCT), lalu PIC HR, lalu rantai fallback biasa. Fraud, korupsi, kickback, kebocoran data, dan laporan yang jenisnya belum jelas masuk Internal Audit (INTERNAL_AUDIT) dan hanya diteruskan ke PIC-nya; bila kosong muncul peringatan, tidak dialihkan ke HR atau PIC umum. Selama kategori INTERNAL_AUDIT belum aktif, semua laporan masuk HR. Pesan susulan di percakapan itu ikut ke PIC yang sama, kecuali laporan fraud atau kebocoran data di percakapan HR: itu masuk Internal Audit. Email forward diberi penanda [Laporan pelanggaran – rahasia] dan tidak membawa CC/BCC dari Settings. Balasan ditulis AI mengikuti teks baku dari user: terima kasih, laporan diterima dan akan ditangani, dan tim terkait akan menghubungi pelapor; boleh satu kalimat singkat kepedulian tanpa berlebihan, tanpa meminta tambahan data atau bertanya, tanpa kontak PIC, tanpa nama orang yang dilaporkan, tanpa penilaian, janji sanksi, atau waktu; bila gagal pemeriksaan, teks baku laporan pelanggaran yang dikirim.',
    label_en: 'A report of misconduct by an employee (label misconduct_report) is split by its kind, whatever category the AI chose. Employment, safety, and ethics and conduct go to HR: to the misconduct PIC (HR_MISCONDUCT), then the HR PIC, then the usual fallback chain. Fraud, corruption, kickbacks, leaked data and a report whose kind is not clear go to Internal Audit (INTERNAL_AUDIT) and only to its PIC; with nobody there an alert is raised, and it is not passed to HR or the General PIC. While the INTERNAL_AUDIT category is not active, every report goes to HR. Follow-ups in that conversation reach the same PIC, except fraud or leaked data reported in a conversation HR holds: that goes to Internal Audit. The forward email is marked [Laporan pelanggaran – rahasia] and carries no CC/BCC copies from Settings. The reply is written by the AI and follows the approved wording from the user: thanks, the report is received and will be handled, and the relevant team will contact the sender. It may add one short line of concern, never overdone; it asks for no more information and asks no question, and carries no PIC contact, no name of the person reported, no verdict, no promised sanction and no time; when it fails the checks, the approved misconduct reply is sent instead.',
  },
  {
    id: 'always_forbidden',
    scope: 'response_policy',
    label_id: 'Balasan tidak pernah boleh: menawarkan refund, mengaku salah, membenarkan kekeliruan invoice, menyebut tanggal tindak lanjut, menyatakan minat atas penawaran vendor, membocorkan data orang yang disebut, atau meminta pengirim mengulang pesannya.',
    label_en: 'A reply may never offer a refund, admit fault, confirm an invoice error, name a follow-up date, signal interest in a vendor offer, reveal anything about a named person, or ask the sender to resend their message.',
  },
  {
    id: 'intake_always_forwards',
    scope: 'sales_intake',
    label_id: 'Setiap pengumpulan kebutuhan Sales pasti berakhir dengan pesan diteruskan ke PIC — baik ketika datanya lengkap, pembeli berhenti membalas, maupun batas waktu tercapai.',
    label_en: 'Every Sales intake ends with the enquiry on a PIC\'s phone — whether it completed, the buyer went quiet, or it timed out.',
  },
  {
    id: 'intake_asks_from_policy',
    scope: 'sales_intake',
    label_id: 'AI hanya menanyakan hal yang ada di daftar pertanyaan, dengan kalimatnya sendiri. Kalau kalimatnya tidak lolos pemeriksaan, teks aslinya yang dikirim.',
    label_en: 'The AI only asks what is on the list of questions, in its own words. A sentence that fails the checks is replaced by the text as written.',
  },
  {
    id: 'intake_turn_ceiling',
    scope: 'sales_intake',
    label_id: 'Paling banyak empat kali bertanya. Lebih dari itu pembeli merasa mengisi formulir, jadi batasnya tidak bisa dinaikkan lagi.',
    label_en: 'At most four rounds of questions. Beyond that a buyer is filling in a form, so the ceiling cannot be raised.',
  },
  {
    id: 'intake_never_questions_a_complaint',
    scope: 'sales_intake',
    label_id: 'Komplain dan pesan berlabel peringatan tidak pernah ditanyai. Pesannya dibalas dengan nada empati lalu langsung diteruskan, beserta jawaban yang sempat terkumpul.',
    label_en: 'A complaint or a flagged message is never questioned. It gets the empathetic reply and goes straight to a PIC, with whatever was already collected.',
  },
  {
    id: 'fallback_shape',
    scope: 'fallback',
    label_id: 'Semua cabang fallback tetap OTHERS, ditandai perlu tinjauan manual, tanpa balasan otomatis, tetap diteruskan.',
    label_en: 'Every fallback branch stays OTHERS, needs_manual_review=true, auto_reply=false, forward=true.',
  },
  {
    id: 'pic_contact_placeholders',
    scope: 'response_policy',
    label_id: 'Baris kontak PIC wajib memuat {name} dan {number}; nomor diisi sistem, bukan ditulis AI.',
    label_en: 'The PIC contact line must keep both {name} and {number}; the system fills them in, the model never writes a number.',
  },
  {
    id: 'job_career_link',
    scope: 'response_policy',
    label_id: `Balasan JOB wajib memuat ${CAREER_LINK_PLACEHOLDER} dalam ketiga bahasa. Tautannya sendiri diatur di Pengaturan → Tautan karier dan diisi sistem saat balasan dikirim.`,
    label_en: `Every JOB reply must contain ${CAREER_LINK_PLACEHOLDER} in all three languages. The link itself is set under Settings → Career link and filled in by the system when the reply is sent.`,
  },
  {
    id: 'must_not_promise',
    scope: 'response_policy',
    label_id: `Balasan otomatis tidak boleh menjanjikan: ${CORE_MUST_NOT_PROMISE.join(', ')}.`,
    label_en: `An auto-reply may never promise: ${CORE_MUST_NOT_PROMISE.join(', ')}.`,
  },
  {
    id: 'pic_sequential',
    scope: 'pic',
    label_id: 'PIC dipilih berurutan menurut prioritas — satu tujuan per pesan, tidak pernah broadcast.',
    label_en: 'A PIC is chosen sequentially by priority — one destination per message, never a broadcast.',
  },
  {
    id: 'pic_separate',
    scope: 'pic',
    label_id: 'Daftar kontak PIC dikelola di menu Settings, bukan di editor kebijakan ini.',
    label_en: 'PIC contacts are managed under Settings, not in this policy editor.',
  },
  {
    id: 'product_only_sales',
    scope: 'product_routing',
    label_id: 'Rute produk hanya mempersempit kategori SALES. Kategori lain tidak terpengaruh sama sekali.',
    label_en: 'Product routing narrows the SALES category only. No other category is affected.',
  },
  {
    id: 'product_within_sales',
    scope: 'product_routing',
    label_id: `Tujuan grup produk selalu berupa kunci ${GENERAL_SALES_ROUTING_KEY}_*, jadi pesan tidak pernah bisa keluar dari tim Sales.`,
    label_en: `A product group always targets a ${GENERAL_SALES_ROUTING_KEY}_* key, so a message can never leave the Sales team.`,
  },
  {
    id: 'product_general_fallback',
    scope: 'product_routing',
    label_id: 'Produk tidak dikenali, ragu-ragu, diarsipkan, atau belum ada PIC-nya → otomatis ke tim Sales umum. Tidak ada pesan yang menggantung.',
    label_en: 'An unrecognised, uncertain, archived, or unstaffed product falls back to the general Sales desk. No message is ever left hanging.',
  },
  {
    id: 'product_confidence_floor',
    scope: 'product_routing',
    label_id: `Ambang keyakinan minimum hanya bisa diisi ${PRODUCT_MINIMUM_CONFIDENCE_LEVELS.join(' atau ')}. Tebakan berkeyakinan rendah tidak pernah dipakai untuk memilih tim produk.`,
    label_en: `The confidence floor accepts only ${PRODUCT_MINIMUM_CONFIDENCE_LEVELS.join(' or ')}. A low-confidence guess never selects a product desk.`,
  },
  {
    id: 'product_code_immutable',
    scope: 'product_routing',
    label_id: 'Kode grup produk permanen. Grup yang dihapus dari daftar akan diarsipkan, bukan dihilangkan, agar riwayat tetap terbaca.',
    label_en: 'A product group code is permanent. Removing a group archives it rather than deleting it, so history stays readable.',
  },
  {
    id: 'product_no_llm_number',
    scope: 'product_routing',
    label_id: 'AI hanya memilih kode grup produk. Nomor WhatsApp tidak pernah masuk ke prompt dan tidak pernah dihasilkan AI.',
    label_en: 'The AI only ever picks a product group code. A WhatsApp number never enters the prompt and is never produced by a model.',
  },
  {
    id: 'product_rag_reference_only',
    scope: 'product_routing',
    label_id: 'Dokumen katalog produk dipakai sebagai bahan rujukan, bukan perintah. Isinya tidak bisa menambah grup atau mengubah tujuan rute.',
    label_en: 'Product catalogue documents are reference material, not instruction. Their contents cannot add a group or change a routing target.',
  },
];
