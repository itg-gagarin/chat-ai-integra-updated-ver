import Anthropic from '@anthropic-ai/sdk';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { ChatMessage, ChatOptions, ChatProvider, LlmResponse } from './llm.types';

const RETRYABLE_STATUS = [408, 409, 429, 500, 502, 503, 504];
const REQUEST_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 250;
const REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_TOKENS = 1024;
/**
 * Models that accept `thinking: { type: 'adaptive' }`. Opus 4.6 and Sonnet 4.6 belong here.
 */
const ADAPTIVE_THINKING_MODEL = /^claude-(fable-5|mythos-5|haiku-5|opus-5|opus-4-6|opus-4-7|opus-4-8|sonnet-5|sonnet-4-6)\b/;
/**
 * Models that removed the sampling parameters — sending `temperature` to them returns 400.
 * This is a STRICT SUBSET of the adaptive-thinking set: Opus 4.6 and Sonnet 4.6 support adaptive
 * thinking and still accept `temperature`, so they must not appear here. Conflating the two sets
 * would silently drop `temperature: 0` from classification and cost it its determinism.
 */
const NO_SAMPLING_MODEL = /^claude-(fable-5|mythos-5|haiku-5|opus-5|opus-4-7|opus-4-8|sonnet-5)\b/;
/**
 * Models that think on every call, asked to or not (Haiku 5.5 unless told otherwise). Thinking counts
 * against max_tokens, so a call written for an answer alone gets room for it, at low effort: a
 * ceiling of 180 would otherwise be spent before the first word.
 */
const ALWAYS_THINKS_MODEL = /^claude-(fable-5|mythos-5|haiku-5-5|opus-5-[56]|sonnet-5-[56])\b/;
const THINKING_ROOM = 1500;

@Injectable()
export class AnthropicProvider implements ChatProvider {
  private client: Anthropic | null = null;

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<LlmResponse> {
    const model = options.model || process.env.ANTHROPIC_MODEL || '';
    const started = performance.now();
    const message = await this.createMessage(messages, model, options);
    return this.toResponse(message, model, this.requireText(message), started);
  }

