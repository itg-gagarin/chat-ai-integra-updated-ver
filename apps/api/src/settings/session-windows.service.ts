import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { knownAdmin } from '../auth/known-admin.sql';
import { DatabaseService } from '../database/database.service';
import { errorText, logEvent } from '../observability/structured-log';
import { defaultWindows, sessionWindows, useSavedWindows, type SessionWindows } from './session-windows';

export const SESSION_WINDOWS_KEY = 'session_windows';

export interface SessionWindowsSetting extends SessionWindows {
  defaults: SessionWindows;
  updated_at: string | null;
  updated_by_email: string | null;
}

/** Reads and writes the conversation windows. The rules read them through sessionWindows(). */
@Injectable()
export class SessionWindowsService implements OnModuleInit {
  private readonly logger = new Logger(SessionWindowsService.name);

  constructor(private readonly database: DatabaseService) {}

  async onModuleInit() { await this.refresh(); }

  /** Never throws: a window that cannot be read keeps its last value, and the message goes on. */
  async refresh(): Promise<void> {
    try {
      const row = (await this.database.query<{ value: unknown }>('SELECT value FROM app_settings WHERE key = $1', [SESSION_WINDOWS_KEY])).rows[0];
      useSavedWindows(row?.value);
    } catch (error) {
      logEvent(this.logger, 'warn', 'session_windows_unavailable', { error: errorText(error) });
    }
  }

  async get(): Promise<SessionWindowsSetting> {
    const row = (await this.database.query<{ value: unknown; updated_at: Date | string; email: string | null }>(
      `SELECT s.value, s.updated_at, a.email FROM app_settings s
       LEFT JOIN admin_users a ON a.id = s.updated_by WHERE s.key = $1`,
      [SESSION_WINDOWS_KEY],
    )).rows[0];
    useSavedWindows(row?.value);
    return {
      ...sessionWindows(), defaults: defaultWindows(),
      updated_at: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
      updated_by_email: row?.email ?? null,
    };
  }

  async save(input: SessionWindows, actorId: string | null): Promise<SessionWindowsSetting> {
    const written = await this.database.query<{ updated_by: string | null }>(
      `INSERT INTO app_settings(key, value, updated_by) VALUES ($1, $2, ${knownAdmin('$3')})
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING updated_by`,
      [SESSION_WINDOWS_KEY, JSON.stringify(input), actorId],
    );
    logEvent(this.logger, 'warn', 'session_windows_changed', { ...input, actor: written.rows[0]?.updated_by ?? null });
    return this.get();
  }
}
