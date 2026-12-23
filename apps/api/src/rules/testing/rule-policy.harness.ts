import { resolve } from 'node:path';
import { RuleCompilerService } from '../rule-compiler.service';
import { RuleFileLoaderService, type LoadedRuleFile } from '../rule-file-loader.service';
import { RuleRegistryService } from '../rule-registry.service';
import { RuleSourceAdapterService } from '../rule-source-adapter.service';
import {
  PolicyNotDraftError,
  type PolicyActor, CategorySwitches,
  type RulePolicyAuditAction,
  type RulePolicyAuditEntry,
  type RulePolicyStoreService,
  type RulePolicyVersionRecord,
  type RulePolicyVersionRow,
} from '../rule-policy-store.service';
import type { PolicyCategory } from '../category-list';
import type { RulePolicySnapshot } from '../rule-policy.schema';

export const RULE_DIR = resolve(__dirname, '../../../../../rule');

/** The committed documents, parsed and validated, as a publishable snapshot. */
export async function loadYamlSnapshot(): Promise<{ snapshot: RulePolicySnapshot; files: LoadedRuleFile[] }> {
  const files = await new RuleFileLoaderService().load(RULE_DIR);
  const adapter = new RuleSourceAdapterService();
  const documents = new Map(files.map((file) => {
    const source = adapter.adapt(file);
    return [source.metadata.kind, source.rawDocument];
  }));
  return {
    files,
    snapshot: {
      categories: documents.get('CATEGORY_POLICY'),
      routing: documents.get('EXECUTABLE'),
      response_policy: documents.get('RESPONSE_POLICY'),
      fallback: documents.get('FALLBACK_POLICY'),
      product_routing: documents.get('PRODUCT_ROUTING'),
      sales_intake: documents.get('SALES_INTAKE'),
    } as RulePolicySnapshot,
  };
}

export const ACTORS = {
  editor: { id: '11111111-1111-1111-1111-111111111111', email: 'editor@integra.test', role: 'RULE_EDITOR' } satisfies PolicyActor,
  admin: { id: '22222222-2222-2222-2222-222222222222', email: 'admin@integra.test', role: 'SUPER_ADMIN' } satisfies PolicyActor,
};

interface StoredRow extends RulePolicyVersionRow { snapshot: RulePolicySnapshot; }

/**
 * rule_policy_versions in memory, holding itself to the same constraints the table does:
 *
 *   - version numbers come from a sequence and are never reused;
 *   - at most one row is PUBLISHED, which is the partial unique index;
 *   - only a DRAFT row is writable, which is the WHERE clause on every UPDATE.
 *
 * A fake that were more permissive than the schema would let a service test pass on behaviour the
 * database would reject, so the constraints are reproduced rather than assumed.
 */
