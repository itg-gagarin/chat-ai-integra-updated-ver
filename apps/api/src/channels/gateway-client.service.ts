import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { pauseGatewayReads } from './gateway-reads';

/**
 * Outbound payload kinds. Only `text` is implemented: the installed gateway
 * The public gateway has a single proven send contract:
 * `POST /public/messages/send { phone_number, channel, message_type, content,
 * whatsapp_phone_number_id }`.
 * The union stays open so outbound media or vCard can be added once the gateway actually proves
 * it supports them — guessing a payload shape here would fail silently against production.
 */
export type OutgoingMessageType = 'text' | 'contact' | 'document' | 'image';

export interface OutgoingMessage {
  to: string;
  type: OutgoingMessageType;
  text: string;
}

/** Statuses worth another attempt. Everything else is the gateway's final answer. */
const RETRYABLE_STATUS = [408, 429, 500, 502, 503, 504];
const REQUEST_ATTEMPTS = 3;

/**
 * A status the gateway will keep returning — a bad token, a malformed payload, an unknown
 * recipient. Retrying cannot change it, so it breaks the loop instead of burning two more
 * attempts, and it reaches the caller naming the actual status: "rejected with 401" sends you
 * to the credentials, "unavailable after retries" sends you hunting a network fault.
 */
class GatewayRejection extends Error {
  constructor(label: string, readonly status: number, readonly detail: string) {
    super(`${label} rejected request with ${status}${detail ? `: ${detail}` : ''}`);
    this.name = 'GatewayRejection';
  }
}

@Injectable()
export class GatewayClientService {
  private readonly logger = new Logger(GatewayClientService.name);

  async send(payload: OutgoingMessage, idempotencyKey: string): Promise<{ status: number; body: unknown }> {
    const baseUrl = process.env.WA_GATEWAY_BASE_URL;
    if (!baseUrl) throw new ServiceUnavailableException('WA_GATEWAY_BASE_URL is not configured');
    const serviceToken = process.env.WA_GATEWAY_SERVICE_TOKEN;
    if (!serviceToken) throw new ServiceUnavailableException('WA_GATEWAY_SERVICE_TOKEN is not configured');
    const whatsappPhoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!whatsappPhoneNumberId) throw new ServiceUnavailableException('WHATSAPP_PHONE_NUMBER_ID is not configured');
    if (payload.type !== 'text') throw new ServiceUnavailableException(`WA Gateway send type '${payload.type}' is not implemented; only 'text' is supported`);

    const requestBody = {
      phone_number: this.phoneNumber(payload.to),
      channel: 'whatsapp',
      message_type: 'text',
      content: payload.text,
      whatsapp_phone_number_id: whatsappPhoneNumberId,
    };

    return this.post(`${baseUrl.replace(/\/$/, '')}/public/messages/send`, serviceToken, requestBody, idempotencyKey, {
      label: 'WA Gateway',
      confirms: (body) => this.confirmsSuccess(body),
      unconfirmed: 'without success=true and data.message_id',
    });
  }

  /**
   * One JSON POST with the retry policy: a transient status or a network error is tried again with
   * back-off, anything else is the endpoint's final answer. PIC forwards used to share it; they
   * leave by email since 2026-10-22 (MailerService).
   */
  private async post(
    url: string, token: string, requestBody: unknown, idempotencyKey: string,
    contract: { label: string; confirms(body: unknown): boolean; unconfirmed: string },
  ): Promise<{ status: number; body: unknown }> {
    let lastError: unknown;
    for (let attempt = 0; attempt < REQUEST_ATTEMPTS; attempt += 1) {
      try {
        const response = await fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify(requestBody), signal: AbortSignal.timeout(15000),
        });
        const body = await response.json().catch(() => ({}));
        if (response.ok && contract.confirms(body)) return { status: response.status, body };
        if (response.ok) {
          lastError = new Error(`${contract.label} returned ${response.status} ${contract.unconfirmed}`);
        } else {
          if (response.status === 429) pauseGatewayReads(response.headers?.get('retry-after'));
          if (!RETRYABLE_STATUS.includes(response.status)) throw new GatewayRejection(contract.label, response.status, this.detail(body));
          lastError = new Error(`${contract.label} transient error ${response.status}`);
        }
      } catch (error) {
        lastError = error;
        if (error instanceof GatewayRejection) break;
      }
      if (attempt < REQUEST_ATTEMPTS - 1) await new Promise((resolve) => setTimeout(resolve, 500 * (2 ** attempt)));
    }

    this.logger.error(lastError);
    throw new ServiceUnavailableException(
      lastError instanceof GatewayRejection ? lastError.message : `${contract.label} unavailable after retries`,
    );
  }

  /** Short, non-sensitive hint from the error body so the log says why the gateway refused. */
  private detail(body: unknown): string {
    if (!body || typeof body !== 'object') return '';
    const value = body as Record<string, unknown>;
    const message = value.message ?? value.error ?? value.detail;
    return typeof message === 'string' ? message.slice(0, 200) : '';
  }

  private confirmsSuccess(body: unknown): boolean {
    if (!body || typeof body !== 'object') return false;
    const record = body as Record<string, unknown>;
    if (record.success !== true || !record.data || typeof record.data !== 'object') return false;
    return typeof (record.data as Record<string, unknown>).message_id === 'string';
  }

  /** The public endpoint expects a phone number, not a WhatsApp JID. */
  private phoneNumber(recipient: string): string {
    const digits = recipient.split('@')[0]!.replace(/\D/g, '');
    if (!digits) throw new ServiceUnavailableException('WA Gateway recipient phone number is invalid');
    return digits;
  }
}
