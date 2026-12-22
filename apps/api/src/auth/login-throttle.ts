import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

/**
 * A simple limit on failed sign-ins (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 5), kept in memory.
 *
 * Two counters, each over a sliding 15 minutes:
 * - per email, 10 failures: guessing one account's password;
 * - per client address, 50 failures: trying many accounts from one place. Higher, because when
 *   the API sits behind a reverse proxy every client shares the proxy's address.
 *
 * A successful sign-in clears that email's counter. The counters live in this process only, so a
 * restart forgets them and each API process counts on its own; that is enough to make guessing
 * slow, which is all this is for.
 */
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_EMAIL = 10;
export const MAX_FAILURES_PER_ADDRESS = 50;
/** Beyond this many tracked keys the oldest are dropped, so a flood of new emails cannot grow memory without bound. */
const MAX_KEYS = 10_000;

@Injectable()
export class LoginThrottle {
  private readonly failures = new Map<string, number[]>();

  /** The clock, replaceable in tests. Not a constructor parameter, which Nest would try to inject. */
  now: () => number = Date.now;

  /** Throws 429 when either counter is full. Called before the password is checked. */
  assertAllowed(email: string, address: string | undefined): void {
    const waits = [
      this.waitFor(`email:${email}`, MAX_FAILURES_PER_EMAIL),
      address ? this.waitFor(`address:${address}`, MAX_FAILURES_PER_ADDRESS) : 0,
    ];
    const wait = Math.max(...waits);
    if (wait > 0) {
      const minutes = Math.ceil(wait / 60_000);
      throw new HttpException(
        { statusCode: HttpStatus.TOO_MANY_REQUESTS, error: 'Too Many Requests', message: `Terlalu banyak percobaan login yang gagal. Coba lagi dalam ${minutes} menit.`, retry_after_seconds: Math.ceil(wait / 1000) },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  recordFailure(email: string, address: string | undefined): void {
    this.push(`email:${email}`);
    if (address) this.push(`address:${address}`);
  }

  recordSuccess(email: string): void {
    this.failures.delete(`email:${email}`);
  }

  /** Milliseconds until the key is under its limit again, or 0 when it already is. */
  private waitFor(key: string, limit: number): number {
    const recent = this.recent(key);
    if (recent.length < limit) return 0;
    return recent[recent.length - limit]! + LOGIN_WINDOW_MS - this.now();
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - LOGIN_WINDOW_MS;
    const kept = (this.failures.get(key) ?? []).filter((at) => at > cutoff);
    if (kept.length) this.failures.set(key, kept);
    else this.failures.delete(key);
    return kept;
  }

  private push(key: string): void {
    const list = this.recent(key);
    list.push(this.now());
    // Re-inserted so the Map's order is least recently failed first, which is what gets dropped.
    this.failures.delete(key);
    this.failures.set(key, list);
    while (this.failures.size > MAX_KEYS) this.failures.delete(this.failures.keys().next().value!);
  }
}
