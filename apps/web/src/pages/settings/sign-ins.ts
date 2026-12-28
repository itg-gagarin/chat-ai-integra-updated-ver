import { t } from '../../i18n/t.ts';

export interface SignIn { id: string; email: string; display_name: string | null; method: 'password' | 'google'; outcome: string; address: string | null; device: string | null; created_at: string }

const OUTCOME: Record<string, string> = {
  ok: t('Signed in'), wrong_password: t('Wrong password'), not_listed: t('Not on the user list'), disabled: t('Disabled account'), not_verified: t('Email not verified by Google'),
};
export const signInOutcome = (outcome: string) => OUTCOME[outcome] ?? outcome;

/** "Chrome, Windows" out of a browser's own description. Order matters: Edge and Chrome both also say Safari. */
export function deviceName(agent: string | null): string {
  if (!agent) return '—';
  const pick = (names: ReadonlyArray<readonly [RegExp, string]>) => names.find(([pattern]) => pattern.test(agent))?.[1];
  const browser = pick([[/Edg/, 'Edge'], [/OPR|Opera/, 'Opera'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]);
  const system = pick([[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS/, 'Mac'], [/Linux/, 'Linux']]);
  return [browser, system].filter(Boolean).join(', ') || t('Unknown device');
}

/** Why Google sign-in did not go through, for the login page. */
export function googleProblem(error: string, email: string): string {
  if (error === 'cancelled') return t('Google sign-in was cancelled.');
  if (error === 'not_listed') return t('{0} has no active account here. Ask a super admin to add it.', email);
  if (error === 'not_verified') return t('Google cannot confirm that {0} is yours. Sign in with your password.', email);
  if (error === 'expired') return t('That took too long. Try again.');
  return t('Google did not answer as expected. Try again.');
}

/** The network address, unless it is the server's own: then a proxy in between hid the real one (TRUST_PROXY). */
export function senderAddress(address: string | null): string | null {
  const plain = address?.replace(/^::ffff:/, '') ?? null;
  return !plain || plain === '::1' || plain.startsWith('127.') ? null : plain;
}
