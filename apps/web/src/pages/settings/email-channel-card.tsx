import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Inbox, MailX, Plus, X } from 'lucide-react';
import {
  Alert, Button, Card, ConfirmDialog, DataTable, IconButton, Input, Locked, Segmented, Select, StatusPill, formatDateTime,
} from '../../components';
import { useAuth } from '../../auth';
import { categoryLabel, selectableCodes } from '../../categories';
import { api } from '../../lib';
import { useToast } from '../../toast';
import { useCategories } from '../../use-categories';
import { EmailRulesCard } from './email-rules-card';
import {
  EMAIL_LEVELS, EMAIL_MODES, domainProblem, ignoredReason, normalizeDomain, sameForm, withLevel, type EmailChannelForm, type EmailLevel,
} from './email-channel';

export type EmailChannel = EmailChannelForm & {
  /** The domains in force: the saved list, or the connected accounts' own. */
  staff_domains_used: string[];
  /** Domains colleagues write from (PICs, copied addresses, connected accounts) that the list leaves out. */
  staff_domains_missing: string[];
  mailbox: {
    configured: boolean; connected: boolean; email: string | null; connected_at: string | null; connected_by_email: string | null;
    last_error: string | null; last_error_at: string | null;
  };
  reading: { last_read_at: string | null; waiting: number; error: string | null; error_at: string | null };
  /** The same account also sends the forwards to PICs. */
  shared_with_sender: boolean;
};
type IgnoredMail = { id: string; reason: string; occurred_at: string; sender: string | null; subject: string | null };

const KEY = ['email-channel'];
const problem = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const formOf = ({ mode, staff_domains, categories }: EmailChannel): EmailChannelForm => ({ mode, staff_domains, categories });

/** Settings, Email channel: the customer mailbox, what may be sent from it, and the mail left alone. */
export function EmailChannelTab() {
  const { user } = useAuth();
  const query = useQuery({ queryKey: KEY, queryFn: () => api<{ data: EmailChannel }>('/settings/email-channel') });
  const channel = query.data?.data;
  const canEdit = user?.role === 'SUPER_ADMIN';
  if (query.isPending) return <Card title="Email channel" icon={Inbox}><div className="text-body text-muted" role="status">Loading…</div></Card>;
  if (!channel) return <Alert tone="critical" title="The email channel could not be loaded">{problem(query.error)}</Alert>;
  return <>
    <MailboxCard channel={channel} canEdit={canEdit}/>
    <SendingCard channel={channel} canEdit={canEdit}/>
    <EmailRulesCard levels={channel.categories}/>
    {canEdit && <IgnoredCard/>}
  </>;
}

