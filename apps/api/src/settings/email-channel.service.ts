import { Injectable, Logger } from '@nestjs/common';
import { knownAdmin } from '../auth/known-admin.sql';
import { DatabaseService } from '../database/database.service';
import {
  MAX_AUTO_REPLIES_PER_SENDER, MAX_AUTO_REPLIES_PER_THREAD, emailPermission, parseEmailSetting,
  type EmailChannelSetting, type EmailPermission,
} from '../email/email-policy';
import { logEvent } from '../observability/structured-log';
import { TestingModeService } from './testing-mode.service';

export const EMAIL_CHANNEL_KEY = 'email_channel';
/** Where the reader is in the mailbox: {email, history_id, synced_at, checked_at, error, failing}. */
export const EMAIL_POSITION_KEY = 'email_channel_position';

export interface SavedEmailChannel extends EmailChannelSetting { updated_at: string | null; updated_by_email: string | null }

/**
 * Whether the email channel reads and what it may send. Read fresh for every message: switching it
 * off must stop the next send, not the one after a cache expires.
 */
@Injectable()
export class EmailChannelService {
  private readonly logger = new Logger(EmailChannelService.name);

  constructor(private readonly database: DatabaseService, private readonly testing: TestingModeService) {}

  async get(): Promise<SavedEmailChannel> {
    const row = (await this.database.query<{ value: unknown; updated_at: Date | string; email: string | null }>(
      `SELECT s.value, s.updated_at, a.email FROM app_settings s LEFT JOIN admin_users a ON a.id = s.updated_by WHERE s.key = $1`,
      [EMAIL_CHANNEL_KEY],
    )).rows[0];
    return {
      ...parseEmailSetting(row?.value),
      updated_at: row?.updated_at ? new Date(row.updated_at).toISOString() : null, updated_by_email: row?.email ?? null,
    };
  }

  async save(input: EmailChannelSetting, actorId: string | null): Promise<SavedEmailChannel> {
    const before = await this.get();
    await this.database.query(
      `INSERT INTO app_settings(key, value, updated_by) VALUES ($1, $2, ${knownAdmin('$3')})
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [EMAIL_CHANNEL_KEY, JSON.stringify(parseEmailSetting(input)), actorId],
    );
    // Reading starts from the moment it is switched on: mail that came while it was off is not
    // taken in, and above all not answered weeks late.
    if (before.mode === 'off' || input.mode === 'off') await this.forgetPosition();
    logEvent(this.logger, 'warn', 'email_channel_changed', { from: before.mode, mode: input.mode, categories: input.categories, actor: actorId });
    return this.get();
  }

  async forgetPosition(): Promise<void> {
    await this.database.query('DELETE FROM app_settings WHERE key = $1', [EMAIL_POSITION_KEY]);
  }

  /** Whether anything at all may be sent by email right now, whatever the category. */
  async sends(): Promise<boolean> {
    return (await this.get()).mode === 'live' && !(await this.testing.get()).enabled;
  }

  async permission(category: string, conversationId: string): Promise<EmailPermission> {
    const setting = await this.get();
    const level = setting.categories[category];
    return emailPermission({
      mode: setting.mode, testing: (await this.testing.get()).enabled, level,
      reply_limit_reached: setting.mode === 'live' && level === 'reply' && await this.replyLimitReached(conversationId),
    });
  }

  /** Automatic answers in the last 24 hours, in this thread and to this sender in any thread. */
  private async replyLimitReached(conversationId: string): Promise<boolean> {
    const row = (await this.database.query<{ in_thread: number; to_sender: number }>(
      `SELECT count(*) FILTER (WHERE c.external_session_id = here.external_session_id)::int AS in_thread,
              count(*) FILTER (WHERE c.contact_id = here.contact_id)::int AS to_sender
       FROM conversations here
       JOIN conversations c ON c.channel = 'email' AND (c.external_session_id = here.external_session_id OR c.contact_id = here.contact_id)
       JOIN conversation_messages m ON m.conversation_id = c.id AND m.direction = 'OUTBOUND' AND m.created_at > now() - interval '24 hours'
       JOIN delivery_attempts da ON da.message_id = m.id AND da.kind = 'AUTO_REPLY' AND da.status <> 'FAILED'
       WHERE here.id = $1`,
      [conversationId],
    )).rows[0];
    return Number(row?.in_thread ?? 0) >= MAX_AUTO_REPLIES_PER_THREAD || Number(row?.to_sender ?? 0) >= MAX_AUTO_REPLIES_PER_SENDER;
  }
}
