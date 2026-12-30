/**
 * The scheduled jobs of the maintenance queue, and the API endpoint each one calls. The worker
 * decides nothing itself: thresholds, rules and retention live in the API.
 *
 *   intake-sweep         hand over SALES intakes the buyer stopped answering (INTAKE_SWEEP_INTERVAL_MS)
 *   alert-check          the alarm rules of docs/OBSERVABILITY-PLAN.md §3.3 (ALERT_CHECK_INTERVAL_MS)
 *   llm-calls-retention  delete llm_calls older than LLM_CALLS_RETENTION_DAYS, once a day
 *   monthly-review       the month's OTHERS recap and classifier evaluation; asked four times a day, the
 *                        API makes it once per finished month
 *   bulk-export-expiry   removes bulk export files past their day, once an hour
 *   email-fetch          reads the customer mailbox (EMAIL_FETCH_INTERVAL_MS); does nothing while the
 *                        email channel is off
 *   enquiry-reminders    asks PICs about enquiries nobody marked Resolved; asked every quarter of an
 *                        hour, the API does it once each working morning
 *   contact-names        asks the WhatsApp gateway for the names of contacts without one
 *   whatsapp-staff       reads what staff sent from WhatsApp itself (WA_STAFF_SYNC_INTERVAL_MS)
 *   topic-sorting        gives conversations without a topic one, for the reports
 *   others-recheck       reads conversations left in OTHERS again and moves those that fit a department
 */
export const MAINTENANCE_PATHS = {
  'intake-sweep': '/channels/internal/intake/sweep',
  'alert-check': '/observability/internal/alerts/check',
  'llm-calls-retention': '/observability/internal/llm-calls/purge',
  'monthly-review': '/monthly-reviews/internal/check',
  'bulk-export-expiry': '/bulk-exports/internal/expire',
  'email-fetch': '/settings/email-channel/internal/sync',
  'enquiry-reminders': '/reminders/internal/run',
  'contact-names': '/channels/internal/names',
  'whatsapp-staff': '/channels/internal/whatsapp-staff',
  'topic-sorting': '/reporting/internal/topics',
  'others-recheck': '/reporting/internal/others',
} as const;
export type MaintenanceJob = keyof typeof MAINTENANCE_PATHS;

/** A job under any other name is the intake sweep: that was the queue's only job before. */
export function maintenancePath(name: string): string {
  return MAINTENANCE_PATHS[name as MaintenanceJob] ?? MAINTENANCE_PATHS['intake-sweep'];
}

function interval(value: string | undefined, fallback: number): number {
  const configured = Number(value);
  return Number.isFinite(configured) && configured >= 30_000 ? configured : fallback;
}

export function maintenanceSchedule(env: Record<string, string | undefined> = process.env): Record<MaintenanceJob, number> {
  return {
    'intake-sweep': interval(env.INTAKE_SWEEP_INTERVAL_MS, 5 * 60_000),
    'alert-check': interval(env.ALERT_CHECK_INTERVAL_MS, 5 * 60_000),
    'llm-calls-retention': 24 * 60 * 60_000,
    'monthly-review': 6 * 60 * 60_000,
    'bulk-export-expiry': 60 * 60_000,
    'email-fetch': interval(env.EMAIL_FETCH_INTERVAL_MS, 60_000),
    'enquiry-reminders': 15 * 60_000,
    'contact-names': 60_000,
    'whatsapp-staff': interval(env.WA_STAFF_SYNC_INTERVAL_MS, 60_000),
    'topic-sorting': 60_000,
    'others-recheck': 60_000,
  };
}
