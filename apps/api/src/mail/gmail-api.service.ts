import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { MediaDownload } from '../pic/media-download';
import type { GmailMessage, GmailPart } from '../email/mail-message';
import { GmailInboxConnection } from './gmail-inbox';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const TIMEOUT_MS = 15_000;
const PAGE_SIZE = 100;

/**
 * A customer's file is not copied out of the mailbox: the message stores where it is, and it is
 * read from Gmail when a PIC is sent it. Google's attachment ids are not used, because they are
 * not documented as lasting; the message id and the part number are.
 */
export const gmailFileUrl = (messageId: string, partId: string) => `gmail://message/${encodeURIComponent(messageId)}/${encodeURIComponent(partId)}`;

export function parseGmailFileUrl(value: string | null | undefined): { message_id: string; part_id: string } | null {
  const match = /^gmail:\/\/message\/([^/?#]+)\/([^/?#]+)$/.exec(value ?? '');
  if (!match) return null;
  try { return { message_id: decodeURIComponent(match[1]!), part_id: decodeURIComponent(match[2]!) }; } catch { return null; }
}

/** Google's answer, with its status, so the caller can tell "gone" from "try again". */
export class GmailApiError extends Error {
  constructor(readonly status: number, detail: string) { super(`Gmail API ${status}: ${detail}`); }
}

export interface HistoryPage { records: Array<{ id: string; message_ids: string[] }>; history_id: string; next: string | null }

/** Reads the connected customer mailbox. It only ever reads: no label, no read mark, no deletion. */
@Injectable()
export class GmailApiService {
  private token: { key: string; value: string; until: number } | null = null;

  constructor(private readonly inbox: GmailInboxConnection) {}

  async profile(): Promise<{ email: string; history_id: string }> {
    const body = await this.get<{ emailAddress: string; historyId: string }>('/profile');
    return { email: body.emailAddress.toLowerCase(), history_id: String(body.historyId) };
  }

  /** Messages added since `start`. Google answers 404 once it no longer keeps that position. */
  async history(start: string, page?: string | null): Promise<HistoryPage> {
    const body = await this.get<{
      history?: Array<{ id: string; messagesAdded?: Array<{ message: { id: string } }> }>; historyId: string; nextPageToken?: string;
    }>('/history', { startHistoryId: start, historyTypes: 'messageAdded', maxResults: String(PAGE_SIZE), ...(page ? { pageToken: page } : {}) });
    return {
      records: (body.history ?? []).map((record) => ({ id: String(record.id), message_ids: (record.messagesAdded ?? []).map((entry) => entry.message.id) })),
      history_id: String(body.historyId), next: body.nextPageToken ?? null,
    };
  }

  /** Ids of the mail received since `since`, newest first as Google lists them. */
  async since(since: Date, page?: string | null): Promise<{ ids: string[]; next: string | null }> {
    const body = await this.get<{ messages?: Array<{ id: string }>; nextPageToken?: string }>('/messages', {
      q: `after:${Math.floor(since.getTime() / 1000)}`, maxResults: String(PAGE_SIZE), ...(page ? { pageToken: page } : {}),
    });
    return { ids: (body.messages ?? []).map((entry) => entry.id), next: body.nextPageToken ?? null };
  }

  /** Null when the message no longer exists. */
  async message(id: string): Promise<GmailMessage | null> {
    try {
      return await this.get<GmailMessage>(`/messages/${encodeURIComponent(id)}`, { format: 'full' });
    } catch (error) {
      if (error instanceof GmailApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** The From lines of every mail in a thread, oldest first; empty when the thread is gone. */
  async threadSenders(id: string): Promise<string[]> {
    try {
      const body = await this.get<{ messages?: Array<{ payload?: { headers?: Array<{ name: string; value: string }> } }> }>(
        `/threads/${encodeURIComponent(id)}`, { format: 'metadata', metadataHeaders: 'From' });
      return (body.messages ?? []).flatMap((entry) => entry.payload?.headers?.find((header) => header.name.toLowerCase() === 'from')?.value ?? []);
    } catch (error) {
      if (error instanceof GmailApiError && error.status === 404) return [];
      throw error;
    }
  }

  /** One attachment, in the shape the WhatsApp download answers with. Never throws. */
  async file(url: string, limit: number): Promise<MediaDownload> {
    const target = parseGmailFileUrl(url);
    if (!target) return { ok: false, reason: 'not_allowed', detail: 'not a Gmail attachment' };
    try {
      const message = await this.message(target.message_id);
      const part = message && findPart(message.payload, target.part_id);
      if (!part) return { ok: false, reason: 'failed', detail: 'the attachment is no longer in the mailbox' };
      if ((part.body?.size ?? 0) > limit) return { ok: false, reason: 'too_large', detail: 'declared size is over the limit' };
      const data = part.body?.data ?? (part.body?.attachmentId
        ? (await this.get<{ data?: string }>(`/messages/${encodeURIComponent(target.message_id)}/attachments/${encodeURIComponent(part.body.attachmentId)}`)).data
        : undefined);
      if (!data) return { ok: false, reason: 'failed', detail: 'Gmail returned no content' };
      const content = Buffer.from(data, 'base64url');
      if (content.length > limit) return { ok: false, reason: 'too_large', detail: 'body is over the limit' };
      return { ok: true, content, contentType: part.mimeType ?? null };
    } catch (error) {
      return { ok: false, reason: 'failed', detail: error instanceof Error ? error.message : String(error) };
    }
  }

  private async get<T>(path: string, query: Record<string, string> = {}): Promise<T> {
    const response = await fetch(`${API}${path}?${new URLSearchParams(query)}`, {
      headers: { Authorization: `Bearer ${await this.accessToken()}` }, signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await response.json().catch(() => ({})) as T & { error?: { message?: string } };
    if (response.status === 401) this.token = null;
    if (!response.ok) throw new GmailApiError(response.status, (body.error?.message ?? 'request refused').slice(0, 200));
    return body;
  }

  private async accessToken(): Promise<string> {
    const credentials = await this.inbox.credentials();
    const key = `${credentials.email}:${credentials.refresh_token}`;
    if (this.token?.key === key && this.token.until > Date.now()) return this.token.value;
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: credentials.client_id, client_secret: credentials.client_secret, refresh_token: credentials.refresh_token, grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await response.json().catch(() => ({})) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
    if (!response.ok || !body.access_token) {
      const detail = `Google token ${response.status}: ${body.error_description ?? body.error ?? 'refused'}`;
      // Only a revoked or expired grant needs a person; anything else passes by itself.
      if (body.error === 'invalid_grant' || body.error === 'unauthorized_client') await this.inbox.reportAuthFailure(detail);
      throw new ServiceUnavailableException(detail);
    }
    this.token = { key, value: body.access_token, until: Date.now() + Math.max(60, (body.expires_in ?? 3600) - 120) * 1000 };
    await this.inbox.reportSuccess();
    return body.access_token;
  }
}

function findPart(part: GmailPart | undefined, id: string): GmailPart | null {
  if (!part) return null;
  if (part.partId === id) return part;
  for (const child of part.parts ?? []) {
    const found = findPart(child, id);
    if (found) return found;
  }
  return null;
}
