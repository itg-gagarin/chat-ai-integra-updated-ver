import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_INBOUND_DEBOUNCE_MS, InboundBurstService, combineBurst, formatHistory, inboundDebounceMs, type BurstMessageRow,
} from './inbound-burst.service';

const CONVERSATION = 'c0000000-0000-4000-8000-000000000000';
const CONTACT = 'ca000000-0000-4000-8000-000000000000';
const CHATBOT = 'cb000000-0000-4000-8000-000000000000';
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const at = (second: number) => `2026-09-21T03:00:${String(second).padStart(2, '0')}Z`;

const bubble = (n: number, text: string, second = n): BurstMessageRow => ({
  id: id(n), created_at: at(second), message_type: 'text', content: { type: 'text', text },
});

/** The example from WhatsApp: four bubbles, one thought. */
const masud = [
  bubble(1, 'Hi'),
  bubble(2, 'This is Masud from Surabaya'),
  bubble(3, 'I would like to order bed for us.'),
  bubble(4, 'Would you please guide us.'),
];

describe('combineBurst', () => {
  it('turns a burst into one message, one bubble per line, in order', () => {
    expect(combineBurst(masud)).toEqual({
      type: 'text',
      text: 'Hi\nThis is Masud from Surabaya\nI would like to order bed for us.\nWould you please guide us.',
    });
  });

  it('keeps a single message exactly as it was', () => {
    expect(combineBurst([bubble(1, 'Ada meja kantor?')])).toEqual({ type: 'text', text: 'Ada meja kantor?' });
  });

  it('carries the newest attachment and marks media bubbles in the text', () => {
    const message = combineBurst([
      bubble(1, 'Saya mau melamar posisi admin'),
      { id: id(2), created_at: at(2), message_type: 'document', content: { type: 'document', filename: 'CV_Budi.pdf', media_url: 'https://gw.test/media/cv', mime_type: 'application/pdf' } },
      bubble(3, 'Terima kasih'),
    ]);
    expect(message).toEqual({
      type: 'document', media_url: 'https://gw.test/media/cv', mime_type: 'application/pdf', filename: 'CV_Budi.pdf',
      text: 'Saya mau melamar posisi admin\n[document: CV_Budi.pdf]\nTerima kasih',
    });
  });

  it('never lets a sticker displace a real file sent in the same burst', () => {
    const message = combineBurst([
      { id: id(1), created_at: at(1), message_type: 'document', content: { type: 'document', filename: 'CV_Budi.pdf', media_url: 'https://gw.test/media/cv', media_status: 'ok' } },
      { id: id(2), created_at: at(2), message_type: 'sticker', content: { type: 'sticker', media_url: 'https://gw.test/media/s.webp', mime_type: 'image/webp' } },
    ]);
    expect(message).toEqual({
      type: 'document', media_url: 'https://gw.test/media/cv', filename: 'CV_Budi.pdf', media_status: 'ok',
      text: '[document: CV_Budi.pdf]\n[sticker]',
    });
  });

  it('carries a sticker when it is the only media in the burst', () => {
    expect(combineBurst([
      { id: id(1), created_at: at(1), message_type: 'sticker', content: { type: 'sticker', mime_type: 'image/webp' } },
    ])).toEqual({ type: 'sticker', mime_type: 'image/webp', text: '[sticker]' });
  });

  it('keeps a caption next to its media marker', () => {
    const message = combineBurst([{ id: id(1), created_at: at(1), message_type: 'image', content: { type: 'image', text: 'Model seperti ini', media_url: 'https://gw.test/media/img' } }]);
    expect(message).toMatchObject({ type: 'image', text: '[image] Model seperti ini', media_url: 'https://gw.test/media/img' });
  });
});

describe('formatHistory', () => {
  it('labels speakers and flattens whitespace', () => {
    expect(formatHistory([
      { direction: 'INBOUND', role: 'USER', message_type: 'text', content: { type: 'text', text: 'Halo\n\nada sofa?' } },
      { direction: 'OUTBOUND', role: 'ASSISTANT', message_type: 'text', content: { type: 'text', text: 'Terima kasih, kami teruskan ke tim Sales.' } },
    ])).toEqual(['Customer: Halo ada sofa?', 'Assistant: Terima kasih, kami teruskan ke tim Sales.']);
  });

  it('clips a long turn', () => {
    const [line] = formatHistory([{ direction: 'INBOUND', role: 'USER', message_type: 'text', content: { text: 'x'.repeat(2000) } }]);
    expect(line!.length).toBeLessThan(520);
    expect(line!.endsWith('…')).toBe(true);
  });
});

