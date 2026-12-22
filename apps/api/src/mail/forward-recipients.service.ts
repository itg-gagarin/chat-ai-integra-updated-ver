import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { knownAdmin } from '../auth/known-admin.sql';
import { DatabaseService } from '../database/database.service';

export const FORWARD_RECIPIENTS_KEY = 'forward_recipients';

/** Per list. Every copy counts against the Google Workspace daily sending limit. */
export const MAX_FORWARD_RECIPIENTS = 20;

/**
 * An address as stored: already trimmed and lower-cased. The dashboard checks with the same
 * pattern, so the form and the server never disagree about what is valid.
 */
export const FORWARD_RECIPIENT_PATTERN = /^(?!\.)(?!.*\.\.)[a-z0-9_'+.-]*[a-z0-9_+-]@([a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/;

/** How long a read is trusted before it is refreshed in the background. */
const REFRESH_MS = 60_000;

export interface ForwardRecipients {
  cc: string[];
  bcc: string[];
}

export interface ForwardRecipientsSetting extends ForwardRecipients {
  updated_at: string | null;
  updated_by_email: string | null;
}

const unique = (list: string[]) => [...new Set(list)];

/**
 * A list of addresses as a SUPER_ADMIN may save it: each trimmed, lower-cased and matching
 * FORWARD_RECIPIENT_PATTERN, without duplicates, at most MAX_FORWARD_RECIPIENTS. `name` is how
 * the limit message names the list ("CC", "alert"). Shared with Settings → Alert recipients.
 */
export const emailAddressList = (name: string) => z.array(
  z.string().trim().toLowerCase()
    .refine((address) => address.length <= 254 && FORWARD_RECIPIENT_PATTERN.test(address), (address) => ({
      message: address ? `${address} is not a valid email address` : 'Enter an email address',
    })),
)
  .default([])
  .transform(unique)
  .refine((list) => list.length <= MAX_FORWARD_RECIPIENTS, {
    message: `Add at most ${MAX_FORWARD_RECIPIENTS} ${name} addresses`,
  });

/**
 * What a SUPER_ADMIN may save: two lists of addresses, each trimmed, lower-cased, without
 * duplicates and at most 20 long. An address goes in CC or in BCC, never both: whoever saved it
 * meant one or the other, and Gmail would deliver it twice.
 */
export const ForwardRecipientsSchema = z.object({
  cc: emailAddressList('CC'),
  bcc: emailAddressList('BCC'),
}).superRefine((value, context) => {
  const both = value.bcc.filter((address) => value.cc.includes(address));
  if (both.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['bcc'],
      message: `Already in CC: ${both.join(', ')}. An address can be in CC or BCC, not both.`,
    });
  }
});

/**
 * A stored list read defensively: only valid addresses, lower-cased, once each, at most
 * MAX_FORWARD_RECIPIENTS. Whatever is in the row, nothing invalid is ever sent to.
 */
export function storedAddressList(raw: unknown): string[] {
  return unique((Array.isArray(raw) ? raw : [])
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length <= 254 && FORWARD_RECIPIENT_PATTERN.test(entry)))
    .slice(0, MAX_FORWARD_RECIPIENTS);
}

/**
 * Who gets a copy of every email forward to a PIC (2026-10-23): one CC list and one BCC list,
 * the same for every category and desk, including follow-up relays, resent forwards and the
 * handover an intake sweeper sends. The test email from Settings carries neither.
 *
 * Read on every forward, so the value is held in memory and refreshed in the background once a
 * minute, like the career link: a forward never waits on the database for it, and a change saved
 * here is live at once in this process and within a minute in any other.
 */
@Injectable()
export class ForwardRecipientsService implements OnModuleInit {
  private readonly logger = new Logger(ForwardRecipientsService.name);
  private cached: ForwardRecipients = { cc: [], bcc: [] };
  private loadedAt = 0;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly database: DatabaseService) {}

  async onModuleInit() {
    await this.refresh();
  }

  /** The copies to add now. Never throws, and never blocks on the database. */
  current(): ForwardRecipients {
    if (Date.now() - this.loadedAt > REFRESH_MS) void this.refresh();
    return { cc: [...this.cached.cc], bcc: [...this.cached.bcc] };
  }

  async get(): Promise<ForwardRecipientsSetting> {
    const row = (await this.database.query<{ value: unknown; updated_at: Date | string; email: string | null }>(
      `SELECT s.value, s.updated_at, a.email
       FROM app_settings s
       LEFT JOIN admin_users a ON a.id = s.updated_by
       WHERE s.key = $1`,
      [FORWARD_RECIPIENTS_KEY],
    )).rows[0];
    return {
      ...this.stored(row?.value),
      updated_at: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
      updated_by_email: row?.email ?? null,
    };
  }

  /** `value` has been through ForwardRecipientsSchema. */
  async save(value: ForwardRecipients, actorId: string | null): Promise<ForwardRecipientsSetting> {
    const next = this.stored(value);
    await this.database.query(
      `INSERT INTO app_settings(key, value, updated_by) VALUES ($1, $2, ${knownAdmin('$3')})
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [FORWARD_RECIPIENTS_KEY, JSON.stringify(next), actorId],
    );
    this.cached = next;
    this.loadedAt = Date.now();
    this.logger.log(JSON.stringify({ event: 'forward_recipients_changed', cc: next.cc.length, bcc: next.bcc.length }));
    return this.get();
  }

  private async refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        const { cc, bcc } = await this.get();
        this.cached = { cc, bcc };
      } catch (error) {
        // The last good lists keep going out; dropping the copies because of a blip would be silent.
        this.logger.warn(`Forward recipients unavailable; keeping the last ones: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        this.loadedAt = Date.now();
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  /**
   * Whatever is in the row, read defensively: only valid addresses, lower-cased, once each, at
   * most 20 per list, and never the same address in both lists (CC wins).
   */
  private stored(value: unknown): ForwardRecipients {
    const stored = (value ?? {}) as { cc?: unknown; bcc?: unknown };
    const cc = storedAddressList(stored.cc);
    return { cc, bcc: storedAddressList(stored.bcc).filter((address) => !cc.includes(address)) };
  }
}
