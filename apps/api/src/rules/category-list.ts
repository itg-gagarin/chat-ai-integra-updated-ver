import { MESSAGE_CATEGORIES } from '@integra/shared';

/**
 * Which categories a policy has, as plain functions over its categories document. The document is
 * the one source of the list: every reader (classifier, router, reports, Settings) asks here.
 *
 * Literals rather than @integra/shared constants on purpose: the dev container mounts only
 * apps/api/src, so a constant added to that package is undefined until the image is rebuilt.
 */
export interface PolicyCategory { code: string; label: string; active: boolean }

/** Same rule as CATEGORY_CODE_PATTERN in @integra/shared and the check in migration 029. */
export const CATEGORY_CODE = /^(?=.{2,40}$)[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;

/**
 * Categories the code itself depends on: the Sales intake and product desks, the misconduct desk,
 * and the place every unplaceable message lands. They cannot be archived or stop forwarding.
 */
export const CORE_CATEGORIES: readonly string[] = ['SALES', 'HR', 'OTHERS'];

/** Codes that already mean something else: a knowledge department, and "no category" in lists. */
export const RESERVED_CATEGORY_CODES: readonly string[] = ['GENERAL', 'UNKNOWN', 'ALL', 'NONE', 'UNCLASSIFIED'];

export const BUILT_IN_CATEGORY_LABEL: Readonly<Record<string, string>> = {
  SALES: 'Sales',
  HR: 'Human resources',
  SUPPLIER: 'Supplier offers',
  JOB: 'Jobs and internships',
  EXIM: 'Export and import',
  OTHERS: 'Others',
};

export const isBuiltInCategory = (code: string): boolean => (MESSAGE_CATEGORIES as readonly string[]).includes(code);

interface CategoriesDocument {
  categories?: {
    output?: { category?: readonly string[] };
    definitions?: Record<string, { label?: string; active?: boolean } | undefined>;
  };
}

/**
 * Every category of a policy, archived ones included, in the policy's own order. `output.category`
 * carries the order because a jsonb column does not keep the order of object keys.
 */
export function policyCategories(document: CategoriesDocument | null | undefined): PolicyCategory[] {
  const definitions = document?.categories?.definitions;
  const listed = document?.categories?.output?.category;
  const codes = listed?.length ? listed : definitions && Object.keys(definitions).length ? Object.keys(definitions) : MESSAGE_CATEGORIES;
  return codes.map((code) => ({
    code,
    label: definitions?.[code]?.label?.trim() || BUILT_IN_CATEGORY_LABEL[code] || code,
    active: definitions?.[code]?.active !== false,
  }));
}

/** A policy's confidential and resolvable switches, for the copy the database keeps. */
export function categorySwitches(document: { routing?: { rules?: Array<{ category: string; confidential?: boolean; resolvable?: boolean }> } } | null | undefined) {
  return (document?.routing?.rules ?? []).map((rule) => ({
    code: rule.category, confidential: rule.confidential === true, resolvable: rule.resolvable === true,
  }));
}

/** The codes the classifier may answer with. */
export function activeCategoryCodes(document: CategoriesDocument | null | undefined): string[] {
  return policyCategories(document).filter((category) => category.active).map((category) => category.code);
}

/**
 * The other category a code would be confused with, or null. A desk belongs to a category by
 * prefix (SALES_DOORS is SALES), so JOB_FAIR next to JOB would make every such desk ambiguous.
 */
export function collidingCategory(code: string, others: readonly string[]): string | null {
  return others.find((other) => other !== code && (code.startsWith(`${other}_`) || other.startsWith(`${code}_`))) ?? null;
}

/** The category a desk belongs to: the longest known code it equals or extends. */
export function categoryOfDesk(routingKey: string, codes: readonly string[]): string | null {
  return codes
    .filter((code) => routingKey === code || routingKey.startsWith(`${code}_`))
    .sort((left, right) => right.length - left.length)[0] ?? null;
}
