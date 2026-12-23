import { z } from 'zod';
import { AGENT_CAPABILITIES, DELIVERY_KINDS, FORWARD_STATUSES, CATEGORY_CODE_PATTERN, MESSAGE_FLAGS, REPORT_TYPES, NEXT_ACTIONS, OTHERS_REASONS, PRODUCT_CONFIDENCE_LEVELS, PRODUCT_GROUP_CODE_PATTERN, ROUTING_KEY_PATTERN, RULE_ACTIONS, RULE_OPERATORS, RULE_PHASES } from './constants';

export const ClassificationSchema = z.object({
  skip: z.boolean(),
  business_relevance: z.enum(['in_scope', 'out_of_scope', 'no_context']).optional(),
  detected_subject: z.string().max(100).nullable().optional(),
  skip_reason: z.enum([
    'unsupported_business_domain', 'insufficient_business_context',
    'automated_or_broadcast', 'explicit_system_skip',
  ]).nullable().optional(),
  message_type: z.enum(['inquiry', 'complaint', 'supplier_promotion', 'hr', 'employee_third_party', 'out_of_scope', 'other']).nullable(),
  language: z.enum(['en', 'id', 'zh', 'other']).nullable(),
  confidence: z.enum(['high', 'medium', 'low']).nullable(),
  signals: z.array(z.enum([
    'explicit_human_request', 'legal_threat', 'monetary_claim', 'repeated_complaint',
    'strong_frustration', 'unsupported_language', 'high_value_account',
    'insufficient_knowledge', 'automated_message', 'broadcast_message',
  ])),
  summary: z.string().max(1000),
}).superRefine((value, ctx) => {
  if (!value.skip && (!value.message_type || !value.language || !value.confidence)) {
    ctx.addIssue({ code: 'custom', message: 'classification fields are required when skip=false' });
  }
  if (value.message_type === 'out_of_scope' && !value.skip) {
    ctx.addIssue({ code: 'custom', path: ['skip'], message: 'out_of_scope classification requires skip=true' });
  }
  if (value.business_relevance === 'out_of_scope' && (!value.skip || value.message_type !== 'out_of_scope')) {
    ctx.addIssue({ code: 'custom', path: ['business_relevance'], message: 'out_of_scope relevance requires skip=true and message_type=out_of_scope' });
  }
  if (value.business_relevance === 'no_context' && (!value.skip || value.message_type !== 'other')) {
    ctx.addIssue({ code: 'custom', path: ['business_relevance'], message: 'no_context relevance requires skip=true and message_type=other' });
  }
});

export const ConversationStateSchema = z.object({
  current_intent: z.string().nullable().default(null),
  previous_intent: z.string().nullable().default(null),
  current_topic: z.string().nullable().default(null),
  previous_topic: z.string().nullable().default(null),
  awaiting_field: z.string().nullable().default(null),
  entities: z.record(z.string()).default({}),
  collected_fields: z.record(z.string()).default({}),
  active_workflow: z.string().nullable().default(null),
  required_fields: z.array(z.string()).default([]),
  missing_required_fields: z.array(z.string()).default([]),
  active_object: z.object({ type: z.string(), id: z.string() }).nullable().default(null),
  customer_context: z.record(z.unknown()).default({}),
  reply_language: z.enum(['en', 'id', 'zh']).nullable().default(null),
  sentiment: z.enum(['positive', 'neutral', 'negative', 'angry']).default('neutral'),
  urgency: z.enum(['low', 'normal', 'high']).default('normal'),
  response_length: z.enum(['short', 'medium', 'detailed']).default('short'),
  last_assistant_question: z.string().nullable().default(null),
  routing_destination: z.string().nullable().default(null),
  handoff_state: z.enum(['none', 'pending', 'active']).default('none'),
  turn_count: z.number().int().nonnegative().default(0),
  updated_at: z.string().datetime({ offset: true }).nullable().default(null),
});

export const AgentCapabilitySchema = z.enum(AGENT_CAPABILITIES);
export const NextActionSchema = z.enum(NEXT_ACTIONS);

export const PolicyDecisionSchema = z.object({
  agent_role: z.object({
    type: z.literal('customer_service_sales'),
    objective: z.literal('support_sales_conversations_and_collect_required_customer_data'),
    sales_enabled: z.literal(true),
  }),
  active_workflow: z.string().nullable(),
  required_fields: z.array(z.string()),
  missing_required_fields: z.array(z.string()),
  next_action: NextActionSchema,
  target_field: z.string().nullable(),
  target_field_prompt: z.string().nullable(),
  destination: z.string().nullable(),
  allowed_actions: z.array(AgentCapabilitySchema),
  prohibited_actions: z.array(AgentCapabilitySchema),
  policy_hits: z.array(z.string()),
  knowledge_allowed: z.boolean(),
});

