import { useMemo, useState, type FormEvent } from 'react';
import { Alert, Button, Dialog, Input, Select, Toggle } from '../../components';
import { categoryLabel, selectableCodes } from '../../categories';
import { ApiError, api } from '../../lib';
import { useCategories } from '../../use-categories';
import {
  MIN_PASSWORD_LENGTH, ROLE_OPTIONS, accountFormProblems, createPayload, emptyAccountForm, formFromAccount, passwordProblem, toggleDepartment, updatePatch,
  type AccountField, type AccountForm, type AdminAccount,
} from './admin-users';

export type UserDialogState = { mode: 'create' } | { mode: 'edit'; account: AdminAccount };

/** The server's field errors from ZodBody (`issues[].path`), keyed by form field. */
function serverProblems(cause: unknown): { fields: Partial<Record<AccountField, string>>; message: string } {
  const issues = cause instanceof ApiError ? (cause.body as { issues?: Array<{ path: string; message: string }> })?.issues : undefined;
  const fields: Partial<Record<AccountField, string>> = {};
  for (const issue of issues ?? []) {
    if (['email', 'display_name', 'role', 'departments', 'password'].includes(issue.path)) fields[issue.path as AccountField] = issue.message;
  }
  return { fields, message: Object.keys(fields).length ? 'Check the fields marked below.' : cause instanceof Error ? cause.message : String(cause) };
}

/**
 * Adding an account, or changing its name, role and departments. Nothing is saved until the
 * button is pressed; problems are named next to their field first. The email cannot change
 * (it is the sign-in name), and the password is set here only for a new account: an existing
 * one gets a new password from "Reset password".
 */
