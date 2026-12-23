import { t } from './i18n/t.ts';
/**
 * Message categories as the dashboard knows them. The list lives in the rule policy (Category
 * routing), so it is read from the API; the built-in six are only what shows before it answers.
 * Plain helpers, no React, so the Node tests can import them.
 */
export interface Category {
  code: string;
  label: string;
  /** False once archived: history keeps it, new messages are not filed under it. */
  active: boolean;
  /** `draft`: only in an unpublished draft. `retired`: published before, not in the live policy. */
  status: 'live' | 'draft' | 'retired';
}

export const BUILT_IN_CATEGORIES: readonly Category[] = [
  ['SALES', t('Sales')], ['HR', t('Human resources')], ['SUPPLIER', t('Supplier offers')],
  ['JOB', t('Jobs and internships')], ['EXIM', t('Export and import')], ['OTHERS', t('Others')],
].map(([code, label]) => ({ code: code!, label: label!, active: true, status: 'live' as const }));

/** The name behind a code, or the code itself when no list has it. */
export function categoryLabel(categories: readonly Pick<Category, 'code' | 'label'>[], code: string): string {
  return categories.find((category) => category.code === code)?.label ?? code;
}

/**
 * The codes a picker offers: every category in use, plus whatever is already chosen, so an
 * archived one can still be seen and taken off. OTHERS is left out where it cannot be chosen.
 */
export function selectableCodes(categories: readonly Category[], chosen: readonly string[] = [], withOthers = true): string[] {
  const offered = categories.filter((category) => category.active || chosen.includes(category.code)).map((category) => category.code);
  return [...offered, ...chosen.filter((code) => !categories.some((category) => category.code === code))]
    .filter((code) => withOthers || code !== 'OTHERS');
}
