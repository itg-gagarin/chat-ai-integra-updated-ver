import { Fragment, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Boxes, Pencil, Plus, Search, Trash2, Users } from 'lucide-react';
import { useAuth } from '../../auth';
import { canManagePics } from '../../departments';
import { Button, Card, ConfirmDialog, Empty, IconButton, Input, Locked, Segmented, StatusPill, Toggle, type PillTone } from '../../components';
import { api, cn } from '../../lib';
import { useCategories } from '../../use-categories';
import { useToast } from '../../toast';
import { PicFormDialog, type PicDialogState } from './pic-form-dialog';
import {
  CONTACT_SHARE_LABEL, deskOrder, roleOf, ROLE_LABEL, type Destination, type Pic, type PicResponse, type PicRole,
} from './pic-types';

type Filter = 'all' | 'attention';

const ROLE_TONE: Record<PicRole, PillTone> = {
  primary: 'emerald', backup: 'commit', inactive: 'neutral', invalid: 'amber',
};

const COLUMNS = 5;

/**
 * Who receives forwarded messages, as one table grouped the way a message travels: category, then
 * the team (desk) inside it, then the people on that team in the order they are tried.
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
        title: active ? `${pic.name} switched on` : `${pic.name} switched off`,
        body: active ? 'Receives messages again, in their place in the order.' : 'Messages for this team go to the next PIC.',
        action: { label: 'Undo', run: () => setActive.mutate({ pic, active: !active }) },
      });
    },
    onError: (cause, { pic }) => toast({ tone: 'error', title: `Could not change ${pic.name}`, body: message(cause) }),
  });

  const remove = useMutation({
    mutationFn: (pic: Pic) => api(`/pic/${pic.id}/delete`, { method: 'POST', body: '{}' }),
    onSuccess: async (_result, pic) => {
      setDeleting(null);
      await refresh();
      toast({ title: 'PIC deleted', body: `${pic.name} no longer receives ${deskLabel(destinations, pic.routing_key)} messages.` });
    },
    onError: (cause, pic) => toast({ tone: 'error', title: `Could not delete ${pic.name}`, body: message(cause) }),
  });

  const ready = pics.filter((pic) => pic.active && pic.usable);
  const unstaffed = destinations.filter((desk) => desk.assignable && !ready.some((pic) => pic.routing_key === desk.routing_key));
  const needsCheck = pics.filter((pic) => pic.active && !pic.usable);

  const needle = search.trim().toLowerCase();
  const matches = (pic: Pic) => !needle
    || [pic.name, pic.wa_number, pic.email ?? ''].some((value) => value.toLowerCase().includes(needle));

  const groups = useMemo(() => [...new Set([...categories.map((category) => category.code), ...destinations.map((desk) => desk.category)])].flatMap((category) => destinations
    .filter((desk) => desk.category === category)
    .map((desk) => ({ desk, people: deskOrder(pics.filter((pic) => pic.routing_key === desk.routing_key)) }))
    // Archived or unknown desks only matter while somebody is still assigned to them.
    .filter(({ desk, people }) => desk.assignable || people.length > 0)
    .sort((left, right) => Number(right.desk.kind === 'general') - Number(left.desk.kind === 'general') || left.desk.label.localeCompare(right.desk.label))
    .map(({ desk, people }) => {
      const staffed = people.some((pic) => pic.active && pic.usable);
      const attention = !staffed || people.some((pic) => !pic.active || !pic.usable);
      return { desk, people: people.filter(matches), staffed, attention, total: people.length };
    })
    .filter((entry) => (filter === 'all' || entry.attention) && (!needle || entry.people.length > 0))),
  [categories, destinations, pics, filter, needle]);

  const deletingNext = deleting
    ? deskOrder(pics.filter((pic) => pic.routing_key === deleting.routing_key && pic.id !== deleting.id && pic.active && pic.usable))[0]
    : undefined;
  const deletingDesk = deleting ? destinations.find((desk) => desk.routing_key === deleting.routing_key) : undefined;

  // Product teams nobody is on would fill the list with empty rows; they are offered together below it.
  const listed = groups.filter(({ desk, total }) => desk.kind !== 'product' || total > 0);
  const vacant = needle ? [] : groups.filter(({ desk, total }) => desk.kind === 'product' && !total).map(({ desk }) => desk);
  const addTo = (desk: Destination) => setDialog({ mode: 'create', preset: { category: desk.category, routing_key: desk.routing_key } });

  return <div className="flex flex-col gap-6">
    <Card title="PICs" icon={Users} padding={0} subtitle="The first active PIC of a team gets its messages"
      actions={canEdit ? <Button variant="outline" size="sm" icon={Plus}
        onClick={() => setDialog(department ? { mode: 'create', preset: { category: department, routing_key: department } } : { mode: 'create' })}>Add PIC</Button> : undefined}>
      {!department && <div className="flex flex-wrap items-center gap-3 px-5 pt-4">
        <Input compact icon={Search} className="w-full sm:w-72" value={search} placeholder="Search name, number or email"
          aria-label="Search PICs" onChange={(event) => setSearch(event.target.value)}/>
        <Segmented label="Show" value={filter} onChange={setFilter}
          options={[{ id: 'all', label: 'All' }, { id: 'attention', label: 'Needs attention', count: unstaffed.length + needsCheck.length }]}/>
      </div>}

      {query.isLoading && <div className="px-5 py-6 text-body text-muted">Loading PICs…</div>}
      {query.isError && <Empty title="The PIC list could not be loaded" body={message(query.error)}/>}

      {!query.isLoading && !query.isError && (listed.length
        // `relative` makes this scroller the containing block of the Toggles' visually hidden
        // checkboxes (position: absolute). Without it they resolve against the page, keep their
        // static position past the card's right edge, and widen the whole document.
        ? <div className="scrollbar relative mt-4 overflow-x-auto border-t border-hairline">
            <table className="data-table data-table-48 min-w-[640px]">
              <caption className="sr-only">PICs by team, in the order a message tries them</caption>
              <thead className="sr-only">
                <tr><th scope="col">Name</th><th scope="col">WhatsApp</th><th scope="col">Email</th><th scope="col">Active</th><th scope="col">Actions</th></tr>
              </thead>
              <tbody>
                {listed.map(({ desk, people, staffed }) => <Fragment key={desk.routing_key}>
                  <tr>
                    <td colSpan={COLUMNS} className="!h-11 bg-subtle">
                      <div className="flex items-center gap-2.5">
                        <span className="text-body font-semibold text-ink">{desk.label}</span>
                        {desk.kind === 'archived' && <StatusPill tone="amber">Archived</StatusPill>}
                        {!staffed && <StatusPill tone="amber" title={fallbackRoute(desk)}>No PIC</StatusPill>}
                        {canEdit && desk.assignable && <IconButton icon={Plus} variant="ghost" size={28} className="ml-auto" label={`Add a PIC to ${desk.label}`} onClick={() => addTo(desk)}/>}
                      </div>
                    </td>
                  </tr>
                  {people.map((pic) => {
                    const role = roleOf(pic, pics.filter((candidate) => candidate.routing_key === pic.routing_key));
                    const pending = (setActive.isPending && setActive.variables?.pic.id === pic.id) || (remove.isPending && remove.variables?.id === pic.id);
                    return <tr key={pic.id} id={`pic-${pic.id}`}
                      className={cn('transition-opacity', highlight === pic.id && '[&>td]:!bg-tint', pending && 'opacity-60')}>
                      <td>
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-ink">{pic.name}</span>
                          <StatusPill tone={ROLE_TONE[role]}>{ROLE_LABEL[role]}</StatusPill>
                        </div>
                      </td>
                      <td className={cn(!pic.usable && 'text-status-amber-text')}>{pic.wa_number}</td>
                      <td title={`Customers get: ${sharedWithCustomer(pic)}`}>
                        {pic.email ?? <span className="text-status-amber-text">No email: gets no forwards</span>}
                      </td>
                      <td className="w-[60px]">
                        <Toggle checked={pic.active} disabled={pending || !canEdit} onChange={(active) => setActive.mutate({ pic, active })}
                          ariaLabel={`${pic.active ? 'Switch off' : 'Switch on'} ${pic.name}`}/>
                      </td>
                      <td className="w-[84px] !px-3">
                        {canEdit && <div className="flex justify-end gap-0.5">
                          <IconButton icon={Pencil} variant="ghost" size={28} label={`Edit ${pic.name}`} disabled={pending}
                            onClick={() => setDialog({ mode: 'edit', pic })}/>
                          <IconButton icon={Trash2} variant="ghost" size={28} label={`Delete ${pic.name}`} disabled={pending}
                            onClick={() => setDeleting(pic)}/>
                        </div>}
                      </td>
                    </tr>;
                  })}
                </Fragment>)}
              </tbody>
            </table>
          </div>
        : !vacant.length && <Empty icon={Users} title={needle ? 'No PIC matches this search' : filter === 'attention' ? 'Every team is in order' : 'No PICs yet'}/>)}
      {!canEdit && <div className="px-5 py-4"><Locked>Only a super admin can change PICs.</Locked></div>}
    </Card>

    {vacant.length > 0 && <Card title="Product teams without a PIC" subtitle="Their messages go to the general Sales team" icon={Boxes}>
      <div className="flex flex-wrap gap-2">
        {vacant.map((desk) => <Button key={desk.routing_key} variant="outline" size="sm" icon={canEdit ? Plus : undefined} disabled={!canEdit}
          title={`Add a PIC to ${desk.label}`} onClick={() => addTo(desk)}>{desk.label}</Button>)}
      </div>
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
      title={`Delete ${deleting.name}?`}
      body={<div className="flex flex-col gap-2">
        <span className="text-ink">This cannot be undone. For leave, switch the PIC off instead.
        </span>
        <span className="text-small">
          {deletingNext
            ? `Messages for ${deleting.routing_key} go to ${deletingNext.name} next.`
            : deletingDesk ? `No other active PIC on ${deleting.routing_key}. ${fallbackRoute(deletingDesk)}` : `No other active PIC on ${deleting.routing_key}.`}
        </span>
      </div>}
      confirmLabel="Delete PIC"
      busy={remove.isPending}
      onConfirm={() => remove.mutate(deleting)}
      onCancel={() => setDeleting(null)}/>}
  </div>;
}

/** Where a team's messages go while nobody on it can receive them, in the words of the router. */
function fallbackRoute(desk: Destination) {
  if (desk.kind === 'project') return 'Project enquiries go to Sales Umum.';
  if (desk.kind === 'product') return 'Messages for this product go to Sales Umum.';
  if (desk.kind === 'misconduct') return 'Misconduct reports go to the general HR team.';
  if (desk.category === 'OTHERS') return 'Messages no other team handles cannot be forwarded to anyone.';
  return 'Its messages go to the general OTHERS team.';
}

/** What the customer actually receives, which is not always what was chosen: no email, no email. */
function sharedWithCustomer(pic: Pic) {
  const share = pic.contact_share ?? 'both';
  if (!pic.email) return share === 'email' ? 'WhatsApp number (no email filled in)' : 'WhatsApp number';
  return CONTACT_SHARE_LABEL[share];
}

function deskLabel(destinations: Destination[], routingKey: string) {
  return destinations.find((desk) => desk.routing_key === routingKey)?.label ?? routingKey;
}

function message(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}
