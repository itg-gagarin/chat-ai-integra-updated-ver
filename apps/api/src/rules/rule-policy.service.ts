import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnApplicationBootstrap } from '@nestjs/common';
import { AUDIT_CATEGORY } from '../orchestrator/misconduct-report';
import { QUALITY_SETUP_CODES, QUALITY_SETUP_KEY, withQualitySetup } from './quality-setup';
import { REPORT_SETUP_KEY, withReportSetup } from './report-setup';
import { RuleRegistryService, type ActivePolicyState } from './rule-registry.service';
import {
  PolicyNotDraftError,
  RulePolicyStoreService,
  type PolicyActor,
  type RulePolicyAuditEntry,
  type RulePolicyVersionRecord,
  type RulePolicyVersionRow,
} from './rule-policy-store.service';
import { RuleSourceAdapterService, RuleValidationError, type RuleValidationIssue } from './rule-source-adapter.service';
import { policyCategories } from './category-list';
import { departmentPatch, departmentView, mergeIntoDraft, misconductOwner } from './department-settings';
import { POLICY_DOCUMENT_KEYS, POLICY_DOCUMENT_KIND, type RulePolicySnapshot } from './rule-policy.schema';
import {
  LOCKED_INVARIANTS,
  applyEditablePatch,
  toEditableView,
  type EditablePolicyPatch,
  type EditablePolicyView,
} from './rule-policy.editable';
import { RulePolicySimulatorService, type SimulateInput, type SimulationResult } from './rule-policy-simulator.service';

export interface PolicyVersionSummary extends RulePolicyVersionRow { is_active: boolean; }

export interface PolicyOverview {
  active: ActivePolicyState;
  /** The effective policy, whether it came from the database or from rule/*.yaml. */
  editable: EditablePolicyView;
  /** The committed defaults, so the dashboard can show what "reset to YAML" would mean. */
  yaml_defaults: EditablePolicyView | null;
  draft: PolicyVersionSummary | null;
  locked_invariants: typeof LOCKED_INVARIANTS;
  versions: PolicyVersionSummary[];
}

export interface PolicyVersionDetail extends PolicyVersionSummary {
  editable: EditablePolicyView;
  validation: { valid: boolean; issues: RuleValidationIssue[] };
}

/** What a department admin sees and edits: its own category, with every other one taken out. */
export interface DepartmentSettings {
  code: string;
  policy: EditablePolicyView;
  owns_misconduct: boolean;
  /** Changes when this department's settings do. Sent back on save, so nobody overwrites unseen work. */
  revision: string;
}

/** Who the history names for what the system published by itself. */
const SETUP_ACTOR: PolicyActor = { id: null, email: 'system', role: 'SYSTEM' };

/**
 * The lifecycle of a business-policy edit: draft, validate, simulate, publish, roll back.
 *
 * Three rules shape everything here.
 *
 *  1. Validation is never re-implemented. Every write goes through RuleSourceAdapterService,
 *     which is the same object that validates rule/*.yaml. A dashboard edit cannot be held to a
 *     weaker standard than a committed file, because there is no weaker standard to hold it to.
 *
 *  2. A snapshot is validated and compiled BEFORE it is allowed anywhere near the runtime. If it
 *     will not compile it cannot be saved, so a stored draft is always publishable in principle
 *     and the publish step cannot be the first time a problem is discovered.
 *
 *  3. Activation goes through RuleRegistryService.reload(), the same call the API makes at
 *     startup. Publishing therefore cannot produce a runtime state that a restart would not
 *     reproduce — the two paths are one path.
 */
