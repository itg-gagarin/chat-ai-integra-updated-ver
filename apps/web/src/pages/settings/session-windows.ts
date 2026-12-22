/** The conversation windows form, free of React (session-windows.test.ts). Limits mirror SessionWindowsSchema in the API. */
export type SessionWindows = { quiet_hours: number; relay_hours: number; takeover_hours: number };
export type WindowKey = keyof SessionWindows;

export const MAX_WINDOW_HOURS = 168;

export const WINDOW_FIELDS: ReadonlyArray<{ key: WindowKey; label: string; hint: string; min: number }> = [
  { key: 'quiet_hours', label: 'After the PIC contact', min: 0, hint: 'What the customer adds is filed in silence; complaints and warnings are still answered. 0 switches this off.' },
  { key: 'relay_hours', label: 'With a PIC', min: 1, hint: 'Follow-ups are passed to the PIC. Closes this long after the last message.' },
  { key: 'takeover_hours', label: 'Taken over by a person', min: 1, hint: 'Closes this long after the last staff message. Unanswered customer messages are then forwarded to the PIC.' },
];

export function parseWindows(text: Record<WindowKey, string>): { values: SessionWindows | null; problems: Partial<Record<WindowKey, string>> } {
  const values = {} as SessionWindows;
  const problems: Partial<Record<WindowKey, string>> = {};
  for (const { key, min } of WINDOW_FIELDS) {
    const value = text[key].trim();
    const hours = Number(value);
    if (!/^\d+$/.test(value) || hours < min || hours > MAX_WINDOW_HOURS) problems[key] = `Use whole hours from ${min} to ${MAX_WINDOW_HOURS}.`;
    else values[key] = hours;
  }
  return { values: Object.keys(problems).length ? null : values, problems };
}

export function sameWindows(a: SessionWindows, b: SessionWindows): boolean {
  return WINDOW_FIELDS.every(({ key }) => a[key] === b[key]);
}