describe('inboundDebounceMs', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('defaults to 25 seconds, long enough for a three-bubble question', () => {
    expect(inboundDebounceMs()).toBe(DEFAULT_INBOUND_DEBOUNCE_MS);
    expect(DEFAULT_INBOUND_DEBOUNCE_MS).toBe(25_000);
  });

  it('honours INBOUND_DEBOUNCE_MS, including 0 to switch merging off', () => {
    vi.stubEnv('INBOUND_DEBOUNCE_MS', '0');
    expect(inboundDebounceMs()).toBe(0);
    vi.stubEnv('INBOUND_DEBOUNCE_MS', 'nonsense');
    expect(inboundDebounceMs()).toBe(DEFAULT_INBOUND_DEBOUNCE_MS);
  });
});

/** created_at in microseconds, as the claim's SQL computes it for planBurstClaim. */
const micros = (iso: string | Date) => String(new Date(iso).getTime() * 1000);

/**
 * A scripted PoolClient. A claim reads the anchor, then the candidate rows planBurstClaim decides
 * over, then stamps and reads history — so the fake answers by what the SQL asks for. The
 * candidates are the burst (unprocessed, or stamped with `stampedBy`) plus, with `newerPending`,
 * one later bubble nobody has processed yet.
 */
function fakeClient(state: {
  anchor: { id: string; created_at: string; processed_in_message_id: string | null } | null;
  newerPending?: boolean;
  burst?: BurstMessageRow[];
  /** The anchor that already stamped the burst rows (a retry); unprocessed when absent. */
  stampedBy?: string;
  history?: Array<{ direction: string; role: string; message_type: string; content: unknown }>;
  /** Null stands for an older row with no contact, where history falls back to the conversation. */
  owner?: { contact_id: string | null; chatbot_id: string } | null;
}) {
  const candidates = [
    ...(state.burst ?? []).map((row) => ({ ...row, at_us: micros(row.created_at), processed_in_message_id: state.stampedBy ?? null })),
    ...(state.newerPending ? [{ ...bubble(9, 'one more thing', 59), at_us: micros(at(59)), processed_in_message_id: null }] : []),
  ];
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FOR UPDATE')) {
      return state.anchor ? { rows: [{ ...state.anchor, at_us: micros(state.anchor.created_at) }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.includes('UPDATE conversation_messages SET processed_in_message_id')) return { rows: [], rowCount: state.burst?.length ?? 1 };
    if (sql.includes('SELECT contact_id, chatbot_id FROM conversations')) {
      const owner = state.owner === undefined ? { contact_id: CONTACT, chatbot_id: CHATBOT } : state.owner;
      return { rows: owner ? [owner] : [], rowCount: owner ? 1 : 0 };
    }
    if (sql.includes("role IN ('USER', 'ASSISTANT')")) return { rows: state.history ?? [], rowCount: state.history?.length ?? 0 };
    if (sql.includes('LIMIT $5')) return { rows: [...candidates].reverse(), rowCount: candidates.length };
    throw new Error(`unexpected SQL: ${sql}`);
  });
  const database = { transaction: vi.fn(async (work: (client: { query: typeof query }) => unknown) => work({ query })), query };
  return { service: new InboundBurstService(database as never), query };
}

