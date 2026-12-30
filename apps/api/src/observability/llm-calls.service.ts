import { Injectable, Logger } from '@nestjs/common';
import type { DataScope } from '../auth/departments';
import { assertConversationVisible } from '../channels/conversation-scope';
import { DatabaseService } from '../database/database.service';
import { logEvent } from './structured-log';

/** The least and the default: a call's record is never deleted within a year, whatever the setting says. */
export const MIN_LLM_CALLS_RETENTION_DAYS = 365;
/** A conversation rarely makes more than a few calls per message; this only bounds a runaway one. */
const CONVERSATION_CALL_LIMIT = 500;

export function retentionDays(env: Record<string, string | undefined> = process.env): number {
  const configured = Number(env.LLM_CALLS_RETENTION_DAYS);
  return Number.isFinite(configured) ? Math.max(Math.trunc(configured), MIN_LLM_CALLS_RETENTION_DAYS) : MIN_LLM_CALLS_RETENTION_DAYS;
}

export interface ModelCall {
  id: string;
  created_at: string;
  correlation_id: string | null;
  inbound_message_id: string | null;
  purpose: string;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_input_tokens: number | null;
  cache_creation_input_tokens: number | null;
  latency_ms: number | null;
  status: 'ok' | 'error';
  error: string | null;
}

/** The calls made for one inbound message: one correlation id, oldest call first. */
export interface ModelCallGroup {
  correlation_id: string | null;
  inbound_message_id: string | null;
  started_at: string;
  calls: ModelCall[];
  input_tokens: number;
  output_tokens: number;
  failed: number;
}

/**
 * Groups calls (oldest first) by correlation id, in the order the groups began. Calls recorded
 * without a correlation id each stand alone rather than being lumped into one group that means
 * nothing.
 */
export function groupModelCalls(calls: ReadonlyArray<ModelCall>): ModelCallGroup[] {
  const groups: ModelCallGroup[] = [];
  const byCorrelation = new Map<string, ModelCallGroup>();
  for (const call of calls) {
    let group = call.correlation_id ? byCorrelation.get(call.correlation_id) : undefined;
    if (!group) {
      group = { correlation_id: call.correlation_id, inbound_message_id: call.inbound_message_id, started_at: call.created_at, calls: [], input_tokens: 0, output_tokens: 0, failed: 0 };
      groups.push(group);
      if (call.correlation_id) byCorrelation.set(call.correlation_id, group);
    }
    group.calls.push(call);
    group.inbound_message_id ??= call.inbound_message_id;
    group.input_tokens += call.input_tokens ?? 0;
    group.output_tokens += call.output_tokens ?? 0;
    if (call.status === 'error') group.failed += 1;
  }
  return groups;
}

/**
 * A conversation's calls: those filed under it, and those of its messages — a message that moved
 * to a new conversation when the customer changed the subject takes its calls with it, and the
 * conversation it left no longer shows them.
 */
const CONVERSATION_CALLS_SQL = `
  SELECT lc.id, lc.created_at, lc.correlation_id, lc.inbound_message_id, lc.purpose, lc.model,
         lc.input_tokens, lc.output_tokens, lc.cache_read_input_tokens, lc.cache_creation_input_tokens,
         lc.latency_ms, lc.status, lc.error
  FROM llm_calls lc
  WHERE (lc.conversation_id = $1 AND NOT EXISTS (
          SELECT 1 FROM conversation_messages m WHERE m.id = lc.inbound_message_id AND m.conversation_id <> $1))
     OR lc.inbound_message_id IN (SELECT id FROM conversation_messages WHERE conversation_id = $1 AND direction = 'INBOUND')
  ORDER BY lc.created_at ASC, lc.id ASC
  LIMIT $2`;

/** One statement, so a call is always in exactly one of the two tables. */
const PURGE_SQL = `
  WITH gone AS (
    DELETE FROM llm_calls WHERE created_at < now() - make_interval(days => $1) RETURNING id
  ), kept AS (
    INSERT INTO llm_usage_daily AS d (day, purpose, model, long_prompt, source, admin_id, calls, failed, input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens)
    SELECT day, purpose, COALESCE(model, ''), long_prompt, source, admin_id, sum(calls), sum(failed), sum(input_tokens), sum(output_tokens), sum(cache_read_input_tokens), sum(cache_creation_input_tokens)
    FROM (SELECT (created_at AT TIME ZONE 'Asia/Jakarta')::date AS day, purpose, model, source, COALESCE(admin_id::text, '') AS admin_id, 1 AS calls, (status = 'error')::int AS failed,
            COALESCE(input_tokens, 0)::bigint + COALESCE(cache_read_input_tokens, 0) + COALESCE(cache_creation_input_tokens, 0) > 100000 AS long_prompt,
            COALESCE(input_tokens, 0) AS input_tokens, COALESCE(output_tokens, 0) AS output_tokens,
            COALESCE(cache_read_input_tokens, 0) AS cache_read_input_tokens, COALESCE(cache_creation_input_tokens, 0) AS cache_creation_input_tokens
          FROM llm_calls WHERE id IN (SELECT id FROM gone)) calls
    GROUP BY 1, 2, 3, 4, 5, 6
    ON CONFLICT (day, purpose, model, long_prompt, source, admin_id) DO UPDATE SET
      calls = d.calls + excluded.calls, failed = d.failed + excluded.failed,
      input_tokens = d.input_tokens + excluded.input_tokens, output_tokens = d.output_tokens + excluded.output_tokens,
      cache_read_input_tokens = d.cache_read_input_tokens + excluded.cache_read_input_tokens,
      cache_creation_input_tokens = d.cache_creation_input_tokens + excluded.cache_creation_input_tokens
  )
  SELECT count(*)::int AS deleted FROM gone`;

/** Reads and purges `llm_calls` (migration 022). Writing is LlmCallRecorder's job. */
@Injectable()
export class LlmCallsService {
  private readonly logger = new Logger(LlmCallsService.name);

  constructor(private readonly database: DatabaseService) {}

  /** The calls for one conversation the caller may see; 404 outside their departments (Tahap 2). */
  async forConversation(conversationId: string, scope: DataScope) {
    await assertConversationVisible(this.database, conversationId, scope);
    const rows = (await this.database.query<Omit<ModelCall, 'created_at'> & { created_at: Date | string }>(
      CONVERSATION_CALLS_SQL, [conversationId, CONVERSATION_CALL_LIMIT],
    )).rows;
    const calls = rows.map((row) => ({ ...row, created_at: new Date(row.created_at).toISOString() }));
    return {
      groups: groupModelCalls(calls),
      totals: {
        calls: calls.length,
        failed: calls.filter((call) => call.status === 'error').length,
        input_tokens: calls.reduce((sum, call) => sum + (call.input_tokens ?? 0), 0),
        output_tokens: calls.reduce((sum, call) => sum + (call.output_tokens ?? 0), 0),
      },
      truncated: calls.length >= CONVERSATION_CALL_LIMIT,
    };
  }

  /** Daily, from the worker's maintenance queue: rows older than LLM_CALLS_RETENTION_DAYS go, and their tokens stay in llm_usage_daily. */
  async purge(days = retentionDays()) {
    const result = await this.database.query<{ deleted: number }>(PURGE_SQL, [days]);
    const deleted = result.rows[0]?.deleted ?? 0;
    if (deleted) logEvent(this.logger, 'info', 'llm_calls_purged', { deleted, retention_days: days });
    return { deleted, retention_days: days };
  }
}
