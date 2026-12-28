import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithContext } from '../observability/request-context';
import { LlmService } from './llm.service';
import { ReplyModelsService } from './reply-models.service';

const env = { ...process.env };
const answer = { content: 'ok', model: 'm', latency_ms: 1 };

function harness(stored: unknown, options: { chat?: ReturnType<typeof vi.fn>; hasModel?: boolean } = {}) {
  const query = vi.fn(async (sql: string) => ({ rows: sql.startsWith('SELECT value') ? [{ value: stored }] : [] }));
  const chat = options.chat ?? vi.fn().mockResolvedValue(answer);
  const structuredChat = vi.fn().mockResolvedValue(answer);
  const models = new ReplyModelsService({ query } as never, { hasModel: async () => options.hasModel ?? true } as never);
  const llm = new LlmService({ chat, structuredChat } as never, {} as never, undefined, models);
  const say = (channel?: string) => runWithContext({ correlation_id: 'c', ...(channel ? { channel } : {}) }, () => llm.chat([{ role: 'user', content: 'x' }], { purpose: 'reply' }));
  return { llm, models, query, chat, structuredChat, say, used: () => chat.mock.calls.map((call) => call[1].model) };
}

describe('the model for each channel', () => {
  beforeEach(() => { process.env.ANTHROPIC_MODEL = 'claude-sonnet-5'; delete process.env.REPLY_MODEL_FROM_ENV; });
  afterEach(() => { process.env = { ...env }; });

  it('uses the email model for email only, and the server model where none is chosen', async () => {
    const { say, used } = harness({ email: 'claude-sonnet-5-6' });
    await say('email'); await say('whatsapp'); await say();
    expect(used()).toEqual(['claude-sonnet-5-6', undefined, undefined]);
  });

  it('leaves classifying to its own model', async () => {
    const { llm, structuredChat } = harness({ email: 'claude-sonnet-5-6' });
    await runWithContext({ correlation_id: 'c', channel: 'email' }, () => llm.structuredChat([], (value) => value, { purpose: 'classify_category' }));
    expect(structuredChat.mock.calls[0]![2].model).toBeUndefined();
  });

  it('answers with the server model when Anthropic does not know the chosen one, and only then', async () => {
    const missing = harness({ email: 'claude-sonnet-5-6' }, { chat: vi.fn().mockRejectedValueOnce(new Error('Anthropic 404: model')).mockResolvedValue(answer) });
    await expect(missing.say('email')).resolves.toBe(answer);
    expect(missing.used()).toEqual(['claude-sonnet-5-6', undefined]);
    const busy = harness({ email: 'claude-sonnet-5-6' }, { chat: vi.fn().mockRejectedValue(new Error('Anthropic 529: overloaded')) });
    await expect(busy.say('email')).rejects.toThrow('529');
    expect(busy.used()).toHaveLength(1);
  });

  it('ignores a model it does not know, and a setting it cannot read', async () => {
    const odd = harness({ email: 'gpt-9' });
    await odd.say('email');
    expect(odd.used()).toEqual([undefined]);
    const down = harness({});
    down.query.mockRejectedValue(new Error('down'));
    await expect(down.say('email')).resolves.toBe(answer);
  });

  it('refuses to save a model the account cannot use', async () => {
    const { models, query } = harness({}, { hasModel: false });
    await expect(models.save({ channel: 'email', model: 'claude-opus-5-6' }, null)).rejects.toThrow('tidak bisa memakai');
    expect(query).not.toHaveBeenCalled();
  });
});
