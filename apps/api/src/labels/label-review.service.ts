import { ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { knownAdmin } from '../auth/known-admin.sql';
import { DatabaseService } from '../database/database.service';
import { LlmService } from '../llm/llm.service';
import { errorText, logEvent } from '../observability/structured-log';
import { LABEL_CORRECTION_STATUSES, type LabelCorrectionStatus } from './manual-label';
import { LabelExamplesService } from './label-examples.service';
import type { LabelActor } from './label-corrections.service';

/**
 * The approval queue of manual corrections (docs/MANUAL-LABELING-PLAN.md, Tahap B). Super admin
 * only (the controller enforces it). Only an approved correction is ever shown to the classifier.
 *
 *   approve   pending  -> approved   active only; its masked text is embedded first
 *   reject    pending  -> rejected
 *   disable   approved -> disabled   the embedding is kept, so re-enabling is free
 *   enable    disabled -> approved   active only; embedded again if the model changed
 *
 * "Active" is not superseded by a newer correction of the same message and not undone. An inactive
 * correction is never an example, whatever its status, and cannot be approved or re-enabled.
 *
 * An approval is never half-done: the embedding is made before anything is written, and when it
 * fails the correction stays pending and the request answers 503.
 */

export type ReviewAction = 'approve' | 'reject' | 'disable' | 'enable';

const TRANSITIONS: Record<ReviewAction, { from: LabelCorrectionStatus; to: LabelCorrectionStatus; activeOnly: boolean; embeds: boolean }> = {
  approve: { from: 'pending', to: 'approved', activeOnly: true, embeds: true },
  reject: { from: 'pending', to: 'rejected', activeOnly: false, embeds: false },
  disable: { from: 'approved', to: 'disabled', activeOnly: false, embeds: false },
  enable: { from: 'disabled', to: 'approved', activeOnly: true, embeds: true },
};

const ACTION_WORDS: Record<ReviewAction, string> = { approve: 'approved', reject: 'rejected', disable: 'disabled', enable: 're-enabled' };

export const REVIEW_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

export interface ReviewListQuery {
  status?: string;
  /** One correction, whatever its status (the thread links to the examples a message used). */
  id?: string;
  /** Also list corrections that were superseded or undone. */
  include_inactive?: boolean;
  page?: number;
  page_size?: number;
}

interface ReviewRow {
  id: string; inbound_message_id: string; conversation_id: string | null;
  message_text: string; language: string | null;
  ai_category: string; ai_others_reason: string | null; ai_product_category: string | null; ai_confidence: string;
  human_category: string; human_others_reason: string | null; human_product_category: string | null; note: string | null;
  status: string; created_by_name: string | null; created_by_email: string; created_at: Date | string;
  reviewed_by_name: string | null; reviewed_by_email: string | null; reviewed_at: Date | string | null;
  superseded: boolean; undone_at: Date | string | null; embedding_model: string | null; embedded: boolean;
  total?: string | number;
}

const SELECT_COLUMNS = `
  lc.id, lc.inbound_message_id, m.conversation_id, lc.message_text, lc.language,
  lc.ai_category, lc.ai_others_reason, lc.ai_product_category, lc.ai_confidence,
  lc.human_category, lc.human_others_reason, lc.human_product_category, lc.note, lc.status,
  lc.created_by_name, lc.created_by_email, lc.created_at,
  ru.display_name AS reviewed_by_name, COALESCE(lc.reviewed_by_email, ru.email) AS reviewed_by_email, lc.reviewed_at,
  (lc.superseded_by IS NOT NULL) AS superseded, lc.undone_at, lc.embedding_model, (lc.embedding IS NOT NULL) AS embedded`;

const FROM = `
  FROM label_corrections lc
  LEFT JOIN conversation_messages m ON m.id = lc.inbound_message_id
  LEFT JOIN admin_users ru ON ru.id = lc.reviewed_by`;

const ACTIVE = 'lc.superseded_by IS NULL AND lc.undone_at IS NULL';

const LIST_SQL = `SELECT ${SELECT_COLUMNS}, count(*) OVER () AS total ${FROM}
  WHERE (CASE WHEN $1::uuid IS NULL THEN lc.status = $2 AND ($3::boolean OR (${ACTIVE})) ELSE lc.id = $1::uuid END)
  ORDER BY lc.created_at DESC, lc.id DESC
  LIMIT $4 OFFSET $5`;

const COUNTS_SQL = `SELECT lc.status, count(*) FILTER (WHERE ${ACTIVE})::int AS active, count(*)::int AS total
  FROM label_corrections lc GROUP BY lc.status`;

const ONE_SQL = `SELECT ${SELECT_COLUMNS} ${FROM} WHERE lc.id = $1`;

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Math.trunc(Number(value));
  return Number.isFinite(parsed) && parsed >= min ? Math.min(parsed, max) : fallback;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class LabelReviewService {
  private readonly logger = new Logger(LabelReviewService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly examples: LabelExamplesService,
    private readonly llm: LlmService,
  ) {}

  async list(query: ReviewListQuery = {}) {
    const status = (LABEL_CORRECTION_STATUSES as readonly string[]).includes(query.status ?? '') ? query.status! : 'pending';
    const id = query.id && UUID.test(query.id) ? query.id : null;
    const pageSize = clampInt(query.page_size, REVIEW_PAGE_SIZE, 1, MAX_PAGE_SIZE);
    const page = clampInt(query.page, 1, 1, 100_000);
    const [rows, counts] = await Promise.all([
      this.database.query<ReviewRow>(LIST_SQL, [id, status, Boolean(query.include_inactive), pageSize, (page - 1) * pageSize]),
      this.database.query<{ status: string; active: number; total: number }>(COUNTS_SQL),
    ]);
    const total = Number(rows.rows[0]?.total ?? 0);
    const model = this.llm.embeddingModel();
    return {
      data: rows.rows.map((row) => this.view(row, model)),
      meta: {
        status: id ? null : status, page, page_size: pageSize, total, total_pages: Math.max(1, Math.ceil(total / pageSize)),
        embedding_model: model,
        /** Per status: corrections still in force, and all of them including superseded and undone ones. */
        counts: Object.fromEntries(LABEL_CORRECTION_STATUSES.map((entry) => {
          const found = counts.rows.find((row) => row.status === entry);
          return [entry, { active: Number(found?.active ?? 0), total: Number(found?.total ?? 0) }];
        })),
      },
    };
  }

  /** One transition. 404 for an unknown id, 409 for a transition the correction's state does not allow. */
  async review(id: string, action: ReviewAction, actor: LabelActor) {
    const transition = TRANSITIONS[action];
    const current = (await this.database.query<{ status: string; active: boolean; message_text: string; embedding_model: string | null; embedded: boolean }>(
      `SELECT status, (superseded_by IS NULL AND undone_at IS NULL) AS active, message_text, embedding_model, (embedding IS NOT NULL) AS embedded
       FROM label_corrections WHERE id = $1`,
      [id],
    )).rows[0];
    if (!current) throw new NotFoundException(`Label correction ${id} not found`);
    if (current.status !== transition.from) {
      throw new ConflictException(`Only a ${transition.from} correction can be ${ACTION_WORDS[action]}; this one is ${current.status}`);
    }
    if (transition.activeOnly && !current.active) {
      throw new ConflictException('This correction was replaced by a newer one or undone, so it cannot be used as an example');
    }

    // Embedded before anything is written: a failed embedding leaves the correction as it was.
    const model = this.llm.embeddingModel();
    const reuse = action === 'enable' && current.embedded && current.embedding_model === model;
    let embedding: { literal: string; model: string } | null = null;
    if (transition.embeds && !reuse) {
      try {
        embedding = await this.examples.embedCorrection(current.message_text);
      } catch (error) {
        logEvent(this.logger, 'warn', 'label_correction_embedding_failed', { correction_id: id, action, error: errorText(error) });
        throw new ServiceUnavailableException(`The correction could not be embedded, so it was not ${ACTION_WORDS[action]} and is still ${current.status}. Try again in a moment.`);
      }
    }

    const updated = await this.database.query(
      `UPDATE label_corrections
       SET status = $2, reviewed_by = ${knownAdmin('$3')}, reviewed_by_email = $4, reviewed_at = now()
           ${embedding ? ', embedding = $7::vector, embedding_model = $8' : ''}
       WHERE id = $1 AND status = $5 AND ($6::boolean IS FALSE OR (superseded_by IS NULL AND undone_at IS NULL))`,
      [id, transition.to, actor.id, actor.email, transition.from, transition.activeOnly, ...(embedding ? [embedding.literal, embedding.model] : [])],
    );
    if (!updated.rowCount) throw new ConflictException('This correction changed while it was being reviewed. Reload and try again.');

    this.examples.invalidate();
    logEvent(this.logger, 'info', 'label_correction_reviewed', { correction_id: id, action, status: transition.to, embedded: Boolean(embedding), by: actor.email });
    const row = (await this.database.query<ReviewRow>(ONE_SQL, [id])).rows[0]!;
    return this.view(row, model);
  }

  private view(row: ReviewRow, model: string | null) {
    const active = !row.superseded && !row.undone_at;
    return {
      id: row.id,
      inbound_message_id: row.inbound_message_id,
      conversation_id: row.conversation_id,
      message_text: row.message_text,
      language: row.language,
      ai: { category: row.ai_category, others_reason: row.ai_others_reason, product_category: row.ai_product_category, confidence: row.ai_confidence },
      human: { category: row.human_category, others_reason: row.human_others_reason, product_category: row.human_product_category },
      note: row.note,
      status: row.status as LabelCorrectionStatus,
      labelled_by: { name: row.created_by_name, email: row.created_by_email },
      labelled_at: iso(row.created_at),
      reviewed_by: row.reviewed_by_email || row.reviewed_by_name ? { name: row.reviewed_by_name, email: row.reviewed_by_email } : null,
      reviewed_at: iso(row.reviewed_at),
      /** Not superseded and not undone. */
      active,
      /** Why an inactive correction is inactive. */
      inactive_reason: row.superseded ? 'superseded' as const : row.undone_at ? 'undone' as const : null,
      embedding_model: row.embedding_model,
      /** Shown to the classifier when close enough: approved, active, embedded by the model in use. */
      usable: row.status === 'approved' && active && row.embedded && Boolean(model) && row.embedding_model === model,
    };
  }
}
