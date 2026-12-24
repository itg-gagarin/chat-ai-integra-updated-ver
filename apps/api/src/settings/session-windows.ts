/**
 * The conversation windows, editable in Settings (2026-12-22): how long a conversation stays open
 * once the assistant's part, the PIC's part or a person's part in it is done.
 *
 * Kept in memory because the rules that read them are synchronous and run on every message.
 * SessionWindowsService fills it from app_settings on start, on every save, and again whenever a
 * message is accepted or the sweeper runs, so a second API process follows within one message.
 */
export interface SessionWindows {
  /** After the PIC's contact went out. 0 closes the conversation at once. */
  quiet_hours: number;
  /** A handed-over conversation nobody writes in. */
  relay_hours: number;
  /** A taken-over conversation, counted from the last staff message. */
  takeover_hours: number;
  /** A question about an unclear message the customer never answers: then the General PIC gets it. 0 is off. */
  unclear_hours: number;
}

export const DEFAULT_RELAY_WINDOW_HOURS = 24;
export const DEFAULT_TAKEOVER_WINDOW_HOURS = 24;
export const DEFAULT_UNCLEAR_HOURS = 2;
/** A week. Longer than that and "still open" no longer says anything about a conversation. */
export const MAX_WINDOW_HOURS = 168;

let saved: Partial<SessionWindows> = {};

const valid = (value: unknown, min: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= MAX_WINDOW_HOURS;

/** Takes what app_settings holds; anything out of range is ignored, so the default applies. */
export function useSavedWindows(value: unknown): void {
  const row = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  saved = {
    ...(valid(row.quiet_hours, 0) ? { quiet_hours: row.quiet_hours } : {}),
    ...(valid(row.relay_hours, 1) ? { relay_hours: row.relay_hours } : {}),
    ...(valid(row.takeover_hours, 1) ? { takeover_hours: row.takeover_hours } : {}),
    ...(valid(row.unclear_hours, 0) ? { unclear_hours: row.unclear_hours } : {}),
  };
}

/** What applies while nothing is saved. FOLLOW_UP_REDIRECT_HOURS stays the default for the quiet window. */
export function defaultWindows(): SessionWindows {
  const configured = Number(process.env.FOLLOW_UP_REDIRECT_HOURS);
  return {
    quiet_hours: process.env.FOLLOW_UP_REDIRECT_HOURS !== undefined && Number.isFinite(configured) && configured >= 0 ? configured : 24,
    relay_hours: DEFAULT_RELAY_WINDOW_HOURS,
    takeover_hours: DEFAULT_TAKEOVER_WINDOW_HOURS,
    unclear_hours: DEFAULT_UNCLEAR_HOURS,
  };
}

export function sessionWindows(): SessionWindows {
  return { ...defaultWindows(), ...saved };
}
