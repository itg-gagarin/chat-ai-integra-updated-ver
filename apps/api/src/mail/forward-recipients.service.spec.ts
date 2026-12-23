import 'reflect-metadata';
import { BadRequestException, ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import type { AuthPrincipal } from '../auth/auth-token.service';
import type { AdminRole } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ZodBody } from '../rules/zod-body.pipe';
import { ForwardRecipientsController } from './forward-recipients.controller';
import { ForwardRecipientsSchema, ForwardRecipientsService, MAX_FORWARD_RECIPIENTS } from './forward-recipients.service';

const database = (stored: unknown = null) => {
  const query = vi.fn(async (sql: string) => {
    if (sql.trimStart().startsWith('SELECT')) {
      return { rows: stored ? [{ value: stored, updated_at: '2026-10-23T02:00:00.000Z', email: 'admin@integra.local' }] : [] };
    }
    return { rows: [], rowCount: 1 };
  });
  return { query };
};

const addresses = (count: number, prefix = 'copy') => Array.from({ length: count }, (_, index) => `${prefix}${index}@integra.test`);

describe('ForwardRecipientsService', () => {
  it('has no copies until someone sets them', async () => {
    const service = new ForwardRecipientsService(database() as never);
    await service.onModuleInit();
    expect(service.current()).toEqual({ cc: [], bcc: [] });
    expect(await service.get()).toEqual({ cc: [], bcc: [], updated_at: null, updated_by_email: null });
  });

  it('reads the lists saved in Settings, and who saved them', async () => {
    const service = new ForwardRecipientsService(database({ cc: ['manager@integra.test'], bcc: ['audit@integra.test'] }) as never);
    await service.onModuleInit();
    expect(service.current()).toEqual({ cc: ['manager@integra.test'], bcc: ['audit@integra.test'] });
    expect(await service.get()).toMatchObject({ updated_at: '2026-10-23T02:00:00.000Z', updated_by_email: 'admin@integra.local' });
  });

  it('reads a stored row defensively: valid, lower-cased, unique, capped, and never in both lists', async () => {
    const stored = {
      cc: [' Manager@Integra.test ', 'manager@integra.test', 'not an address', 42, ...addresses(25)],
      bcc: ['manager@integra.test', 'audit@integra.test'],
    };
    const service = new ForwardRecipientsService(database(stored) as never);
    await service.onModuleInit();
    const { cc, bcc } = service.current();
    expect(cc[0]).toBe('manager@integra.test');
    expect(cc).toHaveLength(MAX_FORWARD_RECIPIENTS);
    expect(cc).not.toContain('not an address');
    expect(bcc).toEqual(['audit@integra.test']);
  });

  it('uses saved lists at once, and records who saved them', async () => {
    const db = database();
    const service = new ForwardRecipientsService(db as never);
    await service.onModuleInit();
    await service.save({ cc: ['manager@integra.test'], bcc: ['audit@integra.test'] }, 'admin-1');
    expect(service.current()).toEqual({ cc: ['manager@integra.test'], bcc: ['audit@integra.test'] });
    const insert = db.query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT'))!;
    expect(insert[0]).toContain('admin_users');
    expect(insert[1]).toEqual(['forward_recipients', JSON.stringify({ cc: ['manager@integra.test'], bcc: ['audit@integra.test'] }), 'admin-1']);
  });

  it('keeps the last good lists when the database is unreachable', async () => {
    const db = database({ cc: ['manager@integra.test'], bcc: [] });
    const service = new ForwardRecipientsService(db as never);
    await service.onModuleInit();
    db.query.mockRejectedValue(new Error('connection refused'));
    await (service as unknown as { refresh: () => Promise<void> }).refresh();
    expect(db.query).toHaveBeenCalledTimes(2);
    expect(service.current().cc).toEqual(['manager@integra.test']);
  });

  it('hands out a copy, so a caller cannot change the cached lists', async () => {
    const service = new ForwardRecipientsService(database({ cc: ['manager@integra.test'], bcc: [] }) as never);
    await service.onModuleInit();
    service.current().cc.push('intruder@integra.test');
    expect(service.current().cc).toEqual(['manager@integra.test']);
  });
});

