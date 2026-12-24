import { useMemo, useState, type FormEvent } from 'react';
import { Check } from 'lucide-react';
import { Alert, Button, CategoryPill, Dialog, Input, Segmented } from '../../components';
import { ApiError, api, cn } from '../../lib';
import {
  CONTACT_SHARE_LABEL, contactPreview, deskOrder, digitsOf, looksLikeEmail, looksUsable, roleOf, ROLE_LABEL,
  type ContactShare, type Destination, type Person, type Pic,
} from './pic-types';
import { t } from '../../i18n/t.ts';

type TeamRole = 'main' | 'backup' | 'off';
type Values = { name: string; wa_number: string; email: string; contact_share: ContactShare; teams: Record<string, TeamRole> };
type FieldKey = 'name' | 'wa_number' | 'email' | 'contact_share' | 'teams';
const FIELDS: readonly string[] = ['name', 'wa_number', 'email', 'contact_share', 'teams'];


export type PicDialogState = { mode: 'create'; team?: string } | { mode: 'edit'; person: Person };

const ROLE_OF: Record<ReturnType<typeof roleOf>, TeamRole> = { primary: 'main', backup: 'backup', inactive: 'off', invalid: 'backup' };

/**
 * Adding or changing a PIC: who they are, and every team they are on with their place on it.
 *
 * Nothing is written until Save, and then all teams at once or none. Every problem is named next to
 * its own field before the request is sent, and the button says it is working.
 */
