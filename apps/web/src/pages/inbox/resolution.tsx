import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Undo2 } from 'lucide-react';
import { Alert, Button, Locked } from '../../components';
import { api } from '../../lib';
import { formatTime, type ConversationResolution, type ConversationThread } from '../conversation-thread';
import { Fact, Facts, PanelSection } from './parts';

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

  return <PanelSection icon={CircleCheck} title="Resolution">
    {resolved
      ? <Facts>
          <Fact label="Resolved by">{resolved.by_name ?? '—'}</Fact>
          <Fact label="Resolved"><span className="tabular-nums">{formatTime(resolved.at)}</span></Fact>
        </Facts>
      : <p className="m-0 text-body text-muted" title="Marking it does not close the session or message the customer.">Not marked resolved.</p>}
    {change.isError && <Alert tone="critical" title="Could not save this">{change.error.message}</Alert>}
    {canAct
      ? <div className="mt-1 flex gap-2">
          {resolved
            ? <Button variant="outline" size="sm" icon={Undo2} loading={change.isPending} disabled={change.isPending} onClick={() => change.mutate('unresolve')}>Undo resolved</Button>
            : <Button variant="commit" size="sm" icon={CircleCheck} loading={change.isPending} disabled={change.isPending} onClick={() => change.mutate('resolve')}>Mark resolved</Button>}
        </div>
      : <Locked>Your role can view conversations only.</Locked>}
  </PanelSection>;
}
