import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Where a model call came from. `channel` is a real WhatsApp message (webhook, worker hops);
 * `playground` is a preview from the dashboard that has no conversation row; `knowledge` is the
 * knowledge base; `system` is everything else, including work outside any request.
 */
export const CALL_SOURCES = ['channel', 'playground', 'knowledge', 'system'] as const;
export type CallSource = (typeof CALL_SOURCES)[number];

/**
 * What one request knows about itself, readable from any service it reaches without threading it
 * through every signature: the correlation id of the inbound message it serves, and — on the
 * worker's internal hops — the conversation and message it is about.
 */
export interface RequestContext {
  correlation_id: string;
  source: CallSource;
  conversation_id: string | null;
  inbound_message_id: string | null;
  /** The channel the message came in on, when it is not WhatsApp: the prompts name it. */
  channel?: string;
  /** The account signed in, once the guard has checked it. */
  admin_id?: string;
}

export const CORRELATION_HEADER = 'x-correlation-id';

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `work` with its own context. Everything it awaits, however deep, reads the same one. */
export function runWithContext<T>(context: Partial<RequestContext> & { correlation_id: string }, work: () => T): T {
  return storage.run({
    source: 'system', conversation_id: null, inbound_message_id: null, ...context,
  }, work);
}

/** The context of the request in flight, or undefined outside one (startup, timers, tests). */
export function requestContext(): RequestContext | undefined {
  return storage.getStore();
}

/**
 * Narrows the context once a service learns which conversation it is in — the webhook only knows
 * after the message is stored. A no-op outside a request.
 */
export function updateRequestContext(patch: Partial<Pick<RequestContext, 'conversation_id' | 'inbound_message_id' | 'channel' | 'admin_id'>>): void {
  const context = storage.getStore();
  if (context) Object.assign(context, patch);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Only a real uuid reaches a uuid column; anything else (a playground placeholder) is null. */
export function contextUuid(value: unknown): string | null {
  return typeof value === 'string' && UUID.test(value) ? value : null;
}

/**
 * A correlation id from a header is written into every log line, so it is accepted only when it
 * looks like one: short, and nothing that could forge a second line or break JSON.
 */
export function acceptableCorrelationId(value: unknown): string | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  return typeof candidate === 'string' && /^[A-Za-z0-9._:-]{8,128}$/.test(candidate) ? candidate : null;
}
