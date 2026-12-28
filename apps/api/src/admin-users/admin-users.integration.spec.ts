import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthTokenService } from '../auth/auth-token.service';
import { AuthService } from '../auth/auth.service';
import { LoginThrottle } from '../auth/login-throttle';
import { PasswordService } from '../auth/password.service';
import { AdminUsersService } from './admin-users.service';

/**
 * Admin account management against a real Postgres (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 5):
 * migration 028, the last-super-admin rule, the audit rows, and a password reset ending the old
 * sessions. Every test runs in a transaction that is rolled back; the service's own transactions
 * become savepoints inside it.
 *
 * Opt-in, because it needs a database: set TEST_DATABASE_URL, e.g. inside the api container
 *   TEST_DATABASE_URL=postgresql://integra:integra@postgres:5432/integra_ai npx vitest run src/admin-users
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;
const PASSWORD = 'a-long-enough-password';

describe.skipIf(!DATABASE_URL)('admin accounts in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let users: AdminUsersService;
  let auth: AuthService;
  const passwords = new PasswordService();
  const config = { get: (_key: string, fallback?: unknown) => fallback, getOrThrow: () => 'integration-test-signing-secret' };
  const tokens = new AuthTokenService(config as never);
  let actor: { sub: string; email: string };

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });

  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    const database = {
      query: (text: string, values: unknown[] = []) => client.query(text, values),
      transaction: async <T>(work: (inner: PoolClient) => Promise<T>): Promise<T> => {
        await client.query('SAVEPOINT service');
        try {
          const result = await work(client);
          await client.query('RELEASE SAVEPOINT service');
          return result;
        } catch (error) {
          await client.query('ROLLBACK TO SAVEPOINT service');
          throw error;
        }
      },
    };
    users = new AdminUsersService(database as never, passwords);
    auth = new AuthService(database as never, passwords, tokens, config as never, new LoginThrottle());
    // The acting super admin is the only active one, so the last-super-admin rule is testable
    // whatever accounts the database already holds.
    await client.query(`UPDATE admin_users SET status = 'DISABLED' WHERE role = 'SUPER_ADMIN'`);
    const me = (await client.query<{ id: string }>(
      `INSERT INTO admin_users(email, display_name, password_hash, role) VALUES ($1, 'Me', 'x', 'SUPER_ADMIN') RETURNING id`,
      [`me-${randomUUID()}@integra.test`],
    )).rows[0]!.id;
    actor = { sub: me, email: 'me@integra.test' };
  });

  afterEach(async () => {
    await client.query('ROLLBACK');
    client.release();
  });

  const newEmail = () => `user-${randomUUID()}@integra.test`;
  /** The person has chosen their own password since the super admin set one. */
  const ownPassword = (id: string) => client.query('UPDATE admin_users SET must_change_password = false WHERE id = $1', [id]);
  const auditOf = async (id: string) => (await client.query<{ action: string; actor_id: string; before: unknown; after: unknown }>(
    'SELECT action, actor_id, before, after FROM admin_user_audit WHERE target_id = $1 ORDER BY created_at, cmin::text::bigint', [id],
  )).rows;

  it('creates an account that can sign in, and records it without the password', async () => {
    const email = newEmail();
    const created = await users.create({ email, display_name: 'Sales lead', role: 'ANALYST', departments: ['SALES', 'EXIM'], password: PASSWORD }, actor);
    expect(created).toMatchObject({ email, role: 'ANALYST', status: 'ACTIVE', departments: ['SALES', 'EXIM'] });
    expect(created).not.toHaveProperty('password_hash');

    const signedIn = await auth.login({ email: email.toUpperCase(), password: PASSWORD }, '10.0.0.1');
    expect(signedIn.user).toMatchObject({ id: created.id, departments: ['SALES', 'EXIM'] });

    const audit = await auditOf(created.id);
    expect(audit).toEqual([{ action: 'CREATE', actor_id: actor.sub, before: null, after: expect.objectContaining({ email }) }]);
    expect(JSON.stringify(audit)).not.toMatch(/password|scrypt/);
  });

  it('lets a first password open nothing but choosing another', async () => {
    const email = newEmail();
    const made = await users.create({ email, display_name: 'New', role: 'VIEWER', departments: [], password: PASSWORD }, actor);
    const first = await auth.login({ email, password: PASSWORD });
    expect(first.user).toMatchObject({ must_change_password: true, has_password: true });
    const claims = tokens.verify(first.access_token);
    await expect(auth.activePrincipal(claims)).rejects.toMatchObject({ status: 403, response: expect.objectContaining({ code: 'PASSWORD_CHANGE_REQUIRED' }) });
    await expect(auth.changePassword(claims, { current_password: 'not-the-password', new_password: 'my-own-password' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(auth.changePassword(claims, { current_password: PASSWORD, new_password: PASSWORD })).rejects.toBeInstanceOf(BadRequestException);
    const own = await auth.changePassword(claims, { current_password: PASSWORD, new_password: 'my-own-password' });
    await expect(auth.activePrincipal(tokens.verify(own.access_token))).resolves.toMatchObject({ sub: made.id });
    // A device signed in earlier is out.
    await expect(auth.activePrincipal({ ...claims, iat: claims.iat - 5 })).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(auth.login({ email, password: PASSWORD })).rejects.toBeInstanceOf(UnauthorizedException);
    expect((await auditOf(made.id)).map((row) => row.action).sort()).toEqual(['CHANGE_PASSWORD', 'CREATE']);
  });

  it('signs in with Google only who is listed and active, and keeps the history', async () => {
    const email = newEmail();
    vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', '');
    await expect(users.create({ email, display_name: 'G', role: 'VIEWER', departments: [] }, actor)).rejects.toBeInstanceOf(BadRequestException);
    vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', 'c'); vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', 's'); vi.stubEnv('GOOGLE_OAUTH_REDIRECT_URI', 'https://x.test/cb');
    const made = await users.create({ email, display_name: 'G', role: 'VIEWER', departments: ['HR'] }, actor);
    vi.unstubAllEnvs();
    expect(made.has_password).toBe(false);
    await expect(auth.login({ email, password: '!' })).rejects.toBeInstanceOf(UnauthorizedException);

    const id = await auth.listedForGoogle(email, {});
    const session = await auth.loginWithGoogle(id!, { address: '10.0.0.9', device: 'Test' });
    await expect(auth.activePrincipal(tokens.verify(session.access_token))).resolves.toMatchObject({ sub: made.id, departments: ['HR'] });

    const stranger = newEmail();
    await expect(auth.listedForGoogle(stranger, {})).resolves.toBeNull();
    await users.disable(made.id, actor);
    await expect(auth.listedForGoogle(email, {})).resolves.toBeNull();
    await expect(auth.loginWithGoogle(id!, {})).rejects.toBeInstanceOf(UnauthorizedException);
    const history = (await users.signIns()).filter((row) => row.email === email || row.email === stranger).map((row) => `${row.method} ${row.outcome}`);
    expect(history).toEqual(['google disabled', 'google not_listed', 'google ok', 'password wrong_password']);
  });

  it('gives a department admin at least one department, in the service and in the database', async () => {
    const made = await users.create({ email: newEmail(), display_name: 'Audit', role: 'DEPARTMENT_ADMIN', departments: ['HR'], password: PASSWORD }, actor);
    expect(made).toMatchObject({ role: 'DEPARTMENT_ADMIN', departments: ['HR'] });
    await expect(users.create({ email: newEmail(), display_name: 'B', role: 'DEPARTMENT_ADMIN', departments: [], password: PASSWORD }, actor))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(users.update(made.id, { departments: [] }, actor)).rejects.toBeInstanceOf(BadRequestException);
    const viewer = await users.create({ email: newEmail(), display_name: 'C', role: 'VIEWER', departments: [], password: PASSWORD }, actor);
    await expect(users.update(viewer.id, { role: 'DEPARTMENT_ADMIN' }, actor)).rejects.toBeInstanceOf(BadRequestException);
    await client.query('SAVEPOINT raw');
    await expect(client.query(`UPDATE admin_users SET departments = '{}' WHERE id = $1`, [made.id])).rejects.toThrow(/department_admin_check/);
    await client.query('ROLLBACK TO SAVEPOINT raw');
  });

  it('refuses an email already used, whatever its case', async () => {
    const email = newEmail();
    await users.create({ email, display_name: 'A', role: 'VIEWER', departments: [], password: PASSWORD }, actor);
    await expect(users.create({ email, display_name: 'B', role: 'VIEWER', departments: [], password: PASSWORD }, actor))
      .rejects.toBeInstanceOf(ConflictException);
    // An older account stored with capitals counts too.
    const legacy = `Legacy-${randomUUID()}@Integra.test`;
    await client.query(`INSERT INTO admin_users(email, display_name, password_hash, role) VALUES ($1, 'L', 'x', 'VIEWER')`, [legacy]);
    await expect(users.create({ email: legacy.toLowerCase(), display_name: 'B', role: 'VIEWER', departments: [], password: PASSWORD }, actor))
      .rejects.toBeInstanceOf(ConflictException);
    // The index from migration 028 holds even when the service's check is bypassed.
    await client.query('SAVEPOINT raw');
    await expect(client.query(`INSERT INTO admin_users(email, display_name, password_hash, role) VALUES ($1, 'C', 'x', 'VIEWER')`, [email.toUpperCase()]))
      .rejects.toThrow(/admin_users_email_lower_idx/);
    await client.query('ROLLBACK TO SAVEPOINT raw');
  });

  it('changes role and departments, clears departments on promotion, and audits before and after', async () => {
    const created = await users.create({ email: newEmail(), display_name: 'A', role: 'VIEWER', departments: ['HR'], password: PASSWORD }, actor);
    const moved = await users.update(created.id, { departments: ['SALES'], display_name: 'A2' }, actor);
    expect(moved).toMatchObject({ role: 'VIEWER', departments: ['SALES'], display_name: 'A2' });
    const promoted = await users.update(created.id, { role: 'SUPER_ADMIN' }, actor);
    expect(promoted).toMatchObject({ role: 'SUPER_ADMIN', departments: [] });
    await expect(users.update(created.id, { departments: ['HR'] }, actor)).rejects.toBeInstanceOf(BadRequestException);

    const audit = await auditOf(created.id);
    expect(audit.map((row) => row.action)).toEqual(['CREATE', 'UPDATE', 'UPDATE']);
    expect(audit[1]).toMatchObject({ before: expect.objectContaining({ departments: ['HR'] }), after: expect.objectContaining({ departments: ['SALES'] }) });
  });

  it('never leaves the system without an active super admin, and will not change your own role', async () => {
    await expect(users.update(actor.sub, { role: 'ANALYST' }, actor)).rejects.toBeInstanceOf(BadRequestException);
    const other = await users.create({ email: newEmail(), display_name: 'Other', role: 'SUPER_ADMIN', departments: [], password: PASSWORD }, actor);
    // Two super admins: the other can be disabled, and then you are the last one.
    await users.disable(other.id, actor);
    const secondActor = { sub: other.id, email: 'other@integra.test' };
    await users.enable(other.id, actor);
    // The other super admin disables you; now they are the last one.
    await users.disable(actor.sub, secondActor);
    await expect(users.update(other.id, { role: 'VIEWER' }, actor)).rejects.toBeInstanceOf(ConflictException);
    await expect(users.disable(other.id, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('disables and enables an account, which AdminGuard sees on the next request', async () => {
    const created = await users.create({ email: newEmail(), display_name: 'A', role: 'ANALYST', departments: [], password: PASSWORD }, actor);
    await ownPassword(created.id);
    const { access_token } = await auth.login({ email: created.email, password: PASSWORD });
    const claims = tokens.verify(access_token);
    await users.disable(created.id, actor);
    await expect(auth.activePrincipal(claims)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(auth.login({ email: created.email, password: PASSWORD })).rejects.toBeInstanceOf(UnauthorizedException);
    await users.enable(created.id, actor);
    await expect(auth.activePrincipal(claims)).resolves.toMatchObject({ sub: created.id });
    expect((await auditOf(created.id)).map((row) => row.action)).toEqual(['CREATE', 'DISABLE', 'ENABLE']);
  });

  it('resets a password: the old one stops working and so do the sessions signed in with it', async () => {
    const created = await users.create({ email: newEmail(), display_name: 'A', role: 'ANALYST', departments: [], password: PASSWORD }, actor);
    await ownPassword(created.id);
    const { access_token } = await auth.login({ email: created.email, password: PASSWORD });
    // Signed in just now, so in the same second as the reset below, or the one before.
    const old = tokens.verify(access_token);
    await expect(auth.activePrincipal(old)).resolves.toBeDefined();

    await users.resetPassword(created.id, 'another-long-password', actor);
    await expect(auth.activePrincipal(old)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(auth.getActiveUser(created.id, old.iat)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(auth.login({ email: created.email, password: PASSWORD })).rejects.toBeInstanceOf(UnauthorizedException);
    // A sign-in from the next second on works: the reset is stamped with the clock that stamps
    // the token, so the database's clock cannot make it look older.
    await new Promise((resolve) => setTimeout(resolve, 1000 - (Date.now() % 1000) + 10));
    const fresh = await auth.login({ email: created.email, password: 'another-long-password' });
    // Not refused as old: it is asked for a password of the person's own.
    await expect(auth.activePrincipal(tokens.verify(fresh.access_token))).rejects.toMatchObject({ status: 403 });
    await ownPassword(created.id);
    await expect(auth.activePrincipal(tokens.verify(fresh.access_token))).resolves.toMatchObject({ sub: created.id });

    const audit = await auditOf(created.id);
    expect(audit.at(-1)).toEqual({ action: 'RESET_PASSWORD', actor_id: actor.sub, before: null, after: null });
  });

  it('answers 404 for an unknown or malformed id', async () => {
    await expect(users.update(randomUUID(), { display_name: 'X' }, actor)).rejects.toBeInstanceOf(NotFoundException);
    await expect(users.enable('not-a-uuid', actor)).rejects.toBeInstanceOf(NotFoundException);
  });
});
