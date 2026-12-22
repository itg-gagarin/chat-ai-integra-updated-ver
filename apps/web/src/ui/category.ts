import type { PillTone } from './status';

/**
 * The six routing categories and the one colour each of them wears everywhere in the dashboard:
 * the pill tone (inbox, Category routing, Settings, Playground, Reporting) and the chart colour
 * (Overview donut, Reporting bars). Follows the CAT map of the mockup. Plain TypeScript with no
 * React, so modules tested under Node can import it (with the `.ts` extension).
 *
 * Codes are data from the API and are never translated.
 */
export const CATEGORY_CODES = ['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM', 'OTHERS'] as const;
export type CategoryCode = typeof CATEGORY_CODES[number];

/** Pill tone per category. Unknown codes fall back to `neutral` through `categoryTone`. */
export const CATEGORY_TONE: Readonly<Record<CategoryCode, PillTone>> = {
  SALES: 'sales', HR: 'commit', SUPPLIER: 'amber', JOB: 'emerald', EXIM: 'advance', OTHERS: 'neutral',
};

/** Chart fill per category: the full hue behind the same pill tone. CSS variables, so it follows the theme. */
export const CATEGORY_COLOR: Readonly<Record<CategoryCode, string>> = {
  SALES: 'var(--brand-sales)',
  HR: 'var(--brand-commit)',
  SUPPLIER: 'var(--status-amber)',
  JOB: 'var(--status-emerald)',
  EXIM: 'var(--brand-advance)',
  OTHERS: 'var(--slate-400)',
};

const known = (code: string | null | undefined): code is CategoryCode =>
  typeof code === 'string' && Object.prototype.hasOwnProperty.call(CATEGORY_TONE, code);

/** The pill tone for a category code; `neutral` for null and for codes this map does not know. */
export function categoryTone(code: string | null | undefined): PillTone {
  return known(code) ? CATEGORY_TONE[code] : 'neutral';
}

/** The chart colour for a category code; the OTHERS grey for null and unknown codes. */
export function categoryColor(code: string | null | undefined): string {
  return known(code) ? CATEGORY_COLOR[code] : CATEGORY_COLOR.OTHERS;
}