export function UserFormDialog({ state, myId, onClose, onSaved }: {
  state: UserDialogState;
  myId?: string;
  onClose(): void;
  onSaved(result: { title: string; body: string; unchanged?: boolean }): void;
}) {
  const editing = state.mode === 'edit' ? state.account : null;
  const [form, setForm] = useState<AccountForm>(() => editing ? formFromAccount(editing) : emptyAccountForm());
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState('');
  const [serverFields, setServerFields] = useState<Partial<Record<AccountField, string>>>({});
  const problems = useMemo(() => accountFormProblems(form, Boolean(editing)), [form, editing]);
  const shown = (field: AccountField) => serverFields[field] ?? (submitted ? problems[field] : undefined);
  const ownAccount = editing?.id === myId;
  const superAdmin = form.role === 'SUPER_ADMIN';
  const categories = useCategories();
  // OTHERS is for accounts that see every department; the ones this account already has stay listed.
  const offered = selectableCodes(categories, editing?.departments ?? [], false);

  const set = <K extends AccountField>(field: K, value: AccountForm[K]) => {
    setForm((current) => ({ ...current, [field]: value }));
    setServerFields((current) => ({ ...current, [field]: undefined }));
    setServerError('');
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (Object.keys(problems).length) return;
    setBusy(true);
    setServerError('');
    try {
      if (!editing) {
        await api('/admin-users', { method: 'POST', body: JSON.stringify(createPayload(form)) });
        onSaved({ title: 'User added', body: `${form.display_name.trim()} can now sign in with ${form.email.trim().toLowerCase()}.` });
        return;
      }
      const patch = updatePatch(editing, form);
      if (!patch) {
        onSaved({ title: 'No changes', body: 'This account already matches what is saved.', unchanged: true });
        return;
      }
      await api(`/admin-users/${editing.id}/update`, { method: 'POST', body: JSON.stringify(patch) });
      onSaved({ title: 'Changes saved', body: `${form.display_name.trim()} is up to date. The change applies on their next request.` });
    } catch (cause) {
      const { fields, message } = serverProblems(cause);
      setServerFields(fields);
      setServerError(message);
    } finally {
      setBusy(false);
    }
  };

  const role = ROLE_OPTIONS.find((option) => option.value === form.role);

  return <Dialog width={520} busy={busy} onClose={onClose}
    title={editing ? `Edit ${editing.display_name}` : 'Add user'}
    description={editing
      ? 'Role and departments apply on the next request this person makes; they do not need to sign in again.'
      : 'The role decides what this person may do. The departments decide whose customers they see.'}
    footer={<>
      <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button type="submit" form="user-form" variant="commit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Add user'}</Button>
    </>}>
    <form id="user-form" onSubmit={submit} noValidate className="flex flex-col gap-4">
      {serverError && <Alert tone="critical" title="Not saved">{serverError}</Alert>}

      <div className="grid gap-3.5 sm:grid-cols-2">
        <Input label="Name" value={form.display_name} disabled={busy} placeholder="Rina Sales" error={shown('display_name')}
          onChange={(event) => set('display_name', event.target.value)}/>
        <Input label="Email" type="email" value={form.email} disabled={busy || Boolean(editing)} placeholder="name@integragroup.co.id"
          hint={editing ? 'The sign-in name cannot change.' : undefined} error={shown('email')}
          onChange={(event) => set('email', event.target.value)}/>
      </div>

      <Select label="Role" value={form.role} disabled={busy || ownAccount} error={shown('role')}
        hint={ownAccount ? 'You cannot change your own role. Ask another super admin.' : role?.hint}
        options={ROLE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
        onChange={(event) => set('role', event.target.value as AccountForm['role'])}/>

      {/* A fieldset, not a Field: Field is a <label>, and each Toggle is a label of its own. */}
      <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
        <legend className="mb-1.5 p-0 text-label text-ink">Departments</legend>
        <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-md border border-hairline p-3">
          {offered.map((department) => <Toggle key={department} label={<span className="break-all" title={categoryLabel(categories, department)}>{department}</span>}
            checked={!superAdmin && form.departments.includes(department)} disabled={busy || superAdmin}
            onChange={(on) => set('departments', toggleDepartment(offered, form.departments, department, on))}/>)}
        </div>
        {shown('departments')
          ? <span role="alert" className="block text-small leading-[1.4] text-status-red">{shown('departments')}</span>
          : <span className="block text-small leading-[1.4] text-muted">{superAdmin
            ? 'A super admin always sees every department.'
            : form.departments.length
              ? 'Sees only conversations, reports, knowledge and PICs of these departments, plus GENERAL knowledge.'
              : 'None selected: sees every department except confidential ones, including OTHERS and messages not classified yet. Select a confidential department to give access to it.'}</span>}
      </fieldset>

      {!editing && <Input label="Initial password" type="password" autoComplete="new-password" value={form.password} disabled={busy}
        error={shown('password')} hint={`At least ${MIN_PASSWORD_LENGTH} characters. Share it with the person privately.`}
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
  const mismatch = confirm !== password ? 'The two passwords differ.' : undefined;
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
        title: 'Password reset',
        body: own ? 'Sign in again with the new password.' : `${account.display_name} is signed out everywhere and signs in with the new password.`,
        signedOut: own,
      });
    } catch (cause) {
      setServerError(serverProblems(cause).fields.password ?? serverProblems(cause).message);
    } finally {
      setBusy(false);
    }
  };

  return <Dialog width={440} busy={busy} onClose={onClose} title={`Reset password for ${account.display_name}`}
    description={own
      ? 'You are signed out straight away and sign in again with the new password.'
      : 'Every session of this account ends now. Share the new password with the person privately.'}
    footer={<>
      <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button type="submit" form="reset-password-form" variant="commit" disabled={busy}>{busy ? 'Resetting…' : 'Reset password'}</Button>
    </>}>
    <form id="reset-password-form" onSubmit={submit} noValidate className="flex flex-col gap-3.5">
      {serverError && <Alert tone="critical" title="Not reset">{serverError}</Alert>}
      <Input label="New password" type="password" autoComplete="new-password" value={password} disabled={busy}
        hint={`At least ${MIN_PASSWORD_LENGTH} characters.`} error={submitted ? problem : undefined}
        onChange={(event) => { setPassword(event.target.value); setServerError(''); }}/>
      <Input label="Repeat the new password" type="password" autoComplete="new-password" value={confirm} disabled={busy}
        error={submitted && !problem ? mismatch : undefined}
        onChange={(event) => { setConfirm(event.target.value); setServerError(''); }}/>
    </form>
  </Dialog>;
}