export function PicFormDialog({ state, pics, destinations, onClose, onSaved }: {
  state: PicDialogState;
  pics: Pic[];
  destinations: Destination[];
  onClose(): void;
  onSaved(result: { id: string; title: string; body: string }): void;
}) {
  const editing = state.mode === 'edit' ? state.person : null;
  const own = useMemo(() => new Set(editing?.rows.map((pic) => pic.id)), [editing]);
  /** The others who can receive a team's messages now, in the order they are tried. */
  const others = (key: string) => deskOrder(pics.filter((pic) => pic.routing_key === key && !own.has(pic.id) && pic.active && pic.usable));
  const placeFor = (key: string): TeamRole => (others(key).length ? 'backup' : 'main');

  // What is saved now. Only a place that differs from it is sent, so an untouched team keeps its order.
  // A new team left as offered goes last in line, so someone on leave has their place back when they return.
  const [saved] = useState<Record<string, TeamRole>>(() => Object.fromEntries((editing?.rows ?? []).map((pic) =>
    [pic.routing_key, ROLE_OF[roleOf({ ...pic, usable: true }, pics.map((other) => (other.id === pic.id ? { ...pic, usable: true } : other)).filter((other) => other.routing_key === pic.routing_key))]])));
  const [values, setValues] = useState<Values>(() => ({
    name: editing?.name ?? '', wa_number: editing?.wa_number ?? '', email: editing?.email ?? '', contact_share: editing?.contact_share ?? 'both',
    teams: state.mode === 'create' ? (state.team ? { [state.team]: placeFor(state.team) } : {}) : saved,
  }));
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState('');
  const [serverFieldErrors, setServerFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});

  const set = <K extends keyof Values>(key: K, value: Values[K]) => {
    setValues((current) => ({ ...current, [key]: value }));
    setServerFieldErrors((current) => ({ ...current, [key]: undefined }));
    setServerError('');
  };
  const toggleTeam = (key: string) => {
    const { [key]: chosen, ...rest } = values.teams;
    set('teams', chosen ? rest : { ...values.teams, [key]: saved[key] ?? placeFor(key) });
  };

  const offered = destinations.filter((desk) => desk.assignable || desk.routing_key in saved);
  const chosen = offered.filter((desk) => desk.routing_key in values.teams);
  const groups = [...new Set(offered.map((desk) => desk.category))];

  const errors = useMemo(() => {
    const found: Partial<Record<FieldKey, string>> = {};
    if (!values.name.trim()) found.name = t('Enter the PIC\'s name.');
    if (!values.wa_number.trim()) found.wa_number = t('Enter a WhatsApp number.');
    else {
      const twin = pics.find((pic) => pic.routing_key in values.teams && !own.has(pic.id) && digitsOf(pic.wa_number) === digitsOf(values.wa_number));
      if (twin) found.wa_number = t('{0} already uses this number on {1}.', twin.name, destinations.find((desk) => desk.routing_key === twin.routing_key)?.label ?? twin.routing_key);
    }
    if (!values.email.trim()) found.email = t('Enter the PIC\'s email: customer messages are forwarded by email.');
    else if (!looksLikeEmail(values.email)) found.email = t('This email does not look right, for example name@integragroup.co.id');
    if (!Object.keys(values.teams).length) found.teams = t('Choose at least one team.');
    return found;
  }, [values, pics, own, destinations]);

  const shown = (key: FieldKey) => serverFieldErrors[key] ?? (submitted || (key === 'email' && values.email) ? errors[key] : undefined);
  const placeholderNumber = values.wa_number.trim() !== '' && !errors.wa_number && !looksUsable(values.wa_number);
  const mixed = editing !== null && new Set(editing.rows.map((pic) => `${pic.email?.toLowerCase()}|${pic.contact_share ?? 'both'}`)).size > 1;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.keys(errors).length) return;
    setBusy(true);
    setServerError('');
    try {
      const result = await api<{ data: { ids: string[] } }>('/pic/people', {
        method: 'POST',
        body: JSON.stringify({
          ids: [...own], name: values.name.trim(), wa_number: values.wa_number.trim(), email: values.email.trim(), contact_share: values.contact_share,
          teams: chosen.map((desk) => ({ routing_key: desk.routing_key, ...(values.teams[desk.routing_key] !== (saved[desk.routing_key] ?? placeFor(desk.routing_key)) ? { role: values.teams[desk.routing_key] } : {}) })),
        }),
      });
      onSaved({ id: result.data.ids[0]!, title: editing ? t('Changes saved') : t('PIC added'), body: `${values.name.trim()}: ${chosen.map((desk) => desk.label).join(', ')}` });
    } catch (cause) {
      const issues = cause instanceof ApiError ? (cause.body as { issues?: Array<{ path: string; message: string }> })?.issues : undefined;
      const byField: Partial<Record<FieldKey, string>> = {};
      for (const issue of issues ?? []) {
        const field = issue.path.split('.')[0]!;
        if (FIELDS.includes(field)) byField[field as FieldKey] = issue.message;
      }
      setServerFieldErrors(byField);
      setServerError(Object.keys(byField).length ? t('Check the fields marked below.') : cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return <Dialog
    width={600}
    title={editing ? t('Edit {0}', editing.name) : t('Add PIC')}
    description={editing ? undefined : t('Gets the messages of their teams by email. Customers get their contact.')}
    busy={busy}
    onClose={onClose}
    footer={<>
      <Button variant="outline" onClick={onClose} disabled={busy}>{t('Cancel')}</Button>
      <Button type="submit" form="pic-form" variant="commit" disabled={busy}>{busy ? t('Saving…') : editing ? t('Save changes') : t('Add PIC')}</Button>
    </>}
  >
    <form id="pic-form" onSubmit={submit} noValidate className="flex flex-col gap-5">
      {serverError && <Alert tone="critical" title={t('Not saved')}>{serverError}</Alert>}
      {mixed && <Alert tone="warning" title={t('The email or shared contact differs between teams')}>{t('Saving uses what is below for all of them.')}</Alert>}

      <div className="grid gap-3.5 sm:grid-cols-2">
        <Input label={t('Name')} value={values.name} disabled={busy} placeholder="Budi Santoso" error={shown('name')}
          onChange={(event) => set('name', event.target.value)}/>
        <Input label={t('WhatsApp number')} mono value={values.wa_number} disabled={busy} placeholder="628xxxxxxxxxx" inputMode="tel"
          error={shown('wa_number')} onChange={(event) => set('wa_number', event.target.value)}/>
      </div>
      {placeholderNumber && <Alert tone="warning" title={t('This looks like a placeholder number')}>{t('This PIC gets no messages until it is a real number.')}</Alert>}
      <Input label="Email" type="email" value={values.email} disabled={busy} placeholder="name@integragroup.co.id"
        error={shown('email')} onChange={(event) => set('email', event.target.value)}/>

      <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
        <legend className="mb-1.5 p-0 text-label text-ink">{t('Teams (one or more)')}</legend>
        <div className="flex flex-col gap-3 rounded-md border border-hairline p-3">
          {groups.map((code) => <div key={code} role="group" aria-label={code} className="flex flex-col gap-1.5 sm:flex-row sm:gap-3">
            <span className="flex shrink-0 items-center self-start sm:h-7 sm:w-32"><CategoryPill code={code}/></span>
            <span className="flex min-w-0 flex-wrap gap-1.5">{offered.filter((desk) => desk.category === code).map((desk) => {
              const on = desk.routing_key in values.teams;
              return <button key={desk.routing_key} type="button" aria-pressed={on} disabled={busy} onClick={() => toggleTeam(desk.routing_key)}
                className={cn('inline-flex min-h-7 items-center gap-1.5 rounded-pill border px-2.5 text-small transition-colors duration-fast focus-visible:shadow-focus focus-visible:outline-none max-lg:min-h-9',
                  on ? 'border-transparent bg-tint-strong font-medium text-on-tint' : 'border-hairline bg-card text-ink hover:bg-hover')}>
                {on && <Check size={13} aria-hidden="true"/>}{desk.label}{desk.kind === 'archived' && t(' (archived)')}
              </button>;
            })}</span>
          </div>)}
        </div>
        {shown('teams') && <span role="alert" className="text-small text-status-red">{shown('teams')}</span>}
        {chosen.some((desk) => desk.kind === 'misconduct') && <span className="text-small text-muted">{t('Misconduct reports only. Never shown to customers.')}</span>}
      </fieldset>

      {chosen.length > 0 && <div className="flex flex-col gap-1.5">
        <span className="text-label text-ink">{t('Place on each team')}</span>
        <ul className="m-0 list-none rounded-md border border-hairline p-0">
          {chosen.map((desk) => {
            const place = values.teams[desk.routing_key]!;
            const rest = others(desk.routing_key);
            return <li key={desk.routing_key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-hairline px-3 py-2 last:border-b-0">
              <span className="min-w-0 flex-1 basis-40">
                <span className="block text-body font-medium text-ink">{desk.label}</span>
                <span className="block text-small text-muted">{!rest.length ? place === 'off' ? t('Nobody else is active here') : t('The only active PIC')
                  : place === 'main' ? t('Then {0}', rest.map((pic) => pic.name).join(', ')) : t('After {0}', rest.map((pic) => pic.name).join(', '))}</span>
              </span>
              <Segmented size="sm" label={t('Place on {0}', desk.label)} value={place} onChange={(next) => set('teams', { ...values.teams, [desk.routing_key]: next })}
                options={[{ id: 'main', label: ROLE_LABEL.primary }, ...(rest.length ? [{ id: 'backup' as const, label: ROLE_LABEL.backup }] : []), { id: 'off', label: t('Off') }]}/>
            </li>;
          })}
        </ul>
        <span className="text-small text-muted">{t('Main gets the messages. A backup gets them when nobody before them is active.')}</span>
      </div>}

      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="text-label text-ink">{t('Shown to the customer')}</span>
        <Segmented label={t('Contact shared with the customer')} value={values.contact_share} className="self-start"
          onChange={(next) => set('contact_share', next)}
          options={(['both', 'whatsapp', 'email'] as const).map((id) => ({ id, label: CONTACT_SHARE_LABEL[id] }))}/>
        <div className="break-words rounded-md border border-hairline px-3 py-2.5 font-mono text-small text-ink">
          {contactPreview(values.name, values.wa_number, values.email, values.contact_share)}
        </div>
      </div>
    </form>
  </Dialog>;
}
