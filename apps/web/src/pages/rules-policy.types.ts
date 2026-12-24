import type { AdminRole } from '../departments.ts';
import { formatDateTime } from '../ui/format.ts';
import { t } from '../i18n/t.ts';

/** A category code. Which codes exist is part of the policy itself: `policy.categories.definitions`. */
export type Category = string;

/** The system depends on these: they cannot be archived, and their messages are always forwarded. */
export const CORE_CATEGORIES: readonly Category[] = ['SALES', 'HR', 'OTHERS'];

export const LANGUAGES = ['id', 'en', 'zh'] as const;
export type Language = (typeof LANGUAGES)[number];

export const LANGUAGE_LABEL: Record<Language, string> = {
  id: t('Indonesian'),
  en: t('English'),
  zh: t('Mandarin'),
};

export type Localized = Record<Language, string>;

export interface PolicyExample { text: string; language: Language; category?: Category; why: string }

/** What the reports count a category's conversations under. */
export interface Topic {
  /** Permanent once published: it is stored on every message. */
  code: string;
  label: string;
  report_type?: 'employment' | 'safety' | 'conduct' | 'fraud' | 'data_leak' | null;
}

/** The kinds of misconduct report each category receives; no other one receives any. */
export const REPORT_TYPE_LABEL: Record<Category, Partial<Record<NonNullable<Topic['report_type']>, string>>> = {
  HR: { employment: t('Employment report'), safety: t('Work safety report'), conduct: t('Conduct report') },
  INTERNAL_AUDIT: { fraud: t('Fraud report'), data_leak: t('Data leak report') },
};

export interface CategoryDefinition {
  /** The name people read. */
  label: string;
  /** False archives the category: history keeps it, new messages are not filed under it. */
  active: boolean;
  summary: string;
  includes: string[];
  excludes: string[];
  examples: PolicyExample[];
  topics?: Topic[];
}

/** What a category does with a message. */
export interface CategoryBehaviour {
  auto_reply: boolean;
  include_pic_contact: boolean;
  forward: boolean;
  /** `ai`: worded by the AI from the approved text. `exact`: that text, sent as written. */
  reply_mode: 'ai' | 'exact';
  /** Only its own PICs receive it, and only super admins and accounts with this department see it. */
  confidential: boolean;
  /** Staff can mark its conversations resolved. */
  resolvable: boolean;
}

export interface Discriminator {
  pair: [Category, Category];
  test: string;
  examples: Array<PolicyExample & { category: Category }>;
}

export const PRODUCT_CONFIDENCES = ['high', 'medium', 'low', 'unknown'] as const;
export type ProductConfidence = (typeof PRODUCT_CONFIDENCES)[number];

export const PRODUCT_CONFIDENCE_LABEL: Record<ProductConfidence, string> = {
  high: t('Sure'),
  medium: t('Fairly sure'),
  low: t('Not sure'),
  unknown: t('Unknown'),
};

/** One Sales product desk, as the form edits it. */
export interface ProductGroup {
  code: string;
  label: string;
  description: string;
  examples: string[];
  retrieval_terms: string[];
  routing_key: string;
  active: boolean;
}

export interface ProductRouting {
  enabled: boolean;
  minimum_confidence: 'high' | 'medium';
  /** Read-only: the locked general Sales desk every fallback path ends at. */
  default_routing_key: string;
  groups: ProductGroup[];
}

export type ProductFallbackReason =
  | 'not_sales' | 'product_routing_disabled' | 'no_product_detected'
  | 'confidence_below_minimum' | 'unmapped_product' | 'group_inactive' | 'no_active_pic_in_group';

export interface EditablePolicy {
  categories: {
    business_domains: string[];
    business_contexts: string[];
    subject_precedence: string;
    direction_policy: string;
    purchase_policy: string;
    history_usage: string;
    confidence_policy: string;
    /** In the order they are shown; archived ones included. */
    definitions: Record<Category, CategoryDefinition>;
    /** Never-published categories to take out on the next save. Only ever sent, never returned. */
    remove?: Category[];
    discriminators: Discriminator[];
    /** One line per OTHERS reason and per warning label, handed to the classifier verbatim. */
    others_reasons: Record<string, string>;
    flags: Record<string, string>;
    complaint_policy: string;
  };
  routing: {
    pic_category: Record<Category, Category>;
    behaviour: Record<Category, CategoryBehaviour>;
    /** The one reply switch that is a judgement call. Shipped on in the rule files since 2026-10-21. */
    others_replies: { unclear: boolean };
    /** Answer a bare salutation left on its own. On unless switched off. */
    salutation_reply: boolean;
    /** Which OTHERS reasons reach the General PIC. media_no_caption is always on. */
    others_forwards: Record<string, boolean>;
  };
  response_policy: {
    limits: { max_sentences: number; max_characters: number; emoji: boolean };
    pic_contact_line: Localized;
    /** Handed to the model verbatim. The core bans are enforced separately and cannot be dropped. */
    must_not_promise: string[];
    must_not_contain: string[];
    must_convey: string[];
    /** Added on top of the category tone when the sender is complaining. */
    complaint_tone: string;
    /**
     * The fixed replies an OTHERS message can receive. Which reasons earn one is locked. `unclear`
     * and `unclear_handover` hold several variants, one per paragraph (separated by a blank line).
     */
    others_messages: { out_of_scope: Localized; media_no_caption: Localized; unclear: Localized; unclear_handover: Localized; salutation: Localized };
    /** Sent when the AI's own reply to a misconduct report does not pass the checks. */
    misconduct_report: Localized;
    categories: Record<Category, { tone: string; messages: Localized; facts: string[] }>;
  };
  fallback: { others_auto_ack: boolean };
  /** Null on a version published before the intake joined the policy snapshot. */
  sales_intake: {
    enabled: boolean;
    limits: {
      max_ask_turns: number; max_questions_per_message: number; min_questions_per_message: number;
      idle_handover_hours: number; max_intake_hours: number;
    };
    scope_policy: string;
    fields: Array<{ key: string; label: string; scope: string; questions: Localized }>;
    messages: Record<string, Localized>;
    /** What each other category asks first. Absent: it asks nothing. */
    checklists: Record<Category, { enabled: boolean; fields: Array<{ key: string; label: string; questions: Localized }>; messages: Record<string, Localized> }>;
    /** The wording a new checklist starts with. Never saved from here. */
    checklist_messages: Record<string, Localized>;
  } | null;
  product_routing: ProductRouting;
}

