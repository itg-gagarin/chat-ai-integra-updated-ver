import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '../../components';
import { api } from '../../lib';
import type { ConversationTakeover, ConversationThread } from '../conversation-thread';
import { t } from '../../i18n/t.ts';

export type TakeOverTarget = { id: string; name: string; email?: boolean };

/**
 * Taking a conversation over from the dashboard, always confirmed first: from then on the bot
 * does not reply and nothing is forwarded to a PIC until the session closes, and there is no
 * way to hand it back to the bot. On success the open thread shows the new status at once, and
 * every conversation list is refetched.
 */
export function useTakeOver() {
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<TakeOverTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);

  const confirm = async () => {
    if (!target) return;
    const { id } = target;
    setBusy(true); setError(null);
    try {
      const result = await api<{ data: { id: string; status: string; takeover: ConversationTakeover | null } }>(
        `/channels/conversations/${id}/takeover`, { method: 'POST' },
      );
      queryClient.setQueryData<{ data: ConversationThread }>(['conversation', id], (old) => old && {
        data: { ...old.data, status: result.data.status, takeover: result.data.takeover },
      });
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
    title={t('Take over this conversation?')}
    body={<div className="flex flex-col gap-2">
      <p className="m-0">{t('You will answer')}{' '}<span className="font-semibold text-ink">{target.name}</span>{' '}{t('yourself,')}{' '}{target.email ? t('by email') : t('on WhatsApp')}.</p>
      <p className="m-0">{t('The assistant stops replying and forwarding here until the session closes.')}</p>
      <p className="m-0">{t('It cannot be handed back: close the session when you are done.')}</p>
    </div>}
    confirmLabel={t('Take over')} cancelLabel={t('Cancel')} tone="primary" busy={busy}
    onConfirm={() => void confirm()} onCancel={() => setTarget(null)}
  />;

  return {
    request(next: TakeOverTarget) { setError(null); setTarget(next); },
    dialog,
    error,
    /** The conversation whose take over is in flight. */
    pendingId: busy ? target?.id : undefined,
  };
}
