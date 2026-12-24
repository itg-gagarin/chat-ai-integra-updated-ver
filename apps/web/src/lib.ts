import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';
import { t } from './i18n/t.ts';

/**
 * tailwind-merge has to be told about the INTEC theme names in tailwind.config.ts. Without this it
 * reads `text-body` or `text-small` as a text colour, and `cn('text-small', 'text-muted')` would
 * silently drop the font size.
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['display', 'h1', 'h2', 'h3', 'h4', 'body', 'small', 'label', 'caption', 'stat'] }],
      shadow: [{ shadow: ['menu', 'floating', 'focus', 'focus-input'] }],
      rounded: [{ rounded: ['xs', 'pill', 'control', 'card'] }],
    },
  },
});
export function cn(...inputs: ClassValue[]) { return twMerge(clsx(inputs)); }

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api/v1';
export function accessToken() { return localStorage.getItem('integra_access_token'); }
export function clearAccessToken() { localStorage.removeItem('integra_access_token'); localStorage.removeItem('integra_user'); }

/** A finger rather than a mouse: a phone or a tablet. */
export const isTouch = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

/**
 * Carries the response body alongside the message. A 400 from the rule-policy editor names the
 * exact fields that broke an invariant, and throwing only `message` would drop them on the floor.
 */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly body: unknown) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = accessToken();
  const response = await fetch(`${API}${path}`, { ...init, headers: { ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init?.headers } });
  const value = await response.json().catch(() => ({}));
  if (response.status === 401 && !path.startsWith('/auth/')) { clearAccessToken(); window.dispatchEvent(new Event('integra:unauthorized')); }
  if (!response.ok) {
    const message = (value as { message?: string | string[] }).message;
    throw new ApiError(Array.isArray(message) ? message.join(', ') : message ?? t('Request failed ({0})', response.status), response.status, value);
  }
  return value as T;
}

/**
 * Downloads a file the API generates, such as a conversation export. A plain link cannot carry
 * the bearer token, so the file is fetched, then handed to the browser to save under the name the
 * server chose.
 */
export async function download(path: string, fallbackName: string): Promise<string> {
  const token = accessToken();
  const response = await fetch(`${API}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (response.status === 401) { clearAccessToken(); window.dispatchEvent(new Event('integra:unauthorized')); }
  if (!response.ok) {
    const value = await response.json().catch(() => ({}));
    const message = (value as { message?: string | string[] }).message;
    throw new ApiError(Array.isArray(message) ? message.join(', ') : message ?? t('Request failed ({0})', response.status), response.status, value);
  }
  const name = /filename="?([^";]+)"?/i.exec(response.headers.get('Content-Disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoked on the next tick: some browsers start the download only after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return name;
}

export async function publicApi<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((value as { message?: string | string[] }).message instanceof Array ? (value as { message: string[] }).message.join(', ') : String((value as { message?: string }).message ?? t('Request failed ({0})', response.status)));
  return value as T;
}
