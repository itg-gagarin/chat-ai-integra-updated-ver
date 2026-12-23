/**
 * The form side of Settings, Email channel. Mirrors the server's EmailChannelSchema
 * (apps/api/src/email/email-channel.controller.ts).
 */
export type EmailMode = 'off' | 'read_only' | 'live';
export type EmailLevel = 'forward' | 'reply';
export type EmailChannelForm = { mode: EmailMode; staff_domains: string[] | null; categories: Record<string, EmailLevel> };

export const EMAIL_MODES: Array<{ id: EmailMode; label: string; hint: string }> = [
  { id: 'off', label: 'Off', hint: 'The mailbox is not read.' },
  { id: 'read_only', label: 'Read only', hint: 'Mail is read and sorted. Nothing is sent; each message shows what would have gone out.' },
  { id: 'live', label: 'Live', hint: 'Mail is forwarded and answered as set below.' },
];

export const EMAIL_LEVELS: Array<{ value: EmailLevel | 'none'; label: string }> = [
  { value: 'none', label: 'Nothing is sent' }, { value: 'forward', label: 'Forward to the PIC' }, { value: 'reply', label: 'Forward and reply' },
];

export const MAX_STAFF_DOMAINS = 30;
const DOMAIN = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

export function normalizeDomain(raw: string): string {
  return raw.trim().toLowerCase().replace(/^@/, '').replace(/\.$/, '');
}

export function domainProblem(raw: string, domains: readonly string[]): string | null {
  const domain = normalizeDomain(raw);
  if (!DOMAIN.test(domain)) return 'Enter a domain, such as integragroup.co.id';
  if (domains.includes(domain)) return 'Already in the list';
  return domains.length >= MAX_STAFF_DOMAINS ? `Add at most ${MAX_STAFF_DOMAINS} domains` : null;
}

export function withLevel(categories: Record<string, EmailLevel>, code: string, level: EmailLevel | 'none'): Record<string, EmailLevel> {
  const { [code]: _old, ...rest } = categories;
  return level === 'none' ? rest : { ...rest, [code]: level };
}

export function sameForm(a: EmailChannelForm, b: EmailChannelForm): boolean {
  const flat = (form: EmailChannelForm) => JSON.stringify([
    form.mode, form.staff_domains, Object.entries(form.categories).sort(([x], [y]) => (x < y ? -1 : 1)),
  ]);
  return flat(a) === flat(b);
}

export type SetupStep = { id: string; label: string; done: boolean; detail?: string; tab?: 'email' | 'pic' };

/** The steps from nothing to a live email channel, in the order they are done. */
export function emailSetup({ channel, sender, pics }: {
  channel: EmailChannelForm & {
    staff_domains_used: string[]; staff_domains_missing: string[]; shared_with_sender: boolean;
    mailbox: { configured: boolean; connected: boolean; last_error: string | null };
  };
  sender: { connected: boolean; last_error: string | null };
  pics: { data: Array<{ routing_key: string; active: boolean; usable: boolean; email: string | null }>; destinations: Array<{ routing_key: string; label: string; kind: string; assignable: boolean }> };
}): SetupStep[] {
  const reached = (key: string) => pics.data.some((pic) => pic.routing_key === key && pic.active && pic.email);
  const empty = pics.destinations.filter((desk) => (desk.kind === 'general' || desk.kind === 'project') && desk.assignable && !reached(desk.routing_key));
  return [
    { id: 'client', label: 'Google client on the server', done: channel.mailbox.configured, detail: 'Set by the server administrator', tab: 'email' },
    { id: 'sender', label: 'Email sender connected', done: sender.connected && !sender.last_error, detail: 'Sends the forwards to PICs', tab: 'email' },
    { id: 'mailbox', label: 'Customer mailbox connected', done: channel.mailbox.connected && !channel.mailbox.last_error && !channel.shared_with_sender,
      detail: channel.shared_with_sender ? 'It is the same account as the sender: connect another one' : 'The address customers write to, connected below' },
    { id: 'domains', label: 'Staff domains complete', done: channel.staff_domains_used.length > 0 && !channel.staff_domains_missing.length,
      detail: channel.staff_domains_missing.length ? `Missing: ${channel.staff_domains_missing.join(', ')}` : 'Added below' },
    { id: 'pics', label: 'Every team has a PIC with an email', done: !empty.length, detail: `Missing: ${empty.map((desk) => desk.label).join(', ')}`, tab: 'pic' },
    { id: 'read', label: 'Read only for a few days', done: channel.mode !== 'off', detail: 'Compare its answers with n8n' },
    { id: 'live', label: 'n8n replies off, then Live', done: channel.mode === 'live' },
  ];
}

const IGNORED: Record<string, string> = {
  automatic: 'Automatic answer', bounce: 'Delivery failure', mailing_list: 'Newsletter or mailing list', no_reply: 'Sender takes no replies',
  spam: 'Spam', draft: 'Draft', staff: 'From staff', own_mail: 'Sent by this platform', only_copied: 'Mailbox was only in copy',
  no_sender: 'No readable sender', unreadable: 'Could not be read',
};

export const ignoredReason = (reason: string) => IGNORED[reason] ?? reason;
