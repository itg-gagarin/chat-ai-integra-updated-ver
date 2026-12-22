import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing } from 'lucide-react';
import { Alert, Button, Card, Locked, StatusPill, formatDateTime } from '../../components';
import { useAuth } from '../../auth';
import { ApiError, api } from '../../lib';
import { useToast } from '../../toast';
import { AddressList } from './address-list';
import { normalizeAddress } from './forward-recipients';
import { MAX_ALERT_RECIPIENTS, alertAddressProblem, alertServerProblem, sameAddresses, type AlertRecipientsSetting } from './alert-recipients';

/**
 * Who is emailed when an alarm fires or recovers (docs/OBSERVABILITY-PLAN.md §3.3a). Changed by
 * SUPER_ADMIN, like the forward copies. Whether email goes out at all is the server's
 * ALERTS_ENABLED switch, shown here read-only so an empty inbox is not a mystery. There is no test
 * button on purpose: a development server never sends real email.
 */
export function AlertRecipientsCard() {
  const { user } = useAuth();
  const client = useQueryClient();
  const toast = useToast();
  const canEdit = user?.role === 'SUPER_ADMIN';

  const query = useQuery({
    queryKey: ['alert-recipients'],
    queryFn: () => api<{ data: AlertRecipientsSetting }>('/settings/alert-recipients'),
  });
  const saved = query.data?.data;
  const [list, setList] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | undefined>();
  const [serverProblem, setServerProblem] = useState<string | null>(null);

  // The server is the source of truth; the list starts from whatever it last confirmed.
  useEffect(() => { if (saved) setList(saved.recipients); }, [saved]);

  const save = useMutation({
    mutationFn: (recipients: string[]) => api<{ data: AlertRecipientsSetting }>('/settings/alert-recipients', {
      method: 'POST', body: JSON.stringify({ recipients }),
    }),
    onSuccess: (result) => {
      client.setQueryData(['alert-recipients'], result);
      setServerProblem(null);
      toast({ title: 'Alert recipients saved', body: 'The next alarm email goes to these addresses.' });
    },
    onError: (cause) => {
      setServerProblem(cause instanceof ApiError ? alertServerProblem(cause.body) : null);
      toast({ tone: 'error', title: 'Alert recipients not saved', body: cause instanceof Error ? cause.message : String(cause) });
    },
  });

  const add = () => {
    const reason = alertAddressProblem(draft, list);
    if (reason) { setProblem(reason); return; }
    setList((current) => [...current, normalizeAddress(draft)]);
    setDraft('');
    setProblem(undefined);
  };

  const changed = Boolean(saved) && !sameAddresses(list, saved?.recipients ?? []);
  const count = saved?.recipients.length ?? 0;

  return <Card title="Alert recipients" subtitle="Who is emailed when an alarm fires or recovers" icon={BellRing}
    actions={saved ? (saved.alerts_enabled
      ? <StatusPill tone="emerald" dot>Alert emails on</StatusPill>
      : <StatusPill dot>Alert emails off</StatusPill>) : undefined}>
    <div className="flex flex-col gap-4">
      <p className="m-0 text-body leading-relaxed text-muted">
        The server checks every few minutes for failing model calls, failed or stuck inbound messages, failing PIC
        forwards and, when a limit is set, today&rsquo;s token use. Each alarm is emailed from the connected Gmail
        account at most once per cooldown, with one more email when it recovers.
      </p>

      {query.isLoading ? <div className="text-body text-muted">Loading…</div>
        : query.isError ? <Alert tone="critical" title="The alert recipients could not be loaded">
            {query.error instanceof Error ? query.error.message : String(query.error)}
          </Alert>
        : <>
            {saved && !saved.alerts_enabled && <Alert tone="info" title="Alert emails are off on this server (ALERTS_ENABLED)">
              Alarms are only written to the server log. The addresses below are emailed once ALERTS_ENABLED=true is
              set in the server environment and the server restarted.
            </Alert>}
            {saved?.alerts_enabled && count === 0 && <Alert tone="warning" title="Nobody is emailed">
              Alert emails are on, but the list is empty, so alarms are only written to the server log.
            </Alert>}

            <AddressList id="alert-recipients" name="Alert" max={MAX_ALERT_RECIPIENTS}
              hint="Each address gets its own email for every alarm."
              empty="No alert recipients. Alarms are only written to the server log."
              addresses={list} draft={draft} problem={problem} canEdit={canEdit} busy={save.isPending}
              onDraft={(value) => { setDraft(value); if (problem) setProblem(undefined); }}
              onAdd={add}
              onRemove={(address) => { setList((current) => current.filter((entry) => entry !== address)); setServerProblem(null); }}/>

            {serverProblem && <Alert tone="critical" title="The server refused the list">{serverProblem}</Alert>}

            <div className="flex flex-wrap items-center gap-3">
              {canEdit
                ? <Button variant="commit" disabled={!changed || save.isPending} onClick={() => save.mutate(list)}>
                    {save.isPending ? 'Saving…' : 'Save recipients'}
                  </Button>
                : <Locked>Only a super admin can change the alert recipients.</Locked>}
              {saved?.updated_at && <span className="text-caption text-muted tabular-nums">
                Last changed {formatDateTime(saved.updated_at)}{saved.updated_by_email ? ` by ${saved.updated_by_email}` : ''}
              </span>}
            </div>
          </>}
    </div>
  </Card>;
}
