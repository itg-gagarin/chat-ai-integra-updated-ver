import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelsController } from '../channels/channels.controller';
import { KnowledgeController } from '../knowledge/knowledge.controller';
import { ObservabilityController } from '../observability/observability.controller';
import { PlaygroundController } from '../orchestrator/playground.controller';
import { PicController } from '../pic/pic.controller';
import { AdminGuard } from '../rules/admin.guard';
import type { AuthPrincipal } from './auth-token.service';
import type { AdminRole } from './roles.decorator';
import { RolesGuard } from './roles.guard';
import { hasServiceToken } from './service-token';
import { ServiceTokenOnlyGuard } from './service-token-only.guard';

/**
 * The gaps closed by the 2026-11-19 audit (docs/DEPARTMENT-SCOPING-PLAN.md Tahap 0). Driven
 * through the real controller prototypes, so a decorator that is removed or moved fails here.
 */

type Handler = (...args: never[]) => unknown;

const ROLES: AdminRole[] = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST', 'VIEWER'];
const TOKEN = 'service-token-for-tests';

const principal = (role: AdminRole): AuthPrincipal => ({
  sub: `user-${role}`, email: `${role.toLowerCase()}@integra.test`, name: role, role, departments: [],
  iat: 0, exp: 0, iss: 'integra-ai', aud: 'integra-dashboard',
});

const contextFor = (target: object, method: string, request: object): ExecutionContext => ({
  getHandler: () => (target as Record<string, Handler>)[method]!,
  getClass: () => target.constructor,
  switchToHttp: () => ({ getRequest: () => request }),
} as unknown as ExecutionContext);

const roles = new RolesGuard(new Reflector());

/** Whether RolesGuard lets this caller through; `undefined` is the service token (no person). */
const allows = (target: object, method: string, role: AdminRole | undefined): boolean => {
  try {
    return roles.canActivate(contextFor(target, method, { user: role ? principal(role) : undefined, headers: {} })) === true;
  } catch (error) {
    if (error instanceof ForbiddenException) return false;
    throw error;
  }
};

const allowedRoles = (target: object, method: string) => ROLES.filter((role) => allows(target, method, role));

const guardsOf = (target: object, method?: string): unknown[] => [
  ...((Reflect.getMetadata(GUARDS_METADATA, target.constructor) as unknown[] | undefined) ?? []),
  ...(method ? (Reflect.getMetadata(GUARDS_METADATA, (target as Record<string, Handler>)[method]!) as unknown[] | undefined) ?? [] : []),
];

beforeEach(() => { vi.stubEnv('AI_SERVICE_TOKEN', TOKEN); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('service token', () => {
  it('matches only the exact configured token', () => {
    expect(hasServiceToken({ 'x-service-token': TOKEN })).toBe(true);
    expect(hasServiceToken({ 'x-service-token': `${TOKEN}x` })).toBe(false);
    expect(hasServiceToken({ 'x-service-token': TOKEN.slice(0, -1) })).toBe(false);
    expect(hasServiceToken({ 'x-service-token': [TOKEN] })).toBe(false);
    expect(hasServiceToken({})).toBe(false);
  });

  it('matches nothing when AI_SERVICE_TOKEN is empty', () => {
    vi.stubEnv('AI_SERVICE_TOKEN', '');
    expect(hasServiceToken({ 'x-service-token': '' })).toBe(false);
  });
});

describe('ServiceTokenOnlyGuard', () => {
  const guard = new ServiceTokenOnlyGuard();
  const run = (headers: Record<string, string>) => guard.canActivate(contextFor(ChannelsController.prototype, 'complete', { headers }));

  it('admits the worker', () => {
    expect(run({ 'x-service-token': TOKEN })).toBe(true);
  });

  it('refuses a signed-in person whatever the role, with 403', () => {
    expect(() => run({ authorization: 'Bearer any.signed.token' })).toThrow(ForbiddenException);
  });

  it('refuses a wrong token or none, with 401', () => {
    expect(() => run({ 'x-service-token': 'guess' })).toThrow(UnauthorizedException);
    expect(() => run({})).toThrow(UnauthorizedException);
  });

  it.each([
    [ChannelsController.prototype, 'incoming'],
    [ChannelsController.prototype, 'claim'],
    [ChannelsController.prototype, 'complete'],
    [ChannelsController.prototype, 'sweepIntakes'],
    [PlaygroundController.prototype, 'internal'],
    [ObservabilityController.prototype, 'checkAlerts'],
    [ObservabilityController.prototype, 'purgeCalls'],
  ] as const)('guards the worker endpoint %#', (target, method) => {
    expect(guardsOf(target, method)).toContain(ServiceTokenOnlyGuard);
  });

  it('leaves the webhook on its signature guard alone', () => {
    expect(guardsOf(ChannelsController.prototype, 'webhook')).not.toContain(ServiceTokenOnlyGuard);
  });
});

describe('PIC registry', () => {
  const pic = PicController.prototype;

  it('runs AdminGuard then RolesGuard', () => {
    expect(guardsOf(pic)).toEqual([AdminGuard, RolesGuard]);
  });

  it('lets every role read it', () => {
    expect(allowedRoles(pic, 'list')).toEqual(ROLES);
  });

  it.each(['create', 'update', 'remove', 'savePerson', 'removePerson'])('lets SUPER_ADMIN and DEPARTMENT_ADMIN %s a PIC, never the service token', (method) => {
    expect(allowedRoles(pic, method)).toEqual(['SUPER_ADMIN', 'DEPARTMENT_ADMIN']);
    expect(allows(pic, method, undefined)).toBe(false);
  });
});

describe('knowledge', () => {
  const knowledge = KnowledgeController.prototype;

  it.each(['list', 'chunks', 'signedUrl'])('lets every role %s', (method) => {
    expect(allowedRoles(knowledge, method)).toEqual(ROLES);
  });

  it.each(['upload', 'process', 'retry', 'updateLabels', 'reindex'])('lets the knowledge roles %s, never the service token', (method) => {
    expect(allowedRoles(knowledge, method)).toEqual(['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'KNOWLEDGE_EDITOR']);
    expect(allows(knowledge, method, undefined)).toBe(false);
  });

  it('keeps deleting for SUPER_ADMIN alone; a department admin may archive and restore', () => {
    expect(allowedRoles(knowledge, 'remove')).toEqual(['SUPER_ADMIN']);
    for (const method of ['archive', 'restore']) expect(allowedRoles(knowledge, method)).toEqual(['SUPER_ADMIN', 'DEPARTMENT_ADMIN']);
  });

  it('records the signed-in uploader, not the one the form names', async () => {
    const upload = vi.fn().mockResolvedValue({});
    const controller = new KnowledgeController({ upload } as never);
    const file = { originalname: 'a.pdf' } as Express.Multer.File;
    await controller.upload(file, { title: 'A', uploaded_by: 'someone-else@example.com' }, { user: principal('KNOWLEDGE_EDITOR') });
    expect(upload).toHaveBeenCalledWith(file, { title: 'A', uploaded_by: 'knowledge_editor@integra.test' });
  });
});

describe('resend forward', () => {
  it('is for every role but VIEWER, like the other conversation actions', () => {
    const channels = ChannelsController.prototype;
    expect(guardsOf(channels, 'resendForward')).toEqual([AdminGuard, RolesGuard]);
    expect(allowedRoles(channels, 'resendForward')).toEqual(['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST']);
    expect(allows(channels, 'resendForward', undefined)).toBe(false);
  });
});
