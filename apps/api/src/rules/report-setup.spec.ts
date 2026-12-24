import { beforeEach, describe, expect, it } from 'vitest';
import { AUDIT_CHECKLIST, REPORT_SETUP_KEY } from './report-setup';
import { EditablePolicySchema, type EditablePolicyPatch } from './rule-policy.editable';
import { RulePolicyService } from './rule-policy.service';
import type { RuleRegistryService } from './rule-registry.service';
import { RuleSourceAdapterService } from './rule-source-adapter.service';
import { DEFAULT_TOPICS } from './topics';
import { ACTORS, InMemoryPolicyStore, buildRegistry } from './testing/rule-policy.harness';

/** The user's table and three questions of 2026-12-23, live after a deploy with nobody typing them. */
const patch = (input: unknown): EditablePolicyPatch => EditablePolicySchema.parse(input);
const AUDIT = {
  label: 'Internal audit', summary: 'Questions and documents for the internal audit team.', includes: ['An audit schedule'], excludes: [],
  examples: [{ text: 'Kapan audit gudang berikutnya?', language: 'id', why: 'asks about an audit' }],
};

describe('the HR and Internal Audit set-up', () => {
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
  const withAudit = (extra: object = {}) => publish({ categories: { definitions: { INTERNAL_AUDIT: AUDIT } }, ...extra });
  const live = async () => (await service.getVersion(registry.activePolicy().version!)).editable;

  it('is published once, with its own line in the history', async () => {
    await withAudit();
    await service.applyReportSetup();

    const view = await live();
    const { HR, INTERNAL_AUDIT } = view.categories.definitions;
    expect(HR!.includes.join(' ')).toMatch(/overtime.*underage.*protective equipment.*harassment/s);
    expect(HR!.includes.join(' ')).not.toMatch(/fraud|theft|misconduct/);
    // HR's ordinary work is still described.
    expect(HR!.includes).toContain('HR policy questions');
    expect(HR!.excludes.join(' ')).toMatch(/INTERNAL_AUDIT/);
    expect(HR!.examples.some((example) => /menjual kayu/.test(example.text))).toBe(false);
    expect(INTERNAL_AUDIT!.includes.join(' ')).toMatch(/Manipulated data.*Theft.*bribe.*Confidential data/s);
    // What was typed before is kept, after ours.
    expect(INTERNAL_AUDIT!.includes.at(-1)).toBe('An audit schedule');
    expect(INTERNAL_AUDIT).toMatchObject({ label: 'Internal audit', active: true });
    expect(view.sales_intake!.checklists.INTERNAL_AUDIT).toEqual(AUDIT_CHECKLIST);
    expect(view.sales_intake!.checklists.INTERNAL_AUDIT!.fields.map((field) => field.questions.id))
      .toEqual(['Siapa yang dilaporkan?', 'Dari departemen mana?', 'Di mana kejadiannya?']);
    expect(view.routing.behaviour.INTERNAL_AUDIT).toMatchObject({ auto_reply: true, forward: true });
    expect(store.audit.at(-1)).toMatchObject({ action: 'PUBLISH', actor_email: 'system', metadata: { setup: REPORT_SETUP_KEY } });
    // The dashboard can still save it.
    expect(EditablePolicySchema.safeParse(view).success).toBe(true);

    // A later edit is never written over.
    const count = store.rows.length;
    await publish({ sales_intake: { checklists: { INTERNAL_AUDIT: { ...AUDIT_CHECKLIST, enabled: false } } } });
    await service.applyReportSetup();
    expect(store.rows).toHaveLength(count + 1);
    expect((await live()).sales_intake!.checklists.INTERNAL_AUDIT!.enabled).toBe(false);
  });

  it('keeps questions somebody already wrote, and adds the missing ones', async () => {
    const words = { id: 'Kapan?', en: 'When?', zh: '什么时候？' };
    await withAudit({
      routing: { behaviour: { INTERNAL_AUDIT: { auto_reply: true, forward: true } } },
      sales_intake: { checklists: { INTERNAL_AUDIT: { enabled: true, messages: AUDIT_CHECKLIST.messages, fields: [{ key: 'waktu', label: 'Waktu', questions: words }, AUDIT_CHECKLIST.fields[1]] } } },
    });
    await service.applyReportSetup();
    expect((await live()).sales_intake!.checklists.INTERNAL_AUDIT!.fields.map((field) => field.key))
      .toEqual(['waktu', 'reported_department', 'reported_person', 'incident_location']);
  });

  it('reaches a draft that is open, without touching what the draft changed', async () => {
    await withAudit();
    const { version } = await service.createDraft(ACTORS.editor);
    await service.saveDraft(version, ACTORS.editor, patch({ categories: { definitions: { INTERNAL_AUDIT: { ...AUDIT, summary: 'My own words.' } } } }));
    await service.applyReportSetup();
    const draft = await service.getVersion(version);
    expect(draft.status).toBe('DRAFT');
    expect(draft.editable.categories.definitions.INTERNAL_AUDIT!.summary).toBe('My own words.');
    expect(draft.editable.sales_intake!.checklists.INTERNAL_AUDIT!.enabled).toBe(true);
    expect(draft.editable.categories.definitions.HR!.includes.join(' ')).toMatch(/overtime/);
  });

  it('waits for Internal Audit, and a failure leaves the running policy alone', async () => {
    await service.onApplicationBootstrap();
    expect(store.setups.has(REPORT_SETUP_KEY)).toBe(false);
    await publish({ categories: { complaint_policy: 'A complaint.' } });
    await service.onApplicationBootstrap();
    expect(store.setups.has(REPORT_SETUP_KEY)).toBe(false);

    await withAudit();
    const running = registry.activePolicy().version;
    store.publish = async () => { throw new Error('database down'); };
    await service.onApplicationBootstrap();
    expect(registry.activePolicy().version).toBe(running);
    expect(await store.latestDraft()).toBeNull();
    expect(store.setups.has(REPORT_SETUP_KEY)).toBe(false);
  });

  describe('topics', () => {
    it('shows the shipped list, writes only a changed one, and keeps it through a department save', async () => {
      await withAudit();
      expect((await live()).categories.definitions.INTERNAL_AUDIT!.topics).toEqual(DEFAULT_TOPICS.INTERNAL_AUDIT);
      const definition = () => registry.policySnapshot()!.categories.categories.definitions.INTERNAL_AUDIT!;
      const saving = async (change: (topics: unknown[]) => unknown[]) => {
        const settings = service.departmentSettings('INTERNAL_AUDIT');
        const own = settings.policy.categories.definitions.INTERNAL_AUDIT!;
        return service.saveDepartmentSettings('INTERNAL_AUDIT', ACTORS.editor,
          patch({ categories: { definitions: { INTERNAL_AUDIT: { ...own, summary: `${own.summary}.`, topics: change(own.topics) } } } }), settings.revision);
      };
      await saving((topics) => topics);
      expect(definition().topics).toBeUndefined();
      await saving((topics) => [...topics, { code: 'fictitious_vendor', label: 'Vendor fiktif', report_type: 'fraud' }]);
      expect(definition().topics!.at(-1)).toEqual({ code: 'fictitious_vendor', label: 'Vendor fiktif', report_type: 'fraud' });
      // A form that does not know topics leaves them as they are.
      await publish({ categories: { definitions: { INTERNAL_AUDIT: AUDIT } } });
      expect(definition().topics).toHaveLength(DEFAULT_TOPICS.INTERNAL_AUDIT!.length + 1);
      await expect(saving((topics) => [...topics, { code: 'late_wages', label: 'Upah', report_type: 'employment' }])).rejects.toThrow();
    });
  });
});
