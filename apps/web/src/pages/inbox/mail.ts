/**
 * How an email conversation reads in the inbox, laid out the way Gmail does it: decisions only, no
 * React, so they can be tested under Node (mail.test.ts).
 */
import { messageKind, type ConversationSummary, type ThreadMessage } from '../conversation-thread.ts';
import { t } from '../../i18n/t.ts';

/** The first mail is stored with its subject on top, for the classifier. The page shows it as a title. */
export function mailBody(text: string | null | undefined): string {
  return (text ?? '').replace(/^Subject: [^\n]*\n+/, '').trim();
}

export function mailSubject(subject: string | null | undefined): string { return subject?.trim() || t('(no subject)'); }

/** One line of the newest mail, after "You:"-style prefixes and without the subject repeated. */
export function mailSnippet(conversation: Pick<ConversationSummary, 'last_message' | 'mail'>): string {
  const last = conversation.last_message;
  if (!last) return '';
  let text = (last.text ?? '').replace(/\s+/g, ' ').trim();
  const lead = t('Subject: {0}', (conversation.mail?.subject ?? '').replace(/\s+/g, ' ').trim());
  if (text.startsWith(lead)) text = text.slice(lead.length).trim();
  return `${last.agent ? t('Agent: ') : last.role === 'ASSISTANT' ? 'AI: ' : ''}${text}`.trim();
}

/** The customer wrote last: the row is bold, as unread mail is in Gmail. */
export function awaitingAnswer(conversation: Pick<ConversationSummary, 'last_message' | 'status'>): boolean {
  return conversation.last_message?.direction === 'INBOUND' && conversation.status !== 'CLOSED';
}

/**
 * The mails open from the start: the newest, and every customer mail since the last answer. Older
 * ones are one line each until they are clicked.
 */
export function openMails(messages: ReadonlyArray<ThreadMessage>): Set<string> {
  const open = new Set<string>();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    const customer = messageKind(message) === 'customer';
    if (!open.size || customer) open.add(message.id);
    if (!customer) break;
  }
  return open;
}

/** "to info@…, sari@…" on one line: whoever is copied in is named, not only counted. */
export function recipientsLine(to: readonly string[], cc: readonly string[] = [], shown = 3): string {
  const all = [...to, ...cc];
  if (!all.length) return '';
  const rest = all.length - shown;
  return t('to {0}{1}', all.slice(0, shown).join(', '), rest > 0 ? t(' and {0} more', rest) : '');
}

/** The files of a mail by name; a single file is stored as the message's own attachment. */
export function mailFiles(message: Pick<ThreadMessage, 'content'>): string[] {
  const { files, filename } = message.content;
  return files?.length ? files : filename ? [filename] : [];
}

/**
 * The mails folded behind one number, as Gmail does with a long thread: all between the first and the
 * last closed one before the first open mail. Empty when that would hide only one.
 */
export function foldedMails(ids: readonly string[], open: ReadonlySet<string>): string[] {
  const firstOpen = ids.findIndex((id) => open.has(id));
  const between = ids.slice(1, Math.max(1, firstOpen - 1));
  return between.length > 1 ? between : [];
}

/** "3 hours ago" beside a mail's time; empty from a week on, when the date says it better. */
export function ago(value: string | null | undefined, now: Date = new Date()): string {
  const minutes = value ? Math.floor((now.getTime() - new Date(value).getTime()) / 60_000) : NaN;
  if (!Number.isFinite(minutes) || minutes < 0 || minutes >= 7 * 1440) return '';
  if (minutes < 1) return t('just now');
  if (minutes < 60) return minutes === 1 ? t('1 minute ago') : t('{0} minutes ago', minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? t('1 hour ago') : t('{0} hours ago', hours);
  const days = Math.floor(hours / 24);
  return days === 1 ? t('1 day ago') : t('{0} days ago', days);
}
