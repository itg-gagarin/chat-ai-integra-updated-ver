import { NotFoundException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONVERSATION_LIST_LIMIT, CONVERSATION_PAGE_SIZE, ConversationHistoryService, THREAD_MESSAGE_LIMIT, safeContent, sanitizeDeliveryError,
  type ConversationRow, type DeliveryRow, type MessageRow,
} from './conversation-history.service';

const CONVERSATION_ID = '11111111-1111-4111-8111-111111111111';
const INBOUND_1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const REPLY_1 = 'bbbbbbbb-0000-4000-8000-000000000001';
const INBOUND_2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const PIC_ID = 'cccccccc-0000-4000-8000-000000000001';
const RAW_NUMBER = '628123456789';

const conversation = (overrides: Partial<ConversationRow> = {}): ConversationRow => ({
  id: CONVERSATION_ID, status: 'AI_ACTIVE', channel: 'whatsapp',
  started_at: new Date('2026-09-01T08:00:00Z'), last_message_at: new Date('2026-09-01T08:10:00Z'),
  display_name: 'Budi', external_id: RAW_NUMBER, ...overrides,
});

const message = (overrides: Partial<MessageRow> & Pick<MessageRow, 'id' | 'created_at'>): MessageRow => ({
  direction: 'INBOUND', role: 'USER', message_type: 'text', content: { type: 'text', text: 'hello' },
  detected_language: null, classification: null, external_message_id: null,
  categorization_id: null, category: null, confidence: null, language: null, has_cv: null, needs_manual_review: null,
  summary: null, routing_key: null, product_category: null, auto_reply_status: null, forward_status: null,
  classified_at: null, auto_replied_at: null, forwarded_at: null, pic_name: null, pic_category: null,
  total_count: '3', ...overrides,
});

const delivery = (overrides: Partial<DeliveryRow> & Pick<DeliveryRow, 'id' | 'idempotency_key' | 'kind'>): DeliveryRow => ({
  message_id: null, status: 'SENT', attempted_at: new Date('2026-09-01T08:02:00Z'), error_message: null,
  gateway_tracked: true, last_ack_at: null, target_name: null, ...overrides,
});

const inbound1 = message({
  id: INBOUND_1, created_at: new Date('2026-09-01T08:00:00Z'), external_message_id: 'wamid.HBgMNjI4MTIz',
  content: { type: 'text', text: 'Halo, mau tanya harga lantai truk' },
  categorization_id: 'mc-1', category: 'SALES', confidence: 'high', language: 'id', has_cv: false, needs_manual_review: false,
  summary: 'Price enquiry for truck flooring', routing_key: 'SALES', auto_reply_status: 'SENT', forward_status: 'SENT',
  classified_at: new Date('2026-09-01T08:00:05Z'), pic_name: 'Sales Desk', pic_category: 'SALES',
});
const reply1 = message({
  id: REPLY_1, created_at: new Date('2026-09-01T08:01:00Z'), direction: 'OUTBOUND', role: 'ASSISTANT',
  external_message_id: `reply-${INBOUND_1}`, content: { type: 'text', text: 'Terima kasih, tim Sales akan menghubungi Anda.' },
  classification: { category: 'SALES' }, detected_language: 'id',
});
const inbound2 = message({
  id: INBOUND_2, created_at: new Date('2026-09-01T08:10:00Z'), message_type: 'document',
  content: { type: 'document', mime_type: 'application/pdf', media_url: 'https://gateway.example/media/secret-cv.pdf?token=abc' },
});

function service(rows: { conversation?: ConversationRow[]; messages?: MessageRow[]; deliveries?: DeliveryRow[]; list?: unknown[]; total?: number; previous?: unknown[] }) {
  const query = vi.fn(async (sql: string, _values?: unknown[]) => {
    if (sql.includes('FROM conversations self')) return { rows: rows.previous ?? [] };
    if (sql.includes('AS total FROM customers')) return { rows: [{ total: rows.total ?? 0 }] };
    if (sql.includes('WITH summarized AS')) return { rows: rows.list ?? [] };
    if (sql.includes('FROM delivery_attempts')) return { rows: rows.deliveries ?? [] };
    if (sql.includes('FROM conversation_messages m')) return { rows: rows.messages ?? [] };
    if (sql.includes('FROM conversations c')) return { rows: rows.conversation ?? [] };
    throw new Error(`unexpected query: ${sql}`);
  });
  return { history: new ConversationHistoryService({ query } as never), query };
}