  async structuredChat<T>(messages: ChatMessage[], parse: (value: unknown) => T, options: ChatOptions = {}): Promise<LlmResponse<T>> {
    const model = options.model || process.env.ANTHROPIC_CLASSIFIER_MODEL || process.env.ANTHROPIC_MODEL || '';
    const schema = options.json_schema;
    // Assistant prefill is rejected by these models: constrain with structured outputs when the caller
    // supplies a schema, otherwise instruct JSON through the system prompt. Never prefill.
    const prepared = schema ? messages : this.withJsonInstruction(messages);
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const started = performance.now();
        const message = await this.createMessage(prepared, model, { ...options, temperature: 0 }, schema);
        const parsed = parse(JSON.parse(this.extractJson(this.requireText(message))));
        return { ...this.toResponse(message, model, '', started), content: parsed };
      } catch (error) { lastError = error; }
    }
    throw lastError;
  }

  /** Whether this server's key may use a model. Any other failure is thrown: it says nothing about the model. */
  async hasModel(model: string): Promise<boolean> {
    try {
      await this.getClient().models.retrieve(model);
      return true;
    } catch (error) {
      if (error instanceof Anthropic.NotFoundError || error instanceof Anthropic.PermissionDeniedError) return false;
      throw this.toServiceUnavailable(error);
    }
  }

  private async createMessage(messages: ChatMessage[], model: string, options: ChatOptions, schema?: Record<string, unknown>): Promise<Anthropic.Message> {
    if (!model) throw new ServiceUnavailableException('Anthropic model is not configured');
    const { system, conversation } = this.splitSystem(messages);
    if (conversation.length === 0) throw new ServiceUnavailableException('Anthropic request has no user message');
    const unasked = ALWAYS_THINKS_MODEL.test(model) && !options.thinking;
    const body: Anthropic.MessageCreateParamsNonStreaming = {
      model,
      max_tokens: (options.max_tokens ?? Number(process.env.ANTHROPIC_MAX_TOKENS || DEFAULT_MAX_TOKENS)) + (unasked ? THINKING_ROOM : 0),
      messages: conversation,
      ...(this.hasSystem(system) ? { system } : {}),
      ...(this.outputConfig(schema, unasked ? { effort: 'low', ...options } : options)),
      ...(options.thinking && ADAPTIVE_THINKING_MODEL.test(model) ? { thinking: { type: 'adaptive' as const } } : {}),
      ...(options.temperature !== undefined && !NO_SAMPLING_MODEL.test(model) ? { temperature: options.temperature } : {}),
    };
    return this.send(body, options.signal);
  }

  private async send(body: Anthropic.MessageCreateParamsNonStreaming, signal?: AbortSignal): Promise<Anthropic.Message> {
    const client = this.getClient();
    let lastError: unknown;
    for (let attempt = 0; attempt < REQUEST_ATTEMPTS; attempt += 1) {
      try {
        return await client.messages.create(body, signal ? { signal } : undefined);
      } catch (error) {
        lastError = error;
        if (!this.isRetryable(error) || attempt === REQUEST_ATTEMPTS - 1) break;
        await new Promise((resolve) => setTimeout(resolve, RETRY_BASE_DELAY_MS * (2 ** attempt)));
      }
    }
    throw this.toServiceUnavailable(lastError);
  }

  /** Retries are handled here, so the SDK client is configured not to retry as well. */
  private getClient(): Anthropic {
    if (!process.env.ANTHROPIC_API_KEY) throw new ServiceUnavailableException('Anthropic API key is not configured');
    if (!this.client) this.client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0, timeout: REQUEST_TIMEOUT_MS });
    return this.client;
  }

  private isRetryable(error: unknown): boolean {
    if (error instanceof Anthropic.RateLimitError) return true;
    if (error instanceof Anthropic.InternalServerError) return true;
    if (error instanceof Anthropic.APIConnectionError) return true;
    if (error instanceof Anthropic.APIError) return typeof error.status === 'number' && RETRYABLE_STATUS.includes(error.status);
    return false;
  }

  private toServiceUnavailable(error: unknown): ServiceUnavailableException {
    if (error instanceof ServiceUnavailableException) return error;
    if (error instanceof Anthropic.APIError) return new ServiceUnavailableException(`Anthropic ${error.status ?? 'error'}: ${error.message}`);
    return new ServiceUnavailableException(error instanceof Error ? error.message : 'Anthropic unavailable');
  }

  /**
   * The SDK takes the system prompt as its own field, not as a message with role `system`.
   * A system message flagged `cache` becomes its own block with an ephemeral cache breakpoint;
   * render order is tools -> system -> messages, so everything volatile belongs in `messages`.
   */
  private splitSystem(messages: ChatMessage[]): { system: string | Anthropic.TextBlockParam[]; conversation: Anthropic.MessageParam[] } {
    const systemMessages = messages.filter((message) => message.role === 'system');
    const conversation = messages
      .filter((message) => message.role !== 'system')
      .map((message) => ({ role: message.role as 'user' | 'assistant', content: message.content }));
    if (!systemMessages.some((message) => message.cache)) {
      return { system: systemMessages.map((message) => message.content).join('\n\n'), conversation };
    }
    const system = systemMessages.map((message): Anthropic.TextBlockParam => ({
      type: 'text',
      text: message.content,
      ...(message.cache ? { cache_control: { type: 'ephemeral' as const } } : {}),
    }));
    return { system, conversation };
  }

  private withJsonInstruction(messages: ChatMessage[]): ChatMessage[] {
    return [...messages, { role: 'system', content: 'Reply with exactly one JSON object and nothing else. No prose, no explanation, no markdown code fence.' }];
  }

  private hasSystem(system: string | Anthropic.TextBlockParam[]): boolean {
    return Array.isArray(system) ? system.length > 0 : system.length > 0;
  }

  private outputConfig(schema: Record<string, unknown> | undefined, options: ChatOptions) {
    const format = schema ? { format: { type: 'json_schema' as const, schema } } : {};
    const effort = options.effort ? { effort: options.effort } : {};
    const config = { ...format, ...effort };
    return Object.keys(config).length ? { output_config: config } : {};
  }

  private toResponse(message: Anthropic.Message, model: string, content: string, started: number): LlmResponse {
    const usage = message.usage;
    return {
      id: message.id,
      content,
      model: message.model || model,
      usage: usage ? {
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        total_tokens: (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0),
        cache_creation_input_tokens: usage.cache_creation_input_tokens ?? undefined,
        cache_read_input_tokens: usage.cache_read_input_tokens ?? undefined,
      } : undefined,
      latency_ms: Math.round(performance.now() - started),
    };
  }

  private requireText(message: Anthropic.Message): string {
    const text = (message.content ?? []).filter((block): block is Anthropic.TextBlock => block.type === 'text').map((block) => block.text).join('').trim();
    if (!text) throw new ServiceUnavailableException('Anthropic returned an empty response');
    return text;
  }

  private extractJson(content: string): string {
    const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) return fenced[1].trim();
    const start = content.indexOf('{'); const end = content.lastIndexOf('}');
    if (start < 0 || end < start) throw new Error('Structured LLM response is not JSON');
    return content.slice(start, end + 1);
  }
}
