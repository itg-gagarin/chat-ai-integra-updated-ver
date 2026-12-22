import { Injectable, Logger } from '@nestjs/common';
import {
  GENERAL_SALES_ROUTING_KEY,
  PRODUCT_CONFIDENCE_RANK,
  PRODUCT_ROUTING_CATEGORY,
  type MessageCategory,
} from '@integra/shared';
import { RuleRegistryService } from './rule-registry.service';

export type ProductConfidence = 'high' | 'medium' | 'low' | 'unknown';

export type ProductFallbackReason =
  | 'not_sales'
  | 'product_routing_disabled'
  | 'no_product_detected'
  | 'confidence_below_minimum'
  | 'unmapped_product'
  | 'group_inactive'
  | 'no_active_pic_in_group';

export interface ProductGroup {
  code: string;
  label: string;
  description: string;
  examples: string[];
  retrieval_terms: string[];
  routing_key: string;
  active: boolean;
}

export interface ProductRoutingDocument {
  product_routing?: {
    applies_to_category?: string;
    default_routing_key?: string;
    enabled?: boolean;
    minimum_confidence?: 'high' | 'medium';
    groups?: ProductGroup[];
  };
}

export interface ProductResolution {
  /** The desk to deliver to, before the PIC chain is consulted. */
  routing_key: string;
  /** The group that matched, or null when the general Sales desk was chosen. */
  group: ProductGroup | null;
  /** Null only when a product desk was actually used; otherwise why it was not. */
  fallback_reason: ProductFallbackReason | null;
}

/**
 * Turns "SALES, probably DOORS, medium confidence" into a routing key — deterministically.
 *
 * This service is the reason a language model can influence Sales routing without being trusted
 * with it. The model contributes one thing: a product group CODE drawn from the published policy.
 * Everything downstream of that — whether the code is recognised, whether it is still active,
 * whether the confidence clears the configured bar, and which desk it maps to — is decided here,
 * from policy, with no model output involved. A phone number is never in scope at this layer, let
 * alone in the model's.
 *
 * Every path that is not a confident, active, mapped product group ends at the general Sales
 * desk. There is no path that ends nowhere.
 */
@Injectable()
export class ProductRouterService {
  private readonly logger = new Logger(ProductRouterService.name);

  constructor(private readonly rules: RuleRegistryService) {}

  policy() {
    return this.rules.getPolicy<ProductRoutingDocument>('PRODUCT_ROUTING')?.product_routing;
  }

  /** Active groups only — what the classifier is allowed to choose from. */
  activeGroups(): ProductGroup[] {
    const policy = this.policy();
    if (!policy?.enabled) return [];
    return (policy.groups ?? []).filter((group) => group.active);
  }

  /** Every group including archived ones, for the editor and for explaining old decisions. */
  allGroups(): ProductGroup[] {
    return this.policy()?.groups ?? [];
  }

  enabled(): boolean {
    return this.policy()?.enabled === true;
  }

  minimumConfidence(): 'high' | 'medium' {
    return this.policy()?.minimum_confidence ?? 'medium';
  }

  generalKey(): string {
    // The schema pins this to SALES; the read is defensive, not a configuration point.
    return this.policy()?.default_routing_key ?? GENERAL_SALES_ROUTING_KEY;
  }

  /**
   * The routing decision, excluding whether the chosen desk is actually staffed — that needs a
   * database lookup and belongs to CategoryRouterService, which calls `withoutPic` afterwards.
   */
  resolve(input: { category: MessageCategory; product_category?: string | null; product_confidence?: ProductConfidence }): ProductResolution {
    const general = this.generalKey();
    const fallback = (fallback_reason: ProductFallbackReason): ProductResolution => ({ routing_key: general, group: null, fallback_reason });

    if (input.category !== PRODUCT_ROUTING_CATEGORY) {
      // Non-SALES never touches product routing; its key is its own category.
      return { routing_key: input.category, group: null, fallback_reason: 'not_sales' };
    }
    if (!this.enabled()) return fallback('product_routing_disabled');

    const code = input.product_category?.trim();
    if (!code) return fallback('no_product_detected');

    const confidence = input.product_confidence ?? 'unknown';
    if (PRODUCT_CONFIDENCE_RANK[confidence] < PRODUCT_CONFIDENCE_RANK[this.minimumConfidence()]) {
      return fallback('confidence_below_minimum');
    }

    const group = this.allGroups().find((candidate) => candidate.code === code);
    // An unrecognised code is the expected shape of a model that guessed, or of a group that was
    // removed between classification and routing. Either way it is not an error, it is the
    // general desk.
    if (!group) return fallback('unmapped_product');
    if (!group.active) return fallback('group_inactive');

    return { routing_key: group.routing_key, group, fallback_reason: null };
  }

  /** Demotes a resolution to the general desk because the chosen desk has nobody on it. */
  demoteUnstaffed(resolution: ProductResolution): ProductResolution {
    this.logger.warn(`Product desk ${resolution.routing_key} has no reachable PIC; falling back to the general Sales desk`);
    return { routing_key: this.generalKey(), group: resolution.group, fallback_reason: 'no_active_pic_in_group' };
  }
}
