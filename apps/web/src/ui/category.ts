/**
 * The one colour each category wears everywhere: its label, its bar in a chart, its row in a list.
 * Plain TypeScript, so modules tested under Node can import it (with the `.ts` extension). Codes are
 * data from the API and are never translated.
 */
const HUES: Readonly<Record<string, string>> = {
  SALES: 'green', SUPPLIER: 'brown', HR: 'blue', JOB: 'violet', EXIM: 'teal',
  INTERNAL_AUDIT: 'pink', FINANCE: 'yellow', USED_GOODS: 'clay', OTHERS: 'stone', GENERAL: 'stone',
};
const SPARE = ['clay', 'teal', 'violet', 'pink', 'yellow', 'blue'] as const;

/** The category's full colour, as a CSS variable that follows the theme. A category added in Settings keeps one of the same colours by its code. */
export function categoryColor(code: string | null | undefined): string {
  if (!code) return 'var(--cat-stone)';
  if (Object.prototype.hasOwnProperty.call(HUES, code)) return `var(--cat-${HUES[code]})`;
  let sum = 0;
  for (const letter of code) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0;
  return `var(--cat-${SPARE[sum % SPARE.length]})`;
}
