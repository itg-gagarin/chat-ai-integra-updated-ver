import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Search } from 'lucide-react';
import { Alert, Button, Card, ConfirmDialog, StatusPill, Toggle, formatDate, formatDateTime } from '../../components';
import { useAuth } from '../../auth';
import { api } from '../../lib';
import { useToast } from '../../toast';
import { t } from '../../i18n/t.ts';

type StaffImport = {
  mode: 'check' | 'import'; include_other: boolean; status: 'running' | 'done' | 'stopped';
  customers: number; total: number; staff: number; other: number; own: number; no_conversation: number; not_allowed: number; unread: number;
  oldest: string | null; error: string | null; started_at: string; finished_at: string | null; by: string;
};

/**
 * The one-time import of messages staff sent from WhatsApp before the platform read those. Checked
 * first, so the numbers are seen before anything is saved. Super admins only, as on the server.
 */
export function WhatsappImportCard() {
  const { user } = useAuth();
  const client = useQueryClient();
  const toast = useToast();
  const [other, setOther] = useState(false);
  const [asking, setAsking] = useState(false);
  const allowed = user?.role === 'SUPER_ADMIN';
  const query = useQuery({
    queryKey: ['whatsapp-import'], queryFn: () => api<{ data: StaffImport | null }>('/channels/whatsapp-import'), enabled: allowed,
    refetchInterval: (current) => current.state.data?.data?.status === 'running' ? 5_000 : false,
  });
  const start = useMutation({
    mutationFn: (mode: StaffImport['mode']) => api<{ data: StaffImport }>('/channels/whatsapp-import', { method: 'POST', body: JSON.stringify({ mode, include_other: mode === 'import' && other }) }),
    onSuccess: (result) => { client.setQueryData(['whatsapp-import'], result); setAsking(false); },
    onError: (cause) => { setAsking(false); toast({ tone: 'error', title: t('Not started'), body: cause instanceof Error ? cause.message : String(cause) }); },
  });
  if (!allowed) return null;

  const state = query.data?.data ?? null;
  const running = state?.status === 'running';
  const checked = state?.mode === 'check' && state.status === 'done';
  const found = checked ? state.staff + (other ? state.other : 0) : 0;
  const rows: Array<[string, number]> = state ? [
    [state.mode === 'check' ? t('Staff messages found') : t('Staff messages added'), state.staff],
    [state.mode === 'import' && !state.include_other ? t('Sent by another system, left out') : t('Sent by another system'), state.other],
    [t('Already in the platform'), state.own],
    [t('Before the first conversation, left out'), state.no_conversation],
    ...(state.not_allowed ? [[t('Customers left out by testing mode'), state.not_allowed] as [string, number]] : []),
    ...(state.unread ? [[t('Customers that could not be read'), state.unread] as [string, number]] : []),
  ] : [];

  return <Card title={t('Past WhatsApp messages')} subtitle={t('What staff sent from WhatsApp in the last 2 days')}
    actions={state ? <StatusPill dot tone={running ? 'amber' : state.status === 'done' ? 'emerald' : 'red'}>
      {running ? (state.mode === 'check' ? t('Checking') : t('Importing')) : state.status === 'done' ? (state.mode === 'check' ? t('Checked') : t('Imported')) : t('Stopped')}
    </StatusPill> : undefined}>
    <div className="flex flex-col gap-4">
      {state && <div className="flex max-w-xl flex-col gap-3">
        <span className="text-small text-muted tabular-nums">
          {running && !state.total ? t('Waiting for the chat list. This can take a minute.') : running ? t('{0} of {1} customers read, about 10 a minute. You can leave this page.', state.customers, state.total) : t('{0} customers read, {1}', state.customers, formatDateTime(state.finished_at))}
          {state.oldest ? ` · ${t('oldest message {0}', formatDate(state.oldest))}` : ''}
        </span>
        <dl className="m-0 divide-y divide-hairline rounded-md border border-hairline">
          {rows.map(([label, value]) => <div key={label} className="flex items-center justify-between gap-4 px-3 py-2">
            <dt className="min-w-0 text-muted">{label}</dt><dd className="m-0 font-medium tabular-nums">{value}</dd>
          </div>)}
        </dl>
        {state.status === 'stopped' && <Alert tone="critical" title={t('WhatsApp could not be read')}>{state.error}</Alert>}
      </div>}
      {checked && state.other > 0 && <Toggle checked={other} onChange={setOther} label={t('Also add messages sent by another system')}
        hint={t('Turn this on if staff replied from the api.co.id inbox and their messages are counted there.')}/>}
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" icon={Search} loading={running && state.mode === 'check'} disabled={running || start.isPending || query.isLoading} onClick={() => start.mutate('check')}>
          {state ? t('Check again') : t('Check past messages')}
        </Button>
        {checked && <Button variant="commit" icon={Download} disabled={!found || start.isPending} onClick={() => setAsking(true)}>{t('Import {0} messages', found)}</Button>}
      </div>
    </div>
    {asking && <ConfirmDialog tone="primary" title={t('Import {0} messages?', found)}
      body={t('They are added to the conversations they belong to, at the time they were sent. Nothing is sent, and no conversation is taken over.')}
      confirmLabel={t('Import')} busy={start.isPending} onConfirm={() => start.mutate('import')} onCancel={() => setAsking(false)}/>}
  </Card>;
}
