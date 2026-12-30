import { INCOMING_MESSAGE_TYPES } from '@integra/shared';

/**
 * Messages a person sent from the company's WhatsApp number outside the dashboard (2026-12-30).
 * The gateway has no documented webhook for them, but its chat list holds both sides
 * (docs.api.co.id/chat-api/conversations), so they are read from there. Pure rules; the reading is
 * in whatsapp-staff.service.ts.
 */
export interface GatewayMessage {
  id: string;
  /** WhatsApp's own id, when the gateway gives it. A send of ours may be recorded under either. */
  wam_id: string | null;
  /** How the message was sent, as the gateway names it. Only WHATSAPP_APP and API are documented. */
  source: string;
  type: (typeof INCOMING_MESSAGE_TYPES)[number];
  text: string;
  media_url: string | null;
  status: string;
  at: Date;
  number_id: string | null;
}

const LONGEST_TEXT = 20_000;
/** Our own send is stored before it leaves, but its gateway id is known only after the answer. */
const API_SETTLES_MS = 60_000;

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const word = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** An outbound message worth showing, or null: inbound, failed, undated, empty (a reaction, for one). */
export function gatewayMessage(value: unknown): GatewayMessage | null {
  if (!isRecord(value) || word(value.direction).toLowerCase() !== 'outbound') return null;
  const id = word(value.id);
  const at = new Date(word(value.timestamp));
  const status = word(value.status).toUpperCase();
  const text = word(value.content).slice(0, LONGEST_TEXT);
  const link = word(value.media_url);
  const media = link.startsWith('https://') ? link : null;
  if (!id || !Number.isFinite(at.getTime()) || status === 'FAILED' || (!text && !media)) return null;
  const named = word(value.message_type).toLowerCase();
  const type = (INCOMING_MESSAGE_TYPES as readonly string[]).includes(named) ? named as GatewayMessage['type'] : 'text';
  return {
    id, wam_id: word(value.wam_id) || null, source: word(value.source).toUpperCase(), type, text, media_url: media, status, at,
    number_id: word(value.whatsapp_phone_number_id) || null,
  };
}

/**
 * Whether a person wrote it. A message sent through the API, one from a broadcast or a bot, and one
 * the gateway does not say anything about are not proof of that, so they never stop the assistant.
 */
export function sentByPerson(message: Pick<GatewayMessage, 'source'>): boolean {
  return Boolean(message.source) && !/API|BROADCAST|CAMPAIGN|TEMPLATE|AUTO|BOT|FLOW|SYSTEM/.test(message.source);
}

const sameText = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim();

export interface OwnSends { ids: ReadonlySet<string>; texts: readonly string[] }

/** What the platform itself sent (the assistant, or a reply from the dashboard), by id or by its words. */
export function isOwnSend(message: GatewayMessage, own: OwnSends): boolean {
  if (own.ids.has(message.id) || (message.wam_id && own.ids.has(message.wam_id))) return true;
  const text = sameText(message.text);
  return Boolean(text) && own.texts.some((sent) => sameText(sent) === text);
}

/** An API message this young may be our own send still waiting for its answer: read it next time. */
export function settling(message: GatewayMessage, now: Date): boolean {
  return !sentByPerson(message) && now.getTime() - message.at.getTime() < API_SETTLES_MS;
}
