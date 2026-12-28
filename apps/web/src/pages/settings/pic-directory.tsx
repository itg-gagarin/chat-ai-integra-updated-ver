import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Search, Trash2, Users } from 'lucide-react';
import { useAuth } from '../../auth';
import { canManagePics } from '../../departments';
import {
  Avatar, Button, Card, CategoryPill, ConfirmDialog, DataTable, DropdownMenu, Empty, Input, Locked, Segmented, Select, StatusPill, TableToolbar, Toggle, type DataTableColumn,
} from '../../components';
import { api, cn } from '../../lib';
import { useCategories } from '../../use-categories';
import { useToast } from '../../toast';
import { usePics } from './access-parts';
import { roleLabel, type AdminAccount } from './admin-users';
import { UserFormDialog } from './user-dialogs';
import { PicFormDialog, type PicDialogState } from './pic-form-dialog';
import {
  canHaveLogin, CONTACT_SHARE_LABEL, deskOrder, loginOf, looksUsable, peopleOf, roleOf, ROLE_LABEL, type Destination, type Person, type Pic, type PicRole,
} from './pic-types';
import { t } from '../../i18n/t.ts';

type Filter = 'all' | 'attention';

/**
 * Who receives forwarded messages: one row per person with every team they are on, in the order of
 * their first team. Teams nobody is on have no row to show, so they stand together in a card below
 * the table, with where their messages go meanwhile.
 *
 * Every change ends in a toast, so a save is never silent, and the row that changed is
 * highlighted so the eye lands on it. Switching a PIC off can be undone from that same toast.
 *
 * A super admin changes all of it, a department admin its own departments' part, as the API enforces.
 */