export class InMemoryPolicyStore implements Pick<RulePolicyStoreService,
  'nextVersion' | 'createDraft' | 'saveDraft' | 'discardDraft' | 'publish' | 'findByVersion'
  | 'findPublished' | 'findPublishedOrNull' | 'latestDraft' | 'listVersions' | 'listAudit' | 'recordAudit' | 'categories' | 'syncCategories' | 'setupDone' | 'recordSetup'> {
  readonly rows: StoredRow[] = [];
  readonly audit: RulePolicyAuditEntry[] = [];
  readonly catalog = new Map<string, { label: string; published: boolean; confidential?: boolean; resolvable?: boolean }>();
  readonly setups = new Map<string, number | null>();
  private sequence = 0;
  private clock = 0;

  async categories() { return [...this.catalog].map(([code, row]) => ({ code, ...row, confidential: row.confidential === true })); }

  async syncCategories(categories: readonly PolicyCategory[], state: 'draft' | 'published', switches: readonly CategorySwitches[] = []): Promise<void> {
    for (const { code, label } of categories) {
      const row = this.catalog.get(code);
      if (!row) this.catalog.set(code, { label, published: state === 'published' });
      else if (state === 'published') this.catalog.set(code, { ...row, label, published: true });
      else if (!row.published) row.label = label;
    }
    if (state === 'published') {
      for (const { code, confidential, resolvable } of switches) Object.assign(this.catalog.get(code)!, { confidential, resolvable });
      return;
    }
    for (const [code, row] of this.catalog) if (!row.published && !categories.some((entry) => entry.code === code)) this.catalog.delete(code);
  }

  async setupDone(key: string) { return this.setups.has(key); }
  async recordSetup(key: string, version: number | null) { this.setups.set(key, version); }

  async nextVersion(): Promise<number> { return ++this.sequence; }

  async createDraft(input: {
    version: number; snapshot: RulePolicySnapshot; documentHash: string; note: string; actor: PolicyActor; rolledBackFrom?: number | null;
  }): Promise<RulePolicyVersionRecord> {
    if (this.rows.some((row) => row.version === input.version)) throw new Error(`duplicate version ${input.version}`);
    const now = this.tick();
    const row: StoredRow = {
      id: `policy-${input.version}`, version: input.version, status: 'DRAFT',
      document_hash: input.documentHash, note: input.note,
      created_by: input.actor.id, created_by_email: input.actor.email, created_at: now, updated_at: now,
      published_by: null, published_by_email: null, published_at: null, archived_at: null,
      rolled_back_from: input.rolledBackFrom ?? null,
      snapshot: structuredClone(input.snapshot),
    };
    this.rows.push(row);
    return this.toRecord(row);
  }

  async saveDraft(version: number, input: { snapshot: RulePolicySnapshot; documentHash: string; note?: string }): Promise<RulePolicyVersionRecord | null> {
    const row = this.rows.find((candidate) => candidate.version === version && candidate.status === 'DRAFT');
    if (!row) return null;
    row.snapshot = structuredClone(input.snapshot);
    row.document_hash = input.documentHash;
    if (input.note !== undefined) row.note = input.note;
    row.updated_at = this.tick();
    return this.toRecord(row);
  }

  async discardDraft(version: number): Promise<boolean> {
    const row = this.rows.find((candidate) => candidate.version === version && candidate.status === 'DRAFT');
    if (!row) return false;
    row.status = 'ARCHIVED';
    row.archived_at = this.tick();
    return true;
  }

  async publish(version: number, actor: PolicyActor): Promise<{ published: RulePolicyVersionRecord; previousVersion: number | null }> {
    const draft = this.rows.find((row) => row.version === version && row.status === 'DRAFT');
    if (!draft) throw new PolicyNotDraftError(version);
    const incumbent = this.rows.find((row) => row.status === 'PUBLISHED');
    if (incumbent) {
      incumbent.status = 'ARCHIVED';
      incumbent.archived_at = this.tick();
    }
    draft.status = 'PUBLISHED';
    draft.published_by = actor.id;
    draft.published_by_email = actor.email;
    draft.published_at = this.tick();
    draft.archived_at = null;
    this.assertSinglePublished();
    return { published: this.toRecord(draft), previousVersion: incumbent?.version ?? null };
  }

  async findByVersion(version: number): Promise<RulePolicyVersionRecord | null> {
    const row = this.rows.find((candidate) => candidate.version === version);
    return row ? this.toRecord(row) : null;
  }

  async findPublished(): Promise<RulePolicyVersionRecord | null> {
    this.assertSinglePublished();
    const row = this.rows.find((candidate) => candidate.status === 'PUBLISHED');
    return row ? this.toRecord(row) : null;
  }

  findPublishedOrNull(): Promise<RulePolicyVersionRecord | null> { return this.findPublished(); }

  async latestDraft(): Promise<RulePolicyVersionRecord | null> {
    const drafts = this.rows.filter((row) => row.status === 'DRAFT').sort((left, right) => right.version - left.version);
    return drafts[0] ? this.toRecord(drafts[0]) : null;
  }

  async listVersions(limit = 50): Promise<RulePolicyVersionRow[]> {
    return [...this.rows].sort((left, right) => right.version - left.version).slice(0, limit).map((row) => this.summary(row));
  }

  async listAudit(limit = 100, version?: number): Promise<RulePolicyAuditEntry[]> {
    return this.audit
      .filter((entry) => version === undefined || entry.policy_version === version)
      .slice(-limit).reverse();
  }

  async recordAudit(event: {
    action: RulePolicyAuditAction; actor: PolicyActor;
    policyVersionId?: string | null; policyVersion?: number | null; metadata?: Record<string, unknown>;
  }): Promise<void> {
    this.audit.push({
      id: `audit-${this.audit.length + 1}`,
      policy_version: event.policyVersion ?? null,
      action: event.action,
      actor_email: event.actor.email,
      actor_role: event.actor.role,
      metadata: event.metadata ?? {},
      created_at: this.tick(),
    });
  }

  actions(): RulePolicyAuditAction[] { return this.audit.map((entry) => entry.action); }
  published(): StoredRow[] { return this.rows.filter((row) => row.status === 'PUBLISHED'); }

  private assertSinglePublished() {
    const count = this.rows.filter((row) => row.status === 'PUBLISHED').length;
    if (count > 1) throw new Error(`rule_policy_versions_single_published violated: ${count} published rows`);
  }

  private summary(row: StoredRow): RulePolicyVersionRow {
    const { snapshot, ...rest } = row;
    void snapshot;
    return { ...rest };
  }

  private toRecord(row: StoredRow): RulePolicyVersionRecord {
    return { ...this.summary(row), snapshot: structuredClone(row.snapshot) };
  }

  private tick(): string { return new Date(Date.UTC(2026, 0, 1) + (this.clock += 1000)).toISOString(); }
}

/**
 * A registry wired to the real loader, the real adapter and the real overlay logic, with only
 * the database write-back stubbed out. Constructing a fresh one and calling reload() is how the
 * specs simulate a process restart.
 */
export function buildRegistry(store?: InMemoryPolicyStore, files?: LoadedRuleFile[]): RuleRegistryService {
  const adapter = new RuleSourceAdapterService();
  const loader = files
    ? ({ load: async () => files } as unknown as RuleFileLoaderService)
    : ({ load: () => new RuleFileLoaderService().load(RULE_DIR) } as unknown as RuleFileLoaderService);
  const compiler = {
    compile: (loaded: LoadedRuleFile[]) => loaded.map((file) => adapter.adapt(file)),
    sync: async () => {},
  } as unknown as RuleCompilerService;
  return new RuleRegistryService(loader, compiler, adapter, store as never);
}