export const ConversationAnalysisSchema = z.object({
  classification: ClassificationSchema,
  intent: z.string().min(1).max(100),
  topic: z.string().min(1).max(100),
  awaiting_field: z.string().max(100).nullable(),
  entities: z.record(z.string()).default({}),
  active_object: z.object({ type: z.string().max(50), id: z.string().max(200) }).nullable(),
  sentiment: z.enum(['positive', 'neutral', 'negative', 'angry']),
  urgency: z.enum(['low', 'normal', 'high']),
  response_length: z.enum(['short', 'medium', 'detailed']),
  conversation_summary: z.string().max(2000),
});

/**
 * The message types this service takes in. A sticker carries nothing to read and is filed as a
 * greeting. Anything else WhatsApp can send (reaction, contacts, interactive...) is acknowledged
 * and dropped by the webhook mapper rather than rejected, so the gateway does not retry it.
 */
export const INCOMING_MESSAGE_TYPES = ['text', 'image', 'document', 'audio', 'video', 'location', 'sticker'] as const;

export const IncomingMessageSchema = z.object({
  channel: z.string().min(1),
  session_id: z.string().min(1),
  external_message_id: z.string().min(1),
  sender: z.object({ id: z.string().min(1), name: z.string().optional() }),
  message: z.object({
    type: z.enum(INCOMING_MESSAGE_TYPES),
    text: z.string().optional(),
    media_url: z.string().url().optional(),
    mime_type: z.string().optional(),
    /** The sender's own file name, when WhatsApp passed one on (documents). Feeds has_cv. */
    filename: z.string().optional(),
    /** The gateway's word on the file: `ok` means it stored a copy at `media_url`. */
    media_status: z.string().optional(),
  }),
  timestamp: z.string().datetime({ offset: true }),
});

/** Public messaging API webhook contract for a newly received WhatsApp message. */
export const PublicWaMessageReceivedEventSchema = z.object({
  event_type: z.literal('message.received'),
  event_id: z.string().min(1),
  timestamp: z.string().datetime({ offset: true }),
  data: z.object({
    message_id: z.string().min(1),
    customer_id: z.string().min(1),
    customer_phone: z.string().min(1),
    direction: z.literal('inbound'),
    message_type: z.enum(INCOMING_MESSAGE_TYPES),
    content: z.string().nullable().optional(),
    /**
     * Where the gateway stored the file. Any string passes here, so an odd value never fails the
     * delivery (and gets it retried for ever); the mapper keeps it only when it is an https URL.
     */
    media_url: z.string().nullable().optional(),
    /** `ok` when the gateway fetched the file from WhatsApp; anything else means it has none. */
    media_status: z.string().nullable().optional(),
    channel: z.literal('whatsapp'),
    phone_number_id: z.string().min(1),
    business_phone: z.string().min(1),
    /** The WhatsApp Cloud API message as received. Its shape is not guaranteed; read defensively. */
    raw: z.unknown().optional(),
  }),
}).superRefine((value, ctx) => {
  if (value.data.message_type === 'text' && !value.data.content) {
    ctx.addIssue({ code: 'custom', path: ['data', 'content'], message: 'content is required for text messages' });
  }
});

const WaGatewayEventBaseSchema = z.object({
  sessionId: z.string().min(1),
  timestamp: z.string().datetime({ offset: true }),
});

export const WaGatewayMessageEventSchema = WaGatewayEventBaseSchema.extend({
  event: z.literal('message'),
  messageId: z.string().min(1),
  from: z.string().min(1),
  type: z.enum(['text', 'image', 'document', 'audio', 'video', 'location']),
  body: z.string().nullable().optional(),
  mediaUrl: z.string().url().nullable().optional(),
  /** Attachment MIME type. Needed downstream to tell a CV from any other document. */
  mimeType: z.string().nullable().optional(),
}).superRefine((value, ctx) => {
  if (value.type === 'text' && !value.body) {
    ctx.addIssue({ code: 'custom', path: ['body'], message: 'body is required for text messages' });
  }
});

export const WaGatewayMessageAckEventSchema = WaGatewayEventBaseSchema.extend({
  event: z.literal('message.ack'),
  messageId: z.string().min(1),
  status: z.enum(['failed', 'sent', 'delivered', 'read']),
});

export const WaGatewayConnectionUpdateEventSchema = WaGatewayEventBaseSchema.extend({
  event: z.literal('connection.update'),
  status: z.enum(['connecting', 'qr_required', 'open', 'close', 'logged_out']),
});

export const WaGatewayWebhookEventSchema = z.union([
  WaGatewayMessageEventSchema,
  WaGatewayMessageAckEventSchema,
  WaGatewayConnectionUpdateEventSchema,
]);