function MailboxCard({ channel, canEdit }: { channel: EmailChannel; canEdit: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [confirming, setConfirming] = useState(false);
  const { mailbox, reading } = channel;

  // Google sends the browser back here with the outcome in the query string. Say it once, then drop it.
  useEffect(() => {
    const outcome = params.get('gmail');
    if (!outcome || params.get('account') !== 'inbox') return;
    if (outcome === 'connected') toast({ title: 'Customer mailbox connected', body: `${params.get('email') ?? 'This account'} is read once the channel is switched on.` });
    else toast({ tone: 'error', title: 'The mailbox could not be connected', body: params.get('message') ?? 'Try again.' });
    void client.invalidateQueries({ queryKey: KEY });
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const key of ['gmail', 'email', 'message', 'account']) next.delete(key);
      return next;
    }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = useMutation({
    mutationFn: () => api<{ data: { url: string } }>('/settings/email-channel/connect', { method: 'POST' }),
    onSuccess: (result) => window.location.assign(result.data.url),
    onError: (cause) => toast({ tone: 'error', title: 'Could not open Google', body: problem(cause) }),
  });
  const disconnect = useMutation({
    mutationFn: () => api<{ data: EmailChannel }>('/settings/email-channel/disconnect', { method: 'POST' }),
    onSuccess: (result) => { setConfirming(false); client.setQueryData(KEY, result); toast({ title: 'Mailbox disconnected', body: 'The email channel is off.' }); },
    onError: (cause) => { setConfirming(false); toast({ tone: 'error', title: 'Could not disconnect the mailbox', body: problem(cause) }); },
  });
  const busy = connect.isPending || disconnect.isPending;

  return <Card title="Customer mailbox" subtitle="The Gmail account customers write to" icon={Inbox}
    actions={!mailbox.connected ? <StatusPill dot>Not connected</StatusPill>
      : mailbox.last_error ? <StatusPill tone="amber" dot>Needs reconnecting</StatusPill> : <StatusPill tone="emerald" dot>Connected</StatusPill>}>
    <div className="flex flex-col gap-4">
      <p className="m-0 text-body leading-relaxed text-muted">
        New mail is read once a minute, from the moment the channel is switched on; older mail is left alone. Nothing in the
        mailbox is changed, moved or marked as read.
      </p>
      {!mailbox.configured && <Alert tone="warning" title="The server has no Google OAuth client">
        The same client as the email sender is used. The Email sender tab lists what the backend environment needs.
      </Alert>}
      {mailbox.connected && <div className="rounded-md border border-hairline p-3">
        <div className="text-label text-muted">Read from</div>
        <div className="mt-1 break-all font-mono text-[13px] font-medium text-ink">{mailbox.email}</div>
        <div className="mt-1 text-caption text-muted tabular-nums">
          {channel.mode === 'off' ? 'Not being read while the channel is off'
            : `Last read ${formatDateTime(reading.last_read_at)}${reading.waiting ? ` · ${reading.waiting} waiting` : ''}`}
        </div>
      </div>}
      {channel.shared_with_sender && <Alert tone="warning" title="This account also sends the forwards to PICs">
        A PIC's answer to a forward then lands in the customer mailbox. Use a separate account for one of the two.
      </Alert>}
      {mailbox.last_error && <Alert tone="warning" title="Google refused the sign-in">
        {mailbox.last_error_at ? `${formatDateTime(mailbox.last_error_at)}: ` : ''}{mailbox.last_error}. Reconnect the account.
      </Alert>}
      {!mailbox.last_error && reading.error && <Alert tone="warning" title="The last read failed">
        {reading.error_at ? `${formatDateTime(reading.error_at)}: ` : ''}{reading.error}. It is tried again every minute.
      </Alert>}
      {canEdit
        ? <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={busy || !mailbox.configured} onClick={() => connect.mutate()}>
              {connect.isPending ? 'Opening Google…' : mailbox.connected ? 'Reconnect' : 'Connect mailbox'}
            </Button>
            {mailbox.connected && <Button variant="outline" disabled={busy} onClick={() => setConfirming(true)}>Disconnect</Button>}
          </div>
        : <Locked>Only a super admin can connect the mailbox.</Locked>}
    </div>
    {confirming && <ConfirmDialog title={`Disconnect ${mailbox.email ?? 'this mailbox'}?`}
      body="The email channel is switched off with it. Mail that arrives meanwhile is not picked up later."
      confirmLabel="Disconnect" busy={disconnect.isPending} onConfirm={() => disconnect.mutate()} onCancel={() => setConfirming(false)}/>}
  </Card>;
}

function SendingCard({ channel, canEdit }: { channel: EmailChannel; canEdit: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const categories = useCategories();
  const saved = formOf(channel);
  const [form, setForm] = useState(saved);
  const [draft, setDraft] = useState('');
  const [domainError, setDomainError] = useState<string>();
  // The server is the source of truth; the form starts from whatever it last confirmed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setForm(saved), [JSON.stringify(saved)]);

  const save = useMutation({
    mutationFn: (next: EmailChannelForm) => api<{ data: EmailChannel }>('/settings/email-channel', { method: 'POST', body: JSON.stringify(next) }),
    onSuccess: (result) => { client.setQueryData(KEY, result); toast({ title: 'Email channel saved' }); },
    onError: (cause) => toast({ tone: 'error', title: 'Email channel not saved', body: problem(cause) }),
  });
  const disabled = !canEdit || save.isPending;
  const domains = form.staff_domains ?? channel.staff_domains_used;
  const setDomains = (next: string[] | null) => setForm((current) => ({ ...current, staff_domains: next }));
  const addDomain = () => {
    const found = domainProblem(draft, domains);
    setDomainError(found ?? undefined);
    if (found) return;
    setDomains([...domains, normalizeDomain(draft)]);
    setDraft('');
  };
  const live = channel.mode === 'live';

  return <Card title="What email may do" subtitle="Reading, forwarding and answering" icon={Inbox}
    actions={<StatusPill tone={live ? 'emerald' : channel.mode === 'read_only' ? 'amber' : 'neutral'} dot>{EMAIL_MODES.find((mode) => mode.id === channel.mode)!.label}</StatusPill>}>
    <div className="flex flex-col gap-5">
      <div className="flex flex-col items-start gap-1.5">
        {canEdit && <Segmented label="Email channel mode" value={form.mode} options={EMAIL_MODES} onChange={(mode) => !disabled && setForm((current) => ({ ...current, mode }))}/>}
        <span className="text-small text-muted">{EMAIL_MODES.find((mode) => mode.id === form.mode)!.hint}</span>
        {form.mode === 'live' && <span className="text-small text-muted">
          Only one system may answer this mailbox. Switch off any other automatic reply on it first. While testing mode is on, email sends nothing.
        </span>}
      </div>

      <section aria-labelledby="email-categories" className="flex flex-col gap-2">
        <span id="email-categories" className="text-label text-ink">Per category, once live</span>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {selectableCodes(categories, Object.keys(form.categories)).map((code) => <Select key={code} label={categoryLabel(categories, code)} options={EMAIL_LEVELS}
            value={form.categories[code] ?? 'none'} disabled={disabled}
            onChange={(event) => setForm((current) => ({ ...current, categories: withLevel(current.categories, code, event.target.value as EmailLevel | 'none') }))}/>)}
        </div>
      </section>

      <section aria-labelledby="staff-domains" className="flex min-w-0 flex-col gap-2 rounded-md border border-hairline p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span id="staff-domains" className="text-label text-ink">Staff domains</span>
          {form.staff_domains === null ? <span className="text-caption text-muted">From the connected accounts</span>
            : canEdit && <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setDomains(null)}>Use the connected accounts</Button>}
        </div>
        <p className="m-0 text-small text-muted">
          Mail from these domains is a colleague's: it never starts a conversation. When a colleague answers a customer with the mailbox in copy, the assistant stops in that conversation.
        </p>
        {domains.length
          ? <ul aria-label="Staff domains" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
              {domains.map((domain) => <li key={domain} className={`inline-flex h-7 min-w-0 max-w-full items-center gap-1 rounded-md border border-hairline pl-2.5 ${canEdit ? 'pr-0.5' : 'pr-2.5'}`}>
                <span className="truncate font-mono text-[12px] text-ink" title={domain}>{domain}</span>
                {canEdit && <IconButton icon={X} variant="ghost" size={24} label={`Remove ${domain}`} disabled={disabled} onClick={() => setDomains(domains.filter((entry) => entry !== domain))}/>}
              </li>)}
            </ul>
          : <p className="m-0 text-small text-muted">None yet. The channel cannot be switched on without one.</p>}
        {channel.staff_domains_missing.some((domain) => !domains.includes(domain)) && <Alert tone="warning" title="Colleagues also write from other domains"
          action={canEdit && <Button variant="outline" size="sm" disabled={disabled} onClick={() => setDomains([...new Set([...domains, ...channel.staff_domains_missing])])}>Add to the list</Button>}>
          {channel.staff_domains_missing.join(', ')}: used by a PIC, a copied address or a connected account. Without it, other colleagues there are answered as customers.
        </Alert>}
        {canEdit && <div className="flex flex-wrap items-start gap-2">
          <Input aria-label="Add a staff domain" placeholder="integragroup.co.id" value={draft} wrapperClassName="min-w-0 flex-1 sm:max-w-sm" disabled={disabled} error={domainError}
            onChange={(event) => { setDraft(event.target.value); setDomainError(undefined); }}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addDomain(); } }}/>
          <Button variant="outline" size="lg" icon={Plus} disabled={disabled || !draft.trim()} onClick={addDomain}>Add</Button>
        </div>}
      </section>

      {canEdit
        ? <div><Button variant="commit" disabled={disabled || sameForm(form, saved)} onClick={() => save.mutate(form)}>{save.isPending ? 'Saving…' : 'Save email channel'}</Button></div>
        : <Locked>Only a super admin can change the email channel.</Locked>}
    </div>
  </Card>;
}

