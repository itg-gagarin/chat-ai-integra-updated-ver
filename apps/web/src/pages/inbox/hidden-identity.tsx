import { useMutation } from '@tanstack/react-query';
import { Eye, EyeOff } from 'lucide-react';
import { Alert, Button } from '../../components';
import { useAuth } from '../../auth';
import { api } from '../../lib';
import { formatTime } from '../conversation-thread';
import { Fact, Facts } from './parts';
import { t } from '../../i18n/t.ts';

type Identity = { display_name: string | null; external_id: string | null; seen_before: Array<{ admin_email: string; viewed_at: string }> };

/**
 * Under the contact of a confidential conversation: that its sender is hidden and, for a super admin,
 * the button that shows them. What it shows is not cached, so leaving the conversation hides it again.
 */
export function HiddenIdentity({ conversationId }: { conversationId: string }) {
  const superAdmin = useAuth().user?.role === 'SUPER_ADMIN';
  const look = useMutation({ gcTime: 0, mutationFn: () => api<{ data: Identity }>(`/channels/conversations/${conversationId}/identity`, { method: 'POST' }) });
  const found = look.data?.data;
  return <div className="flex flex-col gap-2.5 rounded-md border border-hairline p-3 text-small text-muted">
    <span className="flex items-start gap-2"><EyeOff size={14} aria-hidden="true" className="mt-0.5 shrink-0"/>
      {superAdmin ? t('This category is confidential, so the name and number are hidden. Each time somebody shows them is recorded.')
        : t('This category is confidential, so the name and number are hidden. A super admin can show them.')}</span>
    {found ? <>
      <Facts>
        <Fact label={t('Name')}>{found.display_name ?? '—'}</Fact>
        <Fact label={t('Contact')}><span className="break-all tabular-nums">{found.external_id ?? '—'}</span></Fact>
      </Facts>
      {found.seen_before.length > 0 && <span className="text-caption">{t('Shown before to:')}{' '}{found.seen_before.map((view) => `${view.admin_email} (${formatTime(view.viewed_at)})`).join(', ')}</span>}
      <div><Button variant="outline" size="sm" icon={EyeOff} onClick={() => look.reset()}>{t('Hide identity')}</Button></div>
    </> : superAdmin && <div><Button variant="outline" size="sm" icon={Eye} loading={look.isPending} disabled={look.isPending} onClick={() => look.mutate()}>{t('Show identity')}</Button></div>}
    {look.isError && <Alert tone="critical" title={t('Could not show the identity')}>{look.error.message}</Alert>}
  </div>;
}
