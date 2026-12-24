import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { Alert, Button } from '../../components';
import { api } from '../../lib';
import { useToast } from '../../toast';
import type { ConversationThread } from '../conversation-thread';
import { t } from '../../i18n/t.ts';

/** Takes a conversation out of "Needs review". Shared by the bar above the thread and the table's row menu. */
export function useMarkReviewed() {
  const client = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (id: string) => api(`/channels/conversations/${id}/reviewed`, { method: 'POST' }),
    onSuccess: async (_, id) => {
      toast({ title: t('Marked as reviewed'), body: t('The label stays the same. Nothing was sent.') });
      await Promise.all([['conversation', id], ['conversations'], ['reporting'], ['overview']].map((queryKey) => client.invalidateQueries({ queryKey })));
    },
    onError: (cause) => toast({ tone: 'error', title: t('Could not save this'), body: cause instanceof Error ? cause.message : String(cause) }),
  });
}

/**
 * The bar above a conversation the AI was not sure about, at every screen width. The list judges
 * the opening message, so any message still waiting shows it.
 */
export function ReviewBar({ thread, canAct, className }: { thread: ConversationThread; canAct: boolean; className?: string }) {
  const mark = useMarkReviewed();
  if (!thread.messages.some((message) => message.categorization?.needs_manual_review)) return null;
  return <Alert tone="warning" className={className} title={t('Needs review: is the label right?')}
    action={canAct && <Button variant="outline" size="sm" icon={Check} loading={mark.isPending} disabled={mark.isPending} onClick={() => mark.mutate(thread.id)}>
      {t('Mark as reviewed')}
    </Button>}/>;
}