function IgnoredCard() {
  const query = useQuery({ queryKey: ['email-channel', 'ignored'], queryFn: () => api<{ data: IgnoredMail[] }>('/settings/email-channel/ignored') });
  const rows = query.data?.data ?? [];
  return <Card title="Mail left alone" subtitle="The newest 50, to check that no customer is among them" icon={MailX} padding={rows.length ? 0 : undefined}>
    {query.isPending ? <div className="text-body text-muted" role="status">Loading…</div>
      : query.isError ? <Alert tone="critical" title="The list could not be loaded">{problem(query.error)}</Alert>
      : !rows.length ? <p className="m-0 text-body text-muted">Newsletters, automatic answers and mail from staff appear here once the mailbox is read.</p>
      : <DataTable caption="Mail left alone" rows={rows} rowKey={(row) => row.id} columns={[
          { key: 'reason', label: 'Reason', render: (row) => ignoredReason(row.reason) },
          { key: 'sender', label: 'Sender', render: (row) => <span className="block max-w-48 truncate" title={row.sender ?? undefined}>{row.sender ?? '—'}</span> },
          { key: 'subject', label: 'Subject', render: (row) => <span className="block max-w-56 truncate" title={row.subject ?? undefined}>{row.subject || '—'}</span> },
          { key: 'when', label: 'Received', align: 'right', muted: true, render: (row) => formatDateTime(row.occurred_at) },
        ]}/>}
  </Card>;
}