describe('InboundBurstService.claim', () => {
  it('steps aside when a newer message from the customer is still waiting', async () => {
    const { service, query } = fakeClient({ anchor: { id: id(1), created_at: at(1), processed_in_message_id: null }, newerPending: true });
    await expect(service.claim(CONVERSATION, id(1))).resolves.toEqual({ action: 'skip', reason: 'newer_message_pending' });
    expect(query.mock.calls.some(([sql]) => String(sql).includes('UPDATE conversation_messages'))).toBe(false);
  });

  it('processes the whole burst from the newest message, stamping every bubble with its id', async () => {
    const { service, query } = fakeClient({
      anchor: { id: id(4), created_at: at(4), processed_in_message_id: null },
      burst: masud,
      history: [{ direction: 'OUTBOUND', role: 'ASSISTANT', message_type: 'text', content: { text: 'Terima kasih.' } }],
    });
    const claim = await service.claim(CONVERSATION, id(4));

    expect(claim).toEqual({
      action: 'process',
      message_ids: [id(1), id(2), id(3), id(4)],
      message: { type: 'text', text: 'Hi\nThis is Masud from Surabaya\nI would like to order bed for us.\nWould you please guide us.' },
      history: ['Assistant: Terima kasih.'],
    });
    const stamp = query.mock.calls.find(([sql]) => String(sql).includes('UPDATE conversation_messages'))!;
    expect(stamp[1]).toEqual([id(4), [id(1), id(2), id(3), id(4)]]);
    // History stops before the first bubble of the burst, so the burst is never its own context.
    const history = query.mock.calls.find(([sql]) => String(sql).includes("role IN ('USER', 'ASSISTANT')"))!;
    expect(history[1]!.slice(0, 3)).toEqual([CONTACT, at(1), id(1)]);
  });

  it('reads history for the whole contact, not just this conversation row', async () => {
    // A conversation is closed the moment the bot replies, so a customer chasing the same answer
    // all morning has an empty history when it is scoped to one row — and that is exactly the
    // customer a human most needs to see.
    const { service, query } = fakeClient({ anchor: { id: id(4), created_at: at(4), processed_in_message_id: null }, burst: masud });
    await service.claim(CONVERSATION, id(4));
    const history = query.mock.calls.find(([sql]) => String(sql).includes("role IN ('USER', 'ASSISTANT')"))!;
    expect(String(history[0])).toContain('cv.contact_id = $1::uuid');
    expect(history[1]![0]).toBe(CONTACT);
  });

  it('falls back to the conversation when the row has no contact', async () => {
    const { service, query } = fakeClient({ anchor: { id: id(4), created_at: at(4), processed_in_message_id: null }, burst: masud, owner: null });
    await service.claim(CONVERSATION, id(4));
    const history = query.mock.calls.find(([sql]) => String(sql).includes("role IN ('USER', 'ASSISTANT')"))!;
    expect(String(history[0])).toContain('cv.id = $1::uuid');
    expect(history[1]![0]).toBe(CONVERSATION);
  });

  it('on a retry, re-reads the burst it already stamped instead of widening it', async () => {
    const { service } = fakeClient({ anchor: { id: id(4), created_at: at(4), processed_in_message_id: id(4) }, newerPending: true, burst: masud, stampedBy: id(4) });
    const claim = await service.claim(CONVERSATION, id(4));
    // A retry does not step aside for a newer message, and does not take it in: that one gets its own run.
    expect(claim.action).toBe('process');
    expect(claim.action === 'process' && claim.message_ids).toEqual([id(1), id(2), id(3), id(4)]);
  });

  it('reads created_at back as text so a microsecond timestamp is not truncated to a Date', async () => {
    // A millisecond Date made every anchor look older than its own row: the newer-message check
    // then matched the anchor itself and every job stepped aside with nothing ever processed.
    const { service, query } = fakeClient({ anchor: { id: id(4), created_at: at(4), processed_in_message_id: null }, burst: masud });
    await service.claim(CONVERSATION, id(4));
    const anchorSql = String(query.mock.calls.find(([sql]) => String(sql).includes('FOR UPDATE'))![0]);
    const burstSql = String(query.mock.calls.find(([sql]) => String(sql).includes('LIMIT $5'))![0]);
    expect(anchorSql).toContain('created_at::text AS created_at');
    expect(burstSql).toContain('created_at::text AS created_at');
    // The order planBurstClaim compares on is computed by Postgres, to the microsecond.
    expect(anchorSql).toContain('(extract(epoch FROM created_at) * 1000000)::bigint::text AS at_us');
    expect(burstSql).toContain('(extract(epoch FROM created_at) * 1000000)::bigint::text AS at_us');
  });

  it('skips a message a later run already covered', async () => {
    const { service } = fakeClient({ anchor: { id: id(2), created_at: at(2), processed_in_message_id: id(4) } });
    await expect(service.claim(CONVERSATION, id(2))).resolves.toEqual({ action: 'skip', reason: 'already_processed', processed_in_message_id: id(4) });
  });

  it('404s a message that is not an inbound message of the conversation', async () => {
    const { service } = fakeClient({ anchor: null });
    await expect(service.claim(CONVERSATION, id(9))).rejects.toThrow(/not found/);
  });
});

describe('InboundBurstService.coveredBy', () => {
  it('rebuilds the burst an anchor processed, for a resend', async () => {
    const database = { query: vi.fn().mockResolvedValue({ rows: masud.slice(2), rowCount: 2 }) };
    const message = await new InboundBurstService(database as never).coveredBy(id(4));
    expect(message).toEqual({ type: 'text', text: 'I would like to order bed for us.\nWould you please guide us.' });
  });

  it('returns null for a message processed before bursts existed', async () => {
    const database = { query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }) };
    expect(await new InboundBurstService(database as never).coveredBy(id(4))).toBeNull();
  });
});
