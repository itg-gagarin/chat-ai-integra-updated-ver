import { z } from 'zod';

/**
 * The monthly review's decisions (Phase 2, items 5 and 9): which month is due, what the model may
 * answer about OTHERS, and when the evaluation has nothing new to measure. No database, no model.
 */

/** Months are counted on the clock the team works by, like Overview. Jakarta has no daylight saving. */
const JAKARTA_OFFSET_MS = 7 * 3_600_000;
export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The last month that has ended at `now`, as YYYY-MM. */
export function finishedMonth(now: Date): string {
  const local = new Date(now.getTime() + JAKARTA_OFFSET_MS);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

export function shiftMonth(month: string, by: number): string {
  const [year, index] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, index - 1 + by, 1)).toISOString().slice(0, 7);
}

/** The first moment of a month in Jakarta. The month runs until the next one's. */
export const monthStart = (month: string): string => `${month}-01T00:00:00+07:00`;

/** Reasons worth grouping. A greeting, spam, an OTP or a bare file never asks for a new route. */
export const GROUPED_REASONS = ['out_of_scope', 'unclear'] as const;
/** What one grouping reads: the newest conversations of the month, and this much of each. */
export const THEME_MESSAGES = 150;
export const THEME_TEXT = 300;
/** Fewer conversations than this is a one-off, not something that keeps coming back. */
export const THEME_MIN = 3;
const THEME_MAX = 8;

export interface ReviewTheme {
  title: string;
  why: string;
  /** new: a category nobody has. existing: one of the policy's, whose description may miss these. none: leave it. */
  proposal: 'new' | 'existing' | 'none';
  category: string | null;
  conversation_ids: string[];
}

export const THEMES_JSON_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['themes'],
  properties: {
    themes: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['title', 'why', 'proposal', 'category', 'messages'],
        properties: {
          title: { type: 'string' }, why: { type: 'string' },
          proposal: { type: 'string', enum: ['new', 'existing', 'none'] },
          category: { anyOf: [{ type: 'string' }, { type: 'null' }] },
          messages: { type: 'array', items: { type: 'integer' } },
        },
      },
    },
  },
};

export const ThemesSchema = z.object({
  themes: z.array(z.object({
    title: z.string(), why: z.string(), proposal: z.enum(['new', 'existing', 'none']), category: z.string().nullable(),
    messages: z.array(z.number().int()),
  })),
});

const line = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * What the model proposed, held to what it was shown: a message counts once, a number that was
 * never given is dropped, a group under THEME_MIN is no pattern, and "existing" must name a
 * category the policy has.
 */
export function cleanThemes(answer: z.infer<typeof ThemesSchema>, ids: string[], categories: string[]): ReviewTheme[] {
  const used = new Set<number>();
  return answer.themes.flatMap((theme) => {
    const title = line(theme.title, 80);
    const messages = [...new Set(theme.messages)].filter((index) => index >= 1 && index <= ids.length && !used.has(index));
    if (!title || messages.length < THEME_MIN) return [];
    messages.forEach((index) => used.add(index));
    const known = theme.proposal === 'existing' && theme.category !== null && theme.category !== 'OTHERS' && categories.includes(theme.category);
    return [{
      title, why: line(theme.why, 240),
      proposal: theme.proposal === 'existing' && !known ? 'none' as const : theme.proposal,
      category: known ? theme.category : null,
      conversation_ids: messages.map((index) => ids[index - 1]!),
    }];
  }).sort((a, b) => b.conversation_ids.length - a.conversation_ids.length).slice(0, THEME_MAX);
}

export type EvaluationSkip = 'disabled' | 'no_corrections' | 'unchanged' | 'busy' | 'failed';

/** Why the month's evaluation would tell nothing new, or null to run it. Each run costs model calls. */
export function evaluationSkip(input: {
  corrections: number; policy_version: number | null;
  last: { policy_version: number | null; created_at: Date } | null; last_correction_change: Date | null;
}): EvaluationSkip | null {
  if (!input.corrections) return 'no_corrections';
  const { last } = input;
  const changed = !last || last.policy_version !== input.policy_version
    || (input.last_correction_change !== null && input.last_correction_change > last.created_at);
  return changed ? null : 'unchanged';
}
