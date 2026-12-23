/**
 * The form side of Settings, Email channel, Email rules. Mirrors the server's EmailRulesSchema
 * (apps/api/src/email/email-rules.ts): the same limits, so the form refuses what the server would.
 */
import { FORWARD_RECIPIENT_PATTERN, normalizeAddress } from './forward-recipients.ts';
import { t } from '../../i18n/t.ts';

export type EmailQuestion = { key: string; label: string; ask: { id: string; en: string }; on: boolean };
export type EmailTeam = {
  flow: 'collect' | 'once'; signature: string; cc: string[]; cc_pic: boolean; guidance: string; questions: EmailQuestion[];
};
export type EmailRules = {
  language: 'id_or_en' | 'en'; wording: 'ai' | 'fixed'; max_replies: number; idle_hours: number; stop_after_staff: boolean;
  cc: string[]; sorting: string; guidance: string;
  project: { on: boolean; description: string; cc: string[] };
  complaint: { questions: EmailQuestion[]; guidance: string };
  categories: Record<string, EmailTeam>;
};

export const MAX_COPIES = 10;
export const MAX_QUESTIONS = 15;
export const EMPTY_TEAM: EmailTeam = { flow: 'once', signature: '', cc: [], cc_pic: true, guidance: '', questions: [] };

export const FLOWS: Array<{ value: EmailTeam['flow']; label: string }> = [
  { value: 'collect', label: t('After the questions are answered') },
  { value: 'once', label: t('At once, with one answer') },
];

export function copyProblem(raw: string, list: readonly string[]): string | null {
  const address = normalizeAddress(raw);
  if (!address) return t('Enter an email address');
  if (address.length > 254 || !FORWARD_RECIPIENT_PATTERN.test(address)) return t('{0} is not a valid email address', address);
  if (list.includes(address)) return t('Already in the list');
  return list.length >= MAX_COPIES ? t('Add at most {0} addresses', MAX_COPIES) : null;
}

/** A name the answers are stored under. It is made once: renaming a question keeps its answers. */
export function questionKey(label: string, taken: readonly string[]): string {
  const base = label.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 34).replace(/_+$/, '') || 'question';
  let key = base;
  for (let number = 2; taken.includes(key); number += 1) key = `${base}_${number}`;
  return key;
}

export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return [...list];
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

const whole = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;

/** What keeps one list of questions from being saved. */
export const questionsProblem = (questions: EmailQuestion[]): string | null =>
  questions.some((entry) => !entry.label.trim() || !entry.ask.id.trim() || !entry.ask.en.trim()) ? t('Every question needs a name and both wordings.') : null;

/** What keeps the rules from being saved, by the part of the form it is in. */
export function rulesProblems(rules: EmailRules): Record<string, string> {
  const problems: Record<string, string> = {};
  if (!whole(rules.max_replies, 1, 5)) problems.max_replies = t('From 1 to 5');
  if (!whole(rules.idle_hours, 1, 168)) problems.idle_hours = t('From 1 to 168 hours');
  const check = (part: string, questions: EmailQuestion[]) => {
    const found = questionsProblem(questions);
    if (found) problems[part] = found;
  };
  check('COMPLAINT', rules.complaint.questions);
  for (const [code, team] of Object.entries(rules.categories)) check(code, team.questions);
  return problems;
}

/** The order of the categories does not matter; the order of the questions does. */
export function sameRules(a: EmailRules, b: EmailRules): boolean {
  const flat = (value: unknown): unknown => Array.isArray(value) ? value.map(flat)
    : value && typeof value === 'object' ? Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)).map(([key, entry]) => [key, flat(entry)]) : value;
  return JSON.stringify(flat(a)) === JSON.stringify(flat(b));
}
