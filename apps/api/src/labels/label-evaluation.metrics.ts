/**
 * The arithmetic of an evaluation run (docs/MANUAL-LABELING-PLAN.md, Tahap C). Plain functions, no
 * Nest and no database, so every figure the page shows is tested on its own.
 *
 *   accuracy          correct / evaluated, on the category. "Evaluated" is an item the classifier
 *                     answered; an item it failed on (error) or that had nothing to classify
 *                     (not_evaluable) is counted beside it, never as wrong.
 *   OTHERS reason     among evaluated items a person filed as OTHERS: how many the classifier also
 *                     filed as OTHERS with the same reason.
 *   recall            per expected category: correct / evaluated items expected in it.
 *   precision         per category: correct / evaluated items predicted in it.
 *   confusion         expected -> predicted pairs that differ, most frequent first.
 */

export const EVALUATION_MODES = ['with_examples', 'without_examples'] as const;
export type EvaluationMode = (typeof EVALUATION_MODES)[number];
export type ItemStatus = 'ok' | 'error' | 'not_evaluable';

export interface EvaluationItem {
  correction_id: string | null;
  mode: EvaluationMode;
  status: ItemStatus;
  expected_category: string;
  expected_others_reason: string | null;
  predicted_category: string | null;
  predicted_others_reason: string | null;
}

export interface CategoryFigures {
  category: string;
  /** Evaluated items a person filed in this category. */
  count: number;
  correct: number;
  recall: number | null;
  /** Evaluated items the classifier filed in this category. */
  predicted: number;
  precision: number | null;
}

export interface ModeMetrics {
  items: number;
  evaluated: number;
  correct: number;
  errors: number;
  not_evaluable: number;
  accuracy: number | null;
  others_reason: { expected: number; agreed: number; agreement: number | null };
  per_category: CategoryFigures[];
  confusion: Array<{ expected: string; predicted: string; count: number }>;
}

export type EvaluationSummary = Partial<Record<EvaluationMode, ModeMetrics>>;

export interface RunComparison {
  previous_id: string;
  previous_finished_at: string | null;
  /** This run's accuracy minus the previous run's, with examples. Null when either has none. */
  accuracy_delta: number | null;
  /** Corrections both runs classified, matched by id. */
  compared: number;
  right_to_wrong: string[];
  wrong_to_right: string[];
}

const ratio = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 10_000) / 10_000 : null);

/** Whether a classification agrees with the person: the category, and nothing else. */
export function isCorrect(expected: string, predicted: string | null): boolean {
  return predicted !== null && predicted === expected;
}

export function modeMetrics(items: readonly EvaluationItem[]): ModeMetrics {
  const evaluated = items.filter((item) => item.status === 'ok' && item.predicted_category);
  const correct = evaluated.filter((item) => isCorrect(item.expected_category, item.predicted_category));
  const others = evaluated.filter((item) => item.expected_category === 'OTHERS');
  const agreed = others.filter((item) => item.predicted_category === 'OTHERS' && item.predicted_others_reason === item.expected_others_reason);

  const categories = [...new Set([...evaluated.map((item) => item.expected_category), ...evaluated.map((item) => item.predicted_category!)])].sort();
  const per_category = categories.map((category): CategoryFigures => {
    const expected = evaluated.filter((item) => item.expected_category === category);
    const right = expected.filter((item) => item.predicted_category === category).length;
    const predicted = evaluated.filter((item) => item.predicted_category === category).length;
    return { category, count: expected.length, correct: right, recall: ratio(right, expected.length), predicted, precision: ratio(right, predicted) };
  }).sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));

  const pairs = new Map<string, { expected: string; predicted: string; count: number }>();
  for (const item of evaluated) {
    if (isCorrect(item.expected_category, item.predicted_category)) continue;
    const key = `${item.expected_category}>${item.predicted_category}`;
    const entry = pairs.get(key) ?? { expected: item.expected_category, predicted: item.predicted_category!, count: 0 };
    entry.count += 1;
    pairs.set(key, entry);
  }

  return {
    items: items.length,
    evaluated: evaluated.length,
    correct: correct.length,
    errors: items.filter((item) => item.status === 'error').length,
    not_evaluable: items.filter((item) => item.status === 'not_evaluable').length,
    accuracy: ratio(correct.length, evaluated.length),
    others_reason: { expected: others.length, agreed: agreed.length, agreement: ratio(agreed.length, others.length) },
    per_category,
    confusion: [...pairs.values()].sort((a, b) => b.count - a.count || `${a.expected}${a.predicted}`.localeCompare(`${b.expected}${b.predicted}`)),
  };
}

/** One set of figures per mode that has items. */
export function evaluationSummary(items: readonly EvaluationItem[]): EvaluationSummary {
  const summary: EvaluationSummary = {};
  for (const mode of EVALUATION_MODES) {
    const inMode = items.filter((item) => item.mode === mode);
    if (inMode.length) summary[mode] = modeMetrics(inMode);
  }
  return summary;
}

/**
 * This run against the previous finished one, with examples (the mode every run has): the
 * accuracy delta, and the corrections that changed from right to wrong or wrong to right. Only
 * corrections both runs classified are compared.
 */
export function compareRuns(
  current: { items: readonly EvaluationItem[]; summary: EvaluationSummary | null },
  previous: { id: string; finished_at: string | null; items: readonly EvaluationItem[]; summary: EvaluationSummary | null },
): RunComparison {
  const outcome = (items: readonly EvaluationItem[]) => new Map(items
    .filter((item) => item.mode === 'with_examples' && item.status === 'ok' && item.correction_id)
    .map((item) => [item.correction_id!, isCorrect(item.expected_category, item.predicted_category)]));
  const now = outcome(current.items);
  const before = outcome(previous.items);
  const right_to_wrong: string[] = [];
  const wrong_to_right: string[] = [];
  let compared = 0;
  for (const [id, right] of now) {
    if (!before.has(id)) continue;
    compared += 1;
    const wasRight = before.get(id)!;
    if (wasRight && !right) right_to_wrong.push(id);
    if (!wasRight && right) wrong_to_right.push(id);
  }
  const a = current.summary?.with_examples?.accuracy;
  const b = previous.summary?.with_examples?.accuracy;
  return {
    previous_id: previous.id,
    previous_finished_at: previous.finished_at,
    accuracy_delta: a != null && b != null ? Math.round((a - b) * 10_000) / 10_000 : null,
    compared,
    right_to_wrong: right_to_wrong.sort(),
    wrong_to_right: wrong_to_right.sort(),
  };
}
