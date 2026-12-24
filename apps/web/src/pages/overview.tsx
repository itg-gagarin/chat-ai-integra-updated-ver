import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight, RefreshCw,
} from 'lucide-react';
import { Alert, Avatar, BarList, Button, ButtonLink, Card, CategoryPill, Empty, LineChart, PageBar, type PillTone, Skeleton, StatRow, StatTile, StatusPill, categoryColor, formatClock, formatDate } from '../components';
import { api, cn } from '../lib';
import { useAuth } from '../auth';
import { canOpen } from '../departments';
import { alertReasonLabel, channelMark, formatTime, lastMessagePreview, sessionPresentation, shortTime, type ConversationSummary } from './conversation-thread';
import { t } from '../i18n/t.ts';

type Overview = {
  generated_at: string;
  timezone: string;
  today: {
    /** Activity, per message. */
    inbound_messages: number; active_conversations: number; customers: number;
    /** Conversations started today, one category each, and what happened to them. */
    new_conversations: number; auto_replied: number; forwarded: number; held_back: number; needs_manual_review: number;
    contacts_shared: number;
    reply_seconds_avg: number | null; forward_seconds_avg: number | null;
  };
  hourly: Array<{ hour: number; inbound: number; replied: number; forwarded: number }>;
  categories_today: Array<{ category: string; total: number }>;
  sessions: {
    collecting: number; with_pic: number; active: number; quiet_after_contact: number; quiet_window_hours: number; open_session_days: number;
    /** Held by an admin from the dashboard. Optional so an API older than the take over still renders. */
    taken_over?: number;
  };
  attention: { /** Optional so an API older than these still renders. */ not_answered?: number; replies_waiting?: number; reply_failed: number; forward_failed: number; unrouted: number; unprocessed: number; needs_manual_review: number;
    /** Conversations raised for a person. Optional so an API older than the alerts still renders. */
    customer_alerts?: number;
    alerts?: Array<{ conversation_id: string; reason: string; category: string | null; at: string }>;
  };
  queue: { reachable: boolean; waiting: number; delayed: number; active: number; failed: number };
};
type ActivePolicy = { source: 'YAML' | 'DATABASE'; version: number | null; published_at: string | null; published_by_email: string | null; degraded_reason: string | null };
type PicList = {
  data: Array<{ active: boolean; usable: boolean }>;
  routing: Record<string, unknown[]>;
  destinations: Array<{ kind: string; label: string; usable_pic_count: number }>;
};
type TestingMode = { enabled: boolean; numbers: unknown[] };

const REFRESH_MS = 60_000;
const RECENT_CONVERSATIONS = 6;

const SERIES = [
  { key: 'inbound', label: t('Inbound') },
  { key: 'replied', label: t('Auto-replied') },
  { key: 'forwarded', label: t('Forwarded') },
];

