import { useMemo, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Dialog, Input, Segmented, Select } from '../../components';
import { selectableCodes } from '../../categories';
import { ApiError, api } from '../../lib';
import { useCategories } from '../../use-categories';
import {
  MIN_PASSWORD_LENGTH, ROLE_OPTIONS, rolesFor, accountFormProblems, createPayload, emptyAccountForm, formFromAccount, passwordProblem, picLoginPatch, seesTeams, updatePatch,
  type AccountField, type AccountForm, type AdminAccount, type PicAccess,
} from './admin-users';
import { AccessPicker, AccessPills, usePics } from './access-parts';
import { canHaveLogin, loginOf, peopleOf, type Person } from './pic-types';
import { useGoogleSignIn } from '../../google-sign-in';
import { t } from '../../i18n/t.ts';

/** `person`: a login for this PIC. Without it the form first asks whose login it is. */
export type UserDialogState = { mode: 'create'; person?: Person } | { mode: 'edit'; account: AdminAccount };

/** The server's field errors from ZodBody (`issues[].path`), keyed by form field. */
function serverProblems(cause: unknown): { fields: Partial<Record<AccountField, string>>; message: string } {
  const issues = cause instanceof ApiError ? (cause.body as { issues?: Array<{ path: string; message: string }> })?.issues : undefined;
  const fields: Partial<Record<AccountField, string>> = {};
  for (const issue of issues ?? []) {
    if (['email', 'display_name', 'role', 'departments', 'teams', 'password'].includes(issue.path)) fields[issue.path as AccountField] = issue.message;
  }
  return { fields, message: Object.keys(fields).length ? t('Check the fields marked below.') : cause instanceof Error ? cause.message : String(cause) };
}

/**
 * Adding an account, or changing one. A PIC is not typed in a second time: their login takes the
 * name and email from the PIC and sees what they receive, now and when their teams change. Anyone
 * else gets departments by hand. The email cannot change (it is the sign-in name), and an existing
 * account gets a new password from "Reset password".
 */
