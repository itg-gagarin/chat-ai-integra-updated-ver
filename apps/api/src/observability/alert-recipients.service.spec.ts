import 'reflect-metadata';
import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthPrincipal } from '../auth/auth-token.service';
import type { AdminRole } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { MAX_FORWARD_RECIPIENTS } from '../mail/forward-recipients.service';
import { AlertRecipientsController } from './alert-recipients.controller';
import { ALERT_RECIPIENTS_KEY, AlertRecipientsSchema, AlertRecipientsService } from './alert-recipients.service';

const database = (stored: unknown = null) => {
  const query = vi.fn(async (sql: string) => {
    if (sql.trimStart().startsWith('SELECT')) {
      return { rows: stored ? [{ value: stored, updated_at: '2026-10-29T02:00:00.000Z', email: 'admin@integra.local' }] : [] };
    }
    return { rows: [], rowCount: 1 };
  });
  return { query };
};

const addresses = (count: number) => Array.from({ length: count }, (_, index) => `ops${index}@integra.test`);

describe('AlertRecipientsService', () => {
  afterEach(() => { delete process.env.ALERTS_ENABLED; });

  it('has nobody until someone adds them, and reports the ALERTS_ENABLED switch', async () => {
    expect(await new AlertRecipientsService(database() as never).get())
      .toEqual({ recipients: [], updated_at: null, updated_by_email: null, alerts_enabled: false });
    process.env.ALERTS_ENABLED = 'true';
    expect((await new AlertRecipientsService(database() as never).get()).alerts_enabled).toBe(true);
  });

  it('reads the saved list defensively, and who saved it', async () => {
    const service = new AlertRecipientsService(database({ recipients: [' Ops@Integra.test ', 'ops@integra.test', 'nope', 7, ...addresses(25)] }) as never);
    const setting = await service.get();
    expect(setting.recipients[0]).toBe('ops@integra.test');
    expect(setting.recipients).toHaveLength(MAX_FORWARD_RECIPIENTS);
    expect(setting.recipients).not.toContain('nope');
    expect(setting).toMatchObject({ updated_at: '2026-10-29T02:00:00.000Z', updated_by_email: 'admin@integra.local' });
  });

  it('saves the list against the admin and logs only how many', async () => {
    const db = database();
    const service = new AlertRecipientsService(db as never);
    const log = vi.spyOn((service as unknown as { logger: { log: (message: string) => void } }).logger, 'log').mockImplementation(() => undefined);
    await service.save({ recipients: ['ops@integra.test', 'cto@integra.test'] }, 'admin-1');
    const insert = db.query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT'))!;
    expect(insert[0]).toContain('admin_users');
    expect(insert[1]).toEqual([ALERT_RECIPIENTS_KEY, JSON.stringify({ recipients: ['ops@integra.test', 'cto@integra.test'] }), 'admin-1']);
    const line = JSON.parse(log.mock.calls[0]![0]);
    expect(line).toMatchObject({ event: 'alert_recipients_changed', recipients: 2 });
    expect(JSON.stringify(line)).not.toContain('ops@integra.test');
    // Live at once in this process, without waiting for the next read.
    expect(await service.list()).toEqual(['ops@integra.test', 'cto@integra.test']);
  });

  it('re-reads the row once its copy is a minute old, and keeps the last list when the read fails', async () => {
    const db = database({ recipients: ['ops@integra.test'] });
    const service = new AlertRecipientsService(db as never);
    expect(await service.list(1_000_000)).toEqual(['ops@integra.test']);
    expect(await service.list(1_030_000)).toEqual(['ops@integra.test']);
    expect(db.query).toHaveBeenCalledTimes(1);
    db.query.mockRejectedValue(new Error('connection refused'));
    expect(await service.list(1_070_000)).toEqual(['ops@integra.test']);
    expect(db.query).toHaveBeenCalledTimes(2);
  });
});

describe('the alert list a SUPER_ADMIN may save', () => {
  const parse = (body: unknown) => AlertRecipientsSchema.safeParse(body);
  const messages = (body: unknown) => {
    const result = parse(body);
    return result.success ? [] : result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
  };

  it('trims, lower-cases and removes duplicates', () => {
    const result = parse({ recipients: [' Ops@Integra.TEST ', 'ops@integra.test', 'CTO@integra.test'] });
    expect(result.success && result.data).toEqual({ recipients: ['ops@integra.test', 'cto@integra.test'] });
  });

  it.each(['not-an-address', 'name@', 'two words@integra.test', 'a..b@integra.test', ''])('refuses %j, with the forward copies\' message', (address) => {
    expect(messages({ recipients: [address] })).toEqual([{
      path: 'recipients.0',
      message: address ? `${address} is not a valid email address` : 'Enter an email address',
    }]);
  });

  it(`allows ${MAX_FORWARD_RECIPIENTS} addresses and no more, counted after duplicates go`, () => {
    expect(parse({ recipients: addresses(MAX_FORWARD_RECIPIENTS) }).success).toBe(true);
    expect(parse({ recipients: [...addresses(MAX_FORWARD_RECIPIENTS), 'OPS0@integra.test'] }).success).toBe(true);
    expect(messages({ recipients: addresses(MAX_FORWARD_RECIPIENTS + 1) })).toEqual([{ path: 'recipients', message: 'Add at most 20 alert addresses' }]);
  });

  it('accepts an empty list, or none at all', () => {
    expect(parse({}).success && parse({}).data).toEqual({ recipients: [] });
  });
});

describe('alert recipients endpoints', () => {
  const ROLES: AdminRole[] = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST', 'VIEWER'];
  const principal = (role: AdminRole): AuthPrincipal => ({
    sub: `user-${role}`, email: `${role.toLowerCase()}@integra.test`, name: role, role,
    iat: 0, exp: 0, iss: 'integra-ai', aud: 'integra-dashboard',
  });
  const guard = new RolesGuard(new Reflector());
  const allows = (method: 'get' | 'save', user?: AuthPrincipal): boolean => {
    const context = {
      getHandler: () => AlertRecipientsController.prototype[method],
      getClass: () => AlertRecipientsController,
      switchToHttp: () => ({ getRequest: () => ({ user, headers: {} }) }),
    } as unknown as ExecutionContext;
    try {
      return guard.canActivate(context) === true;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  };

  it('lets every admin role read the list', () => {
    for (const role of ROLES) expect(allows('get', principal(role))).toBe(true);
  });

  it('lets only SUPER_ADMIN change it, and never the service token', () => {
    expect(allows('save', principal('SUPER_ADMIN'))).toBe(true);
    for (const role of ROLES.filter((entry) => entry !== 'SUPER_ADMIN')) expect(allows('save', principal(role))).toBe(false);
    expect(allows('save', undefined)).toBe(false);
  });

  it('records the signed-in admin as the author', async () => {
    const recipients = { save: vi.fn().mockResolvedValue({ recipients: [] }) };
    await new AlertRecipientsController(recipients as never).save({ user: principal('SUPER_ADMIN') }, { recipients: ['ops@integra.test'] });
    expect(recipients.save).toHaveBeenCalledWith({ recipients: ['ops@integra.test'] }, 'user-SUPER_ADMIN');
  });
});
