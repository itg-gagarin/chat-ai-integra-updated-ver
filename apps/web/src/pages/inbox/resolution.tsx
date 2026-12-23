import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Undo2 } from 'lucide-react';
import { Alert, Button, Locked } from '../../components';
import { api } from '../../lib';
import { formatTime, type ConversationResolution, type ConversationThread } from '../conversation-thread';
import { Fact, Facts, PanelSection } from './parts';
import { t } from '../../i18n/t.ts';

/**
 * Whether a person has marked this matter settled (Phase 2, item 14). Apart from the session: an
 * open conversation stays open, and a closed one can still be marked. Shown where the category has
 * the button, and on a conversation marked before the button was switched off.
 */
export function Resolution({ thread, canAct }: { thread: ConversationThread; canAct: boolean }) {
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: (action: 'resolve' | 'unresolve') =>
      api<{ data: { resolved: ConversationResolution | null } }>(`/channels/conversations/${thread.id}/${action}`, { method: 'POST' }),
    onSuccess: async ({ data }) => {
      queryClient.setQueryData<{ data: ConversationThread }>(['conversation', thread.id], (old) => old && { data: { ...old.data, resolved: data.resolved } });
      await queryClient.invalidateQueries({ queryKey: ['reporting'] });
    },
  });
  const { resolved } = thread;
  if (!thread.resolvable && !resolved) return null;

  return <PanelSection icon={CircleCheck} title={t('Resolution')}>
    {resolved
      ? <Facts>
          <Fact label={t('Resolved by')}>{resolved.by_name ?? '—'}</Fact>
          <Fact label={t('Resolved')}><span className="tabular-nums">{formatTime(resolved.at)}</span></Fact>
        </Facts>
      : <p className="m-0 text-body text-muted" title={t('Marking it does not close the session or message the customer.')}>{t('Not marked resolved.')}</p>}
    {change.isError && <Alert tone="critical" title={t('Could not save this')}>{change.error.message}</Alert>}
    {canAct
      ? <div className="mt-1 flex gap-2">
          {resolved
            ? <Button variant="outline" size="sm" icon={Undo2} loading={change.isPending} disabled={change.isPending} onClick={() => change.mutate('unresolve')}>{t('Undo resolved')}</Button>
            : <Button variant="commit" size="sm" icon={CircleCheck} loading={change.isPending} disabled={change.isPending} onClick={() => change.mutate('resolve')}>{t('Mark resolved')}</Button>}
        </div>
      : <Locked>{t('Your role can view conversations only.')}</Locked>}
  </PanelSection>;
}
