import { beforeEach, describe, expect, it } from 'vitest';
import { QUALITY_SETUP_KEY } from './quality-setup';
import { EditablePolicySchema, type EditablePolicyPatch } from './rule-policy.editable';
import { RulePolicyService } from './rule-policy.service';
import type { RuleRegistryService } from './rule-registry.service';
import { RuleSourceAdapterService } from './rule-source-adapter.service';
import { ACTORS, InMemoryPolicyStore, buildRegistry } from './testing/rule-policy.harness';

/** What the reading of all conversations changed, live after a deploy with nobody typing it. */
const patch = (input: unknown): EditablePolicyPatch => EditablePolicySchema.parse(input);

describe('the answer quality set-up', () => {
  let store: InMemoryPolicyStore;
  let registry: RuleRegistryService;
  let service: RulePolicyService;

  beforeEach(async () => {
    store = new InMemoryPolicyStore();
    registry = buildRegistry(store);
    await registry.reload(true);
    service = new RulePolicyService(store as never, registry, new RuleSourceAdapterService(), {} as never);
  });
  const publish = async (entry: unknown) => {
    const { version } = await service.createDraft(ACTORS.editor);
    await service.saveDraft(version, ACTORS.editor, patch(entry));
    await service.publish(version, ACTORS.admin);
  };
  const live = async () => (await service.getVersion(registry.activePolicy().version!)).editable;

  it('is published once and can still be saved from the dashboard', async () => {
    await publish({ routing: { behaviour: { SALES: { resolvable: false } } } });
    await service.onApplicationBootstrap();
    const view = await live();
    expect(view.categories.definitions.SALES!.includes[0]).toMatch(/LOOKING FOR a supplier/);
    expect(view.categories.definitions.SUPPLIER!.excludes.join(' ')).toMatch(/that is SALES/);
    expect(view.categories.definitions.FINANCE).toMatchObject({ label: 'Finance', active: true });
    expect(view.routing.behaviour.SALES!.resolvable).toBe(true);
    // Nobody is on these desks yet, so no contact is promised, and the General PIC gets them.
    for (const code of ['FINANCE', 'USED_GOODS']) expect(view.routing.behaviour[code]).toMatchObject({ auto_reply: true, forward: true, include_pic_contact: false, confidential: false });
    expect(view.sales_intake!.fields.find((field) => field.key === 'volume_containers')!.questions.id).toMatch(/satuan apa saja/);
    expect(EditablePolicySchema.safeParse(view).success).toBe(true);
    expect(store.audit.at(-1)).toMatchObject({ action: 'PUBLISH', metadata: { setup: QUALITY_SETUP_KEY } });

    const rows = store.rows.length;
    await publish({ routing: { behaviour: { SALES: { resolvable: false } } } });
    await service.onApplicationBootstrap();
    expect(store.rows).toHaveLength(rows + 1);
    expect((await live()).routing.behaviour.SALES!.resolvable).toBe(false);
  });

  it('leaves a Finance category somebody made alone, and gives the new ones to an open draft', async () => {
    const own = { label: 'Keuangan', summary: 'Our own.', includes: ['Invoices'], excludes: [], examples: [{ text: 'Invoice?', language: 'id', why: 'x' }] };
    await publish({ categories: { definitions: { FINANCE: own } } });
    const { version } = await service.createDraft(ACTORS.editor);
    await service.onApplicationBootstrap();
    expect((await live()).categories.definitions.FINANCE).toMatchObject(own);
    const draft = (await service.getVersion(version)).editable;
    expect(draft.categories.definitions.USED_GOODS).toMatchObject({ label: 'Waste and used equipment' });
    expect(draft.categories.definitions.SALES!.includes[0]).toMatch(/LOOKING FOR a supplier/);
    await service.publish(version, ACTORS.admin);
  });

  it('takes approved facts from a department, and only then writes them', async () => {
    await publish({ routing: { behaviour: { HR: { resolvable: false } } } });
    const save = async (facts: string[]) => {
      const settings = service.departmentSettings('SALES');
      return service.saveDepartmentSettings('SALES', ACTORS.editor, patch({ response_policy: { categories: { SALES: { ...settings.policy.response_policy.categories.SALES!, facts } } } }), settings.revision);
    };
    const stored = () => registry.policySnapshot()!.response_policy.response_policy.categories.SALES!;
    await save([]);
    expect('facts' in stored()).toBe(false);
    await save(['Kami mengekspor ke Eropa dan Amerika.']);
    expect(stored().facts).toEqual(['Kami mengekspor ke Eropa dan Amerika.']);
    await publish({ response_policy: { categories: { SALES: { tone: 'Warm.' } } } });
    expect(stored().facts).toHaveLength(1);
    await save([]);
    expect('facts' in stored()).toBe(false);
  });
});

it('keeps the decline for people who want to buy something else', async () => {
  const store = new InMemoryPolicyStore();
  const registry = buildRegistry(store);
  await registry.reload(true);
  const service = new RulePolicyService(store as never, registry, new RuleSourceAdapterService(), {} as never);
  const { version } = await service.createDraft(ACTORS.editor);
  await service.publish(version, ACTORS.admin);
  await service.onApplicationBootstrap();
  const { categories } = registry.policySnapshot()!.categories;
  expect(categories.others_reasons!.out_of_scope).toMatch(/^Only for a sender who wants to BUY/);
  expect(categories.others_reasons!.out_of_scope!.length).toBeLessThanOrEqual(600);
  expect(categories.definitions.JOB!.includes.join(' ')).toMatch(/Loker/);
  expect(categories.definitions.HR!.examples.map((example) => example.why).join(' ')).toMatch(/employee_inquiry/);
});
