import { Fragment, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Pencil, Plus, Search, Trash2, UserCheck, UserX, UsersRound } from 'lucide-react';
import { useAuth } from '../../auth';
import { Avatar, Button, Card, ConfirmDialog, DataTable, type DataTableColumn, DropdownMenu, Empty, Input, type MenuItem, StatusPill, TableToolbar, formatDateTime, formatRecent } from '../../components';
import { api } from '../../lib';
import { useToast } from '../../toast';
import { AccessPills, usePics } from './access-parts';
import { disableBlocked, roleLabel, rolesFor, type AdminAccount } from './admin-users';
import { SignInsCard } from './sign-ins-card';
import { ResetPasswordDialog, UserFormDialog, type UserDialogState } from './user-dialogs';
import { t } from '../../i18n/t.ts';

const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

/**
 * Settings → Users, super admin only (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 6; the API refuses
 * everyone else). One row per account: who, what they may do (role), whose customers they see
 * (departments), and whether they can sign in. Every change ends in a toast and is recorded in
 * the server's audit log.
 */
export function UsersCard() {
  const { user, logout } = useAuth();
  const client = useQueryClient();
  const toast = useToast();
  const query = useQuery({ queryKey: ['admin-users'], queryFn: () => api<{ data: AdminAccount[] }>('/admin-users') });
  const accounts = query.data?.data ?? [];
  const desks = usePics().data?.destinations ?? [];
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  const shown = accounts.filter((account) => !needle || [account.display_name, account.email, roleLabel(account.role), ...account.departments, ...account.teams.map((team) => desks.find((desk) => desk.routing_key === team)?.label ?? team)].some((value) => value.toLowerCase().includes(needle)));
  const [dialog, setDialog] = useState<UserDialogState | null>(null);
  const [resetting, setResetting] = useState<AdminAccount | null>(null);
  const [disabling, setDisabling] = useState<AdminAccount | null>(null);
  const [deleting, setDeleting] = useState<AdminAccount | null>(null);

  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: ['admin-users'] }), client.invalidateQueries({ queryKey: ['pic'] })]);

  const setStatus = useMutation({
    mutationFn: ({ account, enable }: { account: AdminAccount; enable: boolean }) =>
      api(`/admin-users/${account.id}/${enable ? 'enable' : 'disable'}`, { method: 'POST', body: '{}' }),
    onSuccess: async (_result, { account, enable }) => {
      setDisabling(null);
      await refresh();
      toast({
        title: enable ? t('{0} enabled', account.display_name) : t('{0} disabled', account.display_name),
        body: enable ? t('They can sign in again.') : t('Signed out now; they cannot sign in until enabled again.'),
      });
    },
    onError: (cause, { account }) => toast({ tone: 'error', title: t('Could not change {0}', account.display_name), body: message(cause) }),
  });

  const remove = useMutation({
    mutationFn: (account: AdminAccount) => api(`/admin-users/${account.id}/delete`, { method: 'POST', body: '{}' }),
    onSuccess: async (_result, account) => {
      setDeleting(null);
      await refresh();
      toast({ title: t('{0} deleted', account.display_name), body: t('They can no longer sign in.') });
    },
    onError: (cause, account) => toast({ tone: 'error', title: t('Could not delete {0}', account.display_name), body: message(cause) }),
  });

  const actionsFor = (account: AdminAccount): MenuItem[] => {
    const blocked = disableBlocked(account, user?.id, accounts);
    return [
      { label: t('Edit'), icon: Pencil, onSelect: () => setDialog({ mode: 'edit', account }) },
      { label: t('Reset password'), icon: KeyRound, onSelect: () => setResetting(account) },
      account.status === 'ACTIVE'
        ? { label: t('Disable'), icon: UserX, destructive: true, disabled: Boolean(blocked) || setStatus.isPending, hint: blocked ?? t('Signs them out and stops sign-in'),
            onSelect: () => setDisabling(account) }
        : { label: t('Enable'), icon: UserCheck, disabled: setStatus.isPending, hint: t('Lets them sign in again'),
            onSelect: () => setStatus.mutate({ account, enable: true }) },
      { label: t('Delete'), icon: Trash2, destructive: true, disabled: Boolean(blocked) || remove.isPending, hint: blocked ?? t('Removes the login for good'), onSelect: () => setDeleting(account) },
    ];
  };

  const columns: ReadonlyArray<DataTableColumn<AdminAccount>> = [
    {
      key: 'name', label: t('Name'), render: (account) => <div className="flex items-center gap-3">
        <Avatar name={account.display_name}/>
        <div className="min-w-0">
          <div className="max-w-60 truncate font-medium leading-[1.4] text-ink">{account.display_name}{account.id === user?.id && <span className="font-normal text-muted">{' ('}{t('you)')}</span>}</div>
          <div className="max-w-60 truncate text-small text-muted">{account.email}</div>
        </div>
      </div>,
    },
    { key: 'role', label: t('Role'), render: (account) => <span className="flex flex-col">{roleLabel(account.role)}
      {account.pic_access && <span className="text-small text-muted">{t('Follows their PIC teams')}</span>}</span> },
    {
      key: 'departments', label: <span title={t('Whose customers this account sees')}>{t('Departments')}</span>, phone: 'wide',
      render: (account) => account.role === 'SUPER_ADMIN' || account.departments.length === 0
        ? <span className="text-muted" title={account.role === 'SUPER_ADMIN' ? undefined : t('Except confidential categories')}>{t('All departments')}</span>
        : <div className="py-2"><AccessPills access={account} desks={desks}/></div>,
    },
    {
      key: 'status', label: t('Status'), render: (account) => <span className="flex flex-col">
        {account.status === 'ACTIVE' ? <StatusPill plain tone="emerald" dot>{t('Active')}</StatusPill> : <StatusPill plain dot>{t('Disabled')}</StatusPill>}
        <span className="text-small text-muted tabular-nums" title={formatDateTime(account.last_login_at)}>{account.last_login_at ? t('Seen {0}', formatRecent(account.last_login_at)) : t('Never signed in')}</span>
      </span>,
    },
    {
      key: 'actions', label: <span className="sr-only">{t('Actions')}</span>, align: 'right', sticky: 'right', width: 64, className: '!px-3',
      render: (account) => <DropdownMenu label={t('Actions for {0}', account.display_name)} items={actionsFor(account)}/>,
    },
  ];

  return <>
    <Card padding={0}>
      <TableToolbar action={<Button variant="advance" icon={Plus} onClick={() => setDialog({ mode: 'create' })}>{t('Add user')}</Button>}>
        <div className="w-full sm:w-60"><Input compact icon={Search} value={search} placeholder={t('Search')} aria-label={t('Search users by name, email, role or department')}
          onChange={(event) => setSearch(event.target.value)}/></div>
      </TableToolbar>
      <div>
        {query.isLoading
          ? <div className="px-4 py-6 text-body text-muted" role="status">{t('Loading users…')}</div>
          : query.isError
            ? <Empty title={t('Users unavailable')} body={message(query.error)}/>
            : <DataTable columns={columns} rows={shown} rowKey={(account) => account.id} rowHeight={56} minWidth={760} paginate
                caption={t('Dashboard users')} rowClassName={(account) => account.status === 'DISABLED' ? '[&>td:not(:last-child)]:opacity-60' : undefined}
                empty={<Empty icon={UsersRound} title={needle ? t('No user matches') : t('No users yet')}/>}/>}
      </div>
    </Card>

    <SignInsCard/>

    <Card title={t('What each role can do')}>
      <dl className="m-0 grid gap-x-6 gap-y-3 text-body sm:grid-cols-[160px_minmax(0,1fr)]">
        {rolesFor().map((role) => <Fragment key={role.value}>
          <dt className="font-medium text-ink">{role.label}</dt><dd className="m-0 text-muted">{role.hint}</dd>
        </Fragment>)}
      </dl>
    </Card>

    {dialog && <UserFormDialog state={dialog} myId={user?.id} onClose={() => setDialog(null)}
      onSaved={async (result) => {
        setDialog(null);
        if (!result.unchanged) await refresh();
        toast({ tone: result.unchanged ? 'info' : 'success', title: result.title, body: result.body });
      }}/>}

    {resetting && <ResetPasswordDialog account={resetting} myId={user?.id} onClose={() => setResetting(null)}
      onSaved={(result) => {
        setResetting(null);
        toast({ title: result.title, body: result.body });
        // The server has already ended this session; leave cleanly instead of failing the next request.
        if (result.signedOut) logout();
        else void refresh();
      }}/>}

    {deleting && <ConfirmDialog
      title={t('Delete {0}?', deleting.display_name)}
      confirmLabel={remove.isPending ? t('Deleting…') : t('Delete permanently')}
      busy={remove.isPending}
      onCancel={() => setDeleting(null)}
      onConfirm={() => remove.mutate(deleting)}
      body={<>{deleting.email}{' '}{t('is signed out and the login is gone. Conversations and history stay.')}
        {deleting.pic_access && <>{' '}{t('They stay on as a PIC and keep getting messages.')}</>}</>}/>}

    {disabling && <ConfirmDialog
      title={t('Disable {0}?', disabling.display_name)}
      confirmLabel={setStatus.isPending ? t('Disabling…') : t('Disable')}
      busy={setStatus.isPending}
      onCancel={() => setDisabling(null)}
      onConfirm={() => setStatus.mutate({ account: disabling, enable: false })}
      body={<>{disabling.email}{' '}{t('is signed out at once and cannot sign in until the account is enabled again. Nothing they did is removed.')}</>}/>}
  </>;
}
