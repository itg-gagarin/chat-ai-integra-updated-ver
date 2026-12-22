import { randomUUID } from 'node:crypto';

/** The header the API's CorrelationMiddleware reads; the API echoes it back. */
export const CORRELATION_HEADER = 'x-correlation-id';

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/**
 * The worker's only way to do anything: a POST to the API with the service token. Every call
 * carries the correlation id of the job it serves, so the API's logs and `llm_calls` rows for an
 * inbound message share the id its webhook was given.
 */
export function createApiClient(options: { baseUrl: string; token: string; fetch?: Fetch; timeoutMs?: number }) {
  const send = options.fetch ?? ((input, init) => fetch(input, init));
  return async function fetchJson(path: string, body: unknown, correlationId: string): Promise<unknown> {
    const response = await send(`${options.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-service-token': options.token, [CORRELATION_HEADER]: correlationId },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`API ${path} failed (${response.status}): ${JSON.stringify(result).slice(0, 500)}`);
    return result;
  };
}

interface JobLike { id?: string; data?: unknown }

const minted = new WeakMap<object, string>();

/**
 * The correlation id a job runs under. An inbound message's job carries the one the API made when
 * its webhook arrived. A job without one (the sweep, knowledge ingestion, or an inbound job queued
 * before correlation ids existed) gets a new id, kept for the job object so its completed/failed
 * log line names the same id its API calls sent.
 */
export function jobCorrelationId(job: JobLike): string {
  const carried = (job.data as { correlation_id?: unknown } | undefined)?.correlation_id;
  if (typeof carried === 'string' && carried) return carried;
  let id = minted.get(job);
  if (!id) { id = randomUUID(); minted.set(job, id); }
  return id;
}

/** The worker's job lifecycle line: `job_completed` / `job_failed`, with the job's correlation id. */
export function jobLogLine(event: 'job_completed' | 'job_failed', queue: string, job: JobLike | undefined, error?: Error): string {
  return JSON.stringify({
    level: event === 'job_failed' ? 'error' : 'info',
    event, queue, job_id: job?.id,
    correlation_id: job ? jobCorrelationId(job) : null,
    ...(error ? { error: error.message } : {}),
  });
}
