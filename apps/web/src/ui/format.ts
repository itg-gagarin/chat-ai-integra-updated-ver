/**
 * Dates and times the way the design system writes them: ISO dates, 24-hour times, no month
 * names, no AM/PM, so columns line up with tabular figures. Always the browser's local time zone.
 * Plain TypeScript with no React, so modules tested under Node can import it (with the `.ts`
 * extension).
 *
 *   formatClock     "13:15"
 *   formatDate      "2026-10-23"
 *   formatDateTime  "2026-10-23 13:15"
 *   formatRecent    "13:15" today, "2026-10-21" before that (compact list columns)
 *
 * Every helper takes an ISO string, epoch milliseconds or a Date, and returns "—" for null,
 * undefined or an unparseable value. File names (exports, downloads) do not use these.
 */
export type DateInput = string | number | Date | null | undefined;

export const NO_DATE = '—';

const pad = (value: number) => String(value).padStart(2, '0');

function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const clock = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const day = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** "13:15" — 24-hour local time. */
export function formatClock(value: DateInput): string {
  const date = toDate(value);
  return date ? clock(date) : NO_DATE;
}

/** "2026-10-23" — ISO local date. */
export function formatDate(value: DateInput): string {
  const date = toDate(value);
  return date ? day(date) : NO_DATE;
}

/** "2026-10-23 13:15" — ISO local date and 24-hour time. */
export function formatDateTime(value: DateInput): string {
  const date = toDate(value);
  return date ? `${day(date)} ${clock(date)}` : NO_DATE;
}

/**
 * The compact time for list columns: "13:15" when it is today, the ISO date otherwise. Pair it
 * with `formatDateTime` in a tooltip. `now` is a parameter so the rule can be tested.
 */
export function formatRecent(value: DateInput, now: Date = new Date()): string {
  const date = toDate(value);
  if (!date) return NO_DATE;
  return day(date) === day(now) ? clock(date) : day(date);
}
