import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it } from 'vitest';
import type { EditablePolicyPatch } from './rule-policy.editable';
import { RulePolicyService } from './rule-policy.service';
import type { RulePolicyStoreService } from './rule-policy-store.service';
import { RulePolicySimulatorService } from './rule-policy-simulator.service';
import type { RuleRegistryService } from './rule-registry.service';
import { RuleSourceAdapterService } from './rule-source-adapter.service';
import { ACTORS, InMemoryPolicyStore, buildRegistry } from './testing/rule-policy.harness';

const HR = { id: '33333333-3333-3333-3333-333333333333', email: 'hr@integra.test', role: 'DEPARTMENT_ADMIN' };

describe('department settings', () => {
  let store: InMemoryPolicyStore;
  let registry: RuleRegistryService;
  let service: RulePolicyService;

  beforeEach(async () => {
    store = new InMemoryPolicyStore();
    registry = buildRegistry(store);
    await registry.reload(false);
    service = new RulePolicyService(store as unknown as RulePolicyStoreService, registry, new RuleSourceAdapterService(), new RulePolicySimulatorService());
  });

  const live = () => registry.policySnapshot()!;
  const definition = (code: string) => live().categories.categories.definitions[code]!;
  const rule = (code: string) => live().routing.routing.rules.find((entry) => entry.category === code)!;
  const reply = (code: string) => live().response_policy.response_policy.categories[code]!;
  const summary = (code: string, text: string): EditablePolicyPatch => ({ categories: { definitions: { [code]: { ...definition(code), summary: text } } } });
  const save = (code: string, patch: EditablePolicyPatch, revision = service.departmentSettings(code).revision) =>
    service.saveDepartmentSettings(code, HR, patch, revision);

  it('shows the department its own category and nothing of the others', () => {
    const { policy } = service.departmentSettings('SUPPLIER');
    expect(Object.keys(policy.categories.definitions)).toEqual(['SUPPLIER']);
    expect(Object.keys(policy.routing.behaviour)).toEqual(['SUPPLIER']);
    expect(Object.keys(policy.response_policy.categories)).toEqual(['SUPPLIER']);
    expect(policy.sales_intake!.fields).toEqual([]);
    expect(policy.categories.discriminators).toEqual([]);
    const text = JSON.stringify(policy);
    for (const code of ['SALES', 'HR', 'JOB', 'EXIM']) {
      expect(text).not.toContain(definition(code).summary);
      expect(text).not.toContain(reply(code).messages.id);
    }
  });

  it('has nothing for OTHERS or a code that does not exist', () => {
    expect(() => service.departmentSettings('OTHERS')).toThrow(NotFoundException);
    expect(() => service.departmentSettings('NOPE')).toThrow(NotFoundException);
  });

  it('publishes a change at once, as a version that names the department', async () => {
    const saved = await save('SUPPLIER', {
      ...summary('SUPPLIER', 'Vendors offering something to Integra.'),
      routing: { behaviour: { SUPPLIER: { auto_reply: true, resolvable: true } } },
      response_policy: { categories: { SUPPLIER: { messages: { id: 'Terima kasih atas penawarannya.' } } } },
    });
    expect(definition('SUPPLIER').summary).toBe('Vendors offering something to Integra.');
    expect(rule('SUPPLIER')).toMatchObject({ auto_reply: true, resolvable: true });
    expect(reply('SUPPLIER').messages.id).toBe('Terima kasih atas penawarannya.');
    expect(saved.policy.categories.definitions.SUPPLIER!.summary).toBe('Vendors offering something to Integra.');
    expect(store.published()).toHaveLength(1);
    expect(store.published()[0]).toMatchObject({ note: 'Department settings: SUPPLIER', created_by_email: HR.email });
    expect(store.audit.at(-1)).toMatchObject({ action: 'PUBLISH', actor_email: HR.email, metadata: { department: 'SUPPLIER' } });
  });

  it('never reads what the request says about anything but its own part', async () => {
    const before = structuredClone(live());
    await save('SUPPLIER', {
      categories: {
        ...summary('SALES', 'Hijacked.').categories, complaint_policy: 'Hijacked.', remove: ['JOB'],
        definitions: { SALES: { ...definition('SALES'), summary: 'Hijacked.' }, SUPPLIER: { ...definition('SUPPLIER'), summary: 'Mine.', label: 'Renamed', active: false } },
      },
      routing: {
        pic_category: { SUPPLIER: 'SALES', SALES: 'SUPPLIER' }, salutation_reply: false,
        behaviour: { SALES: { include_pic_contact: false }, SUPPLIER: { forward: false, confidential: true } },
      },
      response_policy: { limits: { max_characters: 2000 }, categories: { HR: { tone: 'Hijacked.' } }, misconduct_report: { id: 'Hijacked.' } },
      fallback: { others_auto_ack: !before.fallback.fallback.others_auto_ack },
      product_routing: { enabled: false },
      sales_intake: { enabled: false, scope_policy: 'Hijacked.', limits: { max_ask_turns: 1 } },
    });
    const after = structuredClone(live());
    expect(after.categories.categories.definitions.SUPPLIER!.summary).toBe('Mine.');
    after.categories.categories.definitions.SUPPLIER!.summary = before.categories.categories.definitions.SUPPLIER!.summary;
    for (const document of Object.keys(before) as Array<keyof typeof before>) {
      const strip = (value: unknown) => ({ ...(value as object), version: null });
      expect(strip(after[document])).toEqual(strip(before[document]));
    }
  });

  it('lets Sales change its intake texts, and only HR or Internal audit the misconduct reply', async () => {
    const field = live().sales_intake!.sales_intake.fields[0]!;
    await save('SALES', { sales_intake: { fields: [{ key: field.key, label: 'Goods', questions: { id: 'Barang apa?' } }] }, response_policy: { misconduct_report: { id: 'Bukan milik Sales.' } } });
    expect(live().sales_intake!.sales_intake.fields[0]).toMatchObject({ label: 'Goods', questions: { id: 'Barang apa?' } });
    expect(JSON.stringify(live())).not.toContain('Bukan milik Sales.');
    await save('HR', { response_policy: { misconduct_report: { id: 'Terima kasih, laporan kami terima.' } } });
    expect(live().response_policy.response_policy.misconduct_report?.id).toBe('Terima kasih, laporan kami terima.');
  });

  it('refuses an invalid change without publishing it, and leaves no draft behind', async () => {
    await expect(save('HR', summary('HR', ''))).rejects.toBeInstanceOf(BadRequestException);
    expect(store.rows).toHaveLength(0);
  });

  it('refuses a save based on settings somebody else changed, and ignores an empty one', async () => {
    const seen = service.departmentSettings('SUPPLIER').revision;
    await save('SUPPLIER', summary('SUPPLIER', 'First.'));
    await expect(save('SUPPLIER', summary('SUPPLIER', 'Second.'), seen)).rejects.toBeInstanceOf(ConflictException);
    await save('SUPPLIER', summary('SUPPLIER', 'First.'));
    expect(store.rows).toHaveLength(1);
  });

  it('keeps both when two departments save at the same moment', async () => {
    await Promise.all([save('SUPPLIER', summary('SUPPLIER', 'From purchasing.')), save('JOB', summary('JOB', 'From recruitment.'))]);
    expect([definition('SUPPLIER').summary, definition('JOB').summary]).toEqual(['From purchasing.', 'From recruitment.']);
  });

  it('carries the change into a draft that is open, without touching what the draft changed itself', async () => {
    const draft = await service.createDraft(ACTORS.admin);
    await service.saveDraft(draft.version, ACTORS.admin, {
      response_policy: { categories: { SUPPLIER: { tone: 'Tone of the draft.' }, SALES: { tone: 'Sales tone of the draft.' } } },
    });
    await save('SUPPLIER', { ...summary('SUPPLIER', 'From purchasing.'), response_policy: { categories: { SUPPLIER: { tone: 'Tone of the department.', messages: reply('SUPPLIER').messages } } } });
    expect(reply('SUPPLIER').tone).toBe('Tone of the department.');
    expect((await store.latestDraft())!.version).toBe(draft.version);

    await service.publish(draft.version, ACTORS.admin);
    expect(definition('SUPPLIER').summary).toBe('From purchasing.');
    expect(reply('SUPPLIER').tone).toBe('Tone of the draft.');
    expect(reply('SALES').tone).toBe('Sales tone of the draft.');
  });

  it('refuses to save a draft from a page that has not seen the department change', async () => {
    const draft = await service.createDraft(ACTORS.admin);
    await save('SUPPLIER', summary('SUPPLIER', 'From purchasing.'));
    await expect(service.saveDraft(draft.version, ACTORS.admin, {}, undefined, draft.updated_at)).rejects.toBeInstanceOf(ConflictException);
    const fresh = await service.getVersion(draft.version);
    await expect(service.saveDraft(draft.version, ACTORS.admin, {}, undefined, fresh.updated_at)).resolves.toBeDefined();
  });
});
