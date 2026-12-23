import { Injectable, Optional } from '@nestjs/common';
import { MESSAGE_CATEGORIES } from '@integra/shared';
import { CATEGORY_CODE, policyCategories, type PolicyCategory } from './category-list';
import { activeTopics } from './topics';
import { RulePolicyStoreService } from './rule-policy-store.service';
import { RuleRegistryService } from './rule-registry.service';

/**
 * live: in the policy that is running. draft: only in a draft so far, so nothing is filed under it
 * yet, but its PICs can be added. retired: published once, and gone from the live policy after a
 * rollback; its history stays.
 */
export type CategoryStatus = 'live' | 'draft' | 'retired';
export interface CatalogCategory extends PolicyCategory { status: CategoryStatus }

/** The list of categories for everything that is not the policy itself: Settings, reports, labels. */
@Injectable()
export class CategoryCatalogService {
  constructor(
    private readonly registry: RuleRegistryService,
    @Optional() private readonly store?: RulePolicyStoreService,
  ) {}

  /** The running policy's categories, archived ones included, in its own order. */
  live(): PolicyCategory[] {
    return policyCategories(this.registry.getPolicy('CATEGORY_POLICY'));
  }

  /** The codes a message can be filed under today. */
  activeCodes(): string[] {
    return this.live().filter((category) => category.active).map((category) => category.code);
  }

  /** What each active category's messages are counted under. */
  topics(): ReturnType<typeof activeTopics> {
    return activeTopics(this.registry.getPolicy('CATEGORY_POLICY'));
  }

  /** Every category that exists: the live ones first, then the ones only a draft or history has. */
  async list(): Promise<CatalogCategory[]> {
    const live = this.live().map((category) => ({ ...category, status: 'live' as const }));
    const known = new Set(live.map((category) => category.code));
    const rest = (await this.store?.categories() ?? []).filter((row) => !known.has(row.code)).map((row) => ({
      code: row.code, label: row.label, active: !row.published, status: row.published ? 'retired' as const : 'draft' as const,
    }));
    return [...live, ...rest];
  }

  async codes(): Promise<string[]> {
    return (await this.list()).map((category) => category.code);
  }
}

/**
 * The rows of a per-category table: every active category, silent ones included, plus any other
 * that had traffic. Limited to departments, only those.
 */
export function reportedCategories(active: readonly string[] | undefined, seen: readonly string[], departments: readonly string[] | null): string[] {
  const codes = [...new Set([...(active ?? MESSAGE_CATEGORIES), ...seen.filter((code) => CATEGORY_CODE.test(code))])];
  return departments ? codes.filter((code) => departments.includes(code)) : codes;
}
