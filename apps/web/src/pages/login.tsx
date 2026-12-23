import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import { Alert, Button, Input } from '../components';
import { useAuth } from '../auth';
import { LanguageToggle } from '../language';
import { ThemeToggle } from '../theme';
import { t } from '../i18n/t.ts';

export function Login() {
  const { login } = useAuth(); const navigate = useNavigate(); const location = useLocation();
  const [email, setEmail] = useState('admin@integra.local'); const [password, setPassword] = useState(''); const [show, setShow] = useState(false); const [error, setError] = useState(''); const [loading, setLoading] = useState(false);
  const submit = async (event: FormEvent) => { event.preventDefault(); setLoading(true); setError(''); try { await login(email, password); navigate((location.state as { from?: string } | null)?.from ?? '/', { replace: true }); } catch (reason) { setError(reason instanceof Error ? reason.message : t('Sign-in failed')); } finally { setLoading(false); } };

  return <main className="relative grid min-h-screen place-items-center bg-page px-4 py-10">
    <div className="absolute right-4 top-4 flex items-center gap-2"><LanguageToggle/><ThemeToggle size={32}/></div>
    <div className="w-full max-w-[400px]">
      <div className="mb-6 flex items-center justify-center gap-2">
        <span className="font-display text-[20px] font-bold leading-none tracking-[-0.02em] text-ink">AI ITG</span>
        <span className="text-[13px] font-medium leading-none text-muted">WA Assistant</span>
      </div>
      <form onSubmit={submit} className="rounded-lg border border-hairline bg-card p-6 sm:p-8">
        <h1 className="m-0 text-h2 text-ink">{t('Sign in')}</h1>
        <p className="mb-0 mt-1 text-body text-muted">{t('Use the admin account configured for this workspace.')}</p>
        <div className="mt-6 flex flex-col gap-4">
          <Input label="Email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus/>
          <Input label={t('Password')} type={show ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required
            suffix={<button type="button" onClick={() => setShow(!show)} aria-label={show ? t('Hide password') : t('Show password')} title={show ? t('Hide password') : t('Show password')}
              className="-mr-1.5 grid h-7 w-7 place-items-center rounded-xs text-muted transition-colors duration-fast hover:bg-subtle hover:text-ink focus-visible:shadow-focus focus-visible:outline-none">
              {show ? <EyeOff size={15} aria-hidden="true"/> : <Eye size={15} aria-hidden="true"/>}
            </button>}/>
        </div>
        {error && <Alert tone="critical" title={t('Could not sign in')} className="mt-4">{error}</Alert>}
        <Button type="submit" variant="advance" size="lg" fullWidth iconRight={loading ? undefined : ArrowRight} className="mt-6" disabled={loading}>
          {loading ? t('Signing in…') : t('Sign in')}
        </Button>
        <p className="mb-0 mt-6 border-t border-hairline pt-4 text-center text-caption text-muted">{t('Sign-ins are logged for security and audit. Ask a super admin if your account has been disabled.')}</p>
      </form>
    </div>
  </main>;
}
