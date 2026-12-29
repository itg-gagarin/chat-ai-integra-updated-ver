import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { MESSAGE_CATEGORIES, OTHERS_REASONS } from '@integra/shared';
import { CategoryCatalogService } from '../rules/category-catalog.service';
import { CategorySchema } from '../rules/rule-policy.schema';
import { knownAdmin } from '../auth/known-admin.sql';
import { combineBurst, type BurstMessageRow } from '../channels/inbound-burst.service';
import { DatabaseService } from '../database/database.service';
import { logEvent } from '../observability/structured-log';
import { ProductRouterService } from '../rules/product-router.service';
import { LabelExamplesService } from './label-examples.service';
import { ACTIVE_CORRECTION, MANUAL_LABEL_COLUMNS, toManualLabel, type ManualLabel, type ManualLabelRow } from './manual-label';
import { maskContactDetails } from './text-mask';

/**
 * Manual labels (docs/MANUAL-LABELING-PLAN.md, Tahap A, 2026-11-04): a person corrects the
 * category of one customer message.
 *
 * The effect is the label and nothing else. The categorization takes the human label with
 * label_source = 'manual'; the AI's label is copied into label_corrections first, so "Undo
 * correction" restores it exactly. Nothing is sent, forwarded or queued, and the conversation's
 * matter, status and routing are not touched: this service writes to label_corrections and to
 * the label columns of message_categorizations, and to nothing else.
 */

export const LABEL_NOTE_MAX_LENGTH = 500;

const blankToNull = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? null : value);

export const LabelCorrectionSchema = z.object({
  category: CategorySchema,
  others_reason: z.preprocess(blankToNull, z.enum(OTHERS_REASONS).nullish()),
  product_category: z.preprocess(blankToNull, z.string().trim().max(64).nullish()),
  note: z.preprocess(blankToNull, z.string().trim().max(LABEL_NOTE_MAX_LENGTH, `Keep the note to ${LABEL_NOTE_MAX_LENGTH} characters`).nullish()),
}).superRefine((value, context) => {
  if (value.category === 'OTHERS' && !value.others_reason) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['others_reason'], message: 'Choose why this message is OTHERS' });
  }
  if (value.category !== 'OTHERS' && value.others_reason) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['others_reason'], message: 'Only an OTHERS label has a reason' });
  }
  if (value.category !== 'SALES' && value.product_category) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['product_category'], message: 'Only a SALES label has a product group' });
  }
});

export type LabelCorrectionInput = z.infer<typeof LabelCorrectionSchema>;

/** The signed-in person. The service token never gets here (RolesGuard). */
export interface LabelActor { id: string; email: string; name: string; role?: string }

interface TargetRow {
  id: string;
  direction: string;
  role: string;
  processed_in_message_id: string | null;
}

interface CategorizationRow {
  category: string;
  others_reason: string | null;
  product_category: string | null;
  confidence: string;
  label_source: string;
  needs_manual_review: boolean;
  language: string | null;
}

interface ActiveCorrectionRow {
  id: string;
  ai_category: string;
  ai_others_reason: string | null;
  ai_product_category: string | null;
  ai_confidence: string;
  ai_label_source: string;
  ai_needs_manual_review: boolean;
  status: string;
}

export interface LabelResult {
  message_id: string;
  conversation_id: string;
  category: string;
  others_reason: string | null;
  product_category: string | null;
  label_source: 'classifier' | 'conversation' | 'manual';
  /** The correction now in force, or null after an undo. */
  manual_label: ManualLabel | null;
}

@Injectable()
export class LabelCorrectionsService {
  private readonly logger = new Logger(LabelCorrectionsService.name);

  constructor(
    private readonly database: DatabaseService,
    @Optional() private readonly products?: ProductRouterService,
    @Optional() private readonly examples?: LabelExamplesService,
    @Optional() private readonly catalog?: CategoryCatalogService,
  ) {}

  /** What the "Correct label" dialog offers. Product groups are the active ones in the live policy. */
  options() {
    return {
      categories: this.activeCategories(),
      others_reasons: [...OTHERS_REASONS],
      product_groups: this.activeProductGroups().map((group) => ({ code: group.code, label: group.label })),
      note_max_length: LABEL_NOTE_MAX_LENGTH,
    };
  }

  /** The live policy's categories: a label cannot name one that is archived or only drafted. */
  private activeCategories(): string[] {
    return this.catalog?.activeCodes() ?? [...MESSAGE_CATEGORIES];
  }

