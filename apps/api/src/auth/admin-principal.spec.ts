import type { ExecutionContext } from '@nestjs/common';
import { UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../rules/admin.guard';
import { AuthTokenService, type AuthPrincipal } from './auth-token.service';
import { AuthService } from './auth.service';
import { ADMIN_DEPARTMENTS, scopeOf } from './departments';

/**
 * Tahap 1 of docs/DEPARTMENT-SCOPING-PLAN.md: the account is read from the database on every
 * request, so its role and departments are always current, and a disabled account is refused
 * with a token that has not expired yet.
 */

const SECRET = 'a-test-signing-secret-that-is-long-enough';
const config = {
  get: (key: string, fallback?: unknown) => (key === 'JWT_EXPIRES_IN_SECONDS' ? 3600 : fallback),
  getOrThrow: () => SECRET,
};
const tokens = new AuthTokenService(config as never);
const USER_ID = '11111111-1111-4111-8111-111111111111';

type Row = { email: string; display_name: string; role: AuthPrincipal['role']; departments: string[] } | undefined;

/** AuthService over a fake database that holds one account, or none. */
function accountsWith(row: Row) {
  const query = vi.fn().mockResolvedValue({ rows: row ? [row] : [] });
  const service = new AuthService({ query } as never, {} as never, tokens, config as never);
  return { service, query };
}

async function signIn(row: Row, tokenRole: AuthPrincipal['role'] = 'SUPER_ADMIN') {
  const { access_token } = tokens.sign({ id: USER_ID, email: 'old@integra.test', display_name: 'Old name', role: tokenRole });
  const { service, query } = accountsWith(row);
  const request: { headers: Record<string, string>; user?: AuthPrincipal } = { headers: { authorization: `Bearer ${access_token}` } };
  const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
  const outcome = new AdminGuard(tokens, service).canActivate(context);
  return { outcome, request, query };
}

describe('AdminGuard reads the account on every request', () => {
  it('uses the role, departments and name in the database, not those in the token', async () => {
    const { outcome, request } = await signIn(
      { email: 'sales@integra.test', display_name: 'Sales lead', role: 'VIEWER', departments: ['SALES', 'EXIM'] },
      'SUPER_ADMIN',
    );
    await expect(outcome).resolves.toBe(true);
    expect(request.user).toMatchObject({
      sub: USER_ID, email: 'sales@integra.test', name: 'Sales lead', role: 'VIEWER', departments: ['SALES', 'EXIM'],
    });
  });

  it('refuses a disabled or deleted account although its token is still valid', async () => {
    const { outcome, request } = await signIn(undefined);
    await expect(outcome).rejects.toThrow(UnauthorizedException);
    expect(request.user).toBeUndefined();
  });

  it('asks only for an active account, matching the id as text', async () => {
    const { outcome, query } = await signIn({ email: 'a@integra.test', display_name: 'A', role: 'ANALYST', departments: [] });
    await outcome;
    const [sql, values] = query.mock.calls[0]!;
    expect(sql).toMatch(/id::text = \$1/);
    expect(sql).toMatch(/status = 'ACTIVE'/);
    // Tahap 5: and only for a token issued after the password was last set.
    expect(sql).toMatch(/\$2::bigint > floor\(extract\(epoch FROM password_changed_at\)\)/);
    expect(values).toEqual([USER_ID, expect.any(Number)]);
  });

  it('does not touch the database for an invalid token', async () => {
    const { service, query } = accountsWith(undefined);
    const request = { headers: { authorization: 'Bearer not.a.token' } };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    await expect(new AdminGuard(tokens, service).canActivate(context)).rejects.toThrow(UnauthorizedException);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('the departments an account may hold', () => {
  it('are the message categories without OTHERS, the same list migration 027 checks', () => {
    expect([...ADMIN_DEPARTMENTS]).toEqual(['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM']);
  });

  it('are returned with the signed-in user, so the dashboard can show them', async () => {
    const row = { id: USER_ID, email: 'hr@integra.test', display_name: 'HR', password_hash: 'x', role: 'ANALYST', status: 'ACTIVE', departments: ['HR'] };
    const service = new AuthService({ query: vi.fn().mockResolvedValue({ rows: [row] }) } as never, {} as never, tokens, config as never);
    await expect(service.getActiveUser(USER_ID, 0)).resolves.toEqual({
      id: USER_ID, email: 'hr@integra.test', display_name: 'HR', role: 'ANALYST', departments: ['HR'],
    });
  });
});

describe('scopeOf', () => {
  const person = (role: AuthPrincipal['role'], departments?: AuthPrincipal['departments']): AuthPrincipal => ({
    sub: USER_ID, email: 'x@integra.test', name: 'X', role, departments, iat: 0, exp: 0, iss: 'integra-ai', aud: 'integra-dashboard',
  });

  it('gives the service token everything', () => {
    expect(scopeOf(undefined)).toEqual({ all: true });
  });

  it('gives an account without departments everything', () => {
    expect(scopeOf(person('ANALYST', []))).toEqual({ all: true });
  });

  it('gives a super admin everything, whatever the list says', () => {
    expect(scopeOf(person('SUPER_ADMIN', ['SALES']))).toEqual({ all: true });
  });

  it('limits everyone else to their departments', () => {
    expect(scopeOf(person('VIEWER', ['SALES', 'EXIM']))).toEqual({ all: false, categories: ['SALES', 'EXIM'] });
  });

  it('refuses to guess for a principal AdminGuard did not resolve', () => {
    expect(() => scopeOf(person('VIEWER', undefined))).toThrow(/did not pass AdminGuard/);
  });
});
