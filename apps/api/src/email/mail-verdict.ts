import type { ParsedMail } from './mail-message';

/**
 * What a mail is, decided before any model sees it. An automatic mail that is taken for a customer
 * may be answered, and two machines answering each other do not stop, so every doubtful sign here
 * means "leave it alone". Ignored mail is recorded with its reason and listed in Settings.
 */
export type IgnoreReason =
  | 'spam' | 'draft' | 'no_sender' | 'own_mail' | 'staff' | 'automatic' | 'bounce' | 'no_reply' | 'mailing_list' | 'only_copied' | 'unreadable';

export type MailVerdict =
  | { kind: 'customer' }
  /** Integra answered from Gmail; `customers` are the outside addresses it went to. */
  | { kind: 'staff_reply'; customers: string[] }
  | { kind: 'ignore'; reason: IgnoreReason };

export interface VerdictContext {
  /** The connected customer mailbox. */
  mailbox: string;
  /** Other addresses the platform itself sends from (the PIC forward account). */
  own_addresses: readonly string[];
  staff_domains: readonly string[];
  /** The platform already has a conversation for this Gmail thread. */
  known_thread: boolean;
}

/** Set on every mail the platform sends, so its own copy in Sent is recognised. */
export const ASSISTANT_HEADER = 'X-Integra-Assistant';

const NO_REPLY = /^(no|not|do-?not|dont)[-_.]?reply|^noreply|^(notifications?|newsletter|bounces?)([-_.+]|$)/i;
const BOUNCE = /^(mailer-daemon|postmaster)$/i;
const BULK = /^\s*(bulk|list|junk|auto_reply)\s*$/i;

export const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();

/** Whether an address belongs to one of the domains. An entry may also be one whole address. */
export function inDomains(address: string, domains: readonly string[]): boolean {
  const domain = domainOf(address);
  return domains.some((entry) => entry.includes('@') ? entry === address.toLowerCase() : domain === entry || domain.endsWith(`.${entry}`));
}

/**
 * Whether the mail came through one of the company's own Google Groups (info@ delivering into the
 * mailbox). Google marks those as a list, customer mail included, so that mark says nothing here.
 */
function throughOwnGroup(mail: ParsedMail, domains: readonly string[]): boolean {
  const list = mail.headers['list-id']?.match(/<([^<>]+)>/)?.[1]?.toLowerCase() ?? mail.headers['list-id']?.trim().toLowerCase();
  return Boolean(list) && domains.some((entry) => list!.endsWith(`.${entry}`));
}

/** The person who wrote the mail. A company group may put its own address in From and keep the writer aside. */
export function senderOf(mail: ParsedMail, staffDomains: readonly string[]): ParsedMail['from'] {
  if (!mail.from || !inDomains(mail.from.address, staffDomains) || !throughOwnGroup(mail, staffDomains)) return mail.from;
  const original = (mail.headers['x-original-sender'] ?? '').trim().toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+$/.test(original) || inDomains(original, staffDomains)) return mail.from;
  return { address: original, name: mail.from.name?.replace(/^'(.*)' via .*$/i, '$1') ?? null };
}

export function mailVerdict(mail: ParsedMail, context: VerdictContext): MailVerdict {
  const ignore = (reason: IgnoreReason): MailVerdict => ({ kind: 'ignore', reason });
  const { headers, labels } = mail;
  if (labels.includes('DRAFT')) return ignore('draft');
  if (labels.includes('SPAM') || labels.includes('TRASH')) return ignore('spam');
  const sender = senderOf(mail, context.staff_domains);
  if (!sender) return ignore('no_sender');

  const own = sender.address === context.mailbox || context.own_addresses.includes(sender.address);
  if (own && (headers[ASSISTANT_HEADER.toLowerCase()] || /^<(forward|integra)-/.test(mail.message_id ?? ''))) return ignore('own_mail');
  if (context.own_addresses.includes(sender.address) && sender.address !== context.mailbox) return ignore('own_mail');

  const local = sender.address.split('@')[0]!;
  if (BOUNCE.test(local) || headers['return-path']?.trim() === '<>' || /multipart\/report/i.test(headers['content-type'] ?? '')) return ignore('bounce');
  const auto = headers['auto-submitted']?.trim();
  if ((auto && !/^no\b/i.test(auto)) || headers['x-autoreply'] || headers['x-autorespond'] || headers['x-auto-reply']) return ignore('automatic');

  if (own || inDomains(sender.address, context.staff_domains)) {
    // Only mail that reached somebody outside is an answer to a customer; the rest is internal.
    const customers = [...mail.to, ...mail.cc].map((entry) => entry.address)
      .filter((address) => address !== context.mailbox && !inDomains(address, context.staff_domains));
    return customers.length ? { kind: 'staff_reply', customers } : ignore(own ? 'own_mail' : 'staff');
  }

  if (NO_REPLY.test(local)) return ignore('no_reply');
  if (!throughOwnGroup(mail, context.staff_domains)
    && (headers['list-id'] || headers['list-unsubscribe'] || BULK.test(headers.precedence ?? ''))) return ignore('mailing_list');

  // Written to a colleague with the mailbox only in copy: theirs to answer, unless we already are.
  const addressed = (entries: ParsedMail['to']) => entries.some((entry) => entry.address === context.mailbox);
  if (!context.known_thread && addressed(mail.cc) && !addressed(mail.to)
    && mail.to.some((entry) => inDomains(entry.address, context.staff_domains))) return ignore('only_copied');
  return { kind: 'customer' };
}
