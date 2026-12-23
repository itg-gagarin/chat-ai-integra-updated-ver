import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Search, Trash2, UserPlus, Users, UserX } from 'lucide-react';
import { useAuth } from '../../auth';
import { canManagePics } from '../../departments';
import {
  Avatar, Button, Card, ConfirmDialog, DataTable, DropdownMenu, Empty, Input, Locked, Segmented, Select, StatusPill, TableToolbar, Toggle, type DataTableColumn, type PillTone,
} from '../../components';
import { api, cn } from '../../lib';
import { useCategories } from '../../use-categories';
import { useToast } from '../../toast';
import { PicFormDialog, type PicDialogState } from './pic-form-dialog';
import {
  CONTACT_SHARE_LABEL, deskOrder, roleOf, ROLE_LABEL, type Destination, type Pic, type PicResponse, type PicRole,
} from './pic-types';
import { t } from '../../i18n/t.ts';

type Filter = 'all' | 'attention';

const ROLE_TONE: Record<PicRole, PillTone> = {
  primary: 'emerald', backup: 'commit', inactive: 'neutral', invalid: 'amber',
};

/**
 * Who receives forwarded messages: one row per person, in the order a message travels (category, team,
 * then the order people on a team are tried). Teams nobody is on have no row to show, so they stand
 * together in a card below the table, with where their messages go meanwhile.
 *
 * Every change ends in a toast, so a save is never silent, and the row that changed is
 * highlighted so the eye lands on it. Switching a PIC off can be undone from that same toast.
 *
 * A super admin changes all of it, a department admin its own department's part, as the API enforces.
 */
