export const QUEUES = {
  incoming: 'incoming-message',
  outgoing: 'outgoing-message',
  ingestion: 'rag-ingestion',
  reindex: 'rag-reindex',
} as const;

export const RULE_PHASES = [
  'PRE_CLASSIFICATION',
  'POST_CLASSIFICATION',
  'PRE_RETRIEVAL',
  'PRE_RESPONSE',
  'POST_RESPONSE',
] as const;

export const RULE_ACTIONS = [
  'CONTINUE', 'STOP', 'SKIP', 'SET_ROUTE', 'SET_DEPARTMENT',
  'HUMAN_HANDOFF', 'HUMAN_TRIAGE', 'ENABLE_RAG', 'DISABLE_RAG',
  'SET_RAG_FILTER', 'USE_TOOL', 'DIRECT_REPLY', 'DEFER',
  'BLOCK_AUTO_SEND', 'SET_REPLY_LANGUAGE', 'REJECT_RESPONSE',
  // Category-routing action set (REBUILD-PLAN §2.4). Added alongside the legacy actions so
  // rule-compiler/registry/executor stay untouched; the legacy entries go in Stage 6.
  'SET_PIC', 'SEND_AUTO_REPLY', 'NO_AUTO_REPLY', 'MANUAL_REVIEW',
] as const;

export const RULE_OPERATORS = [
  'equals', 'not_equals', 'contains', 'not_contains', 'in', 'not_in',
  'greater_than', 'greater_than_or_equal', 'less_than', 'less_than_or_equal',
  'exists', 'not_exists', 'is_true', 'is_false',
] as const;

export const AGENT_CAPABILITIES = [
  'customer_service_response', 'clarification', 'collect_required_field',
  'complaint_acknowledgment', 'collect_complaint_details',
  'explain_service_information', 'provide_operational_information', 'route', 'handoff',
  'provide_price', 'provide_stock', 'product_recommendation', 'promotion',
  'catalog_offer', 'sample_offer', 'sales_offer', 'upsell', 'cross_sell',
  'purchase_encouragement', 'proactive_help_offer', 'proactive_topic_expansion',
] as const;

export const NEXT_ACTIONS = [
  'ASK_REQUIRED_FIELD', 'ANSWER_ONLY', 'ROUTE', 'HUMAN_HANDOFF', 'HUMAN_TRIAGE', 'END',
] as const;

export const CLASSIFIER_TOPICS = [
  'conversation_control', 'sales_exploration',
  'service_information', 'delivery_information', 'material_inquiry', 'pricing',
  'stock', 'product_recommendation', 'catalog', 'promotion', 'sample',
  'order_status', 'purchase', 'complaint', 'general',
] as const;

export const CLASSIFIER_INTENTS = [
  'greeting', 'acknowledgement', 'required_field_unknown', 'sales_exploration',
  'ask_service_information', 'ask_delivery_information', 'request_material',
  'ask_price', 'check_stock', 'ask_product_recommendation', 'ask_catalog',
  'ask_promotion', 'ask_sample', 'check_order_status', 'purchase_inquiry',
  'submit_complaint', 'supplier_contact', 'hr_inquiry',
  'employee_third_party_contact', 'general_business_inquiry', 'unknown',
] as const;

// --- ITG Assistant v2 contract (REBUILD-PLAN §2.1, §2.5) ---

/**
 * The categories that ship with the code. Since migration 029 they are not the whole list: a rule
 * editor adds categories in Category routing, so a category anywhere at runtime is a code checked
 * against the policy, and this list is only what is always there.
 */
export const MESSAGE_CATEGORIES = ['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM', 'OTHERS'] as const;

