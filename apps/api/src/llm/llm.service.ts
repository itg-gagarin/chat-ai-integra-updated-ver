import { Inject, Injectable, Optional } from '@nestjs/common';
import { promptForEmail } from '../email/email-text';
import { requestContext } from '../observability/request-context';
import { ReplyModelsService } from './reply-models.service';
import { LlmCallRecorder } from './llm-call-recorder.service';
import {
  CHAT_PROVIDER, EMBEDDING_PROVIDER,
  type ChatMessage, type ChatOptions, type ChatProvider, type EmbeddingProvider, type LlmPurpose, type LlmResponse,
} from './llm.types';

/** Every call through the facade says why it is made; that is what `llm_calls.purpose` records. */
export type RecordedChatOptions = ChatOptions & { purpose: LlmPurpose };

/** For a message that came by email, the instructions say email where they were written for WhatsApp. */
function forChannel(messages: ChatMessage[]): ChatMessage[] {
  if (requestContext()?.channel !== 'email') return messages;
  return messages.map((message) => message.role === 'system' ? { ...message, content: promptForEmail(message.content) } : message);
}

/**
 * Facade over the split providers: chat/structuredChat run on Anthropic, embed stays on OpenRouter.
 *
 * It is also the one place every chat call passes, so each one is recorded here (LlmCallRecorder):
 * purpose, model, tokens, latency and outcome. A failed call is recorded and then rethrown
 * unchanged, so callers keep their own fallbacks.
 */
@Injectable()
export class LlmService {
  constructor(
    @Inject(CHAT_PROVIDER) private readonly chatProvider: ChatProvider,
    @Inject(EMBEDDING_PROVIDER) private readonly embeddingProvider: EmbeddingProvider,
    @Optional() private readonly recorder?: LlmCallRecorder,
    @Optional() private readonly models?: ReplyModelsService,
  ) {}

  /** Written with the model chosen for the channel; should Anthropic not know that one, with the server's. */
  async chat(messages: ChatMessage[], options: RecordedChatOptions) {
    const run = (model?: string) => {
      const chosen = model ? { ...options, model } : options;
      return this.recorded(chosen, process.env.ANTHROPIC_MODEL, () => this.chatProvider.chat(forChannel(messages), chosen));
    };
    const model = options.model ? undefined : await this.models?.modelFor(requestContext()?.channel);
    if (!model || model === process.env.ANTHROPIC_MODEL) return run();
    try {
      return await run(model);
    } catch (error) {
      if (!process.env.ANTHROPIC_MODEL || !(error instanceof Error) || !error.message.startsWith('Anthropic 404')) throw error;
      return run();
    }
  }

  structuredChat<T>(messages: ChatMessage[], parse: (value: unknown) => T, options: RecordedChatOptions) {
    return this.recorded(options, process.env.ANTHROPIC_CLASSIFIER_MODEL || process.env.ANTHROPIC_MODEL,
      () => this.chatProvider.structuredChat(forChannel(messages), parse, options));
  }

  /**
   * The embedding model in use, which a stored vector is tagged with. Null when none is configured,
   * in which case nothing that needs an embedding is attempted.
   */
  embeddingModel(): string | null {
    return process.env.OPENROUTER_EMBEDDING_MODEL?.trim() || null;
  }

  /**
   * An embedding recorded in `llm_calls` like a chat call (purpose, model, tokens when the provider
   * reports them, latency, outcome).
   */
  async embedRecorded(texts: string[], options: { purpose: LlmPurpose }): Promise<{ vectors: number[][]; model: string }> {
    const started = performance.now();
    const configured = this.embeddingModel();
    try {
      const result = this.embeddingProvider.embedDetailed
        ? await this.embeddingProvider.embedDetailed(texts)
        : { vectors: await this.embeddingProvider.embed(texts), model: configured };
      const model = result.model || configured || 'unknown';
      this.recorder?.record({ purpose: options.purpose, model, usage: 'usage' in result ? result.usage : undefined, latency_ms: performance.now() - started, status: 'ok' });
      return { vectors: result.vectors, model };
    } catch (error) {
      this.recorder?.record({
        purpose: options.purpose, model: configured, latency_ms: performance.now() - started, status: 'error',
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  /**
   * Latency is the caller's wait, retries included, not only the provider's last attempt. A
   * failed call has no response, so its model is the one the provider would have used.
   */
  private async recorded<R extends LlmResponse<unknown>>(options: RecordedChatOptions, defaultModel: string | undefined, call: () => Promise<R>): Promise<R> {
    const started = performance.now();
    try {
      const response = await call();
      this.recorder?.record({
        purpose: options.purpose, model: response.model, usage: response.usage,
        latency_ms: performance.now() - started, status: 'ok',
      });
      return response;
    } catch (error) {
      this.recorder?.record({
        purpose: options.purpose, model: options.model || defaultModel || null,
        latency_ms: performance.now() - started, status: 'error',
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }
}
