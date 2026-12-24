import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Queue } from 'bullmq';
import { QUEUES } from '@integra/shared';
import { DatabaseService } from '../database/database.service';
import { MailerService } from '../mail/mailer.service';
import { OVERVIEW_TIMEZONE } from '../reporting/operations-overview.service';
import {
  alertThresholds, alertsEnabled, evaluateAlerts, noRecipientsWarningDue, planAlerts, stuckJobs,
  type AlertMeasurements, type AlertNotice, type AlertState, type AlertThresholds,
} from './alert-rules';
import { AlertRecipientsService } from './alert-recipients.service';
import { errorText, logEvent } from './structured-log';

export const ALERT_STATE_KEY = 'alert_state';
/** BullMQ waits for Redis indefinitely; a check that cannot reach it skips the queue rules. */
const QUEUE_TIMEOUT_MS = 2000;
/** Far more jobs than either queue rule needs to see to cross its threshold. */
const QUEUE_SCAN_LIMIT = 500;

const LLM_ERRORS_SQL = `SELECT count(*)::int AS total FROM llm_calls
  WHERE status = 'error' AND created_at >= now() - make_interval(mins => $1)`;
const FORWARD_FAILED_SQL = `SELECT count(*)::int AS total FROM message_categorizations
  WHERE forward_status = 'FAILED' AND classified_at >= now() - make_interval(mins => $1)`;
/** Failed replies newer than the last one that went out, over two days. */
const REPLY_STREAK_SQL = `SELECT count(*)::int AS total FROM delivery_attempts da
  WHERE da.kind IN ('AUTO_REPLY', 'AGENT_REPLY') AND da.status = 'FAILED' AND da.attempted_at >= now() - interval '2 days'
    AND da.attempted_at > COALESCE((SELECT max(ok.attempted_at) FROM delivery_attempts ok
      WHERE ok.kind IN ('AUTO_REPLY', 'AGENT_REPLY') AND ok.status <> 'FAILED'), '-infinity'::timestamptz)`;
const REPLIES_UNSENT_SQL = `SELECT count(*)::int AS total FROM message_categorizations
  WHERE pending_turn IS NOT NULL AND auto_reply_status = 'FAILED' AND pending_since < now() - make_interval(mins => $1)`;
/** Every token the provider counted today, cached ones included, from midnight in Jakarta. */
const TOKENS_TODAY_SQL = `SELECT COALESCE(sum(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)
    + COALESCE(cache_read_input_tokens, 0) + COALESCE(cache_creation_input_tokens, 0)), 0)::bigint::text AS total
  FROM llm_calls WHERE created_at >= (date_trunc('day', now() AT TIME ZONE $1::text) AT TIME ZONE $1::text)`;

export interface AlertCheckResult {
  firing: string[];
  notices: Array<{ id: string; kind: 'triggered' | 'recovered' }>;
  emailed: number;
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));

/**
 * The periodic alarm check (docs/OBSERVABILITY-PLAN.md §3.3), driven every few minutes by the
 * worker's maintenance queue. It measures, lets alert-rules decide, and tells people by email
 * from the Gmail account connected in Settings.
 *
 * Email goes out only with ALERTS_ENABLED=true, to the list in Settings → Email sender → Alert
 * recipients, read on every check. Without the switch every notice is still logged
 * (`alert_triggered` / `alert_recovered`), which is all a development server should do: it must
 * never mail real people. With the switch on and the list empty nothing is sent, and
 * `alert_no_recipients` says so once per cooldown. The last state of each alarm lives in
 * app_settings, so the cooldown and the "recovered" notice survive a restart.
 */
