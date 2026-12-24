/** Jakarta has one offset all year, so its working days can be counted without a time zone library. */
const JAKARTA_MS = 7 * 3_600_000;
const DAY_MS = 24 * 3_600_000;

/** When the day's reminders may go out, Jakarta time. Later than this they wait for the next morning. */
export const REMINDER_FROM_MINUTE = 8 * 60;
export const REMINDER_UNTIL_MINUTE = 16 * 60;

const local = (date: Date) => new Date(date.getTime() + JAKARTA_MS);
const isWorkingDay = (date: Date) => ![0, 6].includes(local(date).getUTCDay());

/** The working day it is now, as `2026-12-24`, or null when no reminder goes out at this hour. */
export function reminderDay(now: Date): string | null {
  const at = local(now);
  const minute = at.getUTCHours() * 60 + at.getUTCMinutes();
  return isWorkingDay(now) && minute >= REMINDER_FROM_MINUTE && minute < REMINDER_UNTIL_MINUTE ? at.toISOString().slice(0, 10) : null;
}

/** The same hour, so many working days earlier. Weekends do not count; public holidays are not known here. */
export function workingDaysBefore(now: Date, days: number): Date {
  let at = now;
  for (let left = days; left > 0;) {
    at = new Date(at.getTime() - DAY_MS);
    if (isWorkingDay(at)) left -= 1;
  }
  return at;
}
