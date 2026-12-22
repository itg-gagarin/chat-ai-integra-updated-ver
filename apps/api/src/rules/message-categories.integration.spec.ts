import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RulePolicyStoreService } from './rule-policy-store.service';

/**
 * Migration 029 against a real Postgres: categories are rows, everything that names one refers to
 * it, and the store adds, publishes and clears them. Opt-in through TEST_DATABASE_URL, like the
 * other integration specs. Every test runs in a transaction that is rolled back.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;
const BUILT_IN = ['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM', 'OTHERS'];
const asPolicy = (codes: string[]) => codes.map((code) => ({ code, label: `Label ${code}`, active: true }));

describe.skipIf(!DATABASE_URL)('message_categories in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let store: RulePolicyStoreService;

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    store = new RulePolicyStoreService({ query: (text: string, values: unknown[] = []) => client.query(text, values) } as never);
  });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); });

  const addPic = (category: string) => client.query(
    `INSERT INTO pic_contacts(category, routing_key, name, wa_number, email) VALUES ($1, $1, 'Test', $2, 'pic@example.test')`,
    [category, `+62${Math.floor(Math.random() * 1e10)}`]);
  const codeOf = (run: Promise<unknown>) => run.then(() => null, (error: { code: string }) => error.code);
  const addAdmin = (departments: string[]) => client.query(
    `INSERT INTO admin_users(email, display_name, password_hash, role, departments) VALUES ($1, 'T', 'x', 'VIEWER', $2)`,
    [`${randomUUID()}@example.test`, departments]);

  it('starts with the six built-in categories, published', async () => {
    const rows = await store.categories();
    expect(rows.filter((row) => row.published).map((row) => row.code)).toEqual(expect.arrayContaining(BUILT_IN));
  });

  it('lets a PIC and an account use a category as soon as a draft names it', async () => {
    await store.syncCategories(asPolicy([...BUILT_IN, 'ITEST_AUDIT']), 'draft');
    await addPic('ITEST_AUDIT');
    await addAdmin(['ITEST_AUDIT']);
    expect((await store.categories()).find((row) => row.code === 'ITEST_AUDIT')).toMatchObject({ published: false });
  });

  it.each([['pic', () => addPic('ITEST_UNKNOWN'), '23503'], ['account', () => addAdmin(['ITEST_UNKNOWN']), '23514'], ['OTHERS account', () => addAdmin(['OTHERS']), '23514']])(
    'refuses an unknown category for a %s', async (_name, run, code) => { expect(await codeOf(run())).toBe(code); });

  it('clears a dropped draft category only when nothing refers to it, and never renames a live one', async () => {
    await store.syncCategories(asPolicy([...BUILT_IN, 'ITEST_FREE', 'ITEST_USED']), 'draft');
    await addPic('ITEST_USED');
    await store.syncCategories(asPolicy(BUILT_IN), 'draft');
    const rows = await store.categories();
    expect(rows.map((row) => row.code)).toContain('ITEST_USED');
    expect(rows.map((row) => row.code)).not.toContain('ITEST_FREE');
    expect(rows.find((row) => row.code === 'SALES')!.label).not.toBe('Label SALES');
  });

  it('keeps a published category for good', async () => {
    await store.syncCategories(asPolicy([...BUILT_IN, 'ITEST_AUDIT']), 'published');
    await store.syncCategories(asPolicy(BUILT_IN), 'draft');
    expect((await store.categories()).find((row) => row.code === 'ITEST_AUDIT')).toMatchObject({ published: true, label: 'Label ITEST_AUDIT' });
  });

  it('left no fixed category list behind, and kept the checks that are not about the list', async () => {
    const checks = (await client.query<{ name: string; def: string }>(
      `SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE contype = 'c'`)).rows;
    expect(checks.filter((check) => check.def.includes('SUPPLIER')).map((check) => check.name)).toEqual([]);
    expect(checks.some((check) => check.def.includes('product_category IS NULL') && check.def.includes('SALES'))).toBe(true);
    expect(checks.some((check) => check.def.includes('out_of_scope'))).toBe(true);
  });
});
