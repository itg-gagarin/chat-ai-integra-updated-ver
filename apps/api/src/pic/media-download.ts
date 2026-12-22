/**
 * Fetching a customer's file for the PIC's forward email, and deciding which media links may be
 * fetched or shown at all (INBOUND-MEDIA-PLAN §2.2).
 *
 * A media URL arrives inside a webhook, so it is not trusted: only https links on an allowlisted
 * host are fetched, every redirect is checked against the same list, and DEVICE_TOKEN is sent only
 * to the device gateway that issued it. The public gateway's links (chat.api.co.id) are fetched
 * without any credential.
 */

/** The public gateway serves inbound media from here, as plain public links. */
export const DEFAULT_MEDIA_HOSTS = ['chat.api.co.id'] as const;
const MAX_REDIRECTS = 3;

type Env = Record<string, string | undefined>;

/** The host of a URL or of a bare host name, lower-cased; null when there is none. */
function hostOf(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const host = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`).hostname.toLowerCase();
    return host.replace(/\.$/, '') || null;
  } catch {
    return null;
  }
}

/**
 * Hosts media may be fetched from. MEDIA_URL_ALLOWED_HOSTS (comma-separated) replaces the default
 * when it is set; the default is the public gateway plus the hosts of WA_GATEWAY_BASE_URL and
 * FORWARD_WA_URL, the two gateways this service is already configured to trust.
 */
export function mediaAllowedHosts(env: Env = process.env): Set<string> {
  const configured = (env.MEDIA_URL_ALLOWED_HOSTS ?? '').split(',').map(hostOf).filter((host): host is string => Boolean(host));
  if (configured.length) return new Set(configured);
  return new Set([...DEFAULT_MEDIA_HOSTS, hostOf(env.WA_GATEWAY_BASE_URL), hostOf(env.FORWARD_WA_URL)]
    .filter((host): host is string => Boolean(host)));
}

/**
 * Hosts DEVICE_TOKEN is sent to: the device gateway at FORWARD_WA_URL, which is what issued it,
 * and nothing else. Not WA_GATEWAY_BASE_URL (that gateway authenticates with its own service
 * token, and its media links are public), and never a default public host.
 */
export function deviceTokenHosts(env: Env = process.env): Set<string> {
  const host = hostOf(env.FORWARD_WA_URL);
  return new Set(host && !(DEFAULT_MEDIA_HOSTS as readonly string[]).includes(host) ? [host] : []);
}

function allowedUrl(value: string, allowed: Set<string>): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && allowed.has(url.hostname.toLowerCase().replace(/\.$/, '')) ? url : null;
  } catch {
    return null;
  }
}

/**
 * The link the dashboard may offer as "Open file": https, on the allowlist, and not one that only
 * opens with DEVICE_TOKEN (a browser has no token, so that link would only ever fail).
 */
export function openableMediaUrl(value: unknown, env: Env = process.env): string | null {
  if (typeof value !== 'string') return null;
  const url = allowedUrl(value.trim(), mediaAllowedHosts(env));
  if (!url || deviceTokenHosts(env).has(url.hostname.toLowerCase())) return null;
  return url.href;
}

/** Only the host, for logs: the path and query of a media link may carry a credential. */
export function mediaHost(value: string): string {
  try {
    return new URL(value).hostname || 'invalid-url';
  } catch {
    return 'invalid-url';
  }
}

export type MediaDownload =
  | { ok: true; content: Buffer; contentType: string | null }
  | { ok: false; reason: 'not_allowed' | 'too_large' | 'failed'; detail: string };

export interface MediaDownloadOptions {
  limit: number;
  timeoutMs: number;
  env?: Env;
}

/**
 * Downloads one media file, never more than `limit` bytes and never from a host off the list.
 * Redirects are followed by hand, at most three, each one re-checked against the allowlist and
 * given the token only if its own host is the device gateway. Never throws.
 */
export async function downloadMedia(source: string, options: MediaDownloadOptions): Promise<MediaDownload> {
  const env = options.env ?? process.env;
  const allowed = mediaAllowedHosts(env);
  const tokenHosts = deviceTokenHosts(env);
  const token = env.DEVICE_TOKEN?.trim();
  const signal = AbortSignal.timeout(options.timeoutMs);

  let current = source;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const url = allowedUrl(current, allowed);
      if (!url) {
        return { ok: false, reason: 'not_allowed', detail: `${hop ? 'redirect to ' : ''}host ${mediaHost(current)} is not an allowed https media host` };
      }
      const response = await fetch(url.href, {
        headers: token && tokenHosts.has(url.hostname.toLowerCase()) ? { Authorization: `Bearer ${token}` } : {},
        redirect: 'manual',
        signal,
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => undefined);
        if (!location) return { ok: false, reason: 'failed', detail: `media download returned ${response.status} without a location` };
        current = new URL(location, url).href;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, reason: 'failed', detail: `media download returned ${response.status}` };
      }
      if (Number(response.headers.get('content-length')) > options.limit) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, reason: 'too_large', detail: 'declared size is over the limit' };
      }
      const content = await readCapped(response, options.limit);
      if (!content) return { ok: false, reason: 'too_large', detail: 'body is over the limit' };
      return { ok: true, content, contentType: response.headers.get('content-type')?.split(';')[0]?.trim() || null };
    }
    return { ok: false, reason: 'failed', detail: `more than ${MAX_REDIRECTS} redirects` };
  } catch (error) {
    return { ok: false, reason: 'failed', detail: error instanceof Error ? error.message : String(error) };
  }
}

/** The body, or null as soon as it passes `limit` — a missing content-length must not mean "no limit". */
async function readCapped(response: Response, limit: number): Promise<Buffer | null> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}
