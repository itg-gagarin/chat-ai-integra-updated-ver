import { describe, expect, it } from 'vitest';
import { nonDirectChat, parseChannelRequest } from './channel-webhook.mapper';

describe('WA Gateway webhook adapter', () => {
  it('normalizes the public message.received webhook contract', () => {
    const result = parseChannelRequest({
      event_type: 'message.received',
      event_id: 'f6ee69d8-0da6-474b-86e0-cff5f7e1b576',
      timestamp: '2026-09-07T07:25:17.209Z',
      data: {
        message_id: 'cmtqx1j4bo99bcurutb691zit',
        customer_id: 'cmtqwbczyo2r7curu11ahdqay',
        customer_phone: '628000000001',
        direction: 'inbound',
        message_type: 'text',
        content: 'Hallo! Ini pesan webhook',
        channel: 'whatsapp',
        phone_number_id: 'cmtjmdqidzijt90x9ljporkvj',
        business_phone: '+62 800-0000-0002',
        raw: {
          id: 'wamid.synthetic-test-id', from: '628000000001', timestamp: '1788765915',
          type: 'text', text: { body: 'Hallo! Ini pesan webhook' },
        },
      },
    });

    expect(result.kind).toBe('message');
    if (result.kind !== 'message') throw new Error('Expected message');
    expect(result.source).toBe('public-wa-gateway');
    expect(result.message).toEqual({
      channel: 'whatsapp',
      session_id: 'cmtjmdqidzijt90x9ljporkvj',
      external_message_id: 'cmtqx1j4bo99bcurutb691zit',
      sender: { id: '628000000001' },
      message: { type: 'text', text: 'Hallo! Ini pesan webhook' },
      timestamp: '2026-09-07T07:25:17.209Z',
    });
  });

  it('rejects a public text webhook without content', () => {
    expect(() => parseChannelRequest({
      event_type: 'message.received', event_id: 'event-1', timestamp: '2026-09-07T07:25:17.209Z',
      data: {
        message_id: 'message-1', customer_id: 'customer-1', customer_phone: '628000000001',
        direction: 'inbound', message_type: 'text', channel: 'whatsapp',
        phone_number_id: 'phone-number-1', business_phone: '+62 800-0000-0002', raw: {},
      },
    })).toThrow(/content is required/);
  });

  it('normalizes an incoming message to the channel-neutral contract', () => {
    const result = parseChannelRequest({
      event: 'message',
      sessionId: '870ce54a-41ed-4f20-95cb-c705916368d4',
      messageId: '3EB0123456789ABCDEF',
      from: '6281234567890@s.whatsapp.net',
      type: 'text',
      body: 'Halo, apakah produk ini tersedia?',
      mediaUrl: null,
      timestamp: '2026-08-25T13:30:45.000Z',
    });

    expect(result.kind).toBe('message');
    if (result.kind !== 'message') throw new Error('Expected message');
    expect(result.message).toEqual({
      channel: 'whatsapp',
      session_id: '870ce54a-41ed-4f20-95cb-c705916368d4',
      external_message_id: '3EB0123456789ABCDEF',
      sender: { id: '6281234567890' },
      message: { type: 'text', text: 'Halo, apakah produk ini tersedia?' },
      timestamp: '2026-08-25T13:30:45.000Z',
    });
  });

  it('accepts delivery acknowledgements', () => {
    const result = parseChannelRequest({
      event: 'message.ack', sessionId: 'session-1', messageId: 'message-1', status: 'delivered', timestamp: '2026-08-25T13:30:47.123Z',
    });
    expect(result).toMatchObject({ kind: 'message.ack', event: { status: 'delivered' } });
  });

  it('accepts connection updates', () => {
    const result = parseChannelRequest({
      event: 'connection.update', sessionId: 'session-1', status: 'open', timestamp: '2026-08-25T13:29:00.000Z',
    });
    expect(result).toMatchObject({ kind: 'connection.update', event: { status: 'open' } });
  });

  it('rejects unsupported acknowledgement statuses', () => {
    expect(() => parseChannelRequest({
      event: 'message.ack', sessionId: 'session-1', messageId: 'message-1', status: 'queued', timestamp: '2026-08-25T13:30:47.123Z',
    })).toThrow();
  });

  // --- events we do not model ---------------------------------------------------------------
  //
  // An unknown event name is not a malformed request. Throwing answered the provider with an
  // error, which reads as a failed delivery and comes back again — forever, for something that was
  // never going to be acted on.

  it.each([
    ['a gateway event', { event: 'message.reaction', sessionId: 'session-1', timestamp: '2026-08-25T13:30:47.123Z' }],
    ['a public API event', { event_type: 'message.sent', event_id: 'e-1', timestamp: '2026-08-25T13:30:47.123Z', data: {} }],
    ['an outbound echo', { event_type: 'message.received', data: { direction: 'outbound' } }],
  ])('shrugs off %s instead of failing the delivery', (_label, payload) => {
    const result = parseChannelRequest(payload);
    expect(result.kind).toBe('unsupported');
  });

  it('still validates strictly once an event claims to be one it knows', () => {
    // The escape hatch must not become a way for a broken `message` to pass unnoticed.
    expect(() => parseChannelRequest({
      event: 'message', sessionId: 'session-1', messageId: 'm-1', type: 'text', timestamp: '2026-08-25T13:30:47.123Z',
    })).toThrow();
  });
});

