/** The Monthly review tab of "Label corrections" (Phase 2, items 5 and 9): types and wording, without React. */
export type ThemeProposal = 'new' | 'existing' | 'none';
export type ReviewTheme = {
  title: string; why: string; proposal: ThemeProposal; category: string | null; conversations: number;
  examples: Array<{ conversation_id: string; text: string }>;
};
export type ReviewListItem = { month: string; reviewed_at: string | null };
export type MonthlyReview = {
  month: string; created_at: string;
  recap: {
    conversations: number; previous_conversations: number; others: number; previous_others: number;
    reasons: Array<{ reason: string; total: number; previous: number }>;
  };
  themes: ReviewTheme[] | null; themes_error: string | null;
  corrections: { approved: number; pending: number };
  suggestions: { open: number; threshold: number } | null;
  evaluation: { id: string; status: string; total: number; accuracy: number | null; accuracy_delta: number | null; still_wrong: number } | null;
  evaluation_skipped: string | null;
  reviewed_at: string | null; reviewed_by_email: string | null;
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-11" as "November 2026". */
export function monthName(month: string): string {
  const [year, index] = month.split('-');
  return `${MONTHS[Number(index) - 1] ?? month} ${year ?? ''}`.trim();
}

/** Others as a share of all conversations, "12%", or a dash for a month with none. */
export function shareOf(part: number, whole: number): string {
  return whole ? `${Math.round((part / whole) * 100)}%` : '—';
}

const SKIPPED: Record<string, string> = {
  disabled: 'The monthly evaluation is switched off on the server.',
  no_corrections: 'Not run: there are no approved corrections to check against yet.',
  unchanged: 'Not run: neither the live policy nor the approved corrections changed since the last evaluation.',
  busy: 'Not run: another evaluation was in progress.',
  failed: 'It could not be started.',
};

export function skippedNote(reason: string | null): string {
  return (reason && SKIPPED[reason]) || 'No evaluation was made for this month.';
}

export function proposalText(theme: Pick<ReviewTheme, 'proposal' | 'category'>): string {
  if (theme.proposal === 'new') return 'Could be a new category';
  if (theme.proposal === 'existing' && theme.category) return `Looks like ${theme.category}`;
  return 'No change proposed';
}
