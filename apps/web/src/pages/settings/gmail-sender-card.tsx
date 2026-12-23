import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Mail, Send } from 'lucide-react';
import { Alert, Button, Card, ConfirmDialog, Input, Locked, StatusPill, formatDateTime } from '../../components';
import { useAuth } from '../../auth';
import { api } from '../../lib';
import { useToast } from '../../toast';
import { t } from '../../i18n/t.ts';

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
    if (outcome === 'connected') toast({ title: t('Gmail connected'), body: t('PIC forwards are now sent from {0}.', params.get('email') ?? t('this account')) });
    else toast({ tone: 'error', title: t('Gmail could not be connected'), body: params.get('message') ?? t('Try again.') });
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
    onError: (cause) => toast({ tone: 'error', title: t('Could not open Google'), body: cause instanceof Error ? cause.message : String(cause) }),
  });

  const disconnect = useMutation({
    mutationFn: () => api<{ data: GmailSender }>('/settings/gmail/disconnect', { method: 'POST' }),
    onSuccess: (result) => {
      setConfirming(false);
      client.setQueryData(['gmail-sender'], result);
      toast({ title: t('Gmail disconnected'), body: t('PIC forwards fail until a Gmail account is connected again.') });
    },
    onError: (cause) => {
      setConfirming(false);
      toast({ tone: 'error', title: t('Could not disconnect Gmail'), body: cause instanceof Error ? cause.message : String(cause) });
    },
  });

  const test = useMutation({
    mutationFn: (address: string) => api<{ data: { to: string } }>('/settings/gmail/test', { method: 'POST', body: JSON.stringify({ to: address }) }),
    onSuccess: (result) => {
      toast({ title: t('Test email sent'), body: t('Check the inbox of {0}.', result.data.to) });
      void client.invalidateQueries({ queryKey: ['gmail-sender'] });
    },
    onError: (cause) => {
      toast({ tone: 'error', title: t('Test email failed'), body: cause instanceof Error ? cause.message : String(cause) });
      void client.invalidateQueries({ queryKey: ['gmail-sender'] });
    },
  });

  const address = to.trim();
  const busy = connect.isPending || disconnect.isPending;

  return <Card title={t('Email sender')} subtitle={t('Sends the forwards to PICs')} icon={Mail}
    actions={status ? (status.connected
      ? (status.last_error ? <StatusPill tone="amber" dot>{t('Needs reconnecting')}</StatusPill> : <StatusPill tone="emerald" dot>{t('Connected')}</StatusPill>)
      : <StatusPill dot>{t('Not connected')}</StatusPill>) : undefined}>
    <div className="flex flex-col gap-5">
      {query.isLoading ? <div className="text-body text-muted">{t('Loading…')}</div>
        : query.isError ? <Alert tone="critical" title={t('The email sender could not be loaded')}>
            {query.error instanceof Error ? query.error.message : String(query.error)}
          </Alert>
        : !status?.configured ? <Alert tone="warning" title={t('The server has no Google client yet')}>{t('Set')}{' '}<span className="font-mono text-[12px] text-ink">GOOGLE_OAUTH_CLIENT_ID</span>,{' '}
            <span className="font-mono text-[12px] text-ink">GOOGLE_OAUTH_CLIENT_SECRET</span>{' '}{t('and')}{' '}
            <span className="font-mono text-[12px] text-ink">GOOGLE_OAUTH_REDIRECT_URI</span>{' '}{t('in the backend environment, then restart the API.')}</Alert>
        : <>
            {status.connected
              ? <div className="rounded-md border border-hairline p-3">
                  <div className="text-label text-muted">{t('Sent from')}</div>
                  <div className="mt-1 font-mono text-[13px] font-medium text-ink">{status.email}</div>
                  {status.connected_at && <div className="mt-1 text-caption text-muted tabular-nums">{t('Connected')}{' '}{formatDateTime(status.connected_at)}{status.connected_by_email ? t(' by {0}', status.connected_by_email) : ''}
                  </div>}
                </div>
              : null}

            {status.last_error && <Alert tone="warning" title={t('Gmail refused the sign-in')}>
              {status.last_error_at ? `${formatDateTime(status.last_error_at)}: ` : ''}{status.last_error}{t('. Reconnect the account.')}</Alert>}

            {canEdit
              ? <div className="flex flex-wrap items-center gap-2">
                  <Button variant="commit" disabled={busy} onClick={() => connect.mutate()}>
                    {connect.isPending ? t('Opening Google…') : status.connected ? t('Reconnect') : t('Connect Gmail')}
                  </Button>
                  {status.connected && <Button variant="outline" disabled={busy} onClick={() => setConfirming(true)}>{t('Disconnect')}</Button>}
                </div>
              : <Locked>{t('Only a super admin can connect or disconnect the Gmail account.')}</Locked>}

            {canEdit && status.connected && <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-end gap-2">
                <Input label={t('Send a test email')} type="email" value={to} placeholder="name@integragroup.co.id" wrapperClassName="min-w-0 flex-1 sm:max-w-sm"
                  disabled={test.isPending} onChange={(event) => setTo(event.target.value)}/>
                <Button variant="outline" size="lg" icon={Send} disabled={!EMAIL.test(address) || test.isPending} onClick={() => test.mutate(address)}>
                  {test.isPending ? t('Sending…') : t('Send')}
                </Button>
              </div>
            </div>}

            {status.redirect_uri && <p className="m-0 text-caption leading-relaxed text-muted">{t('Redirect address for the Google client:')}{' '}<span className="break-all font-mono text-ink">{status.redirect_uri}</span>
            </p>}
          </>}
    </div>

    {confirming && <ConfirmDialog
      title={t('Disconnect {0}?', status?.email ?? t('this account'))}
      body={t('Forwards to PICs fail until a Gmail account is connected again.')}
      confirmLabel={t('Disconnect')}
      busy={disconnect.isPending}
      onConfirm={() => disconnect.mutate()}
      onCancel={() => setConfirming(false)}/>}
  </Card>;
}
