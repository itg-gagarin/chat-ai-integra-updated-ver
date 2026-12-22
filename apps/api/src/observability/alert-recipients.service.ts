import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { knownAdmin } from '../auth/known-admin.sql';
import { DatabaseService } from '../database/database.service';
import { emailAddressList, storedAddressList } from '../mail/forward-recipients.service';
import { alertsEnabled } from './alert-rules';
import { errorText, logEvent } from './structured-log';

export const ALERT_RECIPIENTS_KEY = 'alert_recipients';

/** How long the alarm check trusts its last read before reading the row again. */
const REFRESH_MS = 60_000;

/**
 * What a SUPER_ADMIN may save: the same address rules as the forward copies (trimmed, lower-cased,
 * FORWARD_RECIPIENT_PATTERN, no duplicates, at most 20).
 */
export const AlertRecipientsSchema = z.object({ recipients: emailAddressList('alert') });

export interface AlertRecipientsSetting {
  recipients: string[];
  updated_at: string | null;
  updated_by_email: string | null;
  /** ALERTS_ENABLED, read-only: without it nobody on this list is emailed. */
  alerts_enabled: boolean;
}

/**
 * Who is emailed when an alarm fires or recovers (docs/OBSERVABILITY-PLAN.md §3.3a): a list kept in
 * Settings → Email sender, in app_settings, like the forward copies. ALERTS_ENABLED stays the
 * server's master switch; this list only says who, never whether.
 *
 * The alarm check runs every few minutes, so `list()` reads the row again once its copy is a minute
 * old: a change saved in Settings reaches the next check without a restart.
 */
@Injectable()
export class AlertRecipientsService {
  private readonly logger = new Logger(AlertRecipientsService.name);
  private cached: string[] = [];
  private loadedAt = 0;

  constructor(private readonly database: DatabaseService) {}

  /** The addresses to email now. A failed read keeps the last good list rather than emailing nobody. */
  async list(now = Date.now()): Promise<string[]> {
    if (now - this.loadedAt > REFRESH_MS) {
      try {
        this.cached = (await this.get()).recipients;
      } catch (error) {
        logEvent(this.logger, 'warn', 'alert_recipients_unavailable', { error: errorText(error) });
      }
      this.loadedAt = now;
    }
    return [...this.cached];
  }

  async get(): Promise<AlertRecipientsSetting> {
    const row = (await this.database.query<{ value: unknown; updated_at: Date | string; email: string | null }>(
      `SELECT s.value, s.updated_at, a.email
       FROM app_settings s
       LEFT JOIN admin_users a ON a.id = s.updated_by
       WHERE s.key = $1`,
      [ALERT_RECIPIENTS_KEY],
    )).rows[0];
    return {
      recipients: storedAddressList((row?.value as { recipients?: unknown } | undefined)?.recipients),
      updated_at: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
      updated_by_email: row?.email ?? null,
      alerts_enabled: alertsEnabled(),
    };
  }

  /** `value` has been through AlertRecipientsSchema. */
  async save(value: { recipients: string[] }, actorId: string | null): Promise<AlertRecipientsSetting> {
    const recipients = storedAddressList(value.recipients);
    await this.database.query(
      `INSERT INTO app_settings(key, value, updated_by) VALUES ($1, $2, ${knownAdmin('$3')})
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [ALERT_RECIPIENTS_KEY, JSON.stringify({ recipients }), actorId],
    );
    this.cached = recipients;
    this.loadedAt = Date.now();
    // How many, never who: the log is not the place for a list of addresses.
    logEvent(this.logger, 'info', 'alert_recipients_changed', { recipients: recipients.length });
    return this.get();
  }
}
