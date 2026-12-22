import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Mail, Send } from 'lucide-react';
import { Alert, Button, Card, ConfirmDialog, Input, Locked, StatusPill, formatDateTime } from '../../components';
import { useAuth } from '../../auth';
import { api } from '../../lib';
import { useToast } from '../../toast';

type GmailSender = {
  configured: boolean;
  redirect_uri: string | null;
  connected: boolean;
  email: string | null;
  connected_at: string | null;
  connected_by_email: string | null;
  last_error: string | null;
  last_error_at: string | null;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The Gmail account PIC forwards are sent from (2026-10-22). Connecting goes through Google's own
 * consent screen, so nobody types a password here and the grant can be revoked from the account.
 * Changed by SUPER_ADMIN, like testing mode: without it no PIC hears about any message.
 */
export function GmailSenderCard() {
  const { user } = useAuth();
  const client = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const canEdit = user?.role === 'SUPER_ADMIN';
  const [to, setTo] = useState('');
  const [confirming, setConfirming] = useState(false);

  const query = useQuery({ queryKey: ['gmail-sender'], queryFn: () => api<{ data: GmailSender }>('/settings/gmail') });
  const status = query.data?.data;

  // Google sends the browser back here with the outcome in the query string. Say it once, then drop it.
  useEffect(() => {
    const outcome = params.get('gmail');
    // The customer mailbox uses the same redirect; its own card reads that one.
    if (!outcome || params.get('account') === 'inbox') return;
    if (outcome === 'connected') toast({ title: 'Gmail connected', body: `PIC forwards are now sent from ${params.get('email') ?? 'this account'}.` });
    else toast({ tone: 'error', title: 'Gmail could not be connected', body: params.get('message') ?? 'Try again.' });
    void client.invalidateQueries({ queryKey: ['gmail-sender'] });
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const key of ['gmail', 'email', 'message']) next.delete(key);
      return next;
    }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = useMutation({
    mutationFn: () => api<{ data: { url: string } }>('/settings/gmail/connect', { method: 'POST' }),
    onSuccess: (result) => window.location.assign(result.data.url),
    onError: (cause) => toast({ tone: 'error', title: 'Could not open Google', body: cause instanceof Error ? cause.message : String(cause) }),
  });

  const disconnect = useMutation({
    mutationFn: () => api<{ data: GmailSender }>('/settings/gmail/disconnect', { method: 'POST' }),
    onSuccess: (result) => {
      setConfirming(false);
      client.setQueryData(['gmail-sender'], result);
      toast({ title: 'Gmail disconnected', body: 'PIC forwards fail until a Gmail account is connected again.' });
    },
    onError: (cause) => {
      setConfirming(false);
      toast({ tone: 'error', title: 'Could not disconnect Gmail', body: cause instanceof Error ? cause.message : String(cause) });
    },
  });

  const test = useMutation({
    mutationFn: (address: string) => api<{ data: { to: string } }>('/settings/gmail/test', { method: 'POST', body: JSON.stringify({ to: address }) }),
    onSuccess: (result) => {
      toast({ title: 'Test email sent', body: `Check the inbox of ${result.data.to}.` });
      void client.invalidateQueries({ queryKey: ['gmail-sender'] });
    },
    onError: (cause) => {
      toast({ tone: 'error', title: 'Test email failed', body: cause instanceof Error ? cause.message : String(cause) });
      void client.invalidateQueries({ queryKey: ['gmail-sender'] });
    },
  });

  const address = to.trim();
  const busy = connect.isPending || disconnect.isPending;

  return <Card title="Email sender" subtitle="The Gmail account PIC forwards are sent from" icon={Mail}
    actions={status ? (status.connected
      ? (status.last_error ? <StatusPill tone="amber" dot>Needs reconnecting</StatusPill> : <StatusPill tone="emerald" dot>Connected</StatusPill>)
      : <StatusPill dot>Not connected</StatusPill>) : undefined}>
    <div className="flex flex-col gap-4">
      <p className="m-0 text-body leading-relaxed text-muted">
        Customer messages are forwarded to each PIC's email from this Gmail account. It is connected through Google's
        consent screen, without a password, and access can be revoked at any time from that Google account.
      </p>

      {query.isLoading ? <div className="text-body text-muted">Loading…</div>
        : query.isError ? <Alert tone="critical" title="The email sender could not be loaded">
            {query.error instanceof Error ? query.error.message : String(query.error)}
          </Alert>
        : !status?.configured ? <Alert tone="warning" title="The server has no Google OAuth client">
            Set <span className="font-mono text-[12px] text-ink">GOOGLE_OAUTH_CLIENT_ID</span>,{' '}
            <span className="font-mono text-[12px] text-ink">GOOGLE_OAUTH_CLIENT_SECRET</span> and{' '}
            <span className="font-mono text-[12px] text-ink">GOOGLE_OAUTH_REDIRECT_URI</span> in the backend environment, then restart the API.
          </Alert>
        : <>
            {status.connected
              ? <div className="rounded-md border border-hairline p-3">
                  <div className="text-label text-muted">Sent from</div>
                  <div className="mt-1 font-mono text-[13px] font-medium text-ink">{status.email}</div>
                  {status.connected_at && <div className="mt-1 text-caption text-muted tabular-nums">
                    Connected {formatDateTime(status.connected_at)}{status.connected_by_email ? ` by ${status.connected_by_email}` : ''}
                  </div>}
                </div>
              : <Alert tone="warning" title="No Gmail account connected">
                  While none is connected, forwards to PICs fail; they can be resent once an account is connected.
                </Alert>}

            {status.last_error && <Alert tone="warning" title="Gmail refused the sign-in">
              {status.last_error_at ? `${formatDateTime(status.last_error_at)}: ` : ''}{status.last_error}. Access may have been
              revoked or the account password changed. Reconnect the account.
            </Alert>}

            {canEdit
              ? <div className="flex flex-wrap items-center gap-2">
                  <Button variant="commit" disabled={busy} onClick={() => connect.mutate()}>
                    {connect.isPending ? 'Opening Google…' : status.connected ? 'Reconnect' : 'Connect Gmail'}
                  </Button>
                  {status.connected && <Button variant="outline" disabled={busy} onClick={() => setConfirming(true)}>Disconnect</Button>}
                </div>
              : <Locked>Only a super admin can connect or disconnect the Gmail account.</Locked>}

            {canEdit && status.connected && <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-end gap-2">
                <Input label="Send a test email" type="email" value={to} placeholder="name@integragroup.co.id" wrapperClassName="min-w-0 flex-1 sm:max-w-sm"
                  disabled={test.isPending} onChange={(event) => setTo(event.target.value)}/>
                <Button variant="outline" size="lg" icon={Send} disabled={!EMAIL.test(address) || test.isPending} onClick={() => test.mutate(address)}>
                  {test.isPending ? 'Sending…' : 'Send'}
                </Button>
              </div>
              <span className="text-small text-muted">One short email to this address, to check that the account can send.</span>
            </div>}

            {status.redirect_uri && <p className="m-0 text-caption leading-relaxed text-muted">
              Redirect URI to register on the Google Cloud OAuth client: <span className="break-all font-mono text-ink">{status.redirect_uri}</span>
            </p>}
          </>}
    </div>

    {confirming && <ConfirmDialog
      title={`Disconnect ${status?.email ?? 'this account'}?`}
      body="Forwards to PICs fail until a Gmail account is connected again."
      confirmLabel="Disconnect"
      busy={disconnect.isPending}
      onConfirm={() => disconnect.mutate()}
      onCancel={() => setConfirming(false)}/>}
  </Card>;
}
