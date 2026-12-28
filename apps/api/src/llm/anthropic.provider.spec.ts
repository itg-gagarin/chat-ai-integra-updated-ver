import { ServiceUnavailableException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.fn();

vi.mock('@anthropic-ai/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@anthropic-ai/sdk')>();
  const MockAnthropic = class { messages = { create }; };
  // The real error classes are inherited statics; keep them reachable so the provider's `instanceof` checks stay meaningful.
  Object.setPrototypeOf(MockAnthropic, actual.default);
  return { ...actual, default: MockAnthropic };
});

import Anthropic from '@anthropic-ai/sdk';
import { AnthropicProvider } from './anthropic.provider';

const reply = (text: string, model = 'claude-sonnet-5') => ({
  id: 'msg_1', type: 'message', role: 'assistant', model,
  content: [{ type: 'text', text, citations: null }],
  stop_reason: 'end_turn', stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 5 },
});

const apiError = (status: number, message: string) =>
  Anthropic.APIError.generate(status, { type: 'error', error: { type: 'api_error', message } }, message, new Headers());

const env = { ...process.env };

describe('AnthropicProvider', () => {
  let provider: AnthropicProvider;

  beforeEach(() => {
    create.mockReset();
    process.env.ANTHROPIC_API_KEY = 'test-key';
    process.env.ANTHROPIC_MODEL = 'claude-sonnet-5';
    process.env.ANTHROPIC_CLASSIFIER_MODEL = 'claude-haiku-4-5';
    process.env.ANTHROPIC_MAX_TOKENS = '1024';
    provider = new AnthropicProvider();
  });

  afterEach(() => { process.env = { ...env }; });

  describe('chat', () => {
    it('leaves room to think, at low effort, on a model that always does', async () => {
      create.mockResolvedValue(reply('Ya.'));
      const ask = async (options: object) => { await provider.chat([{ role: 'user', content: 'x' }], options); return create.mock.lastCall![0]; };
      expect(await ask({ model: 'claude-sonnet-5-6', max_tokens: 180, temperature: 0 })).toEqual({
        model: 'claude-sonnet-5-6', max_tokens: 1680, messages: [{ role: 'user', content: 'x' }], output_config: { effort: 'low' } });
      expect(await ask({ model: 'claude-sonnet-5-6', max_tokens: 3000, thinking: true, effort: 'medium' })).toMatchObject({ max_tokens: 3000, thinking: { type: 'adaptive' }, output_config: { effort: 'medium' } });
      expect((await ask({ model: 'claude-sonnet-5', max_tokens: 180 })).max_tokens).toBe(180);
    });

    it('lifts system messages into the system field and keeps the rest as messages', async () => {
      create.mockResolvedValue(reply('Terima kasih, tim kami menindaklanjuti.'));
      const response = await provider.chat([
        { role: 'system', content: 'You are terse.' },
        { role: 'system', content: 'Reply in Indonesian.' },
        { role: 'user', content: 'Halo' },
        { role: 'assistant', content: 'Halo juga' },
        { role: 'user', content: 'Ada meja?' },
      ]);

      const body = create.mock.calls[0]![0];
      expect(body.system).toBe('You are terse.\n\nReply in Indonesian.');
      expect(body.messages).toEqual([
        { role: 'user', content: 'Halo' },
        { role: 'assistant', content: 'Halo juga' },
        { role: 'user', content: 'Ada meja?' },
      ]);
      expect(body.messages.some((message: { role: string }) => message.role === 'system')).toBe(false);
      expect(response.content).toBe('Terima kasih, tim kami menindaklanjuti.');
      expect(response.model).toBe('claude-sonnet-5');
      expect(response.usage).toEqual({ input_tokens: 10, output_tokens: 5, total_tokens: 15 });
    });

    it('uses ANTHROPIC_MODEL and ANTHROPIC_MAX_TOKENS by default and drops temperature for models that reject sampling', async () => {
      create.mockResolvedValue(reply('ok'));
      await provider.chat([{ role: 'user', content: 'hi' }], { temperature: 0.35 });

      const body = create.mock.calls[0]![0];
      expect(body.model).toBe('claude-sonnet-5');
      expect(body.max_tokens).toBe(1024);
      expect(body).not.toHaveProperty('temperature');
    });

    it('enables adaptive thinking only on models that support it', async () => {
      create.mockResolvedValue(reply('ok'));
      await provider.chat([{ role: 'user', content: 'hi' }], { model: 'claude-sonnet-5', thinking: true });
      expect(create.mock.calls[0]![0].thinking).toEqual({ type: 'adaptive' });

      create.mockClear();
      await provider.chat([{ role: 'user', content: 'hi' }], { model: 'claude-haiku-4-5', thinking: true });
      expect(create.mock.calls[0]![0]).not.toHaveProperty('thinking');
    });

    it('sends sonnet-4-6 both temperature and adaptive thinking', async () => {
      // The two model sets are NOT identical: 4.6 accepts adaptive thinking AND sampling.
      // Conflating them would silently drop temperature: 0 and cost classification its determinism.
      create.mockResolvedValue(reply('ok', 'claude-sonnet-4-6'));
      await provider.chat([{ role: 'user', content: 'hi' }], { model: 'claude-sonnet-4-6', temperature: 0, thinking: true });
      const body = create.mock.calls[0]![0];
      expect(body.temperature).toBe(0);
      expect(body.thinking).toEqual({ type: 'adaptive' });
    });

    it('sends opus-4-6 both temperature and adaptive thinking', async () => {
      create.mockResolvedValue(reply('ok', 'claude-opus-4-6'));
      await provider.chat([{ role: 'user', content: 'hi' }], { model: 'claude-opus-4-6', temperature: 0.2, thinking: true });
      const body = create.mock.calls[0]![0];
      expect(body.temperature).toBe(0.2);
      expect(body.thinking).toEqual({ type: 'adaptive' });
    });

    it('marks a cached system block and leaves the rest of the prompt uncached', async () => {
      create.mockResolvedValue(reply('ok'));
      await provider.chat([
        { role: 'system', content: 'stable prefix', cache: true },
        { role: 'user', content: 'volatile question' },
      ]);
      expect(create.mock.calls[0]![0].system).toEqual([
        { type: 'text', text: 'stable prefix', cache_control: { type: 'ephemeral' } },
      ]);
      expect(create.mock.calls[0]![0].messages).toEqual([{ role: 'user', content: 'volatile question' }]);
    });

    it('surfaces the cache usage counters so a dead cache is visible', async () => {
      create.mockResolvedValue({
        ...reply('ok'),
        usage: { input_tokens: 900, output_tokens: 20, cache_creation_input_tokens: 800, cache_read_input_tokens: 850 },
      });
      const response = await provider.chat([{ role: 'user', content: 'hi' }]);
      expect(response.usage).toMatchObject({ cache_creation_input_tokens: 800, cache_read_input_tokens: 850 });
    });

    it('keeps temperature for models that still accept sampling parameters', async () => {
      create.mockResolvedValue(reply('ok', 'claude-haiku-4-5'));
      await provider.chat([{ role: 'user', content: 'hi' }], { model: 'claude-haiku-4-5', temperature: 0.2 });

      expect(create.mock.calls[0]![0].temperature).toBe(0.2);
    });

    it('rejects an empty response', async () => {
      create.mockResolvedValue({ ...reply(''), content: [] });
      await expect(provider.chat([{ role: 'user', content: 'hi' }])).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('fails when the API key is missing', async () => {
      delete process.env.ANTHROPIC_API_KEY;
      await expect(provider.chat([{ role: 'user', content: 'hi' }])).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(create).not.toHaveBeenCalled();
    });

    it('fails when no model is configured', async () => {
      delete process.env.ANTHROPIC_MODEL;
      await expect(provider.chat([{ role: 'user', content: 'hi' }])).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(create).not.toHaveBeenCalled();
    });
  });

  describe('structuredChat', () => {
    it('defaults to the classifier model, instructs JSON without prefill, and parses the payload', async () => {
      create.mockResolvedValue(reply('{"category":"SALES"}', 'claude-haiku-4-5'));
      const response = await provider.structuredChat(
        [{ role: 'system', content: 'classify' }, { role: 'user', content: 'mau beli meja' }],
        (value) => value as { category: string },
      );

      const body = create.mock.calls[0]![0];
      expect(body.model).toBe('claude-haiku-4-5');
      expect(body.temperature).toBe(0);
      expect(body.system).toContain('classify');
      expect(body.system).toContain('exactly one JSON object');
      expect(body.messages.at(-1)).toEqual({ role: 'user', content: 'mau beli meja' });
      expect(response.content).toEqual({ category: 'SALES' });
    });

    it('uses structured outputs when the caller supplies a JSON schema', async () => {
      const schema = { type: 'object', properties: { category: { type: 'string' } }, required: ['category'], additionalProperties: false };
      create.mockResolvedValue(reply('{"category":"HR"}', 'claude-haiku-4-5'));
      await provider.structuredChat(
        [{ role: 'system', content: 'classify' }, { role: 'user', content: 'lamaran kerja' }],
        (value) => value,
        { json_schema: schema },
      );

      const body = create.mock.calls[0]![0];
      expect(body.output_config).toEqual({ format: { type: 'json_schema', schema } });
      expect(body.system).toBe('classify');
    });

    it('unwraps a fenced JSON block', async () => {
      create.mockResolvedValue(reply('```json\n{"category":"EXIM"}\n```', 'claude-haiku-4-5'));
      const response = await provider.structuredChat([{ role: 'user', content: 'ekspor' }], (value) => value);
      expect(response.content).toEqual({ category: 'EXIM' });
    });

    it('retries once when the first output fails the caller validation', async () => {
      create
        .mockResolvedValueOnce(reply('not json at all', 'claude-haiku-4-5'))
        .mockResolvedValueOnce(reply('{"category":"SUPPLIER"}', 'claude-haiku-4-5'));

      const response = await provider.structuredChat([{ role: 'user', content: 'penawaran vendor' }], (value) => {
        const parsed = value as { category?: string };
        if (!parsed.category) throw new Error('invalid');
        return parsed;
      });

      expect(create).toHaveBeenCalledTimes(2);
      expect(response.content).toEqual({ category: 'SUPPLIER' });
    });

    it('gives up after two attempts when the output stays invalid', async () => {
      create.mockResolvedValue(reply('{"wrong":true}', 'claude-haiku-4-5'));
      await expect(provider.structuredChat([{ role: 'user', content: 'x' }], () => { throw new Error('schema mismatch'); }))
        .rejects.toThrow('schema mismatch');
      expect(create).toHaveBeenCalledTimes(2);
    });
  });

  describe('error mapping', () => {
    it('maps a non-retryable API error to ServiceUnavailableException without retrying', async () => {
      create.mockRejectedValue(apiError(400, 'bad request'));
      await expect(provider.chat([{ role: 'user', content: 'hi' }])).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(create).toHaveBeenCalledTimes(1);
    });

    it('retries a 429 and then maps it to ServiceUnavailableException', async () => {
      create.mockRejectedValue(new Anthropic.RateLimitError(429, { type: 'error' }, 'rate limited', new Headers()));
      await expect(provider.chat([{ role: 'user', content: 'hi' }])).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(create).toHaveBeenCalledTimes(3);
    });

    it('retries a 503 and succeeds on a later attempt', async () => {
      create
        .mockRejectedValueOnce(apiError(503, 'overloaded'))
        .mockResolvedValueOnce(reply('recovered'));
      const response = await provider.chat([{ role: 'user', content: 'hi' }]);
      expect(create).toHaveBeenCalledTimes(2);
      expect(response.content).toBe('recovered');
    });

    it('maps a connection error to ServiceUnavailableException after retrying', async () => {
      create.mockRejectedValue(new Anthropic.APIConnectionError({ message: 'socket hang up' }));
      await expect(provider.chat([{ role: 'user', content: 'hi' }])).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(create).toHaveBeenCalledTimes(3);
    });

    it('maps a non-API failure to ServiceUnavailableException', async () => {
      create.mockRejectedValue(new Error('unexpected'));
      await expect(provider.chat([{ role: 'user', content: 'hi' }])).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(create).toHaveBeenCalledTimes(1);
    });
  });
});
