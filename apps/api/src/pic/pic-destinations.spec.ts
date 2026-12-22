import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PicRegistryService } from './pic-registry.service';
import { ZodBody } from '../rules/zod-body.pipe';
import { CreateSchema as PIC_CREATE_SCHEMA } from './pic.controller';

const NUMBER = '+628000000001';

const row = (patch: Record<string, unknown> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111', category: 'SALES', routing_key: 'SALES',
  name: 'Sales PIC', wa_number: NUMBER, priority: 10, active: true, ...patch,
});

/** A database that answers each query in order, so a multi-step service call can be driven. */
const db = (...responses: unknown[][]) => {
  let call = 0;
  return {
    calls: [] as Array<{ sql: string; values: unknown[] }>,
    query: vi.fn(function (this: { calls: Array<{ sql: string; values: unknown[] }> }, sql: string, values: unknown[] = []) {
      const rows = responses[call++] ?? [];
      return Promise.resolve({ rows, rowCount: rows.length });
    }),
  };
};

const PRODUCT_POLICY = {
  product_routing: {
    enabled: true,
    groups: [
      { code: 'DOORS', label: 'Pintu & Kusen', routing_key: 'SALES_DOORS', active: true },
      { code: 'PLYWOOD_LVL', label: 'Plywood & LVL', routing_key: 'SALES_PLYWOOD_LVL', active: true },
      { code: 'MILLWORK', label: 'Millwork', routing_key: 'SALES_MILLWORK', active: false },
    ],
  },
};

const rules = (policy: unknown = PRODUCT_POLICY) => ({
  getPolicy: vi.fn((kind: string) => (kind === 'PRODUCT_ROUTING' ? policy : undefined)),
});

const service = (database: unknown, policy?: unknown) =>
  new PicRegistryService(database as never, rules(policy) as never);

describe('PIC destinations', () => {
  /** listDestinations issues one query (listRoutingKeys); seed it with the staffed desks. */
  const destinations = (staffed: Array<Record<string, unknown>> = [], policy?: unknown) =>
    service(db(staffed), policy).listDestinations();

  it('offers every category as its own general desk, in business language', async () => {
    const result = await destinations();
    const general = result.filter((entry) => entry.kind === 'general');
    expect(general.map((entry) => entry.routing_key).sort()).toEqual(['EXIM', 'HR', 'JOB', 'OTHERS', 'SALES', 'SUPPLIER']);
    expect(general.find((entry) => entry.routing_key === 'SALES')!.label).toBe('Sales Umum');
    expect(general.every((entry) => entry.assignable)).toBe(true);
  });

  it('offers every ACTIVE product group, labelled the way the editor named it', async () => {
    const result = await destinations();
    const doors = result.find((entry) => entry.routing_key === 'SALES_DOORS')!;
    expect(doors).toMatchObject({ label: 'Pintu & Kusen', product_code: 'DOORS', category: 'SALES', kind: 'product', assignable: true });
  });

  it('shows an archived group but refuses to offer it for new work', async () => {
    const result = await destinations();
    const millwork = result.find((entry) => entry.routing_key === 'SALES_MILLWORK')!;
    expect(millwork).toMatchObject({ kind: 'archived', assignable: false, label: 'Millwork' });
  });

  it('keeps a desk that still has PICs on it even when no group claims it any more', async () => {
    const result = await destinations([{ routing_key: 'SALES_LEGACY', category: 'SALES', wa_number: NUMBER, active: true }]);
    const legacy = result.find((entry) => entry.routing_key === 'SALES_LEGACY')!;
    // Visible as history, never offered.
    expect(legacy).toMatchObject({ kind: 'unknown', assignable: false, usable_pic_count: 1 });
  });

  it('counts only usable PICs, so an unstaffed product desk is visibly empty', async () => {
    const result = await destinations([
      { routing_key: 'SALES_DOORS', category: 'SALES', wa_number: NUMBER, active: true },
      { routing_key: 'SALES_DOORS', category: 'SALES', wa_number: '+62XXXXXXXXXX', active: true },
      { routing_key: 'SALES_DOORS', category: 'SALES', wa_number: '+628000000009', active: false },
    ]);
    expect(result.find((entry) => entry.routing_key === 'SALES_DOORS')!.usable_pic_count).toBe(1);
    // The one nobody staffs reads zero, which is what the UI warns on.
    expect(result.find((entry) => entry.routing_key === 'SALES_PLYWOOD_LVL')!.usable_pic_count).toBe(0);
  });

  it('stops offering product desks when product routing is switched off', async () => {
    const result = await destinations([], { product_routing: { ...PRODUCT_POLICY.product_routing, enabled: false } });
    expect(result.find((entry) => entry.routing_key === 'SALES_DOORS')!.assignable).toBe(false);
    // The general desks are unaffected: they are where everything falls back to.
    expect(result.find((entry) => entry.routing_key === 'SALES')!.assignable).toBe(true);
  });

  it('falls back to the six general desks, the project desk and the misconduct desk when no product policy is loaded', async () => {
    const withoutPolicy = new PicRegistryService(db([]) as never, { getPolicy: vi.fn(() => undefined) } as never);
    const result = await withoutPolicy.listDestinations();
    expect(result).toHaveLength(8);
    expect(result.filter((entry) => entry.kind === 'general')).toHaveLength(6);
  });

  it('stops offering the HR desk for reports once they go to Internal Audit, and shows it while somebody is on it', async () => {
    const live = { categories: { definitions: { SALES: {}, HR: {}, OTHERS: {}, INTERNAL_AUDIT: { label: 'Internal audit' } } } };
    const listed = (rows: Array<Record<string, unknown>>) => new PicRegistryService(
      db(rows) as never, { getPolicy: vi.fn((kind: string) => (kind === 'CATEGORY_POLICY' ? live : undefined)) } as never).listDestinations();
    const empty = await listed([]);
    expect(empty.find((entry) => entry.routing_key === 'HR_MISCONDUCT')).toBeUndefined();
    expect(empty.find((entry) => entry.routing_key === 'INTERNAL_AUDIT')).toMatchObject({ kind: 'general', assignable: true });
    const staffed = await listed([{ routing_key: 'HR_MISCONDUCT', category: 'HR', wa_number: NUMBER, active: true }]);
    expect(staffed.find((entry) => entry.routing_key === 'HR_MISCONDUCT')).toMatchObject({ kind: 'archived', assignable: false, usable_pic_count: 1 });
  });

  it('offers the confidential HR desk for misconduct reports, under HR, until then', async () => {
    const result = await destinations([{ routing_key: 'HR_MISCONDUCT', category: 'HR', wa_number: NUMBER, active: true }]);
    expect(result.find((entry) => entry.routing_key === 'HR_MISCONDUCT')).toMatchObject({
      category: 'HR', kind: 'misconduct', assignable: true, product_code: null, usable_pic_count: 1,
    });
  });
});

