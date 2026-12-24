import { useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib';
import type { ConversationThread } from '../conversation-thread';
import type { ConversationPage } from './list-state';

/**
 * An open conversation is read, for this account only, up to the newest message on screen; one that
 * arrives while it stays open is read as soon as it shows. The mark is a convenience, so a failure is
 * tried again quietly and never interrupts the reader.
 */
export function useMarkRead(thread: ConversationThread | undefined) {
  const client = useQueryClient();
  const { mutate } = useMutation({
    mutationFn: ({ id, newest }: { id: string; newest: string }) =>
      api(`/channels/conversations/${id}/read`, { method: 'POST', body: JSON.stringify({ message_id: newest }) }),
    retry: 2,
    onSuccess: (_, { id }) => {
      // Straight into the lists on screen: asking for them again would only bring back the same rows.
      client.setQueriesData<ConversationPage>({ queryKey: ['conversations'] }, (page) => Array.isArray(page?.data)
        ? { ...page, data: page.data.map((row) => (row.id === id ? { ...row, unread: 0 } : row)) } : page);
      void client.invalidateQueries({ queryKey: ['conversations', 'counts'] });
    },
  });
  const id = thread?.id;
  const newest = thread?.messages.at(-1)?.id;
  useEffect(() => { if (id && newest) mutate({ id, newest }); }, [id, newest, mutate]);
}