function duration(seconds: number | null) {
  if (seconds == null) return '—';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.round(seconds / 6) / 10}m`;
  return `${Math.round(seconds / 360) / 10}h`;
}

/** Up to two letters from the contact's name; null when the name has no letters (a bare number). */

const count = (value: number) => value.toLocaleString();

/**
 * The live state of the assistant. Every number here is read from the running system: today's
 * traffic and the last day's problems from /reporting/overview, configuration from the endpoints
 * the Settings, Routing and Knowledge pages already use. Nothing is illustrative.
 */
export function Overview() {
  const { user } = useAuth();
  // The state of the whole system is for the accounts that can change it.
  const admin = canOpen(user, 'settings');
  const overview = useQuery({ queryKey: ['overview'], queryFn: () => api<{ data: Overview }>('/reporting/overview'), refetchInterval: REFRESH_MS });
  const conversations = useQuery({ queryKey: ['conversations', 'latest'], queryFn: () => api<{ data: ConversationSummary[] }>(`/channels/conversations?page_size=${RECENT_CONVERSATIONS}`), refetchInterval: REFRESH_MS });
  const rules = useQuery({ enabled: admin, queryKey: ['rules'], queryFn: () => api<{ data: unknown[]; active_policy: ActivePolicy }>('/rules') });
  const pics = useQuery({ enabled: admin, queryKey: ['pic'], queryFn: () => api<PicList>('/pic') });
  const knowledge = useQuery({ enabled: admin, queryKey: ['knowledge'], queryFn: () => api<{ data: Array<{ processing_status: string; status?: string }> }>('/knowledge') });
  const testing = useQuery({ enabled: admin, queryKey: ['testing-mode'], queryFn: () => api<{ data: TestingMode }>('/settings/testing-mode') });

  const data = overview.data?.data;
  const policy = rules.data?.active_policy;
  const refresh = () => Promise.all([overview.refetch(), conversations.refetch(), ...(admin ? [rules.refetch(), pics.refetch(), knowledge.refetch(), testing.refetch()] : [])]);

  return <div className="flex flex-col gap-6">
    <PageBar note={<span role="status">{overview.isError ? t('Not updating') : t('Updated {0}', formatClock(data?.generated_at))}</span>}
      actions={<Button variant="outline" icon={RefreshCw} loading={overview.isFetching} onClick={() => void refresh()} disabled={overview.isFetching} aria-label={t('Refresh overview')}>{t('Refresh')}</Button>}/>

    <Notices testing={testing.data?.data} policy={policy} waiting={data?.attention.replies_waiting ?? 0}/>

    {overview.isError
      ? <Card><Empty title={t('Overview unavailable')} body={overview.error.message}/></Card>
      : !data
        ? <Card padding={20}><Skeleton label={t('Loading today’s figures…')} lines={5}/></Card>
        : <>
          <StatRow>
            <StatTile label={t('New conversations')} value={count(data.today.new_conversations)} caption={t('{0} messages', count(data.today.inbound_messages))}/>
            <StatTile label={t('Auto-replied')} value={count(data.today.auto_replied)} caption={data.today.reply_seconds_avg == null ? undefined : t('in {0}', duration(data.today.reply_seconds_avg))}/>
            <StatTile label={t('Reached a PIC')} value={count(data.today.forwarded)} caption={data.today.forward_seconds_avg == null ? undefined : t('in {0}', duration(data.today.forward_seconds_avg))}/>
            <StatTile label={t('Needs review')} value={count(data.today.needs_manual_review)} attention={data.today.needs_manual_review > 0 ? 'amber' : undefined}/>
          </StatRow>

          {/* Two columns that each fill up on their own, so a short card leaves no gap beside a tall one. */}
          <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-6">
              <Card title={t('Messages by hour')} subtitle="WIB">
                {data.today.inbound_messages === 0 && data.today.forwarded === 0
                  ? <Empty title={t('No messages yet today')}/>
                  : <LineChart height={220} series={SERIES}
                    data={data.hourly.map((row) => ({ ...row, label: `${String(row.hour).padStart(2, '0')}:00` }))}
                    ariaLabel={t('Messages by hour today: {0} inbound', count(data.today.inbound_messages))}/>}
              </Card>
              <LatestConversations query={conversations}/>
              <OpenEnquiries/>
            </div>
            <div className="flex min-w-0 flex-col gap-6">
              <Attention attention={data.attention}/>
              <Card title={t('Categories today')} actions={<ButtonLink to="/reporting" variant="ghost" size="sm" iconRight={ArrowRight}>{t('Reporting')}</ButtonLink>}>
                {data.today.new_conversations === 0
                  ? <p className="m-0 text-body text-muted">{t('No conversations yet today')}</p>
                  : <BarList data={data.categories_today.filter((entry) => entry.total > 0).map((entry) => ({ label: entry.category, value: entry.total, color: categoryColor(entry.category) }))}
                    ariaLabel={t('Conversations started today by category')}/>}
              </Card>
              <Card title={t('Open conversations')}>
                <div className="-my-1 divide-y divide-hairline">
                  <Row label={t('Collecting details')} value={data.sessions.collecting}/>
                  <Row label={t('With the PIC')} value={data.sessions.with_pic}/>
                  <Row label={t('Quiet after contact')} title={t('The customer has the PIC contact and wrote in the last {0} hours', data.sessions.quiet_window_hours)} value={data.sessions.quiet_after_contact}/>
                  <Row label={t('Taken over by staff')} value={data.sessions.taken_over ?? 0}/>
                  <Row label={t('Waiting')} title={t('Open and not handed over yet')} value={data.sessions.active} tone="amber"/>
                </div>
              </Card>
              {admin && <SystemStatus data={data} policy={policy} rulesError={rules.isError} pics={pics.data} picsError={pics.isError}
                knowledge={knowledge.data?.data} knowledgeError={knowledge.isError} testing={testing.data?.data}/>}
            </div>
          </div>
        </>}

    {/* Without today's figures the latest conversations are still worth showing on their own. */}
    {(overview.isError || !data) && <LatestConversations query={conversations}/>}
  </div>;
}

/** Things that change what every number below means, shown before the numbers. */
function Notices({ testing, policy, waiting }: { testing?: TestingMode; policy?: ActivePolicy; waiting: number }) {
  const notices: ReactNode[] = [];
  if (waiting > 0) {
    notices.push(<Alert key="waiting" tone="critical" title={t('{0} replies have not reached the customer yet', count(waiting))}>{t('Check that WhatsApp is connected. They are sent by themselves once it is back; after 12 hours the PIC is asked to contact the customer.')}</Alert>);
  }
  if (testing?.enabled) {
    notices.push(<Alert key="testing" tone="warning" title={t('Testing mode is on: only listed numbers are answered')}
      action={<Link to="/settings" className="font-medium text-ink underline">{t('Settings')}</Link>}/>);
  }
  if (policy?.degraded_reason) {
    notices.push(<Alert key="policy" tone="critical" title={t('The published routing policy could not be loaded')}>{t('The assistant is running on the rule files instead:')}{' '}{policy.degraded_reason} <Link to="/rules" className="font-medium text-ink underline">{t('Category routing')}</Link>
    </Alert>);
  }
  return notices.length ? <div className="flex flex-col gap-2">{notices}</div> : null;
}

function Attention({ attention }: { attention: Overview['attention'] }) {
  const alerts = attention.alerts ?? [];
  const alerted = attention.customer_alerts ?? 0;
  const items: Array<{ label: string; hint?: string; value: number; tone: PillTone; to?: string }> = [
    { label: t('Never answered'), hint: t('The reply did not arrive and no PIC has it, however old. Contact the customer, then close the conversation.'), value: attention.not_answered ?? 0, tone: 'red', to: '/conversations?unanswered=1' },
    { label: t('Customer needs a person'), hint: t('A complaint, a warning, or a message after the PIC contact'), value: alerted, tone: 'red' },
    { label: t('Auto-reply failed'), value: attention.reply_failed, tone: 'red' },
    { label: t('Forward failed'), value: attention.forward_failed, tone: 'red' },
    { label: t('No PIC to forward to'), value: attention.unrouted, tone: 'red' },
    { label: t('Not processed yet'), hint: t('Older than 2 minutes'), value: attention.unprocessed, tone: 'amber' },
    { label: t('Needs review'), hint: t('The AI was not sure'), value: attention.needs_manual_review, tone: 'amber', to: '/conversations?review=1' },
  ];
  const open = items.filter((item) => item.value > 0);
  const total = items.reduce((sum, item) => sum + item.value, 0);
  return <Card title={t('Needs attention')} subtitle={t('Last 24 hours')}
    actions={total > 0 ? <span className="text-small text-muted tabular-nums">{count(total)}{' '}{t('open')}</span> : undefined}>
    {open.length === 0
      ? <p className="m-0 text-body text-muted">{t('Nothing needs a person right now.')}</p>
      : <div className="-my-1 divide-y divide-hairline">{open.map((item) =>
          <Row key={item.label} label={item.label} title={item.hint} value={item.value} tone={item.tone} to={item.to}/>)}
        </div>}
    {alerts.length > 0 && <div className="mt-3">
      <div className="text-label text-muted">{alerted > alerts.length ? t('Newest {0} of {1} that need a person', alerts.length, alerted) : t('Conversations that need a person')}</div>
      <ul className="m-0 mt-1 list-none p-0">{alerts.map((alert) => <li key={alert.conversation_id}>
        <Link to={`/conversations/${alert.conversation_id}`}
          className="-mx-2 flex min-h-9 items-center gap-2 rounded-md px-2 text-small text-ink transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus focus-visible:outline-none">
          <span className="min-w-0 flex-1 truncate leading-[1.3]">{alertReasonLabel(alert.reason)}</span>
          {alert.category && <CategoryPill code={alert.category}/>}
          <span className="shrink-0 text-muted tabular-nums" title={formatTime(alert.at)}>{shortTime(alert.at)}</span>
        </Link>
      </li>)}</ul>
    </div>}
  </Card>;
}

function LatestConversations({ query }: {
  query: { data?: { data: ConversationSummary[] }; isError: boolean; error: Error | null };
}) {
  return <Card title={t('Latest conversations')} padding={0}
    actions={<ButtonLink to="/conversations" variant="ghost" size="sm" iconRight={ArrowRight}>{t('All conversations')}</ButtonLink>}>
    <div className="mt-4 border-t border-hairline">
      {query.isError ? <Empty title={t('Conversations unavailable')} body={query.error?.message}/>
        : !query.data ? <div className="p-4 text-body text-muted" role="status">{t('Loading conversations…')}</div>
        : query.data.data.length === 0 ? <Empty title={t('No conversations yet')}/>
        : <ul className="m-0 list-none p-0">{query.data.data.slice(0, RECENT_CONVERSATIONS).map((conversation) => {
          const session = sessionPresentation(conversation.status);
          const preview = lastMessagePreview(conversation.last_message);
          return <li key={conversation.id} className="border-b border-hairline last:border-b-0">
            <Link to={`/conversations/${conversation.id}`}
              className="flex min-h-14 items-center gap-3 px-5 py-2.5 text-ink transition-colors duration-fast hover:bg-hover focus-visible:bg-hover focus-visible:shadow-[inset_0_0_0_2px_var(--focus-ring-color)] focus-visible:outline-none">
              <Avatar name={conversation.display_name} id={conversation.external_id} size={28} channel={channelMark(conversation.channel)}/>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="truncate text-body font-medium">{conversation.display_name ?? conversation.external_id ?? t('Unknown contact')}</span>
                </span>
                <span className="block truncate text-small text-muted">{preview ?? '—'}</span>
              </span>
              <span className="hidden shrink-0 items-center gap-2 sm:flex">
                {conversation.category && <CategoryPill code={conversation.category}/>}
                <StatusPill plain tone={session.tone} className="text-small">{session.label}</StatusPill>
              </span>
              <span className="w-[80px] shrink-0 whitespace-nowrap text-right text-small text-muted tabular-nums" title={formatTime(conversation.last_message_at)}>
                {shortTime(conversation.last_message_at)}
              </span>
            </Link>
          </li>;
        })}</ul>}
    </div>
  </Card>;
}

type OpenEnquiryList = { since: string; departments: Array<{ category: string; label: string; total: number; under_1_day: number; days_1_to_3: number; over_3_days: number }> };

/** What PICs still have to mark Resolved, by age. Hidden while no department uses that button. */
function OpenEnquiries() {
  const query = useQuery({ queryKey: ['open-enquiries'], queryFn: () => api<{ data: OpenEnquiryList }>('/reminders/open-enquiries'), refetchInterval: REFRESH_MS });
  const list = query.data?.data;
  if (!list?.departments.length) return null;
  return <Card title={t('Not resolved yet')} subtitle={t('Forwarded to a PIC since {0}', formatDate(list.since))} padding={0}>
    <div className="scrollbar relative mt-4 overflow-x-auto border-t border-hairline">
      <table className="data-table w-full">
        <thead><tr><th>{t('Department')}</th><th className="text-right">{t('Over 3 days')}</th><th className="text-right">{t('1 to 3 days')}</th><th className="text-right">{t('Under 1 day')}</th></tr></thead>
        <tbody>{list.departments.map((row) => <tr key={row.category}>
          <td><CategoryPill code={row.category}/></td>
          <td className="text-right">{row.over_3_days ? <StatusPill plain tone="amber">{count(row.over_3_days)}</StatusPill> : count(0)}</td>
          <td className="text-right">{count(row.days_1_to_3)}</td>
          <td className="text-right">{count(row.under_1_day)}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </Card>;
}

function SystemStatus({ data, policy, rulesError, pics, picsError, knowledge, knowledgeError, testing }: {
  data: Overview; policy?: ActivePolicy; rulesError: boolean; pics?: PicList; picsError: boolean;
  knowledge?: Array<{ processing_status: string; status?: string }>; knowledgeError: boolean; testing?: TestingMode;
}) {
  const unstaffed = pics ? Object.entries(pics.routing).filter(([, chain]) => chain.length === 0).map(([category]) => category) : [];
  const activePics = pics ? pics.data.filter((pic) => pic.active && pic.usable).length : 0;
  const documents = (knowledge ?? []).filter((doc) => doc.status !== 'ARCHIVED');
  const ready = documents.filter((doc) => doc.processing_status === 'READY').length;
  const queueBacklog = data.queue.waiting + data.queue.delayed + data.queue.active;

  return <Card title={t('System')}>
    <div className="-my-1 divide-y divide-hairline">
      <Status name={t('Message queue')}
        value={data.queue.reachable ? (queueBacklog ? t('{0} in progress', queueBacklog) : t('Idle')) : t('Unreachable')} tone={data.queue.reachable ? 'emerald' : 'red'}/>
      <Status name={t('Routing policy')} to="/rules"
        value={rulesError ? t('Unavailable') : !policy ? '…' : policy.source === 'DATABASE' ? `v${policy.version}` : t('Rule files')}
        tone={rulesError || policy?.degraded_reason ? 'red' : 'emerald'}/>
      <Status name={t('PICs')} to="/settings?tab=pic"
        value={picsError ? t('Unavailable') : !pics ? '…' : unstaffed.length ? t('None for {0}', unstaffed.length === 1 ? unstaffed[0] : t('{0} teams', unstaffed.length)) : t('{0} active', activePics)}
        tone={picsError ? 'red' : unstaffed.length ? 'amber' : 'emerald'} hint={unstaffed.join(', ')}/>
      <Status name={t('Knowledge base')} to="/knowledge"
        value={knowledgeError ? t('Unavailable') : !knowledge ? '…' : t('{0} of {1} ready', ready, documents.length)}
        tone={knowledgeError ? 'red' : documents.length > ready ? 'amber' : 'emerald'}/>
      <Status name={t('Testing mode')} to="/settings"
        value={!testing ? '…' : testing.enabled ? t('On') : t('Off')} tone={testing?.enabled ? 'amber' : 'neutral'}/>
    </div>
  </Card>;
}

const LINE = 'block rounded-sm no-underline hover:no-underline focus-visible:shadow-focus focus-visible:outline-none [&:hover_span:first-child]:underline';

/** One line: a label on the left, the count on the right, with a dot when there is something to do. `to` opens the list behind it. */
function Row({ label, title, value, tone = 'neutral', to }: { label: string; title?: string; value: number; tone?: PillTone; to?: string }) {
  const body = <div className="flex min-h-10 items-center gap-3" title={title}>
    <span className="min-w-0 flex-1 text-body text-ink underline-offset-2">{label}</span>
    <StatusPill plain tone={value ? tone : 'neutral'} className={cn('tabular-nums', value ? 'font-medium' : 'text-muted')}>{count(value)}</StatusPill>
  </div>;
  return to ? <Link to={to} className={LINE}>{body}</Link> : body;
}

function Status({ name, value, tone, hint, to }: { name: string; value: string; tone: PillTone; hint?: string; to?: string }) {
  const body = <div title={hint} className="flex min-h-10 items-center gap-3">
    <span className="min-w-0 flex-1 text-body text-ink underline-offset-2">{name}</span>
    <StatusPill plain tone={tone}>{value}</StatusPill>
  </div>;
  return to ? <Link to={to} className={LINE}>{body}</Link> : body;
}
