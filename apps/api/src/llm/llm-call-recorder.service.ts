import { Injectable, Logger, Optional } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { contextUuid, requestContext } from '../observability/request-context';
import { logEvent, errorText } from '../observability/structured-log';
import type { LlmPurpose, LlmUsage } from './llm.types';

/** One finished model call. Never the prompt or the answer: the conversation tables hold those. */
export interface LlmCallRecord {
  purpose: LlmPurpose;
  model: string | null;
  usage?: LlmUsage;
  latency_ms: number;
  status: 'ok' | 'error';
  error?: string | null;
}

const INSERT_SQL = `INSERT INTO llm_calls(correlation_id, purpose, conversation_id, inbound_message_id, source, model,
    input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, latency_ms, status, error, admin_id)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`;

const tokens = (value: number | undefined) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null);

/**
 * Writes `llm_calls` (migration 022). The correlation id, conversation, message and source come
 * from the request in flight (observability/request-context), not from the caller.
 *
 * Fire and forget: the insert is not awaited, and a failed insert is a warning, never an error
 * the message flow sees. Failing to record a reply must not cost the customer the reply.
 */
@Injectable()
export class LlmCallRecorder {
  private readonly logger = new Logger(LlmCallRecorder.name);

  constructor(@Optional() private readonly database?: DatabaseService) {}

  record(call: LlmCallRecord): void {
    if (!this.database) return;
    const context = requestContext();
    try {
      this.database.query(INSERT_SQL, [
        context?.correlation_id ?? null, call.purpose,
        contextUuid(context?.conversation_id), contextUuid(context?.inbound_message_id), context?.source ?? 'system',
        call.model || null,
        tokens(call.usage?.input_tokens), tokens(call.usage?.output_tokens),
        tokens(call.usage?.cache_read_input_tokens), tokens(call.usage?.cache_creation_input_tokens),
        Math.max(0, Math.round(call.latency_ms)), call.status, call.error ? call.error.slice(0, 500) : null, contextUuid(context?.admin_id),
      ]).catch((error: unknown) => this.warn(call, error));
    } catch (error) {
      this.warn(call, error);
    }
  }

  private warn(call: LlmCallRecord, error: unknown) {
    logEvent(this.logger, 'warn', 'llm_call_not_recorded', { purpose: call.purpose, error: errorText(error) });
  }
}
