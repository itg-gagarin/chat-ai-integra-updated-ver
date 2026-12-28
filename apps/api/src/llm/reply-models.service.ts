import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { knownAdmin } from '../auth/known-admin.sql';
import { DatabaseService } from '../database/database.service';
import { logEvent } from '../observability/structured-log';
import { AnthropicProvider } from './anthropic.provider';

export const REPLY_CHANNELS = ['whatsapp', 'email'] as const;
export type ReplyChannel = (typeof REPLY_CHANNELS)[number];
/** What may be chosen. The provider knows how each of these must be called. */
export const REPLY_MODELS = ['claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-opus-5-6', 'claude-haiku-5-5'] as const;
export const ReplyModelSchema = z.object({ channel: z.enum(REPLY_CHANNELS), model: z.enum(REPLY_MODELS).nullable() });

export interface ReplyModel {
  channel: ReplyChannel;
  /** Chosen here, or null for the server's own. */
  model: string | null;
  /** What the last reply to a customer on this channel was really written with. */
  last_used: { model: string; at: string } | null;
}

const KEY = 'reply_models';
const CACHE_MS = 10_000;

/** Which model writes the replies on each channel (migration 044). Classifying has its own model. */
@Injectable()
export class ReplyModelsService {
  private readonly logger = new Logger(ReplyModelsService.name);
  private cached: { at: number; value: Partial<Record<ReplyChannel, string>> } | null = null;

  constructor(private readonly database: DatabaseService, private readonly provider: AnthropicProvider) {}

  /** The model chosen for a channel, or undefined for the server's. A setting that cannot be read never stops a reply. */
  async modelFor(channel: string | undefined): Promise<string | undefined> {
    // The reply test names its model on the command line.
    if (process.env.REPLY_MODEL_FROM_ENV) return undefined;
    try {
      if (!this.cached || Date.now() - this.cached.at > CACHE_MS) this.cached = { at: Date.now(), value: await this.read() };
      return this.cached.value[channel === 'email' ? 'email' : 'whatsapp'];
    } catch (error) {
      logEvent(this.logger, 'warn', 'reply_models_unavailable', { error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }

  async get(): Promise<{ server_model: string | null; options: readonly string[]; channels: ReplyModel[] }> {
    const value = await this.read();
    const channels = await Promise.all(REPLY_CHANNELS.map(async (channel): Promise<ReplyModel> => {
      const last = (await this.database.query<{ model: string; created_at: Date | string }>(
        `SELECT l.model, l.created_at FROM llm_calls l JOIN conversations c ON c.id = l.conversation_id
          WHERE c.channel = $1 AND l.purpose = 'reply' AND l.status = 'ok' AND l.source = 'channel' AND l.model IS NOT NULL
          ORDER BY l.created_at DESC LIMIT 1`, [channel])).rows[0];
      return { channel, model: value[channel] ?? null, last_used: last ? { model: last.model, at: new Date(last.created_at).toISOString() } : null };
    }));
    return { server_model: process.env.ANTHROPIC_MODEL || null, options: REPLY_MODELS, channels };
  }

  /** Checked against the account's own key first: a model it cannot use would leave customers without a reply. */
  async save(input: z.infer<typeof ReplyModelSchema>, actorId: string | null) {
    if (input.model && !(await this.provider.hasModel(input.model))) {
      throw new BadRequestException(`Akun Anthropic di server ini tidak bisa memakai ${input.model}. Pilih model lain.`);
    }
    await this.database.query(
      `INSERT INTO app_settings(key, value, updated_by) VALUES ($1, jsonb_build_object($2::text, $3::text), ${knownAdmin('$4')})
       ON CONFLICT (key) DO UPDATE SET value = app_settings.value || EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [KEY, input.channel, input.model, actorId]);
    this.cached = null;
    logEvent(this.logger, 'info', 'reply_model_changed', { channel: input.channel, model: input.model, actor: actorId });
    return this.get();
  }

  private async read(): Promise<Partial<Record<ReplyChannel, string>>> {
    const value = (await this.database.query<{ value: unknown }>('SELECT value FROM app_settings WHERE key = $1', [KEY])).rows[0]?.value;
    const stored = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    return Object.fromEntries(REPLY_CHANNELS.flatMap((channel) => {
      const model = stored[channel];
      return typeof model === 'string' && (REPLY_MODELS as readonly string[]).includes(model) ? [[channel, model]] : [];
    }));
  }
}
