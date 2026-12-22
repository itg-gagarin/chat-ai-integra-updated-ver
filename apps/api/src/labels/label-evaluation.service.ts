import { randomUUID } from 'node:crypto';
import {
  BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional, type OnApplicationBootstrap,
} from '@nestjs/common';
import { z } from 'zod';
import { knownAdmin } from '../auth/known-admin.sql';
import { ClassifierService, onlyMediaMarkers, type CategoryPolicyDocument } from '../classifier/classifier.service';
import { DatabaseService } from '../database/database.service';
import { LlmService } from '../llm/llm.service';
import { runWithContext } from '../observability/request-context';
import { errorText, logEvent } from '../observability/structured-log';
import { RulePolicyStoreService } from '../rules/rule-policy-store.service';
import { labelledExamplesConfig } from '../rules/rule-policy.schema';
import { RuleRegistryService } from '../rules/rule-registry.service';
import type { LabelActor } from './label-corrections.service';
import { storedExamples } from './label-examples.prompt';
import { USABLE_CORRECTION } from './label-examples.service';
import {
  compareRuns, evaluationSummary, isCorrect, type EvaluationItem, type EvaluationMode, type EvaluationSummary, type ItemStatus,
} from './label-evaluation.metrics';

/**
 * The evaluation set (docs/MANUAL-LABELING-PLAN.md, Tahap C): the classifier, run over every
 * approved, active correction, against the live policy or a draft of Category routing.
 *
 * Runs in the API process, in the background of the request that started it, rather than on the
 * worker: the classifier, the policy registry, a draft's snapshot and the labelled-example cache all
 * live here, the worker reaches every one of them over HTTP anyway, and it is normally stopped on a
 * developer's machine. Production runs one API process, so one run at a time holds; the database
 * enforces it as well. A restart loses the background task, so on boot every run still queued or
 * running is marked interrupted.
 *
 * Each correction is classified from its masked text alone (no conversation, no attachment), with its
 * own id left out of the labelled examples (leave-one-out), through ClassifierService exactly as live
 * traffic is, recorded as label_evaluation in llm_calls. Nothing is written to a conversation, a
 * categorization or a queue, and nothing is sent.
 */

/** The most corrections one run classifies: the newest ones when more are approved. */
export const EVALUATION_CAP = 500;
/** Model calls in flight at once. */
export const EVALUATION_CONCURRENCY = 3;
/** How many times an item is tried before it is recorded as an error. */
export const EVALUATION_ATTEMPTS = 2;
/** Recent classifications an estimate needs before it states tokens. */
const TOKEN_SAMPLE_MIN = 5;

export const StartEvaluationSchema = z.object({
  /** A draft's version number; absent or null for the live policy. */
  policy_version: z.number().int().positive().nullable().optional(),
  compare_without_examples: z.boolean().optional().default(false),
}).strict();
export type StartEvaluationInput = z.infer<typeof StartEvaluationSchema>;

