import { Injectable, Logger } from '@nestjs/common';
import { knownAdmin } from '../auth/known-admin.sql';
import { DatabaseService } from '../database/database.service';

export const TESTING_MODE_KEY = 'testing_mode';

export interface TestingNumber {
  /** As the person typed it, so the dashboard shows back what they entered. */
  wa_number: string;
  /** Free text: whose phone this is. Helps when the list outlives the memory of why. */
  note: string;
}

export interface TestingMode {
  enabled: boolean;
  numbers: TestingNumber[];
  updated_at: string | null;
  updated_by_email: string | null;
}

export interface TestingModeDecision {
  allowed: boolean;
  /** Only set when a message is refused, for the log and the webhook record. */
  reason?: 'not_in_testing_allowlist';
}

const EMPTY: TestingMode = { enabled: false, numbers: [], updated_at: null, updated_by_email: null };

/**
 * While testing mode is on, only the numbers on the list are processed at all.
 *
 * This exists for one situation: trying the assistant on a live WhatsApp number that real
 * customers also write to. Without it, a test session answers strangers — and with this feature
 * the opposite failure becomes possible, so everything here is built to make "it is still on"
 * impossible to miss: the state is returned with every read, it is logged on every refusal, and
 * the dashboard shows a banner rather than a quiet checkbox.
 *
 * The check runs at intake, before a message is stored or queued. A refused message is recorded
 * as a webhook event and nothing else happens to it: no classification, no reply, no forward,
 * and no conversation. Turning testing mode off does not process it afterwards — it was never
 * taken in.
 */
@Injectable()
export class TestingModeService {
  private readonly logger = new Logger(TestingModeService.name);

  constructor(private readonly database: DatabaseService) {}

  async get(): Promise<TestingMode> {
    const row = (await this.database.query<{ value: unknown; updated_at: Date | string; email: string | null }>(
      `SELECT s.value, s.updated_at, a.email
       FROM app_settings s
       LEFT JOIN admin_users a ON a.id = s.updated_by
       WHERE s.key = $1`,
      [TESTING_MODE_KEY],
    )).rows[0];
    if (!row) return EMPTY;

    const value = (row.value ?? {}) as { enabled?: unknown; numbers?: unknown };
    return {
      enabled: value.enabled === true,
      numbers: Array.isArray(value.numbers) ? value.numbers.map(toNumber).filter((entry): entry is TestingNumber => entry !== null) : [],
      updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      updated_by_email: row.email ?? null,
    };
  }

  async save(input: { enabled: boolean; numbers: TestingNumber[] }, actorId: string | null): Promise<TestingMode> {
    // Deduplicated by the digits, not by the text: "0812 3456 7890" and "+62 812-3456-7890" are
    // one phone, and a list that holds both invites the belief that one of them is not covered.
    const seen = new Set<string>();
    const numbers = input.numbers
      .map((entry) => ({ wa_number: entry.wa_number.trim(), note: (entry.note ?? '').trim() }))
      .filter((entry) => entry.wa_number.length > 0)
      .filter((entry) => {
        const digits = normaliseWaNumber(entry.wa_number);
        if (!digits || seen.has(digits)) return false;
        seen.add(digits);
        return true;
      });

    const written = await this.database.query<{ updated_by: string | null }>(
      `INSERT INTO app_settings(key, value, updated_by) VALUES ($1, $2, ${knownAdmin('$3')})
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING updated_by`,
      [TESTING_MODE_KEY, JSON.stringify({ enabled: input.enabled, numbers }), actorId],
    );
    this.logger.warn(JSON.stringify({
      event: 'testing_mode_changed', enabled: input.enabled, numbers: numbers.length,
      // What was actually stored, not what was asked for: claiming an actor the row does not carry
      // would make the log disagree with the thing it exists to explain.
      actor: written.rows[0]?.updated_by ?? null,
    }));
    return this.get();
  }

  /**
   * Whether an inbound message may be processed.
   *
   * Off means everything is processed, which is the normal state. On means only the listed
   * numbers are, and — deliberately — an empty list processes nothing: someone who switches
   * testing mode on before adding their own number should find silence, not their customers
   * being answered by a half-configured test.
   */
  async allows(waNumber: string): Promise<TestingModeDecision> {
    const mode = await this.get();
    if (!mode.enabled) return { allowed: true };
    const digits = normaliseWaNumber(waNumber);
    const allowed = digits.length > 0 && mode.numbers.some((entry) => normaliseWaNumber(entry.wa_number) === digits);
    return allowed ? { allowed: true } : { allowed: false, reason: 'not_in_testing_allowlist' };
  }

  /**
   * Whether the number is on the testing-mode list, whether testing mode is on or not.
   *
   * The development guard for dashboard replies (2026-10-23) uses this rather than `allows`:
   * with testing mode off, `allows` lets every number through, and a development server must
   * still never write to a real customer through the production gateway.
   */
  async listed(waNumber: string): Promise<boolean> {
    const digits = normaliseWaNumber(waNumber);
    if (!digits) return false;
    const mode = await this.get();
    return mode.numbers.some((entry) => normaliseWaNumber(entry.wa_number) === digits);
  }
}

function toNumber(value: unknown): TestingNumber | null {
  if (!value || typeof value !== 'object') return null;
  const entry = value as { wa_number?: unknown; note?: unknown };
  if (typeof entry.wa_number !== 'string' || !entry.wa_number.trim()) return null;
  return { wa_number: entry.wa_number.trim(), note: typeof entry.note === 'string' ? entry.note.trim() : '' };
}

/**
 * One phone number, one string, whichever way it was typed.
 *
 * WhatsApp hands us `628123456789@s.whatsapp.net`; a person types `0812-3456-789` or
 * `+62 812 3456 789`. The leading zero is the Indonesian local form of the same number, so it
 * becomes 62 — without that, the tester adds their own number the way they always write it and
 * then watches their messages being ignored.
 */
export function normaliseWaNumber(value: string): string {
  const digits = (value ?? '').split('@')[0]!.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  return digits;
}
