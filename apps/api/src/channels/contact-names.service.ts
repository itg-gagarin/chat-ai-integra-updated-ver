import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { errorText, logEvent } from '../observability/structured-log';

const PER_RUN = 40;
const LANES = 5;
const TIMEOUT_MS = 5_000;
const LONGEST_NAME = 120;
/** The key may not read customers: asking again every minute would not change that. */
const REFUSED_FOR_MS = 60 * 60_000;

/** The gateway cannot answer now; the contacts wait for the next run. */
class GatewayUnavailable extends Error {}

/**
 * Names of WhatsApp customers (2026-12-24). The gateway's webhook carries only the number, but its
 * customer list has the name of the WhatsApp profile: GET /public/customers/{number}, documented at
 * docs.api.co.id/chat-api/customers, with the key messages are sent with. Read only, and never over a
 * name that is already there.
 */
@Injectable()
export class ContactNamesService {
  private readonly logger = new Logger(ContactNamesService.name);
  private refusedUntil = 0;

  constructor(private readonly database: DatabaseService) {}

  /** Right after a first message, so the PIC's email can carry the name. Never holds the message up. */
  async lookup(contactId: string, number: string): Promise<void> {
    if (!this.ready()) return;
    try { await this.fill(contactId, number); } catch (error) {
      logEvent(this.logger, 'warn', 'contact_name_unavailable', { error: errorText(error) });
    }
  }

  /** Contacts still without a name, newest first; one the gateway has no name for is asked again after a day. */
  async run(): Promise<{ named: number; without: number }> {
    const result = { named: 0, without: 0 };
    if (!this.ready()) return result;
    const due = (await this.database.query<{ id: string; external_id: string }>(
      `SELECT id, external_id FROM contacts
       WHERE channel = 'whatsapp' AND COALESCE(trim(display_name), '') = '' AND external_id ~ '^\\+?[0-9]{6,20}$'
         AND (name_checked_at IS NULL OR name_checked_at < now() - interval '1 day')
       ORDER BY updated_at DESC LIMIT ${PER_RUN}`)).rows;
    let stopped: unknown;
    const lane = async () => {
      for (let next = due.shift(); next && !stopped; next = due.shift()) {
        try {
          if (await this.fill(next.id, next.external_id)) result.named += 1; else result.without += 1;
        } catch (error) { stopped = error; }
      }
    };
    await Promise.all(Array.from({ length: LANES }, lane));
    if (stopped) logEvent(this.logger, 'warn', 'contact_names_stopped', { ...result, error: errorText(stopped) });
    else if (result.named) logEvent(this.logger, 'info', 'contact_names_filled', result);
    return result;
  }

  private ready(): boolean {
    return Boolean(process.env.WA_GATEWAY_BASE_URL && process.env.WA_GATEWAY_SERVICE_TOKEN) && Date.now() >= this.refusedUntil;
  }

  private async fill(contactId: string, number: string): Promise<boolean> {
    const name = await this.ask(number.replace(/\D/g, ''));
    await this.database.query(
      `UPDATE contacts SET name_checked_at = now(),
         display_name = CASE WHEN COALESCE(trim(display_name), '') = '' THEN $2 ELSE display_name END
       WHERE id = $1`, [contactId, name]);
    return name !== null;
  }

  private async ask(number: string): Promise<string | null> {
    const base = process.env.WA_GATEWAY_BASE_URL!.replace(/\/$/, '');
    const response = await fetch(`${base}/public/customers/${number}`, {
      headers: { Authorization: `Bearer ${process.env.WA_GATEWAY_SERVICE_TOKEN}` },
      redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 404) return null;
    if (response.status === 401 || response.status === 403) this.refusedUntil = Date.now() + REFUSED_FOR_MS;
    if (!response.ok) throw new GatewayUnavailable(`The gateway answered ${response.status} to a customer lookup`);
    const body = await response.json().catch(() => null) as { data?: { name?: unknown } } | null;
    return customerName(body?.data?.name);
  }
}

/** A name worth showing: one line, and not just the number again. */
export function customerName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, LONGEST_NAME).trim();
  return /[^\d\s+()~.-]/.test(name) ? name : null;
}
