/**
 * The alarm rules (docs/OBSERVABILITY-PLAN.md §3.3) as plain functions, so thresholds, cooldown
 * and recovery can be tested without a database, a queue or a mailbox. AlertsService measures and
 * sends; everything that decides lives here.
 */

export const ALERT_IDS = ['llm_errors', 'failed_jobs', 'queue_stuck', 'forward_failed', 'reply_failed', 'daily_tokens'] as const;
export type AlertId = (typeof ALERT_IDS)[number];

export interface AlertThresholds {
  llm_errors: { count: number; window_minutes: number };
  failed_jobs: { count: number; window_minutes: number };
  queue_stuck_minutes: number;
  forward_failed: { count: number; window_minutes: number };
  /** Replies to customers: so many in a row, or any one unsent for so long. */
  reply_failed: { in_a_row: number; unsent_minutes: number };
  /** Null switches the token rule off, which is the default. */
  daily_token_limit: number | null;
  cooldown_minutes: number;
}

function positive(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return value !== undefined && value.trim() !== '' && Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function alertThresholds(env: Record<string, string | undefined> = process.env): AlertThresholds {
  const tokenLimit = Number(env.ALERT_DAILY_TOKEN_LIMIT);
  return {
    llm_errors: { count: positive(env.ALERT_LLM_ERRORS, 5), window_minutes: positive(env.ALERT_LLM_ERRORS_WINDOW_MINUTES, 15) },
    failed_jobs: { count: positive(env.ALERT_FAILED_JOBS, 3), window_minutes: positive(env.ALERT_FAILED_JOBS_WINDOW_MINUTES, 15) },
    queue_stuck_minutes: positive(env.ALERT_QUEUE_STUCK_MINUTES, 10),
    forward_failed: { count: positive(env.ALERT_FORWARD_FAILED, 3), window_minutes: positive(env.ALERT_FORWARD_FAILED_WINDOW_MINUTES, 60) },
    reply_failed: { in_a_row: positive(env.ALERT_REPLY_FAILED, 3), unsent_minutes: positive(env.ALERT_REPLY_UNSENT_MINUTES, 15) },
    daily_token_limit: env.ALERT_DAILY_TOKEN_LIMIT?.trim() && Number.isFinite(tokenLimit) && tokenLimit > 0 ? tokenLimit : null,
    cooldown_minutes: positive(env.ALERT_COOLDOWN_MINUTES, 60),
  };
}

/**
 * Emails only when ALERTS_ENABLED=true; otherwise alerts are logged, as development needs. Who is
 * emailed is a Settings list (AlertRecipientsService), not an environment variable.
 */
export function alertsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.ALERTS_ENABLED === 'true';
}

/** What was counted. Null means it could not be measured this time (Redis down), not zero. */
export interface AlertMeasurements {
  llm_errors: number | null;
  failed_jobs: number | null;
  stuck_jobs: number | null;
  forward_failed: number | null;
  /** Failed replies since the last one that went out, today's and yesterday's; and those still waiting. */
  reply_streak: number | null;
  replies_unsent: number | null;
  tokens_today: number | null;
}

export interface AlertEvaluation {
  id: AlertId;
  firing: boolean;
  value: number;
  threshold: number;
  /** One line for the email subject and the log. */
  title: string;
  detail: string;
}

/**
 * One evaluation per rule that could be measured. A rule left out keeps its previous state, so a
 * Redis hiccup neither raises a queue alarm nor sends a "recovered" for one.
 */
