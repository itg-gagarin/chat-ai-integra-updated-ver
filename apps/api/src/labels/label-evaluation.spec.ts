import 'reflect-metadata';
import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException, type ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthPrincipal } from '../auth/auth-token.service';
import type { AdminRole } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ClassifierService } from '../classifier/classifier.service';
import { AdminGuard } from '../rules/admin.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { LabelEvaluationController } from './label-evaluation.controller';
import { compareRuns, evaluationSummary, modeMetrics, type EvaluationItem } from './label-evaluation.metrics';
import { EVALUATION_CAP, LabelEvaluationService, StartEvaluationSchema, notEvaluable } from './label-evaluation.service';

/**
 * The evaluation set, Tahap C (docs/MANUAL-LABELING-PLAN.md §3.6). The classifier and the database
 * are scripted; nothing reaches a model, a gateway or a mailbox.
 */

afterEach(() => vi.restoreAllMocks());

const ACTOR = { id: '44444444-4444-4444-8444-444444444444', email: 'sari@example.test', name: 'Sari' };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const item = (patch: Partial<EvaluationItem>): EvaluationItem => ({
  correction_id: id(1), mode: 'with_examples', status: 'ok', expected_category: 'SALES', expected_others_reason: null,
  predicted_category: 'SALES', predicted_others_reason: null, ...patch,
});

describe('the metrics', () => {
  const items: EvaluationItem[] = [
    item({ correction_id: id(1) }),
    item({ correction_id: id(2) }),
    item({ correction_id: id(3), predicted_category: 'SUPPLIER' }),
    item({ correction_id: id(4), expected_category: 'SUPPLIER', predicted_category: 'SUPPLIER' }),
    item({ correction_id: id(5), expected_category: 'OTHERS', expected_others_reason: 'spam', predicted_category: 'OTHERS', predicted_others_reason: 'spam' }),
    item({ correction_id: id(6), expected_category: 'OTHERS', expected_others_reason: 'spam', predicted_category: 'OTHERS', predicted_others_reason: 'unclear' }),
    item({ correction_id: id(7), expected_category: 'OTHERS', expected_others_reason: 'greeting', predicted_category: 'SALES' }),
    item({ correction_id: id(8), status: 'error', predicted_category: null }),
    item({ correction_id: id(9), status: 'not_evaluable', predicted_category: null }),
  ];

  it('counts accuracy over what the classifier answered, with errors and non-evaluable items beside it', () => {
    const metrics = modeMetrics(items);
    expect(metrics).toMatchObject({ items: 9, evaluated: 7, correct: 5, errors: 1, not_evaluable: 1, accuracy: 0.7143 });
  });

  it('measures OTHERS-reason agreement among items a person filed as OTHERS', () => {
    expect(modeMetrics(items).others_reason).toEqual({ expected: 3, agreed: 1, agreement: 0.3333 });
  });

  it('gives recall and precision per category', () => {
    const byCategory = Object.fromEntries(modeMetrics(items).per_category.map((entry) => [entry.category, entry]));
    // SALES: 3 expected, 2 right; predicted SALES 3 times (two right, one OTHERS->SALES).
    expect(byCategory.SALES).toEqual({ category: 'SALES', count: 3, correct: 2, recall: 0.6667, predicted: 3, precision: 0.6667 });
    expect(byCategory.SUPPLIER).toEqual({ category: 'SUPPLIER', count: 1, correct: 1, recall: 1, predicted: 2, precision: 0.5 });
    expect(byCategory.OTHERS).toEqual({ category: 'OTHERS', count: 3, correct: 2, recall: 0.6667, predicted: 2, precision: 1 });
  });

  it('lists confusion pairs, most frequent first', () => {
    const confusion = modeMetrics([...items, item({ correction_id: id(10), predicted_category: 'SUPPLIER' })]).confusion;
    expect(confusion).toEqual([
      { expected: 'SALES', predicted: 'SUPPLIER', count: 2 },
      { expected: 'OTHERS', predicted: 'SALES', count: 1 },
    ]);
  });

  it('has no accuracy rather than zero when nothing was evaluated, and one set of figures per mode', () => {
    expect(modeMetrics([item({ status: 'not_evaluable', predicted_category: null })]).accuracy).toBeNull();
    const summary = evaluationSummary([item({}), item({ mode: 'without_examples', predicted_category: 'HR' })]);
    expect(summary.with_examples?.accuracy).toBe(1);
    expect(summary.without_examples?.accuracy).toBe(0);
  });

  it('compares a run with the previous one: the accuracy delta and what changed, matched by correction', () => {
    const before = [item({ correction_id: id(1) }), item({ correction_id: id(2), predicted_category: 'HR' }), item({ correction_id: id(3) })];
    const now = [item({ correction_id: id(1), predicted_category: 'HR' }), item({ correction_id: id(2) }), item({ correction_id: id(3) }), item({ correction_id: id(4) })];
    const comparison = compareRuns(
      { items: now, summary: evaluationSummary(now) },
      { id: 'previous', finished_at: '2026-11-03T00:00:00.000Z', items: before, summary: evaluationSummary(before) },
    );
    expect(comparison).toEqual({
      previous_id: 'previous', previous_finished_at: '2026-11-03T00:00:00.000Z',
      accuracy_delta: 0.0833, compared: 3, right_to_wrong: [id(1)], wrong_to_right: [id(2)],
    });
  });
});

