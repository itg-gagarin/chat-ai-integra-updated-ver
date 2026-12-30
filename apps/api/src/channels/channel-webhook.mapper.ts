import {
  INCOMING_MESSAGE_TYPES,
  IncomingMessageSchema,
  PublicWaMessageReceivedEventSchema,
  WaGatewayWebhookEventSchema,
  type IncomingMessage,
  type PublicWaMessageReceivedEvent,
  type WaGatewayWebhookEvent,
} from '@integra/shared';

export type ParsedChannelRequest =
  | { kind: 'message'; message: IncomingMessage; source: 'channel-neutral' }
  | { kind: 'message'; message: IncomingMessage; source: 'public-wa-gateway'; event: PublicWaMessageReceivedEvent }
  | { kind: 'message'; message: IncomingMessage; source: 'wa-gateway'; event: Extract<WaGatewayWebhookEvent, { event: 'message' }> }
  | { kind: 'message.ack'; event: Extract<WaGatewayWebhookEvent, { event: 'message.ack' }> }
  | { kind: 'connection.update'; event: Extract<WaGatewayWebhookEvent, { event: 'connection.update' }> }
  | { kind: 'unsupported'; eventType: string };

/** The event names this service knows how to act on. Anything else is acknowledged and dropped. */
const KNOWN_GATEWAY_EVENTS = ['message', 'message.ack', 'connection.update'];

export type NonDirectChat = 'group_chat' | 'broadcast' | 'newsletter';

/**
 * WhatsApp addresses that are not a conversation with one buyer.
 *
 * The suffix is the only thing that distinguishes them, and `senderId` deliberately strips only
 * `@s.whatsapp.net` — so a group id arrives intact and, left alone, becomes a contact row as if
 * the group were a customer. That is not cosmetic: a Sales-looking sentence in a staff group would
 * start an intake and, on leaving it, put a lead that no customer ever sent on a salesperson's
 * desk. Broadcasts and newsletters are the same shape of mistake with the same consequence.
 */
export function nonDirectChat(senderId: string): NonDirectChat | null {
  if (senderId.endsWith('@g.us')) return 'group_chat';
  if (senderId.endsWith('@broadcast')) return 'broadcast';
  if (senderId.endsWith('@newsletter')) return 'newsletter';
  return null;
}

/** Types whose payload is a file the gateway may have stored for us. */
const MEDIA_TYPES = new Set(['image', 'document', 'audio', 'video', 'sticker']);
const MAX_FILENAME = 255;
const MAX_MIME_TYPE = 200;
const MAX_MEDIA_STATUS = 50;
const MAX_LOGGED_TYPE = 40;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** A non-empty, trimmed string, or nothing. */
function text(value: unknown, max?: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return max ? trimmed.slice(0, max) : trimmed;
}