export function PicDirectory({ department }: {
  /** Only the people on this department's teams, on its own settings page. */
  department?: string;
} = {}) {
  const { user } = useAuth();
  const canEdit = canManagePics(user, department);
  const client = useQueryClient();
  const toast = useToast();
  const categories = useCategories();
  const query = usePics();
  // Accounts are a super admin's; a department admin sees no logins here.
  const superAdmin = user?.role === 'SUPER_ADMIN';
  const accounts = useQuery({ enabled: superAdmin, queryKey: ['admin-users'], queryFn: () => api<{ data: AdminAccount[] }>('/admin-users') }).data?.data;
  /** A row of the PIC who gets a login. */
  const [loginFor, setLoginFor] = useState<string | null>(null);
  const pics = query.data?.data ?? [];
  const destinations = query.data?.destinations ?? [];

  const [dialog, setDialog] = useState<PicDialogState | null>(null);
  const [deleting, setDeleting] = useState<Person | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [category, setCategory] = useState('');

  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: ['pic'] }), client.invalidateQueries({ queryKey: ['admin-users'] })]);

  const order = [...new Set([...categories.map((entry) => entry.code), ...destinations.map((desk) => desk.category)])];
  const desks = [...destinations].sort((left, right) => order.indexOf(left.category) - order.indexOf(right.category)
    || Number(right.kind === 'general') - Number(left.kind === 'general') || left.label.localeCompare(right.label));
  const label = (routingKey: string) => deskLabel(destinations, routingKey);
  const teamsOf = (rows: readonly Pic[]) => rows.map((pic) => label(pic.routing_key)).join(', ');
  const people = peopleOf(desks.flatMap((desk) => deskOrder(pics.filter((pic) => pic.routing_key === desk.routing_key))))
    .filter((person) => !department || person.rows.some((pic) => pic.category === department));
  const changed = highlight ? people.find((person) => person.rows.some((pic) => pic.id === highlight)) : undefined;
  const highlighted = changed?.key;
  const loginPerson = loginFor ? people.find((person) => person.rows.some((pic) => pic.id === loginFor)) : undefined;
  const anchor = changed && `pic-${changed.rows[0]!.id}`;

  useEffect(() => {
    if (!highlight) return;
    if (anchor) document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const timer = window.setTimeout(() => setHighlight(null), 2600);
    return () => window.clearTimeout(timer);
  }, [highlight, anchor, query.dataUpdatedAt]);

  const setActive = useMutation({
    mutationFn: ({ rows, active }: { person: Person; rows: Pic[]; active: boolean }) =>
      Promise.all(rows.map((pic) => api(`/pic/${pic.id}/update`, { method: 'POST', body: JSON.stringify({ active }) }))),
    onSuccess: async (_result, { person, rows, active }) => {
      await refresh();
      setHighlight(rows[0]!.id);
      toast({
        title: active ? t('{0} switched on', person.name) : t('{0} switched off', person.name),
        body: active ? t('Receives messages again: {0}.', teamsOf(rows)) : t('Messages go to the next PIC of: {0}.', teamsOf(rows)),
        action: { label: t('Undo'), run: () => setActive.mutate({ person, rows, active: !active }) },
      });
    },
    onError: async (cause, { person }) => {
      await refresh();
      toast({ tone: 'error', title: t('Could not change {0}', person.name), body: message(cause) });
    },
  });

  const remove = useMutation({
    mutationFn: (person: Person) => api('/pic/people/delete', { method: 'POST', body: JSON.stringify({ ids: person.rows.map((pic) => pic.id) }) }),
    onSuccess: async (_result, person) => {
      setDeleting(null);
      await refresh();
      toast({ title: t('PIC deleted'), body: t('{0} no longer receives {1} messages.', person.name, teamsOf(person.rows)) });
    },
    onError: (cause, person) => toast({ tone: 'error', title: t('Could not delete {0}', person.name), body: message(cause) }),
  });

  const ready = pics.filter((pic) => pic.active && pic.usable);
  const needsCheck = people.filter((person) => !person.rows.some((pic) => pic.active) || !looksUsable(person.wa_number) || !person.email);
  const vacant = desks.filter((desk) => (!department || desk.category === department) && desk.assignable && !ready.some((pic) => pic.routing_key === desk.routing_key));

  const needle = search.trim().toLowerCase();
  const rows = people.filter((person) => (!category || person.rows.some((pic) => pic.category === category)) && (filter === 'all' || needsCheck.includes(person))
    && (!needle || [person.name, person.wa_number, person.email ?? '', ...person.rows.map((pic) => label(pic.routing_key))].some((value) => value.toLowerCase().includes(needle))));

  /** The teams that would be left with nobody. */
  const orphaned = (person: Person) => person.rows.filter((pic) => pic.active
    && !ready.some((other) => other.routing_key === pic.routing_key && !person.rows.includes(other)));

  const addTo = (routingKey?: string) => setDialog({ mode: 'create', team: routingKey });
  const busy = (person: Person) => (setActive.isPending && setActive.variables?.person.key === person.key) || (remove.isPending && remove.variables?.key === person.key);

  const columns: ReadonlyArray<DataTableColumn<Person>> = [
    { key: 'name', label: t('Name'), render: (person) => <div id={`pic-${person.rows[0]!.id}`} className="flex items-center gap-3 py-2.5">
      <Avatar name={person.name}/>
      <div className="min-w-0" title={t('Customers get: {0}', sharedWithCustomer(person))}>
        <div className="max-w-60 truncate font-medium leading-[1.4] text-ink">{person.name}</div>
        <div className={cn('max-w-60 truncate text-small', person.email ? 'text-muted' : 'text-status-amber-text')}>{person.email ?? t('No email: gets no forwards')}</div>
        <div className={cn('text-small tabular-nums', looksUsable(person.wa_number) ? 'text-muted' : 'text-status-amber-text')}>{person.wa_number}{!looksUsable(person.wa_number) && ` · ${t('Number not valid')}`}</div>
      </div>
    </div> },
    { key: 'team', wrap: true, label: <span title={t('The main PIC gets a team’s messages. A backup takes over when the main PIC is off.')}>{t('Teams')}</span>, render: (person) =>
      <span className="flex flex-wrap gap-1.5 py-2">{person.rows.map((pic) => <TeamPill key={pic.id} label={label(pic.routing_key)} code={pic.category}
        archived={destinations.find((desk) => desk.routing_key === pic.routing_key)?.kind === 'archived'}
        role={roleOf(pic, pics.filter((candidate) => candidate.routing_key === pic.routing_key))}/>)}</span> },
    ...(superAdmin && accounts ? [{ key: 'login', phone: 'wide', label: <span title={t('Whether this PIC can sign in here')}>{t('Login')}</span>, render: (person: Person) => {
      const login = loginOf(person, accounts);
      if (login && (login.connected || login.account.role === 'SUPER_ADMIN')) return <span title={login.account.email} className="flex flex-col gap-0.5">
        <StatusPill plain dot tone={login.account.status === 'ACTIVE' ? 'emerald' : 'neutral'}>{login.account.status === 'ACTIVE' ? roleLabel(login.account.role) : t('Disabled')}</StatusPill>
      </span>;
      return <Button variant="outline" size="sm" disabled={!canHaveLogin(person)} onClick={() => setLoginFor(person.rows[0]!.id)}
        title={canHaveLogin(person) ? undefined : t('Needs an email and a team other than OTHERS')}
        aria-label={login ? t('Connect the login of {0}', person.name) : t('Create a login for {0}', person.name)}>{login ? t('Connect login') : t('Create login')}</Button>;
    } } satisfies DataTableColumn<Person>] : []),
    { key: 'active', label: t('Active'), render: (person) => {
      const on = person.rows.filter((pic) => pic.active);
      return <Toggle checked={on.length > 0} disabled={busy(person) || !canEdit}
        onChange={(active) => setActive.mutate({ person, rows: active ? person.rows : on, active })}
        ariaLabel={`${on.length ? t('Switch off') : t('Switch on')} ${person.name}`}/>;
    } },
    ...(canEdit ? [{ key: 'actions', label: <span className="sr-only">{t('Actions')}</span>, align: 'right', sticky: 'right', width: 64, className: '!px-3', render: (person: Person) =>
      <DropdownMenu label={t('Actions for {0}', person.name)} items={[
        { label: t('Edit'), icon: Pencil, disabled: busy(person), onSelect: () => setDialog({ mode: 'edit', person }) },
        { label: t('Delete'), icon: Trash2, destructive: true, disabled: busy(person), onSelect: () => setDeleting(person) },
      ]}/>,
    } satisfies DataTableColumn<Person>] : []),
  ];

  return <div className="flex flex-col gap-6">
    <Card padding={0}>
      <TableToolbar action={canEdit && <Button variant={department ? 'commit' : 'advance'} icon={Plus} onClick={() => addTo(department)}>{t('Add PIC')}</Button>}>
        <div className="w-full sm:w-60"><Input compact icon={Search} value={search} placeholder={t('Search')} aria-label={t('Search PICs by name, team, number or email')}
          onChange={(event) => setSearch(event.target.value)}/></div>
        {!department && <div className="w-44"><Select aria-label={t('Category')} value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="">{t('All categories')}</option>
          {order.map((code) => <option key={code} value={code}>{code}</option>)}
        </Select></div>}
        <Segmented label={t('Show')} value={filter} onChange={setFilter}
          options={[{ id: 'all', label: t('All') }, { id: 'attention', label: t('Needs attention'), count: needsCheck.length }]}/>
      </TableToolbar>
      {query.isLoading ? <div className="px-5 py-6 text-body text-muted" role="status">{t('Loading PICs…')}</div>
        : query.isError ? <Empty title={t('The PIC list could not be loaded')} body={message(query.error)}/>
        : <DataTable columns={columns} rows={rows} rowKey={(person) => person.key} rowHeight={56} minWidth={720} paginate revealKey={highlighted ?? null}
            caption={t('PICs and the teams they are on')}
            rowClassName={(person) => cn('transition-opacity', highlighted === person.key && '[&>td]:!bg-tint', busy(person) && 'opacity-60')}
            empty={<Empty icon={Users} title={people.length ? filter === 'attention' && !needle && !category ? t('Every PIC is in order') : t('No PIC matches') : t('No PICs yet')}/>}/>}
      {!canEdit && <div className="border-t border-hairline px-5 py-4"><Locked>{t('Only a super admin can change PICs.')}</Locked></div>}
    </Card>

    {!query.isLoading && !query.isError && vacant.length > 0 && <Card title={t('Teams without an active PIC')} padding={0}>
      <ul className="m-0 mt-3 list-none border-t border-hairline p-0">
        {vacant.filter((desk) => desk.kind !== 'product').map((desk) => <li key={desk.routing_key} className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 border-b border-hairline px-5 py-2.5 last:border-b-0">
          <span className="w-52 text-body font-medium text-ink">{desk.label}</span>
          <span className="min-w-0 flex-1 basis-48 text-body text-muted">{fallbackRoute(desk)}</span>
          {canEdit && <Button variant="outline" size="sm" icon={Plus} onClick={() => addTo(desk.routing_key)} aria-label={t('Add a PIC to {0}', desk.label)}>{t('Add')}</Button>}
        </li>)}
        {vacant.some((desk) => desk.kind === 'product') && <li className="flex flex-col gap-3 px-5 py-4">
          <span className="text-body text-muted">{t('Product teams: messages go to the general Sales team.')}</span>
          <div className="flex flex-wrap gap-2">
            {vacant.filter((desk) => desk.kind === 'product').map((desk) => <Button key={desk.routing_key} variant="outline" size="sm" icon={canEdit ? Plus : undefined} disabled={!canEdit}
              title={t('Add a PIC to {0}', desk.label)} onClick={() => addTo(desk.routing_key)}>{desk.label}</Button>)}
          </div>
        </li>}
      </ul>
    </Card>}

    {dialog && <PicFormDialog state={dialog} pics={pics} destinations={desks}
      onClose={() => setDialog(null)}
      onSaved={async (result) => {
        setDialog(null);
        await refresh();
        setHighlight(result.id);
        toast({ title: result.title, body: result.body,
          ...(superAdmin && dialog.mode === 'create' ? { action: { label: t('Create login'), run: () => setLoginFor(result.id) } } : {}) });
      }}/>}

    {loginPerson && <UserFormDialog state={{ mode: 'create', person: loginPerson }} myId={user?.id} onClose={() => setLoginFor(null)}
      onSaved={async (result) => { setLoginFor(null); await refresh(); toast({ title: result.title, body: result.body }); }}/>}

    {deleting && <ConfirmDialog
      title={t('Delete {0}?', deleting.name)}
      body={<div className="flex flex-col gap-2">
        <span className="text-ink">{t('This cannot be undone. For leave, switch the PIC off instead.')}</span>
        <span className="text-small">{t('Taken off: {0}.', teamsOf(deleting.rows))}</span>
        {deleting.rows.some((pic) => pic.login_id) && <span className="text-small">{t('Their login loses access to these teams.')}</span>}
        {orphaned(deleting).length > 0 && <span className="text-small text-status-amber-text">{t('Left without an active PIC: {0}.', teamsOf(orphaned(deleting)))}</span>}
      </div>}
      confirmLabel={t('Delete PIC')}
      busy={remove.isPending}
      onConfirm={() => remove.mutate(deleting)}
      onCancel={() => setDeleting(null)}/>}
  </div>;
}

