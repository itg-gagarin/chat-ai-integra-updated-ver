import { Injectable, Logger, Optional } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { LlmService } from '../llm/llm.service';
import type { LlmPurpose } from '../llm/llm.types';
import { errorText, logEvent } from '../observability/structured-log';
import type { LabelledExamplesConfig } from '../rules/rule-policy.schema';
import type { LabelledExample } from './label-examples.prompt';
import { maskContactDetails } from './text-mask';

/**
 * Approved corrections as classifier examples (docs/MANUAL-LABELING-PLAN.md, Tahap B).
 *
 * The lookup embeds the message the classifier reads, masked the way stored corrections are, and
 * takes the closest approved, still active corrections embedded by the same model. Two guards:
 *
 *   cost   Until at least one usable correction exists, nothing is embedded: the classifier costs
 *          exactly what it did before. The count is cached per model and dropped whenever a
 *          correction is approved, disabled, re-enabled, superseded or undone (one API process).
 *   fail   Any failure (provider, database) resolves to no examples, logged as
 *          labelled_examples_unavailable. A message is never failed for want of an example.
 */

/** The SQL that makes a correction usable as an example. Superseded or undone never is, whatever its status. */
export const USABLE_CORRECTION = `status = 'approved' AND superseded_by IS NULL AND undone_at IS NULL AND embedding IS NOT NULL`;

/** How long a usable count is trusted without an invalidation; bounds staleness if one is missed. */
const USABLE_COUNT_TTL_MS = 5 * 60_000;

const COUNT_SQL = `SELECT count(*)::int AS usable FROM label_corrections
  WHERE ${USABLE_CORRECTION} AND embedding_model = $1 AND NOT (id = ANY($2::uuid[]))`;

const LOOKUP_SQL = `
  SELECT id, message_text, language, human_category, human_others_reason, human_product_category, note,
         1 - (embedding <=> $1::vector) AS similarity
  FROM label_corrections
  WHERE ${USABLE_CORRECTION}
    AND embedding_model = $2
    AND vector_dims(embedding) = $3
    AND NOT (id = ANY($4::uuid[]))
    AND 1 - (embedding <=> $1::vector) >= $5
  ORDER BY embedding <=> $1::vector ASC, id ASC
  LIMIT $6`;

/** pgvector's text form. Rejects anything that is not a finite number rather than sending it. */
export function vectorLiteral(vector: readonly number[]): string {
  if (!vector.length || vector.some((value) => !Number.isFinite(value))) throw new Error('Invalid embedding vector');
  return `[${vector.join(',')}]`;
}

export interface LookupOptions {
  /** Corrections that must not be returned: Tahap C's leave-one-out evaluation passes the one under test. */
  excludeIds?: readonly string[];
  /** What the embedding is recorded as in llm_calls. An evaluation run says so; live traffic is the default. */
  purpose?: LlmPurpose;
}

interface LookupRow {
  id: string; message_text: string; language: string | null;
  human_category: string; human_others_reason: string | null; human_product_category: string | null; note: string | null;
  similarity: number | string;
}

@Injectable()
export class LabelExamplesService {
  private readonly logger = new Logger(LabelExamplesService.name);
  private readonly usable = new Map<string, { count: number; at: number }>();

  constructor(
    private readonly database: DatabaseService,
    @Optional() private readonly llm?: LlmService,
  ) {}

  /** A correction became usable or stopped being usable: the next lookup counts again. */
  invalidate(): void {
    this.usable.clear();
  }

  /**
   * The approved corrections closest to `text`, closest first, at most `max_examples`, each at
   * least `min_similarity`. Never throws.
   */
  async lookup(text: string, config: LabelledExamplesConfig, options: LookupOptions = {}): Promise<LabelledExample[]> {
    if (!config.enabled || !this.llm) return [];
    const model = this.llm.embeddingModel();
    const masked = maskContactDetails(text).trim();
    if (!model || !masked) return [];
    const exclude = [...new Set(options.excludeIds ?? [])];
    try {
      if (await this.usableCount(model, exclude) === 0) return [];
      const { vectors } = await this.llm.embedRecorded([masked], { purpose: options.purpose ?? 'label_example_lookup' });
      const vector = vectors[0] ?? [];
      const rows = (await this.database.query<LookupRow>(LOOKUP_SQL, [
        vectorLiteral(vector), model, vector.length, exclude, config.min_similarity, config.max_examples,
      ])).rows;
      return rows.map((row) => ({
        id: row.id, text: row.message_text, language: row.language,
        category: row.human_category, others_reason: row.human_others_reason, product_category: row.human_product_category,
        note: row.note, similarity: Number(row.similarity),
      }));
    } catch (error) {
      logEvent(this.logger, 'warn', 'labelled_examples_unavailable', { error: errorText(error) });
      return [];
    }
  }

  /** Embeds a correction's masked text when it is approved or re-enabled. Throws on failure. */
  async embedCorrection(text: string): Promise<{ literal: string; model: string }> {
    if (!this.llm || !this.llm.embeddingModel()) throw new Error('No embedding model is configured');
    const { vectors, model } = await this.llm.embedRecorded([maskContactDetails(text)], { purpose: 'label_example_index' });
    return { literal: vectorLiteral(vectors[0] ?? []), model: this.llm.embeddingModel() ?? model };
  }

  /** Cached when nothing is excluded, which is every classification; counted afresh otherwise. */
  private async usableCount(model: string, exclude: string[]): Promise<number> {
    if (!exclude.length) {
      const cached = this.usable.get(model);
      if (cached && Date.now() - cached.at < USABLE_COUNT_TTL_MS) return cached.count;
    }
    const count = Number((await this.database.query<{ usable: number }>(COUNT_SQL, [model, exclude])).rows[0]?.usable ?? 0);
    if (!exclude.length) this.usable.set(model, { count, at: Date.now() });
    return count;
  }
}