  async label(conversationId: string, messageId: string, input: LabelCorrectionInput, actor: LabelActor): Promise<LabelResult> {
    if (!this.activeCategories().includes(input.category)) throw new BadRequestException(`${input.category} is not an active category`);
    const productCategory = input.category === 'SALES' ? this.checkProductGroup(input.product_category ?? null) : null;
    const othersReason = input.category === 'OTHERS' ? input.others_reason ?? null : null;
    const note = input.note ?? null;

    const result = await this.database.transaction(async (client) => {
      const categorization = await this.lockTarget(client, conversationId, messageId);
      const active = await this.activeCorrection(client, messageId);
      await this.assertMayChange(client, conversationId, actor, active, categorization.category, input.category);
      // The AI's label: from the correction being replaced, or from the categorization itself.
      const ai = active
        ? {
            category: active.ai_category, others_reason: active.ai_others_reason, product_category: active.ai_product_category,
            confidence: active.ai_confidence, label_source: active.ai_label_source, needs_manual_review: active.ai_needs_manual_review,
          }
        : categorization.label_source === 'manual'
          // A manual label without its correction row cannot be undone, so it is not built upon.
          ? null
          : {
              category: categorization.category, others_reason: categorization.others_reason, product_category: categorization.product_category,
              confidence: categorization.confidence, label_source: categorization.label_source, needs_manual_review: categorization.needs_manual_review,
            };
      if (!ai) throw new ConflictException('This message is marked as manually labelled, but its correction record is missing');

      const text = maskContactDetails(await this.classifiedText(client, messageId));
      const correctionId = randomUUID();
      // The foreign key is deferred, so the old row can point at the new one before it exists and
      // the one-active-per-message index never sees two active rows.
      if (active) {
        await client.query('UPDATE label_corrections SET superseded_by = $2 WHERE id = $1', [active.id, correctionId]);
      }
      await client.query(
        `INSERT INTO label_corrections(
           id, inbound_message_id, conversation_id, message_text, language,
           ai_category, ai_others_reason, ai_product_category, ai_confidence, ai_label_source, ai_needs_manual_review,
           human_category, human_others_reason, human_product_category, note,
           created_by, created_by_email, created_by_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, ${knownAdmin('$16')}, $17, $18)`,
        [
          correctionId, messageId, conversationId, text, categorization.language,
          ai.category, ai.others_reason, ai.product_category, ai.confidence, ai.label_source, ai.needs_manual_review,
          input.category, othersReason, productCategory, note,
          actor.id, actor.email, actor.name || actor.email,
        ],
      );
      // The label columns only. A person is sure of the label they chose, and a message a person
      // has labelled has been reviewed.
      await client.query(
        `UPDATE message_categorizations
         SET category = $2, others_reason = $3, product_category = $4,
             confidence = 'high', needs_manual_review = false, label_source = 'manual'
         WHERE inbound_message_id = $1`,
        [messageId, input.category, othersReason, productCategory],
      );
      return { correctionId, superseded: active?.id ?? null, ai };
    });

    // A superseded correction is no longer an example, approved or not.
    if (result.superseded) this.examples?.invalidate();
    logEvent(this.logger, 'info', 'label_corrected', {
      conversation_id: conversationId, inbound_message_id: messageId, correction_id: result.correctionId,
      superseded: result.superseded, from: result.ai.category, to: input.category, by: actor.email,
    });
    return this.current(conversationId, messageId);
  }

  /** "Undo correction": the active correction stops applying and the AI label comes back as it was. */
  async undo(conversationId: string, messageId: string, actor: LabelActor): Promise<LabelResult> {
    const restored = await this.database.transaction(async (client) => {
      const categorization = await this.lockTarget(client, conversationId, messageId);
      const active = await this.activeCorrection(client, messageId);
      if (!active) throw new NotFoundException('This message has no manual label to undo');
      await this.assertMayChange(client, conversationId, actor, active, categorization.category, active.ai_category);
      await client.query(
        `UPDATE label_corrections SET undone_at = now(), undone_by = ${knownAdmin('$2')}, undone_by_email = $3 WHERE id = $1`,
        [active.id, actor.id, actor.email],
      );
      await client.query(
        `UPDATE message_categorizations
         SET category = $2, others_reason = $3, product_category = $4, confidence = $5, label_source = $6, needs_manual_review = $7
         WHERE inbound_message_id = $1`,
        [messageId, active.ai_category, active.ai_others_reason, active.ai_product_category, active.ai_confidence, active.ai_label_source, active.ai_needs_manual_review],
      );
      return active;
    });
    // An undone correction is no longer an example, approved or not.
    this.examples?.invalidate();
    logEvent(this.logger, 'info', 'label_correction_undone', {
      conversation_id: conversationId, inbound_message_id: messageId, correction_id: restored.id, restored: restored.ai_category, by: actor.email,
    });
    return this.current(conversationId, messageId);
  }