describe('the lists a SUPER_ADMIN may save', () => {
  const parse = (body: unknown) => ForwardRecipientsSchema.safeParse(body);
  const messages = (body: unknown) => {
    const result = parse(body);
    return result.success ? [] : result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
  };

  it('trims, lower-cases and removes duplicates within a list', () => {
    const result = parse({ cc: [' Manager@Integra.TEST ', 'manager@integra.test'], bcc: ['audit@integra.test'] });
    expect(result.success && result.data).toEqual({ cc: ['manager@integra.test'], bcc: ['audit@integra.test'] });
  });

  it('accepts empty lists, or none at all', () => {
    expect(parse({ cc: [], bcc: [] }).success).toBe(true);
    expect(parse({}).success && parse({}).data).toEqual({ cc: [], bcc: [] });
  });

  it.each(['not-an-address', 'name@', '@integra.test', 'two words@integra.test', 'name@integra', 'a..b@integra.test', ''])('refuses %j', (address) => {
    const issues = messages({ cc: [address] });
    expect(issues).toHaveLength(1);
    expect(issues[0]!.path).toBe('cc.0');
    expect(issues[0]!.message).toBe(address ? `${address.toLowerCase()} is not a valid email address` : 'Enter an email address');
  });

  it(`allows ${MAX_FORWARD_RECIPIENTS} addresses per list and no more`, () => {
    expect(parse({ cc: addresses(MAX_FORWARD_RECIPIENTS), bcc: addresses(MAX_FORWARD_RECIPIENTS, 'hidden') }).success).toBe(true);
    expect(messages({ bcc: addresses(MAX_FORWARD_RECIPIENTS + 1) })).toEqual([{ path: 'bcc', message: 'Add at most 20 BCC addresses' }]);
  });

  it('counts the limit after duplicates are removed', () => {
    expect(parse({ cc: [...addresses(MAX_FORWARD_RECIPIENTS), 'COPY0@integra.test'] }).success).toBe(true);
  });

  it('refuses an address in both CC and BCC, naming it', () => {
    expect(messages({ cc: ['manager@integra.test', 'audit@integra.test'], bcc: ['Audit@integra.test'] })).toEqual([
      { path: 'bcc', message: 'Already in CC: audit@integra.test. An address can be in CC or BCC, not both.' },
    ]);
  });

  it('comes back from the API as a 400 that names the field', () => {
    try {
      new ZodBody(ForwardRecipientsSchema).transform({ cc: ['nope'] });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        issues: [{ document: 'request', path: 'cc.0', message: 'nope is not a valid email address' }],
      });
    }
  });
});

describe('forward recipients endpoints', () => {
  const ROLES: AdminRole[] = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST', 'VIEWER'];
  const principal = (role: AdminRole): AuthPrincipal => ({
    sub: `user-${role}`, email: `${role.toLowerCase()}@integra.test`, name: role, role,
    iat: 0, exp: 0, iss: 'integra-ai', aud: 'integra-dashboard',
  });
  const guard = new RolesGuard(new Reflector());
  const allows = (method: 'get' | 'save', user?: AuthPrincipal): boolean => {
    const context = {
      getHandler: () => ForwardRecipientsController.prototype[method],
      getClass: () => ForwardRecipientsController,
      switchToHttp: () => ({ getRequest: () => ({ user, headers: {} }) }),
    } as unknown as ExecutionContext;
    try {
      return guard.canActivate(context) === true;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  };

  it('lets every admin role read the lists', () => {
    for (const role of ROLES) expect(allows('get', principal(role))).toBe(true);
  });

  it('lets only SUPER_ADMIN change them, and never the service token', () => {
    expect(allows('save', principal('SUPER_ADMIN'))).toBe(true);
    for (const role of ROLES.filter((entry) => entry !== 'SUPER_ADMIN')) expect(allows('save', principal(role))).toBe(false);
    expect(allows('save', undefined)).toBe(false);
  });

  it('records the signed-in admin as the author', async () => {
    const recipients = { get: vi.fn(), save: vi.fn().mockResolvedValue({ cc: [], bcc: [], updated_at: null, updated_by_email: null }) };
    const controller = new ForwardRecipientsController(recipients as never);
    await controller.save({ user: principal('SUPER_ADMIN') }, { cc: ['manager@integra.test'], bcc: [] });
    expect(recipients.save).toHaveBeenCalledWith({ cc: ['manager@integra.test'], bcc: [] }, 'user-SUPER_ADMIN');
  });
});
