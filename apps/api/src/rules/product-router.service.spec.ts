import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CategoryRouterService } from '../orchestrator/category-router.service';
import type { PicRegistryService } from '../pic/pic-registry.service';
import { ProductRouterService, type ProductGroup } from './product-router.service';
import type { RuleRegistryService } from './rule-registry.service';
import { buildRegistry } from './testing/rule-policy.harness';

const PIC_NUMBER = '+628000000001';

/** A desk staffed by the given number of people, cheapest priority first. */
const staff = (routingKey: string, count = 1) => Array.from({ length: count }, (_, index) => ({
  id: `${routingKey.toLowerCase()}-${index + 1}`,
  category: routingKey.split('_')[0] as 'SALES',
  routing_key: routingKey,
  name: `${routingKey} PIC ${index + 1}`,
  wa_number: `${PIC_NUMBER}${index}`,
  priority: 10 * (index + 1),
  active: true,
  source: 'database' as const,
}));

/**
 * A registry where only the named desks are staffed. Everything else is empty, which is how an
 * unstaffed product desk is expressed.
 */
const registryWith = (desks: Record<string, number>) => {
  const chainFor = (key: string) => (desks[key] ? staff(key, desks[key]) : []);
  return {
    resolveChainByKey: vi.fn(async (key: string) => chainFor(key)),
    resolveByKey: vi.fn(async (key: string) => chainFor(key)[0] ?? null),
    resolve: vi.fn(async (key: string) => chainFor(key)[0] ?? null),
  };
};

