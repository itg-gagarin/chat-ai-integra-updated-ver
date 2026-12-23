/**
 * The Evaluation tab of "Label corrections" (docs/MANUAL-LABELING-PLAN.md, Tahap C): types and the
 * wording of its figures, kept free of React so they are tested under Node (label-evaluation.test.ts).
 */
import type { Tone } from './conversation-thread.ts';
import { t } from '../i18n/t.ts';

export type RunStatus = 'queued' | 'running' | 'done' | 'cancelled' | 'interrupted' | 'failed';
export type EvaluationMode = 'with_examples' | 'without_examples';
export type PolicyRef = { kind: 'live' | 'draft'; version: number | null };

export type EvaluationRun = {
  id: string; status: RunStatus; policy: PolicyRef; compare_without_examples: boolean;
  corrections_available: number; total: number; capped: boolean; items_total: number; items_done: number;
  cancel_requested: boolean; started_by_email: string;
  created_at: string | null; started_at: string | null; finished_at: string | null;
  accuracy: number | null; accuracy_without_examples: number | null; error: string | null;
};

export type CategoryFigures = { category: string; count: number; correct: number; recall: number | null; predicted: number; precision: number | null };

export type ModeMetrics = {
  items: number; evaluated: number; correct: number; errors: number; not_evaluable: number; accuracy: number | null;
  others_reason: { expected: number; agreed: number; agreement: number | null };
  per_category: CategoryFigures[];
  confusion: Array<{ expected: string; predicted: string; count: number }>;
};

export type EvaluationItem = {
  correction_id: string | null; mode: EvaluationMode; status: 'ok' | 'error' | 'not_evaluable';
  message_text: string; language: string | null;
  expected: { category: string; others_reason: string | null };
  predicted: { category: string; others_reason: string | null; confidence: string | null } | null;
  examples: Array<{ id: string; similarity: number }>;
  error: string | null;
};

export type EvaluationDetail = EvaluationRun & {
  summary: Partial<Record<EvaluationMode, ModeMetrics>>;
  wrong: EvaluationItem[];
  errors: EvaluationItem[];
  comparison: {
    previous_id: string; previous_finished_at: string | null; previous_policy: PolicyRef;
    accuracy_delta: number | null; compared: number;
    right_to_wrong: EvaluationItem[]; wrong_to_right: EvaluationItem[];
  } | null;
};

export type EvaluationOptions = {
  cap: number;
  live: { version: number | null; source: string };
  drafts: Array<{ version: number; note: string | null; updated_at: string | null; created_by_email: string }>;
  active_run: EvaluationRun | null;
};

export type EvaluationEstimate = {
  policy: PolicyRef; corrections_available: number; corrections: number; capped: boolean;
  not_evaluable: number; evaluable: number; modes: number;
  classifier_calls: number; lookup_embeddings: number; knowledge_searches: number;
  tokens: { sample: number; average_input: number; average_output: number; input: number; output: number } | null;
};

export function isActiveRun(status: RunStatus | null | undefined): boolean {
  return status === 'queued' || status === 'running';
}

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  queued: t('Queued'), running: t('Running'), done: t('Done'), cancelled: t('Cancelled'), interrupted: t('Interrupted'), failed: t('Failed'),
};

export function runStatusTone(status: RunStatus): Tone {
  if (status === 'done') return 'emerald';
  if (status === 'running' || status === 'queued') return 'commit';
  if (status === 'failed') return 'red';
  return 'amber';
}

/** "Live policy v29", "Live policy (rule files)", "Draft v31". */
export function policyLabel(policy: PolicyRef): string {
  if (policy.kind === 'draft') return t('Draft v{0}', policy.version ?? '?');
  return policy.version ? t('Live policy v{0}', policy.version) : t('Live policy (rule files)');
}

/** A share as a percentage with one decimal; "—" when there is nothing to measure. */
export function formatShare(value: number | null | undefined): string {
  return value == null ? '—' : `${(value * 100).toFixed(1)}%`;
}

/** An accuracy change in percentage points: "+8.3 pts", "−50.0 pts", "No change". */
export function formatDelta(delta: number | null | undefined): string {
  if (delta == null) return '—';
  const points = Math.round(delta * 1000) / 10;
  if (points === 0) return t('No change');
  return t('{0}{1} pts', points > 0 ? '+' : '−', Math.abs(points).toFixed(1));
}

export function deltaTone(delta: number | null | undefined): 'emerald' | 'red' | 'neutral' {
  if (delta == null || Math.round(delta * 1000) === 0) return 'neutral';
  return delta > 0 ? 'emerald' : 'red';
}

/** "123 of 400" items, and the share for a progress bar (0..100). */
export function progress(run: Pick<EvaluationRun, 'items_done' | 'items_total'>): { label: string; percent: number } {
  const percent = run.items_total > 0 ? Math.min(100, Math.round((run.items_done / run.items_total) * 100)) : 0;
  return { label: t('{0} of {1}', run.items_done.toLocaleString(), run.items_total.toLocaleString()), percent };
}

/** The lines of the confirmation before a run: what it will call, and what that is likely to cost. */
export function estimateLines(estimate: EvaluationEstimate): string[] {
  const lines = [
    t('{0} of {1} corrections can be classified', estimate.evaluable.toLocaleString(), estimate.corrections.toLocaleString())
      + (estimate.not_evaluable ? t('; {0} have no text and are skipped.', estimate.not_evaluable.toLocaleString()) : '.'),
    t('{0} classifier calls{1}.', estimate.classifier_calls.toLocaleString(), estimate.modes === 2 ? t(', half of them without examples') : ''),
    t('{0} embedding calls: {1} example lookups and up to {2} knowledge-base searches.', (estimate.lookup_embeddings + estimate.knowledge_searches).toLocaleString(), estimate.lookup_embeddings.toLocaleString(), estimate.knowledge_searches.toLocaleString()),
  ];
  if (estimate.capped) lines.unshift(t('Only the newest {0} of {1} approved corrections are evaluated.', estimate.corrections.toLocaleString(), estimate.corrections_available.toLocaleString()));
  lines.push(estimate.tokens
    ? t('About {0} input and {1} output tokens, from the average of the last {2} live classifications. Examples make each prompt somewhat longer.', estimate.tokens.input.toLocaleString(), estimate.tokens.output.toLocaleString(), estimate.tokens.sample.toLocaleString())
    : t('Too few recent classifications record their tokens to estimate them, so only the call counts are shown.'));
  return lines;
}

/**
 * What a result says when it used no labelled example. In the comparison mode examples were
 * switched off on purpose; only with examples does an empty list mean none was close enough.
 * Null when examples were used: the list itself is shown.
 */
export function noExamplesNote(item: Pick<EvaluationItem, 'mode' | 'examples'>): string | null {
  if (item.mode === 'without_examples') return t('Examples switched off for this run');
  return item.examples.length ? null : t('No labelled examples were close enough');
}

/** Which tab of the Label corrections page is open, from the URL. */
export function correctionsTab(params: URLSearchParams): 'review' | 'evaluation' | 'suggestions' | 'monthly' {
  const tab = params.get('tab');
  return tab === 'evaluation' || tab === 'suggestions' || tab === 'monthly' ? tab : 'review';
}
