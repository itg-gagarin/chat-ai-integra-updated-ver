import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MESSAGE_CATEGORIES } from '@integra/shared';
import { ClassifierService } from '../classifier/classifier.service';
import { CategoryRouterService } from '../orchestrator/category-router.service';
import { categoryOfRoutingKey } from '../pic/pic-registry.service';
import { PromptService } from '../prompt/prompt.service';
import { CategoryCatalogService, reportedCategories } from './category-catalog.service';
import { activeCategoryCodes, policyCategories } from './category-list';
import { EditablePolicySchema, type EditablePolicyPatch } from './rule-policy.editable';
import { RulePolicyService } from './rule-policy.service';
import type { RuleRegistryService } from './rule-registry.service';
import { RuleSourceAdapterService } from './rule-source-adapter.service';
import { ACTORS, InMemoryPolicyStore, buildRegistry } from './testing/rule-policy.harness';

/** Categories as data (docs/PHASE-2-PLAN.md item 2): added, switched and archived with no release. */
const AUDIT = {
  label: 'Internal audit',
  summary: 'Questions for the internal audit team.',
  includes: ['a question about an audit schedule'],
  excludes: [],
  examples: [{ text: 'Kapan audit gudang berikutnya?', language: 'id' as const, why: 'asks about an audit' }],
};
const patch = (input: unknown): EditablePolicyPatch => EditablePolicySchema.parse(input);
const adding = (extra: object = {}) => patch({ categories: { definitions: { INTERNAL_AUDIT: AUDIT } }, ...extra });

