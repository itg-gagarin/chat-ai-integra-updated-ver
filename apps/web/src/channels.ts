/**
 * The channels Conversations is split by: the sub-items in the sidebar and `?channel=` in the URL.
 * Mirrors LIST_CHANNELS in the API. No React, so the Node tests can import it.
 */
export type Channel = 'email' | 'whatsapp';

export const CHANNEL_LABEL: Record<Channel, string> = { email: 'Email', whatsapp: 'WhatsApp' };

/** What came in per channel (GET /channels/conversation-counts). */
export type ChannelCounts = Record<Channel, { messages: number; conversations: number }>;

/** The channel a query string asks for; null shows every conversation. */
export function channelOf(params: URLSearchParams): Channel | null {
  const value = params.get('channel');
  return value === 'email' || value === 'whatsapp' ? value : null;
}
