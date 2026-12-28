import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Circle, Plus, X } from 'lucide-react';
import {
  Alert, Button, Card, ConfirmDialog, DataTable, IconButton, Input, Locked, Segmented, Select, StatusPill, formatDateTime,
} from '../../components';
import { useAuth } from '../../auth';
import { categoryLabel, selectableCodes } from '../../categories';
import { api } from '../../lib';
import { useToast } from '../../toast';
import { useCategories } from '../../use-categories';
import { EmailRulesCard, TryCard } from './email-rules-card';
import { ReplyModelCard } from './reply-model-card';
import {
  EMAIL_LEVELS, EMAIL_MODES, domainProblem, emailSetup, ignoredReason, normalizeDomain, sameForm, withLevel, type EmailChannelForm, type EmailLevel,
} from './email-channel';
import type { PicResponse } from './pic-types';
import { t } from '../../i18n/t.ts';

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
  const [part, setPart] = useState<'setup' | 'rules' | 'try' | 'ignored'>('setup');
  const channel = query.data?.data;
  const canEdit = user?.role === 'SUPER_ADMIN';
  if (query.isPending) return <Card title={t('Email channel')}><div className="text-body text-muted" role="status">{t('Loading…')}</div></Card>;
  if (!channel) return <Alert tone="critical" title={t('The email channel could not be loaded')}>{problem(query.error)}</Alert>;
  return <>
    <Segmented label={t('Part of the email channel')} value={part} onChange={setPart} className="self-start" options={[
      { id: 'setup', label: t('Setup') }, { id: 'rules', label: t('Rules') },
      ...(user?.role === 'SUPER_ADMIN' || user?.role === 'RULE_EDITOR' ? [{ id: 'try' as const, label: t('Try an email') }] : []),
      ...(canEdit ? [{ id: 'ignored' as const, label: t('Mail left alone') }] : []),
    ]}/>
    {part === 'setup' && <>
      <SetupCard channel={channel}/>
      <MailboxCard channel={channel} canEdit={canEdit}/>
      <SendingCard channel={channel} canEdit={canEdit}/>
      <ReplyModelCard channel="email"/>
    </>}
    {part === 'rules' && <EmailRulesCard levels={channel.categories}/>}
    {part === 'try' && <TryCard/>}
    {part === 'ignored' && <IgnoredCard/>}
  </>;
}

