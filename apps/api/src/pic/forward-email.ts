import { replySubject } from '../email/email-text';
import { bareSubject } from '../email/mail-message';

/**
 * What a forward says and how it is laid out, for the plain and the HTML body. Pure: the service
 * looks everything up, this only arranges it. The words are Indonesian, for the PIC.
 *
 * The order is what a PIC needs next: who and why, what they want, how to answer, then the record.
 */

/** A forward's summary, taken apart. It is stored and shown elsewhere as one text, line by line. */
export interface SummaryParts {
  /** The heading over the collected answers; null when nothing was collected. */
  title: string | null;
  /** Why the questions ended: "pembeli berhenti membalas". */
  ended: string | null;
  fields: Array<[string, string]>;
  missing: string[];
  /** The customer says nobody contacted them. */
  urgent: string | null;
  /** What the customer wrote before, quoted under the checklist. */
  said: string[];
  /** Everything else: the classifier's note, an earlier conversation, why a take-over ended. */
  notes: string[];
}

const HEADER = /^Ringkasan (kebutuhan|informasi) \((?:\d+\/\d+ terisi, )?(.+)\)$/;
const FIELD = /^- ([^:]+): (.*)$/;
const URGENT = /^URGENT: /;
const NOT_SAID = 'belum disebutkan';

export function readSummary(summary: string | null | undefined): SummaryParts {
  const parts: SummaryParts = { title: null, ended: null, fields: [], missing: [], urgent: null, said: [], notes: [] };
  const lines = (summary ?? '').split('\n');
  let listing = false;
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!.trimEnd();
    if (!line.trim()) continue;
    const header = parts.title ? null : HEADER.exec(line);
    if (header) {
      parts.title = header[1] === 'kebutuhan' ? 'Kebutuhan pelanggan' : 'Informasi dari pengirim';
      parts.ended = header[2]!;
      listing = true;
      continue;
    }
    const field = listing ? FIELD.exec(line) : null;
    if (field) {
      if (field[2]!.trim() === NOT_SAID) parts.missing.push(field[1]!);
      else parts.fields.push([field[1]!, field[2]!]);
      continue;
    }
    if (listing && line === 'Pesan sebelumnya:') {
      const quoted = readQuoted(lines, at + 1);
      if (quoted.texts.length) {
        parts.said = quoted.texts;
        at = quoted.end - 1;
        listing = false;
        continue;
      }
    }
    listing = false;
    if (!parts.urgent && URGENT.test(line)) parts.urgent = line.replace(URGENT, '');
    else parts.notes.push(line);
  }
  return parts;
}

/** The messages under "Pesan sebelumnya:", each between quotation marks and possibly several lines long. */
function readQuoted(lines: string[], start: number): { texts: string[]; end: number } {
  const texts: string[] = [];
  let at = start;
  while (at < lines.length && lines[at]!.startsWith('"')) {
    let end = at;
    while (end < lines.length && !(lines[end]!.endsWith('"') && (end > at || lines[end]!.length > 1))) end += 1;
    if (end === lines.length) break;
    texts.push(lines.slice(at, end + 1).join('\n').slice(1, -1));
    at = end + 1;
  }
  return { texts, end: at };
}

const PRODUCT = /\b(?:produk|barang|item|products?|goods)\b/i;
const QUANTITY = /\b(?:jumlah|kuantitas|quantity|qty)\b/i;
const MAX_TOPIC = 80;

/**
 * What the conversation is about, for the subject line: the customer's own subject on email, the
 * product and quantity from the Sales checklist on WhatsApp. Null when neither names anything. The
 * answers are found by the label they carry in the summary, which Settings may reword.
 */
export function forwardTopic(byEmail: boolean, subject: string | null, summary: string | null | undefined): string | null {
  const { fields } = readSummary(summary);
  const answer = (label: RegExp) => fields.find(([name]) => label.test(name))?.[1].trim();
  const product = answer(PRODUCT);
  const words = byEmail ? bareSubject(subject ?? '') : product ? [product, answer(QUANTITY)].filter(Boolean).join(', ') : '';
  const topic = words.replace(/\s+/g, ' ').trim();
  if (!topic) return null;
  const line = topic.length > MAX_TOPIC ? `${topic.slice(0, MAX_TOPIC - 1).trimEnd()}…` : topic;
  return line.charAt(0).toUpperCase() + line.slice(1);
}

export interface ForwardLine { from: 'customer' | 'assistant' | 'staff'; name: string; text: string; at: Date | null }
/** One file, or one remark about a file. */
export interface ForwardFileLine { text: string; link: string | null }