/** A team in its category's colour. Main says nothing more; a backup and a team that is off say so. */
function TeamPill({ label, code, role, archived }: { label: string; code: string; role: PicRole; archived: boolean }) {
  const note = [role === 'backup' || role === 'inactive' ? ROLE_LABEL[role] : '', archived ? t('Archived') : ''].filter(Boolean).join(', ');
  const words = <span>{label}{note && <span className="font-normal">{` · ${note}`}</span>}</span>;
  return role === 'inactive' ? <StatusPill className="rounded-xs text-muted">{words}</StatusPill> : <CategoryPill code={code} title={code}>{words}</CategoryPill>;
}

/** Where a team's messages go while nobody on it can receive them, in the words of the router. */
function fallbackRoute(desk: Destination) {
  if (desk.kind === 'project') return t('Project enquiries go to Sales Umum.');
  if (desk.kind === 'product') return t('Messages for this product go to Sales Umum.');
  if (desk.kind === 'misconduct') return t('Misconduct reports go to the general HR team.');
  if (desk.category === 'OTHERS') return t('Messages no other team handles cannot be forwarded to anyone.');
  return t('Its messages go to the general OTHERS team.');
}

/** What the customer actually receives, which is not always what was chosen: no email, no email. */
function sharedWithCustomer({ email, contact_share: share }: Person) {
  if (!email) return share === 'email' ? t('WhatsApp number (no email filled in)') : t('WhatsApp number');
  return CONTACT_SHARE_LABEL[share];
}

function deskLabel(destinations: Destination[], routingKey: string) {
  return destinations.find((desk) => desk.routing_key === routingKey)?.label ?? routingKey;
}

function message(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}
