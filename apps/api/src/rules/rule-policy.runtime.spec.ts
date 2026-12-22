import { beforeEach, describe, expect, it } from 'vitest';
import { ClassifierService } from '../classifier/classifier.service';
import { CategoryRouterService } from '../orchestrator/category-router.service';
import { SalesIntakeService } from '../intake/sales-intake.service';
import { PromptService } from '../prompt/prompt.service';
import type { LlmService } from '../llm/llm.service';
import type { ChatMessage } from '../llm/llm.types';
import type { PicRegistryService } from '../pic/pic-registry.service';
import { RulePolicyService } from './rule-policy.service';
import { RulePolicySimulatorService } from './rule-policy-simulator.service';
import { RuleSourceAdapterService } from './rule-source-adapter.service';
import { ProductRouterService } from './product-router.service';
import type { RuleRegistryService } from './rule-registry.service';
import type { RulePolicyStoreService } from './rule-policy-store.service';
import { ACTORS, InMemoryPolicyStore, buildRegistry } from './testing/rule-policy.harness';

/**
 * Does a published policy actually change what the bot does, and does it survive a restart?
 *
 * The consumers here are the real ones — CategoryRouterService, PromptService, ClassifierService
 * — reading through the real registry. A test that only asserted on the registry's own getters
 * would prove the storage worked and nothing about the pipeline.
 */
