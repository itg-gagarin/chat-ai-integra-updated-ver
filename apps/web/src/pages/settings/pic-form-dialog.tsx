import { useMemo, useState, type FormEvent } from 'react';
import { Alert, Button, Dialog, Input, Segmented, Select, Toggle } from '../../components';
import { useAuth } from '../../auth';
import { isLimited, limitOf } from '../../departments';
import { categoryLabel, selectableCodes } from '../../categories';
import { ApiError, api } from '../../lib';
import { useCategories } from '../../use-categories';
import {
  CONTACT_SHARE_LABEL, contactPreview, deskOrder, digitsOf, looksLikeEmail, looksUsable, roleOf, ROLE_LABEL,
  type ContactShare, type Destination, type Pic, type PicRole,
} from './pic-types';
import { t } from '../../i18n/t.ts';

type Values = { category: string; routing_key: string; name: string; wa_number: string; email: string; contact_share: ContactShare; priority: number; active: boolean };
type FieldKey = 'name' | 'wa_number' | 'email' | 'contact_share' | 'routing_key' | 'priority';

export type PicDialogState =
  | { mode: 'create'; preset?: { category: string; routing_key: string } }
  | { mode: 'edit'; pic: Pic };

/** How the order sentence names the role this PIC would take. */
const ROLE_PHRASE: Record<PicRole, string> = {
  primary: t('the main PIC'), backup: t('a backup'), inactive: t('inactive'), invalid: t('not reachable until the number is valid'),
};

/**
 * Adding or changing a PIC, as one deliberate form.
 *
 * It replaces inline cells that saved on blur. Those gave no sign that anything had been saved,
 * saved half-typed numbers the moment focus moved, and showed a failure at the top of a table
 * the person was no longer looking at. Here nothing is written until Save, every problem is
 * named next to its own field before the request is sent, and the button says it is working.
 */
