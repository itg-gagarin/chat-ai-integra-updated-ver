import type { z } from 'zod';
import type { CategorizationRecordSchema, CategoryClassificationSchema, MessageFlagSchema, OthersReasonSchema, ProductClassificationSchema, ClassificationSchema, ConversationAnalysisSchema, ConversationStateSchema, IncomingMessageSchema, MessageCategorySchema, PicContactSchema, PolicyDecisionSchema, PublicWaMessageReceivedEventSchema, RuleContextSchema, RuleYamlSchema, WaGatewayWebhookEventSchema } from './schemas';

export type MessageCategory = z.infer<typeof MessageCategorySchema>;
export type CategoryClassification = z.infer<typeof CategoryClassificationSchema>;
export type ProductClassification = z.infer<typeof ProductClassificationSchema>;
export type OthersReason = z.infer<typeof OthersReasonSchema>;
export type MessageFlag = z.infer<typeof MessageFlagSchema>;
export type PicContact = z.infer<typeof PicContactSchema>;
export type CategorizationRecord = z.infer<typeof CategorizationRecordSchema>;
export type Classification = z.infer<typeof ClassificationSchema>;
export type ConversationAnalysis = z.infer<typeof ConversationAnalysisSchema>;
export type ConversationState = z.infer<typeof ConversationStateSchema>;
export type PolicyDecision = z.infer<typeof PolicyDecisionSchema>;
export type IncomingMessage = z.infer<typeof IncomingMessageSchema>;
export type PublicWaMessageReceivedEvent = z.infer<typeof PublicWaMessageReceivedEventSchema>;
export type WaGatewayWebhookEvent = z.infer<typeof WaGatewayWebhookEventSchema>;
export type RuleContext = z.infer<typeof RuleContextSchema>;
export type CompiledRule = z.infer<typeof RuleYamlSchema> & {
  source_file: string;
  source_hash: string;
  loaded_at: string;
  rule_set: string;
};

export interface RuleSourceMetadata {
  source_file: string;
  source_hash: string;
  loaded_at: string;
  rule_version: string;
  rule_set: string;
  /**
   * Rule source v2 emits only EXECUTABLE, CATEGORY_POLICY, PIC_REGISTRY, RESPONSE_POLICY and
   * FALLBACK_POLICY. The legacy kinds remain in the union solely so the call sites that are
   * deleted in Stage 6 still type-check; `getPolicy` returns undefined for them.
   */
  kind:
    | 'EXECUTABLE'
    | 'CATEGORY_POLICY'
    | 'PIC_REGISTRY'
    | 'RESPONSE_POLICY'
    | 'FALLBACK_POLICY'
    /** rule/product-routing.yaml — which Sales product desk a SALES message narrows to. */
    | 'PRODUCT_ROUTING'
    /** rule/sales-intake.yaml — what the assistant collects before a salesperson takes over. */
    | 'SALES_INTAKE'
    | 'CLASSIFIER_POLICY'
    | 'PROMPT_POLICY'
    | 'RETRIEVAL_POLICY'
    | 'GLOBAL_POLICY';
  valid: boolean;
  rule_count: number;
}

export interface RuleExecutionResult {
  phase: string;
  evaluated_rule_ids: string[];
  matched_rule_ids: string[];
  actions: Array<{ type: string; payload: Record<string, unknown>; rule_id: string; priority: number }>;
  resolution: Record<string, unknown>;
  execution_ms: number;
}
