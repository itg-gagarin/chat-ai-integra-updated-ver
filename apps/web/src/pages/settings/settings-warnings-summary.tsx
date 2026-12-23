import { useQuery } from '@tanstack/react-query';
import { Alert } from '../../components';
import { api } from '../../lib';
import { settingsWarnings, type SettingsWarning } from './settings-warnings';

type Source = Parameters<typeof settingsWarnings>[0];

/** What needs attention anywhere in Settings, from the same queries the cards use. Each tab shows its own; the menu marks which. */
export function useSettingsWarnings(enabled: boolean): SettingsWarning[] {
  const testing = useQuery({ enabled, queryKey: ['testing-mode'], queryFn: () => api<{ data: NonNullable<Source['testing']> }>('/settings/testing-mode') });
  const gmail = useQuery({ enabled, queryKey: ['gmail-sender'], queryFn: () => api<{ data: NonNullable<Source['gmail']> }>('/settings/gmail') });
  const alerts = useQuery({ enabled, queryKey: ['alert-recipients'], queryFn: () => api<{ data: NonNullable<Source['alerts']> }>('/settings/alert-recipients') });
  const pics = useQuery({ enabled, queryKey: ['pic'], queryFn: () => api<NonNullable<Source['pics']>>('/pic') });
  const inbox = useQuery({ enabled, queryKey: ['email-channel'], queryFn: () => api<{ data: NonNullable<Source['inbox']> }>('/settings/email-channel') });
  return enabled ? settingsWarnings({ testing: testing.data?.data, gmail: gmail.data?.data, alerts: alerts.data?.data, pics: pics.data, inbox: inbox.data?.data }) : [];
}

export function SettingsWarnings({ warnings }: { warnings: SettingsWarning[] }) {
  if (!warnings.length) return null;
  const [first, ...rest] = warnings;
  return <Alert tone="warning" title={first!.text}>
    {rest.length > 0 && rest.map((warning) => <span key={warning.id} className="block font-medium text-ink">{warning.text}</span>)}
  </Alert>;
}