describe('editable categories', () => {
  let store: InMemoryPolicyStore;
  let registry: RuleRegistryService;
  let service: RulePolicyService;

  beforeEach(async () => {
    store = new InMemoryPolicyStore();
    registry = buildRegistry(store);
    await registry.reload(true);
    service = new RulePolicyService(store as never, registry, new RuleSourceAdapterService(), {} as never);
  });

  const draftWith = async (...patches: EditablePolicyPatch[]) => {
    const { version } = await service.createDraft(ACTORS.editor);
    for (const entry of patches) await service.saveDraft(version, ACTORS.editor, entry);
    return version;
  };
  const publish = async (...patches: EditablePolicyPatch[]) => service.publish(await draftWith(...patches), ACTORS.admin);
  const refusal = async (entry: EditablePolicyPatch): Promise<string> => {
    const version = (await store.latestDraft())?.version ?? (await service.createDraft(ACTORS.editor)).version;
    const error = await service.saveDraft(version, ACTORS.editor, entry).then(() => null, (reason) => reason);
    if (!error) throw new Error('expected the save to be refused');
    return JSON.stringify(error.getResponse());
  };
  const router = () => new CategoryRouterService({
    resolveChainByKey: vi.fn(async (key: string) => [{ id: `pic-${key}`, name: key, wa_number: '+628120000000' }]),
    resolveByKey: vi.fn(async (key: string) => ({ id: `pic-${key}`, name: key, wa_number: '+628120000000' })),
  } as never, registry);

  describe('confidential and Resolved (items 8 and 14)', () => {
    const closed = (confidential: boolean) => patch({ routing: { behaviour: { INTERNAL_AUDIT: { confidential, resolvable: true } } } });
    const flags = async () => (await store.categories()).find((entry) => entry.code === 'INTERNAL_AUDIT');

    it('copies the switches to the database at publish, not while drafting', async () => {
      const version = await draftWith(adding(), closed(true));
      expect(await flags()).toMatchObject({ confidential: false });
      await service.publish(version, ACTORS.admin);
      expect(await flags()).toMatchObject({ confidential: true, resolvable: true });
    });

    it('stays confidential through a rollback to a version from before the switch, and opens when published off', async () => {
      await publish(adding());
      const before = registry.activePolicy().version!;
      await publish(closed(true));
      await service.rollback(before, ACTORS.admin);
      expect(await flags()).toMatchObject({ confidential: true, resolvable: false });
      await publish(closed(false));
      expect(await flags()).toMatchObject({ confidential: false });
    });

    it('refuses it for OTHERS, and for a category sent to another team', async () => {
      expect(await refusal(patch({ routing: { behaviour: { OTHERS: { confidential: true } } } }))).toContain('OTHERS cannot be confidential');
      expect(await refusal(patch({ routing: { behaviour: { EXIM: { confidential: true } }, pic_category: { EXIM: 'SALES' } } }))).toContain('must be sent to its own team');
    });
  });

  describe('a checklist (item 15)', () => {
    const words = (id: string) => ({ id, en: id, zh: id });
    const list = (extra: object = {}) => ({
      enabled: true, fields: [{ key: 'period', label: 'Periode', questions: words('Periode berapa?') }],
      messages: { opening: words('Halo.'), follow_up: words('Baik.'), handover: words('Terima kasih.'), handover_early: words('Kami teruskan.') }, ...extra,
    });
    const checklist = (extra: object = {}, behaviour: object = { auto_reply: true }) => patch({
      routing: { behaviour: { INTERNAL_AUDIT: behaviour } }, sales_intake: { checklists: { INTERNAL_AUDIT: list(extra) } },
    });

    it('is saved with the category, and leaves again with it', async () => {
      const version = await draftWith(adding(), checklist());
      expect((await service.getVersion(version)).editable.sales_intake!.checklists.INTERNAL_AUDIT).toMatchObject({ enabled: true });
      await service.saveDraft(version, ACTORS.editor, patch({ categories: { remove: ['INTERNAL_AUDIT'] } }));
      expect((await service.getVersion(version)).editable.sales_intake!.checklists).toEqual({});
    });

    it('is refused without questions, without an auto-reply, and for SALES', async () => {
      await draftWith(adding());
      // Turned down with the request itself, before anything is saved.
      expect(() => checklist({ fields: [] })).toThrow('add at least one question');
      expect(await refusal(checklist({}, { auto_reply: false }))).toContain('must both be on');
      expect(await refusal(patch({ sales_intake: { checklists: { SALES: list() } } }))).toContain('SALES cannot have');
    });
  });

  describe('adding one', () => {
    it('gives it routing and a reply in every language, silent and forwarding to its own team', async () => {
      const version = await draftWith(adding());
      const { editable, validation } = await service.getVersion(version);
      expect(validation).toEqual({ valid: true, issues: [] });
      expect(Object.keys(editable.categories.definitions)).toEqual(['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM', 'INTERNAL_AUDIT', 'OTHERS']);
      expect(editable.routing.behaviour.INTERNAL_AUDIT).toEqual({ auto_reply: false, include_pic_contact: false, forward: true, reply_mode: 'ai', confidential: false, resolvable: false });
      expect(editable.routing.pic_category.INTERNAL_AUDIT).toBe('INTERNAL_AUDIT');
      expect(Object.values(editable.response_policy.categories.INTERNAL_AUDIT!.messages).every(Boolean)).toBe(true);
    });

    it('is known to Settings while drafted, and to the classifier only once published', async () => {
      const catalog = new CategoryCatalogService(registry, store as never);
      const version = await draftWith(adding());
      expect((await catalog.list()).at(-1)).toEqual({ code: 'INTERNAL_AUDIT', label: 'Internal audit', active: true, status: 'draft' });
      expect(catalog.activeCodes()).toEqual([...MESSAGE_CATEGORIES]);

      await service.publish(version, ACTORS.admin);
      expect(catalog.activeCodes()).toContain('INTERNAL_AUDIT');
      expect((await catalog.list()).find((entry) => entry.code === 'INTERNAL_AUDIT')?.status).toBe('live');
    });

    it('is routed to its own team, and the switches decide the rest', async () => {
      await publish(adding());
      expect(await router().route('INTERNAL_AUDIT')).toMatchObject({ auto_reply: false, forward: true, routing_key: 'INTERNAL_AUDIT', pic: { id: 'pic-INTERNAL_AUDIT' } });

      await publish(patch({ routing: { behaviour: { INTERNAL_AUDIT: { auto_reply: true, include_pic_contact: true, reply_mode: 'exact' } } } }));
      expect(await router().route('INTERNAL_AUDIT')).toMatchObject({ auto_reply: true, include_pic_contact: true, reply_mode: 'exact' });
      expect(new PromptService(registry).templateReply('INTERNAL_AUDIT', 'zh')).toMatch(/Integra/);
    });

    it('survives a restart', async () => {
      await publish(adding());
      const restarted = buildRegistry(store);
      await restarted.reload(true);
      expect(activeCategoryCodes(restarted.getPolicy('CATEGORY_POLICY'))).toContain('INTERNAL_AUDIT');
    });

    it.each([
      ['JOB_FAIR', /JOB_FAIR and JOB would share teams/],
      ['GENERAL', /GENERAL is a reserved word/],
    ])('refuses the code %s', async (code, message) => {
      expect(await refusal(patch({ categories: { definitions: { [code]: AUDIT } } }))).toMatch(message);
    });

    it('refuses one without a name or an example', async () => {
      expect(await refusal(patch({ categories: { definitions: { INTERNAL_AUDIT: { ...AUDIT, label: undefined } } } }))).toMatch(/INTERNAL_AUDIT needs a name/);
      expect(EditablePolicySchema.safeParse({ categories: { definitions: { INTERNAL_AUDIT: { ...AUDIT, examples: [] } } } }).success).toBe(false);
      expect(EditablePolicySchema.safeParse({ categories: { definitions: { internal_audit: AUDIT } } }).success).toBe(false);
    });
  });

  describe('archiving and removing', () => {
    it('stops offering an archived category to the model, and still routes a conversation already in it', async () => {
      await publish(patch({ categories: { definitions: { EXIM: { ...registryDefinition('EXIM'), active: false } } } }));
      expect(activeCategoryCodes(registry.getPolicy('CATEGORY_POLICY'))).toEqual(['SALES', 'HR', 'SUPPLIER', 'JOB', 'OTHERS']);
      expect(await router().route('EXIM')).toMatchObject({ forward: true, routing_key: 'EXIM' });
    });

    it.each(['SALES', 'HR', 'OTHERS'])('refuses to archive %s', async (code) => {
      expect(await refusal(patch({ categories: { definitions: { [code]: { ...registryDefinition(code), active: false } } } }))).toMatch(`${code} cannot be archived`);
    });

    it('takes a never-published category back out of the draft, with its row', async () => {
      const version = await draftWith(adding({ routing: { pic_category: { EXIM: 'INTERNAL_AUDIT' } } }), patch({ categories: { remove: ['INTERNAL_AUDIT'] } }));
      const { editable } = await service.getVersion(version);
      expect(editable.categories.definitions).not.toHaveProperty('INTERNAL_AUDIT');
      expect(editable.routing.pic_category.EXIM).toBe('EXIM');
      expect(store.catalog.has('INTERNAL_AUDIT')).toBe(false);
    });

    it('drops the row with the draft, and refuses to remove a published category', async () => {
      const version = await draftWith(adding());
      await service.discardDraft(version, ACTORS.editor);
      expect(store.catalog.has('INTERNAL_AUDIT')).toBe(false);

      await publish(adding());
      expect(await refusal(patch({ categories: { remove: ['INTERNAL_AUDIT'] } }))).toMatch(/hanya bisa diarsipkan/);
    });

    it('rolls back to a version without the category, keeping its row and its forwards', async () => {
      const before = await publish(patch({ fallback: { others_auto_ack: false } }));
      await publish(adding());
      await service.rollback(before.version, ACTORS.admin);
      expect(activeCategoryCodes(registry.getPolicy('CATEGORY_POLICY'))).toEqual([...MESSAGE_CATEGORIES]);
      expect((await new CategoryCatalogService(registry, store as never).list()).at(-1)).toMatchObject({ code: 'INTERNAL_AUDIT', status: 'retired', active: false });
      expect(await router().route('INTERNAL_AUDIT')).toMatchObject({ auto_reply: false, forward: true, routing_key: 'INTERNAL_AUDIT' });
    });
  });

  describe('forwarding switched off', () => {
    beforeEach(() => publish(patch({ routing: { behaviour: { SUPPLIER: { forward: false, include_pic_contact: false } } } })));

    it('keeps the message on the dashboard as withheld, never dropped', async () => {
      expect(await router().route('SUPPLIER')).toMatchObject({ auto_reply: true, forward: false, forward_withheld: true });
    });

    it.each([
      [{ flags: ['legal_threat'] }], [{ is_complaint: true }], [{ has_attachment: true }], [{ classification_failed: true }],
    ])('still forwards what a person must see: %o', async (signal) => {
      expect(await router().route('SUPPLIER', undefined, signal as never)).toMatchObject({ forward: true, forward_withheld: false });
    });
  });

  describe('the classifier', () => {
    const classify = async (category: string) => {
      const structuredChat = vi.fn(async (_messages: unknown, parse: (value: unknown) => unknown) => ({
        content: parse({ category, language: 'id', confidence: 'high', has_cv: false, needs_manual_review: false, summary: 's', others_reason: null, flags: [], is_complaint: false }),
      }));
      const result = await new ClassifierService({ structuredChat } as never, registry).classifyMessage({ message: 'Kapan audit gudang?' });
      const [messages, , options] = structuredChat.mock.calls[0] as unknown as [Array<{ content: string }>, unknown, { json_schema: { properties: { category: { enum: string[] } } } }];
      return { result, prompt: messages[0]!.content, offered: options.json_schema.properties.category.enum };
    };

    it('is offered the new category, with its definition', async () => {
      await publish(adding());
      const { result, prompt, offered } = await classify('INTERNAL_AUDIT');
      expect(result.category).toBe('INTERNAL_AUDIT');
      expect(offered).toEqual(['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM', 'INTERNAL_AUDIT', 'OTHERS']);
      expect(prompt).toContain('INTERNAL_AUDIT: Questions for the internal audit team.');
    });

    it('files a code the policy does not have as OTHERS for review', async () => {
      expect((await classify('MARKETING')).result).toMatchObject({ category: 'OTHERS', needs_manual_review: true, classification_failed: true });
    });

    it('leaves out an archived category and the pairs that name it', async () => {
      await publish(patch({ categories: { definitions: { EXIM: { ...registryDefinition('EXIM'), active: false } } } }));
      const { prompt, offered } = await classify('SALES');
      expect(offered).not.toContain('EXIM');
      expect(prompt).not.toMatch(/EXIM vs|vs EXIM|-> EXIM/);
    });
  });

  it('saves an untouched form without writing the new fields into an older policy', async () => {
    const { version, editable } = await service.createDraft(ACTORS.editor);
    await service.saveDraft(version, ACTORS.editor, patch({ categories: editable.categories, routing: editable.routing }));
    const { categories, routing } = store.rows[0]!.snapshot;
    for (const definition of Object.values(categories.categories.definitions)) {
      expect(definition).not.toHaveProperty('label');
      expect(definition).not.toHaveProperty('active');
    }
    for (const rule of routing.routing.rules) expect(rule).not.toHaveProperty('reply_mode');
  });

  it('reads the order from the list, because jsonb does not keep the order of keys', () => {
    const document = { categories: { output: { category: ['SALES', 'HR'] }, definitions: { HR: {}, SALES: { label: 'Penjualan' } } } };
    expect(policyCategories(document)).toEqual([
      { code: 'SALES', label: 'Penjualan', active: true }, { code: 'HR', label: 'Human resources', active: true },
    ]);
  });

  it('knows which category a desk belongs to', () => {
    const codes = [...MESSAGE_CATEGORIES, 'INTERNAL_AUDIT'];
    expect(categoryOfRoutingKey('SALES_DOORS', codes)).toBe('SALES');
    expect(categoryOfRoutingKey('INTERNAL_AUDIT', codes)).toBe('INTERNAL_AUDIT');
    expect(categoryOfRoutingKey('INTERNAL_AUDIT_SITE', codes)).toBe('INTERNAL_AUDIT');
    expect(categoryOfRoutingKey('SALESFORCE', codes)).toBeNull();
  });

  it('reports every active category plus any other with traffic, within the departments', () => {
    expect(reportedCategories(['SALES', 'OTHERS'], ['EXIM'], null)).toEqual(['SALES', 'OTHERS', 'EXIM']);
    expect(reportedCategories(['SALES', 'OTHERS'], ['EXIM'], ['SALES'])).toEqual(['SALES']);
  });

  function registryDefinition(code: string) {
    const { summary, includes, excludes, examples } = registry.policySnapshot()!.categories.categories.definitions[code]!;
    return { summary, includes, excludes, examples };
  }
});