@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);

  constructor(
    private readonly database: DatabaseService,
    @Optional() @InjectQueue(QUEUES.incoming) private readonly queue?: Queue,
    @Optional() private readonly mailer?: MailerService,
    @Optional() private readonly recipients?: AlertRecipientsService,
  ) {}

  async check(now = new Date(), env: Record<string, string | undefined> = process.env): Promise<AlertCheckResult> {
    const limits = alertThresholds(env);
    const evaluations = evaluateAlerts(await this.measure(now, limits), limits);
    const previous = await this.loadState();
    const planned = planAlerts(previous, evaluations, now, limits.cooldown_minutes);
    const { notices } = planned;
    let state = planned.state;

    const enabled = alertsEnabled(env);
    const recipients = enabled && notices.length && this.recipients ? await this.recipients.list(now.getTime()) : [];
    if (enabled && notices.length && !recipients.length && noRecipientsWarningDue(previous, now, limits.cooldown_minutes)) {
      logEvent(this.logger, 'warn', 'alert_no_recipients', {
        alerts: notices.map((notice) => notice.id), hint: 'Settings → Email sender → Alert recipients',
      });
      state = { ...state, no_recipients_logged_at: now.toISOString() };
    }
    await this.saveState(state);

    let emailed = 0;
    for (const notice of notices) {
      const sent = await this.notify(notice, enabled, recipients, env);
      if (sent) emailed += 1;
    }
    return {
      firing: evaluations.filter((evaluation) => evaluation.firing).map((evaluation) => evaluation.id),
      notices: notices.map((notice) => ({ id: notice.id, kind: notice.kind })),
      emailed,
    };
  }

  private async measure(now: Date, limits: AlertThresholds): Promise<AlertMeasurements> {
    const count = async (sql: string, values: unknown[]) => {
      try {
        return Number((await this.database.query<{ total: number | string }>(sql, values)).rows[0]?.total ?? 0);
      } catch (error) {
        logEvent(this.logger, 'warn', 'alert_measure_failed', { error: errorText(error) });
        return null;
      }
    };
    const [llmErrors, forwardFailed, streak, unsent, tokensToday, queue] = await Promise.all([
      count(LLM_ERRORS_SQL, [limits.llm_errors.window_minutes]),
      count(FORWARD_FAILED_SQL, [limits.forward_failed.window_minutes]),
      count(REPLY_STREAK_SQL, []),
      count(REPLIES_UNSENT_SQL, [limits.reply_failed.unsent_minutes]),
      limits.daily_token_limit === null ? Promise.resolve(null) : count(TOKENS_TODAY_SQL, [OVERVIEW_TIMEZONE]),
      this.queueMeasures(now, limits),
    ]);
    return { llm_errors: llmErrors, forward_failed: forwardFailed, reply_streak: streak, replies_unsent: unsent, tokens_today: tokensToday, ...queue };
  }

  /**
   * Permanently failed jobs are the ones in the failed set: BullMQ only puts a job there after its
   * last attempt. Waiting and delayed jobs are checked for being overdue: delayed jobs are only
   * promoted by a running worker, so a stopped worker shows up as delayed jobs long past due.
   */
  private async queueMeasures(now: Date, limits: AlertThresholds): Promise<Pick<AlertMeasurements, 'failed_jobs' | 'stuck_jobs'>> {
    const unknown = { failed_jobs: null, stuck_jobs: null };
    if (!this.queue) return unknown;
    let timer: NodeJS.Timeout | undefined;
    try {
      const [failed, pending] = await Promise.race([
        Promise.all([
          this.queue.getFailed(0, QUEUE_SCAN_LIMIT - 1),
          this.queue.getJobs(['waiting', 'delayed'], 0, QUEUE_SCAN_LIMIT - 1),
        ]),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), QUEUE_TIMEOUT_MS); }),
      ]);
      const since = now.getTime() - limits.failed_jobs.window_minutes * 60_000;
      return {
        failed_jobs: failed.filter((job) => job?.name === 'process-incoming' && (job.finishedOn ?? 0) >= since).length,
        stuck_jobs: stuckJobs(pending.filter(Boolean).map((job) => ({ timestamp: job.timestamp, delay: job.opts?.delay, processedOn: job.processedOn })),
          now.getTime(), limits.queue_stuck_minutes * 60_000),
      };
    } catch (error) {
      logEvent(this.logger, 'warn', 'alert_measure_failed', { source: 'queue', error: errorText(error) });
      return unknown;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async loadState(): Promise<AlertState> {
    const row = (await this.database.query<{ value: unknown }>('SELECT value FROM app_settings WHERE key = $1', [ALERT_STATE_KEY])).rows[0];
    return row?.value && typeof row.value === 'object' ? row.value as AlertState : {};
  }

  private async saveState(state: AlertState) {
    await this.database.query(
      `INSERT INTO app_settings(key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [ALERT_STATE_KEY, JSON.stringify(state)],
    );
  }

  /** True when at least one recipient was emailed. A logged-only notice is still a notice. */
  private async notify(notice: AlertNotice, enabled: boolean, recipients: string[], env: Record<string, string | undefined>): Promise<boolean> {
    const { evaluation } = notice;
    logEvent(this.logger, notice.kind === 'triggered' ? 'error' : 'info', notice.kind === 'triggered' ? 'alert_triggered' : 'alert_recovered', {
      alert: notice.id, value: evaluation.value, threshold: evaluation.threshold, detail: evaluation.detail,
      email: enabled ? (recipients.length ? 'sending' : 'no_recipients') : 'disabled',
    });
    if (!enabled || !recipients.length || !this.mailer) return false;

    const app = env.APP_NAME?.trim() || 'Integra Assistant';
    const subject = notice.kind === 'triggered' ? `[${app}] Alert: ${evaluation.title}` : `[${app}] Recovered: ${evaluation.title}`;
    const lines = notice.kind === 'triggered'
      ? [evaluation.detail, 'You will not be emailed about this alarm again for the cooldown period, unless it recovers and fires again.']
      : [`This alarm has stopped firing. Current value: ${evaluation.value} (alarm at ${evaluation.threshold}).`];
    const domain = await this.mailer.messageIdDomain();
    let sent = false;
    for (const to of recipients) {
      try {
        await this.mailer.send({
          to, subject,
          text: lines.join('\n\n'),
          html: lines.map((line) => `<p>${escapeHtml(line)}</p>`).join(''),
          message_id: `<alert-${notice.id}-${notice.kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@${domain}>`,
        });
        sent = true;
      } catch (error) {
        logEvent(this.logger, 'error', 'alert_email_failed', { alert: notice.id, kind: notice.kind, error: errorText(error) });
      }
    }
    return sent;
  }
}
