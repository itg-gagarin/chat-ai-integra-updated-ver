import 'reflect-metadata';
import { NotFoundException, ParseUUIDPipe, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../rules/admin.guard';
import { ChannelsController } from './channels.controller';

describe('ChannelsController webhook', () => {
  function controller() {
    const messages = { accept: vi.fn().mockResolvedValue({ accepted: true }) };
    return {
      controller: new ChannelsController(messages as never, {} as never, {} as never),
      messages,
    };
  }

  it('acknowledges a signed dashboard test event from the header without processing it', () => {
    const { controller: target, messages } = controller();

    expect(target.webhook('test', { test: true })).toEqual({ status: 'verified' });
    expect(messages.accept).not.toHaveBeenCalled();
  });

  it('acknowledges a test event declared in the body', () => {
    const { controller: target, messages } = controller();

    expect(target.webhook(undefined, { event_type: 'test' })).toEqual({ status: 'verified' });
    expect(messages.accept).not.toHaveBeenCalled();
  });

  it('passes message events to the channel intake service', () => {
    const { controller: target, messages } = controller();
    const body = { event_type: 'message.received' };

    target.webhook('message.received', body);

    expect(messages.accept).toHaveBeenCalledWith(body);
  });
});

describe('ChannelsController conversation history', () => {
  const ID = '11111111-1111-4111-8111-111111111111';

  it('wraps the thread from the history service', async () => {
    const thread = { id: ID, messages: [] };
    const history = { detail: vi.fn().mockResolvedValue(thread), assertVisible: vi.fn().mockResolvedValue(undefined) };
    const target = new ChannelsController({} as never, history as never, {} as never);
    const request = { user: { role: 'VIEWER', departments: ['HR'] } } as never;

    await expect(target.conversation(ID, request)).resolves.toEqual({ data: thread });
    expect(history.assertVisible).toHaveBeenCalledWith(ID, { all: false, categories: ['HR'] });
    expect(history.detail).toHaveBeenCalledWith(ID, { all: false, categories: ['HR'] });
  });

  it('lets a 404 from the history service through', async () => {
    const history = { detail: vi.fn().mockRejectedValue(new NotFoundException()), assertVisible: vi.fn().mockResolvedValue(undefined) };
    const target = new ChannelsController({} as never, history as never, {} as never);

    await expect(target.conversation(ID, {})).rejects.toBeInstanceOf(NotFoundException);
  });

  it("answers 404 without reading the thread when the conversation is outside the caller's departments", async () => {
    const history = { detail: vi.fn(), assertVisible: vi.fn().mockRejectedValue(new NotFoundException()) };
    const target = new ChannelsController({} as never, history as never, {} as never);

    await expect(target.conversation(ID, { user: { role: 'VIEWER', departments: ['HR'] } } as never)).rejects.toBeInstanceOf(NotFoundException);
    expect(history.detail).not.toHaveBeenCalled();
  });

  it('wraps the WhatsApp line status from the history service', async () => {
    const status = { connected: true, status: 'open', last_event_at: '2026-10-20T03:00:00.000Z' };
    const history = { channelStatus: vi.fn().mockResolvedValue(status) };
    const target = new ChannelsController({} as never, history as never, {} as never);

    await expect(target.status()).resolves.toEqual({ data: status });
  });

  it.each(['status', 'conversations', 'conversation', 'closeConversation'] as const)('protects %s with AdminGuard', (method) => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, ChannelsController.prototype[method]) as unknown[];
    expect(guards).toContain(AdminGuard);
  });

  it('validates the detail route id as a UUID', () => {
    const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, ChannelsController, 'conversation') as Record<string, { data?: string; pipes?: unknown[] }>;
    const idArg = Object.values(args).find((arg) => arg.data === 'id');
    expect(idArg?.pipes?.some((pipe) => pipe instanceof ParseUUIDPipe)).toBe(true);
  });

  it('AdminGuard refuses a request without an admin login', async () => {
    const verify = vi.fn();
    const guard = new AdminGuard({ verify } as never, { activePrincipal: vi.fn() } as never);
    const context = { switchToHttp: () => ({ getRequest: () => ({ headers: {} }) }) } as unknown as ExecutionContext;

    await expect(guard.canActivate(context)).rejects.toThrow(UnauthorizedException);
    expect(verify).not.toHaveBeenCalled();
  });
});
