import { createHash } from 'node:crypto';

/** Langfuse's side of a model call: the plain parts, without a database or a network. */
export interface LangfuseConfig { baseUrl: string; publicKey: string; secretKey: string; environment: string }

/** Langfuse accepts lower-case letters, digits, - and _, 40 at most, not starting with "langfuse". */
const ENVIRONMENT = /^(?!langfuse)[a-z0-9_-]{1,40}$/;

/** Null while either key is missing: then nothing is sent and the page says it is not connected. */
export function langfuseConfig(env: Record<string, string | undefined> = process.env): LangfuseConfig | null {
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = env.LANGFUSE_SECRET_KEY?.trim();
  if (!publicKey || !secretKey) return null;
  const configured = env.LANGFUSE_ENVIRONMENT?.trim() ?? '';
  return {
    baseUrl: (env.LANGFUSE_BASE_URL?.trim() || 'https://cloud.langfuse.com').replace(/\/+$/, ''),
    publicKey, secretKey,
    environment: ENVIRONMENT.test(configured) ? configured : env.NODE_ENV === 'production' ? 'production' : 'development',
  };
}

export interface LangfuseCallRow {
  id: string;
  created_at: Date | string;
  correlation_id: string | null;
  conversation_id: string | null;
  source: string;
  purpose: string;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_input_tokens: number | null;
  cache_creation_input_tokens: number | null;
  latency_ms: number | null;
  status: 'ok' | 'error';
}

const hex = (text: string, length: number) => createHash('sha256').update(text).digest('hex').slice(0, length);
const nano = (ms: number) => `${Math.round(ms)}000000`;
const text = (key: string, value: string) => ({ key, value: { stringValue: value } });

/**
 * One OpenTelemetry span per call, as Langfuse reads it (`langfuse.*` attributes, OTLP/JSON). The ids
 * follow from our own, so a call sent twice is still one call there.
 *
 * Only what a bill needs: purpose, model, tokens, time and outcome, and our conversation id to group
 * by. Never the prompt, the answer, a name, a number, or the provider's error text, which can quote them.
 */
export function langfuseSpan(call: LangfuseCallRow, environment: string) {
  const end = new Date(call.created_at).getTime();
  const usage = Object.fromEntries(([
    ['input', call.input_tokens], ['output', call.output_tokens],
    ['cache_read_input_tokens', call.cache_read_input_tokens], ['cache_creation_input_tokens', call.cache_creation_input_tokens],
  ] as const).filter(([, tokens]) => tokens != null && tokens > 0));
  const failed = call.status === 'error';
  return {
    traceId: hex(call.correlation_id ?? call.id, 32),
    spanId: hex(call.id, 16),
    name: call.purpose,
    kind: 3,
    startTimeUnixNano: nano(end - Math.max(0, call.latency_ms ?? 0)),
    endTimeUnixNano: nano(end),
    attributes: [
      text('langfuse.observation.type', 'generation'),
      text('langfuse.trace.name', call.source),
      text('langfuse.environment', environment),
      text('langfuse.observation.metadata.source', call.source),
      ...(call.conversation_id ? [text('langfuse.session.id', call.conversation_id)] : []),
      ...(call.model ? [text('langfuse.observation.model.name', call.model)] : []),
      ...(Object.keys(usage).length ? [text('langfuse.observation.usage_details', JSON.stringify(usage))] : []),
      ...(failed ? [text('langfuse.observation.level', 'ERROR'), text('langfuse.observation.status_message', 'Model call failed')] : []),
    ],
    status: failed ? { code: 2 } : { code: 1 },
  };
}

export function otlpBody(calls: ReadonlyArray<LangfuseCallRow>, environment: string) {
  return {
    resourceSpans: [{
      resource: { attributes: [text('service.name', 'wa-assistant')] },
      scopeSpans: [{ scope: { name: 'wa-assistant' }, spans: calls.map((call) => langfuseSpan(call, environment)) }],
    }],
  };
}

export type MetricRow = Record<string, string | number | null>;

const number = (value: unknown) => { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; };
export const costOf = (row: MetricRow) => number(row.sum_totalCost);

/** Langfuse's hours are UTC; its text may come without saying so. */
function utc(value: unknown): number {
  const raw = String(value ?? '');
  return Date.parse(/(z|[+-]\d\d:?\d\d)$/i.test(raw) ? raw : `${raw.replace(' ', 'T')}Z`);
}

/** Cost per hour added up into days of `timezone`, as the rest of the reports count them. */
export function costPerDay(rows: ReadonlyArray<MetricRow>, timezone: string): Map<string, number> {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const days = new Map<string, number>();
  for (const row of rows) {
    const at = utc(row.time_dimension);
    if (Number.isNaN(at)) continue;
    const day = format.format(at);
    days.set(day, (days.get(day) ?? 0) + costOf(row));
  }
  return days;
}
