import { useState, type FormEvent } from 'react';
import { useAuth } from './auth';
import { Alert, Button, Dialog, Input } from './components';
import { t } from './i18n/t.ts';
import { MIN_PASSWORD_LENGTH, passwordProblem } from './pages/settings/admin-users';

function useChangePassword(onDone?: () => void) {
  const { changePassword } = useAuth();
  const [current, setCurrent] = useState(''); const [next, setNext] = useState(''); const [repeat, setRepeat] = useState('');
  const [submitted, setSubmitted] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const problem = passwordProblem(next);
  const mismatch = repeat === next ? undefined : t('The two passwords differ.');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!current || problem || mismatch) return;
    setBusy(true); setError('');
    try { await changePassword(current, next); onDone?.(); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); setBusy(false); }
  };
  const fields = (first: string) => <>
    {error && <Alert tone="critical" title={t('Not saved')}>{error}</Alert>}
    <Input label={first} type="password" autoComplete="current-password" value={current} disabled={busy} error={submitted && !current ? t('Enter the password you signed in with.') : undefined} onChange={(event) => setCurrent(event.target.value)}/>
    <Input label={t('New password')} type="password" autoComplete="new-password" value={next} disabled={busy} hint={t('At least {0} characters.', MIN_PASSWORD_LENGTH)} error={submitted ? problem : undefined} onChange={(event) => setNext(event.target.value)}/>
    <Input label={t('Repeat the new password')} type="password" autoComplete="new-password" value={repeat} disabled={busy} error={submitted && !problem ? mismatch : undefined} onChange={(event) => setRepeat(event.target.value)}/>
  </>;
  return { submit, busy, fields };
}

/** Settings, Account: this person's own password. */
export function ChangePasswordDialog({ onClose, onSaved }: { onClose(): void; onSaved(): void }) {
  const { submit, busy, fields } = useChangePassword(onSaved);
  return <Dialog width={440} busy={busy} onClose={onClose} title={t('Change password')} description={t('Your other devices are signed out.')}
    footer={<>
      <Button variant="outline" onClick={onClose} disabled={busy}>{t('Cancel')}</Button>
      <Button type="submit" form="change-password" variant="commit" disabled={busy}>{busy ? t('Saving…') : t('Change password')}</Button>
    </>}>
    <form id="change-password" onSubmit={submit} noValidate className="flex flex-col gap-3.5">{fields(t('Current password'))}</form>
  </Dialog>;
}

/** Everything a person sees while their password is still the one a super admin gave them. */
export function FirstPassword() {
  const { user, logout } = useAuth();
  const { submit, busy, fields } = useChangePassword();
  return <main className="grid min-h-dvh place-items-center bg-page px-4 py-8">
    <form onSubmit={submit} noValidate className="flex w-full max-w-[400px] flex-col gap-4 rounded-lg border border-hairline bg-card p-6">
      <div>
        <h2 className="m-0 text-h2 text-ink">{t('Choose your own password')}</h2>
        <p className="m-0 mt-1 text-body text-muted">{t('{0} still has the first password, which someone else knows.', user?.email ?? '')}</p>
      </div>
      {fields(t('First password'))}
      <Button type="submit" variant="advance" size="lg" fullWidth disabled={busy}>{busy ? t('Saving…') : t('Save and continue')}</Button>
      <Button variant="ghost" fullWidth disabled={busy} onClick={logout}>{t('Sign out')}</Button>
    </form>
  </main>;
}
