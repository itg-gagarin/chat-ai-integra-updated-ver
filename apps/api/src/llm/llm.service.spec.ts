import { describe, expect, it, vi } from 'vitest';
import { QueryContextualizerService } from '../rag/query-contextualizer.service';
import { RagChainService } from '../rag/rag-chain.service';
import { runWithContext } from '../observability/request-context';
import { LlmCallRecorder } from './llm-call-recorder.service';
import { LlmService } from './llm.service';
import type { ChatProvider } from './llm.types';

const CONVERSATION = '11111111-1111-4111-8111-111111111111';
const MESSAGE = '22222222-2222-4222-8222-222222222222';

const response = {
  id: 'msg_1', content: 'Halo', model: 'claude-sonnet-5', latency_ms: 12,
  usage: { input_tokens: 900, output_tokens: 40, cache_read_input_tokens: 850, cache_creation_input_tokens: 10 },
};

function harness(options: { provider?: Partial<ChatProvider>; query?: ReturnType<typeof vi.fn> } = {}) {
  const query = options.query ?? vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
  const provider: ChatProvider = {
    chat: vi.fn().mockResolvedValue(response),
    structuredChat: vi.fn().mockResolvedValue({ ...response, content: { category: 'SALES' } }),
    ...options.provider,
  };
  const llm = new LlmService(provider, { embed: vi.fn() }, new LlmCallRecorder({ query } as never));
  return { llm, provider, query };
}

/** The values of the one INSERT, by column. */
const inserted = (query: ReturnType<typeof vi.fn>) => {
  expect(query).toHaveBeenCalledTimes(1);
  const [sql, values] = query.mock.calls[0]! as [string, unknown[]];
  expect(sql).toContain('INSERT INTO llm_calls');
  const [correlation_id, purpose, conversation_id, inbound_message_id, source, model,
    input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, latency_ms, status, error] = values;
  return {
    correlation_id, purpose, conversation_id, inbound_message_id, source, model,
    input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, latency_ms, status, error,
  };
};

const inWorkerHop = <T>(work: () => Promise<T>) => runWithContext({
  correlation_id: 'corr-from-webhook', source: 'channel', conversation_id: CONVERSATION, inbound_message_id: MESSAGE,
}, work);

describe('LlmService records every chat call in llm_calls', () => {
  it('writes one row with the purpose, the usage and the request context, and returns the response untouched', async () => {
    const { llm, query } = harness();
    const result = await inWorkerHop(() => llm.chat([{ role: 'user', content: 'Halo' }], { purpose: 'reply', max_tokens: 100 }));

    expect(result).toBe(response);
    expect(inserted(query)).toMatchObject({
      correlation_id: 'corr-from-webhook', purpose: 'reply', conversation_id: CONVERSATION, inbound_message_id: MESSAGE,
      source: 'channel', model: 'claude-sonnet-5', input_tokens: 900, output_tokens: 40,
      cache_read_input_tokens: 850, cache_creation_input_tokens: 10, status: 'ok', error: null,
    });
    expect(typeof inserted(query).latency_ms).toBe('number');
  });

  it('stores no prompt and no answer', async () => {
    const { llm, query } = harness();
    await inWorkerHop(() => llm.chat([{ role: 'user', content: 'nomor saya 0812-555' }], { purpose: 'reply' }));
    expect(JSON.stringify(query.mock.calls[0])).not.toContain('0812-555');
    expect(JSON.stringify(query.mock.calls[0])).not.toContain('Halo');
  });

  it('records structured calls too, under their own purpose', async () => {
    const { llm, query } = harness();
    await inWorkerHop(() => llm.structuredChat([{ role: 'user', content: 'x' }], (value) => value, { purpose: 'classify_category' }));
    expect(inserted(query)).toMatchObject({ purpose: 'classify_category', status: 'ok', input_tokens: 900 });
  });

  it('records a failed call as an error and rethrows the same error', async () => {
    const failure = new Error('Anthropic 503: overloaded');
    const { llm, query } = harness({ provider: { chat: vi.fn().mockRejectedValue(failure) } });
    await expect(inWorkerHop(() => llm.chat([{ role: 'user', content: 'x' }], { purpose: 'reply', model: 'claude-sonnet-5' }))).rejects.toBe(failure);
    expect(inserted(query)).toMatchObject({
      purpose: 'reply', status: 'error', error: 'Anthropic 503: overloaded', model: 'claude-sonnet-5',
      input_tokens: null, output_tokens: null, correlation_id: 'corr-from-webhook',
    });
  });

  it('still answers when the insert fails, whether it rejects or throws', async () => {
    const rejecting = harness({ query: vi.fn().mockRejectedValue(new Error('relation "llm_calls" does not exist')) });
    await expect(rejecting.llm.chat([{ role: 'user', content: 'x' }], { purpose: 'reply' })).resolves.toBe(response);

    const throwing = harness({ query: vi.fn(() => { throw new Error('pool closed'); }) });
    await expect(throwing.llm.chat([{ role: 'user', content: 'x' }], { purpose: 'reply' })).resolves.toBe(response);
  });

  it('does not wait for the insert', async () => {
    let release!: () => void;
    const query = vi.fn(() => new Promise((resolve) => { release = () => resolve({ rows: [] }); }));
    const { llm } = harness({ query });
    await expect(llm.chat([{ role: 'user', content: 'x' }], { purpose: 'reply' })).resolves.toBe(response);
    release();
  });

  it('outside a request: no correlation id, source system, no conversation', async () => {
    const { llm, query } = harness();
    await llm.chat([{ role: 'user', content: 'x' }], { purpose: 'rag_answer' });
    expect(inserted(query)).toMatchObject({ correlation_id: null, source: 'system', conversation_id: null, inbound_message_id: null });
  });

  it('files a playground placeholder conversation id as no conversation', async () => {
    const { llm, query } = harness();
    await runWithContext({ correlation_id: 'c-1', source: 'playground', conversation_id: 'playground-simulation' },
      () => llm.chat([{ role: 'user', content: 'x' }], { purpose: 'reply' }));
    expect(inserted(query)).toMatchObject({ source: 'playground', conversation_id: null });
  });
});

describe('RAG callers name their purpose', () => {
  const chatting = () => ({ chat: vi.fn().mockResolvedValue({ content: 'standalone query', model: 'm', latency_ms: 1 }) });

  it('the contextualizer rewrites as rag_contextualize', async () => {
    const llm = chatting();
    await new QueryContextualizerService(llm as never).contextualize('bagaimana dengan itu?', ['Customer: harga meja?']);
    expect(llm.chat.mock.calls[0]![1]).toMatchObject({ purpose: 'rag_contextualize' });
  });

  it('the chain answers as rag_answer', async () => {
    const llm = chatting();
    const retrieval = { retrieve: vi.fn().mockResolvedValue([{ document: { pageContent: 'Meja jati.' }, score: 0.9 }]) };
    const builder = { build: vi.fn().mockReturnValue('Meja jati.') };
    const contextualizer = { contextualize: vi.fn().mockResolvedValue('meja') };
    await new RagChainService(contextualizer as never, retrieval as never, builder as never, llm as never).run('meja?', [], {});
    expect(llm.chat.mock.calls[0]![1]).toMatchObject({ purpose: 'rag_answer' });
  });
});
