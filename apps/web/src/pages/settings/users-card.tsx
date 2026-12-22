import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Pencil, Plus, UserCheck, UserX, UsersRound } from 'lucide-react';
import { useAuth } from '../../auth';
import {
  Button, Card, ConfirmDialog, DataTable, DropdownMenu, Empty, StatusPill, categoryTone, formatDateTime, formatRecent,
  type DataTableColumn, type MenuItem,
} from '../../components';
import { api } from '../../lib';
import { useToast } from '../../toast';
import { disableBlocked, roleLabel, type AdminAccount } from './admin-users';
import { ResetPasswordDialog, UserFormDialog, type UserDialogState } from './user-dialogs';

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
  const [dialog, setDialog] = useState<UserDialogState | null>(null);
  const [resetting, setResetting] = useState<AdminAccount | null>(null);
  const [disabling, setDisabling] = useState<AdminAccount | null>(null);

  const refresh = () => client.invalidateQueries({ queryKey: ['admin-users'] });

  const setStatus = useMutation({
    mutationFn: ({ account, enable }: { account: AdminAccount; enable: boolean }) =>
      api(`/admin-users/${account.id}/${enable ? 'enable' : 'disable'}`, { method: 'POST', body: '{}' }),
    onSuccess: async (_result, { account, enable }) => {
      setDisabling(null);
      await refresh();
      toast({
        title: enable ? `${account.display_name} enabled` : `${account.display_name} disabled`,
        body: enable ? 'They can sign in again.' : 'Signed out now; they cannot sign in until enabled again.',
      });
    },
    onError: (cause, { account }) => toast({ tone: 'error', title: `Could not change ${account.display_name}`, body: message(cause) }),
  });

  const actionsFor = (account: AdminAccount): MenuItem[] => {
    const blocked = disableBlocked(account, user?.id, accounts);
    return [
      { label: 'Edit', icon: Pencil, onSelect: () => setDialog({ mode: 'edit', account }) },
      { label: 'Reset password', icon: KeyRound, onSelect: () => setResetting(account) },
      account.status === 'ACTIVE'
        ? { label: 'Disable', icon: UserX, destructive: true, disabled: Boolean(blocked) || setStatus.isPending, hint: blocked ?? 'Signs them out and stops sign-in',
            onSelect: () => setDisabling(account) }
        : { label: 'Enable', icon: UserCheck, disabled: setStatus.isPending, hint: 'Lets them sign in again',
            onSelect: () => setStatus.mutate({ account, enable: true }) },
    ];
  };

  const columns: ReadonlyArray<DataTableColumn<AdminAccount>> = [
    {
      key: 'name', label: 'Name', render: (account) => <div className="min-w-0">
        <div className="truncate font-medium leading-[1.3] text-ink">
          {account.display_name}{account.id === user?.id && <span className="font-normal text-muted"> (you)</span>}
        </div>
        <div className="truncate text-small leading-[1.3] text-muted">{account.email}</div>
      </div>,
    },
    { key: 'role', label: 'Role', render: (account) => <StatusPill tone={account.role === 'SUPER_ADMIN' ? 'commit' : 'neutral'}>{roleLabel(account.role)}</StatusPill> },
    {
      key: 'departments', label: <span title="Whose customers this account sees">Departments</span>,
      render: (account) => account.role === 'SUPER_ADMIN' || account.departments.length === 0
        ? <span className="text-muted" title={account.role === 'SUPER_ADMIN' ? undefined : 'Except confidential categories'}>All departments</span>
        : <div className="flex flex-wrap gap-1">{account.departments.map((department) =>
            <StatusPill key={department} tone={categoryTone(department)}>{department}</StatusPill>)}</div>,
    },
    {
      key: 'status', label: 'Status', render: (account) => account.status === 'ACTIVE'
        ? <StatusPill tone="emerald" dot>Active</StatusPill>
        : <StatusPill dot>Disabled</StatusPill>,
    },
    {
      key: 'last_login_at', label: 'Last sign-in', muted: true,
      render: (account) => <span title={formatDateTime(account.last_login_at)}>{formatRecent(account.last_login_at)}</span>,
    },
    {
      key: 'actions', label: <span className="sr-only">Actions</span>, align: 'right', sticky: 'right', width: 48,
      render: (account) => <DropdownMenu label={`Actions for ${account.display_name}`} items={actionsFor(account)}/>,
    },
  ];

  return <>
    <Card title="Users" icon={UsersRound} padding={0}
      subtitle="Who can sign in to the dashboard. The role decides what they may do; the departments decide whose customers they see."
      actions={<Button variant="outline" size="sm" icon={Plus} onClick={() => setDialog({ mode: 'create' })}>Add user</Button>}>
      <div className="mt-3 border-t border-hairline">
        {query.isLoading
          ? <div className="px-4 py-6 text-body text-muted" role="status">Loading users…</div>
          : query.isError
            ? <Empty title="Users unavailable" body={message(query.error)}/>
            : <DataTable columns={columns} rows={accounts} rowKey={(account) => account.id} rowHeight={48} minWidth={760}
                caption="Dashboard users" rowClassName={(account) => account.status === 'DISABLED' ? '[&>td:not(:last-child)]:opacity-60' : undefined}
                empty={<Empty icon={UsersRound} title="No users yet" body="Add the people who should sign in to the dashboard."/>}/>}
      </div>
      <p className="m-0 border-t border-hairline px-4 py-3 text-small leading-relaxed text-muted">
        A change to role, departments or status applies on the person&rsquo;s next request. Resetting a password signs that account out
        everywhere. Every change is recorded with who made it.
      </p>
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

    {disabling && <ConfirmDialog
      title={`Disable ${disabling.display_name}?`}
      confirmLabel={setStatus.isPending ? 'Disabling…' : 'Disable'}
      busy={setStatus.isPending}
      onCancel={() => setDisabling(null)}
      onConfirm={() => setStatus.mutate({ account: disabling, enable: false })}
      body={<>{disabling.email} is signed out at once and cannot sign in until the account is enabled again. Nothing they did is removed.</>}/>}
  </>;
}