export function PicFormDialog({ state, pics, destinations, onClose, onSaved }: {
  state: PicDialogState;
  pics: Pic[];
  destinations: Destination[];
  onClose(): void;
  onSaved(result: { id: string; title: string; body: string; unchanged?: boolean }): void;
}) {
  const editing = state.mode === 'edit' ? state.pic : null;
  const [values, setValues] = useState<Values>(() => editing
    ? { category: editing.category, routing_key: editing.routing_key, name: editing.name, wa_number: editing.wa_number, email: editing.email ?? '', contact_share: editing.contact_share ?? 'both', priority: editing.priority, active: editing.active }
    : {
        category: state.mode === 'create' ? state.preset?.category ?? 'SALES' : 'SALES',
        routing_key: state.mode === 'create' ? state.preset?.routing_key ?? state.preset?.category ?? 'SALES' : 'SALES',
        name: '', wa_number: '', email: '', contact_share: 'both', priority: 10, active: true,
      });
  const { user } = useAuth();
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState('');
  const [serverFieldErrors, setServerFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});

  const set = <K extends keyof Values>(key: K, value: Values[K]) => {
    setValues((current) => ({ ...current, [key]: value }));
    setServerFieldErrors((current) => ({ ...current, [key]: undefined }));
    setServerError('');
  };

  const desks = destinations.filter((entry) => entry.category === values.category
    && (entry.assignable || entry.routing_key === editing?.routing_key));
  const deskLabel = (routingKey: string) => destinations.find((entry) => entry.routing_key === routingKey)?.label ?? routingKey;
  const colleagues = deskOrder(pics.filter((pic) => pic.routing_key === values.routing_key && pic.id !== editing?.id));

  const categories = useCategories();

  const errors = useMemo(() => {
    const found: Partial<Record<FieldKey, string>> = {};
    if (!values.name.trim()) found.name = t('Enter the PIC\'s name.');
    if (!values.wa_number.trim()) found.wa_number = t('Enter a WhatsApp number.');
    else {
      const twin = colleagues.find((pic) => digitsOf(pic.wa_number) === digitsOf(values.wa_number));
      if (twin) found.wa_number = t('{0} on this team already uses this number.', twin.name);
    }
    if (!values.email.trim()) found.email = t('Enter the PIC\'s email: customer messages are forwarded by email.');
    else if (!looksLikeEmail(values.email)) found.email = t('This email does not look right, for example name@integragroup.co.id');
    if (values.contact_share === 'email' && !values.email.trim()) found.contact_share = t('"Email only" needs an email. Fill in the email above, or choose another option.');
    if (!Number.isFinite(values.priority) || values.priority < 0) found.priority = t('The order must be a number, 0 or more.');
    return found;
  }, [values, colleagues]);

  const shown = (key: FieldKey) => serverFieldErrors[key]
    ?? (submitted || (key === 'email' && values.email) || key === 'contact_share' ? errors[key] : undefined);
  const placeholderNumber = values.wa_number.trim() !== '' && !errors.wa_number && !looksUsable(values.wa_number);

  // Where this PIC will sit once saved, said in words rather than as a bare number.
  const preview: Pic = {
    id: editing?.id ?? '__draft', category: values.category, routing_key: values.routing_key, name: values.name,
    wa_number: values.wa_number, email: values.email || null, contact_share: values.contact_share, priority: values.priority, active: values.active,
    // An empty number is not yet a wrong one; the preview speaks about the order, not the typing.
    usable: !values.wa_number.trim() || looksUsable(values.wa_number),
  };
  const previewRole = roleOf(preview, [...colleagues, preview]);
  const lowest = colleagues.filter((pic) => pic.active && pic.usable).reduce((min, pic) => Math.min(min, pic.priority), Infinity);
  const highest = colleagues.reduce((max, pic) => Math.max(max, pic.priority), 0);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.keys(errors).length) return;
    setBusy(true);
    setServerError('');
    try {
      const email = values.email.trim() || null;
      if (!editing) {
        const created = await api<{ data: { id: string } }>('/pic', {
          method: 'POST',
          body: JSON.stringify({
            category: values.category, routing_key: values.routing_key, name: values.name.trim(),
            wa_number: values.wa_number.trim(), email, contact_share: values.contact_share, priority: values.priority, active: values.active,
          }),
        });
        onSaved({ id: created.data.id, title: t('PIC added'), body: t('{0} now receives {1} messages.', values.name.trim(), deskLabel(values.routing_key)) });
        return;
      }
      // Only what changed travels, so an untouched field can never overwrite a newer value.
      const patch: Record<string, unknown> = {};
      if (values.routing_key !== editing.routing_key) patch.routing_key = values.routing_key;
      if (values.name.trim() !== editing.name) patch.name = values.name.trim();
      if (values.wa_number.trim() !== editing.wa_number) patch.wa_number = values.wa_number.trim();
      if (email !== (editing.email ?? null)) patch.email = email;
      if (values.contact_share !== (editing.contact_share ?? 'both')) patch.contact_share = values.contact_share;
      if (values.priority !== editing.priority) patch.priority = values.priority;
      if (values.active !== editing.active) patch.active = values.active;
      if (!Object.keys(patch).length) {
        onSaved({ id: editing.id, title: t('No changes'), body: t('This PIC already matches what is saved.'), unchanged: true });
        return;
      }
      await api(`/pic/${editing.id}/update`, { method: 'POST', body: JSON.stringify(patch) });
      onSaved({ id: editing.id, title: t('Changes saved'), body: t('{0} is up to date.', values.name.trim()) });
    } catch (cause) {
      const issues = cause instanceof ApiError ? (cause.body as { issues?: Array<{ path: string; message: string }> })?.issues : undefined;
      const byField: Partial<Record<FieldKey, string>> = {};
      for (const issue of issues ?? []) {
        if (['name', 'wa_number', 'email', 'contact_share', 'routing_key', 'priority'].includes(issue.path)) byField[issue.path as FieldKey] = issue.message;
      }
      setServerFieldErrors(byField);
      setServerError(Object.keys(byField).length ? t('Check the fields marked below.') : cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return <Dialog
    width={520}
    title={editing ? t('Edit {0}', editing.name) : t('Add PIC')}
    description={editing ? undefined : t('Gets the messages of one team by email. Customers get their contact.')}
    busy={busy}
    onClose={onClose}
    footer={<>
      <Button variant="outline" onClick={onClose} disabled={busy}>{t('Cancel')}</Button>
      <Button type="submit" form="pic-form" variant="commit" disabled={busy}>{busy ? t('Saving…') : editing ? t('Save changes') : t('Add PIC')}</Button>
    </>}
  >
    <form id="pic-form" onSubmit={submit} noValidate className="flex flex-col gap-5">
      {serverError && <Alert tone="critical" title={t('Not saved')}>{serverError}</Alert>}

      <div className="grid gap-3.5 sm:grid-cols-2">
        <Input label={t('Name')} value={values.name} disabled={busy} placeholder="Budi Santoso" error={shown('name')}
          onChange={(event) => set('name', event.target.value)}/>
        <Input label={t('WhatsApp number')} mono value={values.wa_number} disabled={busy} placeholder="628xxxxxxxxxx" inputMode="tel"
          error={shown('wa_number')} onChange={(event) => set('wa_number', event.target.value)}/>
        <Select label={t('Category')} value={values.category} disabled={Boolean(editing) || busy}
          options={(isLimited(user) ? limitOf(user) : selectableCodes(categories, [values.category])).map((code) => ({ value: code, label: `${code} · ${categoryLabel(categories, code)}` }))}
          onChange={(event) => setValues((current) => ({ ...current, category: event.target.value, routing_key: event.target.value }))}/>
        <Select label={t('Team')} value={values.routing_key} disabled={busy} error={shown('routing_key')}
          hint={destinations.find((entry) => entry.routing_key === values.routing_key)?.kind === 'misconduct'
            ? t('Misconduct reports only. Never shown to customers.') : undefined}
          options={desks.map((desk) => ({
            value: desk.routing_key,
            label: `${desk.kind === 'general' ? t('{0} (general)', desk.label) : desk.label}${desk.kind === 'archived' ? t(' (archived)') : ''}`,
          }))}
          onChange={(event) => set('routing_key', event.target.value)}/>
      </div>

      <Input label="Email" type="email" value={values.email} disabled={busy} placeholder="name@integragroup.co.id"
        error={shown('email')} onChange={(event) => set('email', event.target.value)}/>

      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="text-label text-ink">{t('Shown to the customer')}</span>
        <Segmented label={t('Contact shared with the customer')} value={values.contact_share} className="self-start"
          onChange={(next) => set('contact_share', next)}
          options={(['both', 'whatsapp', 'email'] as const).map((id) => ({ id, label: CONTACT_SHARE_LABEL[id] }))}/>
        {shown('contact_share') && <span role="alert" className="text-small text-status-red">{shown('contact_share')}</span>}
        <div className="rounded-md border border-hairline px-3 py-2.5 text-small">
          <span className="text-muted"></span>
          <span className="font-mono text-ink">{contactPreview(values.name, values.wa_number, values.email, values.contact_share)}</span>
        </div>
      </div>

      {placeholderNumber && <Alert tone="warning" title={t('This looks like a placeholder number')}>{t('This PIC gets no messages until it is a real number.')}</Alert>}

      <div className="rounded-md border border-hairline p-4">
        <div className="flex flex-wrap items-end gap-3">
          <Input label={t('Priority')} type="number" min={0} value={values.priority} disabled={busy} wrapperClassName="w-28"
            error={shown('priority')} onChange={(event) => set('priority', Number(event.target.value))}/>
          <div className={shown('priority') ? 'flex gap-2 pb-[22px]' : 'flex gap-2 pb-0.5'}>
            <Button variant="outline" size="sm" disabled={busy}
              onClick={() => set('priority', Number.isFinite(lowest) ? Math.max(0, lowest - 1) : 10)}>{t('Make main')}</Button>
            <Button variant="outline" size="sm" disabled={busy}
              onClick={() => set('priority', Math.max(20, highest + 10))}>{t('Make backup')}</Button>
          </div>
        </div>
        <p className="mb-0 mt-3 text-small text-muted">{t('The lowest number goes first:')}{' '}{values.name.trim() || t('this PIC')}{' '}{t('is')}{' '}<strong className="font-semibold text-ink">{ROLE_PHRASE[previewRole]}</strong>.
        </p>
        {colleagues.length > 0 && <ul className="mb-0 mt-2 flex list-none flex-col gap-1 p-0 text-small text-muted">
          {colleagues.map((pic) => <li key={pic.id} className="tabular-nums">
            {pic.name}{t(', priority')}{' '}{pic.priority} ({ROLE_LABEL[roleOf(pic, [...colleagues, preview])].toLowerCase()})
          </li>)}
        </ul>}
      </div>

      <Toggle checked={values.active} disabled={busy} onChange={(next) => set('active', next)}
        label={t('Active')} hint={t('Off during leave: the next PIC gets the messages')}/>
    </form>
  </Dialog>;
}
