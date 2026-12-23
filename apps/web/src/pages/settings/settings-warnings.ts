import { t } from '../../i18n/t.ts';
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
      ? t('Testing mode is on: only listed numbers are answered')
      : t('Testing mode is on with an empty list: every message is ignored'));
  }
  if (gmail && (!gmail.configured || !gmail.connected)) add('gmail', 'email', t('No Gmail account connected: forwards to PICs fail'));
  else if (gmail?.last_error) add('gmail', 'email', t('Gmail refused the last sign-in: reconnect the account'));
  if (alerts && !alerts.alerts_enabled) add('alerts', 'email', t('Alert emails are off on this server'));
  else if (alerts && !alerts.recipients.length) add('alerts', 'email', t('Nobody receives alert emails'));
  if (inbox && inbox.mode !== 'off') {
    if (!inbox.mailbox.connected) add('inbox', 'inbox', t('No customer mailbox connected: mail is not read'));
    else if (inbox.mailbox.last_error || inbox.reading.error) add('inbox', 'inbox', t('The customer mailbox could not be read'));
    if (testing?.enabled) add('inbox-testing', 'general', t('Testing mode also stops email'));
  }
  if (pics) {
    const reached = (key: string) => pics.data.some((pic) => pic.routing_key === key && pic.active && pic.usable && pic.email);
    // A product team without a PIC falls back to its general team, which is how most of them work.
    const empty = pics.destinations.filter((desk) => desk.kind === 'general' && desk.assignable && !reached(desk.routing_key));
    if (empty.length) {
      add('pic', 'pic', t('No PIC with an email: {0}', empty.map((desk) => desk.label).join(', ')));
    }
    const check = pics.data.filter((pic) => pic.active && !pic.usable).length;
    if (check) add('numbers', 'pic', t('{0} active {1} a number that is not valid', check, check === 1 ? t('PIC has') : t('PICs have')));
  }
  return warnings;
}