export interface ActivePolicy {
  source: 'YAML' | 'DATABASE';
  version: number | null;
  document_hash: string | null;
  published_at: string | null;
  published_by_email: string | null;
  degraded_reason: string | null;
}

export interface ValidationIssue { document: string; path: string; message: string }

export interface VersionSummary {
  id: string;
  version: number;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  note: string;
  document_hash: string;
  created_by_email: string;
  created_at: string;
  updated_at: string;
  published_by_email: string | null;
  published_at: string | null;
  archived_at: string | null;
  rolled_back_from: number | null;
  is_active: boolean;
}

export interface VersionDetail extends VersionSummary {
  editable: EditablePolicy;
  validation: { valid: boolean; issues: ValidationIssue[] };
}

export interface LockedInvariant { id: string; scope: string; label_id: string; label_en: string }

export interface PolicyOverview {
  active: ActivePolicy;
  editable: EditablePolicy;
  yaml_defaults: EditablePolicy | null;
  draft: VersionSummary | null;
  locked_invariants: LockedInvariant[];
  versions: VersionSummary[];
}

export interface AuditEntry {
  id: string;
  policy_version: number | null;
  action: string;
  actor_email: string;
  actor_role: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface SimulationResult {
  version: number;
  mode: 'llm_classification' | 'policy_preview';
  mode_reason_id: string;
  mode_reason_en: string;
  classification: {
    /** Approved corrections the classifier was shown as examples; absent from an older API. */
    labelled_examples?: Array<{ id: string; similarity: number }>;
    category: Category; language: Language; confidence: 'high' | 'medium' | 'low';
    needs_manual_review: boolean; has_cv: boolean; summary: string;
  } | null;
  outcome: {
    category: Category;
    auto_reply: boolean;
    auto_reply_reason: string;
    include_pic_contact: boolean;
    forward: boolean;
    pic_category: Category;
    /** Set when the desk is not the category's own: the reports desk (INTERNAL_AUDIT_MISCONDUCT or HR_MISCONDUCT) for a misconduct report. */
    routing_key?: string;
    reply_language: Language;
    reply_mode?: 'ai' | 'exact';
    tone: string;
    approved_message: string | null;
    pic_contact_line: string | null;
    preview_text: string | null;
    limits: { max_sentences: number; max_characters: number; emoji: boolean };
    warnings: string[];
  };
  /** Null unless the message is SALES, which is collected before anything is forwarded. */
  intake: {
    enabled: boolean;
    first_message: string | null;
    note_id: string;
    note_en: string;
  } | null;
  /** Null when the message is not SALES, where product routing does not apply. */
  product: {
    detected_code: string | null;
    detected_label: string | null;
    confidence: ProductConfidence;
    reason: string;
    routing_key: string;
    fallback_to_general: boolean;
    fallback_reason: ProductFallbackReason | null;
    fallback_explanation_id: string | null;
    minimum_confidence: 'high' | 'medium';
    evidence: Array<{ excerpt: string; score: number; source: string | null }>;
    evidence_filter: Record<string, string>;
  } | null;
}

/**
 * Mirrors the server's capability matrix. The server is what actually decides — this only
 * decides whether a button is worth showing, so a stale copy can annoy but never authorise.
 */
export type { AdminRole };
export const canDraft = (role?: AdminRole) => role === 'SUPER_ADMIN' || role === 'RULE_EDITOR';
export const canActivate = (role?: AdminRole) => role === 'SUPER_ADMIN';

export const ACTION_LABEL: Record<string, string> = {
  CREATE_DRAFT: t('Draft created'),
  SAVE_DRAFT: t('Draft saved'),
  VALIDATE_DRAFT: t('Draft checked'),
  SIMULATE_DRAFT: t('Draft simulated'),
  DISCARD_DRAFT: t('Draft discarded'),
  PUBLISH: t('Published'),
  ROLLBACK: t('Version restored'),
  ARCHIVE: t('Version archived'),
  YAML_RELOAD: t('Built-in rules reloaded'),
};

/** "2026-10-23 13:15": the shared `formatDateTime`, kept under this name for the Category routing page. */
export const formatMoment = (value: string | null) => formatDateTime(value);

/** The six piles an OTHERS message can land in, and what each one means for the sender. */
export const OTHERS_REASONS = ['out_of_scope', 'media_no_caption', 'spam', 'greeting', 'admin', 'unclear'] as const;
export type OthersReason = (typeof OTHERS_REASONS)[number];

export const OTHERS_REASON_LABEL: Record<OthersReason, string> = {
  out_of_scope: t('Outside the product line: gets a polite refusal'),
  media_no_caption: t('File without a caption: asked to explain'),
  spam: t('Spam or an unrelated offer: no reply'),
  greeting: t('Greeting only: no reply'),
  admin: t('Automated or administrative message: no reply'),
  unclear: t('Cannot be placed: asked what they need, forwarded after the second question'),
};