/** UPPER_SNAKE_CASE, at most 40 characters. Permanent once published: history and reports use it. */
export const CATEGORY_CODE_PATTERN = /^(?=.{2,40}$)[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;

/** Delivery lifecycle shared by auto_reply_status and forward_status. SKIPPED covers the
 *  branches that deliberately do not send: OTHERS has no auto-reply, JOB without CV is not forwarded.
 *  UNROUTED is forward-only: no desk in the fallback chain had an active PIC, so nobody could be
 *  sent the message. It is a configuration problem, not a transient one — it is not retried, it is
 *  surfaced for an admin to fix and resend. */
export const FORWARD_STATUSES = ['PENDING', 'SENT', 'FAILED', 'SKIPPED', 'UNROUTED'] as const;

export const DELIVERY_KINDS = ['AUTO_REPLY', 'PIC_FORWARD', 'PIC_CONTACT'] as const;

// --- Why a message landed in OTHERS ------------------------------------------------------

/**
 * OTHERS used to be one undifferentiated pile, which made "why did nobody answer this?"
 * unanswerable. The six reasons separate the message that deserves an answer from the five that
 * deserve silence.
 *
 *  - out_of_scope       a genuine request the company does not serve (a mattress, a ton of sweets)
 *  - spam               broadcasts, promotions, vendor pitches outside the business domains
 *  - greeting           a bare hello, a test, an acknowledgement carrying no business subject
 *  - media_no_caption   a photo, file, or voice note sent with nothing said about it
 *  - admin              automated or administrative traffic: OTP, receipts, system notices
 *  - unclear            everything the classifier could not place with enough confidence
 */
export const OTHERS_REASONS = ['out_of_scope', 'spam', 'greeting', 'media_no_caption', 'admin', 'unclear'] as const;

/**
 * The reasons that may carry a reply. Answering spam, a bare greeting, or an automated notice
 * confirms the number is live and invites more of it, so those three stay silent for good and are
 * forwarded instead.
 *
 * `unclear` joined the three that may answer, and it is the one that needs explaining. It used to
 * be silent on the grounds that replying means guessing at someone who was already hard to read —
 * but it is not a guess to say "tell us a little more", and the alternative is answering a real
 * buyer with nothing at all. The category is discarded whenever confidence is low, so every
 * message the classifier found genuinely ambiguous lands here, including people who are plainly
 * doing business and simply wrote too little.
 *
 * It is the only one of the three that ships switched off. `unclear` is the catch-all, so spam
 * that was not recognised as spam lands here too, and its switch in routing.others_replies exists
 * to be turned off again in seconds if that turns out to be common.
 */
export const OTHERS_REPLY_REASONS = ['out_of_scope', 'media_no_caption', 'unclear'] as const;

/**
 * Declining costs a real lead if the classifier was wrong, and a wrongly declined furniture
 * enquiry never comes back to tell us. So a decline needs certainty; anything softer is
 * forwarded in silence.
 */
export const OTHERS_DECLINE_MIN_CONFIDENCE = 'high' as const;

// --- Warning labels ----------------------------------------------------------------------

/**
 * Labels that say a human should look sooner rather than later. They never change which desk a
 * message goes to — only how visible it is, and whether the bot should stay out of the way.
 *
 *  - legal_threat_or_abuse  a lawyer, a threat to sue or report, or abusive language
 *  - repeated_chasing       the sender has already asked the same thing and is chasing it
 *  - money_dispute          a dispute over an invoice, a payment, a refund, or a debt
 *  - human_requested        the sender explicitly asks to talk to a person
 *  - employee_inquiry       an outsider asking about a named person who works here
 *  - misconduct_report      someone, inside or outside, reporting misconduct by an employee
 *
 * `misconduct_report` is the one label that does decide the desk: with REPORT_TYPES it sends the
 * message to HR's or Internal Audit's reports desk (docs/MISCONDUCT-REPORT-PLAN.md §5b).
 */
export const MESSAGE_FLAGS = [
  'legal_threat_or_abuse', 'repeated_chasing', 'money_dispute', 'human_requested', 'employee_inquiry',
  'misconduct_report',
] as const;

/** The five kinds of report (2026-12-23, the user's table). Null: no report, or its kind is not clear. */
export const REPORT_TYPES = ['employment', 'safety', 'conduct', 'fraud', 'data_leak'] as const;

// --- Product-based Sales routing ---------------------------------------------------------

/**
 * The routing key a message is finally delivered to. It starts life equal to the message
 * category — that is what migration 008 backfills onto every existing `pic_contacts` row — and
 * SALES may additionally be narrowed to a product group, e.g. `SALES_WOOD_FURNITURE`.
 *
 * Keys are uppercase snake case so they read the same in YAML, in the database, and in the UI.
 */
export const ROUTING_KEY_PATTERN = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;

/** Product routing narrows this category and no other. */
export const PRODUCT_ROUTING_CATEGORY = 'SALES' as const;

/** Where a SALES message goes when no product group applies. Locked; never editable. */
export const GENERAL_SALES_ROUTING_KEY = 'SALES' as const;

/**
 * A product routing key is always a narrowing of SALES. This is the invariant that stops a
 * product group from redirecting customer messages to HR, to a supplier desk, or to a key that
 * no one owns: whatever an editor types, it can only ever land inside Sales.
 */
export const PRODUCT_ROUTING_KEY_PATTERN = /^SALES(_[A-Z0-9]+)+$/;

/** `unknown` is the honest answer, and the one that routes to the general Sales desk. */
export const PRODUCT_CONFIDENCE_LEVELS = ['high', 'medium', 'low', 'unknown'] as const;

/** The levels a policy may demand before it trusts a product group. `low` is deliberately absent. */
export const PRODUCT_MINIMUM_CONFIDENCE_LEVELS = ['high', 'medium'] as const;

/** Ordered weakest to strongest, so a policy minimum can be compared numerically. */
export const PRODUCT_CONFIDENCE_RANK: Record<(typeof PRODUCT_CONFIDENCE_LEVELS)[number], number> = {
  unknown: 0, low: 1, medium: 2, high: 3,
};

/**
 * The product groups shipped in rule/product-routing.yaml. Not a closed set: an editor may add
 * groups through the Rule Editor, so nothing may treat this list as exhaustive. It exists so the
 * bootstrap YAML, the seed data and the tests agree on the initial ten.
 */
export const SEED_PRODUCT_GROUPS = [
  'WOOD_FURNITURE',
  'NATURAL_FIBER_FURNITURE',
  'OUTDOOR_METAL_FURNITURE',
  'SCHOOL_FURNITURE',
  'SOFA_UPHOLSTERY',
  'PLYWOOD_LVL',
  'MILLWORK',
  'DOORS',
  'TRUCK_TRAILER_FLOORING',
  'INTERIOR_FLOORING',
] as const;

/** A product group code: uppercase snake case, stable for the life of the group. */
export const PRODUCT_GROUP_CODE_PATTERN = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;

/**
 * Knowledge-document classification used for retrieval filtering. PRODUCT_CATALOG is the one the
 * product classifier reads; the others are ordinary reference material.
 */
export const KNOWLEDGE_CATEGORIES = [
  'PRODUCT_CATALOG', 'COMPANY_PROFILE', 'SERVICE_INFO', 'POLICY', 'FAQ', 'OTHER',
] as const;

/** Why a SALES message ended up at the general desk instead of a product group. */
export const PRODUCT_FALLBACK_REASONS = [
  'not_sales',
  'product_routing_disabled',
  'no_product_detected',
  'confidence_below_minimum',
  'unmapped_product',
  'group_inactive',
  'no_active_pic_in_group',
] as const;
