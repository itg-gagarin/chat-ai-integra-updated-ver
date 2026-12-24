import { t } from '../../i18n/t.ts';
/** The conversation windows form, free of React (session-windows.test.ts). Limits mirror SessionWindowsSchema in the API. */
export type SessionWindows = { quiet_hours: number; relay_hours: number; takeover_hours: number; unclear_hours: number };
export type WindowKey = keyof SessionWindows;

export const MAX_WINDOW_HOURS = 168;

export const WINDOW_FIELDS: ReadonlyArray<{ key: WindowKey; label: string; hint: string; min: number }> = [
  { key: 'quiet_hours', label: t('After the PIC contact'), min: 0, hint: t('Only complaints and warnings are answered. 0 is off.') },
  { key: 'relay_hours', label: t('With a PIC'), min: 1, hint: t('Follow-ups go to the PIC.') },
  { key: 'takeover_hours', label: t('Taken over by a person'), min: 1, hint: t('After the last staff message.') },
  { key: 'unclear_hours', label: t('Our question not answered'), min: 0, hint: t('Then the General PIC gets it. 0 is off.') },
];

export function parseWindows(text: Record<WindowKey, string>): { values: SessionWindows | null; problems: Partial<Record<WindowKey, string>> } {
  const values = {} as SessionWindows;
  const problems: Partial<Record<WindowKey, string>> = {};
  for (const { key, min } of WINDOW_FIELDS) {
    const value = text[key].trim();
    const hours = Number(value);
    if (!/^\d+$/.test(value) || hours < min || hours > MAX_WINDOW_HOURS) problems[key] = t('Use whole hours from {0} to {1}.', min, MAX_WINDOW_HOURS);
    else values[key] = hours;
  }
  return { values: Object.keys(problems).length ? null : values, problems };
}

export function sameWindows(a: SessionWindows, b: SessionWindows): boolean {
  return WINDOW_FIELDS.every(({ key }) => a[key] === b[key]);
}
