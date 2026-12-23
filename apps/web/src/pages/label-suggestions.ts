/**
 * The Suggestions tab of "Label corrections" (docs/MANUAL-LABELING-PLAN.md, Tahap D): types and the
 * decisions behind each suggestion card, kept free of React so they are tested under Node
 * (label-suggestions.test.ts).
 */
import type { Tone } from './conversation-thread.ts';
import { labelText } from './inbox/manual-label.ts';
import { t } from '../i18n/t.ts';

export type Label = { category: string; others_reason: string | null };
export type Wording = { why: string; test: string; source: 'model' | 'template'; generated_at: string };

export type Suggestion = {
  id: string; key: string; ai: Label; human: Label; count: number;
  status: 'open' | 'added' | 'dismissed'; hidden: boolean; new_since_action: number;
  wording: Wording | null; draft_version: number | null; acted_by_email: string | null; acted_at: string | null;
  notes: string[];
  representatives: Array<{ correction_id: string; text: string; language: string }>;
  proposes: { definition: string; discriminator: { pair: [string, string]; exists: boolean } | null };
  evaluation: { run_id: string; evaluated: number; still_wrong: number } | null;
};

export type SuggestionList = {
  threshold: number; draft: { version: number } | null;
  latest_evaluation: { id: string; finished_at: string | null } | null;
  groups: Suggestion[]; hidden: number;
};

export type PolicyExample = { text: string; language: string; category?: string; why: string };
export type SuggestionPreview = {
  target: { kind: 'draft'; version: number } | { kind: 'new_draft'; from_version: number | null };
  definition: { category: string; examples: PolicyExample[] };
  discriminator: { pair: [string, string]; mode: 'append' | 'create'; test: string; examples: PolicyExample[] } | null;
  discriminator_note: string | null;
  skipped: string[];
  valid: boolean;
  issues: Array<{ document: string; path: string; message: string }>;
};

export type SuggestionForm = {
  examples: Array<{ correction_id: string | null; text: string; language: string; include: boolean }>;
  why: string;
  test: string;
};

export const EXAMPLE_MAX_LENGTH = 600;
export const WHY_MAX_LENGTH = 400;
export const TEST_MAX_LENGTH = 1200;

/** "SALES → OTHERS / Spam or unrelated pitch". */
export function pairLabel(suggestion: Pick<Suggestion, 'ai' | 'human'>): string {
  return `${labelText(suggestion.ai)} → ${labelText(suggestion.human)}`;
}

/** Whether adding needs a test question: only to create a discriminator for a pair that has none. */
export function needsTest(suggestion: Pick<Suggestion, 'proposes'>): boolean {
  return Boolean(suggestion.proposes.discriminator && !suggestion.proposes.discriminator.exists);
}

/** The form starts from the representative texts, all ticked, and the stored wording when there is one. */
export function initialForm(suggestion: Pick<Suggestion, 'representatives' | 'wording'>): SuggestionForm {
  return {
    examples: suggestion.representatives.map((entry) => ({ correction_id: entry.correction_id, text: entry.text, language: entry.language, include: true })),
    why: suggestion.wording?.why ?? '',
    test: suggestion.wording?.test ?? '',
  };
}

/** What is wrong with the form before it is previewed or added; empty when nothing is. */
export function formProblems(form: SuggestionForm): string[] {
  const problems: string[] = [];
  const included = form.examples.filter((example) => example.include);
  if (!included.length) problems.push(t('Tick at least one example.'));
  if (included.some((example) => !example.text.trim())) problems.push(t('An example you ticked is empty.'));
  if (included.some((example) => example.text.trim().length > EXAMPLE_MAX_LENGTH)) problems.push(t('Keep each example to {0} characters.', EXAMPLE_MAX_LENGTH));
  if (!form.why.trim()) problems.push(t('Write why these messages belong where staff put them, or draft the wording.'));
  if (form.why.trim().length > WHY_MAX_LENGTH) problems.push(t('Keep the reason to {0} characters.', WHY_MAX_LENGTH));
  if (form.test.trim().length > TEST_MAX_LENGTH) problems.push(t('Keep the test question to {0} characters.', TEST_MAX_LENGTH));
  return problems;
}

/** The request body: the ticked examples only, the test question only when it is used. */
export function formPayload(form: SuggestionForm, suggestion: Pick<Suggestion, 'proposes'>) {
  return {
    examples: form.examples.filter((example) => example.include)
      .map((example) => ({ correction_id: example.correction_id, text: example.text.trim(), language: example.language })),
    why: form.why.trim(),
    ...(needsTest(suggestion) && form.test.trim() ? { test: form.test.trim() } : {}),
  };
}

/** The status line of a card. Null for an open suggestion nobody has acted on. */
export function suggestionState(suggestion: Pick<Suggestion, 'status' | 'draft_version' | 'new_since_action'>): { label: string; tone: Tone } | null {
  const since = suggestion.new_since_action ? t(' · {0} new since', suggestion.new_since_action) : '';
  if (suggestion.status === 'added') return { label: t('Added to draft v{0}{1}', suggestion.draft_version ?? '?', since), tone: 'emerald' };
  if (suggestion.status === 'dismissed') return { label: t('Dismissed{0}', since), tone: 'neutral' };
  return null;
}

/** Which draft an addition goes to, in words. */
export function targetLabel(target: SuggestionPreview['target']): string {
  if (target.kind === 'draft') return t('Adds to the open draft v{0}.', target.version);
  return t('Creates a new draft from the live policy{0}. Nothing is published.', target.from_version ? ` v${target.from_version}` : '');
}

/** "SALES vs OTHERS discriminator: 2 examples added to the existing one". */
export function discriminatorLine(preview: Pick<SuggestionPreview, 'discriminator' | 'discriminator_note'>): string | null {
  if (preview.discriminator) {
    const count = preview.discriminator.examples.length;
    return t('{0} discriminator: {1} example{2} {3}.', preview.discriminator.pair.join(' vs '), count, count === 1 ? '' : 's', preview.discriminator.mode === 'create' ? t('in a new discriminator') : t('added to the existing one'));
  }
  return preview.discriminator_note;
}
