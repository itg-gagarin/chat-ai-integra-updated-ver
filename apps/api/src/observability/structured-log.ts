import { requestContext } from './request-context';

export type LogLevel = 'info' | 'warn' | 'error';

/** The part of Nest's Logger this needs, so a test can pass a plain object. */
export interface LineLogger {
  log(message: string): unknown;
  warn(message: string): unknown;
  error(message: string): unknown;
}

/**
 * One JSON log line: `event`, `level`, and the correlation id, conversation and inbound message of
 * the request in flight, so a message can be followed from the webhook through the worker's hops
 * to every model call. Fields the caller passes win over the context — a service that moved the
 * message to another conversation knows better than the request it arrived on.
 */
export function logEvent(logger: LineLogger, level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
  const context = requestContext();
  const line = JSON.stringify({
    event,
    level,
    correlation_id: context?.correlation_id ?? null,
    conversation_id: context?.conversation_id ?? null,
    inbound_message_id: context?.inbound_message_id ?? null,
    ...fields,
  });
  if (level === 'error') logger.error(line);
  else if (level === 'warn') logger.warn(line);
  else logger.log(line);
}

/** An error as one short line for a log field. */
export function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}