describe('product-based Sales routing', () => {
  let rules: RuleRegistryService;
  let products: ProductRouterService;

  beforeEach(async () => {
    rules = buildRegistry();
    await rules.reload(false);
    products = new ProductRouterService(rules);
  });

  const route = (desks: Record<string, number>) => {
    const pic = registryWith(desks);
    return { pic, router: new CategoryRouterService(pic as unknown as PicRegistryService, rules, products) };
  };

  // --- the bootstrap policy -----------------------------------------------------------------

  describe('bootstrap policy', () => {
    it('ships the eleven product groups, all active and all pointing inside Sales', () => {
      const groups = products.activeGroups();
      expect(groups.map((group) => group.code)).toEqual([
        'WOOD_FURNITURE', 'NATURAL_FIBER_FURNITURE', 'OUTDOOR_METAL_FURNITURE', 'SCHOOL_FURNITURE',
        'SOFA_UPHOLSTERY', 'PLYWOOD_LVL', 'MILLWORK', 'DOORS', 'TRUCK_TRAILER_FLOORING', 'INTERIOR_FLOORING',
        'BALSA_BLOCK',
      ]);
      for (const group of groups) {
        expect(group.routing_key).toMatch(/^SALES_[A-Z0-9_]+$/);
        expect(group.label.length).toBeGreaterThan(0);
        expect(group.retrieval_terms.length).toBeGreaterThan(0);
      }
    });

    it('narrows SALES only, and falls back to the general Sales desk', () => {
      expect(products.generalKey()).toBe('SALES');
      expect(products.minimumConfidence()).toBe('medium');
      expect(products.enabled()).toBe(true);
    });
  });

  // --- the happy path -----------------------------------------------------------------------

  describe('a recognised product', () => {
    it('routes SALES + DOORS to the Doors desk', async () => {
      const { router } = route({ SALES_DOORS: 1, SALES: 1 });
      const result = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });

      expect(result.routing_key).toBe('SALES_DOORS');
      expect(result.product_group?.code).toBe('DOORS');
      expect(result.product_fallback_reason).toBeNull();
      expect(result.pic?.routing_key).toBe('SALES_DOORS');
    });

    it.each(['high', 'medium'] as const)('accepts %s confidence, which clears the configured floor', async (confidence) => {
      const { router } = route({ SALES_MILLWORK: 1, SALES: 1 });
      const result = await router.route('SALES', { product_category: 'MILLWORK', product_confidence: confidence });
      expect(result.routing_key).toBe('SALES_MILLWORK');
    });

    it('keeps the whole SALES action matrix while narrowing the desk', async () => {
      const { router } = route({ SALES_WOOD_FURNITURE: 1, SALES: 1 });
      const result = await router.route('SALES', { product_category: 'WOOD_FURNITURE', product_confidence: 'high' });
      // Product routing changes WHO receives it, never WHAT happens to it.
      expect(result).toMatchObject({ auto_reply: true, include_pic_contact: true, forward: true, special_action: null });
    });

    it('asks the registry for the product desk and nothing else', async () => {
      const { pic, router } = route({ SALES_PLYWOOD_LVL: 1, SALES: 1 });
      await router.route('SALES', { product_category: 'PLYWOOD_LVL', product_confidence: 'high' });
      expect(pic.resolveByKey.mock.calls.map(([key]) => key)).toEqual(['SALES_PLYWOOD_LVL']);
    });
  });

  // --- every road back to the general desk ---------------------------------------------------

  describe('falls back to the general Sales desk', () => {
    const generalOnly = { SALES: 1 };

    it('when no product was detected', async () => {
      const { router } = route(generalOnly);
      const result = await router.route('SALES', { product_category: null, product_confidence: 'unknown' });
      expect(result).toMatchObject({ routing_key: 'SALES', product_fallback_reason: 'no_product_detected' });
      expect(result.pic).not.toBeNull();
    });

    it('when confidence is below the configured minimum', async () => {
      const { router } = route({ SALES_DOORS: 1, ...generalOnly });
      const result = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'low' });
      expect(result).toMatchObject({ routing_key: 'SALES', product_fallback_reason: 'confidence_below_minimum' });
    });

    it('when confidence is unknown even though a code came back', async () => {
      const { router } = route({ SALES_DOORS: 1, ...generalOnly });
      const result = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'unknown' });
      expect(result.product_fallback_reason).toBe('confidence_below_minimum');
    });

    it('when the code is not in the published policy', async () => {
      const { router } = route(generalOnly);
      const result = await router.route('SALES', { product_category: 'SPACESHIPS', product_confidence: 'high' });
      expect(result).toMatchObject({ routing_key: 'SALES', product_fallback_reason: 'unmapped_product' });
    });

    it('when the group has been archived', async () => {
      await publishGroups(rules, products, (groups) => groups.map((group) => (group.code === 'DOORS' ? { ...group, active: false } : group)));
      const { router } = route({ SALES_DOORS: 1, ...generalOnly });
      const result = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });
      expect(result).toMatchObject({ routing_key: 'SALES', product_fallback_reason: 'group_inactive' });
    });

    it('when the product desk exists in policy but has nobody on it', async () => {
      // The Doors desk is mapped and active, but no PIC staffs it.
      const { pic, router } = route(generalOnly);
      const result = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });

      expect(result).toMatchObject({ routing_key: 'SALES', product_fallback_reason: 'no_active_pic_in_group' });
      expect(result.pic?.routing_key).toBe('SALES');
      // It tried the product desk first, then the general one — in that order.
      expect(pic.resolveByKey.mock.calls.map(([key]) => key)).toEqual(['SALES_DOORS', 'SALES']);
      // The group is still reported, so the fallback is explainable rather than silent.
      expect(result.product_group?.code).toBe('DOORS');
    });

    it('when product routing is switched off entirely', async () => {
      await publishPolicy(rules, (policy) => ({ ...policy, enabled: false }));
      const { router } = route({ SALES_DOORS: 1, ...generalOnly });
      const result = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });
      expect(result).toMatchObject({ routing_key: 'SALES', product_fallback_reason: 'product_routing_disabled' });
    });

    it('and never leaves the message without a destination when the general desk is staffed', async () => {
      const { router } = route(generalOnly);
      for (const signal of [
        { product_category: null, product_confidence: 'unknown' as const },
        { product_category: 'DOORS', product_confidence: 'low' as const },
        { product_category: 'NOPE', product_confidence: 'high' as const },
        { product_category: 'DOORS', product_confidence: 'high' as const },
      ]) {
        const result = await router.route('SALES', signal);
        expect(result.forward).toBe(true);
        expect(result.pic).not.toBeNull();
      }
    });
  });

  // --- non-SALES is untouched ----------------------------------------------------------------

  describe('non-SALES categories', () => {
    it.each(['HR', 'SUPPLIER', 'JOB', 'EXIM', 'OTHERS'] as const)('%s ignores a product signal entirely', async (category) => {
      const { pic, router } = route({ HR: 1, SUPPLIER: 1, JOB: 1, EXIM: 1, OTHERS: 1, SALES_DOORS: 1 });
      // A product code that would have routed a SALES message to the Doors desk.
      const result = await router.route(category, { product_category: 'DOORS', product_confidence: 'high' });

      expect(result.routing_key).toBe(category);
      expect(result.product_group).toBeNull();
      expect(result.product_fallback_reason).toBe('not_sales');
      expect(pic.resolveChainByKey.mock.calls.every(([key]) => key === category)).toBe(true);
    });

    it('resolves the product router to the category key without consulting the groups', () => {
      expect(products.resolve({ category: 'EXIM', product_category: 'DOORS', product_confidence: 'high' }))
        .toEqual({ routing_key: 'EXIM', group: null, fallback_reason: 'not_sales' });
    });
  });

  // --- sequential, never broadcast ------------------------------------------------------------

  describe('several PICs on one product desk', () => {
    it('returns the cheapest priority and only that one', async () => {
      const { router } = route({ SALES_SOFA_UPHOLSTERY: 3, SALES: 1 });
      const result = await router.route('SALES', { product_category: 'SOFA_UPHOLSTERY', product_confidence: 'high' });

      expect(result.pic?.name).toBe('SALES_SOFA_UPHOLSTERY PIC 1');
      expect(result.pic?.priority).toBe(10);
      // One destination. The plan carries a single PIC, not a list.
      expect(Array.isArray(result.pic)).toBe(false);
    });

    it('keeps the rest of the desk as a priority chain, in order', async () => {
      const { pic } = route({ SALES_SOFA_UPHOLSTERY: 3 });
      const chain = await pic.resolveChainByKey('SALES_SOFA_UPHOLSTERY');
      expect(chain.map((entry) => entry.priority)).toEqual([10, 20, 30]);
    });

    it('falls to the next priority only when the first is absent, never both at once', async () => {
      const desks = { SALES_DOORS: 2 };
      const chain = await registryWith(desks).resolveChainByKey('SALES_DOORS');
      const destination = chain[0];
      expect(destination?.name).toBe('SALES_DOORS PIC 1');
      expect(chain).toHaveLength(2);
    });
  });

  // --- the resolver in isolation ---------------------------------------------------------------

  describe('ProductRouterService.resolve', () => {
    it('never returns a routing key outside Sales', () => {
      for (const code of [...products.activeGroups().map((group) => group.code), 'UNKNOWN', null]) {
        const resolution = products.resolve({ category: 'SALES', product_category: code, product_confidence: 'high' });
        expect(resolution.routing_key === 'SALES' || resolution.routing_key.startsWith('SALES_')).toBe(true);
      }
    });

    it('reports a reason on every path that did not use a product desk', () => {
      const used = products.resolve({ category: 'SALES', product_category: 'DOORS', product_confidence: 'high' });
      expect(used.fallback_reason).toBeNull();
      const notUsed = products.resolve({ category: 'SALES', product_category: 'DOORS', product_confidence: 'low' });
      expect(notUsed.fallback_reason).not.toBeNull();
    });
  });
});

// --- helpers ----------------------------------------------------------------------------------

type PolicyShape = { enabled: boolean; minimum_confidence: 'high' | 'medium'; groups: ProductGroup[]; applies_to_category: string; default_routing_key: string };

/** Rewrites the in-memory policy the way a publish would, without needing the whole editor. */
async function publishPolicy(rules: RuleRegistryService, mutate: (policy: PolicyShape) => PolicyShape) {
  const registry = rules as unknown as { policies: Map<string, unknown> };
  const document = structuredClone(registry.policies.get('PRODUCT_ROUTING')) as { product_routing: PolicyShape };
  document.product_routing = mutate(document.product_routing);
  registry.policies.set('PRODUCT_ROUTING', document);
}

async function publishGroups(rules: RuleRegistryService, _products: ProductRouterService, mutate: (groups: ProductGroup[]) => ProductGroup[]) {
  await publishPolicy(rules, (policy) => ({ ...policy, groups: mutate(policy.groups) }));
}