export function UserFormDialog({ state, myId, onClose, onSaved }: {
  state: UserDialogState;
  myId?: string;
  onClose(): void;
  onSaved(result: { title: string; body: string; unchanged?: boolean }): void;
}) {
  const editing = state.mode === 'edit' ? state.account : null;
  const asked = state.mode === 'create' ? state.person : undefined;
  const pics = usePics();
  const accounts = useQuery({ queryKey: ['admin-users'], queryFn: () => api<{ data: AdminAccount[] }>('/admin-users') }).data?.data ?? [];
  const people = peopleOf(pics.data?.data ?? []);
  const desks = pics.data?.destinations ?? [];
  const without = people.filter((person) => {
    const login = loginOf(person, accounts);
    return canHaveLogin(person) && !login?.connected && login?.account.role !== 'SUPER_ADMIN';
  });

  const [form, setForm] = useState<AccountForm>(() => editing ? formFromAccount(editing) : { ...emptyAccountForm(), role: 'ANALYST' });
  const [source, setSource] = useState<'pic' | 'other'>(editing && !editing.pic_access ? 'other' : 'pic');
  const [personId, setPersonId] = useState(asked?.rows[0]!.id ?? '');
  const [access, setAccess] = useState<PicAccess>(editing?.pic_access ?? 'teams');
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState('');
  const [serverFields, setServerFields] = useState<Partial<Record<AccountField, string>>>({});

  const fromPic = source === 'pic';
  const person = editing ? people.find((entry) => entry.rows.some((row) => row.login_id === editing.id)) : people.find((entry) => entry.rows.some((row) => row.id === personId));
  /** The account that already has this PIC's email: connecting it needs no new password. */
  const existing = !editing && person ? loginOf(person, accounts)?.account : undefined;
  const google = useGoogleSignIn();
  const problems = useMemo(() => {
    if (!fromPic) return accountFormProblems(form, Boolean(editing), google);
    if (editing) return form.display_name.trim() ? {} : { display_name: t('Enter a name.') };
    const password = existing || (google && !form.password) ? undefined : passwordProblem(form.password);
    return password ? { password } : {};
  }, [form, editing, fromPic, existing, google]);
  const shown = (field: AccountField) => serverFields[field] ?? (submitted ? problems[field] : undefined);
  const ownAccount = editing?.id === myId;
  const superAdmin = form.role === 'SUPER_ADMIN';
  const categories = useCategories();
  // OTHERS is for accounts that see every department; the ones this account already has stay listed.
  const offered = selectableCodes(categories, editing?.departments ?? [], false);
  const roles = rolesFor(editing?.role).filter((option) => !fromPic || (['DEPARTMENT_ADMIN', 'ANALYST', 'VIEWER'] as string[]).includes(option.value));
  const role = ROLE_OPTIONS.find((option) => option.value === form.role);

  const set = <K extends AccountField>(field: K, value: AccountForm[K]) => {
    setForm((current) => ({ ...current, [field]: value }));
    setServerFields((current) => ({ ...current, [field]: undefined }));
    setServerError('');
  };
  const own = person?.rows.filter((row) => row.category !== 'OTHERS') ?? [];
  const seen = { departments: [...new Set(own.map((row) => row.category))], teams: seesTeams(form.role) && access === 'teams' ? own.map((row) => row.routing_key) : [] };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.keys(problems).length || (fromPic && !editing && !person)) return;
    setBusy(true);
    setServerError('');
    try {
      if (!editing && person && fromPic) {
        const { data } = await api<{ data: AdminAccount }>('/admin-users/from-pic', {
          method: 'POST',
          body: JSON.stringify({ ids: person.rows.map((row) => row.id), role: form.role, access, ...(existing || !form.password ? {} : { password: form.password }) }),
        });
        onSaved({ title: existing ? t('Login connected') : t('User added'), body: data.status === 'ACTIVE' ? t('{0} can now sign in with {1}.', data.display_name, data.email) : t('{0} is disabled. Enable it in Users.', data.email) });
        return;
      }
      if (!editing) {
        await api('/admin-users', { method: 'POST', body: JSON.stringify(createPayload(form)) });
        onSaved({ title: t('User added'), body: t('{0} can now sign in with {1}.', form.display_name.trim(), form.email.trim().toLowerCase()) });
        return;
      }
      const patch = fromPic ? picLoginPatch(editing, form, access) : updatePatch(editing, form);
      // Leaving the PIC with nothing else changed still has to say so: departments given by hand do.
      const body = !fromPic && editing.pic_access ? { ...patch, departments: superAdmin ? [] : form.departments } : patch;
      if (!body) {
        onSaved({ title: t('No changes'), body: t('This account already matches what is saved.'), unchanged: true });
        return;
      }
      await api(`/admin-users/${editing.id}/update`, { method: 'POST', body: JSON.stringify(body) });
      onSaved({ title: t('Changes saved'), body: t('{0} is up to date. The change applies on their next request.', form.display_name.trim()) });
    } catch (cause) {
      const { fields, message } = serverProblems(cause);
      setServerFields(fields);
      setServerError(message);
    } finally {
      setBusy(false);
    }
  };

  const action = existing ? t('Connect login') : asked ? t('Create login') : t('Add user');
  return <Dialog width={600} busy={busy} onClose={onClose}
    title={editing ? t('Edit {0}', editing.display_name) : asked ? t('Login for {0}', asked.name) : t('Add user')}
    footer={<>
      <Button variant="outline" onClick={onClose} disabled={busy}>{t('Cancel')}</Button>
      <Button type="submit" form="user-form" variant="commit" disabled={busy}>{busy ? t('Saving…') : editing ? t('Save changes') : action}</Button>
    </>}>
    <form id="user-form" onSubmit={submit} noValidate className="flex flex-col gap-4">
      {serverError && <Alert tone="critical" title={t('Not saved')}>{serverError}</Alert>}

      {!editing && !asked && <Segmented label={t('Whose login')} value={source} className="self-start"
        onChange={(next) => { setSource(next); setServerError(''); if (next === 'pic' && !['DEPARTMENT_ADMIN', 'ANALYST', 'VIEWER'].includes(form.role)) set('role', 'ANALYST'); }}
        options={[{ id: 'pic', label: t('For a PIC') }, { id: 'other', label: t('For someone else') }]}/>}

      {!editing && fromPic && (asked
        ? <p className="m-0 text-body text-muted">{t('Signs in with {0}.', asked.email ?? '')}</p>
        : <Select label="PIC" value={personId} disabled={busy} error={submitted && !person ? t('Choose a PIC.') : undefined}
            hint={person ? t('Signs in with {0}.', person.email ?? '') : pics.isSuccess && !without.length ? t('Every PIC with an email already has a login.') : undefined}
            options={[{ value: '', label: t('Choose a PIC') }, ...without.map((entry) => ({ value: entry.rows[0]!.id, label: entry.name }))]}
            onChange={(event) => { setPersonId(event.target.value); setServerError(''); }}/>)}
      {existing && <Alert tone="info" title={t('This email already has a login: {0}', existing.display_name)}>
        {t('Connecting keeps its password and sets the role and access below.')}</Alert>}

      {(editing || !fromPic) && <div className="grid gap-3.5 sm:grid-cols-2">
        <Input label={t('Name')} value={form.display_name} disabled={busy} placeholder="Rina Sales" error={shown('display_name')}
          onChange={(event) => set('display_name', event.target.value)}/>
        <Input label="Email" type="email" value={form.email} disabled={busy || Boolean(editing)} placeholder="name@integragroup.co.id"
          hint={editing ? t('The sign-in name cannot change.') : undefined} error={shown('email')}
          onChange={(event) => set('email', event.target.value)}/>
      </div>}

      <Select label={t('Role')} value={form.role} disabled={busy || ownAccount} error={shown('role')}
        hint={ownAccount ? t('Another super admin can change your role.') : role?.hint}
        options={roles.map((option) => ({ value: option.value, label: option.label }))}
        onChange={(event) => set('role', event.target.value as AccountForm['role'])}/>

      {/* A fieldset, not a Field: Field is a <label>, and each Toggle is a label of its own. */}
      {fromPic ? (person || editing) && <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="mb-1.5 p-0 text-label text-ink">{t('Sees the conversations of')}</legend>
        {seesTeams(form.role) && <Segmented label={t('Sees the conversations of')} value={access} onChange={setAccess} className="self-start"
          options={[{ id: 'teams', label: t('Their PIC teams') }, { id: 'departments', label: t('Their whole departments') }]}/>}
        <div className="rounded-md border border-hairline p-3"><AccessPills access={seen} desks={desks}/></div>
        <span className="text-small text-muted">{t('Changes by itself when their PIC teams change.')}{' '}
          {editing && <button type="button" className="border-0 bg-transparent p-0 text-small text-on-tint underline" disabled={busy} onClick={() => setSource('other')}>{t('Set by hand instead')}</button>}</span>
      </fieldset> : <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
        <legend className="mb-1.5 p-0 text-label text-ink">{t('Departments and teams')}</legend>
        {!superAdmin && <AccessPicker offered={offered} desks={desks} value={form} whole={!seesTeams(form.role)} disabled={busy}
          onChange={(next) => { set('departments', next.departments); set('teams', next.teams); }}/>}
        {shown('departments') ?? shown('teams')
          ? <span role="alert" className="block text-small leading-[1.4] text-status-red">{shown('departments') ?? shown('teams')}</span>
          : <span className="block text-small leading-[1.4] text-muted">{superAdmin ? t('Sees every department.')
            : form.role === 'DEPARTMENT_ADMIN' ? t('A department admin sees every team of a department.')
              : form.departments.length ? t('Sees only what is chosen. A chat with no product yet is with the general team.')
                : t('None selected: sees every department except confidential ones.')}</span>}
      </fieldset>}

      {!editing && !(fromPic && (existing || !person)) && <Input label={google ? t('First password (optional)') : t('Initial password')} type="password" autoComplete="new-password" value={form.password} disabled={busy}
        error={shown('password')} hint={google ? t('Leave it empty when they sign in with Google. Otherwise at least {0} characters; they choose their own at the first sign-in.', MIN_PASSWORD_LENGTH)
          : t('At least {0} characters. They choose their own at the first sign-in.', MIN_PASSWORD_LENGTH)}
        onChange={(event) => set('password', event.target.value)}/>}
    </form>
  </Dialog>;
}