describe('what can be evaluated', () => {
  it('is any text a person wrote, not an empty one or only the markers of files', () => {
    expect(notEvaluable('')).toBe(true);
    expect(notEvaluable('   ')).toBe(true);
    expect(notEvaluable('[image]\n[document: po.pdf]')).toBe(true);
    expect(notEvaluable('[image] ini contoh barangnya')).toBe(false);
    expect(notEvaluable('mau pesan pintu')).toBe(false);
  });
});

interface Correction { id: string; message_text: string; language: string; human_category: string; human_others_reason: string | null }

/** An in-memory model of the two evaluation tables and the reads the service makes. */
function harness(options: {
  corrections?: Correction[];
  available?: number;
  activeRun?: boolean;
  raceOnInsert?: boolean;
  classify?: (input: Record<string, unknown>) => Promise<unknown>;
  cancelAfter?: number;
  sample?: { calls: number; input: number; output: number };
  usable?: number;
  draft?: { status: string; categories: unknown } | null;
} = {}) {
  const corrections = options.corrections ?? [];
  const runs: Array<Record<string, unknown>> = [];
  const results: Array<Record<string, unknown>> = [];
  const statements: string[] = [];
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    statements.push(sql);
    if (sql.startsWith('SELECT 1 FROM label_evaluations')) return { rows: options.activeRun ? [{}] : [], rowCount: options.activeRun ? 1 : 0 };
    if (sql.includes('AS available FROM label_corrections')) return { rows: [{ available: options.available ?? corrections.length }] };
    if (sql.includes('human_others_reason FROM label_corrections')) return { rows: corrections.slice(0, Number(values[0])) };
    if (sql.includes('AS usable FROM label_corrections')) return { rows: [{ usable: options.usable ?? 0 }] };
    if (sql.includes('FROM llm_calls')) return { rows: [options.sample ?? { calls: 0, input: null, output: null }] };
    if (sql.startsWith('INSERT INTO label_evaluations')) {
      if (options.raceOnInsert) throw Object.assign(new Error('duplicate key'), { code: '23505' });
      runs.push({
        id: values[0], status: 'queued', policy_kind: values[1], policy_version: values[2], compare_without_examples: values[3],
        corrections_available: values[4], total: values[5], items_total: values[6], items_done: 0, cancel_requested: false,
        started_by_email: values[8], created_at: '2026-11-04T05:00:00.000Z', started_at: null, finished_at: null, summary: null, error: null,
      });
      return { rows: [], rowCount: 1 };
    }
    const run = runs.find((entry) => entry.id === values[0]);
    if (sql.includes(`SET status = 'running'`)) { run!.status = 'running'; return { rows: [], rowCount: 1 }; }
    if (sql.includes('SELECT cancel_requested')) {
      if (options.cancelAfter !== undefined && Number(run!.items_done) >= options.cancelAfter) run!.cancel_requested = true;
      return { rows: [{ cancel_requested: run!.cancel_requested }] };
    }
    if (sql.includes('SET cancel_requested = true')) {
      if (!run || !['queued', 'running'].includes(String(run.status))) return { rows: [], rowCount: 0 };
      run.cancel_requested = true;
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO label_evaluation_results')) {
      results.push({
        evaluation_id: values[0], correction_id: values[1], mode: values[2], status: values[3], message_text: values[4], language: values[5],
        expected_category: values[6], expected_others_reason: values[7], predicted_category: values[8], predicted_others_reason: values[9],
        predicted_confidence: values[10], correct: values[11], examples: JSON.parse(String(values[12])), error: values[13],
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('items_done = items_done + 1')) { run!.items_done = Number(run!.items_done) + 1; return { rows: [], rowCount: 1 }; }
    if (sql.includes('FROM label_evaluation_results WHERE evaluation_id = $1')) return { rows: results.filter((row) => row.evaluation_id === values[0]) };
    if (sql.includes('SET status = $2, finished_at = clock_timestamp(), summary')) {
      Object.assign(run!, { status: values[1], finished_at: '2026-11-04T05:10:00.000Z', summary: JSON.parse(String(values[2])) });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes(`SET status = 'failed'`)) { Object.assign(run!, { status: 'failed', error: values[1] }); return { rows: [], rowCount: 1 }; }
    if (sql.includes('FROM label_evaluations WHERE id = $1')) return { rows: run ? [run] : [] };
    if (sql.includes(`WHERE status = 'done' AND policy_kind`)) return { rows: [] };
    if (sql.includes(`SET status = 'interrupted'`)) return { rows: [{ id: id(99) }] };
    throw new Error(`unexpected statement: ${sql}`);
  });
  const classifier = {
    classifyMessage: vi.fn(options.classify ?? (async () => ({
      category: 'SALES', others_reason: null, confidence: 'high', labelled_examples: [{ id: id(50), similarity: 0.8 }],
    }))),
  };
  const registry = { activePolicy: () => ({ version: 29, source: 'DATABASE' }), getPolicy: () => ({ categories: {} }) };
  const store = {
    findByVersion: vi.fn(async (version: number) => (options.draft === null ? null : options.draft
      ? { version, status: options.draft.status, snapshot: { categories: options.draft.categories } } : null)),
    listVersions: vi.fn(async () => []),
  };
  const llm = { embeddingModel: () => 'fake-model' };
  const service = new LabelEvaluationService({ query } as never, classifier as never, registry as never, store as never, llm as never);
  return { service, classifier, store, runs, results, statements, query };
}

