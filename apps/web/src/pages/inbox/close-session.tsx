import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '../../components';
import { api } from '../../lib';
import type { ConversationThread } from '../conversation-thread';
import { t } from '../../i18n/t.ts';

export type CloseTarget = { id: string; name: string };

/**
 * Closing a session, shared by the table rows and the context panel. Always confirmed first: the
 * customer's next message then starts a new conversation. On success the open thread shows the
 * new status at once, and every conversation list (this one and Overview's) is refetched.
 */
export function useCloseSession() {
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<CloseTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);

  const confirm = async () => {
    if (!target) return;
    const { id } = target;
    setBusy(true); setError(null);
    try {
      const result = await api<{ data: { id: string; status: string } }>(`/channels/conversations/${id}/close`, { method: 'POST' });
      queryClient.setQueryData<{ data: ConversationThread }>(['conversation', id], (old) => old && { data: { ...old.data, status: result.data.status } });
      setTarget(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['conversation', id] }),
        queryClient.invalidateQueries({ queryKey: ['conversations'] }),
      ]);
    } catch (cause) {
      setTarget(null);
      setError({ id, message: cause instanceof Error ? cause.message : String(cause) });
    } finally { setBusy(false); }
  };

  const dialog = target && <ConfirmDialog
    title={t('Close this session?')}
    body={<>{t('Close the session for')}{' '}<span className="font-semibold text-ink">{target.name}</span>{t('. Their next message will start a new conversation. The history is kept.')}</>}
    confirmLabel={t('Close session')} cancelLabel={t('Cancel')} busy={busy}
    onConfirm={() => void confirm()} onCancel={() => setTarget(null)}
  />;

  return {
    request(next: CloseTarget) { setError(null); setTarget(next); },
    dialog,
    error,
    dismissError() { setError(null); },
    /** The conversation whose close is in flight. */
    closingId: busy ? target?.id : undefined,
  };
}