describe('ConversationHistoryService.detail', () => {
  it('returns session metadata and the messages oldest first, even when rows arrive newest first', async () => {
    const { history, query } = service({ conversation: [conversation()], messages: [inbound2, reply1, inbound1] });

    const thread = await history.detail(CONVERSATION_ID);

    expect(thread).toMatchObject({
      id: CONVERSATION_ID, status: 'AI_ACTIVE', channel: 'whatsapp',
      started_at: new Date('2026-09-01T08:00:00Z'), last_message_at: new Date('2026-09-01T08:10:00Z'),
      contact: { display_name: 'Budi' },
      meta: { message_limit: THREAD_MESSAGE_LIMIT, total_messages: 3, truncated: false },
    });
    expect(thread.messages.map((item) => item.id)).toEqual([INBOUND_1, REPLY_1, INBOUND_2]);
    expect(thread.messages[0]).toMatchObject({ direction: 'INBOUND', role: 'USER', message_type: 'text', content: { text: 'Halo, mau tanya harga lantai truk' } });
    expect(thread.messages[1]).toMatchObject({ direction: 'OUTBOUND', role: 'ASSISTANT', classification: { category: 'SALES' }, reply_to_message_id: INBOUND_1 });
    expect(query.mock.calls[1]![1]).toEqual([CONVERSATION_ID, THREAD_MESSAGE_LIMIT]);
  });

  it('shows the full name and number, and never the media URL or the raw external message id (2026-12-22)', async () => {
    const { history } = service({ conversation: [conversation({ display_name: '+62 812-3456-789' })], messages: [inbound1, reply1, inbound2] });

    const thread = await history.detail(CONVERSATION_ID);
    const body = JSON.stringify(thread);

    expect(thread.contact).toEqual({ display_name: '+62 812-3456-789', external_id: RAW_NUMBER, hidden: false });
    for (const secret of ['media_url', 'secret-cv', 'token=abc', 'wamid']) expect(body).not.toContain(secret);
    expect(thread.messages[2]!.content).toEqual({ type: 'document', text: null, mime_type: 'application/pdf', has_media: true, filename: null, file_link: null });
  });

  it('names the previous conversation, and shows carried context only to a department that may see it (2026-12-22)', async () => {
    const previous = { id: '22222222-2222-4222-8222-222222222222', status: 'CLOSED', started_at: '2026-08-20T08:00:00Z', last_message_at: '2026-08-20T09:00:00Z', category: 'HR' };
    const carried = { conversation_id: previous.id, category: 'HR', routing_key: 'HR', pic_id: null, pic_name: 'HR PIC', fields: {}, last_message_at: previous.last_message_at };
    const { history, query } = service({ conversation: [conversation({ conversation_state: { carried } })], messages: [inbound1], previous: [previous] });
    expect(await history.detail(CONVERSATION_ID)).toMatchObject({ previous, carried });
    const sales = await history.detail(CONVERSATION_ID, { all: false, categories: ['SALES'] } as never);
    expect(sales.carried).toBeNull();
    expect(query.mock.calls.filter(([sql]) => String(sql).includes('FROM conversations self')).at(-1)![1]).toEqual([CONVERSATION_ID, ['SALES']]);
  });

  it('names the message that clarified an OTHERS conversation, and nothing else of the record (2026-10-30)', async () => {
    const refined = { from: 'OTHERS', others_reason: 'media_no_caption', to: 'SUPPLIER', inbound_message_id: INBOUND_2, at: '2026-09-01T08:10:30Z', extra: 'x' };
    const { history } = service({ conversation: [conversation({ status: 'HANDED_OVER', conversation_state: { refined } })], messages: [inbound1, inbound2] });
    const thread = await history.detail(CONVERSATION_ID);
    expect(thread.refined).toEqual({ inbound_message_id: INBOUND_2, from: 'OTHERS', to: 'SUPPLIER', others_reason: 'media_no_caption', at: '2026-09-01T08:10:30Z' });

    const plain = await service({ conversation: [conversation({ conversation_state: { refined: { from: 'OTHERS' } } })], messages: [inbound1] }).history.detail(CONVERSATION_ID);
    expect(plain.refined).toBeNull();
  });

  it('names the message whose turn handed an unclear conversation to the General PIC (2026-10-30)', async () => {
    const escalated = { reason: 'unclear_escalated', asked: 2, inbound_message_id: INBOUND_2, at: '2026-09-01T08:10:30Z', extra: 'x' };
    const { history } = service({ conversation: [conversation({ status: 'HANDED_OVER', conversation_state: { escalated } })], messages: [inbound1, inbound2] });
    const thread = await history.detail(CONVERSATION_ID);
    expect(thread.escalated).toEqual({ reason: 'unclear_escalated', asked: 2, inbound_message_id: INBOUND_2, at: '2026-09-01T08:10:30Z' });

    const plain = await service({ conversation: [conversation({ conversation_state: { escalated: { asked: 2 } } })], messages: [inbound1] }).history.detail(CONVERSATION_ID);
    expect(plain.escalated).toBeNull();
  });

  it('returns 404 for an unknown conversation without reading any messages', async () => {
    const { history, query } = service({ conversation: [] });

    await expect(history.detail(CONVERSATION_ID)).rejects.toBeInstanceOf(NotFoundException);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('attaches categorization only to the inbound message it was recorded for', async () => {
    const { history } = service({ conversation: [conversation()], messages: [inbound1, reply1, inbound2] });

    const [first, reply, second] = (await history.detail(CONVERSATION_ID)).messages;

    expect(first!.categorization).toMatchObject({
      category: 'SALES', confidence: 'high', language: 'id', has_cv: false, needs_manual_review: false,
      summary: 'Price enquiry for truck flooring', pic_name: 'Sales Desk', pic_category: 'SALES',
      auto_reply_status: 'SENT', forward_status: 'SENT',
    });
    expect(reply!.categorization).toBeNull();
    expect(second!.categorization).toBeNull();
  });

  it('attaches the auto-reply send to the AI message and each PIC forward to the inbound message that caused it', async () => {
    const deliveries = [
      delivery({ id: 'd-reply', kind: 'AUTO_REPLY', message_id: REPLY_1, idempotency_key: `reply-${INBOUND_1}`, status: 'READ', last_ack_at: new Date('2026-09-01T08:03:00Z') }),
      delivery({ id: 'd-forward-1', kind: 'PIC_FORWARD', idempotency_key: `forward-${INBOUND_1}-${PIC_ID}`, target_name: 'Sales Desk' }),
      delivery({
        id: 'd-forward-2', kind: 'PIC_FORWARD', idempotency_key: `forward-${INBOUND_2}-unresolved`, status: 'FAILED', gateway_tracked: false,
        error_message: `WA Gateway rejected request with 400: invalid recipient ${RAW_NUMBER} see https://gw.example/debug?token=secret`,
      }),
    ];
    const { history, query } = service({ conversation: [conversation()], messages: [inbound1, reply1, inbound2], deliveries });

    const [first, reply, second] = (await history.detail(CONVERSATION_ID)).messages;

    expect(reply!.deliveries).toEqual([expect.objectContaining({ id: 'd-reply', kind: 'AUTO_REPLY', status: 'READ', gateway_tracked: true, last_ack_at: new Date('2026-09-01T08:03:00Z') })]);
    expect(first!.deliveries).toEqual([expect.objectContaining({ id: 'd-forward-1', kind: 'PIC_FORWARD', status: 'SENT', target_name: 'Sales Desk' })]);
    expect(second!.deliveries).toHaveLength(1);
    expect(second!.deliveries[0]).toMatchObject({ id: 'd-forward-2', status: 'FAILED', gateway_tracked: false });
    expect(second!.deliveries[0]!.error).toContain('rejected request with 400');
    expect(second!.deliveries[0]!.error).not.toContain(RAW_NUMBER);
    expect(second!.deliveries[0]!.error).not.toContain('token=secret');
    expect(JSON.stringify(first)).not.toContain('gateway_message_id');

    const [messageIds, replyKeys, forwardPatterns] = query.mock.calls.find(([sql]) => String(sql).includes('FROM delivery_attempts'))![1] as string[][];
    expect(messageIds).toEqual([INBOUND_1, REPLY_1, INBOUND_2]);
    expect(replyKeys).toEqual([`reply-${INBOUND_1}`, `reply-${INBOUND_2}`]);
    expect(forwardPatterns).toEqual([`forward-${INBOUND_1}-%`, `forward-${INBOUND_2}-%`]);
  });

  it('keeps a forward on its inbound message even when a message id is stored on the attempt', async () => {
    const deliveries = [delivery({ id: 'd-forward', kind: 'PIC_FORWARD', message_id: REPLY_1, idempotency_key: `forward-${INBOUND_1}-${PIC_ID}` })];
    const { history } = service({ conversation: [conversation()], messages: [inbound1, reply1], deliveries });

    const [first, reply] = (await history.detail(CONVERSATION_ID)).messages;

    expect(first!.deliveries.map((item) => item.id)).toEqual(['d-forward']);
    expect(reply!.deliveries).toEqual([]);
  });

  it('puts an auto-reply attempt whose reply text was never stored on the inbound message, not on another message', async () => {
    const deliveries = [delivery({ id: 'd-orphan', kind: 'AUTO_REPLY', idempotency_key: `reply-${INBOUND_2}`, status: 'FAILED' })];
    const { history } = service({ conversation: [conversation()], messages: [inbound1, reply1, inbound2], deliveries });

    const [first, reply, second] = (await history.detail(CONVERSATION_ID)).messages;

    expect(second!.deliveries.map((item) => item.id)).toEqual(['d-orphan']);
    expect(first!.deliveries).toEqual([]);
    expect(reply!.deliveries).toEqual([]);
  });

  it('leaves deliveries empty rather than inventing a failure when no attempt is stored', async () => {
    const { history } = service({ conversation: [conversation()], messages: [inbound1, reply1], deliveries: [] });

    const thread = await history.detail(CONVERSATION_ID);

    expect(thread.messages.every((item) => item.deliveries.length === 0)).toBe(true);
  });

  it('skips the delivery lookup for a session with no messages', async () => {
    const { history, query } = service({ conversation: [conversation()], messages: [] });

    const thread = await history.detail(CONVERSATION_ID);

    expect(thread.messages).toEqual([]);
    expect(thread.meta).toMatchObject({ total_messages: 0, truncated: false });
    expect(query.mock.calls.some(([sql]) => String(sql).includes('FROM delivery_attempts'))).toBe(false);
  });

  it('reports truncation when the session holds more messages than the thread limit', async () => {
    const { history } = service({ conversation: [conversation()], messages: [{ ...inbound1, total_count: '612' }] });

    expect((await history.detail(CONVERSATION_ID)).meta).toEqual({ message_limit: THREAD_MESSAGE_LIMIT, total_messages: 612, truncated: true });
  });
});

describe('safeContent: the "Open file" link (INBOUND-MEDIA-PLAN §2.3)', () => {
  afterEach(() => vi.unstubAllEnvs());
  const env = () => {
    vi.stubEnv('MEDIA_URL_ALLOWED_HOSTS', '');
    vi.stubEnv('WA_GATEWAY_BASE_URL', 'https://chat.api.co.id/api/v1');
    vi.stubEnv('FORWARD_WA_URL', 'https://device.gateway.test/send');
  };

  it('offers a public gateway link and the sender file name', () => {
    env();
    expect(safeContent({
      type: 'document', mime_type: 'application/pdf', filename: 'CV_Budi.pdf', media_status: 'ok',
      media_url: 'https://chat.api.co.id/uploads/media/d1.pdf',
    }, 'document')).toEqual({
      type: 'document', text: null, mime_type: 'application/pdf', has_media: true,
      filename: 'CV_Budi.pdf', file_link: 'https://chat.api.co.id/uploads/media/d1.pdf',
    });
  });

  it.each([
    ['a host off the allowlist', 'https://evil.example.test/x.pdf'],
    ['a link that needs DEVICE_TOKEN', 'https://device.gateway.test/media/x'],
    ['plain http', 'http://chat.api.co.id/uploads/media/x.pdf'],
    ['a javascript link', 'javascript:alert(1)'],
  ])('withholds %s', (_label, mediaUrl) => {
    env();
    expect(safeContent({ type: 'image', media_url: mediaUrl }, 'image').file_link).toBeNull();
  });
});

describe('ConversationHistoryService.list', () => {
  const ALL = { all: true } as const;

  const row = {
    id: CONVERSATION_ID, status: 'AI_ACTIVE', channel: 'whatsapp', started_at: new Date(), last_message_at: new Date(),
    external_id: RAW_NUMBER, display_name: RAW_NUMBER,
    last_message_direction: 'INBOUND', last_message_role: 'USER', last_message_type: 'image',
    last_message_content: { type: 'image', text: 'foto produk', media_url: 'https://gateway.example/media/1.jpg', mime_type: 'image/jpeg' },
    categorized_message_id: INBOUND_1, categorized_message_at: new Date(), category: 'SALES', confidence: 'high', language: 'id',
    has_cv: false, needs_manual_review: true, summary: 's', auto_reply_status: 'SENT', forward_status: 'FAILED',
    classified_at: new Date(), auto_replied_at: null, forwarded_at: null, pic_name: 'Sales Desk', pic_category: 'SALES',
    unclassified_newer_inbound: 1,
  };

  it('shows contacts in full, summarises the last message without its media URL, and reports newer unclassified messages', async () => {
    const { history, query } = service({ list: [{ ...row, total_count: '1' }] });

    const result = await history.list({ scope: ALL });

    // No filter, the first page of 25.
    expect(query.mock.calls[0]![1]).toEqual([null, null, null, false, null, CONVERSATION_PAGE_SIZE, 0]);
    expect(result.meta).toEqual({ page: 1, page_size: CONVERSATION_PAGE_SIZE, total: 1, total_pages: 1, count: 1 });
    expect(result.data[0]).toMatchObject({
      external_id: RAW_NUMBER, display_name: RAW_NUMBER, status: 'AI_ACTIVE',
      last_message: { direction: 'INBOUND', role: 'USER', type: 'image', text: 'foto produk', has_media: true },
      categorized_message_id: INBOUND_1, category: 'SALES', pic_name: 'Sales Desk', unclassified_newer_inbound: 1,
    });
    const body = JSON.stringify(result);
    expect(body).not.toContain('media_url');
    expect(body).not.toContain('total_count');
  });

  it('pages through the conversations and reports the total (2026-10-21)', async () => {
    const { history, query } = service({ list: [{ ...row, total_count: '61' }] });
    const result = await history.list({ scope: ALL, page: 3, page_size: 25 });
    const values = query.mock.calls[0]![1] as unknown[];
    expect(values.slice(5)).toEqual([25, 50]);
    expect(result.meta).toMatchObject({ page: 3, page_size: 25, total: 61, total_pages: 3 });
  });

  it('caps the page size and repairs a nonsense page number', async () => {
    const { history, query } = service({ list: [] });
    await history.list({ scope: ALL, page: -4, page_size: 10_000 });
    expect((query.mock.calls[0]![1] as unknown[]).slice(5)).toEqual([CONVERSATION_LIST_LIMIT, 0]);
  });

  it('still reports the total on a page past the end, where no row can carry it', async () => {
    const { history } = service({ list: [], total: 30 });
    const result = await history.list({ scope: ALL, page: 9, page_size: 25 });
    expect(result.meta).toMatchObject({ page: 9, total: 30, total_pages: 2, count: 0 });
  });

  it('searches every conversation server-side, by name, category, PIC, status or number, literally', async () => {
    const { history, query } = service({ list: [] });
    await history.list({ scope: ALL, search: '50%_off', review_only: true });
    const values = query.mock.calls[0]![1] as unknown[];
    // % and _ in what was typed are matched as characters, not as wildcards.
    expect(values[1]).toBe(String.raw`%50\%\_off%`);
    expect(values[2]).toBeNull();
    expect(values[3]).toBe(true);

    await history.list({ scope: ALL, search: '0812-3456' });
    expect((query.mock.calls[1]![1] as unknown[])[2]).toBe('%08123456%');
    const sql = String(query.mock.calls[0]![0]);
    expect(sql).toContain('NOT open_to_all.confidential AND s.display_name ILIKE $2) OR s.category ILIKE $2 OR s.pic_name ILIKE $2');
    expect(sql).toContain("replace(lower(s.status), '_', ' ') ILIKE $2");
    expect(sql).toContain('AND (NOT $4::boolean OR s.needs_manual_review)');
  });

  it('lists one channel only when asked, and never puts an unknown one in the SQL', async () => {
    const { history, query } = service({ list: [], total: 0 });
    await history.list({ scope: ALL, channel: 'email', page: 2 });
    // The list and, past the end, its total.
    expect(query.mock.calls.map(([sql]) => String(sql).includes("AND c.channel = 'email'"))).toEqual([true, true]);
    await history.list({ scope: ALL, channel: "x' OR 1=1" });
    expect(String(query.mock.calls[2]![0])).not.toMatch(/c\.channel =|1=1/);
  });

  it('passes the status filter through and orders the summary by the categorized message, not classified_at', async () => {
    const { history, query } = service({ list: [] });

    await history.list({ scope: ALL, status: 'CLOSED' });

    const [sql, values] = query.mock.calls[0]!;
    expect((values as unknown[])[0]).toBe('CLOSED');
    expect(sql).toContain('JOIN conversation_messages m ON m.id = x.inbound_message_id');
    expect(sql).not.toContain('ORDER BY x.classified_at');
  });

  it('describes the conversation, not its newest message (2026-10-21)', async () => {
    // A Sales enquiry closed by a quiet "terima kasih" showed SKIPPED / SKIPPED and no PIC.
    const { history, query } = service({ list: [] });
    await history.list({ scope: ALL });
    const sql = String(query.mock.calls[0]![0]);
    // The same category rule as Overview and Reporting.
    expect(sql).toContain("c.conversation_state->'matter'->>'category'");
    expect(sql).toContain("WHEN c.status = 'INTAKE' THEN COALESCE(c.conversation_state->'intake'->>'category', 'SALES')");
    // Reply and forward over the whole conversation, a failure outranking an older success.
    expect(sql).toContain("bool_or(x.forward_status = 'SENT') AS forward_sent");
    expect(sql.indexOf("WHEN p.forward_failed THEN 'FAILED'")).toBeLessThan(sql.indexOf("WHEN p.forward_sent THEN 'SENT'"));
    expect(sql).toContain("WHEN p.status = 'INTAKE' THEN 'COLLECTING'");
    // The PIC who actually received it, and review judged on the opening message past any greeting.
    expect(sql).toContain("WHERE x.conversation_id = c.id AND x.forward_status = 'SENT'");
    expect(sql).toContain("COALESCE(x.others_reason = 'greeting', false) ASC, m.created_at ASC");
    // In a conversation about a real category, its OTHERS messages are not the opening (2026-10-30).
    expect(sql).toContain("ORDER BY (labelled.category <> 'OTHERS' AND x.category = 'OTHERS') ASC");
  });
});

describe('ConversationHistoryService.channelStatus', () => {
  function statusService(rows: Array<{ connection_status: string; last_event_at: Date | string }>) {
    const query = vi.fn(async (_sql: string, _values?: unknown[]) => ({ rows }));
    return { history: new ConversationHistoryService({ query } as never), query };
  }

  it('reports connected when the latest WhatsApp session is open', async () => {
    const { history, query } = statusService([{ connection_status: 'open', last_event_at: new Date('2026-10-20T03:00:00Z') }]);

    await expect(history.channelStatus()).resolves.toEqual({ connected: true, status: 'open', last_event_at: '2026-10-20T03:00:00.000Z' });
    const sql = query.mock.calls[0]![0];
    expect(sql).toContain('FROM channel_sessions');
    expect(sql).toContain("WHERE channel = 'whatsapp'");
    expect(sql).toContain('ORDER BY last_event_at DESC');
    expect(sql).toContain('LIMIT 1');
  });

  it.each(['connecting', 'qr_required', 'close', 'logged_out'])('reports %s as not connected, with the stored status', async (status) => {
    const { history } = statusService([{ connection_status: status, last_event_at: '2026-10-20T03:00:00Z' }]);

    await expect(history.channelStatus()).resolves.toEqual({ connected: false, status, last_event_at: '2026-10-20T03:00:00.000Z' });
  });

  it('reports no status before any connection event has been received', async () => {
    const { history } = statusService([]);

    await expect(history.channelStatus()).resolves.toEqual({ connected: false, status: null, last_event_at: null });
  });
});

describe('sanitizeDeliveryError', () => {
  it('keeps a plain failure reason readable', () => {
    expect(sanitizeDeliveryError('No active PIC configured for category SALES')).toBe('No active PIC configured for category SALES');
    expect(sanitizeDeliveryError('WA Gateway unavailable after retries')).toBe('WA Gateway unavailable after retries');
  });

  it('removes numbers, JIDs, URLs, bearer tokens, response bodies, and long opaque ids', () => {
    const cleaned = sanitizeDeliveryError(
      `rejected ${RAW_NUMBER}@s.whatsapp.net +62 812-3456-789 at https://gw.example/x?token=1 Bearer abc.def {"raw":"payload"} ${'k'.repeat(40)}`,
    )!;
    for (const secret of [RAW_NUMBER, '3456', 'gw.example', 'abc.def', 'payload', 'kkkkkkkk']) expect(cleaned).not.toContain(secret);
  });

  it('returns null for an empty value and truncates a long one', () => {
    expect(sanitizeDeliveryError(null)).toBeNull();
    expect(sanitizeDeliveryError('   ')).toBeNull();
    expect(sanitizeDeliveryError('x '.repeat(200))!.length).toBeLessThanOrEqual(160);
  });
});
