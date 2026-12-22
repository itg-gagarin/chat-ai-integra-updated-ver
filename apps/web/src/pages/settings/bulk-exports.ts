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
    case 'queued': return { label: 'Waiting', tone: 'commit' };
    case 'running': return { label: `${entry.conversations_done} of ${entry.conversations_total}`, tone: 'commit' };
    case 'done': return { label: 'Ready', tone: 'emerald' };
    case 'failed': return { label: 'Failed', tone: 'red' };
    case 'interrupted': return { label: 'Interrupted', tone: 'amber' };
    default: return { label: 'File removed', tone: 'neutral' };
  }
}

const count = (value: number, one: string) => `${String(value).replace(/\B(?=(\d{3})+$)/g, ',')} ${one}${value === 1 ? '' : 's'}`;

/** What the chosen filters hold, in one sentence, and whether it can be exported. */
export function previewText(preview: BulkExportPreview): { text: string; ok: boolean } {
  const left = preview.confidential_left_out ? ` ${count(preview.confidential_left_out, 'confidential conversation')} left out.` : '';
  if (!preview.conversations) return { ok: false, text: `No conversation to export.${left}` };
  const size = `${count(preview.conversations, 'conversation')} with ${count(preview.messages, 'message')}.${left}`;
  if (!preview.too_large) return { ok: true, text: size };
  return { ok: false, text: `${size} One file holds at most ${count(preview.max_conversations, 'conversation')} and ${count(preview.max_messages, 'message')}: choose a shorter period or fewer categories.` };
}

/** Why the period cannot be used, or null. */
export function periodProblem(from: string, to: string): string | null {
  if (!from || !to) return 'Choose both days';
  return to < from ? 'The last day is before the first' : null;
}

/** The first of this month and today, on the browser's calendar. */
export function defaultPeriod(now: Date): { from: string; to: string } {
  const pad = (value: number) => String(value).padStart(2, '0');
  const month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  return { from: `${month}-01`, to: `${month}-${pad(now.getDate())}` };
}