export const RuleOperatorSchema = z.enum(RULE_OPERATORS);
export const RuleActionTypeSchema = z.enum(RULE_ACTIONS);
export const RulePhaseSchema = z.enum(RULE_PHASES);

export const RuleConditionSchema: z.ZodType<RuleCondition> = z.lazy(() => z.object({
  field: z.string().min(1).optional(),
  operator: RuleOperatorSchema.optional(),
  value: z.unknown().optional(),
  logical_operator: z.enum(['AND', 'OR']).optional(),
  conditions: z.array(RuleConditionSchema).min(1).optional(),
}).superRefine((condition, ctx) => {
  const leaf = Boolean(condition.field && condition.operator);
  const group = Boolean(condition.logical_operator && condition.conditions?.length);
  if (leaf === group) ctx.addIssue({ code: 'custom', message: 'condition must be exactly one leaf or group' });
}));

export interface RuleCondition {
  field?: string;
  operator?: z.infer<typeof RuleOperatorSchema>;
  value?: unknown;
  logical_operator?: 'AND' | 'OR';
  conditions?: RuleCondition[];
}

export const RuleActionSchema = z.object({
  type: RuleActionTypeSchema,
  payload: z.record(z.unknown()).default({}),
});

export const RuleYamlSchema = z.object({
  id: z.string().min(1),
  code: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  type: z.enum(['EXECUTABLE', 'ROUTING', 'HANDOFF', 'RETRIEVAL', 'VALIDATION']).default('EXECUTABLE'),
  scope: z.object({ type: z.enum(['GLOBAL', 'CHANNEL', 'DEPARTMENT', 'CHATBOT', 'SCENARIO']), value: z.string().optional() }).default({ type: 'GLOBAL' }),
  phase: RulePhaseSchema.default('POST_CLASSIFICATION'),
  priority: z.number().int().default(0),
  stop_on_match: z.boolean().default(false),
  conditions: z.array(RuleConditionSchema).min(1),
  actions: z.array(RuleActionSchema).min(1),
  enabled: z.boolean().default(true),
  version: z.string().default('1.0'),
});

export const RuleContextSchema = z.object({
  channel: z.string().default('whatsapp'),
  chatbot_id: z.string().default('INTEGRA_DEFAULT'),
  department: z.string().nullable().optional(),
  skip: z.boolean().optional(),
  business_relevance: z.enum(['in_scope', 'out_of_scope', 'no_context']).optional(),
  detected_subject: z.string().nullable().optional(),
  skip_reason: z.string().nullable().optional(),
  message_type: z.string().nullable().optional(),
  language: z.string().nullable().optional(),
  confidence: z.string().nullable().optional(),
  signals: z.array(z.string()).default([]),
  conversation: z.object({ status: z.string(), handoff_status: z.boolean().default(false) }).default({ status: 'AI_ACTIVE', handoff_status: false }),
  chatbot: z.object({ auto_reply_enabled: z.boolean().default(true), rag_enabled: z.boolean().default(true) }).default({ auto_reply_enabled: true, rag_enabled: true }),
  rag: z.object({ enabled: z.boolean().default(true), has_relevant_knowledge: z.boolean().nullable().default(null) }).default({ enabled: true, has_relevant_knowledge: null }),
}).passthrough();

export const PlaygroundRequestSchema = z.object({
  message: z.string().min(1).max(10000),
  chatbot_id: z.string().default('INTEGRA_DEFAULT'),
  conversation_id: z.string().optional(),
  debug: z.boolean().default(true),
});

// --- ITG Assistant v2 contract (REBUILD-PLAN §2.1, §2.2, §2.5) ---
// Added alongside the legacy schemas above; nothing old is removed in this stage.

/**
 * A category code. Not a closed enum: categories are editable policy (migration 029). The
 * classifier holds the model to the active ones, and the database to the ones that exist.
 */
export const MessageCategorySchema = z.string().regex(CATEGORY_CODE_PATTERN, 'category must be UPPER_SNAKE_CASE');
export const ForwardStatusSchema = z.enum(FORWARD_STATUSES);
export const DeliveryKindSchema = z.enum(DELIVERY_KINDS);

/** A product group code, e.g. WOOD_FURNITURE. Not a closed enum: groups are editable policy. */
export const ProductGroupCodeSchema = z.string().min(2).max(64).regex(PRODUCT_GROUP_CODE_PATTERN, 'product group code must be UPPER_SNAKE_CASE');

/** The key a message is finally delivered to: a message category, or a SALES product narrowing. */
export const RoutingKeySchema = z.string().min(2).max(64).regex(ROUTING_KEY_PATTERN, 'routing key must be UPPER_SNAKE_CASE');

export const ProductConfidenceSchema = z.enum(PRODUCT_CONFIDENCE_LEVELS);