export interface ForwardContent {
  category: string;
  /** The product team, when there is one. */
  team: string | null;
  pic_name: string;
  customer: string;
  /** Their number or address; null when the category hides it. */
  contact: string | null;
  by_email: boolean;
  /** The PIC already has this conversation: only what is new is shown. */
  follow_up: boolean;
  received_at: Date | null;
  /** The customer's own subject, on email. */
  subject: string | null;
  summary: SummaryParts;
  /** Meant for another team that nobody could be reached in. */
  diverted_from: string | null;
  needs_review: boolean;
  /** The newest message, when the conversation below does not already hold it. */
  message: string | null;
  conversation: ForwardLine[];
  /** Messages left out of a long conversation. */
  omitted: number;
  files: ForwardFileLine[];
  /** Files sent before the customer explained them. */
  earlier_files: string | null;
  chat_link: string | null;
  dashboard_link: string | null;
  mailbox: string | null;
  hidden_note: string | null;
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

const WHEN = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const when = (at: Date): string => `${WHEN.format(at)} WIB`;

/** Opens a mail to the customer in their own subject, with the mailbox in copy: how the platform learns of the answer. */
export function answerByEmailLink(address: string, mailbox: string | null, subject: string | null): string {
  const query = [
    ...(mailbox ? [`cc=${encodeURIComponent(mailbox)}`] : []),
    ...(subject ? [`subject=${encodeURIComponent(replySubject(subject))}`] : []),
  ].join('&');
  return `mailto:${encodeURIComponent(address)}${query ? `?${query}` : ''}`;
}

/** The facts under the heading, shared by both bodies. */
function facts(content: ForwardContent): Array<[string, string]> {
  return [
    ...(content.contact ? [[content.by_email ? 'Email' : 'WhatsApp', content.contact] as [string, string]] : []),
    ...(content.subject ? [['Subjek', content.subject] as [string, string]] : []),
    ...(content.team ? [['Tim', content.team] as [string, string]] : []),
    ...(content.received_at ? [['Diterima', when(content.received_at)] as [string, string]] : []),
    ['Untuk', content.pic_name],
  ];
}

/** What the PIC must know before anything else. */
function notices(content: ForwardContent): string[] {
  return [
    ...(content.summary.urgent ? [`URGENT: ${content.summary.urgent}`] : []),
    ...(content.diverted_from ? [`Catatan: dialihkan dari tim ${content.diverted_from} karena tidak ada PIC yang bisa dihubungi di sana`] : []),
    ...(content.needs_review ? ['Perlu tinjauan manual: AI tidak yakin dengan kategori pesan ini'] : []),
  ];
}

const heading = (content: ForwardContent): string => `${content.follow_up ? 'Pesan lanjutan' : 'Pesan baru'} dari ${content.customer}`;

const omittedNote = (count: number): string => `${count} pesan sebelumnya ada di dashboard.`;

const FOOTER = 'Email otomatis dari ITG-Assistant. Balasan ke email ini tidak sampai ke pelanggan.';

function howToAnswer(content: ForwardContent): string {
  if (content.hidden_note) return content.hidden_note;
  if (!content.by_email) return 'Hubungi pelanggan lewat WhatsApp.';
  return `Tulis langsung ke alamat pelanggan${content.mailbox ? ` dan tetap CC ${content.mailbox}, supaya asisten tahu Anda sudah menjawab` : ''}.`;
}

export function forwardText(content: ForwardContent): string {
  const { summary } = content;
  const section = (title: string, lines: string[]): string[] => (lines.length ? ['', title.toUpperCase(), ...lines] : []);
  return [
    `[${content.category}] ${heading(content)}`,
    ...notices(content),
    ...facts(content).map(([label, value]) => `${label}: ${value}`),
    ...section('Ringkasan', summary.notes),
    ...section(summary.title ?? '', [
      ...summary.fields.map(([label, value]) => `- ${label}: ${value}`),
      ...(summary.missing.length ? [`Belum disebutkan: ${summary.missing.join(', ')}`] : []),
      ...(summary.ended ? [`Status: ${summary.ended}`] : []),
    ]),
    ...section('Lampiran', [
      ...content.files.map((file) => `- ${file.text}${file.link ? `: ${file.link}` : ''}`),
      ...(content.earlier_files ? [content.earlier_files] : []),
    ]),
    ...section('Balas', [
      ...(content.chat_link ? [content.by_email
        ? `Balas pelanggan lewat email: ${content.contact}${content.mailbox ? `, dengan CC ${content.mailbox}` : ''}`
        : `Chat pelanggan di WhatsApp Web: ${content.chat_link}`] : []),
      ...(content.dashboard_link ? [`Buka di dashboard: ${content.dashboard_link}`] : []),
    ]),
    ...section('Isi pesan', content.message === null ? [] : [content.message]),
    ...section('Percakapan', [
      ...(content.omitted ? [omittedNote(content.omitted)] : []),
      ...content.conversation.map((line) => `${line.name}${line.at ? ` (${when(line.at)})` : ''}:\n${line.text}\n`),
    ]),
    '',
    `${FOOTER} ${howToAnswer(content)}`,
  ].join('\n');
}

const INK = '#1f2937';
const MUTED = '#5b6472';
const LINE = '#e5e7eb';
const GREEN = '#2f6b4f';
const TABLE = '<table role="presentation" cellpadding="0" cellspacing="0"';

export function forwardHtml(content: ForwardContent): string {
  const { summary } = content;
  const title = (text: string) => `<p style="margin:0 0 8px;font-size:13px;font-weight:bold;color:${GREEN}">${escapeHtml(text)}</p>`;
  const section = (name: string, body: string) => (body ? `<div style="margin:0 0 24px">${title(name)}${body}</div>` : '');
  const rows = (entries: Array<[string, string]>, line = false) => (entries.length ? `${TABLE} style="border-collapse:collapse;width:100%;font-size:14px;line-height:1.5">${entries.map(([label, value]) =>
    `<tr><td style="padding:${line ? '8px' : '3px'} 16px ${line ? '8px' : '3px'} 0;width:150px;color:${MUTED};vertical-align:top;${line ? `border-bottom:1px solid ${LINE}` : ''}">${escapeHtml(label)}</td>`
    + `<td style="padding:${line ? '8px' : '3px'} 0;vertical-align:top;white-space:pre-wrap;${line ? `border-bottom:1px solid ${LINE};font-weight:bold` : ''}">${escapeHtml(value)}</td></tr>`).join('')}</table>` : '');
  const paragraph = (text: string, style = '') => `<p style="margin:0 0 6px;white-space:pre-wrap;${style}">${escapeHtml(text)}</p>`;
  const bubble = (text: string, customer: boolean, head = '') =>
    `<div style="margin:0 0 10px;padding:10px 14px;border-radius:6px;background:${customer ? '#eef6f1' : '#f6f7f8'}">${head}`
    + `<div style="white-space:pre-wrap">${escapeHtml(text)}</div></div>`;
  const button = (href: string, label: string, primary: boolean) =>
    `<td style="border-radius:6px;${primary ? `background:${GREEN}` : 'border:1px solid #cbd2da'}"><a href="${escapeHtml(href)}" target="_blank" style="display:inline-block;padding:10px 18px;color:${primary ? '#ffffff' : INK};${primary ? 'font-weight:bold;' : ''}text-decoration:none;border-radius:6px">${label}</a></td>`;
  const buttons = [
    ...(content.chat_link ? [button(content.chat_link, content.by_email ? 'Balas pelanggan lewat email' : 'Chat pelanggan di WhatsApp Web', true)] : []),
    ...(content.dashboard_link ? [button(content.dashboard_link, 'Buka di dashboard', false)] : []),
  ].join('<td style="width:10px"></td>');

  return [
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:${INK};max-width:640px">`,
    `<p style="margin:0 0 4px;font-size:12px;font-weight:bold;color:${GREEN}">${escapeHtml(content.category)}</p>`,
    `<h2 style="margin:0 0 12px;font-size:20px;line-height:1.3;color:#111827">${escapeHtml(heading(content))}</h2>`,
    ...notices(content).map((notice) => `<p style="margin:0 0 12px;padding:10px 14px;border-radius:6px;background:#fdf1e3;color:#7a3e06">${escapeHtml(notice)}</p>`),
    `<div style="margin:0 0 24px">${rows(facts(content))}</div>`,
    section('Ringkasan', summary.notes.map((note) => paragraph(note)).join('')),
    section(summary.title ?? '', summary.title ? [
      rows(summary.fields, true),
      summary.missing.length ? paragraph(`Belum disebutkan: ${summary.missing.join(', ')}`, `margin-top:8px;color:${MUTED}`) : '',
      summary.ended ? paragraph(`Status: ${summary.ended}`, `margin-top:8px;color:${MUTED}`) : '',
    ].join('') : ''),
    section('Lampiran', [
      ...content.files.map((file) => `<p style="margin:0 0 4px">${escapeHtml(file.text)}${file.link
        ? `: <a href="${escapeHtml(file.link)}" target="_blank" style="color:${GREEN}">buka file</a>` : ''}</p>`),
      ...(content.earlier_files ? [paragraph(content.earlier_files, `color:${MUTED}`)] : []),
    ].join('')),
    buttons ? `${TABLE} style="border-collapse:separate;margin:0 0 28px;font-size:14px;line-height:1.5"><tr>${buttons}</tr></table>` : '',
    section('Isi pesan', content.message === null ? '' : bubble(content.message, true)),
    section('Percakapan', [
      content.omitted ? paragraph(omittedNote(content.omitted), `color:${MUTED}`) : '',
      ...content.conversation.map((line) => bubble(line.text, line.from === 'customer',
        `<div style="margin:0 0 2px;font-size:12px;color:${MUTED}"><b>${escapeHtml(line.name)}</b>${line.at ? ` · ${when(line.at)}` : ''}</div>`)),
    ].join('')),
    `<p style="margin:0;padding-top:12px;border-top:1px solid ${LINE};font-size:12px;color:${MUTED}">${escapeHtml(`${FOOTER} ${howToAnswer(content)}`)}</p>`,
    '</div>',
  ].join('');
}
