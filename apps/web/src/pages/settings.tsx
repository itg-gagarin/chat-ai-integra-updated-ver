import { useState, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { Card, StatusPill, categoryTone, type PillTone } from '../components';
import { useAuth, type AdminUser } from '../auth';
import { limitOf } from '../departments';
import { cn } from '../lib';
import { AlertRecipientsCard } from './settings/alert-recipients-card';
import { BulkExportsCard } from './settings/bulk-exports-card';
import { CareerLinkCard } from './settings/career-link-card';
import { SessionWindowsCard } from './settings/session-windows-card';
import { EmailChannelTab } from './settings/email-channel-card';
import { ForwardRecipientsCard } from './settings/forward-recipients-card';
import { GmailSenderCard } from './settings/gmail-sender-card';
import { PicDirectory } from './settings/pic-directory';
import { SettingsWarnings } from './settings/settings-warnings-summary';
import { UsersCard } from './settings/users-card';
import { TestingModeCard } from './testing-mode-card';

/** `superAdmin`: shown only to a super admin (the API refuses everyone else as well). */
const TABS = [
  { id: 'general', label: 'General' },
  { id: 'pic', label: 'PIC registry' },
  { id: 'email', label: 'Email sender' },
  { id: 'inbox', label: 'Email channel' },
  { id: 'users', label: 'Users', superAdmin: true },
  { id: 'exports', label: 'Exports', superAdmin: true },
  { id: 'account', label: 'Account' },
] as const;
type TabId = typeof TABS[number]['id'];

const ROLE: Record<AdminUser['role'], { label: string; tone: PillTone }> = {
  SUPER_ADMIN: { label: 'Super admin', tone: 'commit' },
  RULE_EDITOR: { label: 'Rule editor', tone: 'advance' },
  KNOWLEDGE_EDITOR: { label: 'Knowledge editor', tone: 'emerald' },
  ANALYST: { label: 'Analyst', tone: 'amber' },
  VIEWER: { label: 'Viewer', tone: 'neutral' },
};

/**
 * Settings in tabs, with the open tab in the URL (`?tab=pic`) so a link can point at one.
 * Google's OAuth callback lands on `/settings?gmail=…` without a tab; that visit opens the email
 * sender tab, which reads and then clears those parameters.
 */
export function SettingsPage() {
  const { user } = useAuth();
  const tabs = TABS.filter((entry) => !('superAdmin' in entry) || user?.role === 'SUPER_ADMIN');
  const isTab = (value: string | null): value is TabId => tabs.some((entry) => entry.id === value);
  const [params, setParams] = useSearchParams();
  // Remembered from the first render: the Gmail card drops `gmail=` from the URL straight away.
  const [gmailReturn] = useState(() => params.has('gmail'));
  const requested = params.get('tab');
  const tab: TabId = isTab(requested) ? requested : gmailReturn ? 'email' : 'general';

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

  return <div className="grid max-w-[1200px] grid-cols-1 gap-6 md:grid-cols-[150px_minmax(0,1fr)] xl:grid-cols-[200px_minmax(0,1fr)]">
    <div role="tablist" aria-label="Settings sections" aria-orientation="vertical"
      className="scrollbar flex gap-0.5 overflow-x-auto md:flex-col md:overflow-visible">
      {tabs.map((entry, index) => {
        const on = entry.id === tab;
        return <button key={entry.id} id={`settings-tab-${entry.id}`} type="button" role="tab"
          aria-selected={on} aria-controls="settings-panel" tabIndex={on ? 0 : -1}
          onClick={() => select(entry.id)} onKeyDown={(event) => onKey(event, index)}
          className={cn('h-8 shrink-0 whitespace-nowrap rounded-sm px-2.5 text-left text-body transition-colors duration-fast hover:bg-subtle',
            'focus-visible:shadow-focus focus-visible:outline-none',
            on ? 'bg-subtle font-semibold text-ink' : 'font-medium text-muted')}>
          {entry.label}
        </button>;
      })}
    </div>

    <div id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`} className="flex min-w-0 flex-col gap-4">
      <SettingsWarnings onOpen={select}/>
      {tab === 'general' && <>
        <TestingModeCard/>
        <CareerLinkCard/>
        <SessionWindowsCard/>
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
  const role = user ? ROLE[user.role] : undefined;
  const departments = limitOf(user);
  const initials = user?.display_name?.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || '?';

  return <Card title="Your account" subtitle="The session you are signed in with" icon={ShieldCheck} padding={0}
    footer={<p className="m-0 mr-auto text-small leading-relaxed text-muted">
      Passwords and the JWT secret are managed only in the backend environment and are never shown by the dashboard.
    </p>}>
    <div className="mt-3 flex min-h-[52px] flex-wrap items-center gap-3 border-t border-hairline px-4 py-2">
      <span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-pill bg-subtle text-[11px] font-semibold text-muted">{initials}</span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-body font-medium text-ink">{user?.display_name ?? '—'}</div>
        <div className="truncate text-small text-muted">{user?.email ?? '—'}</div>
      </div>
      {role
        ? <StatusPill tone={role.tone} title={user?.role}>{role.label}</StatusPill>
        : <StatusPill>{user?.role ?? '—'}</StatusPill>}
      <StatusPill tone="emerald" dot>Signed in</StatusPill>
    </div>
    <div className="flex min-h-[44px] flex-wrap items-center gap-2 border-t border-hairline px-4 py-2">
      <span className="mr-1 text-small text-muted">Departments</span>
      {departments.length
        ? departments.map((department) => <StatusPill key={department} tone={categoryTone(department)}>{department}</StatusPill>)
        : <span className="text-small text-ink">All departments</span>}
      {departments.length > 0 && <span className="basis-full text-small text-muted">
        You see conversations, reports, knowledge and PICs of these departments only. A super admin changes this in Settings, Users.
      </span>}
    </div>
  </Card>;
}
