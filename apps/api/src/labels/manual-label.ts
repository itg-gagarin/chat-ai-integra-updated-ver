/**
 * How a manual label reads outside the database: in the thread under the message it corrects, and
 * as the answer to the label endpoint. Plain functions, no Nest, so the history service can use
 * them without depending on the label module.
 */

export const LABEL_CORRECTION_STATUSES = ['pending', 'approved', 'rejected', 'disabled'] as const;
export type LabelCorrectionStatus = (typeof LABEL_CORRECTION_STATUSES)[number];

/** The AI's label as the categorization held it before the first correction. */
export interface AiLabel {
  category: string;
  others_reason: string | null;
  product_category: string | null;
  confidence: string;
  label_source: 'classifier' | 'conversation';
}

export interface ManualLabel {
  correction_id: string;
  /** Review status (Tahap B). Every correction starts `pending`; the label applies either way. */
  status: LabelCorrectionStatus;
  note: string | null;
  labelled_at: string | null;
  labelled_by: { id: string | null; name: string | null; email: string | null };
  ai: AiLabel;
}

/** The columns the thread and the endpoint select for an active correction. */
export interface ManualLabelRow {
  correction_id: string | null;
  correction_status?: string | null;
  correction_note?: string | null;
  labelled_at?: Date | string | null;
  labelled_by_id?: string | null;
  labelled_by_name?: string | null;
  labelled_by_email?: string | null;
  ai_category?: string | null;
  ai_others_reason?: string | null;
  ai_product_category?: string | null;
  ai_confidence?: string | null;
  ai_label_source?: string | null;
}

/**
 * The SELECT list for the active correction joined as `lc` (joined on ACTIVE_CORRECTION below).
 */
export const MANUAL_LABEL_COLUMNS = `
  lc.id AS correction_id, lc.status AS correction_status, lc.note AS correction_note, lc.created_at AS labelled_at,
  lc.created_by AS labelled_by_id, lc.created_by_name AS labelled_by_name, lc.created_by_email AS labelled_by_email,
  lc.ai_category, lc.ai_others_reason, lc.ai_product_category, lc.ai_confidence, lc.ai_label_source`;

/** The one correction still in force for a message: not replaced by a newer one, not undone. */
export const ACTIVE_CORRECTION = 'lc.superseded_by IS NULL AND lc.undone_at IS NULL';

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function status(value: string | null | undefined): LabelCorrectionStatus {
  return (LABEL_CORRECTION_STATUSES as readonly string[]).includes(value ?? '') ? value as LabelCorrectionStatus : 'pending';
}

/** Null when the row carries no active correction. */
export function toManualLabel(row: ManualLabelRow): ManualLabel | null {
  if (!row.correction_id || !row.ai_category) return null;
  return {
    correction_id: row.correction_id,
    status: status(row.correction_status),
    note: row.correction_note || null,
    labelled_at: iso(row.labelled_at),
    labelled_by: { id: row.labelled_by_id ?? null, name: row.labelled_by_name || null, email: row.labelled_by_email || null },
    ai: {
      category: row.ai_category,
      others_reason: row.ai_others_reason ?? null,
      product_category: row.ai_product_category ?? null,
      confidence: row.ai_confidence ?? 'low',
      label_source: row.ai_label_source === 'conversation' ? 'conversation' : 'classifier',
    },
  };
}
