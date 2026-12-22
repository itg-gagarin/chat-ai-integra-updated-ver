/**
 * The form side of Settings, Email channel. Mirrors the server's EmailChannelSchema
 * (apps/api/src/email/email-channel.controller.ts).
 */
export type EmailMode = 'off' | 'read_only' | 'live';
export type EmailLevel = 'forward' | 'reply';
export type EmailChannelForm = { mode: EmailMode; staff_domains: string[] | null; categories: Record<string, EmailLevel> };

export const EMAIL_MODES: Array<{ id: EmailMode; label: string; hint: string }> = [
  { id: 'off', label: 'Off', hint: 'The mailbox is not read.' },
  { id: 'read_only', label: 'Read only', hint: 'Mail is read and classified. Nothing is sent to anyone; each message shows what would have gone out.' },
  { id: 'live', label: 'Live', hint: 'Mail is forwarded and answered, for the categories switched on below.' },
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

const IGNORED: Record<string, string> = {
  automatic: 'Automatic answer', bounce: 'Delivery failure', mailing_list: 'Newsletter or mailing list', no_reply: 'Sender takes no replies',
  spam: 'Spam', draft: 'Draft', staff: 'From staff', own_mail: 'Sent by this platform', only_copied: 'Mailbox was only in copy',
  no_sender: 'No readable sender', unreadable: 'Could not be read',
};

export const ignoredReason = (reason: string) => IGNORED[reason] ?? reason;
