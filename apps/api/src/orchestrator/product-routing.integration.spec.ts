import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PicRegistryService } from '../pic/pic-registry.service';
import { ProductRouterService } from '../rules/product-router.service';
import type { RuleRegistryService } from '../rules/rule-registry.service';
import { buildRegistry } from '../rules/testing/rule-policy.harness';
import { CategoryRouterService } from './category-router.service';

/**
 * The whole routing chain with only the database driver replaced.
 *
 * The other product-routing spec stubs PicRegistryService outright, which proves the router's
 * decision but not the lookup underneath it. Here the real PicRegistryService runs against rows
 * shaped exactly as `pic_contacts` returns them, so the SQL's own filtering — active rows of one
 * routing_key, cheapest priority first — is part of what is being tested. That is what makes
 * "the Doors desk is empty, so it falls back" a claim about the system rather than about a mock.
 */
describe('product routing, end to end through the real PIC registry', () => {
  let rules: RuleRegistryService;

  beforeEach(async () => {
    rules = buildRegistry();
    await rules.reload(false);
  });

  /** A `pic_contacts` row, as the SELECT returns it. */
  const contact = (patch: Record<string, unknown>) => ({
    id: 'row-1', category: 'SALES', routing_key: 'SALES', name: 'PIC',
    wa_number: '+628000000001', priority: 100, active: true, ...patch,
  });

  /**
   * A database that applies the same WHERE the real query does, so an inactive row or a row on
   * another desk is filtered here exactly as Postgres would filter it.
   */
  const databaseWith = (rows: Array<Record<string, unknown>>) => {
    const asked: string[] = [];
    return {
      asked,
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        const key = String(values[0]);
        asked.push(key);
        if (!sql.includes('WHERE routing_key = $1 AND active')) return { rows: [], rowCount: 0 };
        const matched = rows
          .filter((row) => row.routing_key === key && row.active)
          .sort((left, right) => Number(left.priority) - Number(right.priority));
        return { rows: matched, rowCount: matched.length };
      }),
    };
  };

  const routerOver = (rows: Array<Record<string, unknown>>) => {
    const database = databaseWith(rows);
    const registry = new PicRegistryService(database as never, rules as never);
    return { database, router: new CategoryRouterService(registry, rules, new ProductRouterService(rules)) };
  };

  const DOORS_PRIMARY = contact({ id: 'doors-1', routing_key: 'SALES_DOORS', name: 'Pintu Utama', wa_number: '+628000000010', priority: 10 });
  const DOORS_BACKUP = contact({ id: 'doors-2', routing_key: 'SALES_DOORS', name: 'Pintu Cadangan', wa_number: '+628000000011', priority: 20 });
  const GENERAL = contact({ id: 'sales-1', routing_key: 'SALES', name: 'Sales Umum', wa_number: '+628000000001', priority: 50 });

  it('sends a confident DOORS enquiry to the first-priority Doors PIC', async () => {
    const { router } = routerOver([DOORS_PRIMARY, DOORS_BACKUP, GENERAL]);
    const route = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });

    expect(route.routing_key).toBe('SALES_DOORS');
    expect(route.pic).toMatchObject({ id: 'doors-1', name: 'Pintu Utama', priority: 10 });
    expect(route.product_fallback_reason).toBeNull();
    // One destination. The plan carries a single PIC, never the whole desk.
    expect(route.pic?.wa_number).toBe('+628000000010');
  });

  it('uses the backup when the primary is deactivated, still without touching General Sales', async () => {
    const { router } = routerOver([{ ...DOORS_PRIMARY, active: false }, DOORS_BACKUP, GENERAL]);
    const route = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });

    expect(route.routing_key).toBe('SALES_DOORS');
    expect(route.pic).toMatchObject({ id: 'doors-2', name: 'Pintu Cadangan' });
    expect(route.product_fallback_reason).toBeNull();
  });

  it('falls back to General Sales when every Doors PIC is deactivated', async () => {
    const { database, router } = routerOver([
      { ...DOORS_PRIMARY, active: false }, { ...DOORS_BACKUP, active: false }, GENERAL,
    ]);
    const route = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });

    expect(route).toMatchObject({ routing_key: 'SALES', product_fallback_reason: 'no_active_pic_in_group' });
    expect(route.pic).toMatchObject({ id: 'sales-1', name: 'Sales Umum' });
    // It tried the product desk first, then the general one — in that order, and only those two.
    expect(database.asked).toEqual(['SALES_DOORS', 'SALES']);
    // The group is still named, so the fallback is explainable rather than silent.
    expect(route.product_group?.code).toBe('DOORS');
  });

  it('falls back to General Sales when the Doors desk was never staffed at all', async () => {
    const { router } = routerOver([GENERAL]);
    const route = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });
    expect(route).toMatchObject({ routing_key: 'SALES', product_fallback_reason: 'no_active_pic_in_group' });
    expect(route.pic?.name).toBe('Sales Umum');
  });

  it('falls back when the only Doors PIC still holds a placeholder number', async () => {
    const { router } = routerOver([{ ...DOORS_PRIMARY, wa_number: '+62XXXXXXXXXX' }, GENERAL]);
    const route = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });

    expect(route).toMatchObject({ routing_key: 'SALES', product_fallback_reason: 'no_active_pic_in_group' });
    // Placeholder protection survives the product path: it is never dialled.
    expect(route.pic?.wa_number).toBe('+628000000001');
  });

  it('still forwards even when the general desk is empty too — the message is never dropped', async () => {
    const { router } = routerOver([]);
    const route = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });

    expect(route.forward).toBe(true);
    expect(route.pic).toBeNull();
    expect(route.product_fallback_reason).toBe('no_active_pic_in_group');
  });

  it('never asks for a product desk on a non-SALES message', async () => {
    const { database, router } = routerOver([contact({ id: 'hr-1', category: 'HR', routing_key: 'HR', name: 'HR PIC' }), DOORS_PRIMARY]);
    const route = await router.route('HR', { product_category: 'DOORS', product_confidence: 'high' });

    expect(route).toMatchObject({ routing_key: 'HR', product_fallback_reason: 'not_sales' });
    expect(route.pic?.name).toBe('HR PIC');
    expect(database.asked).toEqual(['HR']);
  });

  it('leaves the locked SALES action matrix intact on every path', async () => {
    for (const rows of [[DOORS_PRIMARY, GENERAL], [GENERAL], []]) {
      const { router } = routerOver(rows);
      const route = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });
      expect(route).toMatchObject({ auto_reply: true, include_pic_contact: true, forward: true });
    }
  });

  it('appends the contact line from the PIC that was actually resolved', async () => {
    const routed = await routerOver([DOORS_PRIMARY, GENERAL]).router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });
    const fellBack = await routerOver([GENERAL]).router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });

    // The orchestrator builds the contact line from route.pic, so this is what the sender sees.
    expect(routed.pic?.name).toBe('Pintu Utama');
    expect(fellBack.pic?.name).toBe('Sales Umum');
  });
});