describe('addresses that are not one buyer', () => {
  // A group id arrives intact, because senderId only strips `@s.whatsapp.net`. Left alone it
  // becomes a contact, and a Sales-looking sentence in a staff group becomes a lead on a
  // salesperson's desk that no customer ever sent.
  it.each([
    ['620000000001-1600000000@g.us', 'group_chat'],
    ['120363000000000001@g.us', 'group_chat'],
    ['status@broadcast', 'broadcast'],
    ['120363000000000002@newsletter', 'newsletter'],
  ])('recognises %s as %s', (jid, expected) => {
    expect(nonDirectChat(jid)).toBe(expected);
  });

  it.each(['628000000001', '628000000001@s.whatsapp.net', ''])('leaves an ordinary sender alone: %s', (jid) => {
    expect(nonDirectChat(jid)).toBeNull();
  });

  it('keeps the group suffix on the sender id, which is what makes the check possible', () => {
    const result = parseChannelRequest({
      event: 'message', sessionId: 'session-1', messageId: 'm-1', from: '620000000001-1600000000@g.us',
      type: 'text', body: 'Ada plywood 200 lembar?', timestamp: '2026-08-25T13:30:47.123Z',
    });
    expect(result).toMatchObject({ kind: 'message', message: { sender: { id: '620000000001-1600000000@g.us' } } });
  });
});

// --- attachments in the public message.received contract (INBOUND-MEDIA-PLAN §2.1) -------------
//
// The production gateway puts the stored file at data.media_url, its own verdict at
// data.media_status, and WhatsApp's description of the file under data.raw.<type>. The schema used
// to drop the first two and ignore raw, so no attachment ever reached the PIC.

