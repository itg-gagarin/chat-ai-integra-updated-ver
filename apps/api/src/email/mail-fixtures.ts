import type { GmailMessage, GmailPart } from './mail-message';

/** Invented mail in the shape the Gmail API answers with. Used by the specs only. */
export const MAILBOX = 'info@integra.test';
export const STAFF = ['integra.test'];

const encode = (text: string) => Buffer.from(text, 'utf8').toString('base64url');

export function gmail(input: {
  id?: string; thread?: string; from?: string; to?: string; cc?: string; subject?: string; text?: string; html?: string;
  headers?: Record<string, string>; labels?: string[]; files?: GmailPart[]; at?: number;
} = {}): GmailMessage {
  const headers: Record<string, string> = {
    From: input.from ?? 'Budi Santoso <budi@maju.test>', To: input.to ?? MAILBOX, ...(input.cc ? { Cc: input.cc } : {}),
    Subject: input.subject ?? 'Penawaran pintu', 'Message-ID': `<${input.id ?? 'm1'}@maju.test>`, ...input.headers,
  };
  const body: GmailPart[] = [
    ...(input.html === undefined || input.text !== undefined
      ? [{ partId: '0.0', mimeType: 'text/plain', filename: '', body: { data: encode(input.text ?? 'Kami butuh 200 pintu.') } }] : []),
    ...(input.html !== undefined ? [{ partId: '0.1', mimeType: 'text/html', filename: '', body: { data: encode(input.html) } }] : []),
  ];
  return {
    id: input.id ?? 'm1', threadId: input.thread ?? 't1', labelIds: input.labels ?? ['INBOX'], internalDate: String(input.at ?? Date.now()),
    payload: {
      partId: '', mimeType: 'multipart/mixed', filename: '', headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      parts: [{ partId: '0', mimeType: 'multipart/alternative', filename: '', parts: body }, ...(input.files ?? [])],
    },
  };
}

export const file = (partId: string, filename: string, mimeType: string, size = 90_000, headers: Record<string, string> = {}): GmailPart => ({
  partId, filename, mimeType, headers: Object.entries(headers).map(([name, value]) => ({ name, value })), body: { attachmentId: `a-${partId}`, size },
});