  /**
   * The message must be in this conversation (404 otherwise), be a customer message, and own a
   * categorization, which in a burst only the anchor does. Its categorization row is locked so two
   * admins correcting the same message take turns.
   */
  private async lockTarget(client: PoolClient, conversationId: string, messageId: string): Promise<CategorizationRow> {
    const target = (await client.query<TargetRow>(
      `SELECT id, direction, role, processed_in_message_id FROM conversation_messages WHERE id = $1 AND conversation_id = $2`,
      [messageId, conversationId],
    )).rows[0];
    if (!target) throw new NotFoundException(`Message ${messageId} is not in conversation ${conversationId}`);
    if (target.direction !== 'INBOUND' || target.role !== 'USER') {
      throw new BadRequestException('Only a customer message carries a category to correct');
    }
    const categorization = (await client.query<CategorizationRow>(
      `SELECT category, others_reason, product_category, confidence, label_source, needs_manual_review, language
       FROM message_categorizations WHERE inbound_message_id = $1 FOR UPDATE`,
      [messageId],
    )).rows[0];
    if (!categorization) {
      throw new BadRequestException(target.processed_in_message_id && target.processed_in_message_id !== target.id
        ? 'This message was classified together with a later message in the same burst. Correct the label on that message.'
        : 'This message has not been classified yet');
    }
    return categorization;
  }

  /**
   * What only a super admin may do (2026-12-29): change a correction the AI already learns from, and
   * move a conversation with a report of misconduct or a confidential category to a department that
   * is not confidential, whose people would then read the report.
   */
  private async assertMayChange(client: PoolClient, conversationId: string, actor: LabelActor, active: ActiveCorrectionRow | null, from: string, to: string): Promise<void> {
    if (actor.role === 'SUPER_ADMIN') return;
    if (active?.status === 'approved') throw new ForbiddenException('A super admin approved this label. Ask a super admin to change it.');
    if (from === to) return;
    const row = (await client.query<{ closed: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM message_categorizations mc LEFT JOIN message_categories cat ON cat.code = mc.category
                WHERE mc.conversation_id = $1 AND (cat.confidential OR 'misconduct_report' = ANY(mc.flags)))
              AND NOT EXISTS (SELECT 1 FROM message_categories cat WHERE cat.code = $2 AND cat.confidential) AS closed`,
      [conversationId, to],
    )).rows[0];
    if (row?.closed) throw new ForbiddenException('This conversation holds a confidential report. Only a super admin can move it to another department.');
  }

  private async activeCorrection(client: PoolClient, messageId: string): Promise<ActiveCorrectionRow | null> {
    return (await client.query<ActiveCorrectionRow>(
      `SELECT lc.id, lc.ai_category, lc.ai_others_reason, lc.ai_product_category, lc.ai_confidence, lc.ai_label_source, lc.ai_needs_manual_review, lc.status
       FROM label_corrections lc WHERE lc.inbound_message_id = $1 AND ${ACTIVE_CORRECTION} FOR UPDATE`,
      [messageId],
    )).rows[0] ?? null;
  }

  /** What the classifier read for this categorization: the whole burst, one bubble per line. */
  private async classifiedText(client: PoolClient, anchorId: string): Promise<string> {
    const rows = (await client.query<BurstMessageRow>(
      `SELECT id, created_at, message_type, content FROM conversation_messages
       WHERE direction = 'INBOUND' AND (id = $1 OR processed_in_message_id = $1)
       ORDER BY created_at ASC, id ASC`,
      [anchorId],
    )).rows;
    return rows.length ? combineBurst(rows).text ?? '' : '';
  }

  private async current(conversationId: string, messageId: string): Promise<LabelResult> {
    const row = (await this.database.query<ManualLabelRow & {
      category: string; others_reason: string | null; product_category: string | null; label_source: string;
    }>(
      `SELECT mc.category, mc.others_reason, mc.product_category, mc.label_source, ${MANUAL_LABEL_COLUMNS}
       FROM message_categorizations mc
       LEFT JOIN label_corrections lc ON lc.inbound_message_id = mc.inbound_message_id AND mc.label_source = 'manual' AND ${ACTIVE_CORRECTION}
       WHERE mc.inbound_message_id = $1`,
      [messageId],
    )).rows[0];
    if (!row) throw new NotFoundException(`Message ${messageId} has no categorization`);
    return {
      message_id: messageId,
      conversation_id: conversationId,
      category: row.category,
      others_reason: row.others_reason,
      product_category: row.product_category,
      label_source: row.label_source === 'manual' ? 'manual' : row.label_source === 'conversation' ? 'conversation' : 'classifier',
      manual_label: toManualLabel(row),
    };
  }

  private activeProductGroups() {
    return (this.products?.allGroups() ?? []).filter((group) => group.active);
  }

  /** A product group is optional; when given it must be an active group of the live policy. */
  private checkProductGroup(code: string | null): string | null {
    if (!code) return null;
    const groups = this.activeProductGroups();
    const match = groups.find((group) => group.code === code);
    if (!match) {
      throw new BadRequestException(groups.length
        ? `Unknown product group ${code}. Active groups: ${groups.map((group) => group.code).join(', ')}`
        : `Unknown product group ${code}. The live policy has no active product groups`);
    }
    return match.code;
  }
}