export function PicDirectory({ department }: {
  /** Only this department's teams, on its own settings page. */
  department?: string;
} = {}) {
  const { user } = useAuth();
  const canEdit = canManagePics(user, department);
  const client = useQueryClient();
  const toast = useToast();
  const categories = useCategories();
  const query = useQuery({ queryKey: ['pic'], queryFn: () => api<PicResponse>('/pic') });
  const pics = (query.data?.data ?? []).filter((pic) => !department || pic.category === department);
  const destinations = (query.data?.destinations ?? []).filter((desk) => !department || desk.category === department);

  const [dialog, setDialog] = useState<PicDialogState | null>(null);
  const [deleting, setDeleting] = useState<Pic | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [category, setCategory] = useState('');

  const refresh = () => client.invalidateQueries({ queryKey: ['pic'] });

  useEffect(() => {
    if (!highlight) return;
    const element = document.getElementById(`pic-${highlight}`);
    element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const timer = window.setTimeout(() => setHighlight(null), 2600);
    return () => window.clearTimeout(timer);
  }, [highlight, query.dataUpdatedAt]);

  const setActive = useMutation({
    mutationFn: ({ pic, active }: { pic: Pic; active: boolean }) =>
      api(`/pic/${pic.id}/update`, { method: 'POST', body: JSON.stringify({ active }) }),
    onSuccess: async (_result, { pic, active }) => {
      await refresh();
      setHighlight(pic.id);
      toast({
        title: active ? t('{0} switched on', pic.name) : t('{0} switched off', pic.name),
        body: active ? t('Receives messages again, in their place in the order.') : t('Messages for this team go to the next PIC.'),
        action: { label: t('Undo'), run: () => setActive.mutate({ pic, active: !active }) },
      });
    },
    onError: (cause, { pic }) => toast({ tone: 'error', title: t('Could not change {0}', pic.name), body: message(cause) }),
  });

  const remove = useMutation({
    mutationFn: (pic: Pic) => api(`/pic/${pic.id}/delete`, { method: 'POST', body: '{}' }),
    onSuccess: async (_result, pic) => {
      setDeleting(null);
      await refresh();
      toast({ title: t('PIC deleted'), body: t('{0} no longer receives {1} messages.', pic.name, deskLabel(destinations, pic.routing_key)) });
    },
    onError: (cause, pic) => toast({ tone: 'error', title: t('Could not delete {0}', pic.name), body: message(cause) }),
  });

  const ready = pics.filter((pic) => pic.active && pic.usable);
  const needsCheck = pics.filter((pic) => !pic.active || !pic.usable || !pic.email);

  const order = [...new Set([...categories.map((entry) => entry.code), ...destinations.map((desk) => desk.category)])];
  const desks = [...destinations].sort((left, right) => order.indexOf(left.category) - order.indexOf(right.category)
    || Number(right.kind === 'general') - Number(left.kind === 'general') || left.label.localeCompare(right.label));
  const vacant = desks.filter((desk) => desk.assignable && !ready.some((pic) => pic.routing_key === desk.routing_key));

  const needle = search.trim().toLowerCase();
  const rows = desks.flatMap((desk) => deskOrder(pics.filter((pic) => pic.routing_key === desk.routing_key)))
    .filter((pic) => (!category || pic.category === category) && (filter === 'all' || needsCheck.includes(pic))
      && (!needle || [pic.name, pic.wa_number, pic.email ?? '', deskLabel(destinations, pic.routing_key)].some((value) => value.toLowerCase().includes(needle))));

  const deletingNext = deleting
    ? deskOrder(pics.filter((pic) => pic.routing_key === deleting.routing_key && pic.id !== deleting.id && pic.active && pic.usable))[0]
    : undefined;
  const deletingDesk = deleting ? destinations.find((desk) => desk.routing_key === deleting.routing_key) : undefined;

  const addTo = (desk: Destination) => setDialog({ mode: 'create', preset: { category: desk.category, routing_key: desk.routing_key } });
  const busy = (pic: Pic) => (setActive.isPending && setActive.variables?.pic.id === pic.id) || (remove.isPending && remove.variables?.id === pic.id);

  const columns: ReadonlyArray<DataTableColumn<Pic>> = [
    { key: 'name', label: t('Name'), render: (pic) => <div id={`pic-${pic.id}`} className="flex items-center gap-3">
      <Avatar name={pic.name}/>
      <div className="min-w-0" title={t('Customers get: {0}', sharedWithCustomer(pic))}>
        <div className="max-w-60 truncate font-medium leading-[1.4] text-ink">{pic.name}</div>
        <div className={cn('max-w-60 truncate text-small', pic.email ? 'text-muted' : 'text-status-amber-text')}>{pic.email ?? t('No email: gets no forwards')}</div>
      </div>
    </div> },
    { key: 'team', label: t('Team'), render: (pic) => {
      const desk = destinations.find((entry) => entry.routing_key === pic.routing_key);
      return <span className="inline-flex items-center gap-2">{desk?.label ?? pic.routing_key}{desk?.kind === 'archived' && <StatusPill tone="amber">{t('Archived')}</StatusPill>}</span>;
    } },
    { key: 'wa_number', label: 'WhatsApp', muted: true },
    { key: 'role', label: <span title={t('The main PIC gets a team’s messages. A backup takes over when the main PIC is off.')}>{t('Status')}</span>, render: (pic) => {
      const role = roleOf(pic, pics.filter((candidate) => candidate.routing_key === pic.routing_key));
      return <StatusPill plain dot tone={ROLE_TONE[role]}>{ROLE_LABEL[role]}</StatusPill>;
    } },
    { key: 'active', label: t('Active'), render: (pic) => <Toggle checked={pic.active} disabled={busy(pic) || !canEdit} onChange={(active) => setActive.mutate({ pic, active })}
      ariaLabel={`${pic.active ? t('Switch off') : t('Switch on')} ${pic.name}`}/> },
    ...(canEdit ? [{ key: 'actions', label: <span className="sr-only">{t('Actions')}</span>, align: 'right', sticky: 'right', width: 64, className: '!px-3', render: (pic: Pic) => {
      const desk = destinations.find((entry) => entry.routing_key === pic.routing_key);
      return <DropdownMenu label={t('Actions for {0}', pic.name)} items={[
        { label: t('Edit'), icon: Pencil, disabled: busy(pic), onSelect: () => setDialog({ mode: 'edit', pic }) },
        ...(desk?.assignable ? [{ label: t('Add a colleague'), icon: UserPlus, hint: t('Another PIC for {0}', desk.label), onSelect: () => addTo(desk) }] : []),
        { label: t('Delete'), icon: Trash2, destructive: true, disabled: busy(pic), onSelect: () => setDeleting(pic) },
      ]}/>;
    } } satisfies DataTableColumn<Pic>] : []),
  ];

  return <div className="flex flex-col gap-6">
    <Card padding={0}>
      <TableToolbar action={canEdit && <Button variant={department ? 'commit' : 'advance'} icon={Plus}
        onClick={() => setDialog(department ? { mode: 'create', preset: { category: department, routing_key: department } } : { mode: 'create' })}>{t('Add PIC')}</Button>}>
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
        : <DataTable columns={columns} rows={rows} rowKey={(pic) => pic.id} rowHeight={56} minWidth={720} paginate revealKey={highlight}
            caption={t('PICs by team, in the order a message tries them')}
            rowClassName={(pic) => cn('transition-opacity', highlight === pic.id && '[&>td]:!bg-tint', busy(pic) && 'opacity-60')}
            empty={<Empty icon={Users} title={pics.length ? filter === 'attention' && !needle && !category ? t('Every PIC is in order') : t('No PIC matches') : t('No PICs yet')}/>}/>}
      {!canEdit && <div className="border-t border-hairline px-5 py-4"><Locked>{t('Only a super admin can change PICs.')}</Locked></div>}
    </Card>

    {!query.isLoading && !query.isError && vacant.length > 0 && <Card title={t('Teams without an active PIC')} icon={UserX} padding={0}>
      <ul className="m-0 mt-3 list-none border-t border-hairline p-0">
        {vacant.filter((desk) => desk.kind !== 'product').map((desk) => <li key={desk.routing_key} className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 border-b border-hairline px-5 py-2.5 last:border-b-0">
          <span className="w-52 text-body font-medium text-ink">{desk.label}</span>
          <span className="min-w-0 flex-1 basis-48 text-body text-muted">{fallbackRoute(desk)}</span>
          {canEdit && <Button variant="outline" size="sm" icon={Plus} onClick={() => addTo(desk)} aria-label={t('Add a PIC to {0}', desk.label)}>{t('Add')}</Button>}
        </li>)}
        {vacant.some((desk) => desk.kind === 'product') && <li className="flex flex-col gap-3 px-5 py-4">
          <span className="text-body text-muted">{t('Product teams: messages go to the general Sales team.')}</span>
          <div className="flex flex-wrap gap-2">
            {vacant.filter((desk) => desk.kind === 'product').map((desk) => <Button key={desk.routing_key} variant="outline" size="sm" icon={canEdit ? Plus : undefined} disabled={!canEdit}
              title={t('Add a PIC to {0}', desk.label)} onClick={() => addTo(desk)}>{desk.label}</Button>)}
          </div>
        </li>}
      </ul>
    </Card>}

    {dialog && <PicFormDialog state={dialog} pics={pics} destinations={destinations}
      onClose={() => setDialog(null)}
      onSaved={async (result) => {
        setDialog(null);
        await refresh();
        setHighlight(result.id);
        toast({ tone: result.unchanged ? 'info' : 'success', title: result.title, body: result.body });
      }}/>}

    {deleting && <ConfirmDialog
      title={t('Delete {0}?', deleting.name)}
      body={<div className="flex flex-col gap-2">
        <span className="text-ink">{t('This cannot be undone. For leave, switch the PIC off instead.')}</span>
        <span className="text-small">
          {deletingNext
            ? t('Messages for {0} go to {1} next.', deleting.routing_key, deletingNext.name)
            : deletingDesk ? t('No other active PIC on {0}. {1}', deleting.routing_key, fallbackRoute(deletingDesk)) : t('No other active PIC on {0}.', deleting.routing_key)}
        </span>
      </div>}
      confirmLabel={t('Delete PIC')}
      busy={remove.isPending}
      onConfirm={() => remove.mutate(deleting)}
      onCancel={() => setDeleting(null)}/>}
  </div>;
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
function sharedWithCustomer(pic: Pic) {
  const share = pic.contact_share ?? 'both';
  if (!pic.email) return share === 'email' ? t('WhatsApp number (no email filled in)') : t('WhatsApp number');
  return CONTACT_SHARE_LABEL[share];
}

function deskLabel(destinations: Destination[], routingKey: string) {
  return destinations.find((desk) => desk.routing_key === routingKey)?.label ?? routingKey;
}

function message(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}
