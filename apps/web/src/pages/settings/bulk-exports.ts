import { t } from '../../i18n/t.ts';
/** Settings → Exports without React (Phase 2, item 11). */
export interface BulkExport {
  id: string; status: 'queued' | 'running' | 'done' | 'failed' | 'interrupted' | 'expired';
  admin_email: string; date_from: string; date_to: string; categories: string[] | null; include_confidential: boolean;
  conversations_total: number; conversations_done: number; message_count: number;
  created_at: string; expires_at: string | null; file_name: string | null; file_size: number | null;
  download_count: number; error: string | null; downloadable: boolean;
}

export interface BulkExportPreview {
  conversations: number; messages: number; confidential_left_out: number;
  max_conversations: number; max_messages: number; too_large: boolean;
}

export const isActive = (entry: Pick<BulkExport, 'status'>) => entry.status === 'queued' || entry.status === 'running';

export function exportStatus(entry: Pick<BulkExport, 'status' | 'conversations_done' | 'conversations_total'>): { label: string; tone: 'neutral' | 'commit' | 'emerald' | 'red' | 'amber' } {
  switch (entry.status) {
    case 'queued': return { label: t('Waiting'), tone: 'commit' };
    case 'running': return { label: t('{0} of {1}', entry.conversations_done, entry.conversations_total), tone: 'commit' };
    case 'done': return { label: t('Ready'), tone: 'emerald' };
    case 'failed': return { label: t('Failed'), tone: 'red' };
    case 'interrupted': return { label: t('Interrupted'), tone: 'amber' };
    default: return { label: t('File removed'), tone: 'neutral' };
  }
}

const count = (value: number, one: string) => `${String(value).replace(/\B(?=(\d{3})+$)/g, ',')} ${t(value === 1 ? one : `${one}s`)}`;

/** What the chosen filters hold, in one sentence, and whether it can be exported. */
export function previewText(preview: BulkExportPreview): { text: string; ok: boolean } {
  const left = preview.confidential_left_out ? t(' {0} left out.', count(preview.confidential_left_out, 'confidential conversation')) : '';
  if (!preview.conversations) return { ok: false, text: t('No conversation to export.{0}', left) };
  const size = t('{0} with {1}.{2}', count(preview.conversations, 'conversation'), count(preview.messages, 'message'), left);
  if (!preview.too_large) return { ok: true, text: size };
  return { ok: false, text: t('{0} One file holds at most {1} and {2}: choose a shorter period or fewer categories.', size, count(preview.max_conversations, 'conversation'), count(preview.max_messages, 'message')) };
}

/** Why the period cannot be used, or null. */
export function periodProblem(from: string, to: string): string | null {
  if (!from || !to) return t('Choose both days');
  return to < from ? t('The last day is before the first') : null;
}

/** The first of this month and today, on the browser's calendar. */
export function defaultPeriod(now: Date): { from: string; to: string } {
  const pad = (value: number) => String(value).padStart(2, '0');
  const month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  return { from: `${month}-01`, to: `${month}-${pad(now.getDate())}` };
}