/**
 * A new password for an account. It also signs that account out everywhere: sessions from before
 * the reset are refused by the server. Resetting your own password signs you out too.
 */
export function ResetPasswordDialog({ account, myId, onClose, onSaved }: {
  account: AdminAccount;
  myId?: string;
  onClose(): void;
  onSaved(result: { title: string; body: string; signedOut: boolean }): void;
}) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState('');
  const problem = passwordProblem(password);
  const mismatch = confirm !== password ? t('The two passwords differ.') : undefined;
  const own = account.id === myId;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (problem || mismatch) return;
    setBusy(true);
    setServerError('');
    try {
      await api(`/admin-users/${account.id}/reset-password`, { method: 'POST', body: JSON.stringify({ password }) });
      onSaved({
        title: t('Password reset'),
        body: own ? t('Sign in again with the new password.') : t('{0} is signed out everywhere and signs in with the new password.', account.display_name),
        signedOut: own,
      });
    } catch (cause) {
      setServerError(serverProblems(cause).fields.password ?? serverProblems(cause).message);
    } finally {
      setBusy(false);
    }
  };

  return <Dialog width={440} busy={busy} onClose={onClose} title={t('Reset password for {0}', account.display_name)}
    description={own
      ? t('You are signed out straight away and sign in again with the new password.')
      : t('Every session of this account ends now. They choose their own password when they sign in with this one.')}
    footer={<>
      <Button variant="outline" onClick={onClose} disabled={busy}>{t('Cancel')}</Button>
      <Button type="submit" form="reset-password-form" variant="commit" disabled={busy}>{busy ? t('Resetting…') : t('Reset password')}</Button>
    </>}>
    <form id="reset-password-form" onSubmit={submit} noValidate className="flex flex-col gap-3.5">
      {serverError && <Alert tone="critical" title={t('Not reset')}>{serverError}</Alert>}
      <Input label={t('New password')} type="password" autoComplete="new-password" value={password} disabled={busy}
        hint={t('At least {0} characters.', MIN_PASSWORD_LENGTH)} error={submitted ? problem : undefined}
        onChange={(event) => { setPassword(event.target.value); setServerError(''); }}/>
      <Input label={t('Repeat the new password')} type="password" autoComplete="new-password" value={confirm} disabled={busy}
        error={submitted && !problem ? mismatch : undefined}
        onChange={(event) => { setConfirm(event.target.value); setServerError(''); }}/>
    </form>
  </Dialog>;
}