describe('public webhook attachments', () => {
  const publicEvent = (data: Record<string, unknown>) => ({
    event_type: 'message.received',
    event_id: 'event-media-1',
    timestamp: '2026-10-28T03:15:00.000Z',
    data: {
      message_id: 'message-media-1', customer_id: 'customer-1', customer_phone: '628000000001',
      direction: 'inbound', channel: 'whatsapp', phone_number_id: 'phone-number-1', business_phone: '+62 800-0000-0002',
      ...data,
    },
  });
  const messageOf = (payload: unknown) => {
    const result = parseChannelRequest(payload);
    if (result.kind !== 'message') throw new Error(`Expected message, got ${result.kind}`);
    return result.message.message;
  };

  it('keeps the link of the sample image payload, which has no caption', () => {
    expect(messageOf(publicEvent({
      message_type: 'image',
      media_url: 'https://chat.api.co.id/uploads/media/abc123.jpg',
      media_status: 'ok',
      raw: { id: 'wamid.synthetic', from: '628000000001', timestamp: '1788765915', type: 'image', image: { mime_type: 'image/jpeg', sha256: 'x', id: 'media-1' } },
    }))).toEqual({
      type: 'image',
      media_url: 'https://chat.api.co.id/uploads/media/abc123.jpg',
      mime_type: 'image/jpeg',
      media_status: 'ok',
    });
  });

  it('takes the file name and caption of a document from raw', () => {
    expect(messageOf(publicEvent({
      message_type: 'document', content: null,
      media_url: 'https://chat.api.co.id/uploads/media/doc-1.pdf', media_status: 'ok',
      raw: { type: 'document', document: { filename: 'CV_Budi_2026.pdf', mime_type: 'application/pdf', caption: 'Lamaran admin gudang' } },
    }))).toEqual({
      type: 'document',
      text: 'Lamaran admin gudang',
      media_url: 'https://chat.api.co.id/uploads/media/doc-1.pdf',
      mime_type: 'application/pdf',
      filename: 'CV_Budi_2026.pdf',
      media_status: 'ok',
    });
  });

  it('prefers the gateway content over the raw caption when both are there', () => {
    expect(messageOf(publicEvent({
      message_type: 'video', content: 'Video produk',
      media_url: 'https://chat.api.co.id/uploads/media/v.mp4', media_status: 'ok',
      raw: { video: { mime_type: 'video/mp4', caption: 'something else' } },
    }))).toEqual({
      type: 'video', text: 'Video produk', media_url: 'https://chat.api.co.id/uploads/media/v.mp4', mime_type: 'video/mp4', media_status: 'ok',
    });
  });

  it('accepts a sticker instead of rejecting the delivery', () => {
    expect(messageOf(publicEvent({
      message_type: 'sticker', media_url: 'https://chat.api.co.id/uploads/media/s.webp', media_status: 'ok',
      raw: { sticker: { mime_type: 'image/webp', animated: false } },
    }))).toEqual({ type: 'sticker', media_url: 'https://chat.api.co.id/uploads/media/s.webp', mime_type: 'image/webp', media_status: 'ok' });
  });

  it.each(['reaction', 'contacts', 'interactive', 'button', 'unsupported'])('acknowledges and drops a %s message', (type) => {
    const result = parseChannelRequest(publicEvent({ message_type: type, raw: { [type]: {} } }));
    expect(result).toEqual({ kind: 'unsupported', eventType: `message.received:${type}` });
  });

  it('still processes a message whose file the gateway could not fetch, without the link', () => {
    expect(messageOf(publicEvent({
      message_type: 'image', media_url: 'https://chat.api.co.id/uploads/media/abc.jpg', media_status: 'failed',
      raw: { image: { mime_type: 'image/jpeg' } },
    }))).toEqual({ type: 'image', mime_type: 'image/jpeg', media_status: 'failed' });
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['plain http', 'http://chat.api.co.id/uploads/media/abc.jpg'],
    ['not a URL', 'uploads/media/abc.jpg'],
    ['a javascript link', 'javascript:alert(1)'],
  ])('treats a %s media_url as no file, without failing the delivery', (_label, mediaUrl) => {
    expect(messageOf(publicEvent({ message_type: 'image', media_url: mediaUrl, raw: null }))).toEqual({ type: 'image' });
  });

  it('ignores fields it does not know instead of failing on them', () => {
    expect(messageOf(publicEvent({
      message_type: 'image', media_url: 'https://chat.api.co.id/uploads/media/abc.jpg', media_status: 'ok',
      media_size: 12345, thumbnail_url: 'https://chat.api.co.id/thumb.jpg', something_new: { nested: true },
    }))).toEqual({ type: 'image', media_url: 'https://chat.api.co.id/uploads/media/abc.jpg', media_status: 'ok' });
  });

  it.each([
    ['null', null],
    ['a string', 'raw'],
    ['an array', [1, 2]],
    ['a part that is not an object', { image: 'oops' }],
    ['fields of the wrong type', { image: { mime_type: 42, filename: { a: 1 }, caption: ['x'] } }],
    ['blank fields', { image: { mime_type: '  ', filename: '', caption: '   ' } }],
  ])('reads %s in raw as nothing at all', (_label, raw) => {
    expect(messageOf(publicEvent({ message_type: 'image', media_url: 'https://chat.api.co.id/m.jpg', media_status: 'ok', raw })))
      .toEqual({ type: 'image', media_url: 'https://chat.api.co.id/m.jpg', media_status: 'ok' });
  });

  it('caps an absurdly long file name from raw', () => {
    const message = messageOf(publicEvent({ message_type: 'document', raw: { document: { filename: `${'a'.repeat(400)}.pdf` } } }));
    expect(message.filename).toHaveLength(255);
  });

  it('still rejects a payload without a message type at all', () => {
    expect(() => parseChannelRequest(publicEvent({}))).toThrow();
  });
});