export const RUN_STATUSES = ['queued', 'running', 'done', 'cancelled', 'interrupted', 'failed'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

interface RunRow {
  id: string; status: RunStatus; policy_kind: 'live' | 'draft'; policy_version: number | null; compare_without_examples: boolean;
  corrections_available: number; total: number; items_total: number; items_done: number; cancel_requested: boolean;
  started_by_email: string; created_at: Date | string; started_at: Date | string | null; finished_at: Date | string | null;
  summary: EvaluationSummary | null; error: string | null;
}

interface CorrectionRow {
  id: string; message_text: string; language: string | null; human_category: string; human_others_reason: string | null;
}

interface ResultRow extends EvaluationItem {
  message_text: string; language: string | null; predicted_confidence: string | null; correct: boolean | null;
  examples: Array<{ id: string; similarity: number }>; error: string | null;
}

interface ResolvedPolicy { kind: 'live' | 'draft'; version: number | null; override: CategoryPolicyDocument | null }

const ACTIVE_STATUSES = `status IN ('queued', 'running')`;
const APPROVED_ACTIVE = `status = 'approved' AND superseded_by IS NULL AND undone_at IS NULL`;
const RUN_COLUMNS = `id, status, policy_kind, policy_version, compare_without_examples, corrections_available, total, items_total,
  items_done, cancel_requested, started_by_email, created_at, started_at, finished_at, summary, error`;
const RESULT_COLUMNS = `correction_id, mode, status, message_text, language, expected_category, expected_others_reason,
  predicted_category, predicted_others_reason, predicted_confidence, correct, examples, error`;

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Nothing for the classifier to read: no text, or only the markers of files sent without a word. */
export function notEvaluable(text: string | null | undefined): boolean {
  return !text?.trim() || onlyMediaMarkers(text);
}

@Injectable()
export class LabelEvaluationService implements OnApplicationBootstrap {
  private readonly logger = new Logger(LabelEvaluationService.name);
  /** The run in this process, if any. Tests wait on it; production never needs to. */
  private current: Promise<void> | null = null;

  constructor(
    private readonly database: DatabaseService,
    private readonly classifier: ClassifierService,
    private readonly registry: RuleRegistryService,
    private readonly store: RulePolicyStoreService,
    @Optional() private readonly llm?: LlmService,
  ) {}

  /** A run left queued or running by a previous process will never finish: say so. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      const stale = (await this.database.query<{ id: string }>(
        `UPDATE label_evaluations SET status = 'interrupted', finished_at = now(),
           error = COALESCE(error, 'The API restarted while this run was in progress.')
         WHERE ${ACTIVE_STATUSES} RETURNING id`,
      )).rows;
      for (const run of stale) logEvent(this.logger, 'warn', 'label_evaluation_interrupted', { evaluation_id: run.id });
    } catch (error) {
      logEvent(this.logger, 'warn', 'label_evaluation_boot_check_failed', { error: errorText(error) });
    }
  }

  /** Resolves when the run started in this process has finished. For tests. */
  async whenIdle(): Promise<void> {
    await this.current;
  }

  /** What the Evaluation tab offers: the live policy, the drafts, the cap, and any run in progress. */
  async options() {
    const [versions, active] = await Promise.all([
      this.store.listVersions(50),
      this.database.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM label_evaluations WHERE ${ACTIVE_STATUSES} LIMIT 1`),
    ]);
    const live = this.registry.activePolicy();
    return {
      cap: EVALUATION_CAP,
      live: { version: live.version, source: live.source },
      drafts: versions.filter((version) => version.status === 'DRAFT')
        .map((version) => ({ version: version.version, note: version.note || null, updated_at: iso(version.updated_at), created_by_email: version.created_by_email })),
      active_run: active.rows[0] ? this.view(active.rows[0]) : null,
    };
  }

  /**
   * What a run would cost, before it is started: model calls, embeddings, and tokens when enough
   * recent classifications carry them. No money figure: there is no price table here to be honest with.
   */
  async estimate(input: StartEvaluationInput) {
    const policy = await this.resolvePolicy(input.policy_version);
    const { available, corrections } = await this.corrections();
    const notEvaluableCount = corrections.filter((correction) => notEvaluable(correction.message_text)).length;
    const evaluable = corrections.length - notEvaluableCount;
    const modes = input.compare_without_examples ? 2 : 1;
    const examples = labelledExamplesConfig((policy.override ?? this.registry.getPolicy<CategoryPolicyDocument>('CATEGORY_POLICY'))?.categories?.labelled_examples);
    // Leave-one-out: a correction is only looked up against the others, so one usable correction is not enough.
    const usable = await this.usableCount();
    const lookups = examples.enabled && usable >= 2 ? evaluable : 0;
    const classifierCalls = evaluable * modes;
    const sample = (await this.database.query<{ calls: number; input: string | null; output: string | null }>(
      `SELECT count(*)::int AS calls, avg(input_tokens) AS input, avg(output_tokens) AS output
       FROM llm_calls
       WHERE purpose = 'classify_category' AND status = 'ok' AND input_tokens IS NOT NULL
         AND created_at > now() - interval '30 days'`,
    )).rows[0];
    const tokens = sample && sample.calls >= TOKEN_SAMPLE_MIN
      ? {
          sample: sample.calls,
          average_input: Math.round(Number(sample.input)),
          average_output: Math.round(Number(sample.output ?? 0)),
          input: Math.round(Number(sample.input) * classifierCalls),
          output: Math.round(Number(sample.output ?? 0) * classifierCalls),
        }
      : null;
    return {
      policy: { kind: policy.kind, version: policy.version },
      corrections_available: available,
      corrections: corrections.length,
      capped: available > corrections.length,
      not_evaluable: notEvaluableCount,
      evaluable,
      modes,
      classifier_calls: classifierCalls,
      lookup_embeddings: lookups,
      /** The classifier also searches the knowledge base for each call, one more embedding each. */
      knowledge_searches: classifierCalls,
      tokens,
    };
  }

  /** Queues a run and starts it in the background. 409 while another is queued or running. */
  async start(input: StartEvaluationInput, actor: LabelActor) {
    if ((await this.database.query(`SELECT 1 FROM label_evaluations WHERE ${ACTIVE_STATUSES} LIMIT 1`)).rowCount) {
      throw new ConflictException('An evaluation is already running. Wait for it to finish, or cancel it.');
    }
    const policy = await this.resolvePolicy(input.policy_version);
    const { available, corrections } = await this.corrections();
    if (!corrections.length) throw new BadRequestException('There are no approved corrections to evaluate yet.');
    const modes: EvaluationMode[] = input.compare_without_examples ? ['with_examples', 'without_examples'] : ['with_examples'];
    const id = randomUUID();
    try {
      await this.database.query(
        `INSERT INTO label_evaluations(id, status, policy_kind, policy_version, compare_without_examples, corrections_available, total, items_total,
           started_by, started_by_email, created_at)
         VALUES ($1, 'queued', $2, $3, $4, $5, $6, $7, ${knownAdmin('$8')}, $9, clock_timestamp())`,
        [id, policy.kind, policy.version, modes.length === 2, available, corrections.length, corrections.length * modes.length, actor.id, actor.email],
      );
    } catch (error) {
      // The one-active-run index, when two starts race.
      if ((error as { code?: string }).code === '23505') throw new ConflictException('An evaluation is already running. Wait for it to finish, or cancel it.');
      throw error;
    }
    logEvent(this.logger, 'info', 'label_evaluation_started', {
      evaluation_id: id, policy_kind: policy.kind, policy_version: policy.version, corrections: corrections.length,
      capped: available > corrections.length, compare_without_examples: modes.length === 2, by: actor.email,
    });
    const queued = this.view((await this.run(id))!);
    // Outside the request's context: the run outlives it, and its model calls belong to no conversation.
    this.current = runWithContext({ correlation_id: `label-evaluation-${id}`, source: 'system' }, () => this.execute(id, corrections, modes, policy))
      .finally(() => { this.current = null; });
    return queued;
  }

  /** Stops the run after the items in flight. 409 for a run that is not queued or running. */
  async cancel(id: string, actor: LabelActor) {
    const updated = await this.database.query(
      `UPDATE label_evaluations SET cancel_requested = true WHERE id = $1 AND ${ACTIVE_STATUSES}`, [id],
    );
    if (!updated.rowCount) {
      if (!(await this.run(id))) throw new NotFoundException(`Evaluation ${id} not found`);
      throw new ConflictException('This evaluation is not running.');
    }
    logEvent(this.logger, 'info', 'label_evaluation_cancel_requested', { evaluation_id: id, by: actor.email });
    return this.view((await this.run(id))!);
  }

  async list(limit = 20) {
    const rows = (await this.database.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM label_evaluations ORDER BY created_at DESC LIMIT $1`, [limit])).rows;
    return rows.map((row) => this.view(row));
  }

  /**
   * One run: its figures per mode (computed from the results while it is still running), the items
   * still wrong, and the comparison with the previous finished run on the same kind of policy.
   */
  async detail(id: string) {
    const run = await this.run(id);
    if (!run) throw new NotFoundException(`Evaluation ${id} not found`);
    const results = await this.results(id);
    const summary = run.summary ?? evaluationSummary(results);
    const previous = (await this.database.query<RunRow>(
      `SELECT ${RUN_COLUMNS} FROM label_evaluations
       WHERE status = 'done' AND policy_kind = $1 AND id <> $2 AND created_at < $3
       ORDER BY created_at DESC LIMIT 1`,
      [run.policy_kind, run.id, run.created_at],
    )).rows[0];
    let comparison = null;
    if (previous) {
      const before = await this.results(previous.id);
      const compared = compareRuns({ items: results, summary }, { id: previous.id, finished_at: iso(previous.finished_at), items: before, summary: previous.summary });
      const byId = new Map(results.filter((row) => row.mode === 'with_examples' && row.correction_id).map((row) => [row.correction_id!, row]));
      comparison = {
        ...compared,
        previous_policy: { kind: previous.policy_kind, version: previous.policy_version },
        right_to_wrong: compared.right_to_wrong.map((correction) => this.item(byId.get(correction)!)),
        wrong_to_right: compared.wrong_to_right.map((correction) => this.item(byId.get(correction)!)),
      };
    }
    return {
      ...this.view(run),
      summary,
      wrong: results.filter((row) => row.status === 'ok' && !row.correct).map((row) => this.item(row)),
      errors: results.filter((row) => row.status === 'error').map((row) => this.item(row)),
      comparison,
    };
  }

  // --- the run --------------------------------------------------------------------------

  private async execute(id: string, corrections: CorrectionRow[], modes: EvaluationMode[], policy: ResolvedPolicy): Promise<void> {
    try {
      await this.database.query(`UPDATE label_evaluations SET status = 'running', started_at = clock_timestamp() WHERE id = $1 AND status = 'queued'`, [id]);
      const queue = corrections.flatMap((correction) => modes.map((mode) => ({ correction, mode })));
      let cancelled = false;
      const lane = async () => {
        while (queue.length && !cancelled) {
          // Checked before each item, so a cancel stops the run after the items already in flight.
          if (await this.cancelRequested(id)) { cancelled = true; break; }
          const next = queue.shift();
          if (next) await this.evaluate(id, next.correction, next.mode, policy);
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, Math.min(EVALUATION_CONCURRENCY, queue.length)) }, lane));
      const summary = evaluationSummary(await this.results(id));
      await this.database.query(
        `UPDATE label_evaluations SET status = $2, finished_at = clock_timestamp(), summary = $3::jsonb WHERE id = $1`,
        [id, cancelled ? 'cancelled' : 'done', JSON.stringify(summary)],
      );
      logEvent(this.logger, 'info', cancelled ? 'label_evaluation_cancelled' : 'label_evaluation_finished', {
        evaluation_id: id, accuracy: summary.with_examples?.accuracy ?? null,
        accuracy_without_examples: summary.without_examples?.accuracy ?? null,
      });
    } catch (error) {
      logEvent(this.logger, 'error', 'label_evaluation_failed', { evaluation_id: id, error: errorText(error) });
      await this.database.query(
        `UPDATE label_evaluations SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`, [id, errorText(error).slice(0, 500)],
      ).catch(() => undefined);
    }
  }

  /** One correction in one mode. Never throws for a classifier failure: that is recorded as an error. */
  private async evaluate(id: string, correction: CorrectionRow, mode: EvaluationMode, policy: ResolvedPolicy): Promise<void> {
    const text = correction.message_text ?? '';
    let status: ItemStatus = 'ok';
    let predicted: { category: string; others_reason: string | null; confidence: string } | null = null;
    let examples: Array<{ id: string; similarity: number }> = [];
    let failure: string | null = null;

    if (notEvaluable(text)) {
      status = 'not_evaluable';
    } else {
      for (let attempt = 1; attempt <= EVALUATION_ATTEMPTS; attempt += 1) {
        try {
          const result = await this.classifier.classifyMessage({
            message: text,
            // Strict: a provider failure must be an error here, not the pipeline's OTHERS fallback.
            strict: true,
            evaluation: true,
            exclude_example_ids: [correction.id],
            examples_disabled: mode === 'without_examples',
            ...(policy.override ? { policy_override: policy.override } : {}),
          });
          predicted = { category: result.category, others_reason: result.others_reason ?? null, confidence: result.confidence };
          examples = storedExamples(result);
          failure = null;
          break;
        } catch (error) {
          failure = errorText(error).slice(0, 500);
        }
      }
      if (!predicted) status = 'error';
    }

    await this.database.query(
      `INSERT INTO label_evaluation_results(evaluation_id, correction_id, mode, status, message_text, language, expected_category,
         expected_others_reason, predicted_category, predicted_others_reason, predicted_confidence, correct, examples, error)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14)
       ON CONFLICT (evaluation_id, correction_id, mode) DO NOTHING`,
      [
        id, correction.id, mode, status, text, correction.language, correction.human_category, correction.human_others_reason,
        predicted?.category ?? null, predicted?.others_reason ?? null, predicted?.confidence ?? null,
        predicted ? isCorrect(correction.human_category, predicted.category) : null, JSON.stringify(examples), failure,
      ],
    );
    await this.database.query(`UPDATE label_evaluations SET items_done = items_done + 1 WHERE id = $1`, [id]);
  }

  // --- reading ------------------------------------------------------------------------------

  private async resolvePolicy(version: number | null | undefined): Promise<ResolvedPolicy> {
    if (version == null) return { kind: 'live', version: this.registry.activePolicy().version, override: null };
    const record = await this.store.findByVersion(version);
    if (!record) throw new NotFoundException(`Policy version ${version} not found`);
    if (record.status !== 'DRAFT') throw new BadRequestException(`Version ${version} is not a draft. Choose the live policy or a draft.`);
    return { kind: 'draft', version, override: record.snapshot.categories as CategoryPolicyDocument };
  }

  /** Approved, active corrections, the newest first, at most the cap. */
  private async corrections(): Promise<{ available: number; corrections: CorrectionRow[] }> {
    const [count, rows] = await Promise.all([
      this.database.query<{ available: number }>(`SELECT count(*)::int AS available FROM label_corrections WHERE ${APPROVED_ACTIVE}`),
      this.database.query<CorrectionRow>(
        `SELECT id, message_text, language, human_category, human_others_reason FROM label_corrections
         WHERE ${APPROVED_ACTIVE} ORDER BY created_at DESC, id DESC LIMIT $1`,
        [EVALUATION_CAP],
      ),
    ]);
    return { available: Number(count.rows[0]?.available ?? 0), corrections: rows.rows };
  }

  private async usableCount(): Promise<number> {
    const model = this.llm?.embeddingModel() ?? null;
    if (!model) return 0;
    return Number((await this.database.query<{ usable: number }>(
      `SELECT count(*)::int AS usable FROM label_corrections WHERE ${USABLE_CORRECTION} AND embedding_model = $1`, [model],
    )).rows[0]?.usable ?? 0);
  }

  private async cancelRequested(id: string): Promise<boolean> {
    return Boolean((await this.database.query<{ cancel_requested: boolean }>(
      `SELECT cancel_requested FROM label_evaluations WHERE id = $1`, [id],
    )).rows[0]?.cancel_requested);
  }

  private async run(id: string): Promise<RunRow | null> {
    return (await this.database.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM label_evaluations WHERE id = $1`, [id])).rows[0] ?? null;
  }

  private async results(id: string): Promise<ResultRow[]> {
    return (await this.database.query<ResultRow>(
      `SELECT ${RESULT_COLUMNS} FROM label_evaluation_results WHERE evaluation_id = $1 ORDER BY created_at, correction_id, mode`, [id],
    )).rows;
  }

  private view(row: RunRow) {
    return {
      id: row.id,
      status: row.status,
      policy: { kind: row.policy_kind, version: row.policy_version },
      compare_without_examples: row.compare_without_examples,
      corrections_available: row.corrections_available,
      total: row.total,
      capped: row.corrections_available > row.total,
      items_total: row.items_total,
      items_done: row.items_done,
      cancel_requested: row.cancel_requested,
      started_by_email: row.started_by_email,
      created_at: iso(row.created_at),
      started_at: iso(row.started_at),
      finished_at: iso(row.finished_at),
      accuracy: row.summary?.with_examples?.accuracy ?? null,
      accuracy_without_examples: row.summary?.without_examples?.accuracy ?? null,
      error: row.error,
    };
  }

  private item(row: ResultRow) {
    return {
      correction_id: row.correction_id,
      mode: row.mode,
      status: row.status,
      message_text: row.message_text,
      language: row.language,
      expected: { category: row.expected_category, others_reason: row.expected_others_reason },
      predicted: row.predicted_category ? { category: row.predicted_category, others_reason: row.predicted_others_reason, confidence: row.predicted_confidence } : null,
      examples: Array.isArray(row.examples) ? row.examples : [],
      error: row.error,
    };
  }
}
