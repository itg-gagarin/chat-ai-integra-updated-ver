import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { Alert, Button } from '../../components';
import { api } from '../../lib';
import { useToast } from '../../toast';
import { t } from '../../i18n/t.ts';

/**
 * Takes a conversation out of "Needs review" when the label is fine as it is. A wrong label is
 * corrected on the message instead, which clears the mark as well.
 */
export function MarkReviewed({ id }: { id: string }) {
  const client = useQueryClient();
  const toast = useToast();
  const mark = useMutation({
    mutationFn: () => api(`/channels/conversations/${id}/reviewed`, { method: 'POST' }),
    onSuccess: async () => {
      toast({ title: t('Marked as reviewed'), body: t('The label stays the same. Nothing was sent.') });
      await Promise.all([['conversation', id], ['conversations'], ['reporting'], ['overview']].map((queryKey) => client.invalidateQueries({ queryKey })));
    },
  });
  return <>
    {mark.isError && <Alert tone="critical" title={t('Could not save this')}>{mark.error.message}</Alert>}
    <div className="mt-1"><Button variant="outline" size="sm" icon={Check} loading={mark.isPending} disabled={mark.isPending} onClick={() => mark.mutate()}>{t('Mark as reviewed')}</Button></div>
  </>;
}
