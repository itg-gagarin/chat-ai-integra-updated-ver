import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { Card, DataTable, type DataTableColumn, Empty, Segmented, StatusPill, formatDateTime } from '../../components';
import { t } from '../../i18n/t.ts';
import { api } from '../../lib';
import { deviceName, senderAddress, type SignIn, signInOutcome } from './sign-ins';

const COLUMNS: ReadonlyArray<DataTableColumn<SignIn>> = [
  { key: 'who', label: t('Who'), render: (row) => <div className="min-w-0">
    <div className="max-w-60 truncate leading-[1.4] text-ink">{row.display_name ?? row.email}</div>
    {row.display_name && <div className="max-w-60 truncate text-small text-muted">{row.email}</div>}
  </div> },
  { key: 'outcome', label: t('Result'), phone: 'wide', render: (row) => <StatusPill plain dot tone={row.outcome === 'ok' ? 'emerald' : 'red'}>{signInOutcome(row.outcome)}</StatusPill> },
  { key: 'method', label: t('With'), render: (row) => <span className="flex flex-col">{row.method === 'google' ? 'Google' : t('Password')}<span className="text-small text-muted">{deviceName(row.device)}</span></span> },
  { key: 'when', label: t('When'), render: (row) => <span className="flex flex-col tabular-nums text-muted">{formatDateTime(row.created_at)}{senderAddress(row.address) && <span className="text-small">{senderAddress(row.address)}</span>}</span> },
];

/** Settings, Users: who signed in and who was refused, the latest 200. */
export function SignInsCard() {
  const query = useQuery({ queryKey: ['sign-ins'], queryFn: () => api<{ data: SignIn[] }>('/admin-users/sign-ins') });
  const [show, setShow] = useState<'all' | 'refused'>('all');
  const rows = (query.data?.data ?? []).filter((row) => show === 'all' || row.outcome !== 'ok');
  return <Card padding={0}>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-4 py-3 sm:px-5">
      <h2 className="m-0 text-h4 text-ink">{t('Sign-in history')}</h2>
      <Segmented label={t('Which sign-ins')} value={show} onChange={setShow} options={[{ id: 'all', label: t('All') }, { id: 'refused', label: t('Refused') }]}/>
    </div>
    {query.isLoading ? <div className="px-4 py-6 text-body text-muted" role="status">{t('Loading…')}</div>
      : query.isError ? <Empty title={t('Sign-in history unavailable')} body={query.error.message}/>
        : <DataTable columns={COLUMNS} rows={rows} rowKey={(row) => row.id} rowHeight={56} minWidth={640} paginate caption={t('Sign-in history')}
            empty={<Empty icon={History} title={show === 'all' ? t('No sign-ins yet') : t('Nobody was refused')}/>}/>}
  </Card>;
}
