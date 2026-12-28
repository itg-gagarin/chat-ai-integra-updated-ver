import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { Alert, Button, Input } from '../components';
import google from '../assets/google.svg';
import picture from '../assets/login.webp';
import { useAuth } from '../auth';
import { startGoogle, takeGoogleAnswer, useGoogleSignIn } from '../google-sign-in';
import { LanguageToggle } from '../language';
import { ThemeToggle } from '../theme';
import { isTouch } from '../lib';
import { t } from '../i18n/t.ts';
import { googleProblem } from './settings/sign-ins';

/** A name, the same in both languages. */
const COMPANY = 'PT Integra Group';

export function Login() {
  const { login, loginWithGoogle } = useAuth(); const navigate = useNavigate(); const location = useLocation();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [show, setShow] = useState(false); const [error, setError] = useState(''); const [loading, setLoading] = useState(false);
  const withGoogle = useGoogleSignIn();
  const asked = useRef(false);
  // Back from Google: the ticket works once, so it is taken once even when React runs this twice.
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    const answer = takeGoogleAnswer();
    if (!answer) return;
    if (!answer.ticket) { setError(googleProblem(answer.error, answer.email)); return; }
    setLoading(true);
    loginWithGoogle(answer.ticket, answer.nonce).then(() => navigate(answer.from, { replace: true }))
      .catch((reason: unknown) => { setError(reason instanceof Error ? reason.message : String(reason)); setLoading(false); });
  }, [loginWithGoogle, navigate]);
  const openGoogle = async () => {
    setLoading(true); setError('');
    try { await startGoogle((location.state as { from?: string } | null)?.from ?? '/'); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setLoading(false); }
  };
  const submit = async (event: FormEvent) => { event.preventDefault(); setLoading(true); setError(''); try { await login(email, password); navigate((location.state as { from?: string } | null)?.from ?? '/', { replace: true }); } catch (reason) { setError(reason instanceof Error ? reason.message : t('Sign-in failed')); } finally { setLoading(false); } };

  return <main className="relative grid min-h-dvh place-items-center bg-subtle max-md:items-start max-md:bg-card sm:px-8 md:py-16">
    <div className="absolute right-4 top-[calc(16px+env(safe-area-inset-top))] z-10 flex items-center gap-2 max-md:rounded-md max-md:bg-card max-md:p-0.5"><LanguageToggle/><ThemeToggle size={32}/></div>
    <div className="grid w-full overflow-hidden bg-card md:max-w-[940px] md:rounded-xl md:border md:border-hairline md:p-2 md:shadow-floating md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      {/* The picture is dark in both themes, so its words are always light; the fade keeps them readable over the dots. */}
      <div className="flex min-h-[240px] flex-col justify-between gap-8 overflow-hidden rounded-b-xl pt-[calc(20px+env(safe-area-inset-top))] md:rounded-lg bg-cover bg-center p-5 text-[var(--photo-ink)] md:min-h-[560px] md:p-8" style={{ backgroundImage: `var(--photo-fade), url(${picture})` }}>
        <span className="font-display text-[20px] font-bold leading-none tracking-[-0.02em]">ITG-Assistant</span>
        <div>
          <p className="m-0 text-small font-medium text-[var(--photo-accent)]">{COMPANY}</p>
          <p className="font-display m-0 mt-2 max-w-[380px] text-[20px] font-semibold leading-[1.25] tracking-[-0.02em] md:text-[26px]">{t('Centralized message pipeline from Integra’s communication channels.')}</p>
          <p className="m-0 mt-3 max-w-[380px] text-body text-[var(--photo-muted)]">{t('One system for all departments to receive correspondence from Integra’s official contacts.')}</p>
        </div>
      </div>
      <form onSubmit={submit} className="flex flex-col justify-center px-5 py-8 sm:px-10">
        <h1 className="m-0 text-h1 text-ink">{t('Sign in')}</h1>
        <p className="mb-0 mt-1 text-body text-muted">{t('Use your ITG-Assistant account.')}</p>
        {error && <Alert tone="critical" title={t('Could not sign in')} className="mt-4">{error}</Alert>}
        {withGoogle && <>
          <Button variant="outline" size="lg" fullWidth className="mt-6" disabled={loading} onClick={() => void openGoogle()}>
            <img src={google} alt="" width={16} height={16}/>{t('Sign in with Google')}
          </Button>
          <div className="mt-5 flex items-center gap-3 text-small text-muted before:h-px before:flex-1 before:bg-hairline after:h-px after:flex-1 after:bg-hairline">{t('or with a password')}</div>
        </>}
        <div className={withGoogle ? 'mt-4 flex flex-col gap-4' : 'mt-6 flex flex-col gap-4'}>
          <Input label="Email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus={!isTouch()}/>
          <Input label={t('Password')} type={show ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required
            suffix={<button type="button" onClick={() => setShow(!show)} aria-label={show ? t('Hide password') : t('Show password')} title={show ? t('Hide password') : t('Show password')}
              className="-mr-1.5 grid h-7 w-7 place-items-center rounded-xs text-muted transition-colors duration-fast hover:bg-subtle hover:text-ink focus-visible:shadow-focus focus-visible:outline-none">
              {show ? <EyeOff size={15} aria-hidden="true"/> : <Eye size={15} aria-hidden="true"/>}
            </button>}/>
        </div>
        <Button type="submit" variant="advance" size="lg" fullWidth className="mt-6" disabled={loading}>
          {loading ? t('Signing in…') : t('Sign in')}
        </Button>
        <p className="mb-0 mt-6 text-small text-muted">{t('No account, or it was disabled? Ask a super admin.')}</p>
      </form>
    </div>
  </main>;
}
