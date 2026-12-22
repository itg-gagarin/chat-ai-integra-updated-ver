/** What Settings has to say at the top of every tab (Phase 2, item 7), decided without React. */
export type SettingsTab = 'general' | 'pic' | 'email' | 'inbox';
export type SettingsWarning = { id: string; tab: SettingsTab; text: string };

type Pic = { routing_key: string; active: boolean; usable: boolean; email: string | null };
type Desk = { routing_key: string; label: string; kind: string; assignable: boolean };

export function settingsWarnings(state: {
  testing?: { enabled: boolean; numbers: unknown[] };
  gmail?: { configured: boolean; connected: boolean; last_error: string | null };
  alerts?: { alerts_enabled: boolean; recipients: string[] };
  pics?: { data: Pic[]; destinations: Desk[] };
  inbox?: { mode: string; mailbox: { connected: boolean; last_error: string | null }; reading: { error: string | null } };
}): SettingsWarning[] {
  const { testing, gmail, alerts, pics, inbox } = state;
  const warnings: SettingsWarning[] = [];
  const add = (id: string, tab: SettingsTab, text: string) => warnings.push({ id, tab, text });

  if (testing?.enabled) {
    add('testing', 'general', testing.numbers.length
      ? 'Testing mode is on: only the numbers on its list are answered.'
      : 'Testing mode is on with an empty list: every incoming message is ignored.');
  }
  if (gmail && (!gmail.configured || !gmail.connected)) add('gmail', 'email', 'No Gmail account is connected: forwards to PICs fail.');
  else if (gmail?.last_error) add('gmail', 'email', 'Gmail refused the last sign-in: forwards to PICs may fail.');
  if (alerts && !alerts.alerts_enabled) add('alerts', 'email', 'Alert emails are off on this server: alarms are only written to its log.');
  else if (alerts && !alerts.recipients.length) add('alerts', 'email', 'Nobody receives alert emails.');
  if (inbox && inbox.mode !== 'off') {
    if (!inbox.mailbox.connected) add('inbox', 'inbox', 'The email channel is on without a connected mailbox: customer mail is not read.');
    else if (inbox.mailbox.last_error || inbox.reading.error) add('inbox', 'inbox', 'The customer mailbox could not be read: new mail is waiting there.');
    if (testing?.enabled) add('inbox-testing', 'general', 'Testing mode also stops email: nothing is forwarded or answered there.');
  }
  if (pics) {
    const reached = (key: string) => pics.data.some((pic) => pic.routing_key === key && pic.active && pic.usable && pic.email);
    // A product team without a PIC falls back to its general team, which is how most of them work.
    const empty = pics.destinations.filter((desk) => desk.kind === 'general' && desk.assignable && !reached(desk.routing_key));
    if (empty.length) {
      add('pic', 'pic', `${empty.length === 1 ? '1 general team has' : `${empty.length} general teams have`} no active PIC with an email: ${empty.map((desk) => desk.label).join(', ')}.`);
    }
    const check = pics.data.filter((pic) => pic.active && !pic.usable).length;
    if (check) add('numbers', 'pic', `${check} active ${check === 1 ? 'PIC has' : 'PICs have'} a number that is not valid.`);
  }
  return warnings;
}
