import { useQuery } from '@tanstack/react-query';
import { Alert } from '../../components';
import { api } from '../../lib';
import { settingsWarnings, type SettingsTab } from './settings-warnings';

type Source = Parameters<typeof settingsWarnings>[0];

/**
 * What needs attention anywhere in Settings, one line each, above every tab. It reads the same
 * queries as the cards, which keep the explanation and the control that fixes it.
 */
export function SettingsWarnings({ onOpen }: { onOpen(tab: SettingsTab): void }) {
  const testing = useQuery({ queryKey: ['testing-mode'], queryFn: () => api<{ data: NonNullable<Source['testing']> }>('/settings/testing-mode') });
  const gmail = useQuery({ queryKey: ['gmail-sender'], queryFn: () => api<{ data: NonNullable<Source['gmail']> }>('/settings/gmail') });
  const alerts = useQuery({ queryKey: ['alert-recipients'], queryFn: () => api<{ data: NonNullable<Source['alerts']> }>('/settings/alert-recipients') });
  const pics = useQuery({ queryKey: ['pic'], queryFn: () => api<NonNullable<Source['pics']>>('/pic') });
  const inbox = useQuery({ queryKey: ['email-channel'], queryFn: () => api<{ data: NonNullable<Source['inbox']> }>('/settings/email-channel') });
  const warnings = settingsWarnings({ testing: testing.data?.data, gmail: gmail.data?.data, alerts: alerts.data?.data, pics: pics.data, inbox: inbox.data?.data });
  if (!warnings.length) return null;

  return <Alert tone="warning" title={warnings.length === 1 ? '1 thing needs attention' : `${warnings.length} things need attention`}>
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {warnings.map((warning) => <li key={warning.id}>
        {warning.text}{' '}
        <button type="button" onClick={() => onOpen(warning.tab)}
          className="rounded-xs font-medium text-ink underline decoration-hairline-strong underline-offset-2 hover:decoration-current focus-visible:shadow-focus focus-visible:outline-none">
          {warning.tab === 'general' ? 'Open General' : warning.tab === 'pic' ? 'Open the PIC registry' : warning.tab === 'inbox' ? 'Open Email channel' : 'Open Email sender'}
        </button>
      </li>)}
    </ul>
  </Alert>;
}
