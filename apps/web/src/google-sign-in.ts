import { useQuery } from '@tanstack/react-query';
import { api } from './lib';

const NONCE = 'integra_google_nonce';
const FROM = 'integra_google_from';

/** Whether this server can sign people in with Google at all. */
export function useGoogleSignIn(): boolean {
  return useQuery({ queryKey: ['auth-options'], queryFn: () => api<{ data: { google: boolean } }>('/auth/options'), staleTime: 10 * 60_000 }).data?.data.google ?? false;
}

/** Leaves for Google. The nonce stays in this tab: only the browser that started can collect the session. */
export async function startGoogle(from: string): Promise<void> {
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const { data } = await api<{ data: { url: string } }>('/auth/google/start', { method: 'POST', body: JSON.stringify({ nonce }) });
  sessionStorage.setItem(NONCE, nonce);
  sessionStorage.setItem(FROM, from);
  window.location.assign(data.url);
}

export interface GoogleAnswer { ticket: string; error: string; email: string; nonce: string; from: string }

/** What the server left behind the '#' after Google, read once and taken out of the address bar. */
export function takeGoogleAnswer(): GoogleAnswer | null {
  const params = new URLSearchParams(window.location.hash.slice(1));
  if (!params.has('google')) return null;
  window.history.replaceState(window.history.state, '', window.location.pathname);
  const answer = { ticket: params.get('google') ?? '', error: params.get('error') ?? '', email: params.get('email') ?? '', nonce: sessionStorage.getItem(NONCE) ?? '', from: sessionStorage.getItem(FROM) ?? '/' };
  sessionStorage.removeItem(NONCE);
  sessionStorage.removeItem(FROM);
  return answer;
}