describe('published policy at runtime', () => {
  let store: InMemoryPolicyStore;
  let registry: RuleRegistryService;
  let service: RulePolicyService;

  const build = (target: RuleRegistryService) => new RulePolicyService(
    store as unknown as RulePolicyStoreService, target, new RuleSourceAdapterService(), new RulePolicySimulatorService(),
  );

  const router = (target: RuleRegistryService) => new CategoryRouterService(
    {
      resolveChainByKey: async (key: string) => [{ id: 'pic-1', category: 'SALES', routing_key: key, name: 'Budi', wa_number: '+628111000111', priority: 10, active: true, source: 'database' }],
      resolveByKey: async (key: string) => ({ id: 'pic-1', category: 'SALES', routing_key: key, name: 'Budi', wa_number: '+628111000111', priority: 10, active: true, source: 'database' }),
    } as unknown as PicRegistryService,
    target,
  );

  /** Publishes one edit and returns the version, leaving the runtime already reloaded. */
  const publish = async (patch: Parameters<RulePolicyService['saveDraft']>[2], note = '') => {
    const draft = await service.createDraft(ACTORS.editor, { note });
    await service.saveDraft(draft.version, ACTORS.editor, patch);
    await service.publish(draft.version, ACTORS.admin);
    return draft.version;
  };

  beforeEach(async () => {
    store = new InMemoryPolicyStore();
    registry = buildRegistry(store);
    await registry.reload(false);
    service = build(registry);
  });

  // --- YAML is the bootstrap default -------------------------------------------------------

  describe('with no published policy', () => {
    it('runs on rule/*.yaml and says so', () => {
      expect(registry.activePolicy()).toEqual({
        source: 'YAML', version: null, document_hash: null, published_at: null, published_by_email: null, degraded_reason: null,
      });
      expect(registry.list()).toHaveLength(6);
    });

    it('routes and words replies from the committed YAML', async () => {
      const route = await router(registry).route('SALES');
      expect(route).toMatchObject({ category: 'SALES', auto_reply: true, include_pic_contact: true, forward: true });
      expect(new PromptService(registry).templateReply('SALES', 'id')).toMatch(/tim Sales kami/);
      // Shipped on since 2026-10-21, matching every policy published since the pilot.
      expect(router(registry).othersAutoAck()).toBe(true);
    });

    it('still loads pic.yaml, which a published policy never carries', () => {
      expect(registry.getPolicy('PIC_REGISTRY')).toBeDefined();
      expect(registry.listSources().map((source) => source.source_file).sort())
        .toEqual(['categories.yaml', 'fallback.yaml', 'pic.yaml', 'product-routing.yaml', 'response-policy.yaml', 'routing.yaml', 'sales-intake.yaml']);
    });
  });

  // --- a published policy wins --------------------------------------------------------------

  describe('after publishing', () => {
    it('changes the approved wording the pipeline sends', async () => {
      const yamlWording = new PromptService(registry).templateReply('SALES', 'id');
      await publish({ response_policy: { categories: { SALES: { messages: { id: 'Terima kasih, tim kami segera menghubungi Anda.' } } } } });

      expect(new PromptService(registry).templateReply('SALES', 'id')).toBe('Terima kasih, tim kami segera menghubungi Anda.');
      expect(new PromptService(registry).templateReply('SALES', 'id')).not.toBe(yamlWording);
      // A language the editor did not touch keeps its approved wording.
      expect(new PromptService(registry).templateReply('SALES', 'en')).toMatch(/Sales team/);
    });

    it('changes which PIC category a message is forwarded to', async () => {
      await publish({ routing: { pic_category: { SUPPLIER: 'EXIM' } } });
      const resolved: string[] = [];
      const spy = new CategoryRouterService(
        {
          resolveChainByKey: async (key: string) => { resolved.push(key); return []; },
          resolveByKey: async (key: string) => { resolved.push(key); return null; },
        } as unknown as PicRegistryService,
        registry,
      );
      await spy.route('SUPPLIER');
      expect(resolved).toEqual(['EXIM']);
    });

    it('changes the PIC contact line the system appends', async () => {
      await publish({ response_policy: { pic_contact_line: { id: 'PIC Anda: {name} ({number})' } } });
      expect(new PromptService(registry).picContactLine('id', { name: 'Budi', wa_number: '+628111000111' }))
        .toBe('PIC Anda: Budi (+628111000111)');
    });

    it('switches the OTHERS acknowledgement on without a deploy, but only where a reply is allowed', async () => {
      const reply = (others_reason: 'out_of_scope' | 'spam') => ({ others_reason, confidence: 'high' as const, flags: [] });
      expect((await router(registry).route('OTHERS', undefined, reply('out_of_scope'))).auto_reply).toBe(true);

      await publish({ fallback: { others_auto_ack: true } });
      expect(router(registry).othersAutoAck()).toBe(true);
      expect((await router(registry).route('OTHERS', undefined, reply('out_of_scope'))).auto_reply).toBe(true);
      // The flag predates the six reasons. It must not become a second door into replying to
      // spam, which `others_replies` refuses to open.
      expect((await router(registry).route('OTHERS', undefined, reply('spam'))).auto_reply).toBe(false);
      expect((await router(registry).route('OTHERS')).auto_reply).toBe(false);
    });

    it('changes the questions a buyer is actually asked', async () => {
      // The whole point of putting sales-intake.yaml under versioning: the most customer-visible
      // text the assistant sends should be editable, previewable and reversible like the rest.
      const intake = () => new SalesIntakeService({} as never, registry);
      expect(intake().message('opening', 'id')).toContain('Terima kasih sudah menghubungi Integra Group');

      await publish({ sales_intake: { messages: { opening: { id: 'Halo, boleh kami tanya sebentar.' } }, limits: { max_ask_turns: 2 } } });

      expect(intake().message('opening', 'id')).toBe('Halo, boleh kami tanya sebentar.');
      expect(intake().limits().max_ask_turns).toBe(2);
    });

    it('lets a version published before the intake existed be edited anyway', async () => {
      // Such a draft carries no intake document; the save seeds it from the committed YAML
      // rather than accepting the edit and quietly changing nothing.
      const draft = await service.createDraft(ACTORS.editor);
      const stored = store.rows.find((row) => row.version === draft.version)!;
      delete (stored.snapshot as { sales_intake?: unknown }).sales_intake;

      const saved = await service.saveDraft(draft.version, ACTORS.editor, {
        sales_intake: { messages: { opening: { id: 'Halo, satu pertanyaan dulu ya.' } } },
      });
      expect(saved.editable.sales_intake!.messages.opening!.id).toBe('Halo, satu pertanyaan dulu ya.');
    });

    it('reaches the classifier prompt, so edited category wording actually changes classification', async () => {
      await publish({
        categories: {
          direction_policy: 'Penjual yang menawarkan barang ke Integra selalu SUPPLIER, tanpa kecuali.',
          definitions: {
            EXIM: {
              summary: 'Semua urusan ekspor, impor, dan bea cukai.',
              includes: ['Dokumen bea cukai', 'Booking kontainer'],
              excludes: [],
              examples: [{ text: 'Tolong kirim dokumen COO.', language: 'id', why: 'Permintaan dokumen ekspor.' }],
            },
          },
        },
      });

      let captured: ChatMessage[] = [];
      const llm = {
        structuredChat: async (messages: ChatMessage[]) => {
          captured = messages;
          return { content: { category: 'EXIM', language: 'id', confidence: 'high', has_cv: false, needs_manual_review: false, summary: 'ok' } };
        },
      } as unknown as LlmService;

      await new ClassifierService(llm, registry).classifyMessage({ message: 'Tolong kirim dokumen COO.', knowledge_context: '' });
      const systemPrompt = captured[0]!.content;
      expect(systemPrompt).toContain('Penjual yang menawarkan barang ke Integra selalu SUPPLIER, tanpa kecuali.');
      expect(systemPrompt).toContain('EXIM: Semua urusan ekspor, impor, dan bea cukai.');
      // The categories that were not edited keep the wording they had.
      expect(systemPrompt).toContain('SALES: Customer buying from Integra');
    });

    it('leaves the PIC registry on pic.yaml, since PIC is edited under Settings', async () => {
      await publish({ response_policy: { limits: { max_sentences: 2 } } });
      expect(registry.getPolicy<{ pic: { contacts: Record<string, unknown[]> } }>('PIC_REGISTRY')?.pic.contacts.SALES).toHaveLength(2);
      expect(registry.activePolicy().source).toBe('DATABASE');
    });

    it('keeps the locked action matrix even though routing now comes from the database', async () => {
      await publish({ routing: { pic_category: { SALES: 'OTHERS' } } });
      for (const category of ['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM'] as const) {
        expect(await router(registry).route(category)).toMatchObject({ auto_reply: true, include_pic_contact: true, forward: true });
      }
      expect(await router(registry).route('OTHERS')).toMatchObject({ auto_reply: false, include_pic_contact: false, forward: true });
    });
  });

  // --- restart -------------------------------------------------------------------------------

  describe('across a restart', () => {
    it('a fresh process picks the published policy up from the database, not from YAML', async () => {
      await publish({
        response_policy: { categories: { HR: { messages: { id: 'Pesan Anda diteruskan ke tim HR kami.' } } } },
        routing: { pic_category: { HR: 'OTHERS' } },
        fallback: { others_auto_ack: true },
      }, 'perubahan HR');

      // A brand-new registry with no memory of the publish — this is the restart.
      const restarted = buildRegistry(store);
      await restarted.reload(false);

      expect(restarted.activePolicy()).toMatchObject({ source: 'DATABASE', version: 1, published_by_email: 'admin@integra.test' });
      expect(new PromptService(restarted).templateReply('HR', 'id')).toBe('Pesan Anda diteruskan ke tim HR kami.');
      expect(restarted.policySnapshot()!.routing.routing.rules.find((rule) => rule.category === 'HR')!.forward.pic_category).toBe('OTHERS');
      expect(router(restarted).othersAutoAck()).toBe(true);
    });

    it('a fresh process with nothing published falls back to YAML', async () => {
      const restarted = buildRegistry(store);
      await restarted.reload(false);
      expect(restarted.activePolicy().source).toBe('YAML');
      expect(new PromptService(restarted).templateReply('SALES', 'id')).toMatch(/tim Sales kami/);
    });

    it('a fresh process after a rollback picks up the rolled-back-to wording', async () => {
      const good = await publish({ response_policy: { categories: { SALES: { messages: { id: 'Versi yang benar.' } } } } });
      await publish({ response_policy: { categories: { SALES: { messages: { id: 'Versi yang salah.' } } } } });
      await build(registry).rollback(good, ACTORS.admin);

      const restarted = buildRegistry(store);
      await restarted.reload(false);
      expect(new PromptService(restarted).templateReply('SALES', 'id')).toBe('Versi yang benar.');
      expect(restarted.activePolicy().version).toBe(3);
    });

    it('a published row that no longer validates degrades to YAML instead of starting with no rules', async () => {
      await publish({ response_policy: { categories: { SALES: { messages: { id: 'Sudah tayang.' } } } } });
      // Something reached the row that was not the API: a migration, a restore, a manual UPDATE.
      store.rows[0]!.snapshot.routing.routing.rules.find((rule) => rule.category === 'JOB')!.auto_reply = false;

      const restarted = buildRegistry(store);
      await restarted.reload(false);

      expect(restarted.activePolicy().source).toBe('YAML');
      expect(restarted.activePolicy().degraded_reason).toMatch(/published policy v1 is invalid/);
      expect(restarted.activePolicy().degraded_reason).toMatch(/JOB does not auto-reply, so it cannot include a PIC contact/);
      // The pipeline keeps working on the committed defaults rather than stopping.
      expect(restarted.list()).toHaveLength(6);
      expect(new PromptService(restarted).templateReply('SALES', 'id')).toMatch(/tim Sales kami/);
      expect((await router(restarted).route('JOB'))).toMatchObject({ include_pic_contact: true, forward: true });
    });

    it('a database that cannot be reached degrades to YAML rather than taking the API down', async () => {
      const unreachable = {
        findPublishedOrNull: async () => null,
        findPublished: async () => { throw new Error('ECONNREFUSED'); },
      };
      const offline = buildRegistry(unreachable as never);
      await expect(offline.reload(false)).resolves.toMatchObject({ rule_count: 6 });
      expect(offline.activePolicy().source).toBe('YAML');
    });
  });

  // --- product routing across publish, restart and rollback -------------------------------------

  describe('product routing', () => {
    /** A registry where only the named desks are staffed. */
    const desks = (staffed: string[]) => {
      const seen: string[] = [];
      const chain = (key: string) => (staffed.includes(key)
        ? [{ id: `${key}-1`, category: 'SALES' as const, routing_key: key, name: `${key} PIC`, wa_number: '+628111000111', priority: 10, active: true, source: 'database' as const }]
        : []);
      const registryStub = {
        resolveChainByKey: async (key: string) => { seen.push(key); return chain(key); },
        resolveByKey: async (key: string) => { seen.push(key); return chain(key)[0] ?? null; },
      };
      return { seen, stub: registryStub as unknown as PicRegistryService };
    };

    const salesRouter = (target: RuleRegistryService, staffed: string[]) => {
      const { seen, stub } = desks(staffed);
      return { seen, router: new CategoryRouterService(stub, target, new ProductRouterService(target)) };
    };

    /** The editable form value for the ten bootstrap groups, ready to be patched. */
    const currentGroups = (target: RuleRegistryService) =>
      new ProductRouterService(target).allGroups().map((group) => ({ ...group, examples: [...group.examples], retrieval_terms: [...group.retrieval_terms] }));

    it('routes to a product desk straight from the YAML bootstrap', async () => {
      const { router } = salesRouter(registry, ['SALES_DOORS', 'SALES']);
      const result = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });
      expect(result.routing_key).toBe('SALES_DOORS');
    });

    it('a published change to the mapping takes effect immediately', async () => {
      const groups = currentGroups(registry).map((group) =>
        (group.code === 'DOORS' ? { ...group, routing_key: 'SALES_MILLWORK' } : group));
      await publish({ product_routing: { groups } }, 'pindahkan pintu ke millwork');

      const { router } = salesRouter(registry, ['SALES_MILLWORK', 'SALES']);
      const result = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });
      expect(result.routing_key).toBe('SALES_MILLWORK');
      expect(result.product_fallback_reason).toBeNull();
    });

    it('a published archive sends that product back to the general desk', async () => {
      const groups = currentGroups(registry).map((group) => (group.code === 'DOORS' ? { ...group, active: false } : group));
      await publish({ product_routing: { groups } });

      const { router } = salesRouter(registry, ['SALES_DOORS', 'SALES']);
      const result = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });
      expect(result).toMatchObject({ routing_key: 'SALES', product_fallback_reason: 'group_inactive' });
    });

    it('a published confidence floor of high stops trusting medium', async () => {
      await publish({ product_routing: { minimum_confidence: 'high' } });
      const { router } = salesRouter(registry, ['SALES_DOORS', 'SALES']);

      expect((await router.route('SALES', { product_category: 'DOORS', product_confidence: 'medium' })).product_fallback_reason)
        .toBe('confidence_below_minimum');
      expect((await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' })).routing_key)
        .toBe('SALES_DOORS');
    });

    it('a published new group routes messages that no group used to match', async () => {
      const groups = [...currentGroups(registry), {
        code: 'RATTAN_LAMPS', label: 'Lampu Rotan', description: 'Lampu gantung rotan.',
        examples: ['Lampu gantung rotan untuk restoran'], retrieval_terms: ['lampu rotan'],
        routing_key: 'SALES_RATTAN_LAMPS', active: true,
      }];
      await publish({ product_routing: { groups } });

      const { router } = salesRouter(registry, ['SALES_RATTAN_LAMPS', 'SALES']);
      const result = await router.route('SALES', { product_category: 'RATTAN_LAMPS', product_confidence: 'high' });
      expect(result.routing_key).toBe('SALES_RATTAN_LAMPS');
      expect(result.product_group?.label).toBe('Lampu Rotan');
    });

    it('survives a restart: a fresh process reads the published mapping from the database', async () => {
      const groups = currentGroups(registry).map((group) =>
        (group.code === 'DOORS' ? { ...group, routing_key: 'SALES_MILLWORK', label: 'Pintu (dialihkan)' } : group));
      await publish({ product_routing: { groups, minimum_confidence: 'high' } }, 'perubahan produk');

      const restarted = buildRegistry(store);
      await restarted.reload(false);

      const products = new ProductRouterService(restarted);
      expect(products.minimumConfidence()).toBe('high');
      expect(products.allGroups().find((group) => group.code === 'DOORS')?.routing_key).toBe('SALES_MILLWORK');

      const { router } = salesRouter(restarted, ['SALES_MILLWORK', 'SALES']);
      expect((await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' })).routing_key).toBe('SALES_MILLWORK');
    });

    it('a rollback restores the previous product mapping', async () => {
      const original = currentGroups(registry).find((group) => group.code === 'DOORS')!.routing_key;
      const good = await publish({ product_routing: { minimum_confidence: 'medium' } }, 'baseline');

      const moved = currentGroups(registry).map((group) => (group.code === 'DOORS' ? { ...group, routing_key: 'SALES_MILLWORK' } : group));
      await publish({ product_routing: { groups: moved } }, 'salah pindah');
      expect(new ProductRouterService(registry).allGroups().find((group) => group.code === 'DOORS')?.routing_key).toBe('SALES_MILLWORK');

      await build(registry).rollback(good, ACTORS.admin, 'balikkan pemetaan produk');

      expect(new ProductRouterService(registry).allGroups().find((group) => group.code === 'DOORS')?.routing_key).toBe(original);
      const { router } = salesRouter(registry, ['SALES_DOORS', 'SALES']);
      expect((await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' })).routing_key).toBe('SALES_DOORS');
    });

    it('YAML remains the fallback: a fresh process with nothing published uses the committed groups', async () => {
      const restarted = buildRegistry(store);
      await restarted.reload(false);
      expect(new ProductRouterService(restarted).activeGroups()).toHaveLength(11);
      expect(restarted.activePolicy().source).toBe('YAML');
    });

    /**
     * The migration adds a fifth document, so every already-published version has a null for it.
     * Those versions must keep working rather than degrading the whole policy to YAML.
     */
    it('a version published before product routing existed is hydrated from YAML, not rejected', async () => {
      await publish({ response_policy: { categories: { SALES: { messages: { id: 'Sebelum rute produk.' } } } } });
      // Simulates the row as migration 008 leaves it: everything else intact, product_routing null.
      (store.rows.find((row) => row.status === 'PUBLISHED')!.snapshot as { product_routing: unknown }).product_routing = null;

      const restarted = buildRegistry(store);
      await restarted.reload(false);

      expect(restarted.activePolicy()).toMatchObject({ source: 'DATABASE', degraded_reason: null });
      expect(new PromptService(restarted).templateReply('SALES', 'id')).toBe('Sebelum rute produk.');
      // …and the product groups come from the committed YAML.
      expect(new ProductRouterService(restarted).activeGroups()).toHaveLength(11);
    });

    it('an unstaffed product desk falls back at runtime, and says which desk it tried', async () => {
      const { seen, router } = salesRouter(registry, ['SALES']);
      const result = await router.route('SALES', { product_category: 'DOORS', product_confidence: 'high' });

      expect(result).toMatchObject({ routing_key: 'SALES', product_fallback_reason: 'no_active_pic_in_group' });
      expect(result.pic?.routing_key).toBe('SALES');
      expect(seen).toEqual(['SALES_DOORS', 'SALES']);
    });
  });

  // --- compiled executable rules --------------------------------------------------------------

  it('recompiles the executable rules from the published routing document', async () => {
    await publish({ routing: { pic_category: { JOB: 'HR' } } });
    const rule = registry.find('category-job')!;
    expect(rule.actions.find((action) => action.type === 'SET_PIC')!.payload)
      .toEqual({ pic_category: 'HR', include_pic_contact: true });
    expect(rule.version).toBe('db.1');
    expect(registry.listSources().find((source) => source.kind === 'EXECUTABLE')!.rule_version).toBe('db.1');
  });
});
