/**
 * Every lookup at the WhatsApp gateway goes through here (2026-12-30). The gateway counts requests
 * per minute and answers 429 above its limit, and the replies to customers are sent through the same
 * key: so the lookups together stay far below the limit, and all of them stop as soon as it is near.
 * One API process, so the count is kept in memory.
 */
export type ReadKind = 'live' | 'import' | 'names' | 'check';

/** Lookups a minute. `check` is one for each customer message, right before the answer to it. */
export const READS_A_MINUTE: Record<ReadKind, number> = { live: 12, import: 10, names: 6, check: Infinity };
const MINUTE_MS = 60_000;
const LONGEST_PAUSE_MS = 60 * MINUTE_MS;
const LONGEST_GUESS_MS = 15 * MINUTE_MS;
/** Requests to leave for the replies. */
const RESERVE = 5;

/** Not now: nothing is wrong, the caller goes on next time. */
export class GatewayBusy extends Error {}

const taken: Record<ReadKind, number[]> = { live: [], import: [], names: [], check: [] };
let pausedUntil = 0;
let refusals = 0;

export function resetGatewayReads(): void {
  for (const kind of Object.keys(taken) as ReadKind[]) taken[kind] = [];
  pausedUntil = 0;
  refusals = 0;
}

/** The gateway said 429, to a lookup or to a reply: no lookups for as long as it asks, or longer each time. */
export function pauseGatewayReads(retryAfter?: string | null): void {
  const now = Date.now();
  if (now >= pausedUntil) refusals += 1;
  const asked = Number(retryAfter) * 1000;
  const wait = Number.isFinite(asked) && asked > 0 ? Math.min(asked, LONGEST_PAUSE_MS) : Math.min(MINUTE_MS * 2 ** (refusals - 1), LONGEST_GUESS_MS);
  pausedUntil = Math.max(pausedUntil, now + wait);
}

/** `more`: a further page of something already begun, which must not be left half read. */
export async function readGateway(kind: ReadKind, path: string, timeout: number, more = false): Promise<Response> {
  const now = Date.now();
  if (now < pausedUntil) throw new GatewayBusy('WhatsApp asked for a pause');
  taken[kind] = taken[kind].filter((at) => at > now - MINUTE_MS);
  if (!more && taken[kind].length >= READS_A_MINUTE[kind]) throw new GatewayBusy('Enough lookups for this minute');
  taken[kind].push(now);
  const response = await fetch(`${process.env.WA_GATEWAY_BASE_URL!.replace(/\/$/, '')}${path}`, {
    headers: { Authorization: `Bearer ${process.env.WA_GATEWAY_SERVICE_TOKEN}` }, redirect: 'error', signal: AbortSignal.timeout(timeout),
  });
  if (response.status === 429) {
    pauseGatewayReads(response.headers?.get('retry-after'));
    throw new GatewayBusy('The gateway answered 429');
  }
  if (response.ok) refusals = 0;
  const left = response.headers?.get('x-ratelimit-remaining');
  if (left && Number(left) <= RESERVE) pausedUntil = Math.max(pausedUntil, Date.now() + MINUTE_MS);
  return response;
}