describe('PIC routing-key validation', () => {
  it('creates a product-desk PIC with the key it was given', async () => {
    const database = db([{ id: 'new-1' }]);
    await service(database).create({ category: 'SALES', routing_key: 'SALES_DOORS', name: 'Doors PIC', wa_number: NUMBER, email: 'doors@example.com', priority: 10 });
    expect(database.query.mock.calls[0]![1]).toEqual(['SALES', 'SALES_DOORS', 'Doors PIC', NUMBER, 'doors@example.com', 'both', 10, true]);
  });

  it('defaults an omitted key to the category, so the old Settings form still works', async () => {
    const database = db([{ id: 'new-1' }]);
    await service(database).create({ category: 'HR', name: 'HR PIC', wa_number: NUMBER, email: 'hr@example.com' });
    expect(database.query.mock.calls[0]![1]).toEqual(['HR', 'HR', 'HR PIC', NUMBER, 'hr@example.com', 'both', 100, true]);
  });

  it.each([
    ['a Sales desk on an HR contact', 'HR', 'SALES_DOORS'],
    ['an Exim desk on a Sales contact', 'SALES', 'EXIM_FREIGHT'],
    ['another category entirely', 'JOB', 'SUPPLIER'],
  ] as const)('refuses %s with 400, not 500', async (_label, category, routingKey) => {
    const attempt = service(db([{ id: 'x' }])).create({ category, routing_key: routingKey, name: 'Salah', wa_number: NUMBER });
    await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
    await expect(attempt).rejects.toThrow(new RegExp(`tidak boleh dipakai untuk kategori ${category}`));
  });

  it.each(['sales_doors', 'SALES-DOORS', 'Sales', '_SALES'])('refuses the malformed key %s with 400', async (routingKey) => {
    const attempt = service(db([{ id: 'x' }])).create({ category: 'SALES', routing_key: routingKey, name: 'Salah', wa_number: NUMBER });
    await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
  });

  it('validates the key on update against the row\'s own category', async () => {
    // First query reads the category; it says HR, so a SALES_* key must be refused.
    const attempt = service(db([{ category: 'HR' }])).update('pic-1', { routing_key: 'SALES_DOORS' });
    await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts a legitimate move between desks of the same category', async () => {
    const database = db([{ category: 'SALES' }], [{ id: 'pic-1' }]);
    const updated = await service(database).update('pic-1', { routing_key: 'SALES_DOORS' });
    expect(updated).toEqual({ id: 'pic-1' });
    expect(database.query.mock.calls[1]![1]).toEqual(['pic-1', 'SALES_DOORS', null, null, null, null, false, null, null]);
  });

  it('reports a missing row on update before it validates anything', async () => {
    expect(await service(db([])).update('missing', { routing_key: 'SALES_DOORS' })).toBeNull();
  });
});