@Injectable()
export class RulePolicyService implements OnApplicationBootstrap {
  private readonly logger = new Logger(RulePolicyService.name);
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: RulePolicyStoreService,
    private readonly registry: RuleRegistryService,
    private readonly adapter: RuleSourceAdapterService,
    private readonly simulator: RulePolicySimulatorService,
  ) {}

  // --- reading -----------------------------------------------------------------------------

  async overview(): Promise<PolicyOverview> {
    const active = this.registry.activePolicy();
    const effective = this.effectiveSnapshot();
    const yaml = this.registry.yamlPolicySnapshot();
    const [draft, versions] = await Promise.all([this.store.latestDraft(), this.store.listVersions(50)]);
    return {
      active,
      editable: toEditableView(effective),
      yaml_defaults: yaml ? toEditableView(yaml) : null,
      draft: draft ? this.summarise(draft, active) : null,
      locked_invariants: LOCKED_INVARIANTS,
      versions: versions.map((version) => this.summarise(version, active)),
    };
  }

  async listVersions(limit = 50): Promise<PolicyVersionSummary[]> {
    const active = this.registry.activePolicy();
    return (await this.store.listVersions(limit)).map((version) => this.summarise(version, active));
  }

  async getVersion(version: number): Promise<PolicyVersionDetail> {
    const record = await this.require(version);
    return {
      ...this.summarise(record, this.registry.activePolicy()),
      editable: toEditableView(record.snapshot),
      validation: this.validateSnapshot(record.snapshot, record.version),
    };
  }

  listAudit(limit = 100, version?: number): Promise<RulePolicyAuditEntry[]> {
    return this.store.listAudit(limit, version);
  }

  // --- drafting ----------------------------------------------------------------------------

  /**
   * A draft always starts from something that is already known to be valid: the published policy
   * if there is one, the YAML defaults otherwise, an explicitly named earlier version, or — with
   * `from_yaml` — the committed rule/*.yaml documents even while a policy is published. An editor
   * never begins from a blank document, so they cannot arrive at an incomplete one.
   *
   * `from_yaml` exists because a published policy shadows the YAML completely. Without it, a rule
   * change shipped in the repository can only reach the runtime by being retyped into the form,
   * and the parts of a rule document the form does not own could never reach it at all. Seeding
   * from YAML makes a release reproducible: publish it, and the live policy is what the
   * repository says it is.
   */
  async createDraft(
    actor: PolicyActor,
    input: { note?: string; from_version?: number; from_yaml?: boolean } = {},
  ): Promise<PolicyVersionDetail> {
    const existing = await this.store.latestDraft();
    if (existing) {
      throw new ConflictException(`Draft v${existing.version} sudah terbuka. Lanjutkan atau buang draft itu dulu.`);
    }
    if (input.from_yaml && input.from_version !== undefined) {
      throw new BadRequestException('Pilih salah satu sumber draft: berkas aturan atau versi lama, bukan keduanya.');
    }
    const base = input.from_yaml
      ? this.yamlSnapshot()
      : input.from_version === undefined
        ? this.effectiveSnapshot()
        : (await this.require(input.from_version)).snapshot;
    // Refuse to seed from something that would not validate, rather than storing a broken draft.
    const normalised = this.normalise(base, input.from_yaml ? 'berkas aturan' : 'sumber draft', input.from_version ?? 0);
    const version = await this.store.nextVersion();
    const snapshot = this.stamp(normalised, version);
    const record = await this.store.createDraft({
      version,
      snapshot,
      documentHash: this.hash(snapshot),
      note: input.note?.trim() ?? '',
      actor,
    });
    await this.recordDraftCategories(snapshot);
    await this.store.recordAudit({
      action: 'CREATE_DRAFT', actor, policyVersionId: record.id, policyVersion: record.version,
      metadata: {
        from_version: input.from_version ?? null,
        seeded_from: input.from_yaml
          ? 'YAML_FILES'
          : input.from_version === undefined ? this.registry.activePolicy().source : 'VERSION',
      },
    });
    this.logger.log(`Draft v${record.version} created by ${actor.email}`);
    return this.detail(record);
  }

  /**
   * Applies the whitelisted patch and stores the result — but only after the WHOLE resulting
   * snapshot has been validated and compiled. An invalid edit is a 400 with the offending
   * fields; it is never written, so the draft on disk is always a policy that could be published.
   */
  async saveDraft(version: number, actor: PolicyActor, patch: EditablePolicyPatch, note?: string, seen?: string): Promise<PolicyVersionDetail> {
    return this.inTurn(() => this.storeDraft(version, actor, patch, note, seen));
  }

  private async storeDraft(version: number, actor: PolicyActor, patch: EditablePolicyPatch, note?: string, seen?: string): Promise<PolicyVersionDetail> {
    const record = await this.require(version);
    if (record.status !== 'DRAFT') {
      throw new ConflictException(`Versi v${version} berstatus ${record.status} dan tidak bisa diubah. Buat draft baru.`);
    }
    if (seen && new Date(seen).getTime() !== new Date(record.updated_at).getTime()) {
      throw new ConflictException('This draft changed since you opened it, for example because a department saved its settings. Reload the page before saving.');
    }
    await this.assertRemovable(patch.categories?.remove ?? []);
    const next = this.stamp(this.normalise(applyEditablePatch(this.withOptionalDocuments(record.snapshot, patch), patch), `draft v${version}`, version), version);

    const saved = await this.store.saveDraft(version, { snapshot: next, documentHash: this.hash(next), note: note?.trim() });
    if (!saved) throw new ConflictException(`Draft v${version} sudah tidak bisa diubah.`);
    await this.recordDraftCategories(next);
    await this.store.recordAudit({
      action: 'SAVE_DRAFT', actor, policyVersionId: saved.id, policyVersion: saved.version,
      metadata: { changed_documents: this.changedDocuments(record.snapshot, next), note: note?.trim() ?? null },
    });
    return this.detail(saved);
  }

  async validateDraft(version: number, actor: PolicyActor): Promise<{ version: number; valid: boolean; issues: RuleValidationIssue[] }> {
    const record = await this.require(version);
    const result = this.validateSnapshot(record.snapshot, version);
    await this.store.recordAudit({
      action: 'VALIDATE_DRAFT', actor, policyVersionId: record.id, policyVersion: record.version,
      metadata: { valid: result.valid, issue_count: result.issues.length },
    });
    return { version, ...result };
  }

  async simulateDraft(version: number, actor: PolicyActor, input: SimulateInput): Promise<SimulationResult & { version: number }> {
    const record = await this.require(version);
    const result = await this.simulator.simulate(record.snapshot, input);
    await this.store.recordAudit({
      action: 'SIMULATE_DRAFT', actor, policyVersionId: record.id, policyVersion: record.version,
      metadata: { mode: result.mode, category: result.outcome.category, message_length: input.message.length },
    });
    return { version, ...result };
  }

  async discardDraft(version: number, actor: PolicyActor): Promise<{ version: number; discarded: boolean }> {
    const record = await this.require(version);
    if (record.status !== 'DRAFT') throw new ConflictException(`Versi v${version} bukan draft.`);
    const discarded = await this.store.discardDraft(version);
    if (discarded) {
      await this.recordDraftCategories(null);
      await this.store.recordAudit({ action: 'DISCARD_DRAFT', actor, policyVersionId: record.id, policyVersion: version, metadata: {} });
    }
    return { version, discarded };
  }

  // --- activation --------------------------------------------------------------------------

  /**
   * Validate, promote, activate — in that order, and the first step is what makes the other two
   * safe. The registry reload afterwards is the same call `onModuleInit` makes, so what is
   * running now is exactly what would be running after a restart.
   *
   * If the reload fails the row stays PUBLISHED and the process keeps serving its previous
   * in-memory policy; the next restart picks the new one up. That is the honest failure mode for
   * a persisted decision, and it is reported rather than swallowed.
   */
  publish(version: number, actor: PolicyActor, note?: string) {
    return this.inTurn(() => this.promote(version, actor, note));
  }

  private async promote(version: number, actor: PolicyActor, note?: string, metadata: Record<string, unknown> = {}): Promise<{ version: number; active: ActivePolicyState; previous_version: number | null }> {
    const record = await this.require(version);
    if (record.status !== 'DRAFT') {
      throw new ConflictException(`Hanya draft yang bisa dipublikasikan. Versi v${version} berstatus ${record.status}.`);
    }
    this.normalise(record.snapshot, `draft v${version}`, version);

    let promoted: { published: RulePolicyVersionRecord; previousVersion: number | null };
    try {
      promoted = await this.store.publish(version, actor);
    } catch (error) {
      if (error instanceof PolicyNotDraftError) throw new ConflictException(error.message);
      throw error;
    }

    const previousHash = promoted.previousVersion === null
      ? null
      : (await this.store.findByVersion(promoted.previousVersion))?.document_hash ?? null;
    await this.store.recordAudit({
      action: 'PUBLISH', actor, policyVersionId: promoted.published.id, policyVersion: version,
      metadata: {
        previous_version: promoted.previousVersion,
        document_hash: promoted.published.document_hash,
        // Publishing a policy identical to the incumbent is legal but worth recording, because
        // it is usually a sign the editor's change did not land where they thought it did.
        unchanged: previousHash !== null && previousHash === promoted.published.document_hash,
        note: note?.trim() ?? null,
        ...metadata,
      },
    });

    const active = await this.activate(`publish v${version}`);
    this.logger.log(`Policy v${version} published by ${actor.email} (previous: ${promoted.previousVersion ?? 'YAML'})`);
    return { version, active, previous_version: promoted.previousVersion };
  }

  /**
   * Rolling back publishes a NEW version whose content is copied from the target, rather than
   * resurrecting the old row. History stays append-only: "what was live at 14:00 on Tuesday" has
   * one answer forever, and the rollback itself is a visible event with its own version number.
   */
  rollback(targetVersion: number, actor: PolicyActor, note?: string) {
    return this.inTurn(() => this.restore(targetVersion, actor, note));
  }

  private async restore(targetVersion: number, actor: PolicyActor, note?: string): Promise<{ version: number; rolled_back_from: number; active: ActivePolicyState }> {
    const target = await this.require(targetVersion);
    const active = this.registry.activePolicy();
    if (active.source === 'DATABASE' && active.version === targetVersion) {
      throw new ConflictException(`Versi v${targetVersion} sudah aktif.`);
    }
    const open = await this.store.latestDraft();
    if (open) throw new ConflictException(`Draft v${open.version} masih terbuka. Buang atau publikasikan draft itu sebelum rollback.`);

    // Validated before a version number is drawn, so a rejected rollback leaves no gap behind.
    const normalised = this.normalise(await this.keepConfidential(target.snapshot), `versi v${targetVersion}`, targetVersion);
    const version = await this.store.nextVersion();
    const snapshot = this.stamp(normalised, version);
    const draft = await this.store.createDraft({
      version,
      snapshot,
      documentHash: this.hash(snapshot),
      note: note?.trim() || `Rollback ke v${targetVersion}`,
      actor,
      rolledBackFrom: targetVersion,
    });

    const promoted = await this.store.publish(draft.version, actor);
    await this.store.recordAudit({
      action: 'ROLLBACK', actor, policyVersionId: promoted.published.id, policyVersion: draft.version,
      metadata: { rolled_back_from: targetVersion, previous_version: promoted.previousVersion, note: note?.trim() ?? null },
    });

    const nextActive = await this.activate(`rollback to v${targetVersion}`);
    this.logger.log(`Policy rolled back to v${targetVersion} as v${draft.version} by ${actor.email}`);
    return { version: draft.version, rolled_back_from: targetVersion, active: nextActive };
  }

  // --- one department ------------------------------------------------------------------------

  departmentSettings(code: string): DepartmentSettings {
    const view = toEditableView(this.effectiveSnapshot());
    if (code === 'OTHERS' || !view.categories.definitions[code]) throw new NotFoundException(`${code} is not a published category`);
    const owns = misconductOwner(view) === code;
    return {
      code, policy: departmentView(view, code), owns_misconduct: owns,
      revision: this.adapter.hashDocument(departmentPatch(view as EditablePolicyPatch, code, owns)),
    };
  }

  /**
   * Saves one department's settings and publishes them as a new version: the department answers
   * for its own part, so nobody has to approve it. Everything is validated as a whole first, the
   * version stays in the history, and a super admin can roll it back.
   */
  saveDepartmentSettings(code: string, actor: PolicyActor, patch: EditablePolicyPatch, revision: string): Promise<DepartmentSettings> {
    return this.inTurn(async () => {
      const current = this.departmentSettings(code);
      if (current.revision !== revision) throw new ConflictException('Somebody else saved these settings in the meantime. Reload the page to see them.');
      const live = this.effectiveSnapshot();
      const own = departmentPatch(patch, code, current.owns_misconduct);
      const next = this.normalise(applyEditablePatch(live, own), code, 0);
      if (this.hash(next) === this.hash(live)) return current;

      await this.publishDirectly(next, live, actor, `Department settings: ${code}`, { department: code }, [code]);
      return this.departmentSettings(code);
    });
  }

  /**
   * Publishes the HR and Internal Audit set-up (report-setup.ts) over the live policy, once. A
   * policy without an active Internal Audit is left alone, and tried again at the next start. When
   * anything fails the running policy stays as it is, and so does the assistant.
   */
  async onApplicationBootstrap(): Promise<void> {
    if (this.registry.activePolicy().source !== 'DATABASE') return;
    // One after the other: each builds on the policy the one before it published.
    for (const [name, apply] of [['HR and Internal Audit', () => this.applyReportSetup()], ['answer quality', () => this.applyQualitySetup()]] as const) {
      try {
        await apply();
      } catch (error) {
        this.logger.error(`The ${name} set-up was not applied: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  applyReportSetup(): Promise<number | null> {
    return this.applyOnce(REPORT_SETUP_KEY, withReportSetup, 'Penyiapan HR dan Internal Audit', ['HR', AUDIT_CATEGORY]);
  }

  /** What the reading of all conversations changed (quality-setup.ts). */
  applyQualitySetup(): Promise<number | null> {
    return this.applyOnce(QUALITY_SETUP_KEY, withQualitySetup, 'Perbaikan mutu jawaban', QUALITY_SETUP_CODES);
  }

  private applyOnce(
    key: string, change: (live: RulePolicySnapshot) => RulePolicySnapshot | null, note: string, codes: readonly string[],
  ): Promise<number | null> {
    return this.inTurn(async () => {
      if (await this.store.setupDone(key)) return null;
      const live = this.effectiveSnapshot();
      const changed = change(live);
      if (!changed) return null;
      const next = this.normalise(changed, codes.join(', '), 0);
      const version = this.hash(next) === this.hash(live) ? null : await this.publishDirectly(next, live, SETUP_ACTOR, note, { setup: key }, codes);
      await this.store.recordSetup(key, version);
      return version;
    });
  }

  /** Publishes a finished policy without anybody's draft, and takes the change into the draft that is open. */
  private async publishDirectly(
    next: RulePolicySnapshot, live: RulePolicySnapshot, actor: PolicyActor, note: string, metadata: Record<string, unknown>, codes: readonly string[],
  ): Promise<number> {
    const version = await this.store.nextVersion();
    const snapshot = this.stamp(next, version);
    const open = await this.store.latestDraft();
    await this.store.createDraft({ version, snapshot, documentHash: this.hash(snapshot), note, actor });
    try {
      await this.promote(version, actor, undefined, metadata);
    } catch (error) {
      // Never leave it behind as if somebody had a draft open.
      await this.store.discardDraft(version);
      throw error;
    }
    if (open) {
      for (const code of codes) {
        const draft = await this.store.findByVersion(open.version);
        if (draft) await this.carryIntoDraft(this.hydrate(draft), live, snapshot, code);
      }
    }
    return version;
  }

  /** The change is live either way; a draft it no longer fits is left as it was, and that is logged. */
  private async carryIntoDraft(draft: RulePolicyVersionRecord, before: RulePolicySnapshot, after: RulePolicySnapshot, code: string): Promise<void> {
    try {
      const merged = mergeIntoDraft(before, after, draft.snapshot, code);
      if (!merged) return;
      const next = this.stamp(this.normalise(merged, `draft v${draft.version}`, draft.version), draft.version);
      if (this.hash(next) !== this.hash(draft.snapshot)) await this.store.saveDraft(draft.version, { snapshot: next, documentHash: this.hash(next) });
    } catch (error) {
      this.logger.warn(`Draft v${draft.version} did not take over the ${code} settings: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Re-reads rule/*.yaml. A published policy still wins afterwards; this does not un-publish. */
  async reloadFromYaml(actor: PolicyActor) {
    const result = await this.registry.reload(true);
    await this.store.recordAudit({
      action: 'YAML_RELOAD', actor,
      policyVersion: result.active_policy.version,
      metadata: { rule_count: result.rule_count, active_source: result.active_policy.source },
    });
    return result;
  }

  // --- internals ---------------------------------------------------------------------------

  /** One change to the policy at a time: two departments saving together must both be kept. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async activate(reason: string): Promise<ActivePolicyState> {
    const result = await this.registry.reload(true);
    const active = result.active_policy;
    if (active.degraded_reason) {
      this.logger.error(`Runtime is degraded after ${reason}: ${active.degraded_reason}`);
    }
    return active;
  }

  /**
   * Gives a draft the optional documents it is about to be edited through.
   *
   * A draft created before `sales_intake` joined the snapshot does not carry it, and the patch
   * that edits it would then apply to nothing — the save would report success and change
   * nothing, which is the worst of both answers. Seeding the document from the committed YAML
   * first is the same thing the runtime does for such a version, so the editor starts from
   * exactly what that version is running.
   */
  private withOptionalDocuments(snapshot: RulePolicySnapshot, patch: EditablePolicyPatch): RulePolicySnapshot {
    if (!patch.sales_intake || snapshot.sales_intake) return snapshot;
    const yaml = this.registry.yamlPolicySnapshot()?.sales_intake;
    if (!yaml) return snapshot;
    return { ...snapshot, sales_intake: structuredClone(yaml) };
  }

  /**
   * A category made confidential stays so through a rollback. The older version did not decide to
   * open it, it only predates the switch; opening it takes a publish that says so.
   */
  private async keepConfidential(snapshot: RulePolicySnapshot): Promise<RulePolicySnapshot> {
    const closed = new Set((await this.store.categories()).filter((entry) => entry.confidential).map((entry) => entry.code));
    if (!closed.size) return snapshot;
    const next = structuredClone(snapshot);
    for (const rule of next.routing.routing.rules) {
      if (closed.has(rule.category)) { rule.confidential = true; rule.forward.pic_category = rule.category; }
    }
    return next;
  }

  /** Rows for the draft's categories, so their PICs can be added before publishing. Null: no draft. */
  private async recordDraftCategories(draft: RulePolicySnapshot | null): Promise<void> {
    const live = policyCategories(this.registry.policySnapshot()?.categories);
    const drafted = draft ? policyCategories(draft.categories) : [];
    await this.store.syncCategories([...live, ...drafted.filter((entry) => !live.some((known) => known.code === entry.code))], 'draft');
  }

  /** Once published, messages may be filed under a code, so it is archived rather than taken out. */
  private async assertRemovable(codes: readonly string[]): Promise<void> {
    if (!codes.length) return;
    const published = (await this.store.categories()).filter((entry) => entry.published && codes.includes(entry.code));
    if (published.length) {
      throw new BadRequestException(`${published.map((entry) => entry.code).join(', ')} pernah dipublikasikan, jadi hanya bisa diarsipkan.`);
    }
  }

  private effectiveSnapshot(): RulePolicySnapshot {
    const snapshot = this.registry.policySnapshot();
    if (!snapshot) {
      throw new BadRequestException('Kebijakan aktif belum dimuat. Jalankan reload dari YAML terlebih dahulu.');
    }
    return snapshot;
  }

  /**
   * The committed rule/*.yaml documents as they are on disk right now, regardless of what is
   * published. Read straight from the registry, so a stale copy is impossible: if the files on
   * disk changed since the last reload, that reload is what this reflects.
   */
  private yamlSnapshot(): RulePolicySnapshot {
    const snapshot = this.registry.yamlPolicySnapshot();
    if (!snapshot) {
      throw new BadRequestException('Berkas aturan belum dimuat. Jalankan reload dari YAML terlebih dahulu.');
    }
    return snapshot;
  }

  private validateSnapshot(snapshot: unknown, version: number): { valid: boolean; issues: RuleValidationIssue[] } {
    try {
      this.adapter.adaptSnapshot(snapshot, { version });
      return { valid: true, issues: [] };
    } catch (error) {
      if (error instanceof RuleValidationError) return { valid: false, issues: error.issues };
      return { valid: false, issues: [{ document: 'snapshot', path: '', message: error instanceof Error ? error.message : String(error) }] };
    }
  }

  /**
   * Validates and compiles, then returns the PARSED documents rather than the input.
   *
   * Storing the parsed form is what makes "validated before it is written" mean something at the
   * byte level: defaults are materialised, so the row on disk is exactly what the runtime will
   * compile later, not something that merely would have parsed into it. It is also the single
   * place a 400 is raised for a policy, so every write path reports a violation identically.
   */
  private normalise(snapshot: RulePolicySnapshot, label: string, version: number): RulePolicySnapshot {
    try {
      const sources = this.adapter.adaptSnapshot(snapshot, { version });
      const byKind = new Map(sources.map((source) => [source.metadata.kind, source.rawDocument]));
      return Object.fromEntries(
        POLICY_DOCUMENT_KEYS.map((key) => [key, byKind.get(POLICY_DOCUMENT_KIND[key])]),
      ) as RulePolicySnapshot;
    } catch (error) {
      const issues = error instanceof RuleValidationError
        ? error.issues
        : [{ document: 'snapshot', path: '', message: error instanceof Error ? error.message : String(error) }];
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        message: `Kebijakan pada ${label} melanggar aturan yang dikunci dan tidak disimpan.`,
        issues,
      });
    }
  }

  /** Marks each document with the version it belongs to, so provenance shows up in rule sources. */
  private stamp(snapshot: RulePolicySnapshot, version: number): RulePolicySnapshot {
    for (const key of POLICY_DOCUMENT_KEYS) {
      (snapshot[key] as { version: unknown }).version = `db.${version}`;
    }
    return snapshot;
  }

  /**
   * Identifies the POLICY, not the row. The `version` stamp is excluded, so two versions holding
   * the same wording hash the same — which is what makes "this publish changed nothing" and
   * "these documents were edited" answerable at all.
   */
  private hash(snapshot: RulePolicySnapshot): string {
    return this.adapter.hashDocument(POLICY_DOCUMENT_KEYS.map((key) => this.withoutStamp(snapshot[key])));
  }

  private changedDocuments(before: RulePolicySnapshot, after: RulePolicySnapshot): string[] {
    return POLICY_DOCUMENT_KEYS.filter((key) =>
      this.adapter.hashDocument(this.withoutStamp(before[key])) !== this.adapter.hashDocument(this.withoutStamp(after[key])));
  }

  private withoutStamp(document: unknown): unknown {
    const { version, ...rest } = document as Record<string, unknown>;
    void version;
    return rest;
  }

  private async require(version: number): Promise<RulePolicyVersionRecord> {
    const record = await this.store.findByVersion(version);
    if (!record) throw new NotFoundException(`Versi kebijakan v${version} tidak ditemukan`);
    return this.hydrate(record);
  }

  /**
   * Fills in documents a stored version predates.
   *
   * A version published before product routing existed genuinely has no product document, and
   * rewriting its stored JSON would falsify what was published that day. Instead the gap is filled
   * on read from the YAML bootstrap — the same default a database with nothing published at all
   * would run. The effect is that an old version stays valid, viewable, publishable and
   * roll-back-able, and rolling back to it restores the product defaults rather than failing.
   */
  private hydrate(record: RulePolicyVersionRecord): RulePolicyVersionRecord {
    const missing = POLICY_DOCUMENT_KEYS.filter((key) => record.snapshot[key] === undefined || record.snapshot[key] === null);
    if (!missing.length) return record;

    const yaml = this.registry.yamlPolicySnapshot();
    if (!yaml) return record;
    const snapshot = { ...record.snapshot };
    for (const key of missing) {
      if (yaml[key] === undefined) continue;
      (snapshot as Record<string, unknown>)[key] = structuredClone(yaml[key]);
      this.logger.log(`Policy v${record.version} predates the ${key} document; using the rule/*.yaml default for it`);
    }
    return { ...record, snapshot: snapshot as typeof record.snapshot };
  }

  private detail(record: RulePolicyVersionRecord): PolicyVersionDetail {
    return {
      ...this.summarise(record, this.registry.activePolicy()),
      editable: toEditableView(record.snapshot),
      validation: this.validateSnapshot(record.snapshot, record.version),
    };
  }

  /** History rows never carry their documents: the list view is metadata, not four JSONB blobs. */
  private summarise(row: RulePolicyVersionRow, active: ActivePolicyState): PolicyVersionSummary {
    const { snapshot, ...summary } = row as RulePolicyVersionRow & { snapshot?: unknown };
    void snapshot;
    return { ...summary, is_active: active.source === 'DATABASE' && active.version === row.version };
  }
}
