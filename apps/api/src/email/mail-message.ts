/**
 * A Gmail API message (`format=full`) read into the few facts the email channel needs. Pure: no
 * network, no database. Google decodes the transfer encoding of every part, so there is no MIME
 * parser here, only headers, text parts and attachment descriptions.
 */

export interface GmailPart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
}

export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  historyId?: string;
  /** Milliseconds since the epoch, as text: when Gmail received the message. */
  internalDate?: string;
  payload?: GmailPart;
}

export interface MailAddress { address: string; name: string | null }

export type MailFileType = 'image' | 'video' | 'audio' | 'document';
export interface MailFile { part_id: string; filename: string; mime_type: string; size: number; type: MailFileType }

export interface ParsedMail {
  gmail_id: string;
  thread_id: string;
  labels: string[];
  received_at: Date;
  from: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  reply_to: MailAddress | null;
  subject: string;
  message_id: string | null;
  references: string[];
  /** Lower-cased header names; the first value wins. */
  headers: Record<string, string>;
  text: string;
  files: MailFile[];
}

/** HTML beyond this is a newsletter, not a customer writing; the rest of it is not read. */
const MAX_HTML = 300_000;
const MAX_TEXT = 200_000;
const MAX_HEADER = 20_000;
/** An inline picture smaller than this is a logo or an icon in a signature. */
const SIGNATURE_IMAGE_BYTES = 30_000;
const MESSAGE_ID = /<[^<>\s]+>/g;

function headerMap(part: GmailPart | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  for (const { name, value } of part?.headers ?? []) {
    const key = name.toLowerCase();
    if (!(key in map)) map[key] = value;
  }
  return map;
}

function decodeBytes(bytes: Buffer, charset?: string | null): string {
  // Google's own clients expect UTF-8 here. A body that is not valid UTF-8 is read in the charset
  // it declares, so an older mail program's Chinese or Indonesian text is not turned into noise.
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try { return new TextDecoder(charset?.trim() || 'windows-1252').decode(bytes); } catch { return bytes.toString('latin1'); }
  }
}

/** `=?utf-8?B?…?=` words in a header, in case Google passes one on undecoded. */
export function decodeHeader(value: string | undefined): string {
  return (value ?? '').slice(0, MAX_HEADER)
    .replace(/(\?=)\s+(=\?)/g, '$1$2')
    .replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_all, charset: string, kind: string, data: string) => decodeBytes(
      kind.toLowerCase() === 'b' ? Buffer.from(data, 'base64')
        : Buffer.from(data.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_hex, code: string) => String.fromCharCode(parseInt(code, 16))), 'latin1'),
      charset,
    ))
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
}