/** What is still missing before email runs by itself. Gone once everything is done. */
function SetupCard({ channel }: { channel: EmailChannel }) {
  const sender = useQuery({ queryKey: ['gmail-sender'], queryFn: () => api<{ data: { connected: boolean; last_error: string | null } }>('/settings/gmail') });
  const pics = useQuery({ queryKey: ['pic'], queryFn: () => api<PicResponse>('/pic') });
  if (!sender.data || !pics.data) return null;
  const steps = emailSetup({ channel, sender: sender.data.data, pics: pics.data });
  const done = steps.filter((step) => step.done).length;
  if (done === steps.length) return null;
  return <Card title={t('Before email can go live')} actions={<span className="text-small text-muted tabular-nums">{done}{' '}{t('of')}{' '}{steps.length}{' '}{t('done')}</span>}>
    <ol className="m-0 flex list-none flex-col gap-3 p-0">
      {steps.map((step) => <li key={step.id} className="flex items-start gap-3 text-body">
        {step.done ? <CheckCircle2 size={16} aria-label={t('Done')} className="mt-0.5 shrink-0 text-status-emerald"/> : <Circle size={16} aria-label={t('To do')} className="mt-0.5 shrink-0 text-muted"/>}
        <span className="min-w-0 flex-1">
          <span className={step.done ? 'text-muted' : 'font-medium text-ink'}>{step.label}</span>
          {!step.done && step.detail && <span className="block text-small text-muted">{step.detail}</span>}
        </span>
        {!step.done && step.tab && <Link to={`/settings?tab=${step.tab}`} className="shrink-0 font-medium text-ink underline">{t('Open')}</Link>}
      </li>)}
    </ol>
  </Card>;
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
    if (outcome === 'connected') toast({ title: t('Customer mailbox connected'), body: t('{0} is read once the channel is switched on.', params.get('email') ?? t('This account')) });
    else toast({ tone: 'error', title: t('The mailbox could not be connected'), body: params.get('message') ?? t('Try again.') });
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
    onError: (cause) => toast({ tone: 'error', title: t('Could not open Google'), body: problem(cause) }),
  });
  const disconnect = useMutation({
    mutationFn: () => api<{ data: EmailChannel }>('/settings/email-channel/disconnect', { method: 'POST' }),
    onSuccess: (result) => { setConfirming(false); client.setQueryData(KEY, result); toast({ title: t('Mailbox disconnected'), body: t('The email channel is off.') }); },
    onError: (cause) => { setConfirming(false); toast({ tone: 'error', title: t('Could not disconnect the mailbox'), body: problem(cause) }); },
  });
  const busy = connect.isPending || disconnect.isPending;

  return <Card title={t('Customer mailbox')} subtitle={t('The Gmail account customers write to')}
    actions={!mailbox.connected ? <StatusPill dot>{t('Not connected')}</StatusPill>
      : mailbox.last_error ? <StatusPill tone="amber" dot>{t('Needs reconnecting')}</StatusPill> : <StatusPill tone="emerald" dot>{t('Connected')}</StatusPill>}>
    <div className="flex flex-col gap-4">
      {!mailbox.configured && <Alert tone="warning" title={t('The server has no Google client yet')}>{t('See the Email sender tab.')}</Alert>}
      {mailbox.connected && <div className="rounded-md border border-hairline p-3">
        <div className="text-label text-muted">{t('Read from')}</div>
        <div className="mt-1 break-all font-mono text-[13px] font-medium text-ink">{mailbox.email}</div>
        <div className="mt-1 text-caption text-muted tabular-nums">
          {channel.mode === 'off' ? t('Not being read while the channel is off')
            : t('Last read {0}{1}', formatDateTime(reading.last_read_at), reading.waiting ? t(' · {0} waiting', reading.waiting) : '')}
        </div>
      </div>}
      {channel.shared_with_sender && <Alert tone="info" title={t('This account also sends the forwards to PICs')}>{t('Everyone who can open this mailbox can read them under Sent, reports to HR and Internal audit included.')}</Alert>}
      {mailbox.last_error && <Alert tone="warning" title={t('Google refused the sign-in')}>
        {mailbox.last_error_at ? `${formatDateTime(mailbox.last_error_at)}: ` : ''}{mailbox.last_error}{t('. Reconnect the account.')}</Alert>}
      {!mailbox.last_error && reading.error && <Alert tone="warning" title={t('The last read failed')}>
        {reading.error_at ? `${formatDateTime(reading.error_at)}: ` : ''}{reading.error}
      </Alert>}
      {canEdit
        ? <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={busy || !mailbox.configured} onClick={() => connect.mutate()}>
              {connect.isPending ? t('Opening Google…') : mailbox.connected ? t('Reconnect') : t('Connect mailbox')}
            </Button>
            {mailbox.connected && <Button variant="outline" disabled={busy} onClick={() => setConfirming(true)}>{t('Disconnect')}</Button>}
          </div>
        : <Locked>{t('Only a super admin can connect the mailbox.')}</Locked>}
    </div>
    {confirming && <ConfirmDialog title={t('Disconnect {0}?', mailbox.email ?? t('this mailbox'))}
      body={t('The email channel is switched off with it. Mail that arrives meanwhile is not picked up later.')}
      confirmLabel={t('Disconnect')} busy={disconnect.isPending} onConfirm={() => disconnect.mutate()} onCancel={() => setConfirming(false)}/>}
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
    onSuccess: (result) => { client.setQueryData(KEY, result); toast({ title: t('Email channel saved') }); },
    onError: (cause) => toast({ tone: 'error', title: t('Email channel not saved'), body: problem(cause) }),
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

  return <Card title={t('Sending')}
    actions={<StatusPill tone={live ? 'emerald' : channel.mode === 'read_only' ? 'amber' : 'neutral'} dot>{EMAIL_MODES.find((mode) => mode.id === channel.mode)!.label}</StatusPill>}>
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-1.5">
        {canEdit && <Segmented label={t('Email channel mode')} value={form.mode} options={EMAIL_MODES} onChange={(mode) => !disabled && setForm((current) => ({ ...current, mode }))}/>}
        <span className="text-small text-muted">{EMAIL_MODES.find((mode) => mode.id === form.mode)!.hint}</span>
        {form.mode === 'live' && <span className="text-small text-muted">{t('Switch off any other automatic reply on this mailbox first, such as n8n.')}</span>}
      </div>

      <section aria-labelledby="email-categories" className="flex flex-col gap-2">
        <span id="email-categories" className="text-label text-ink">{t('Per category, once live')}</span>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {selectableCodes(categories, Object.keys(form.categories)).map((code) => <Select key={code} label={categoryLabel(categories, code)} options={EMAIL_LEVELS}
            value={form.categories[code] ?? 'none'} disabled={disabled}
            onChange={(event) => setForm((current) => ({ ...current, categories: withLevel(current.categories, code, event.target.value as EmailLevel | 'none') }))}/>)}
        </div>
      </section>

      <section aria-labelledby="staff-domains" className="flex min-w-0 flex-col gap-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span id="staff-domains" className="text-label text-ink">{t('Staff domains')}</span>
          {form.staff_domains === null ? <span className="text-caption text-muted">{t('From the connected accounts')}</span>
            : canEdit && <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setDomains(null)}>{t('Use the connected accounts')}</Button>}
        </div>
        <p className="m-0 text-small text-muted">{t('Mail from these domains is never answered as a customer\'s.')}</p>
        {domains.length
          ? <ul aria-label={t('Staff domains')} className="m-0 flex list-none flex-wrap gap-1.5 p-0">
              {domains.map((domain) => <li key={domain} className={`inline-flex h-7 min-w-0 max-w-full items-center gap-1 rounded-md border border-hairline pl-2.5 ${canEdit ? 'pr-0.5' : 'pr-2.5'}`}>
                <span className="truncate font-mono text-[12px] text-ink" title={domain}>{domain}</span>
                {canEdit && <IconButton icon={X} variant="ghost" size={24} label={t('Remove {0}', domain)} disabled={disabled} onClick={() => setDomains(domains.filter((entry) => entry !== domain))}/>}
              </li>)}
            </ul>
          : <p className="m-0 text-small text-muted">{t('None yet. Needed before switching on.')}</p>}
        {channel.staff_domains_missing.some((domain) => !domains.includes(domain)) && <Alert tone="warning" title={t('Also used by colleagues: {0}', channel.staff_domains_missing.join(', '))}
          action={canEdit && <Button variant="outline" size="sm" disabled={disabled} onClick={() => setDomains([...new Set([...domains, ...channel.staff_domains_missing])])}>{t('Add')}</Button>}/>}
        {canEdit && <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-0 flex-1 sm:max-w-sm"><Input aria-label={t('Add a staff domain')} placeholder="integragroup.co.id" value={draft} disabled={disabled} error={domainError}
            onChange={(event) => { setDraft(event.target.value); setDomainError(undefined); }}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addDomain(); } }}/></div>
          <Button variant="outline" size="lg" icon={Plus} disabled={disabled || !draft.trim()} onClick={addDomain}>{t('Add')}</Button>
        </div>}
      </section>

      {canEdit
        ? <div><Button variant="commit" disabled={disabled || sameForm(form, saved)} onClick={() => save.mutate(form)}>{save.isPending ? t('Saving…') : t('Save email channel')}</Button></div>
        : <Locked>{t('Only a super admin can change the email channel.')}</Locked>}
    </div>
  </Card>;
}

