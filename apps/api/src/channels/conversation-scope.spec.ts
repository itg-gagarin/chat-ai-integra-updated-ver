import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { LlmCallsService } from '../observability/llm-calls.service';
import { conversationCategoryJoins } from '../reporting/conversation-category.sql';
import { ChannelsController } from './channels.controller';
import { ConversationHistoryService } from './conversation-history.service';
import { assertConversationVisible, scopeParameter } from './conversation-scope';

/**
 * Tahap 2 of docs/DEPARTMENT-SCOPING-PLAN.md: an account limited to departments sees, opens,
 * exports and acts on only the conversations of those departments. Out of scope is a 404.
 */

const ID = '22222222-2222-4222-8222-222222222222';
const SALES_ONLY = { all: false, categories: ['SALES'] } as const;

const databaseWith = (category: string | null | undefined) => ({
  query: vi.fn().mockResolvedValue({ rows: category === undefined ? [] : [{ category }] }),
});

describe('assertConversationVisible', () => {
  it('does not even look for a caller without a limit', async () => {
    const database = databaseWith('HR');
    await expect(assertConversationVisible(database as never, ID, { all: true })).resolves.toBeUndefined();
    expect(database.query).not.toHaveBeenCalled();
  });

  it('lets a conversation of the caller\'s department through', async () => {
    await expect(assertConversationVisible(databaseWith('SALES') as never, ID, SALES_ONLY)).resolves.toBeUndefined();
  });

  it.each([
    ['another department', 'HR'],
    ['OTHERS', 'OTHERS'],
    ['nothing classified yet', null],
    ['no such conversation', undefined],
  ])('answers 404 for %s, with the message a missing conversation gets', async (_case, category) => {
    await expect(assertConversationVisible(databaseWith(category) as never, ID, SALES_ONLY))
      .rejects.toThrow(new NotFoundException(`Conversation ${ID} not found`));
  });

  it('decides the department by the rule the list and the reports use', async () => {
    const database = databaseWith('SALES');
    await assertConversationVisible(database as never, ID, SALES_ONLY);
    const [sql, values] = database.query.mock.calls[0]!;
    expect(sql).toContain(conversationCategoryJoins('c'));
    expect(values).toEqual([ID]);
  });
});

describe('the Conversations list', () => {
  it('passes the departments as $5 and filters on the conversation\'s category', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    await new ConversationHistoryService({ query } as never).list({ scope: { all: false, categories: ['SALES', 'EXIM'] } });
    const [sql, values] = query.mock.calls[0]!;
    expect((values as unknown[])[4]).toEqual(['SALES', 'EXIM']);
    expect(sql).toContain('AND ($5::text[] IS NULL OR (s.category = ANY($5::text[])');
  });

  it('passes null, no limit, for a caller who sees everything', () => {
    expect(scopeParameter({ all: true })).toBeNull();
    // Without a limit but not a super admin: a marker that means "all but confidential".
    expect(scopeParameter({ all: true, hide_confidential: true })).toEqual(['*']);
  });

  it('counts a page past the end within the same departments', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ total: 4 }] });
    const result = await new ConversationHistoryService({ query } as never).list({ page: 3, scope: SALES_ONLY });
    const [countSql, countValues] = query.mock.calls[1]!;
    expect(countValues).toEqual([null, null, null, false, ['SALES']]);
    expect(countSql).toContain('$5::text[]');
    expect(result.meta.total).toBe(4);
  });
});

describe('every conversation endpoint checks the department first', () => {
  const salesViewer = { user: { sub: 'u', email: 'u@x.test', name: 'U', role: 'ANALYST', departments: ['SALES'] } as AuthPrincipal };

  /** A controller whose scope check refuses, and services that record whether they were reached. */
  function refused() {
    const history = { assertVisible: vi.fn().mockRejectedValue(new NotFoundException()), detail: vi.fn() };
    const messages = { closeConversation: vi.fn(), takeOverConversation: vi.fn(), replyAsAgent: vi.fn(), resendForward: vi.fn() };
    const exports = { export: vi.fn() };
    return { controller: new ChannelsController(messages as never, history as never, {} as never, exports as never), history, messages, exports };
  }

  it.each([
    ['open', (c: ChannelsController) => c.conversation(ID, salesViewer)],
    ['export', (c: ChannelsController) => c.exportConversation(ID, salesViewer)],
    ['close', (c: ChannelsController) => c.closeConversation(ID, salesViewer)],
    ['take over', (c: ChannelsController) => c.takeOver(ID, salesViewer)],
    ['reply to', (c: ChannelsController) => c.reply(ID, salesViewer, { text: 'halo', client_message_id: ID })],
    ['resend a forward of', (c: ChannelsController) => c.resendForward(ID, ID, salesViewer)],
  ] as const)('cannot %s a conversation outside the caller\'s departments', async (_action, call) => {
    const { controller, history, messages, exports } = refused();
    await expect(call(controller)).rejects.toBeInstanceOf(NotFoundException);
    expect(history.assertVisible).toHaveBeenCalledWith(ID, SALES_ONLY);
    expect(history.detail).not.toHaveBeenCalled();
    expect(exports.export).not.toHaveBeenCalled();
    for (const action of Object.values(messages)) expect(action).not.toHaveBeenCalled();
  });

  it('lists only the caller\'s departments', async () => {
    const history = { list: vi.fn().mockResolvedValue({ data: [], meta: {} }) };
    await new ChannelsController({} as never, history as never, {} as never).conversations(salesViewer);
    expect(history.list).toHaveBeenCalledWith(expect.objectContaining({ scope: SALES_ONLY }));
  });

  it('refuses to guess for a principal without departments', async () => {
    const history = { list: vi.fn() };
    const unresolved = { user: { ...salesViewer.user, departments: undefined } };
    expect(() => new ChannelsController({} as never, history as never, {} as never).conversations(unresolved)).toThrow(/AdminGuard/);
    expect(history.list).not.toHaveBeenCalled();
  });
});

describe('model calls of a conversation', () => {
  it('answer 404 outside the caller\'s departments, before any call is read', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ category: 'HR' }] });
    await expect(new LlmCallsService({ query } as never).forConversation(ID, SALES_ONLY)).rejects.toBeInstanceOf(NotFoundException);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
