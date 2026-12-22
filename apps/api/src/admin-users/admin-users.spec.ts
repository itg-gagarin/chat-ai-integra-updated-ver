import 'reflect-metadata';
import { BadRequestException, HttpException, HttpStatus, UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import { AuthService } from '../auth/auth.service';
import { LOGIN_WINDOW_MS, LoginThrottle, MAX_FAILURES_PER_ADDRESS, MAX_FAILURES_PER_EMAIL } from '../auth/login-throttle';
import { ROLES_METADATA_KEY } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from '../rules/admin.guard';
import { AdminUsersController } from './admin-users.controller';
import { AdminUsersService, CreateAdminUserSchema, ResetPasswordSchema, UpdateAdminUserSchema } from './admin-users.service';

/**
 * Tahap 5 of docs/DEPARTMENT-SCOPING-PLAN.md: super admins manage accounts, and failed sign-ins
 * are limited. The rules that need the database (the last super admin, the audit rows, a reset
 * ending old sessions) are in admin-users.integration.spec.ts.
 */

describe('the admin-users endpoints', () => {
  it('are for a signed-in super admin only, every one of them', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AdminUsersController)).toEqual([AdminGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_METADATA_KEY, AdminUsersController)).toEqual(['SUPER_ADMIN']);
    // No handler overrides the class's roles with a wider list.
    for (const method of ['list', 'create', 'update', 'disable', 'enable', 'resetPassword'] as const) {
      expect(Reflect.getMetadata(ROLES_METADATA_KEY, AdminUsersController.prototype[method])).toBeUndefined();
    }
  });
});

describe('the account forms', () => {
  const valid = { email: ' Sales.Lead@Integra.test ', display_name: 'Sales lead', role: 'ANALYST', departments: ['SALES'], password: 'twelve-chars' };

  it('lowercase the email and default the departments to none', () => {
    const parsed = CreateAdminUserSchema.parse({ ...valid, departments: undefined });
    expect(parsed.email).toBe('sales.lead@integra.test');
    expect(parsed.departments).toEqual([]);
  });

  it.each([
    ['a password under 12 characters', { password: 'eleven-char' }],
    ['OTHERS as a department', { departments: ['OTHERS'] }],
    ['a department twice', { departments: ['SALES', 'SALES'] }],
    ['an unknown role', { role: 'OWNER' }],
    ['an empty name', { display_name: '  ' }],
  ])('refuse %s', (_case, change) => {
    expect(CreateAdminUserSchema.safeParse({ ...valid, ...change }).success).toBe(false);
  });

  it('refuse an update that changes nothing, and a short reset password', () => {
    expect(UpdateAdminUserSchema.safeParse({}).success).toBe(false);
    expect(UpdateAdminUserSchema.safeParse({ departments: [] }).success).toBe(true);
    expect(ResetPasswordSchema.safeParse({ password: 'short' }).success).toBe(false);
  });
});

