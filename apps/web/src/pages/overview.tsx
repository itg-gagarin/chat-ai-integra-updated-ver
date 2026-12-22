import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity, AlertTriangle, ArrowRight, BookCheck, Clock3, Hourglass, MessagesSquare, Network, PieChart,
  RefreshCw, Server, ShieldAlert, ShieldCheck, User, Users, type LucideIcon,
} from 'lucide-react';
import {
  Alert, Badge, Button, ButtonLink, Card, DonutChart, Empty, LineChart, StatTile, StatusPill,
  categoryColor, categoryTone, formatClock, type PillTone,
} from '../components';
import { api, cn } from '../lib';
import { alertReasonLabel, formatTime, lastMessagePreview, sessionPresentation, shortTime, type ConversationSummary } from './conversation-thread';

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
  attention: { reply_failed: number; forward_failed: number; unrouted: number; unprocessed: number; needs_manual_review: number;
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
  { key: 'inbound', label: 'Inbound' },
  { key: 'replied', label: 'Auto-replied' },
  { key: 'forwarded', label: 'Forwarded' },
];

function duration(seconds: number | null) {
  if (seconds == null) return '—';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.round(seconds / 6) / 10}m`;
  return `${Math.round(seconds / 360) / 10}h`;
}

/** Up to two letters from the contact's name; null when the name has no letters (a bare number). */
function initials(name: string | null) {
  const letters = (name ?? '').trim().split(/\s+/)
    .map((word) => word.match(/\p{L}/u)?.[0])
    .filter((letter): letter is string => Boolean(letter))
    .slice(0, 2)
    .join('');
  return letters ? letters.toUpperCase() : null;
}

const count = (value: number) => value.toLocaleString();

/**
 * The live state of the assistant. Every number here is read from the running system: today's
 * traffic and the last day's problems from /reporting/overview, configuration from the endpoints
 * the Settings, Routing and Knowledge pages already use. Nothing is illustrative.
 */
export function Overview() {
  const overview = useQuery({ queryKey: ['overview'], queryFn: () => api<{ data: Overview }>('/reporting/overview'), refetchInterval: REFRESH_MS });
  const conversations = useQuery({ queryKey: ['conversations', 'latest'], queryFn: () => api<{ data: ConversationSummary[] }>(`/channels/conversations?page_size=${RECENT_CONVERSATIONS}`), refetchInterval: REFRESH_MS });
  const rules = useQuery({ queryKey: ['rules'], queryFn: () => api<{ data: unknown[]; active_policy: ActivePolicy }>('/rules') });
  const pics = useQuery({ queryKey: ['pic'], queryFn: () => api<PicList>('/pic') });
  const knowledge = useQuery({ queryKey: ['knowledge'], queryFn: () => api<{ data: Array<{ processing_status: string; status?: string }> }>('/knowledge') });
  const testing = useQuery({ queryKey: ['testing-mode'], queryFn: () => api<{ data: TestingMode }>('/settings/testing-mode') });

  const data = overview.data?.data;
  const policy = rules.data?.active_policy;
  const refresh = () => Promise.all([overview.refetch(), conversations.refetch(), rules.refetch(), pics.refetch(), knowledge.refetch(), testing.refetch()]);

  return <div className="flex flex-col gap-4">
    <div className="flex flex-wrap items-center gap-3">
      <p className="m-0 min-w-0 flex-1 text-body text-muted">Today since 00:00 WIB. Problems cover the last 24 hours.</p>
      <span className="flex items-center gap-2 text-small text-muted" role="status">
        <span aria-hidden="true" className={cn('h-1.5 w-1.5 rounded-full', overview.isError ? 'bg-status-red' : 'bg-status-emerald')}/>
        {overview.isError ? 'Not updating' : `Updated ${formatClock(data?.generated_at)}`}
      </span>
      <Button variant="outline" icon={RefreshCw} loading={overview.isFetching} onClick={() => void refresh()} disabled={overview.isFetching} aria-label="Refresh overview">
        Refresh
      </Button>
    </div>

    <Notices testing={testing.data?.data} policy={policy}/>

    {overview.isError
      ? <Card><Empty title="Overview unavailable" body={overview.error.message}/></Card>
      : !data
        ? <Card className="p-6 text-body text-muted" role="status">Loading today&rsquo;s figures…</Card>
        : <>
          <section className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(200px,1fr))]">
            <StatTile label="New conversations" value={count(data.today.new_conversations)} accent="advance"
              caption={`${count(data.today.inbound_messages)} messages from ${count(data.today.customers)} customers · ${count(data.today.active_conversations)} conversations active`}/>
            <StatTile label="Auto-replied" value={count(data.today.auto_replied)} accent="commit"
              caption={`of ${count(data.today.new_conversations)} new · first reply after ${duration(data.today.reply_seconds_avg)} on average`}/>
            <StatTile label="Reached a PIC" value={count(data.today.forwarded)} accent="emerald"
              caption={`of ${count(data.today.new_conversations)} new${data.today.held_back ? `, ${count(data.today.held_back)} kept back by policy` : ''} · after ${duration(data.today.forward_seconds_avg)}, intake included`}/>
            <StatTile label="Needs manual review" value={count(data.today.needs_manual_review)} accent={data.today.needs_manual_review > 0 ? 'amber' : 'none'}
              caption={`of ${count(data.today.new_conversations)} new · opened with something the AI could not place`}/>
          </section>

          <section className="grid gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
            <Card title="Messages by hour" subtitle="Today, WIB · per message" icon={Activity}>
              {data.today.inbound_messages === 0 && data.today.forwarded === 0
                ? <Empty title="No messages yet today" body="The chart fills in as customer messages arrive."/>
                : <LineChart height={220} series={SERIES}
                  data={data.hourly.map((row) => ({ ...row, label: `${String(row.hour).padStart(2, '0')}:00` }))}
                  ariaLabel={`Messages by hour today: ${count(data.today.inbound_messages)} inbound`}/>}
            </Card>

            <Card title="Categories today" subtitle={`${count(data.today.new_conversations)} conversations started today, one category each`} icon={PieChart}
              actions={<ButtonLink to="/reporting" variant="ghost" size="sm" iconRight={ArrowRight}>Reporting</ButtonLink>}>
              {data.today.new_conversations === 0
                ? <Empty title="No conversations yet today" body="Each new conversation is counted once, in the category it was filed under."/>
                : <div className="flex h-full items-center">
                  <DonutChart size={150} centerLabel="Total"
                    data={data.categories_today.map((entry) => ({ label: entry.category, value: entry.total, color: categoryColor(entry.category) }))}
                    ariaLabel="Conversations started today by category"/>
                </div>}
            </Card>
          </section>

          <section className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
            <Attention attention={data.attention}/>
            <LatestConversations query={conversations}/>
          </section>

          <section className="grid gap-4 lg:grid-cols-2">
            <Card title="Sessions right now" subtitle="Where the open conversations stand" icon={Hourglass}>
              <div className="flex flex-col gap-2">
                <Row label="Collecting details" hint="The assistant is still asking its questions" value={data.sessions.collecting} tone="commit"/>
                <Row label="With the PIC" hint={`Handed over, follow-ups relayed · active in the last ${data.sessions.open_session_days} days`} value={data.sessions.with_pic} tone="emerald"/>
                <Row label="Quiet after contact" hint={data.sessions.quiet_window_hours > 0
                  ? `The customer has the PIC contact and wrote in the last ${data.sessions.quiet_window_hours}h; only complaints and warnings are answered`
                  : 'Quiet window is switched off'} value={data.sessions.quiet_after_contact} tone="neutral"/>
                <Row label="Taken over" hint="An admin is answering from the dashboard; the bot is silent until the session closes"
                  value={data.sessions.taken_over ?? 0} tone={(data.sessions.taken_over ?? 0) > 0 ? 'advance' : 'neutral'}/>
                <Row label="Waiting to be handled" hint={`Open, not yet handed over · active in the last ${data.sessions.open_session_days} days`} value={data.sessions.active}
                  tone={data.sessions.active > 0 ? 'amber' : 'neutral'}/>
                <Row label="PIC contact shared today" hint="Conversations that ended today with the PIC's contact" value={data.today.contacts_shared} tone="neutral"/>
              </div>
            </Card>

            <SystemStatus data={data} policy={policy} rulesError={rules.isError} pics={pics.data} picsError={pics.isError}
              knowledge={knowledge.data?.data} knowledgeError={knowledge.isError} testing={testing.data?.data}/>
          </section>
        </>}

    {/* Without today's figures the latest conversations are still worth showing on their own. */}
    {(overview.isError || !data) && <LatestConversations query={conversations}/>}
  </div>;
}

/** Things that change what every number below means, shown before the numbers. */
function Notices({ testing, policy }: { testing?: TestingMode; policy?: ActivePolicy }) {
  const notices: ReactNode[] = [];
  if (testing?.enabled) {
    notices.push(<Alert key="testing" tone="warning" title="Testing mode is on">
      Only the {testing.numbers.length} allowlisted number{testing.numbers.length === 1 ? '' : 's'} are processed; every other customer is ignored. <Link to="/settings" className="font-medium text-ink underline">Settings</Link>
    </Alert>);
  }
  if (policy?.degraded_reason) {
    notices.push(<Alert key="policy" tone="critical" title="The published routing policy could not be loaded">
      The assistant is running on the rule files instead: {policy.degraded_reason} <Link to="/rules" className="font-medium text-ink underline">Category routing</Link>
    </Alert>);
  }
  return notices.length ? <div className="flex flex-col gap-2">{notices}</div> : null;
}

function Attention({ attention }: { attention: Overview['attention'] }) {
  const alerts = attention.alerts ?? [];
  const alerted = attention.customer_alerts ?? 0;
  const items: Array<{ label: string; hint: string; value: number; tone: PillTone }> = [
    { label: 'Customer needs a person', hint: 'A complaint, a warning label or an unread message after the PIC contact was sent', value: alerted, tone: 'red' },
    { label: 'Auto-reply failed', hint: 'The customer did not get the reply', value: attention.reply_failed, tone: 'red' },
    { label: 'Forward failed', hint: 'Delivery to the PIC failed', value: attention.forward_failed, tone: 'red' },
    { label: 'No PIC to forward to', hint: 'UNROUTED: no active PIC on the desk or General PIC', value: attention.unrouted, tone: 'red' },
    { label: 'Not processed yet', hint: 'Customer messages older than 2 minutes with no result; check the worker', value: attention.unprocessed, tone: 'amber' },
    { label: 'Needs manual review', hint: 'The classifier could not place it confidently', value: attention.needs_manual_review, tone: 'amber' },
  ];
  const total = items.reduce((sum, item) => sum + item.value, 0);
  return <Card title="Needs attention" subtitle="Last 24 hours" icon={AlertTriangle}
    actions={total === 0 ? <StatusPill tone="emerald" dot>All clear</StatusPill> : <StatusPill tone="amber" dot>{count(total)} open</StatusPill>}>
    <div className="flex flex-col gap-2">{items.map((item) =>
      <Row key={item.label} label={item.label} hint={item.hint} value={item.value} tone={item.value > 0 ? item.tone : 'neutral'}/>)}
    </div>
    {alerts.length > 0 && <div className="mt-3">
      <div className="text-label text-muted">{alerted > alerts.length ? `Newest ${alerts.length} of ${alerted} that need a person` : 'Conversations that need a person'}</div>
      <ul className="m-0 mt-1 list-none p-0">{alerts.map((alert) => <li key={alert.conversation_id}>
        <Link to={`/conversations/${alert.conversation_id}`}
          className="-mx-2 flex min-h-9 items-center gap-2 rounded-md px-2 text-small text-ink transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus focus-visible:outline-none">
          <span className="min-w-0 flex-1 truncate leading-[1.3]">{alertReasonLabel(alert.reason)}</span>
          {alert.category && <StatusPill tone={categoryTone(alert.category)}>{alert.category}</StatusPill>}
          <span className="shrink-0 text-muted tabular-nums" title={formatTime(alert.at)}>{shortTime(alert.at)}</span>
        </Link>
      </li>)}</ul>
    </div>}
    {total > 0 && <ButtonLink to="/conversations" variant="ghost" size="sm" iconRight={ArrowRight} className="-ml-2 mt-3">
      Open Conversations to see which ones
    </ButtonLink>}
  </Card>;
}

function LatestConversations({ query }: {
  query: { data?: { data: ConversationSummary[] }; isError: boolean; error: Error | null };
}) {
  return <Card title="Latest conversations" icon={MessagesSquare} padding={0}
    actions={<ButtonLink to="/conversations" variant="ghost" size="sm" iconRight={ArrowRight}>All conversations</ButtonLink>}>
    <div className="mt-3 border-t border-hairline">
      {query.isError ? <Empty title="Conversations unavailable" body={query.error?.message}/>
        : !query.data ? <div className="p-4 text-body text-muted" role="status">Loading conversations…</div>
        : query.data.data.length === 0 ? <Empty title="No conversations yet" body="They appear here as soon as a customer writes in."/>
        : <ul className="m-0 list-none p-0">{query.data.data.slice(0, RECENT_CONVERSATIONS).map((conversation) => {
          const session = sessionPresentation(conversation.status);
          const preview = lastMessagePreview(conversation.last_message);
          const letters = initials(conversation.display_name);
          return <li key={conversation.id} className="border-b border-hairline last:border-b-0">
            <Link to={`/conversations/${conversation.id}`}
              className="flex min-h-12 items-center gap-3 px-4 py-1.5 text-ink transition-colors duration-fast hover:bg-hover focus-visible:bg-hover focus-visible:shadow-[inset_3px_0_0_var(--brand-advance)] focus-visible:outline-none">
              <span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-pill bg-subtle text-[11px] font-semibold leading-none text-muted">
                {letters ?? <User size={14}/>}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="truncate text-body font-medium">{conversation.display_name ?? 'Unknown contact'}</span>
                  {conversation.external_id && <span className="hidden shrink-0 font-mono text-caption text-muted sm:inline">{conversation.external_id}</span>}
                </span>
                <span className="block truncate text-small text-muted">{preview ?? '—'}</span>
              </span>
              <span className="hidden shrink-0 items-center gap-2 sm:flex">
                {conversation.category && <StatusPill tone={categoryTone(conversation.category)}>{conversation.category}</StatusPill>}
                {conversation.needs_manual_review && <StatusPill tone="amber">Review</StatusPill>}
                <Badge tone={session.tone} dot>{session.label}</Badge>
              </span>
              <span className="w-[72px] shrink-0 text-right text-small text-muted tabular-nums" title={formatTime(conversation.last_message_at)}>
                {shortTime(conversation.last_message_at)}
              </span>
            </Link>
          </li>;
        })}</ul>}
    </div>
  </Card>;
}

function SystemStatus({ data, policy, rulesError, pics, picsError, knowledge, knowledgeError, testing }: {
  data: Overview; policy?: ActivePolicy; rulesError: boolean; pics?: PicList; picsError: boolean;
  knowledge?: Array<{ processing_status: string; status?: string }>; knowledgeError: boolean; testing?: TestingMode;
}) {
  const unstaffed = pics ? Object.entries(pics.routing).filter(([, chain]) => chain.length === 0).map(([category]) => category) : [];
  const productFallback = pics ? pics.destinations.filter((desk) => desk.kind === 'product' && desk.usable_pic_count === 0).length : 0;
  const activePics = pics ? pics.data.filter((pic) => pic.active && pic.usable).length : 0;
  const documents = (knowledge ?? []).filter((doc) => doc.status !== 'ARCHIVED');
  const ready = documents.filter((doc) => doc.processing_status === 'READY').length;
  const queueBacklog = data.queue.waiting + data.queue.delayed + data.queue.active;

  return <Card title="System status" subtitle="Configuration the assistant is running on" icon={Server}>
    <div className="flex flex-col gap-2">
      <Status icon={ShieldCheck} name="API and database" value="Operational" tone="emerald"/>
      <Status icon={Clock3} name="Message queue"
        value={data.queue.reachable ? (queueBacklog ? `${queueBacklog} in progress` : 'Idle') : 'Unreachable'}
        tone={data.queue.reachable ? 'emerald' : 'red'}
        hint={data.queue.reachable ? `${data.queue.waiting} waiting · ${data.queue.delayed} in quiet period · ${data.queue.active} running${data.queue.failed ? ` · ${data.queue.failed} failed jobs kept` : ''}` : 'Redis did not answer'}/>
      <Status icon={Network} name="Routing policy" to="/rules"
        value={rulesError ? 'Unavailable' : !policy ? '…' : policy.source === 'DATABASE' ? `v${policy.version}` : 'Rule files'}
        tone={rulesError || policy?.degraded_reason ? 'red' : 'emerald'}
        hint={policy?.source === 'DATABASE' && policy.published_at ? `Published ${formatTime(policy.published_at)}${policy.published_by_email ? ` by ${policy.published_by_email}` : ''}` : 'No version published from the dashboard'}/>
      <Status icon={Users} name="PIC coverage" to="/settings"
        value={picsError ? 'Unavailable' : !pics ? '…' : unstaffed.length ? `${unstaffed.length} desk${unstaffed.length === 1 ? '' : 's'} empty` : `${activePics} active PICs`}
        tone={picsError ? 'red' : unstaffed.length ? 'amber' : 'emerald'}
        hint={unstaffed.length ? `No PIC for ${unstaffed.join(', ')}` : productFallback ? `${productFallback} product desk${productFallback === 1 ? '' : 's'} fall back to Sales Umum` : 'Every category has a PIC'}/>
      <Status icon={BookCheck} name="Knowledge base" to="/knowledge"
        value={knowledgeError ? 'Unavailable' : !knowledge ? '…' : `${ready} of ${documents.length} ready`}
        tone={knowledgeError ? 'red' : documents.length > ready ? 'amber' : 'emerald'}/>
      <Status icon={ShieldAlert} name="Testing mode" to="/settings"
        value={!testing ? '…' : testing.enabled ? 'On' : 'Off'} tone={testing?.enabled ? 'amber' : 'neutral'}
        hint={testing?.enabled ? 'Only allowlisted numbers are processed' : 'Every customer is processed'}/>
    </div>
  </Card>;
}

/** A bordered reminder row: label and hint on the left, the count in a pill on the right. */
function Row({ label, hint, value, tone }: { label: string; hint: string; value: number; tone: PillTone }) {
  return <div className="flex items-center gap-3 rounded-md border border-hairline px-3 py-2.5">
    <div className="min-w-0 flex-1">
      <div className="text-body font-medium text-ink">{label}</div>
      <div className="text-small text-muted">{hint}</div>
    </div>
    <StatusPill tone={tone} className="tabular-nums">{count(value)}</StatusPill>
  </div>;
}

function Status({ icon: Icon, name, value, tone, hint, to }: {
  icon: LucideIcon; name: string; value: string; tone: PillTone; hint?: string; to?: string;
}) {
  const body = <div className={cn('flex items-center gap-3 rounded-md border border-hairline px-3 py-2.5', to && 'transition-colors duration-fast hover:bg-hover')}>
    <Icon size={16} aria-hidden="true" className="shrink-0 text-muted"/>
    <div className="min-w-0 flex-1">
      <div className="text-body font-medium text-ink">{name}</div>
      {hint && <div className="truncate text-small text-muted" title={hint}>{hint}</div>}
    </div>
    <StatusPill tone={tone}>{value}</StatusPill>
  </div>;
  return to ? <Link to={to} className="block rounded-md focus-visible:shadow-focus focus-visible:outline-none">{body}</Link> : body;
}
