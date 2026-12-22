import { describe, expect, it, vi } from 'vitest';
import { CorrelationMiddleware, sourceOf } from './correlation.middleware';
import { requestContext, updateRequestContext, type RequestContext } from './request-context';
import { logEvent } from './structured-log';

const CONVERSATION = '11111111-1111-4111-8111-111111111111';
const MESSAGE = '22222222-2222-4222-8222-222222222222';

/** Runs the middleware, then reads the context the way a service deep inside the request would. */
async function through(request: { headers?: Record<string, string>; url: string; body?: unknown }) {
  const headers: Record<string, string> = {};
  const response = { setHeader: (name: string, value: string) => { headers[name] = value; } };
  const seen = await new Promise<RequestContext | undefined>((resolve) => {
    new CorrelationMiddleware().use({ headers: request.headers ?? {}, originalUrl: request.url, body: request.body }, response, () => {
      // An await and a timer in between, as a real handler has: the context must survive both.
      void Promise.resolve().then(() => setTimeout(() => resolve(requestContext() && { ...requestContext()! }), 0));
    });
  });
  return { headers, seen };
}

describe('CorrelationMiddleware', () => {
  it('uses the worker\'s x-correlation-id and echoes it', async () => {
    const { headers, seen } = await through({ headers: { 'x-correlation-id': 'corr-from-webhook-1' }, url: '/api/v1/channels/internal/claim' });
    expect(headers['x-correlation-id']).toBe('corr-from-webhook-1');
    expect(seen?.correlation_id).toBe('corr-from-webhook-1');
  });

  it('makes a new id when there is none, as for the dashboard and the webhook', async () => {
    const { headers, seen } = await through({ url: '/api/v1/reporting/summary?days=30' });
    expect(seen?.correlation_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(headers['x-correlation-id']).toBe(seen?.correlation_id);
    expect(seen?.source).toBe('system');
  });

  it('refuses a header that could forge a log line', async () => {
    const { seen } = await through({ headers: { 'x-correlation-id': 'a"}\n{"event":"fake' }, url: '/health' });
    expect(seen?.correlation_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('reads the conversation and message from the worker\'s internal hops only', async () => {
    const claim = await through({ url: '/api/v1/channels/internal/claim', body: { conversation_id: CONVERSATION, message_id: MESSAGE } });
    expect(claim.seen).toMatchObject({ conversation_id: CONVERSATION, inbound_message_id: MESSAGE, source: 'channel' });

    const complete = await through({ url: '/api/v1/channels/internal/complete', body: { conversation_id: CONVERSATION, inbound_message_id: MESSAGE } });
    expect(complete.seen).toMatchObject({ conversation_id: CONVERSATION, inbound_message_id: MESSAGE });

    const process = await through({ url: '/api/v1/playground/internal/process', body: { conversation_id: CONVERSATION, message_id: MESSAGE } });
    expect(process.seen).toMatchObject({ conversation_id: CONVERSATION, inbound_message_id: MESSAGE, source: 'channel' });

    const dashboard = await through({ url: '/api/v1/playground/simulate/process', body: { conversation_id: CONVERSATION } });
    expect(dashboard.seen).toMatchObject({ conversation_id: null, inbound_message_id: null, source: 'playground' });
  });

  it('keeps two concurrent requests apart', async () => {
    const [first, second] = await Promise.all([
      through({ headers: { 'x-correlation-id': 'first-request-1' }, url: '/health' }),
      through({ headers: { 'x-correlation-id': 'second-request-2' }, url: '/health' }),
    ]);
    expect(first.seen?.correlation_id).toBe('first-request-1');
    expect(second.seen?.correlation_id).toBe('second-request-2');
  });

  it.each([
    ['/api/v1/channels/webhook', 'channel'],
    ['/api/v1/playground/internal/process', 'channel'],
    ['/api/v1/playground/chat', 'playground'],
    ['/api/v1/rules/policy/simulate', 'playground'],
    ['/api/v1/knowledge/abc/process', 'knowledge'],
    ['/api/v1/rag/search', 'knowledge'],
    ['/api/v1/settings', 'system'],
  ])('%s is %s', (path, source) => {
    expect(sourceOf(path)).toBe(source);
  });
});

describe('logEvent', () => {
  const logger = () => ({ log: vi.fn(), warn: vi.fn(), error: vi.fn() });

  it('adds the request context to the line, and lets explicit fields win', async () => {
    const sink = logger();
    await new Promise<void>((resolve) => {
      new CorrelationMiddleware().use({ headers: { 'x-correlation-id': 'corr-log-0001' }, originalUrl: '/api/v1/channels/webhook' }, { setHeader: () => undefined }, () => {
        updateRequestContext({ conversation_id: CONVERSATION });
        logEvent(sink, 'warn', 'something', { inbound_message_id: MESSAGE, detail: 1 });
        resolve();
      });
    });
    expect(sink.warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sink.warn.mock.calls[0]![0])).toEqual({
      event: 'something', level: 'warn', correlation_id: 'corr-log-0001',
      conversation_id: CONVERSATION, inbound_message_id: MESSAGE, detail: 1,
    });
  });

  it('works outside a request, with null ids', () => {
    const sink = logger();
    logEvent(sink, 'error', 'boom');
    expect(JSON.parse(sink.error.mock.calls[0]![0])).toMatchObject({ event: 'boom', level: 'error', correlation_id: null });
    logEvent(sink, 'info', 'fine');
    expect(sink.log).toHaveBeenCalledTimes(1);
  });
});
