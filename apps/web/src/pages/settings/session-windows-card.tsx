import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Hourglass } from 'lucide-react';
import { Alert, Button, Card, Input, Locked, StatusPill, formatDateTime } from '../../components';
import { useAuth } from '../../auth';
import { api } from '../../lib';
import { useToast } from '../../toast';
import { WINDOW_FIELDS, parseWindows, sameWindows, type SessionWindows, type WindowKey } from './session-windows';

type Setting = SessionWindows & { defaults: SessionWindows; updated_at: string | null; updated_by_email: string | null };

/**
 * How long a conversation stays open once the assistant is done with it: after the PIC contact,
 * with a PIC, and taken over by a person. Changed by SUPER_ADMIN; it decides when a conversation
 * closes and therefore when a customer gets the assistant again.
 */
export function SessionWindowsCard() {
  const { user } = useAuth();
  const client = useQueryClient();
  const toast = useToast();
  const canEdit = user?.role === 'SUPER_ADMIN';

  const query = useQuery({ queryKey: ['session-windows'], queryFn: () => api<{ data: Setting }>('/settings/session-windows') });
  const saved = query.data?.data;
  const [text, setText] = useState<Record<WindowKey, string>>({ quiet_hours: '', relay_hours: '', takeover_hours: '' });

  // The server is the source of truth; the fields start from whatever it last confirmed.
  useEffect(() => {
    if (saved) setText({ quiet_hours: String(saved.quiet_hours), relay_hours: String(saved.relay_hours), takeover_hours: String(saved.takeover_hours) });
  }, [saved]);

  const save = useMutation({
    mutationFn: (next: SessionWindows) => api<{ data: Setting }>('/settings/session-windows', { method: 'POST', body: JSON.stringify(next) }),
    onSuccess: (result) => {
      client.setQueryData(['session-windows'], result);
      // The end of a quiet window is worked out from this setting.
      void client.invalidateQueries({ queryKey: ['conversation'] });
      toast({ title: 'Conversation windows saved', body: 'Open conversations follow the new windows from the next check.' });
    },
    onError: (cause) => toast({ tone: 'error', title: 'Conversation windows not saved', body: cause instanceof Error ? cause.message : String(cause) }),
  });

  const { values, problems } = parseWindows(text);
  const isDefault = saved && sameWindows(saved, saved.defaults);

  return <Card title="Conversation windows" subtitle="Hours before an open conversation closes by itself" icon={Hourglass}
    actions={saved ? (isDefault ? <StatusPill>System default</StatusPill> : <StatusPill tone="commit">Custom</StatusPill>) : undefined}>
    <div className="flex flex-col gap-4">
      {query.isError && <Alert tone="critical" title="Could not load the windows">{query.error.message}</Alert>}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {WINDOW_FIELDS.map((field) => <Input key={field.key} label={field.label} value={text[field.key]} inputMode="numeric"
          suffix="hours" disabled={!canEdit || save.isPending || !saved}
          onChange={(event) => setText((current) => ({ ...current, [field.key]: event.target.value }))}
          error={saved ? problems[field.key] : undefined}
          hint={`${field.hint}${saved ? ` Default: ${saved.defaults[field.key]}.` : ''}`}/>)}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {canEdit
          ? <Button variant="commit" disabled={!saved || !values || sameWindows(values, saved) || save.isPending} onClick={() => values && save.mutate(values)}>
              {save.isPending ? 'Saving…' : 'Save windows'}
            </Button>
          : <Locked>Only a super admin can change these windows.</Locked>}
        {saved?.updated_at && <span className="text-caption text-muted tabular-nums">
          Last changed {formatDateTime(saved.updated_at)}{saved.updated_by_email ? ` by ${saved.updated_by_email}` : ''}
        </span>}
      </div>
    </div>
  </Card>;
}