/** "Budi, PT Maju" <budi@maju.id>, sari@x.id: a comma inside quotes does not split. */
export function parseAddresses(value: string | undefined): MailAddress[] {
  const entries: string[] = [];
  let current = '';
  let quoted = false;
  let angled = false;
  for (const char of (value ?? '').slice(0, MAX_HEADER)) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === '<') angled = true;
    else if (!quoted && char === '>') angled = false;
    if (char === ',' && !quoted && !angled) { entries.push(current); current = ''; } else current += char;
  }
  entries.push(current);
  return entries.flatMap((entry) => {
    const angle = entry.lastIndexOf('<');
    const address = (angle >= 0 ? entry.slice(angle + 1).split('>')[0]! : entry).trim().toLowerCase();
    if (!/^[^\s@<>"]+@[^\s@<>"]+$/.test(address)) return [];
    const name = angle >= 0 ? decodeHeader(entry.slice(0, angle).replace(/"/g, '')) : '';
    return [{ address, name: name && name.toLowerCase() !== address ? name.slice(0, 200) : null }];
  });
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Removes every `open…close` stretch. A scan, not a pattern: a crafted mail must not be able to stall the server. */
function without(html: string, open: string, close: string): string {
  const lower = html.toLowerCase();
  const kept: string[] = [];
  let at = 0;
  for (;;) {
    const start = lower.indexOf(open, at);
    const end = start < 0 ? -1 : lower.indexOf(close, start + open.length);
    if (end < 0) { kept.push(html.slice(at)); return kept.join(''); }
    kept.push(html.slice(at, start));
    at = end + close.length;
  }
}

/** Readable text from an HTML body, used only when the mail has no plain-text part. */
export function htmlToText(html: string): string {
  let body = without(html.slice(0, MAX_HTML), '<!--', '-->');
  for (const tag of ['style', 'script', 'title']) body = without(body, `<${tag}`, `</${tag}>`);
  return body
    .replace(/[\r\n\t ]+/g, ' ')
    .replace(/<(\/?)([a-z][a-z0-9]{0,15})\b[^<>]*>/gi, (_tag, closing: string, name: string) => {
      const tag = name.toLowerCase();
      if (closing) return /^(p|div|tr|li|h[1-6]|table|blockquote|ul|ol)$/.test(tag) ? '\n' : tag === 'td' ? ' ' : '';
      return tag === 'br' || tag === 'hr' ? '\n' : tag === 'li' ? '\n- ' : '';
    })
    .replace(/<[!?\/][^<>]*>/g, '')
    .replace(/&(#x?[0-9a-f]{1,8}|[a-z]{2,10});/gi, (all, code: string) => {
      if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? all;
      const point = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
    });
}

function tidy(text: string): string {
  return text.slice(0, MAX_TEXT).replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')
    .split('\n').map((line) => line.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const charsetOf = (part: GmailPart) => /charset="?([^";\s]+)/i.exec(headerMap(part)['content-type'] ?? '')?.[1];

function fileType(mime: string): MailFileType {
  const kind = mime.split('/')[0];
  return kind === 'image' || kind === 'video' || kind === 'audio' ? kind : 'document';
}

export function parseGmailMessage(message: GmailMessage): ParsedMail {
  const headers = headerMap(message.payload);
  const plain: string[] = [];
  const html: string[] = [];
  const files: MailFile[] = [];

  const walk = (part: GmailPart | undefined) => {
    if (!part) return;
    const mime = (part.mimeType ?? '').toLowerCase();
    const filename = decodeHeader(part.filename);
    // A forwarded or bounced mail attached as a whole is one file, not text of this mail.
    if (filename || part.body?.attachmentId || mime === 'message/rfc822') {
      const size = part.body?.size ?? 0;
      const own = headerMap(part);
      const inline = Boolean(own['content-id']) && !/^\s*attachment/i.test(own['content-disposition'] ?? '');
      const skipped = (inline && mime.startsWith('image/') && size < SIGNATURE_IMAGE_BYTES)
        || mime === 'text/calendar' || mime.startsWith('application/pkcs7') || mime === 'application/pgp-signature';
      if (!skipped && part.partId) {
        files.push({ part_id: part.partId, filename: filename || (mime === 'message/rfc822' ? 'email.eml' : 'lampiran'), mime_type: mime || 'application/octet-stream', size, type: fileType(mime) });
      }
      return;
    }
    if (part.body?.data && (mime === 'text/plain' || mime === 'text/html')) {
      (mime === 'text/plain' ? plain : html).push(decodeBytes(Buffer.from(part.body.data, 'base64url'), charsetOf(part)));
    }
    for (const child of part.parts ?? []) walk(child);
  };
  walk(message.payload);

  const plainText = tidy(plain.join('\n\n'));
  return {
    gmail_id: message.id,
    thread_id: message.threadId,
    labels: message.labelIds ?? [],
    received_at: new Date(Number(message.internalDate) || Date.now()),
    from: parseAddresses(headers.from)[0] ?? null,
    to: parseAddresses(headers.to),
    cc: parseAddresses(headers.cc),
    reply_to: parseAddresses(headers['reply-to'])[0] ?? null,
    subject: decodeHeader(headers.subject).slice(0, 300),
    message_id: headers['message-id']?.match(MESSAGE_ID)?.[0] ?? null,
    references: headers.references?.match(MESSAGE_ID)?.slice(-20) ?? [],
    headers,
    text: plainText || tidy(htmlToText(html.join('\n'))),
    // Documents first: a CV or a drawing says more about a mail than the photo beside it.
    files: files.sort((a, b) => Number(b.type === 'document') - Number(a.type === 'document')),
  };
}

/** The subject without "Re:", "Fwd:", "Bls:" and their stacks. */
export function bareSubject(subject: string): string {
  return subject.replace(/^(\s*(re|fw|fwd|bls|tr|回复|转发|答复)\s*(\[\d+\])?\s*[:：])+/i, '').trim();
}
