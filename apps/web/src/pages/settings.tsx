import { useState, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Card, CategoryPill, type PillTone, Select, StatusPill } from '../components';
import { useAuth } from '../auth';
import { canOpen, limitOf, type AdminRole } from '../departments';
import { ROLE_OPTIONS, roleLabel } from './settings/admin-users';
import { ChangePasswordDialog } from '../change-password';
import { cn } from '../lib';
import { useToast } from '../toast';
import { AlertRecipientsCard } from './settings/alert-recipients-card';
import { BulkExportsCard } from './settings/bulk-exports-card';
import { CareerLinkCard } from './settings/career-link-card';
import { SessionWindowsCard } from './settings/session-windows-card';
import { ReplyModelCard } from './settings/reply-model-card';
import { EmailChannelTab } from './settings/email-channel-card';
import { ForwardRecipientsCard } from './settings/forward-recipients-card';
import { GmailSenderCard } from './settings/gmail-sender-card';
import { PicDirectory } from './settings/pic-directory';
import { RemindersCard } from './settings/reminders-card';
import { StaffNumbersCard } from './settings/staff-numbers-card';
import { SettingsWarnings, useSettingsWarnings } from './settings/settings-warnings-summary';
import { WhatsappImportCard } from './settings/whatsapp-import-card';
import { UsersCard } from './settings/users-card';
import { TestingModeCard } from './testing-mode-card';
import { t } from '../i18n/t.ts';

/** `superAdmin`: shown only to a super admin (the API refuses everyone else as well). */
const TABS = [
  { id: 'general', label: t('General') },
  { id: 'pic', label: t('PICs') },
  { id: 'email', label: t('Email sender') },
  { id: 'inbox', label: t('Email channel') },
  { id: 'users', label: t('Users'), superAdmin: true },
  { id: 'exports', label: t('Exports'), superAdmin: true },
  { id: 'account', label: t('Account') },
] as const;
type TabId = typeof TABS[number]['id'];

/** Your account is for everybody; the other tabs are for accounts that can open Settings at all. */
const ROLE_TONE: Partial<Record<AdminRole, PillTone>> = { SUPER_ADMIN: 'commit', DEPARTMENT_ADMIN: 'advance' };

/**
 * Settings in tabs, with the open tab in the URL (`?tab=pic`) so a link can point at one.
 * Google's OAuth callback lands on `/settings?gmail=…` without a tab; that visit opens the email
 * sender tab, which reads and then clears those parameters.
 */
export function SettingsPage() {
  const { user } = useAuth();
  const tabs = TABS.filter((entry) => entry.id === 'account' || (canOpen(user, 'settings') && (!('superAdmin' in entry) || user?.role === 'SUPER_ADMIN')));
  const warnings = useSettingsWarnings(canOpen(user, 'settings'));
  const isTab = (value: string | null): value is TabId => tabs.some((entry) => entry.id === value);
  const [params, setParams] = useSearchParams();
  // Remembered from the first render: the Gmail card drops `gmail=` from the URL straight away.
  const [gmailReturn] = useState(() => params.has('gmail'));
  const requested = params.get('tab');
  const tab: TabId = isTab(requested) ? requested : gmailReturn && tabs.length > 1 ? 'email' : tabs[0]!.id;

  const select = (next: TabId) => setParams((current) => {
    const updated = new URLSearchParams(current);
    updated.set('tab', next);
    return updated;
  });

  const onKey = (event: KeyboardEvent, index: number) => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = tabs[(index + step + tabs.length) % tabs.length]!.id;
    select(next);
    document.getElementById(`settings-tab-${next}`)?.focus();
  };

  if (tabs.length === 1) return <div className="max-w-[720px]"><AccountCard/></div>;

  return <div className="grid grid-cols-1 gap-6 md:grid-cols-[150px_minmax(0,1fr)] xl:grid-cols-[180px_minmax(0,1fr)] xl:gap-8">
    <Select wrapperClassName="md:hidden" label={t('Section')} value={tab} onChange={(event) => select(event.target.value as typeof tab)}
      options={tabs.map((entry) => ({ value: entry.id, label: warnings.some((warning) => warning.tab === entry.id) ? `${entry.label} · ${t('Needs attention')}` : entry.label }))}/>
    <div role="tablist" aria-label={t('Settings sections')} aria-orientation="vertical"
      className="flex flex-col gap-0.5 max-md:hidden">
      {tabs.map((entry, index) => {
        const on = entry.id === tab;
        const attention = warnings.some((warning) => warning.tab === entry.id);
        return <button key={entry.id} id={`settings-tab-${entry.id}`} type="button" role="tab"
          aria-selected={on} aria-controls="settings-panel" tabIndex={on ? 0 : -1}
          onClick={() => select(entry.id)} onKeyDown={(event) => onKey(event, index)}
          className={cn('flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-sm px-3 text-left text-body transition-colors duration-fast hover:bg-subtle',
            'focus-visible:shadow-focus focus-visible:outline-none',
            on ? 'bg-tint-strong font-semibold text-on-tint' : 'font-medium text-muted')}>
          <span className="flex-1">{entry.label}</span>
          {attention && <span role="img" aria-label={t('Needs attention')} title={t('Needs attention')} className="h-1.5 w-1.5 rounded-full bg-status-amber"/>}
        </button>;
      })}
    </div>

    <div id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`} className="flex min-w-0 flex-col gap-6">
      <SettingsWarnings warnings={warnings.filter((warning) => warning.tab === tab)}/>
      {tab === 'general' && <>
        <TestingModeCard/>
        <ReplyModelCard channel="whatsapp"/>
        <CareerLinkCard/>
        <SessionWindowsCard/>
        <RemindersCard/>
        <StaffNumbersCard/>
        <WhatsappImportCard/>
      </>}
      {tab === 'pic' && <PicDirectory/>}
      {tab === 'email' && <>
        <GmailSenderCard/>
        <ForwardRecipientsCard/>
        <AlertRecipientsCard/>
      </>}
      {tab === 'inbox' && <EmailChannelTab/>}
      {tab === 'users' && <UsersCard/>}
      {tab === 'exports' && <BulkExportsCard/>}
      {tab === 'account' && <AccountCard/>}
    </div>
  </div>;
}

function AccountCard() {
  const { user } = useAuth();
  const toast = useToast();
  const [changing, setChanging] = useState(false);
  const departments = limitOf(user);
  if (!user) return null;
  return <Card title={user.display_name} subtitle={user.email} actions={user.has_password === false ? undefined : <Button variant="outline" onClick={() => setChanging(true)}>{t('Change password')}</Button>}>
    {changing && <ChangePasswordDialog onClose={() => setChanging(false)} onSaved={() => { setChanging(false); toast({ title: t('Password changed'), body: t('Your other devices are signed out.') }); }}/>}
    <dl className="m-0 grid gap-x-6 gap-y-4 text-body sm:grid-cols-[120px_minmax(0,1fr)]">
      <dt className="text-muted">{t('Role')}</dt>
      <dd className="m-0 flex flex-col items-start gap-1.5">
        <StatusPill tone={ROLE_TONE[user.role] ?? 'neutral'}>{roleLabel(user.role)}</StatusPill>
        <span className="text-ink">{ROLE_OPTIONS.find((option) => option.value === user.role)?.hint}</span>
      </dd>
      <dt className="text-muted">{t('Departments')}</dt>
      <dd className="m-0 flex flex-wrap gap-1.5">
        {departments.length
          ? departments.map((department) => <CategoryPill key={department} code={department}/>)
          : <span className="text-ink">{t('All')}</span>}
      </dd>
    </dl>
  </Card>;
}
