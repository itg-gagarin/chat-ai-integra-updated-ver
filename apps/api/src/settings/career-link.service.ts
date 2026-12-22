import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { knownAdmin } from '../auth/known-admin.sql';
import { DatabaseService } from '../database/database.service';
import { CAREER_LINK, CAREER_LINK_PLACEHOLDER } from '../rules/rule-policy.schema';

export const CAREER_LINK_KEY = 'career_link';

/**
 * The link lives in Settings (2026-10-21), so changing it is not a policy edit and nobody has to
 * touch three languages; templates carry CAREER_LINK_PLACEHOLDER where it goes.
 */
export { CAREER_LINK_PLACEHOLDER };

/** Long enough for any real careers page, short enough to stay one line in WhatsApp. */
export const MAX_CAREER_LINK_LENGTH = 300;

/** How long a read is trusted before it is refreshed in the background. */
const REFRESH_MS = 60_000;

export interface CareerLinkSetting {
  url: string;
  /** True while nobody has set one, and the link shipped with the code is in use. */
  is_default: boolean;
  default_url: string;
  updated_at: string | null;
  updated_by_email: string | null;
}

/**
 * Puts the career link into a reply. Policies published before the placeholder existed carry the
 * old link written out, so that literal is replaced too: the link in Settings is the one that
 * goes out, whichever version of the wording is live.
 */
export function withCareerLink(text: string, url: string): string {
  return text.replaceAll(CAREER_LINK_PLACEHOLDER, url).replaceAll(CAREER_LINK, url);
}

/**
 * The link sent to everyone asking about a job.
 *
 * Read on every JOB reply, so the value is held in memory and refreshed in the background once a
 * minute: a reply never waits on the database for it, and a change saved here is live at once in
 * this process and within a minute in any other.
 */
@Injectable()
export class CareerLinkService implements OnModuleInit {
  private readonly logger = new Logger(CareerLinkService.name);
  private cached = CAREER_LINK;
  private loadedAt = 0;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly database: DatabaseService) {}

  async onModuleInit() {
    await this.refresh();
  }

  /** The link to use now. Never throws, and never blocks on the database. */
  current(): string {
    if (Date.now() - this.loadedAt > REFRESH_MS) void this.refresh();
    return this.cached;
  }

  async get(): Promise<CareerLinkSetting> {
    const row = (await this.database.query<{ value: unknown; updated_at: Date | string; email: string | null }>(
      `SELECT s.value, s.updated_at, a.email
       FROM app_settings s
       LEFT JOIN admin_users a ON a.id = s.updated_by
       WHERE s.key = $1`,
      [CAREER_LINK_KEY],
    )).rows[0];
    const url = this.storedUrl(row?.value);
    return {
      url: url ?? CAREER_LINK,
      is_default: !url,
      default_url: CAREER_LINK,
      updated_at: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
      updated_by_email: row?.email ?? null,
    };
  }

  async save(url: string, actorId: string | null): Promise<CareerLinkSetting> {
    const value = url.trim();
    await this.database.query(
      `INSERT INTO app_settings(key, value, updated_by) VALUES ($1, $2, ${knownAdmin('$3')})
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [CAREER_LINK_KEY, JSON.stringify({ url: value }), actorId],
    );
    this.cached = value;
    this.loadedAt = Date.now();
    this.logger.log(JSON.stringify({ event: 'career_link_changed', url: value }));
    return this.get();
  }

  private async refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        this.cached = (await this.get()).url;
      } catch (error) {
        // The last good link keeps going out; a JOB reply without one would be worse.
        this.logger.warn(`Career link unavailable; keeping ${this.cached}: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        this.loadedAt = Date.now();
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  private storedUrl(value: unknown): string | null {
    const url = (value as { url?: unknown } | null)?.url;
    return typeof url === 'string' && /^https:\/\/\S+$/.test(url.trim()) ? url.trim() : null;
  }
}
