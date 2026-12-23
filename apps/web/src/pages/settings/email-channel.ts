import { t } from '../../i18n/t.ts';
/**
 * The form side of Settings, Email channel. Mirrors the server's EmailChannelSchema
 * (apps/api/src/email/email-channel.controller.ts).
 */
export type EmailMode = 'off' | 'read_only' | 'live';
export type EmailLevel = 'forward' | 'reply';
export type EmailChannelForm = { mode: EmailMode; staff_domains: string[] | null; categories: Record<string, EmailLevel> };

export const EMAIL_MODES: Array<{ id: EmailMode; label: string; hint: string }> = [
  { id: 'off', label: t('Off'), hint: t('The mailbox is not read.') },
  { id: 'read_only', label: t('Read only'), hint: t('Mail is read and sorted. Nothing is sent; each message shows what would have gone out.') },
  { id: 'live', label: t('Live'), hint: t('Mail is forwarded and answered as set below.') },
];

export const EMAIL_LEVELS: Array<{ value: EmailLevel | 'none'; label: string }> = [
  { value: 'none', label: t('Nothing is sent') }, { value: 'forward', label: t('Forward to the PIC') }, { value: 'reply', label: t('Forward and reply') },
];

export const MAX_STAFF_DOMAINS = 30;
const DOMAIN = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

export function normalizeDomain(raw: string): string {
  return raw.trim().toLowerCase().replace(/^@/, '').replace(/\.$/, '');
}

export function domainProblem(raw: string, domains: readonly string[]): string | null {
  const domain = normalizeDomain(raw);
  if (!DOMAIN.test(domain)) return t('Enter a domain, such as integragroup.co.id');
  if (domains.includes(domain)) return t('Already in the list');
  return domains.length >= MAX_STAFF_DOMAINS ? t('Add at most {0} domains', MAX_STAFF_DOMAINS) : null;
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
    { id: 'client', label: t('Google client on the server'), done: channel.mailbox.configured, detail: t('Set by the server administrator'), tab: 'email' },
    { id: 'sender', label: t('Email sender connected'), done: sender.connected && !sender.last_error, detail: t('Sends the forwards to PICs'), tab: 'email' },
    { id: 'mailbox', label: t('Customer mailbox connected'), done: channel.mailbox.connected && !channel.mailbox.last_error && !channel.shared_with_sender,
      detail: channel.shared_with_sender ? t('It is the same account as the sender: connect another one') : t('The address customers write to, connected below') },
    { id: 'domains', label: t('Staff domains complete'), done: channel.staff_domains_used.length > 0 && !channel.staff_domains_missing.length,
      detail: channel.staff_domains_missing.length ? t('Missing: {0}', channel.staff_domains_missing.join(', ')) : t('Added below') },
    { id: 'pics', label: t('Every team has a PIC with an email'), done: !empty.length, detail: t('Missing: {0}', empty.map((desk) => desk.label).join(', ')), tab: 'pic' },
    { id: 'read', label: t('Read only for a few days'), done: channel.mode !== 'off', detail: t('Compare its answers with n8n') },
    { id: 'live', label: t('n8n replies off, then Live'), done: channel.mode === 'live' },
  ];
}

const IGNORED: Record<string, string> = {
  automatic: t('Automatic answer'), bounce: t('Delivery failure'), mailing_list: t('Newsletter or mailing list'), no_reply: t('Sender takes no replies'),
  spam: t('Spam'), draft: t('Draft'), staff: t('From staff'), own_mail: t('Sent by this platform'), only_copied: t('Mailbox was only in copy'),
  no_sender: t('No readable sender'), unreadable: t('Could not be read'),
};

export const ignoredReason = (reason: string) => IGNORED[reason] ?? reason;
