import { Injectable, type NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  CORRELATION_HEADER, acceptableCorrelationId, contextUuid, runWithContext, type CallSource,
} from './request-context';

interface MiddlewareRequest {
  headers: Record<string, string | string[] | undefined>;
  originalUrl?: string;
  url?: string;
  body?: unknown;
}
interface MiddlewareResponse { setHeader(name: string, value: string): unknown }

/**
 * The worker's three hops for one inbound message. Their bodies name the conversation and the
 * message, so the context carries them and every model call on the hop is filed under them. No
 * other body is read: a dashboard request is not trusted to say which conversation it is about.
 */
const INTERNAL_MESSAGE_PATHS = ['/api/v1/channels/internal/claim', '/api/v1/channels/internal/complete', '/api/v1/playground/internal/process'];

/** Which kind of work a path is, for `llm_calls.source`. Previews from the dashboard count as playground. */
export function sourceOf(path: string): CallSource {
  if (path.startsWith('/api/v1/channels/') || path.startsWith('/api/v1/playground/internal/')) return 'channel';
  if (path.startsWith('/api/v1/playground/') || path.startsWith('/api/v1/rules/')) return 'playground';
  if (path.startsWith('/api/v1/knowledge/') || path.startsWith('/api/v1/rag/')) return 'knowledge';
  return 'system';
}

function messageIds(path: string, body: unknown) {
  if (!INTERNAL_MESSAGE_PATHS.includes(path) || !body || typeof body !== 'object') return { conversation_id: null, inbound_message_id: null };
  const fields = body as Record<string, unknown>;
  return {
    conversation_id: contextUuid(fields.conversation_id),
    inbound_message_id: contextUuid(fields.inbound_message_id ?? fields.message_id),
  };
}

/**
 * Gives every request a correlation id: the worker's `x-correlation-id` when it sent one, a new
 * one otherwise (the dashboard, the webhook). It is echoed in the response header and held in
 * AsyncLocalStorage for the rest of the request, where logs and `llm_calls` read it.
 *
 * Nest parses the body before module middleware runs, so the internal hops' ids are known here.
 */
@Injectable()
export class CorrelationMiddleware implements NestMiddleware {
  use(request: MiddlewareRequest, response: MiddlewareResponse, next: () => void) {
    const correlationId = acceptableCorrelationId(request.headers[CORRELATION_HEADER]) ?? randomUUID();
    const path = (request.originalUrl ?? request.url ?? '').split('?')[0]!;
    response.setHeader(CORRELATION_HEADER, correlationId);
    runWithContext({ correlation_id: correlationId, source: sourceOf(path), ...messageIds(path, request.body) }, next);
  }
}