/** An absolute https URL, or nothing. Anything else is treated as no file at all. */
function httpsUrl(value: unknown): string | undefined {
  const candidate = text(value);
  if (!candidate) return undefined;
  try {
    return new URL(candidate).protocol === 'https:' ? candidate : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What WhatsApp itself said about the file, from the Cloud API message the gateway passes on as
 * `raw`: `raw.<type>` holds `mime_type`, `caption` and, for a document, `filename`. Nothing
 * in `raw` is promised, so every field is optional and anything of the wrong shape is ignored.
 */
export function rawMediaDetails(raw: unknown, type: string): { mime_type?: string; filename?: string; caption?: string } {
  if (!isRecord(raw)) return {};
  const part = raw[type];
  if (!isRecord(part)) return {};
  const mimeType = text(part.mime_type, MAX_MIME_TYPE);
  const filename = text(part.filename, MAX_FILENAME);
  const caption = text(part.caption);
  return {
    ...(mimeType ? { mime_type: mimeType } : {}),
    ...(filename ? { filename } : {}),
    ...(caption ? { caption } : {}),
  };
}

/**
 * The attachment fields of a public-API message. The link is kept only when the gateway says it
 * has the file (`media_status` absent or `ok`) and it is https; otherwise the message still goes
 * through and the attachment reads as unavailable downstream, exactly as before.
 */
function publicMessageContent(data: PublicWaMessageReceivedEvent['data']): IncomingMessage['message'] {
  const type = data.message_type;
  if (!MEDIA_TYPES.has(type)) return { type, ...(data.content != null ? { text: data.content } : {}) };

  const details = rawMediaDetails(data.raw, type);
  const status = text(data.media_status, MAX_MEDIA_STATUS);
  const mediaUrl = !status || status === 'ok' ? httpsUrl(data.media_url) : undefined;
  // What the sender wrote: the gateway's own `content`, or else the caption WhatsApp sent with it.
  const body = text(data.content) ? data.content! : details.caption;
  return {
    type,
    ...(body ? { text: body } : {}),
    ...(mediaUrl ? { media_url: mediaUrl } : {}),
    ...(details.mime_type ? { mime_type: details.mime_type } : {}),
    ...(details.filename ? { filename: details.filename } : {}),
    ...(status ? { media_status: status } : {}),
  };
}

function senderId(from: string): string {
  return from.endsWith('@s.whatsapp.net') ? from.slice(0, -'@s.whatsapp.net'.length) : from;
}

export function parseChannelRequest(input: unknown): ParsedChannelRequest {
  if (input && typeof input === 'object' && 'event_type' in input) {
    // An event name we do not handle is not a malformed request. Parsing it would fail validation
    // and answer with an error, which a provider reads as a failed delivery and retries — forever,
    // for something we were never going to act on. Read receipts and status callbacks arrive this
    // way. A payload that claims to be `message.received` is still validated strictly.
    const eventType = (input as { event_type?: unknown }).event_type;
    if (eventType !== 'message.received') {
      return { kind: 'unsupported', eventType: typeof eventType === 'string' ? eventType : 'unknown' };
    }
    // The schema pins `direction` to inbound, so an echo of something we sent would fail validation
    // and be redelivered for ever. It is not malformed — it is a message this service has no use
    // for. What staff send from the company number is read from the gateway's chat list instead
    // (whatsapp-staff.service.ts); a PIC's own number never passes through the gateway at all.
    const direction = (input as { data?: { direction?: unknown } }).data?.direction;
    if (direction !== undefined && direction !== 'inbound') {
      return { kind: 'unsupported', eventType: `message.received:${typeof direction === 'string' ? direction : 'unknown'}` };
    }
    // A message type we do not model (reaction, contacts, interactive, button, unsupported...) is
    // acknowledged and dropped for the same reason: rejecting it gets it redelivered for ever, and
    // there is nothing in it to answer or forward. No conversation is opened for it.
    const messageType = (input as { data?: { message_type?: unknown } }).data?.message_type;
    if (typeof messageType === 'string' && !(INCOMING_MESSAGE_TYPES as readonly string[]).includes(messageType)) {
      return { kind: 'unsupported', eventType: `message.received:${messageType.slice(0, MAX_LOGGED_TYPE)}` };
    }
    const event = PublicWaMessageReceivedEventSchema.parse(input);
    return {
      kind: 'message',
      source: 'public-wa-gateway',
      event,
      message: IncomingMessageSchema.parse({
        channel: event.data.channel,
        // The business phone-number ID is the public API equivalent of the legacy gateway session.
        session_id: event.data.phone_number_id,
        external_message_id: event.data.message_id,
        sender: { id: event.data.customer_phone },
        message: publicMessageContent(event.data),
        timestamp: event.timestamp,
      }),
    };
  }

  if (!input || typeof input !== 'object' || !('event' in input)) {
    return { kind: 'message', message: IncomingMessageSchema.parse(input), source: 'channel-neutral' };
  }

  const eventName = (input as { event?: unknown }).event;
  if (typeof eventName !== 'string' || !KNOWN_GATEWAY_EVENTS.includes(eventName)) {
    return { kind: 'unsupported', eventType: typeof eventName === 'string' ? eventName : 'unknown' };
  }

  const event = WaGatewayWebhookEventSchema.parse(input);
  if (event.event === 'message') {
    return {
      kind: 'message',
      source: 'wa-gateway',
      event,
      message: IncomingMessageSchema.parse({
        channel: 'whatsapp',
        session_id: event.sessionId,
        external_message_id: event.messageId,
        sender: { id: senderId(event.from) },
        message: {
          type: event.type,
          ...(event.body != null ? { text: event.body } : {}),
          // media_url and mime_type must survive into conversation_messages.content: the CV
          // detection in the classifier reads attachment metadata and nothing else.
          ...(event.mediaUrl != null ? { media_url: event.mediaUrl } : {}),
          ...(event.mimeType != null ? { mime_type: event.mimeType } : {}),
        },
        timestamp: event.timestamp,
      }),
    };
  }

  return { kind: event.event, event } as ParsedChannelRequest;
}
