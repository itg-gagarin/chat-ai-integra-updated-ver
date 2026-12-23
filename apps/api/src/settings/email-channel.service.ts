import { createHash } from 'node:crypto';
import { ConflictException, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { knownAdmin } from '../auth/known-admin.sql';
import { DatabaseService } from '../database/database.service';
import { emailPermission, parseEmailSetting, replyStop, type EmailChannelSetting, type EmailPermission, type ThreadReplies } from '../email/email-policy';
import { emailRules, emailTeam, useEmailRules, workingTeam, type EmailRules, type EmailTeam } from '../email/email-rules';
import { errorText, logEvent } from '../observability/structured-log';
import { TestingModeService } from './testing-mode.service';

export const EMAIL_CHANNEL_KEY = 'email_channel';
/** What is asked, how often, who is copied in: see email-rules.ts. */
export const EMAIL_RULES_KEY = 'email_rules';
/** Where the reader is in the mailbox: {email, history_id, synced_at, checked_at, error, failing}. */
export const EMAIL_POSITION_KEY = 'email_channel_position';

export interface SavedEmailChannel extends EmailChannelSetting { updated_at: string | null; updated_by_email: string | null }
export interface SavedEmailRules { rules: EmailRules; updated_at: string | null; updated_by_email: string | null }

/**
 * Whether the email channel reads and what it may send. Read fresh for every message: switching it
 * off must stop the next send, not the one after a cache expires.
 */
@Injectable()
export class EmailChannelService implements OnModuleInit {
  private readonly logger = new Logger(EmailChannelService.name);
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly database: DatabaseService, private readonly testing: TestingModeService) {}

  async onModuleInit() { await this.refreshRules(); }

  async get(): Promise<SavedEmailChannel> {
    const { value, ...saved } = await this.read(EMAIL_CHANNEL_KEY);
    return { ...parseEmailSetting(value), ...saved };
  }

  /** Reads the rules into emailRules(). Never throws: unreadable rules keep their last value, and the mail goes on. */
  async refreshRules(): Promise<void> {
    try { await this.rules(); } catch (error) { logEvent(this.logger, 'warn', 'email_rules_unavailable', { error: errorText(error) }); }
  }

  async rules(): Promise<SavedEmailRules> {
    const { value, ...saved } = await this.read(EMAIL_RULES_KEY);
    return { rules: useEmailRules(value), ...saved };
  }

  /**
   * Null goes back to the shipped rules. `seen` is the `updated_at` the form was filled from: a
   * department may have saved its own part since, and the form would put the old one back.
   */
  saveRules(rules: EmailRules | null, actorId: string | null, seen?: string | null): Promise<SavedEmailRules> {
    return this.inTurn(async () => {
      if (seen !== undefined && (await this.rules()).updated_at !== seen) {
        throw new ConflictException('A department saved its email settings in the meantime. Reload the page before saving.');
      }
      return this.storeRules(rules, actorId);
    });
  }

  /** One department's part of the rules. `revision` changes when that part does. */
  async team(code: string): Promise<{ team: EmailTeam; revision: string }> {
    const team = emailTeam(code, (await this.rules()).rules);
    return { team, revision: createHash('sha256').update(JSON.stringify(team)).digest('hex') };
  }

  saveTeam(code: string, team: EmailTeam, revision: string, actorId: string | null): Promise<{ team: EmailTeam; revision: string }> {
    return this.inTurn(async () => {
      if ((await this.team(code)).revision !== revision) throw new ConflictException('Somebody else saved these settings in the meantime. Reload the page to see them.');
      const { rules } = await this.rules();
      await this.storeRules({ ...rules, categories: { ...rules.categories, [code]: team } }, actorId);
      return this.team(code);
    });
  }

  /** One write at a time: every save reads the whole set and writes it back. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async storeRules(rules: EmailRules | null, actorId: string | null): Promise<SavedEmailRules> {
    if (rules) await this.write(EMAIL_RULES_KEY, rules, actorId);
    else await this.database.query('DELETE FROM app_settings WHERE key = $1', [EMAIL_RULES_KEY]);
    logEvent(this.logger, 'warn', 'email_rules_changed', { reset: !rules, actor: actorId });
    return this.rules();
  }

  private async read(key: string): Promise<{ value: unknown; updated_at: string | null; updated_by_email: string | null }> {
    const row = (await this.database.query<{ value: unknown; updated_at: Date | string; email: string | null }>(
      `SELECT s.value, s.updated_at, a.email FROM app_settings s LEFT JOIN admin_users a ON a.id = s.updated_by WHERE s.key = $1`, [key],
    )).rows[0];
    return { value: row?.value, updated_at: row?.updated_at ? new Date(row.updated_at).toISOString() : null, updated_by_email: row?.email ?? null };
  }

  private async write(key: string, value: unknown, actorId: string | null): Promise<void> {
    await this.database.query(
      `INSERT INTO app_settings(key, value, updated_by) VALUES ($1, $2, ${knownAdmin('$3')})
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [key, JSON.stringify(value), actorId],
    );
  }

  async save(input: EmailChannelSetting, actorId: string | null): Promise<SavedEmailChannel> {
    const before = await this.get();
    await this.write(EMAIL_CHANNEL_KEY, parseEmailSetting(input), actorId);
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

  /** `inboundId` is the message being answered: its own answer, sent on an earlier attempt, does not count against it. */
  async permission(category: string, conversationId: string, inboundId: string): Promise<EmailPermission> {
    const setting = await this.get();
    const level = setting.categories[category];
    const { max_replies, stop_after_staff } = emailRules();
    return emailPermission({
      mode: setting.mode, testing: (await this.testing.get()).enabled, level,
      stop: setting.mode === 'live' && level === 'reply'
        ? replyStop(await this.threadReplies(category, conversationId, inboundId), { flow: workingTeam(category).flow, max_replies, stop_after_staff }) : null,
    });
  }

  private async threadReplies(category: string, conversationId: string, inboundId: string): Promise<ThreadReplies> {
    const row = (await this.database.query<{ same_category: number; in_thread: number; to_sender: number; staff: boolean }>(
      `WITH here AS (SELECT external_session_id, contact_id FROM conversations WHERE id = $1),
       answers AS (
         SELECT c.external_session_id, c.contact_id, m.created_at, m.classification->>'category' AS category
         FROM conversations c
         JOIN here ON c.external_session_id = here.external_session_id OR c.contact_id = here.contact_id
         JOIN conversation_messages m ON m.conversation_id = c.id AND m.direction = 'OUTBOUND' AND m.external_message_id <> 'reply-' || $3
         JOIN delivery_attempts da ON da.message_id = m.id AND da.kind = 'AUTO_REPLY' AND da.status <> 'FAILED'
         WHERE c.channel = 'email'
       )
       SELECT count(*) FILTER (WHERE a.external_session_id = here.external_session_id AND a.category = $2)::int AS same_category,
              count(*) FILTER (WHERE a.external_session_id = here.external_session_id AND a.created_at > now() - interval '24 hours')::int AS in_thread,
              count(*) FILTER (WHERE a.contact_id = here.contact_id AND a.created_at > now() - interval '24 hours')::int AS to_sender,
              EXISTS (
                SELECT 1 FROM conversations c JOIN conversation_messages m ON m.conversation_id = c.id
                WHERE c.channel = 'email' AND c.external_session_id = here.external_session_id
                  AND ((m.direction = 'OUTBOUND' AND m.content->'author'->>'kind' = 'agent') OR m.content->'mail'->>'staff_in_thread' = 'true')
              ) AS staff
       FROM here LEFT JOIN answers a ON true GROUP BY here.external_session_id, here.contact_id`,
      [conversationId, category, inboundId],
    )).rows[0];
    return { same_category: Number(row?.same_category ?? 0), in_thread: Number(row?.in_thread ?? 0), to_sender: Number(row?.to_sender ?? 0), staff: Boolean(row?.staff) };
  }
}
