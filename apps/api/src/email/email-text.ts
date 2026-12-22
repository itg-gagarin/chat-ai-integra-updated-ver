import { bareSubject } from './mail-message';

type Language = 'id' | 'en' | 'zh';

const GREETING: Record<Language, (name: string | null) => string> = {
  id: (name) => name ? `Halo ${name},` : 'Halo,',
  en: (name) => name ? `Hello ${name},` : 'Hello,',
  zh: (name) => name ? `${name}，您好：` : '您好：',
};
const CLOSING: Record<Language, string> = { id: 'Salam,\nIntegra Group', en: 'Kind regards,\nIntegra Group', zh: '此致\nIntegra Group' };
const GREETS = /^\s*(halo|hai|hi|hello|dear|yth|kepada|selamat (pagi|siang|sore|malam)|good (morning|afternoon|evening)|assalam|您好|你好|尊敬)/i;

/**
 * The reply as an email: a greeting, unless the text opens with one, and a closing. `language` is
 * the reply's own, so the frame never speaks another one than the words inside it.
 */
export function emailReplyText(text: string, language: string | null | undefined, name: string | null): string {
  const key: Language = language === 'en' || language === 'zh' ? language : 'id';
  const plainName = name && /^[\p{L}\p{M}.' -]{1,60}$/u.test(name) ? name.trim() : null;
  return [GREETS.test(text) ? null : GREETING[key](plainName), text.trim(), CLOSING[key]].filter(Boolean).join('\n\n');
}

export function replySubject(subject: string | null | undefined): string {
  const bare = bareSubject(subject ?? '');
  return bare ? `Re: ${bare}` : 'Re: Integra Group';
}

export function textToHtml(text: string): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">${escaped.replace(/\n/g, '<br>')}</div>`;
}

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