export function evaluateAlerts(measured: AlertMeasurements, limits: AlertThresholds): AlertEvaluation[] {
  const out: AlertEvaluation[] = [];
  if (measured.llm_errors !== null) {
    out.push({
      id: 'llm_errors', firing: measured.llm_errors >= limits.llm_errors.count,
      value: measured.llm_errors, threshold: limits.llm_errors.count,
      title: 'Model calls are failing',
      detail: `${measured.llm_errors} model call(s) failed in the last ${limits.llm_errors.window_minutes} minutes (alarm at ${limits.llm_errors.count}).`,
    });
  }
  if (measured.failed_jobs !== null) {
    out.push({
      id: 'failed_jobs', firing: measured.failed_jobs >= limits.failed_jobs.count,
      value: measured.failed_jobs, threshold: limits.failed_jobs.count,
      title: 'Inbound messages failed permanently',
      detail: `${measured.failed_jobs} process-incoming job(s) failed after their last retry in the last ${limits.failed_jobs.window_minutes} minutes (alarm at ${limits.failed_jobs.count}).`,
    });
  }
  if (measured.stuck_jobs !== null) {
    out.push({
      id: 'queue_stuck', firing: measured.stuck_jobs > 0,
      value: measured.stuck_jobs, threshold: 1,
      title: 'Inbound queue is stuck',
      detail: `${measured.stuck_jobs} inbound job(s) are more than ${limits.queue_stuck_minutes} minutes past the time they were due. Is the worker running?`,
    });
  }
  if (measured.forward_failed !== null) {
    out.push({
      id: 'forward_failed', firing: measured.forward_failed >= limits.forward_failed.count,
      value: measured.forward_failed, threshold: limits.forward_failed.count,
      title: 'PIC forwards are failing',
      detail: `${measured.forward_failed} message(s) classified in the last ${limits.forward_failed.window_minutes} minutes have a FAILED forward to the PIC (alarm at ${limits.forward_failed.count}).`,
    });
  }
  if (measured.reply_streak !== null && measured.replies_unsent !== null) {
    const { in_a_row, unsent_minutes } = limits.reply_failed;
    out.push({
      id: 'reply_failed', firing: measured.reply_streak >= in_a_row || measured.replies_unsent > 0,
      value: Math.max(measured.reply_streak, measured.replies_unsent), threshold: in_a_row,
      title: 'Customers are not getting replies',
      detail: `${measured.reply_streak} reply(ies) failed in a row (alarm at ${in_a_row}), and ${measured.replies_unsent} have been waiting for more than ${unsent_minutes} minutes. Check that the WhatsApp gateway is connected. Waiting replies are sent by themselves once it is back.`,
    });
  }
  if (measured.tokens_today !== null && limits.daily_token_limit !== null) {
    out.push({
      id: 'daily_tokens', firing: measured.tokens_today > limits.daily_token_limit,
      value: measured.tokens_today, threshold: limits.daily_token_limit,
      title: 'Token use today is over the limit',
      detail: `${measured.tokens_today} tokens used today (Asia/Jakarta), over ALERT_DAILY_TOKEN_LIMIT ${limits.daily_token_limit}.`,
    });
  }
  return out;
}

/** Inbound jobs as the stuck rule needs them: when created, the delay asked for, the last attempt. */
export interface QueuedJob { timestamp?: number; delay?: number; processedOn?: number }

/**
 * Jobs more than `thresholdMs` past the time they were due. A job is due at its creation plus its
 * delay; a retried job at its last attempt, near enough (the backoff is seconds, the threshold
 * minutes). A job still inside its debounce delay is never stuck.
 */
export function stuckJobs(jobs: ReadonlyArray<QueuedJob>, now: number, thresholdMs: number): number {
  return jobs.filter((job) => {
    const due = Math.max((job.timestamp ?? now) + (job.delay ?? 0), job.processedOn ?? 0);
    return now - due > thresholdMs;
  }).length;
}

export interface AlertStateEntry {
  firing: boolean;
  /** When the current incident began. */
  since: string | null;
  /** The last "triggered" notice, sent or logged. The cooldown counts from here. */
  last_sent_at: string | null;
  /** Whether the current incident has been notified, so only a notified one sends "recovered". */
  notified: boolean;
}
export type AlertState = Partial<Record<AlertId, AlertStateEntry>> & {
  /** The last `alert_no_recipients` warning: alerts are on, the list is empty. Once per cooldown. */
  no_recipients_logged_at?: string | null;
};

/** Whether an empty recipient list is worth another warning now. */
export function noRecipientsWarningDue(state: AlertState, now: Date, cooldownMinutes: number): boolean {
  const last = state.no_recipients_logged_at ? new Date(state.no_recipients_logged_at).getTime() : -Infinity;
  return now.getTime() - last >= cooldownMinutes * 60_000;
}

export interface AlertNotice { id: AlertId; kind: 'triggered' | 'recovered'; evaluation: AlertEvaluation }

const IDLE: AlertStateEntry = { firing: false, since: null, last_sent_at: null, notified: false };

/**
 * Which notices go out now, and the state to keep for next time.
 *
 * The same alarm is notified at most once per cooldown, including a reminder while it keeps
 * firing and a new incident right after a recovery. A "recovered" notice goes out once, when an
 * alarm that was notified stops firing.
 */
export function planAlerts(state: AlertState, evaluations: ReadonlyArray<AlertEvaluation>, now: Date, cooldownMinutes: number) {
  const next: AlertState = { ...state };
  const notices: AlertNotice[] = [];
  const at = now.toISOString();
  for (const evaluation of evaluations) {
    const previous = state[evaluation.id] ?? IDLE;
    if (evaluation.firing) {
      const since = previous.firing ? previous.since : at;
      const elapsed = previous.last_sent_at ? now.getTime() - new Date(previous.last_sent_at).getTime() : Infinity;
      if (elapsed >= cooldownMinutes * 60_000) {
        notices.push({ id: evaluation.id, kind: 'triggered', evaluation });
        next[evaluation.id] = { firing: true, since, last_sent_at: at, notified: true };
      } else {
        next[evaluation.id] = { ...previous, firing: true, since, notified: previous.firing && previous.notified };
      }
    } else if (previous.firing) {
      if (previous.notified) notices.push({ id: evaluation.id, kind: 'recovered', evaluation });
      next[evaluation.id] = { ...IDLE, last_sent_at: previous.last_sent_at };
    }
  }
  return { notices, state: next };
}