const corrections = (texts: string[]): Correction[] => texts.map((text, index) => ({
  id: id(index + 1), message_text: text, language: 'id', human_category: 'SALES', human_others_reason: null,
}));

describe('a run', () => {
  it('classifies each correction from its text with its own id left out of the examples (leave-one-out)', async () => {
    const { service, classifier, results, runs } = harness({ corrections: corrections(['mau pesan pintu', 'butuh kusen']) });
    const run = await service.start(StartEvaluationSchema.parse({}), ACTOR);
    await service.whenIdle();
    expect(run).toMatchObject({ status: 'queued', policy: { kind: 'live', version: 29 }, total: 2, items_total: 2, capped: false });
    for (const [index, call] of classifier.classifyMessage.mock.calls.entries()) {
      const input = call[0] as Record<string, unknown>;
      expect(input).toMatchObject({ strict: true, evaluation: true, examples_disabled: false });
      expect(input.exclude_example_ids).toEqual([id(index + 1)]);
      expect(input).not.toHaveProperty('policy_override');
      expect(input).not.toHaveProperty('attachment');
      expect(input).not.toHaveProperty('history');
    }
    expect(results.map((row) => row.correction_id)).toEqual([id(1), id(2)]);
    expect(results.every((row) => !(row.examples as Array<{ id: string }>).some((example) => example.id === row.correction_id))).toBe(true);
    expect(runs[0]).toMatchObject({ status: 'done', items_done: 2, summary: { with_examples: { accuracy: 1, evaluated: 2 } } });
  });

  it('counts a correction with no text, or only file markers, as not evaluable, without calling the classifier', async () => {
    const { service, classifier, results, runs } = harness({ corrections: corrections(['', '[image]', 'mau pesan pintu']) });
    await service.start(StartEvaluationSchema.parse({}), ACTOR);
    await service.whenIdle();
    expect(classifier.classifyMessage).toHaveBeenCalledOnce();
    expect(results.map((row) => row.status)).toEqual(['not_evaluable', 'not_evaluable', 'ok']);
    expect(runs[0]!.summary).toMatchObject({ with_examples: { not_evaluable: 2, evaluated: 1, accuracy: 1 } });
  });

  it('classifies a second time without examples when the comparison is asked for', async () => {
    const { service, classifier, results } = harness({ corrections: corrections(['mau pesan pintu']) });
    await service.start(StartEvaluationSchema.parse({ compare_without_examples: true }), ACTOR);
    await service.whenIdle();
    expect(classifier.classifyMessage.mock.calls.map(([input]) => (input as { examples_disabled: boolean }).examples_disabled).sort()).toEqual([false, true]);
    expect(results.map((row) => row.mode).sort()).toEqual(['with_examples', 'without_examples']);
  });

  it('retries a failed classification once, then records it as an error and carries on', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    let calls = 0;
    const { service, results, runs } = harness({
      corrections: corrections(['satu', 'dua']),
      classify: async (input) => {
        calls += 1;
        if ((input.exclude_example_ids as string[])[0] === id(1)) throw new Error('Anthropic 529: overloaded');
        return { category: 'SALES', others_reason: null, confidence: 'high', labelled_examples: [] };
      },
    });
    await service.start(StartEvaluationSchema.parse({}), ACTOR);
    await service.whenIdle();
    expect(calls).toBe(3);
    expect(results.find((row) => row.correction_id === id(1))).toMatchObject({ status: 'error', error: 'Anthropic 529: overloaded', predicted_category: null, correct: null });
    expect(runs[0]).toMatchObject({ status: 'done', summary: { with_examples: { errors: 1, evaluated: 1 } } });
  });

  it('takes at most the newest 500 corrections and says it was capped', async () => {
    const many = corrections(Array.from({ length: 501 }, (_, index) => `pesan ${index}`));
    const { service, query } = harness({ corrections: many, available: 501, classify: async () => ({ category: 'SALES', confidence: 'high' }) });
    const run = await service.start(StartEvaluationSchema.parse({}), ACTOR);
    await service.whenIdle();
    expect(EVALUATION_CAP).toBe(500);
    expect(run).toMatchObject({ total: 500, corrections_available: 501, capped: true, items_total: 500 });
    const [sql, values] = query.mock.calls.find(([text]) => String(text).includes('human_others_reason FROM label_corrections'))!;
    expect(sql).toContain("status = 'approved' AND superseded_by IS NULL AND undone_at IS NULL");
    expect(sql).toContain('ORDER BY created_at DESC, id DESC LIMIT $1');
    expect(values).toEqual([500]);
  });

  it('classifies against a chosen draft, and refuses a version that is not a draft', async () => {
    const categories = { version: '2.0', categories: { id: 'draft-categories' } };
    const draft = harness({ corrections: corrections(['mau pesan pintu']), draft: { status: 'DRAFT', categories } });
    const run = await draft.service.start(StartEvaluationSchema.parse({ policy_version: 31 }), ACTOR);
    await draft.service.whenIdle();
    expect(run.policy).toEqual({ kind: 'draft', version: 31 });
    expect(draft.classifier.classifyMessage.mock.calls[0]![0]).toMatchObject({ policy_override: categories });
    await expect(harness({ corrections: corrections(['x']), draft: { status: 'PUBLISHED', categories } }).service.start(StartEvaluationSchema.parse({ policy_version: 29 }), ACTOR))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(harness({ corrections: corrections(['x']), draft: null }).service.start(StartEvaluationSchema.parse({ policy_version: 99 }), ACTOR))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('runs one at a time: 409 while one is queued or running, and when two starts race', async () => {
    await expect(harness({ corrections: corrections(['x']), activeRun: true }).service.start(StartEvaluationSchema.parse({}), ACTOR))
      .rejects.toBeInstanceOf(ConflictException);
    await expect(harness({ corrections: corrections(['x']), raceOnInsert: true }).service.start(StartEvaluationSchema.parse({}), ACTOR))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses to start with nothing approved', async () => {
    await expect(harness({ corrections: [] }).service.start(StartEvaluationSchema.parse({}), ACTOR)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('stops after the items in flight when cancelled, and keeps what it has', async () => {
    const { service, results, runs } = harness({ corrections: corrections(Array.from({ length: 10 }, (_, index) => `pesan ${index}`)), cancelAfter: 3 });
    await service.start(StartEvaluationSchema.parse({}), ACTOR);
    await service.whenIdle();
    expect(runs[0]!.status).toBe('cancelled');
    expect(results.length).toBeGreaterThanOrEqual(3);
    expect(results.length).toBeLessThan(10);
    expect(runs[0]!.summary).toMatchObject({ with_examples: { evaluated: results.length } });
  });

  it('answers cancel with 409 for a run that is not running, and 404 for an unknown one', async () => {
    const { service, runs } = harness({ corrections: corrections(['x']) });
    await service.start(StartEvaluationSchema.parse({}), ACTOR);
    await service.whenIdle();
    await expect(service.cancel(String(runs[0]!.id), ACTOR)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.cancel(id(77), ACTOR)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('marks runs left queued or running by a previous process as interrupted, on boot', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, statements } = harness();
    await service.onApplicationBootstrap();
    expect(statements[0]).toMatch(/UPDATE label_evaluations SET status = 'interrupted'[\s\S]*WHERE status IN \('queued', 'running'\)/);
    expect(warn.mock.calls.some(([line]) => String(line).includes('"event":"label_evaluation_interrupted"'))).toBe(true);
  });

  it('writes only to the evaluation tables: no conversation, categorization, delivery or queue', async () => {
    const { service, statements } = harness({ corrections: corrections(['mau pesan pintu', '']) });
    await service.start(StartEvaluationSchema.parse({ compare_without_examples: true }), ACTOR);
    await service.whenIdle();
    const writes = statements.filter((sql) => /^\s*(INSERT|UPDATE|DELETE)/i.test(sql));
    expect(writes.length).toBeGreaterThan(0);
    for (const sql of writes) expect(sql).toMatch(/^\s*(INSERT INTO|UPDATE) label_evaluation(s|_results)\b/);
    expect(statements.join('\n')).not.toMatch(/conversation_messages|message_categorizations|conversations\b|delivery_attempts/);
  });
});

describe('the estimate', () => {
  it('counts classifier calls and embeddings, doubled by the comparison, and states tokens only from enough recent calls', async () => {
    const few = harness({ corrections: corrections(['satu', 'dua', '']), sample: { calls: 4, input: 3000, output: 80 }, usable: 3 });
    expect(await few.service.estimate(StartEvaluationSchema.parse({ compare_without_examples: true }))).toMatchObject({
      corrections: 3, evaluable: 2, not_evaluable: 1, modes: 2, classifier_calls: 4, lookup_embeddings: 2, knowledge_searches: 4, tokens: null,
    });
    const enough = harness({ corrections: corrections(['satu', 'dua']), sample: { calls: 40, input: 3000.4, output: 80 }, usable: 1 });
    expect(await enough.service.estimate(StartEvaluationSchema.parse({}))).toMatchObject({
      classifier_calls: 2, lookup_embeddings: 0, tokens: { sample: 40, average_input: 3000, average_output: 80, input: 6001, output: 160 },
    });
  });
});

describe('the classifier in an evaluation', () => {
  it('records its call as label_evaluation and its lookup as label_evaluation_lookup, and skips the product pass', async () => {
    const llm = { structuredChat: vi.fn(async (_messages: unknown, parse: (value: unknown) => unknown, _options?: unknown) => ({
      content: parse({ category: 'SALES', language: 'id', confidence: 'high', has_cv: false, needs_manual_review: false, summary: 'x', others_reason: null, flags: [], is_complaint: false }),
      model: 'claude-test', usage: {},
    })) };
    const lookup = vi.fn().mockResolvedValue([]);
    const products = { activeGroups: () => [{ code: 'DOORS', label: 'Doors', description: '', examples: [], retrieval_terms: [], routing_key: 'SALES_DOORS', active: true }] };
    const classifier = new ClassifierService(llm as never, { getPolicy: () => ({ categories: {} }) } as never, undefined, products as never, { lookup } as never);
    await classifier.classifyMessage({ message: 'mau pesan pintu', knowledge_context: '', evaluation: true, exclude_example_ids: [id(1)] });
    expect(llm.structuredChat).toHaveBeenCalledOnce();
    expect(llm.structuredChat.mock.calls[0]![2]).toMatchObject({ purpose: 'label_evaluation' });
    expect(lookup.mock.calls[0]![2]).toEqual({ excludeIds: [id(1)], purpose: 'label_evaluation_lookup' });
    // Live traffic keeps its own purposes, and its product pass.
    await classifier.classifyMessage({ message: 'mau pesan pintu', knowledge_context: '' });
    expect(llm.structuredChat.mock.calls[1]![2]).toMatchObject({ purpose: 'classify_category' });
    expect(llm.structuredChat.mock.calls[2]![2]).toMatchObject({ purpose: 'classify_product' });
    expect(lookup.mock.calls[1]![2]).toEqual({ excludeIds: undefined });
    // And no lookup at all when examples are switched off for the comparison.
    await classifier.classifyMessage({ message: 'mau pesan pintu', knowledge_context: '', evaluation: true, examples_disabled: true });
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});

describe('who may evaluate', () => {
  const ROLES: AdminRole[] = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST', 'VIEWER'];
  const guard = new RolesGuard(new Reflector());
  const principal = (role: AdminRole): AuthPrincipal => ({ sub: `user-${role}`, email: `${role}@integra.test`, name: role, role, iat: 0, exp: 0, iss: 'integra-ai', aud: 'integra-dashboard' });
  const context = (method: keyof LabelEvaluationController, user?: AuthPrincipal) => ({
    getHandler: () => LabelEvaluationController.prototype[method], getClass: () => LabelEvaluationController,
    switchToHttp: () => ({ getRequest: () => ({ user, headers: {} }) }),
  } as unknown as ExecutionContext);

  it.each(['options', 'estimate', 'list', 'start', 'detail', 'cancel'] as const)('lets only a super admin reach %s; the service token is refused', (method) => {
    for (const role of ROLES) {
      let allowed: boolean;
      try { allowed = guard.canActivate(context(method, principal(role))); } catch (error) { if (!(error instanceof ForbiddenException)) throw error; allowed = false; }
      expect(allowed, role).toBe(role === 'SUPER_ADMIN');
    }
    expect(() => guard.canActivate(context(method, undefined))).toThrow(ForbiddenException);
    expect(Reflect.getMetadata(GUARDS_METADATA, LabelEvaluationController)).toEqual([AdminGuard, RolesGuard]);
  });

  it('validates the start body', () => {
    const pipe = new ZodBody(StartEvaluationSchema);
    expect(pipe.transform({})).toEqual({ compare_without_examples: false });
    expect(pipe.transform({ policy_version: 31, compare_without_examples: true })).toEqual({ policy_version: 31, compare_without_examples: true });
    expect(() => pipe.transform({ policy_version: -1 })).toThrow(BadRequestException);
    expect(() => pipe.transform({ extra: true })).toThrow(BadRequestException);
  });
});
