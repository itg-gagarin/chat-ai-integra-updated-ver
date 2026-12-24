/**
 * The channels Conversations is split by: the sub-items in the sidebar and `?channel=` in the URL.
 * Mirrors LIST_CHANNELS in the API. No React, so the Node tests can import it.
 */
export type Channel = 'email' | 'whatsapp';

export const CHANNEL_LABEL: Record<Channel, string> = { email: 'Email', whatsapp: 'WhatsApp' };

/** Conversations this account has not opened since the customer last wrote (GET /channels/conversation-counts). */
export type ChannelCounts = Record<Channel, number>;

/** The channel a query string asks for; null shows every conversation. */
export function channelOf(params: URLSearchParams): Channel | null {
  const value = params.get('channel');
  return value === 'email' || value === 'whatsapp' ? value : null;
}