/**
 * The controller parses its body through ZodBody rather than a bare `.parse`, so a shape error is
 * a 400 naming the field instead of a 500. These exercise the schema through that pipe, which is
 * the path a real request takes.
 */
describe('PIC request validation', () => {
  const create = new ZodBody(PIC_CREATE_SCHEMA);
  const reject = (value: unknown) => {
    try {
      create.transform(value);
    } catch (error) {
      if (error instanceof BadRequestException) return error.getResponse() as { statusCode: number; issues: Array<{ path: string }> };
      throw error;
    }
    throw new Error('expected the body to be rejected');
  };

  it('accepts a well-formed product-desk assignment', () => {
    expect(create.transform({ category: 'SALES', routing_key: 'SALES_DOORS', name: 'Budi', wa_number: '+628000000001', email: 'budi@example.com' }))
      .toMatchObject({ category: 'SALES', routing_key: 'SALES_DOORS', priority: 100, active: true });
  });

  it.each(['sales doors', 'sales_doors', 'SALES-DOORS', 'S'])('answers the malformed key %s with 400, not 500', (routingKey) => {
    const response = reject({ category: 'SALES', routing_key: routingKey, name: 'Budi', wa_number: '+628000000001' });
    expect(response.statusCode).toBe(400);
    expect(response.issues[0]!.path).toBe('routing_key');
  });

  it('answers a malformed category with 400', () => {
    expect(reject({ category: 'not a code', name: 'Budi', wa_number: '+628000000001' }).issues[0]!.path).toBe('category');
  });

  it('lets an omitted routing_key through, so the service can default it to the category', () => {
    expect(create.transform({ category: 'HR', name: 'Budi', wa_number: '+628000000001', email: 'budi@example.com' }).routing_key).toBeUndefined();
  });

  it('requires an email, since forwards reach the PIC by email, and treats an empty one as missing', () => {
    const base = { category: 'SALES', name: 'Budi', wa_number: '+628000000001' };
    expect(create.transform({ ...base, email: ' budi@example.com ' }).email).toBe('budi@example.com');
    expect(reject({ ...base, email: '' }).issues[0]!.path).toBe('email');
    expect(reject(base).issues[0]!.path).toBe('email');
    expect(reject({ ...base, email: null }).issues[0]!.path).toBe('email');
  });

  it('answers a malformed email with 400 naming the field', () => {
    expect(reject({ category: 'SALES', name: 'Budi', wa_number: '+628000000001', email: 'budi.example.com' }).issues[0]!.path).toBe('email');
  });
});

describe('resolution by desk', () => {
  it('asks for the product desk, not the category', async () => {
    const database = db([row({ routing_key: 'SALES_DOORS' })]);
    await service(database).resolveChainByKey('SALES_DOORS');
    expect(database.query.mock.calls[0]![1]).toEqual(['SALES_DOORS']);
  });

  it('returns the cheapest priority first and keeps the rest as a chain, never a broadcast', async () => {
    const database = db([
      row({ id: 'a', routing_key: 'SALES_DOORS', name: 'Primary', priority: 10 }),
      row({ id: 'b', routing_key: 'SALES_DOORS', name: 'Backup', wa_number: '+628000000002', priority: 20 }),
      row({ id: 'c', routing_key: 'SALES_DOORS', name: 'Third', wa_number: '+628000000003', priority: 30 }),
    ]);
    const chain = await service(database).resolveChainByKey('SALES_DOORS');
    expect(chain.map((entry) => entry.name)).toEqual(['Primary', 'Backup', 'Third']);
    // One destination per message: the caller takes the head, not the list.
    expect((await service(db([...chain])).resolveByKey('SALES_DOORS'))!.name).toBe('Primary');
  });

  it('gives a product desk no pic.yaml fallback, so an empty one falls back through the router', async () => {
    const withYaml = new PicRegistryService(db([]) as never, {
      getPolicy: vi.fn((kind: string) => (kind === 'PIC_REGISTRY'
        ? { pic: { contacts: { SALES: [{ name: 'YAML Sales', wa_number: NUMBER, priority: 1, active: true }] } } }
        : undefined)),
    } as never);
    expect(await withYaml.resolveChainByKey('SALES_DOORS')).toEqual([]);
    // The general desk still gets its YAML safety net.
    expect(await withYaml.resolveChainByKey('SALES')).toHaveLength(1);
  });
});
