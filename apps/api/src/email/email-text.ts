import { bareSubject } from './mail-message';

type Language = 'id' | 'en' | 'zh';

const GREETING: Record<Language, (name: string | null) => string> = {
  id: (name) => name ? `Halo ${name},` : 'Halo,',
  en: (name) => name ? `Hello ${name},` : 'Hello,',
  zh: (name) => name ? `${name}，您好：` : '您好：',
};
const CLOSING: Record<Language, string> = { id: 'Salam,', en: 'Best regards,', zh: '此致' };
/** A display name that is a company, a department or a machine is not somebody's first name. */
const NOT_A_PERSON = /\b(?:pt|cv|ud|tbk|ltd|llc|inc|co|corp|gmbh|company|group|team|tim|dept|department|sales|marketing|admin|info|office|hr|hrd|purchasing|support)\b/i;

/** "Clara" from "Clara Wells"; null when the name is not plainly a person's. */
export function firstName(name: string | null | undefined): string | null {
  const plain = name?.trim() ?? '';
  if (!/^[\p{L}\p{M}.' -]{1,60}$/u.test(plain) || NOT_A_PERSON.test(plain)) return null;
  const words = plain.split(/\s+/);
  const first = words.find((word) => word.replace(/\./g, '').length > 1) ?? null;
  return words.length <= 4 ? first : null;
}
const GREETS = /^\s*(halo|hai|hi\b|hello|dear\b|yth|kepada|selamat (pagi|siang|sore|malam)|good (morning|afternoon|evening)|assalam|您好|你好|尊敬)/i;

/**
 * The reply as an email: a greeting, unless the text opens with one, and a closing signed by the
 * team. `language` is the reply's own, so the frame never speaks another one than the words inside it.
 */
export function emailReplyText(text: string, language: string | null | undefined, name: string | null, team = ''): string {
  const key: Language = language === 'en' || language === 'zh' ? language : 'id';
  const closing = [CLOSING[key], team.trim(), 'Integra Group'].filter(Boolean).join('\n');
  return [GREETS.test(text) ? null : GREETING[key](firstName(name)), text.trim(), closing].filter(Boolean).join('\n\n');
}

/** The mail being answered, as mail programs put it under an answer. */
export interface QuotedMail { from: string; from_name: string | null; date: string | null; text: string }

/** Enough of a long mail to recognise it by; the recipient has the whole of it. */
const MAX_QUOTE = 20_000;

function quoteLine(mail: QuotedMail, language: string | null | undefined): string {
  const who = mail.from_name ? `${mail.from_name.replace(/[<>\r\n]/g, '')} <${mail.from}>` : mail.from;
  const at = mail.date ? new Date(mail.date) : null;
  const when = at && Number.isFinite(at.getTime())
    ? new Intl.DateTimeFormat(language === 'id' ? 'id-ID' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' }).format(at) : null;
  if (language === 'id') return when ? `Pada ${when}, ${who} menulis:` : `${who} menulis:`;
  return when ? `On ${when}, ${who} wrote:` : `${who} wrote:`;
}

/** The answer with the mail it answers under it, as plain text and as HTML. */
export function withQuote(text: string, mail: QuotedMail | null, language?: string | null): { text: string; html: string } {
  const quoted = mail?.text.trim().slice(0, MAX_QUOTE);
  if (!mail || !quoted) return { text, html: textToHtml(text) };
  const line = quoteLine(mail, language);
  return {
    text: `${text}\n\n${line}\n${quoted.split('\n').map((entry) => `> ${entry}`).join('\n')}`,
    // Gmail folds what carries its own class names behind "…".
    html: `${textToHtml(text)}<br><div class="gmail_quote"><div class="gmail_attr">${escapeHtml(line)}</div>`
      + `<blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${escapeHtml(quoted)}</blockquote></div>`,
  };
}

export function replySubject(subject: string | null | undefined): string {
  const bare = bareSubject(subject ?? '');
  return bare ? `Re: ${bare}` : 'Re: Integra Group';
}

export function textToHtml(text: string): string {
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">${escapeHtml(text)}</div>`;
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\n/g, '<br>');

/**
 * The prompts were written for WhatsApp. For a message that came by email the same prompt says so,
 * or the model would thank the customer for writing on WhatsApp. Exact phrases only: rules that
 * mention a WhatsApp number stay as they are. A test checks that each phrase still exists.
 */
export const EMAIL_PROMPT_PHRASES: ReadonlyArray<readonly [string, string]> = [
  ['ONE short WhatsApp acknowledgement', 'ONE short email acknowledgement'],
  ['ONE WhatsApp reply', 'ONE email reply'],
  ['You are the WhatsApp assistant', 'You are the email assistant'],
  ['Plain WhatsApp text only', 'Plain email text only, without a greeting line, because the system adds one'],
  ['one inbound WhatsApp message', 'one inbound email'],
  ['one WhatsApp message', 'one email'],
];

export function promptForEmail(system: string): string {
  return EMAIL_PROMPT_PHRASES.reduce((text, [from, to]) => text.replaceAll(from, to), system);
}