describe('AdminUsersService before the database', () => {
  const actor = { sub: 'me', email: 'me@integra.test' };
  const service = () => {
    const transaction = vi.fn();
    return { target: new AdminUsersService({ transaction } as never, { hash: vi.fn().mockResolvedValue('hash') } as never), transaction };
  };

  it('refuses a super admin with departments', async () => {
    const { target, transaction } = service();
    await expect(target.create({ email: 'x@integra.test', display_name: 'X', role: 'SUPER_ADMIN', departments: ['HR'], password: 'twelve-chars' }, actor))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('refuses to disable your own account', async () => {
    const { target, transaction } = service();
    await expect(target.disable('me', actor)).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('LoginThrottle', () => {
  const at = (start = 1_000_000) => {
    const throttle = new LoginThrottle();
    let clock = start;
    throttle.now = () => clock;
    return { throttle, advance: (ms: number) => { clock += ms; } };
  };
  const status = (run: () => void) => {
    try { run(); return 200; } catch (error) { return error instanceof HttpException ? error.getStatus() : 500; }
  };

  it(`answers 429 after ${MAX_FAILURES_PER_EMAIL} failures for one email, until the oldest is 15 minutes old`, () => {
    const { throttle, advance } = at();
    for (let index = 0; index < MAX_FAILURES_PER_EMAIL; index += 1) {
      expect(status(() => throttle.assertAllowed('a@x.test', '10.0.0.1'))).toBe(200);
      throttle.recordFailure('a@x.test', `10.0.0.${index}`);
      advance(1000);
    }
    expect(status(() => throttle.assertAllowed('a@x.test', '10.0.0.99'))).toBe(HttpStatus.TOO_MANY_REQUESTS);
    // Another account is not affected.
    expect(status(() => throttle.assertAllowed('b@x.test', '10.0.0.99'))).toBe(200);
    advance(LOGIN_WINDOW_MS - MAX_FAILURES_PER_EMAIL * 1000 + 1);
    expect(status(() => throttle.assertAllowed('a@x.test', '10.0.0.99'))).toBe(200);
  });

  it('forgets an email\'s failures once it signs in', () => {
    const { throttle } = at();
    for (let index = 0; index < MAX_FAILURES_PER_EMAIL; index += 1) throttle.recordFailure('a@x.test', undefined);
    throttle.recordSuccess('a@x.test');
    expect(status(() => throttle.assertAllowed('a@x.test', undefined))).toBe(200);
  });

  it(`limits one address to ${MAX_FAILURES_PER_ADDRESS} failures across every email`, () => {
    const { throttle } = at();
    for (let index = 0; index < MAX_FAILURES_PER_ADDRESS; index += 1) throttle.recordFailure(`user${index}@x.test`, '10.0.0.1');
    expect(status(() => throttle.assertAllowed('new@x.test', '10.0.0.1'))).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(status(() => throttle.assertAllowed('new@x.test', '10.0.0.2'))).toBe(200);
  });

  it('says how long to wait', () => {
    const { throttle } = at();
    for (let index = 0; index < MAX_FAILURES_PER_EMAIL; index += 1) throttle.recordFailure('a@x.test', undefined);
    try {
      throttle.assertAllowed('a@x.test', undefined);
      expect.unreachable();
    } catch (error) {
      expect((error as HttpException).getResponse()).toMatchObject({ retry_after_seconds: 900, message: expect.stringContaining('15 menit') });
    }
  });
});

describe('login with the limit', () => {
  const config = { get: (_key: string, fallback?: unknown) => fallback, getOrThrow: () => 'secret' };

  it('counts a wrong password, refuses with 429 once full, and never checks the password then', async () => {
    const verify = vi.fn().mockResolvedValue(false);
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 'u', email: 'a@x.test', display_name: 'A', password_hash: 'h', role: 'VIEWER', status: 'ACTIVE', departments: [] }] });
    const throttle = new LoginThrottle();
    const auth = new AuthService({ query } as never, { verify } as never, {} as never, config as never, throttle);

    for (let index = 0; index < MAX_FAILURES_PER_EMAIL; index += 1) {
      await expect(auth.login({ email: 'A@x.test', password: 'wrong' }, '10.0.0.1')).rejects.toBeInstanceOf(UnauthorizedException);
    }
    const refused = auth.login({ email: 'a@x.test', password: 'right' }, '10.0.0.1');
    await expect(refused).rejects.toMatchObject({ status: HttpStatus.TOO_MANY_REQUESTS });
    expect(verify).toHaveBeenCalledTimes(MAX_FAILURES_PER_EMAIL);
  });

  it('does not count a malformed request', async () => {
    const throttle = new LoginThrottle();
    const record = vi.spyOn(throttle, 'recordFailure');
    const auth = new AuthService({ query: vi.fn() } as never, {} as never, {} as never, config as never, throttle);
    await expect(auth.login({ email: 'not-an-email', password: 'x' }, '10.0.0.1')).rejects.toBeInstanceOf(BadRequestException);
    expect(record).not.toHaveBeenCalled();
  });
});
