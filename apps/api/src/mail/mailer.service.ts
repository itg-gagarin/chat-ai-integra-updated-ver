import { Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { ASSISTANT_HEADER } from '../email/mail-verdict';
import { GmailConnectionService, type GmailCredentials } from './gmail-connection.service';

/**
 * The transport for PIC forwards (2026-10-22). Forwards used to leave from the company WhatsApp
 * device at FORWARD_WA_URL; they now reach the PIC's mailbox from the Gmail account connected in
 * Settings, logging in to smtp.gmail.com with an OAuth2 token rather than a password. Customer
 * replies are untouched and still go through the WA gateway.
 *
 * There is no development catcher: every environment sends from whichever account its own
 * Settings connected, and an environment with none connected fails its forwards visibly.
 */
export interface OutgoingMail {
  to: string;
  /**
   * Copies from Settings → Email sender. Only `to` decides whether the send worked: a refused
   * copy is logged and the forward still counts as delivered to the PIC.
   */
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html: string;
  /** `<...@domain>`. Derived from the idempotency key, so a retried forward reuses it. */
  message_id: string;
  /** The first forward of the same conversation to the same PIC, so Gmail keeps one thread. */
  in_reply_to?: string | null;
  /** The whole chain, oldest first, for a mail that answers a customer's. Defaults to `in_reply_to`. */
  references?: string[];
  headers?: Record<string, string>;
  attachments?: Array<{ filename: string; content: Buffer; contentType: string }>;
}

export interface SentMail {
  message_id: string;
  /** The SMTP status code of the final answer, 250 when accepted. */
  response_code: number | null;
}

const GMAIL_HOST = 'smtp.gmail.com';
const GMAIL_PORT = 465;
const SEND_ATTEMPTS = 3;
const DEFAULT_SENDER_NAME = 'Integra Assistant';
/** Message-IDs minted before any account is connected; such a send fails anyway. */
const FALLBACK_DOMAIN = 'integra.local';
/** A network fault or a server that will not talk yet. Anything else is the server's final answer. */
const TRANSIENT_CODES = new Set(['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEOUT']);

/** nodemailer lists a refused recipient as the address itself, or as `{ address }`. */
function recipientAddress(entry: unknown): string {
  const address = typeof entry === 'string' ? entry : (entry as { address?: unknown } | null)?.address;
  return typeof address === 'string' ? address.trim().toLowerCase() : '';
}

/** Enough of an address to tell which one it was in a log, not enough to harvest: `ma***@integra.test`. */
export function maskAddress(address: string): string {
  const at = address.lastIndexOf('@');
  if (at < 0) return '***';
  return `${address.slice(0, Math.min(2, at))}***${address.slice(at)}`;
}

@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private transporter?: { key: string; transport: Transporter };

  constructor(@Optional() private readonly gmail?: GmailConnectionService) {}

  /** Where forwards go, as recorded on delivery_attempts.endpoint. */
  endpoint(): string {
    return `smtp://${GMAIL_HOST}:${GMAIL_PORT}`;
  }

  /** The domain of the sending address, used to mint Message-IDs that look like ours. */
  async messageIdDomain(): Promise<string> {
    return (await this.gmail?.senderEmail())?.split('@')[1] ?? FALLBACK_DOMAIN;
  }

  protected senderName(): string {
    return process.env.FORWARD_EMAIL_NAME?.trim() || DEFAULT_SENDER_NAME;
  }

  async send(mail: OutgoingMail): Promise<SentMail> {
    if (!this.gmail) throw new ServiceUnavailableException('Gmail sender is not configured on this server');
    const credentials = await this.gmail.credentials();
    const name = this.senderName();
    let lastError: unknown;
    for (let attempt = 0; attempt < SEND_ATTEMPTS; attempt += 1) {
      try {
        const info = await this.transport(credentials).sendMail({
          // Gmail sends as the account that logged in; any other From would be rewritten anyway.
          from: `${name} <${credentials.email}>`,
          to: mail.to,
          ...(mail.cc?.length ? { cc: mail.cc } : {}),
          ...(mail.bcc?.length ? { bcc: mail.bcc } : {}),
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          messageId: mail.message_id,
          ...(mail.in_reply_to ? { inReplyTo: mail.in_reply_to, references: mail.references?.length ? mail.references : [mail.in_reply_to] } : {}),
          headers: { [ASSISTANT_HEADER]: '1', ...mail.headers },
          attachments: mail.attachments ?? [],
        });
        // Gmail answers per recipient. Only the PIC in `to` decides the outcome: a refused copy
        // must not fail the forward, or push it to the next PIC who never had a problem.
        const rejected = (info.rejected ?? []).map(recipientAddress).filter(Boolean);
        const to = mail.to.trim().toLowerCase();
        if (rejected.includes(to)) throw Object.assign(new Error(`SMTP rejected recipient ${mail.to}`), { responseCode: 550 });
        const copies = rejected.filter((address) => address !== to);
        if (copies.length) this.logger.warn(`Email to ${maskAddress(to)} sent, but SMTP refused the copy to ${copies.map(maskAddress).join(', ')}`);
        await this.gmail.reportSuccess();
        return { message_id: info.messageId ?? mail.message_id, response_code: this.responseCode(info.response) };
      } catch (error) {
        lastError = error;
        if (!this.transient(error)) break;
      }
      if (attempt < SEND_ATTEMPTS - 1) await new Promise((resolve) => setTimeout(resolve, 500 * (2 ** attempt)));
    }

    const detail = this.describe(lastError);
    // A refused token does not fix itself. Settings has to say so, or every forward fails unseen.
    if (this.authFailure(lastError)) await this.gmail.reportAuthFailure(detail);
    this.logger.error(`Email to ${mail.to} failed: ${detail}`);
    throw new ServiceUnavailableException(detail);
  }

  /**
   * Worth another attempt: a 4xx from the server ("try again later", rate limits) or a connection
   * that never formed. A 5xx, a refused token, or a malformed address will answer the same way
   * every time, and the next PIC in the chain should get the message instead.
   */
  private transient(error: unknown): boolean {
    const { responseCode, code } = (error ?? {}) as { responseCode?: number; code?: string };
    if (code === 'EAUTH') return false;
    if (typeof responseCode === 'number') return responseCode >= 400 && responseCode < 500;
    return code ? TRANSIENT_CODES.has(code) : false;
  }

  private authFailure(error: unknown): boolean {
    const { responseCode, code, message } = (error ?? {}) as { responseCode?: number; code?: string; message?: string };
    return code === 'EAUTH' || responseCode === 535 || /invalid_grant|unauthorized_client/i.test(message ?? '');
  }

  private describe(error: unknown): string {
    const { responseCode, code, message } = (error ?? {}) as { responseCode?: number; code?: string; message?: string };
    const reason = (message ?? String(error)).slice(0, 200);
    return `SMTP ${responseCode ?? code ?? 'error'}: ${reason}`;
  }

  private responseCode(response: unknown): number | null {
    const match = typeof response === 'string' ? response.match(/^(\d{3})/) : null;
    return match ? Number(match[1]) : null;
  }

  /** One transport per account and token, so nodemailer keeps reusing the access token it refreshed. */
  private transport(credentials: GmailCredentials): Transporter {
    const key = `${credentials.email}:${credentials.client_id}:${credentials.refresh_token}`;
    if (this.transporter?.key !== key) {
      this.transporter = {
        key,
        transport: nodemailer.createTransport({
          host: GMAIL_HOST, port: GMAIL_PORT, secure: true,
          connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
          auth: {
            type: 'OAuth2',
            user: credentials.email,
            clientId: credentials.client_id,
            clientSecret: credentials.client_secret,
            refreshToken: credentials.refresh_token,
          },
        }),
      };
    }
    return this.transporter.transport;
  }
}
