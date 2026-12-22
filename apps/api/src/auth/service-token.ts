import { timingSafeEqual } from 'node:crypto';

/**
 * Whether a request carries the worker's `x-service-token`.
 *
 * Compared in constant time, so the response time does not reveal how much of a guess matched.
 * An unset or empty AI_SERVICE_TOKEN matches nothing: without it the service principal does not
 * exist, rather than existing with an empty password.
 */
export function hasServiceToken(headers: Record<string, string | string[] | undefined>): boolean {
  const expected = process.env.AI_SERVICE_TOKEN;
  const presented = headers['x-service-token'];
  if (!expected || typeof presented !== 'string' || !presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