/** Why a message landed in OTHERS. Null for every other category. */
export const OthersReasonSchema = z.enum(OTHERS_REASONS);

/** A warning label. Never changes the desk; changes how quickly a human looks. */
export const MessageFlagSchema = z.enum(MESSAGE_FLAGS);

/**
 * Classifier output — REBUILD-PLAN §2.2, extended for product-based Sales routing.
 *
 * The three product fields are only ever populated for SALES. Every other category leaves them at
 * their defaults, which is what routes those messages down the untouched category path. The code
 * here is a plain string because product groups are editable policy rather than a fixed
 * vocabulary; the classifier constrains the model to the currently ACTIVE codes and discards
 * anything outside them, so a hallucinated code degrades to `null` and the general Sales desk.
 */
export const CategoryClassificationSchema = z.object({
  category: MessageCategorySchema,
  language: z.enum(['id', 'en', 'zh']),
  confidence: z.enum(['high', 'medium', 'low']),
  /** Set from attachment metadata, never from CV content. */
  has_cv: z.boolean(),
  /** True when confidence is low or the provider failed. */
  needs_manual_review: z.boolean(),
  /** Internal note for the PIC, not shown to the sender. */
  summary: z.string().max(500),
  /**
   * OTHERS only. Decides whether the sender hears anything back: `out_of_scope` is told what the
   * company actually does, `media_no_caption` is asked what the file is about, and the remaining
   * four are forwarded in silence.
   */
  others_reason: OthersReasonSchema.nullable().default(null),
  /**
   * Warning labels. Empty for an ordinary message.
   *
   * Deliberately uncapped: the enum already bounds what a label can be, and a model that repeats
   * one would otherwise fail the whole classification over a duplicate. The classifier
   * deduplicates instead, which costs nothing and cannot lose a message.
   */
  flags: z.array(MessageFlagSchema).default([]),
  /** Only with the flag `misconduct_report`: which kind it is, which decides HR or Internal Audit. */
  report_type: z.enum(REPORT_TYPES).nullable().default(null),
  /** A report about somebody who works in HR: never HR's own to handle. */
  reports_hr: z.boolean().default(false),
  /** What it is about within its category, as `CATEGORY/topic`; the lists are part of the policy. */
  topic: z.string().max(90).nullable().default(null),
  /** Drives the empathetic tone. Never an admission that anything went wrong. */
  is_complaint: z.boolean().default(false),
  /** SALES only. Null means "no product group applies", which is a routable answer, not a failure. */
  product_category: ProductGroupCodeSchema.nullable().default(null),
  product_confidence: ProductConfidenceSchema.default('unknown'),
  /** Why that product group, in one line, for the person who receives the forward. */
  product_reason: z.string().max(300).default(''),
});

/** The product half of the classification, produced by its own structured-output call. */
export const ProductClassificationSchema = z.object({
  product_category: ProductGroupCodeSchema.nullable(),
  product_confidence: ProductConfidenceSchema,
  product_reason: z.string().max(300).default(''),
});

/**
 * A row of `pic_contacts`. `id` and the timestamps are server-generated, so they stay optional
 * and the same schema validates a `pic.yaml` entry before it is seeded.
 * A category may hold several rows; `priority` orders them, lower first. There is no backup
 * column — a standby PIC is another row in the same category with a larger priority.
 */
export const PicContactSchema = z.object({
  id: z.string().uuid().optional(),
  category: MessageCategorySchema,
  /**
   * The delivery key. Defaults to the message category, which is exactly what migration 008
   * backfills onto every pre-existing row, so legacy contacts keep behaving as they always did.
   * A Sales product desk is a narrowing such as SALES_DOORS.
   */
  routing_key: RoutingKeySchema.optional(),
  name: z.string().min(1).max(120),
  wa_number: z.string().min(1).max(32),
  priority: z.number().int().nonnegative().default(100),
  active: z.boolean().default(true),
  created_at: z.string().datetime({ offset: true }).optional(),
  updated_at: z.string().datetime({ offset: true }).optional(),
});

/** A row of `message_categorizations` — the classification plus its delivery bookkeeping (FR-08). */
export const CategorizationRecordSchema = CategoryClassificationSchema.extend({
  id: z.string().uuid().optional(),
  conversation_id: z.string().uuid(),
  inbound_message_id: z.string().uuid(),
  pic_id: z.string().uuid().nullable().default(null),
  auto_reply_status: ForwardStatusSchema.default('PENDING'),
  forward_status: ForwardStatusSchema.default('PENDING'),
  classified_at: z.string().datetime({ offset: true }).optional(),
  auto_replied_at: z.string().datetime({ offset: true }).nullable().default(null),
  forwarded_at: z.string().datetime({ offset: true }).nullable().default(null),
});
