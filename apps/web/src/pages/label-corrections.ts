/**
 * The "Label corrections" page (docs/MANUAL-LABELING-PLAN.md, Tahap B): types and the decisions
 * behind each row, kept free of React so they are tested under Node (label-corrections.test.ts).
 */
import type { Tone } from './conversation-thread.ts';
import { t } from '../i18n/t.ts';

export const CORRECTION_STATUSES = ['pending', 'approved', 'rejected', 'disabled'] as const;
export type CorrectionStatus = (typeof CORRECTION_STATUSES)[number];

export type ReviewAction = 'approve' | 'reject' | 'disable' | 'enable';

export type LabelCorrection = {
  id: string;
  inbound_message_id: string;
  conversation_id: string | null;
  /** Masked: phone numbers, emails and links are [phone], [email], [link]. */
  message_text: string;
  language: string | null;
  ai: { category: string; others_reason: string | null; product_category: string | null; confidence: string };
  human: { category: string; others_reason: string | null; product_category: string | null };
  note: string | null;
  status: CorrectionStatus;
  labelled_by: { name: string | null; email: string | null };
  labelled_at: string | null;
  reviewed_by: { name: string | null; email: string | null } | null;
  reviewed_at: string | null;
  /** Not replaced by a newer correction of the same message, and not undone. */
  active: boolean;
  inactive_reason: 'superseded' | 'undone' | null;
  embedding_model: string | null;
  /** Shown to the classifier when close enough. */
  usable: boolean;
};

export type CorrectionPage = {
  data: LabelCorrection[];
  meta: {
    status: CorrectionStatus | null; page: number; page_size: number; total: number; total_pages: number;
    embedding_model: string | null;
    counts: Record<CorrectionStatus, { active: number; total: number }>;
  };
};

export function isCorrectionStatus(value: string | null | undefined): value is CorrectionStatus {
  return (CORRECTION_STATUSES as readonly string[]).includes(value ?? '');
}

export const STATUS_LABEL: Record<CorrectionStatus, string> = {
  pending: t('Pending'), approved: t('Approved'), rejected: t('Rejected'), disabled: t('Disabled'),
};

export function statusTone(status: CorrectionStatus): Tone {
  if (status === 'approved') return 'emerald';
  if (status === 'pending') return 'amber';
  if (status === 'rejected') return 'red';
  return 'neutral';
}

/** The tabs: one per status, counting the corrections still in force (or all of them). */
export function statusTabs(counts: CorrectionPage['meta']['counts'] | undefined, includeInactive: boolean) {
  return CORRECTION_STATUSES.map((status) => ({
    id: status, label: STATUS_LABEL[status],
    count: counts ? (includeInactive ? counts[status].total : counts[status].active) : undefined,
  }));
}

/**
 * What can be done to a correction, in the order the buttons appear. Mirrors the API, which
 * enforces it: a replaced or undone correction can never become an example, so it can only be
 * rejected while pending, or disabled while approved.
 */
export function reviewActions(correction: Pick<LabelCorrection, 'status' | 'active'>): ReviewAction[] {
  if (correction.status === 'pending') return correction.active ? ['approve', 'reject'] : ['reject'];
  if (correction.status === 'approved') return ['disable'];
  if (correction.status === 'disabled') return correction.active ? ['enable'] : [];
  return [];
}

export const ACTION_LABEL: Record<ReviewAction, { label: string; busy: string; done: string }> = {
  approve: { label: t('Approve'), busy: t('Approving…'), done: t('Correction approved') },
  reject: { label: t('Reject'), busy: t('Rejecting…'), done: t('Correction rejected') },
  disable: { label: t('Disable'), busy: t('Disabling…'), done: t('Correction disabled') },
  enable: { label: t('Re-enable'), busy: t('Re-enabling…'), done: t('Correction re-enabled') },
};

/** What the toast adds after an action: whether the classifier will now use the correction. */
export function actionOutcome(action: ReviewAction): string {
  if (action === 'approve' || action === 'enable') return t('The classifier can now show it as an example for similar messages.');
  if (action === 'disable') return t('The classifier no longer shows it as an example.');
  return t('It will not be used as an example.');
}

/** Why an inactive correction is greyed out. */
export function inactiveLabel(reason: LabelCorrection['inactive_reason']): string | null {
  if (reason === 'superseded') return t('Replaced by a newer correction');
  if (reason === 'undone') return t('Undone');
  return null;
}

/** An approved correction the classifier will not show, and why. Null when it is used. */
export function notUsedReason(correction: Pick<LabelCorrection, 'status' | 'active' | 'usable' | 'embedding_model'>, model: string | null): string | null {
  if (correction.status !== 'approved' || correction.usable) return null;
  if (!correction.active) return t('Not used: no longer in force.');
  if (!model) return t('Not used: no embedding model is configured.');
  if (correction.embedding_model && correction.embedding_model !== model) {
    return t('Not used: embedded with {0}, not {1}. Disable and re-enable it to embed it again.', correction.embedding_model, model);
  }
  return t('Not used.');
}

/** "Sari", else the email, else "an admin". */
export function personName(person: { name: string | null; email: string | null } | null | undefined): string {
  return person?.name || person?.email || t('an admin');
}

/** The link to one correction on the page, from the thread's "Used 2 labelled examples". */
export function correctionLink(id: string): string {
  return `/label-corrections?id=${encodeURIComponent(id)}`;
}

export const QUEUE_PAGE_SIZES = [25, 50, 100] as const;

/** What the page shows, read from the URL and nothing else, so Back and Forward restore it. */
export type QueueView = { status: CorrectionStatus; includeInactive: boolean; focusId: string | null; page: number; pageSize: number };

export function queueView(params: URLSearchParams): QueueView {
  const status = params.get('status');
  const size = Number(params.get('size'));
  return {
    status: isCorrectionStatus(status) ? status : 'pending',
    includeInactive: params.get('inactive') === '1',
    focusId: params.get('id') || null,
    page: Math.max(1, Math.trunc(Number(params.get('page'))) || 1),
    pageSize: (QUEUE_PAGE_SIZES as readonly number[]).includes(size) ? size : QUEUE_PAGE_SIZES[0],
  };
}

export type QueueChange = Partial<Record<'status' | 'inactive' | 'id' | 'page' | 'size', string | null>>;

/**
 * The URL after a change. Defaults are left out (pending, page 1, 25 per page), and any change
 * other than the page itself starts again from page 1.
 */
export function queueSearch(current: URLSearchParams, changes: QueueChange): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === undefined || value === '') next.delete(key); else next.set(key, value);
  }
  if (!('page' in changes)) next.delete('page');
  if (next.get('status') === 'pending') next.delete('status');
  if (next.get('page') === '1') next.delete('page');
  if (next.get('size') === String(QUEUE_PAGE_SIZES[0])) next.delete('size');
  return next;
}