function IgnoredCard() {
  const query = useQuery({ queryKey: ['email-channel', 'ignored'], queryFn: () => api<{ data: IgnoredMail[] }>('/settings/email-channel/ignored') });
  const rows = query.data?.data ?? [];
  return <Card title={t('Mail left alone')} subtitle={t('The newest 50')} padding={rows.length ? 0 : undefined}>
    {query.isPending ? <div className="text-body text-muted" role="status">{t('Loading…')}</div>
      : query.isError ? <Alert tone="critical" title={t('The list could not be loaded')}>{problem(query.error)}</Alert>
      : !rows.length ? <p className="m-0 text-body text-muted">{t('Nothing yet.')}</p>
      : <DataTable caption={t('Mail left alone')} rows={rows} rowKey={(row) => row.id} columns={[
          { key: 'reason', label: t('Reason'), render: (row) => ignoredReason(row.reason) },
          { key: 'sender', label: t('Sender'), phone: 'wide', render: (row) => <span className="block max-w-48 truncate" title={row.sender ?? undefined}>{row.sender ?? '—'}</span> },
          { key: 'subject', label: t('Subject'), phone: 'wide', render: (row) => <span className="block max-w-56 truncate" title={row.subject ?? undefined}>{row.subject || '—'}</span> },
          { key: 'when', label: t('Received'), align: 'right', muted: true, render: (row) => formatDateTime(row.occurred_at) },
        ]}/>}
  </Card>;
}
