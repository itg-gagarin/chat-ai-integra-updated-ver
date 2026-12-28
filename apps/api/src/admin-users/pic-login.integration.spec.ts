import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { scopeOf } from '../auth/departments';
import { PasswordService } from '../auth/password.service';
import { PicRegistryService, type PersonInput } from '../pic/pic-registry.service';
import { AdminUsersService, type PicLogin } from './admin-users.service';

/** The login of a PIC (migration 043), against a real Postgres. Opt-in: TEST_DATABASE_URL. Always rolled back. */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)('a PIC who signs in', () => {
  let pool: Pool;
  let client: PoolClient;
  let users: AdminUsersService;
  let registry: PicRegistryService;
  let email: string;
  let actor: { sub: string; email: string };
  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    const database = {
      query: (text: string, values: unknown[] = []) => client.query(text, values),
      transaction: async <T>(work: (inner: PoolClient) => Promise<T>) => {
        await client.query('SAVEPOINT work');
        try { return await work(client); } catch (error) { await client.query('ROLLBACK TO SAVEPOINT work'); throw error; }
      },
    } as never;
    const product = (code: string) => ({ code, label: code, routing_key: `SALES_${code}`, active: true });
    users = new AdminUsersService(database, new PasswordService());
    registry = new PicRegistryService(database, { getPolicy: (kind: string) => (kind === 'PRODUCT_ROUTING' ? { product_routing: { enabled: true, groups: [product('DOORS'), product('BALSA')] } } : undefined) } as never);
    email = `pic-${randomUUID()}@integra.test`;
    actor = { sub: randomUUID(), email: 'me@integra.test' };
  });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); });

  const sync = (inner: PoolClient, id: string) => users.followPic(inner, id, actor);
  const save = (teams: string[], ids: string[] = [], patch: Partial<PersonInput> = {}) => registry.savePerson({
    ids, name: 'Paula', wa_number: `62800${Math.floor(Math.random() * 1e8)}`, email: email.toUpperCase(), contact_share: 'both', teams: teams.map((routing_key) => ({ routing_key })), ...patch }, sync).then((result) => result.ids);
  const link = (ids: string[], patch: Partial<PicLogin> = {}) => users.linkPic({ ids, role: 'ANALYST', access: 'teams', password: 'a-long-enough-password', ...patch }, actor);
  const account = async (id: string) => (await users.list()).find((entry) => entry.id === id)!;
  const audits = async (id: string) => (await client.query('SELECT action FROM admin_user_audit WHERE target_id = $1 ORDER BY created_at, id', [id])).rows.map((row) => row.action).sort();

  it('sees the teams the PIC is on, and follows them', async () => {
    let ids = await save(['SALES_DOORS', 'SALES_BALSA']);
    const login = await link(ids);
    expect(login).toMatchObject({ email, display_name: 'Paula', departments: ['SALES'], teams: ['SALES_BALSA', 'SALES_DOORS'], pic_access: 'teams' });
    ids = await save(['SALES_DOORS', 'HR'], ids);
    expect(await account(login.id)).toMatchObject({ departments: ['HR', 'SALES'], teams: ['HR', 'SALES_DOORS'], status: 'ACTIVE' });
    expect(await audits(login.id)).toEqual(['CREATE', 'UPDATE']);
    // Whole departments instead, and back to a role that always has them.
    expect(await users.update(login.id, { pic_access: 'departments' }, actor)).toMatchObject({ departments: ['HR', 'SALES'], teams: [] });
    expect(await users.update(login.id, { pic_access: 'teams', role: 'DEPARTMENT_ADMIN' }, actor)).toMatchObject({ teams: [], pic_access: 'teams' });
    expect((await registry.list()).filter((pic) => pic.login_id === login.id)).toHaveLength(2);
  });

  it('is disabled when the last team goes, never left without a limit', async () => {
    const ids = await save(['SALES_DOORS']);
    const login = await link(ids);
    await registry.removePerson(ids, sync);
    const after = await account(login.id);
    expect(after).toMatchObject({ status: 'DISABLED', departments: ['SALES'], teams: ['SALES_DOORS'], pic_access: null });
    expect(scopeOf({ role: after.role, departments: after.departments, teams: after.teams } as never)).toEqual({ all: false, categories: ['SALES'], teams: ['SALES_DOORS'] });
  });

  it('is also refused when only the OTHERS team is left', async () => {
    await expect(link(await save(['OTHERS']))).rejects.toThrow('tidak punya department');
  });

  it('connects the account that already has the email, once', async () => {
    const old = await users.create({ email, display_name: 'Sales desk', role: 'DEPARTMENT_ADMIN', departments: ['SALES', 'EXIM'], password: 'a-long-enough-password' }, actor);
    const ids = await save(['SALES_DOORS']);
    expect(await link(ids, { password: undefined, role: 'DEPARTMENT_ADMIN' })).toMatchObject({ id: old.id, display_name: 'Sales desk', departments: ['SALES'], teams: [] });
    await expect(link(await save(['HR'], [], { name: 'Someone else' }), { password: undefined })).rejects.toThrow('dipakai PIC lain');
    // By hand again: the PIC no longer changes it.
    await users.update(old.id, { departments: ['EXIM'] }, actor);
    await save(['SALES_BALSA'], ids);
    expect(await account(old.id)).toMatchObject({ departments: ['EXIM'], pic_access: null });
  });

  it('needs a password for a new account, and leaves a super admin alone', async () => {
    const ids = await save(['SALES']);
    await expect(link(ids, { password: undefined })).rejects.toThrow('password awal');
    await users.create({ email, display_name: 'Boss', role: 'SUPER_ADMIN', departments: [], password: 'a-long-enough-password' }, actor);
    await expect(link(ids)).rejects.toThrow('super admin');
  });

  it('refuses teams outside the departments, and drops them with their department', async () => {
    const make = (teams: string[], departments = ['SALES']) => users.create({ email: `x-${randomUUID()}@integra.test`, display_name: 'A', role: 'VIEWER', departments, teams, password: 'a-long-enough-password' }, actor);
    await expect(make(['HR'])).rejects.toThrow('bukan bagian');
    await expect(make(['SALES'], [])).rejects.toThrow('bukan bagian');
    const made = await make(['SALES_DOORS', 'HR'], ['SALES', 'HR']);
    expect(await users.update(made.id, { departments: ['HR'] }, actor)).toMatchObject({ teams: ['HR'] });
    expect(await users.update(made.id, { role: 'DEPARTMENT_ADMIN' }, actor)).toMatchObject({ teams: [] });
  });
});
