/**
 * Manual labels (docs/MANUAL-LABELING-PLAN.md, 2026-11-04): the decisions behind the "Correct
 * label" dialog and the marker on a relabelled message, kept free of React so they can be tested
 * under Node (manual-label.test.ts).
 */
import type { ManualLabel, ThreadCategorization, ThreadMessage } from '../conversation-thread.ts';
import { t } from '../../i18n/t.ts';
import { canActOnConversations } from './takeover.ts';

/** Whoever may answer a conversation corrects its labels. Mirrors LABEL_MESSAGE_ROLES in the API, which enforces it. */
export const canLabelMessages = canActOnConversations;

/** Only a super admin decides what the AI learns from them. Mirrors MANUAL_LABEL_ROLES in the API. */
export function canReviewLabels(role: string | null | undefined): boolean {
  return role === 'SUPER_ADMIN';
}

/** Only a categorized customer message, which in a burst is the anchor, has a label to correct. */
export function canCorrect(message: Pick<ThreadMessage, 'direction' | 'role' | 'categorization'>): boolean {
  return message.direction === 'INBOUND' && message.role === 'USER' && Boolean(message.categorization);
}

/** The API's limit on a correction note. */
export const LABEL_NOTE_MAX_LENGTH = 500;

/**
 * Short names for the six OTHERS reasons: the dialog's choice, and the AI label in the marker,
 * the dialog and Details ("AI said OTHERS / File with no caption"). The codes are what is stored.
 */
export const OTHERS_REASON_CHOICES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'out_of_scope', label: t('Out of scope') },
  { value: 'spam', label: t('Spam or unrelated pitch') },
  { value: 'greeting', label: t('Greeting only') },
  { value: 'media_no_caption', label: t('File with no caption') },
  { value: 'admin', label: t('Automated or administrative') },
  { value: 'unclear', label: t('Unclear') },
];

/** What the dialog offers, from GET /channels/label-options. */
export type LabelOptions = {
  categories: string[];
  others_reasons: string[];
  product_groups: Array<{ code: string; label: string }>;
  note_max_length: number;
};

export type LabelForm = { category: string; others_reason: string; product_category: string; note: string };

/**
 * The dialog starts from the label the message has now. On a message already labelled by hand that
 * is the current manual label, note included, so saving it again does not drop the note.
 */
export function initialLabelForm(
  categorization: Pick<ThreadCategorization, 'category' | 'others_reason' | 'product_category'> & Partial<Pick<ThreadCategorization, 'label_source' | 'manual_label'>> | null | undefined,
): LabelForm {
  const manual = categorization?.label_source === 'manual' ? categorization.manual_label ?? null : null;
  return {
    category: categorization?.category ?? '',
    others_reason: categorization?.category === 'OTHERS' ? categorization.others_reason ?? '' : '',
    product_category: categorization?.category === 'SALES' ? categorization.product_category ?? '' : '',
    note: manual?.note ?? '',
  };
}

/** The readable name of an OTHERS reason code; an unknown code is shown as it is. */
export function othersReasonName(code: string): string {
  return OTHERS_REASON_CHOICES.find((choice) => choice.value === code)?.label ?? code;
}

export type LabelFormProblems = Partial<Record<keyof LabelForm, string>>;

/** The same rules the API applies, so the dialog says what is wrong before it is sent. */
export function labelFormProblems(form: LabelForm, maxNote = LABEL_NOTE_MAX_LENGTH): LabelFormProblems {
  const problems: LabelFormProblems = {};
  if (!form.category) problems.category = t('Choose a category.');
  if (form.category === 'OTHERS' && !form.others_reason) problems.others_reason = t('Choose why this message is OTHERS.');
  const note = form.note.trim().length;
  if (note > maxNote) problems.note = t('Keep the note to {0} characters. This one has {1}.', maxNote.toLocaleString(), note.toLocaleString());
  return problems;
}

/** The request body: the OTHERS reason only for OTHERS, the product group only for SALES. */
export function labelPayload(form: LabelForm) {
  return {
    category: form.category,
    others_reason: form.category === 'OTHERS' ? form.others_reason || null : null,
    product_category: form.category === 'SALES' ? form.product_category || null : null,
    note: form.note.trim() || null,
  };
}

/** "Labelled by Sari", from the name, else the email, of the person who did it. */
export function labelledBy(manual: Pick<ManualLabel, 'labelled_by'>): string {
  return t('Labelled by {0}', labellerName(manual));
}

/** The name, else the email, of the person who labelled the message. */
export function labellerName(manual: Pick<ManualLabel, 'labelled_by'>): string {
  return manual.labelled_by.name || manual.labelled_by.email || t('an admin');
}

/**
 * "AI said OTHERS / unclear": the AI's own label, with its OTHERS reason or product group. The
 * codes are server data and shown as they are.
 */
export function aiSaid(manual: Pick<ManualLabel, 'ai'>): string {
  return t('AI said {0}', aiLabelText(manual));
}

/**
 * "OTHERS / File with no caption", "SALES / DOORS", "HR": the AI's label on its own. The reason is
 * named in words; the category and product group codes are server data and shown as they are.
 */
export function aiLabelText(manual: Pick<ManualLabel, 'ai'>): string {
  return labelText(manual.ai);
}

/** Any label in the same words: "OTHERS / Spam or unrelated pitch", "SALES / DOORS", "HR". */
export function labelText(label: { category: string; others_reason?: string | null; product_category?: string | null }): string {
  const detail = label.others_reason ? othersReasonName(label.others_reason) : label.product_category;
  return `${label.category}${detail ? ` / ${detail}` : ''}`;
}

/** "Used 2 labelled examples": the Details line of a message the classifier was shown examples for. */
export function examplesUsedLabel(count: number): string {
  return t('Used {0} labelled example{1}', count, count === 1 ? '' : 's');
}

/** The review status of a correction, as a short noun. */
export function correctionStatusLabel(status: ManualLabel['status']): string {
  if (status === 'approved') return t('Approved');
  if (status === 'rejected') return t('Rejected');
  if (status === 'disabled') return t('Disabled');
  return t('Pending review');
}
