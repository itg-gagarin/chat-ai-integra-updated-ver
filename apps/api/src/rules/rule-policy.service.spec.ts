import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it } from 'vitest';
import { RulePolicyService } from './rule-policy.service';
import { RulePolicySimulatorService } from './rule-policy-simulator.service';
import { RuleSourceAdapterService } from './rule-source-adapter.service';
import type { RuleRegistryService } from './rule-registry.service';
import type { RulePolicyStoreService } from './rule-policy-store.service';
import type { EditablePolicyPatch } from './rule-policy.editable';
import type { RulePolicySnapshot } from './rule-policy.schema';
import { ACTORS, InMemoryPolicyStore, buildRegistry } from './testing/rule-policy.harness';

/**
 * The draft -> validate -> publish -> roll back lifecycle, driven through the real service
 * against an in-memory table that keeps the schema's constraints.
 */
describe('RulePolicyService', () => {
  let store: InMemoryPolicyStore;
  let registry: RuleRegistryService;
  let service: RulePolicyService;

  const sales = (snapshot: RulePolicySnapshot) => snapshot.routing.routing.rules.find((rule) => rule.category === 'SALES')!;

  const rename = (text: string): EditablePolicyPatch => ({
    response_policy: { categories: { SALES: { messages: { id: text } } } },
  });

  beforeEach(async () => {
    store = new InMemoryPolicyStore();
    registry = buildRegistry(store);
    await registry.reload(false);
    service = new RulePolicyService(
      store as unknown as RulePolicyStoreService,
      registry,
      new RuleSourceAdapterService(),
      new RulePolicySimulatorService(),
    );
  });

  // --- drafting ----------------------------------------------------------------------------

  describe('createDraft', () => {
    it('seeds the first draft from the YAML defaults and records who did it', async () => {
      const draft = await service.createDraft(ACTORS.editor, { note: 'ubah sapaan sales' });

      expect(draft.version).toBe(1);
      expect(draft.status).toBe('DRAFT');
      expect(draft.created_by_email).toBe('editor@integra.test');
      expect(draft.note).toBe('ubah sapaan sales');
      expect(draft.validation.valid).toBe(true);
      expect(draft.editable.response_policy.categories.SALES!.messages.id)
        .toBe(registry.policySnapshot()!.response_policy.response_policy.categories.SALES!.messages.id);
      expect(store.audit[0]).toMatchObject({ action: 'CREATE_DRAFT', actor_email: 'editor@integra.test', policy_version: 1 });
      expect(store.audit[0]!.metadata).toMatchObject({ seeded_from: 'YAML', from_version: null });
    });

    it('refuses a second open draft rather than letting two editors diverge', async () => {
      await service.createDraft(ACTORS.editor);
      await expect(service.createDraft(ACTORS.admin)).rejects.toBeInstanceOf(ConflictException);
      await expect(service.createDraft(ACTORS.admin)).rejects.toThrow(/Draft v1 sudah terbuka/);
    });

    it('can seed from a named earlier version instead of from what is live', async () => {
      const first = await service.createDraft(ACTORS.editor);
      await service.saveDraft(first.version, ACTORS.editor, rename('Versi satu.'));
      await service.publish(first.version, ACTORS.admin);

      const second = await service.createDraft(ACTORS.editor);
      await service.saveDraft(second.version, ACTORS.editor, rename('Versi dua.'));
      await service.publish(second.version, ACTORS.admin);

      const third = await service.createDraft(ACTORS.editor, { from_version: first.version });
      expect(third.editable.response_policy.categories.SALES!.messages.id).toBe('Versi satu.');
      expect(store.audit.at(-1)!.metadata).toMatchObject({ from_version: 1, seeded_from: 'VERSION' });
    });

    it('reports a version that does not exist as 404', async () => {
      await expect(service.createDraft(ACTORS.editor, { from_version: 99 })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('can seed from the committed rule files even while a policy is published', async () => {
      // A published policy shadows the YAML completely, so without this a rule change shipped in
      // the repository could only reach the runtime by being retyped into the form.
      const first = await service.createDraft(ACTORS.editor);
      await service.saveDraft(first.version, ACTORS.editor, rename('Wording yang diketik di dashboard.'));
      await service.publish(first.version, ACTORS.admin);
      expect(registry.policySnapshot()!.response_policy.response_policy.categories.SALES!.messages.id)
        .toBe('Wording yang diketik di dashboard.');

      const fromYaml = await service.createDraft(ACTORS.editor, { from_yaml: true, note: 'ikuti berkas aturan' });

      const yaml = registry.yamlPolicySnapshot()!;
      expect(fromYaml.editable.response_policy.categories.SALES!.messages.id)
        .toBe(yaml.response_policy.response_policy.categories.SALES!.messages.id);
      expect(fromYaml.validation.valid).toBe(true);
      expect(store.audit.at(-1)!.metadata).toMatchObject({ seeded_from: 'YAML_FILES', from_version: null });
    });

    it('brings across the parts of a rule document the form cannot reach', async () => {
      const draft = await service.createDraft(ACTORS.editor, { from_yaml: true });
      const snapshot = store.rows.find((row) => row.version === draft.version)!.snapshot;
      // None of these three are editable fields, so a retyped draft would never carry them.
      expect(snapshot.categories.categories.others_reasons).toBeDefined();
      expect(snapshot.categories.categories.flags).toBeDefined();
      expect(snapshot.routing.routing.others_replies).toMatchObject({ out_of_scope: true, spam: false });
    });

    it('refuses to seed from two sources at once', async () => {
      const first = await service.createDraft(ACTORS.editor);
      await service.publish(first.version, ACTORS.admin);
      await expect(service.createDraft(ACTORS.editor, { from_yaml: true, from_version: first.version }))
        .rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('saveDraft', () => {
    it('applies an edit, stamps the version onto the documents and records what changed', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      const saved = await service.saveDraft(draft.version, ACTORS.editor, {
        response_policy: { limits: { max_sentences: 2, max_characters: 320, emoji: true } },
        routing: { pic_category: { SUPPLIER: 'EXIM' } },
        // The rule files ship it on, so switching it off is the edit.
        fallback: { others_auto_ack: false },
      }, 'batasi panjang balasan');

      expect(saved.editable.response_policy.limits).toEqual({ max_sentences: 2, max_characters: 320, emoji: true });
      expect(saved.editable.routing.pic_category.SUPPLIER).toBe('EXIM');
      expect(saved.editable.fallback.others_auto_ack).toBe(false);
      expect(saved.note).toBe('batasi panjang balasan');
      expect(saved.validation.valid).toBe(true);

      const stored = (await store.findByVersion(draft.version))!;
      expect(stored.snapshot.routing.version).toBe('db.1');
      expect(store.audit.at(-1)).toMatchObject({ action: 'SAVE_DRAFT', policy_version: 1 });
      expect(store.audit.at(-1)!.metadata.changed_documents).toEqual(['routing', 'response_policy', 'fallback']);
    });

    it('rejects an edit that breaks an invariant, with the offending field, and stores nothing', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      const before = (await store.findByVersion(draft.version))!.document_hash;

      const attempt = service.saveDraft(draft.version, ACTORS.editor, {
        response_policy: { categories: { JOB: { messages: { zh: '谢谢，我们已收到您的申请。' } } } },
      });
      await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
      await expect(attempt).rejects.toMatchObject({
        response: expect.objectContaining({
          statusCode: 400,
          issues: expect.arrayContaining([expect.objectContaining({
            document: 'response_policy',
            path: 'response_policy.categories.JOB.messages.zh',
            message: expect.stringContaining('{career_link}'),
          })]),
        }),
      });
      expect((await store.findByVersion(draft.version))!.document_hash).toBe(before);
    });

    it('silently ignores the parts of a body that are not editable', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      const saved = await service.saveDraft(draft.version, ACTORS.editor, {
        // A hand-rolled request trying to turn SALES into a silent category.
        routing: { pic_category: { SALES: 'OTHERS' }, rules: [{ category: 'SALES', auto_reply: false }] },
        response_policy: { must_not_promise: [] },
      } as EditablePolicyPatch);

      const stored = (await store.findByVersion(draft.version))!.snapshot;
      expect(sales(stored).forward.pic_category).toBe('OTHERS');
      expect(sales(stored).auto_reply).toBe(true);
      expect(stored.response_policy.response_policy.must_not_promise).toContain('price');
      expect(saved.validation.valid).toBe(true);
    });

    it('stores the parsed document, so what is on disk is what the runtime will compile', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      const stored = (await store.findByVersion(draft.version))!.snapshot;

      // Defaults the schema supplies are materialised in the row rather than left implicit.
      for (const rule of stored.routing.routing.rules) {
        expect(rule).toHaveProperty('special_action');
        expect(rule).toHaveProperty('include_pic_contact');
      }
      for (const definition of Object.values(stored.categories.categories.definitions)) {
        expect(Array.isArray(definition.excludes)).toBe(true);
      }
      // And the round trip is stable: re-saving the same content changes nothing.
      const before = (await store.findByVersion(draft.version))!.document_hash;
      await service.saveDraft(draft.version, ACTORS.editor, {});
      expect((await store.findByVersion(draft.version))!.document_hash).toBe(before);
      expect(store.audit.at(-1)!.metadata.changed_documents).toEqual([]);
    });

    it('refuses to edit a version that is no longer a draft', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      await service.publish(draft.version, ACTORS.admin);
      await expect(service.saveDraft(draft.version, ACTORS.editor, rename('terlambat')))
        .rejects.toThrow(/berstatus PUBLISHED dan tidak bisa diubah/);
    });
  });

  describe('validateDraft', () => {
    it('reports a clean draft as valid and logs the check', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      expect(await service.validateDraft(draft.version, ACTORS.editor)).toEqual({ version: 1, valid: true, issues: [] });
      expect(store.audit.at(-1)).toMatchObject({ action: 'VALIDATE_DRAFT' });
      expect(store.audit.at(-1)!.metadata).toMatchObject({ valid: true, issue_count: 0 });
    });

    it('reports a row that was tampered with outside the API as invalid', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      // Simulates a hand-written UPDATE or a restored backup: the whitelist was never involved.
      store.rows[0]!.snapshot.routing.routing.rules[0]!.forward.enabled = false;

      const result = await service.validateDraft(draft.version, ACTORS.editor);
      expect(result.valid).toBe(false);
      expect(result.issues[0]).toMatchObject({ document: 'routing', message: expect.stringContaining('every category must forward') });
    });
  });

  describe('discardDraft', () => {
    it('archives the draft and frees the editor to start again', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      expect(await service.discardDraft(draft.version, ACTORS.editor)).toEqual({ version: 1, discarded: true });
      expect(store.rows[0]!.status).toBe('ARCHIVED');
      expect(store.actions()).toContain('DISCARD_DRAFT');
      await expect(service.createDraft(ACTORS.editor)).resolves.toMatchObject({ version: 2 });
    });
  });

  // --- publishing --------------------------------------------------------------------------

  describe('publish', () => {
    it('promotes the draft, archives the incumbent and leaves exactly one published policy', async () => {
      const first = await service.createDraft(ACTORS.editor);
      await service.saveDraft(first.version, ACTORS.editor, rename('Balasan pertama.'));
      const published = await service.publish(first.version, ACTORS.admin, 'go live');

      expect(published).toMatchObject({ version: 1, previous_version: null });
      expect(published.active).toMatchObject({ source: 'DATABASE', version: 1, degraded_reason: null });
      expect(published.active.published_by_email).toBe('admin@integra.test');
      expect(store.published().map((row) => row.version)).toEqual([1]);

      const second = await service.createDraft(ACTORS.editor);
      await service.saveDraft(second.version, ACTORS.editor, rename('Balasan kedua.'));
      const again = await service.publish(second.version, ACTORS.admin);

      expect(again.previous_version).toBe(1);
      expect(store.published().map((row) => row.version)).toEqual([2]);
      expect(store.rows.find((row) => row.version === 1)!.status).toBe('ARCHIVED');
      expect(store.rows.find((row) => row.version === 1)!.archived_at).not.toBeNull();
    });

    it('takes effect in the runtime immediately, through the same reload a restart runs', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      await service.saveDraft(draft.version, ACTORS.editor, {
        response_policy: { categories: { SALES: { messages: { id: 'Halo, pesan Anda sudah kami terima.' } } } },
        routing: { pic_category: { SALES: 'EXIM' } },
      });
      await service.publish(draft.version, ACTORS.admin);

      const active = registry.policySnapshot()!;
      expect(active.response_policy.response_policy.categories.SALES!.messages.id).toBe('Halo, pesan Anda sudah kami terima.');
      expect(sales(active).forward.pic_category).toBe('EXIM');
      expect(registry.activePolicy()).toMatchObject({ source: 'DATABASE', version: 1 });
    });

    it('records the publish, its predecessor and whether anything actually changed', async () => {
      const first = await service.createDraft(ACTORS.editor);
      await service.saveDraft(first.version, ACTORS.editor, rename('Teks baru.'));
      await service.publish(first.version, ACTORS.admin);

      const second = await service.createDraft(ACTORS.editor);
      await service.publish(second.version, ACTORS.admin);

      const entry = store.audit.filter((item) => item.action === 'PUBLISH').at(-1)!;
      expect(entry.actor_email).toBe('admin@integra.test');
      expect(entry.actor_role).toBe('SUPER_ADMIN');
      expect(entry.metadata).toMatchObject({ previous_version: 1, unchanged: true });
    });

    it('refuses to publish anything that is not a draft', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      await service.publish(draft.version, ACTORS.admin);
      await expect(service.publish(draft.version, ACTORS.admin)).rejects.toThrow(/Hanya draft yang bisa dipublikasikan/);
      await expect(service.publish(404, ACTORS.admin)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('refuses to publish a stored draft that violates an invariant, and leaves it unpublished', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      store.rows[0]!.snapshot.response_policy.response_policy.pic_contact_line.id = 'Hubungi kami';

      await expect(service.publish(draft.version, ACTORS.admin)).rejects.toBeInstanceOf(BadRequestException);
      expect(store.published()).toHaveLength(0);
      expect(registry.activePolicy().source).toBe('YAML');
      expect(store.actions()).not.toContain('PUBLISH');
    });
  });

  // --- history and rollback ------------------------------------------------------------------

  describe('version history', () => {
    it('lists versions newest first and marks the one the runtime is executing', async () => {
      const first = await service.createDraft(ACTORS.editor);
      await service.publish(first.version, ACTORS.admin);
      const second = await service.createDraft(ACTORS.editor);
      await service.publish(second.version, ACTORS.admin);
      await service.createDraft(ACTORS.editor);

      const versions = await service.listVersions();
      expect(versions.map((version) => [version.version, version.status, version.is_active])).toEqual([
        [3, 'DRAFT', false],
        [2, 'PUBLISHED', true],
        [1, 'ARCHIVED', false],
      ]);
    });

    it('never returns the four documents in a history listing', async () => {
      await service.createDraft(ACTORS.editor);
      const [version] = await service.listVersions();
      expect(version).not.toHaveProperty('snapshot');
      expect(version).not.toHaveProperty('categories');
    });

    it('returns one version with its editable form values and its validity', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      await service.saveDraft(draft.version, ACTORS.editor, rename('Sapaan khusus.'));
      const detail = await service.getVersion(draft.version);
      expect(detail.editable.response_policy.categories.SALES!.messages.id).toBe('Sapaan khusus.');
      expect(detail.validation).toEqual({ valid: true, issues: [] });
    });
  });

  describe('rollback', () => {
    const publishWording = async (text: string) => {
      const draft = await service.createDraft(ACTORS.editor);
      await service.saveDraft(draft.version, ACTORS.editor, rename(text));
      await service.publish(draft.version, ACTORS.admin);
      return draft.version;
    };

    it('restores an earlier policy as a new forward version rather than reviving the old row', async () => {
      const good = await publishWording('Balasan yang benar.');
      const bad = await publishWording('Balasan yang salah.');

      const result = await service.rollback(good, ACTORS.admin, 'balikin ke yang benar');

      expect(result).toMatchObject({ version: 3, rolled_back_from: good });
      expect(result.active).toMatchObject({ source: 'DATABASE', version: 3 });
      expect(registry.policySnapshot()!.response_policy.response_policy.categories.SALES!.messages.id).toBe('Balasan yang benar.');

      // History is append-only: the rolled-back-from row keeps its own outcome.
      const versions = await service.listVersions();
      expect(versions.map((version) => [version.version, version.status])).toEqual([
        [3, 'PUBLISHED'], [2, 'ARCHIVED'], [1, 'ARCHIVED'],
      ]);
      expect(versions[0]!.rolled_back_from).toBe(good);
      expect(versions[0]!.note).toBe('balikin ke yang benar');
      expect(store.published().map((row) => row.version)).toEqual([3]);
      expect(store.rows.find((row) => row.version === bad)!.status).toBe('ARCHIVED');
      expect(store.actions()).toContain('ROLLBACK');
    });

    it('rolls back to the YAML baseline by targeting the first version that carried it', async () => {
      const baseline = await service.createDraft(ACTORS.editor);
      await service.publish(baseline.version, ACTORS.admin);
      const changed = await publishWording('Sesuatu yang lain.');
      expect(registry.policySnapshot()!.response_policy.response_policy.categories.SALES!.messages.id).toBe('Sesuatu yang lain.');

      await service.rollback(baseline.version, ACTORS.admin);
      expect(registry.policySnapshot()!.response_policy.response_policy.categories.SALES!.messages.id)
        .toBe(registry.yamlPolicySnapshot()!.response_policy.response_policy.categories.SALES!.messages.id);
      expect(changed).toBe(2);
    });

    it('refuses to roll back to the version that is already live', async () => {
      const version = await publishWording('Yang sedang aktif.');
      await expect(service.rollback(version, ACTORS.admin)).rejects.toThrow(/sudah aktif/);
    });

    it('refuses to roll back while a draft is still open', async () => {
      const first = await publishWording('Satu.');
      await publishWording('Dua.');
      await service.createDraft(ACTORS.editor);
      await expect(service.rollback(first, ACTORS.admin)).rejects.toThrow(/masih terbuka/);
    });

    it('refuses to roll back to a version that no longer validates', async () => {
      const first = await publishWording('Satu.');
      await publishWording('Dua.');
      store.rows.find((row) => row.version === first)!.snapshot.fallback.fallback.low_confidence.forward = false as never;
      await expect(service.rollback(first, ACTORS.admin)).rejects.toBeInstanceOf(BadRequestException);
      expect(store.published().map((row) => row.version)).toEqual([2]);
    });
  });

  // --- audit trail ---------------------------------------------------------------------------

  describe('audit trail', () => {
    it('records every lifecycle event with its actor and role', async () => {
      const first = await service.createDraft(ACTORS.editor);
      await service.saveDraft(first.version, ACTORS.editor, rename('Teks pertama.'));
      await service.validateDraft(first.version, ACTORS.editor);
      await service.simulateDraft(first.version, ACTORS.editor, { message: 'Butuh kayu jati', category: 'SALES' });
      await service.publish(first.version, ACTORS.admin);

      const abandoned = await service.createDraft(ACTORS.editor);
      await service.discardDraft(abandoned.version, ACTORS.editor);

      const second = await service.createDraft(ACTORS.editor);
      await service.saveDraft(second.version, ACTORS.editor, rename('Teks kedua.'));
      await service.publish(second.version, ACTORS.admin);

      await service.rollback(first.version, ACTORS.admin);
      await service.reloadFromYaml(ACTORS.admin);

      // A rollback is one event, not a hidden CREATE_DRAFT plus a PUBLISH.
      expect(store.actions()).toEqual([
        'CREATE_DRAFT', 'SAVE_DRAFT', 'VALIDATE_DRAFT', 'SIMULATE_DRAFT', 'PUBLISH',
        'CREATE_DRAFT', 'DISCARD_DRAFT',
        'CREATE_DRAFT', 'SAVE_DRAFT', 'PUBLISH',
        'ROLLBACK', 'YAML_RELOAD',
      ]);
      const byActor = Object.fromEntries(store.audit.map((entry) => [entry.action, entry.actor_role]));
      expect(byActor.SAVE_DRAFT).toBe('RULE_EDITOR');
      expect(byActor.PUBLISH).toBe('SUPER_ADMIN');
      expect(byActor.ROLLBACK).toBe('SUPER_ADMIN');
    });

    it('can be read back newest first, and filtered to one version', async () => {
      const first = await service.createDraft(ACTORS.editor);
      await service.publish(first.version, ACTORS.admin);
      const second = await service.createDraft(ACTORS.editor);
      await service.saveDraft(second.version, ACTORS.editor, rename('Kedua.'));

      expect((await service.listAudit()).map((entry) => entry.action)).toEqual(['SAVE_DRAFT', 'CREATE_DRAFT', 'PUBLISH', 'CREATE_DRAFT']);
      expect((await service.listAudit(50, second.version)).map((entry) => entry.action)).toEqual(['SAVE_DRAFT', 'CREATE_DRAFT']);
    });

    it('reloading from YAML does not un-publish the active policy', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      await service.saveDraft(draft.version, ACTORS.editor, rename('Tetap aktif.'));
      await service.publish(draft.version, ACTORS.admin);

      const result = await service.reloadFromYaml(ACTORS.admin);
      expect(result.active_policy).toMatchObject({ source: 'DATABASE', version: 1 });
      expect(registry.policySnapshot()!.response_policy.response_policy.categories.SALES!.messages.id).toBe('Tetap aktif.');
    });
  });

  // --- overview ------------------------------------------------------------------------------

  describe('overview', () => {
    it('hands the dashboard the active state, the form values, the locks and the history at once', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      await service.saveDraft(draft.version, ACTORS.editor, rename('Sedang disiapkan.'));

      const overview = await service.overview();
      expect(overview.active.source).toBe('YAML');
      expect(overview.draft).toMatchObject({ version: 1, status: 'DRAFT' });
      expect(overview.versions).toHaveLength(1);
      expect(overview.locked_invariants.map((invariant) => invariant.id)).toContain('always_forward');
      expect(overview.yaml_defaults!.response_policy.categories.SALES!.messages.id)
        .toBe(overview.editable.response_policy.categories.SALES!.messages.id);
    });

    it('shows the published policy as the form values, with YAML kept alongside as the default', async () => {
      const draft = await service.createDraft(ACTORS.editor);
      await service.saveDraft(draft.version, ACTORS.editor, rename('Sudah tayang.'));
      await service.publish(draft.version, ACTORS.admin);

      const overview = await service.overview();
      expect(overview.active).toMatchObject({ source: 'DATABASE', version: 1 });
      expect(overview.draft).toBeNull();
      expect(overview.editable.response_policy.categories.SALES!.messages.id).toBe('Sudah tayang.');
      expect(overview.yaml_defaults!.response_policy.categories.SALES!.messages.id).not.toBe('Sudah tayang.');
    });
  });
});
