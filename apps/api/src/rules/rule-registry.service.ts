import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import type { CompiledRule, RuleSourceMetadata } from '@integra/shared';
import { categorySwitches, policyCategories } from './category-list';
import { RuleCompilerService } from './rule-compiler.service';
import { RuleFileLoaderService } from './rule-file-loader.service';
import { RulePolicyStoreService } from './rule-policy-store.service';
import { RuleSourceAdapterService, type AdaptedRuleSource } from './rule-source-adapter.service';
import { POLICY_DOCUMENT_KEYS, type PolicyDocumentKey, type RulePolicySnapshot } from './rule-policy.schema';

/** Which snapshot document a loaded source kind corresponds to. */
const KIND_FOR_DOCUMENT: Record<PolicyDocumentKey, RuleSourceMetadata['kind']> = {
  categories: 'CATEGORY_POLICY',
  routing: 'EXECUTABLE',
  response_policy: 'RESPONSE_POLICY',
  fallback: 'FALLBACK_POLICY',
  product_routing: 'PRODUCT_ROUTING',
  sales_intake: 'SALES_INTAKE',
};

const OVERLAID_KINDS = new Set<RuleSourceMetadata['kind']>(Object.values(KIND_FOR_DOCUMENT));

/** What the runtime is currently executing, and where it came from. */
export interface ActivePolicyState {
  source: 'YAML' | 'DATABASE';
  version: number | null;
  document_hash: string | null;
  published_at: string | null;
  published_by_email: string | null;
  /** Set when a published policy existed but could not be compiled, so YAML is running instead. */
  degraded_reason: string | null;
}

@Injectable()
export class RuleRegistryService implements OnModuleInit {
  private readonly logger = new Logger(RuleRegistryService.name);
  private rules: CompiledRule[] = [];
  private sources: RuleSourceMetadata[] = [];
  private policies = new Map<RuleSourceMetadata['kind'], unknown>();
  /** The committed defaults, kept alongside the effective policy so "reset to YAML" is possible. */
  private yamlPolicies = new Map<RuleSourceMetadata['kind'], unknown>();
  private active: ActivePolicyState = { source: 'YAML', version: null, document_hash: null, published_at: null, published_by_email: null, degraded_reason: null };

  /**
   * The adapter and the policy store are optional so the registry can still be constructed with
   * nothing but a loader and a compiler — the shape the YAML-only specs use. Nest always supplies
   * all four; without the store there is no database policy to overlay in the first place.
   */
  constructor(
    private readonly loader: RuleFileLoaderService,
    private readonly compiler: RuleCompilerService,
    @Optional() private readonly adapter?: RuleSourceAdapterService,
    @Optional() private readonly policyStore?: RulePolicyStoreService,
  ) {}

  async onModuleInit() {
    if (process.env.RULES_RELOAD_ON_START !== 'false') await this.reload(true);
  }

  list(): CompiledRule[] { return this.rules.map((rule) => structuredClone(rule)); }
  listSources(): RuleSourceMetadata[] { return this.sources.map((source) => ({ ...source })); }
  find(id: string): CompiledRule | undefined { const rule = this.rules.find((candidate) => candidate.id === id); return rule ? structuredClone(rule) : undefined; }
  forPhase(phase: string): CompiledRule[] { return this.rules.filter((rule) => rule.enabled && rule.phase === phase).map((rule) => structuredClone(rule)); }
  getPolicy<T = unknown>(kind: RuleSourceMetadata['kind']): T | undefined {
    const policy = this.policies.get(kind);
    return policy === undefined ? undefined : structuredClone(policy) as T;
  }

  activePolicy(): ActivePolicyState { return { ...this.active }; }

  /** The effective policy snapshot: the published policy if there is one, else the YAML. */
  policySnapshot(): RulePolicySnapshot | null { return this.snapshotFrom(this.policies); }

  /** The committed rule/*.yaml documents, whatever is currently published. */
  yamlPolicySnapshot(): RulePolicySnapshot | null { return this.snapshotFrom(this.yamlPolicies); }

  async validate() {
    const files = await this.loader.load();
    const sources = this.compiler.compile(files);
    return { valid: true, sources: sources.map((source) => source.metadata), rules: sources.flatMap((source) => source.rules) };
  }

  /**
   * Load YAML, then let a published database policy overlay it.
   *
   * The order matters and is the whole design: YAML is the bootstrap default and always loads, so
   * pic.yaml — which a published policy deliberately does not carry — stays available and the
   * runtime still works on a database that has never been published to. A PUBLISHED policy then
   * replaces the documents it owns. That is the same code path on startup as on a manual
   * reload as on a publish, so "does it survive a restart?" and "does it take effect now?" have
   * one answer rather than two.
   *
   * If the published policy will not compile — a hand-edited row, a restored backup from an
   * older schema — the runtime keeps the YAML and says so in `activePolicy().degraded_reason`
   * rather than starting with no rules at all.
   */
  async reload(syncDatabase = true) {
    const files = await this.loader.load();
    const compiled = this.compiler.compile(files);
    if (syncDatabase) await this.compiler.sync(compiled, files);

    const yamlPolicies = new Map(compiled.map((source) => [source.metadata.kind, source.rawDocument]));
    let effective = compiled;
    let active: ActivePolicyState = { source: 'YAML', version: null, document_hash: null, published_at: null, published_by_email: null, degraded_reason: null };

    const published = this.adapter ? await this.policyStore?.findPublishedOrNull() : null;
    if (published) {
      try {
        const snapshot = this.hydrate(published.snapshot, yamlPolicies);
        const overlay = this.adapter!.adaptSnapshot(snapshot, { version: published.version });
        effective = this.overlay(compiled, overlay);
        active = {
          source: 'DATABASE', version: published.version, document_hash: published.document_hash,
          published_at: published.published_at, published_by_email: published.published_by_email, degraded_reason: null,
        };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.error(`Published rule policy v${published.version} failed validation; continuing on rule/*.yaml: ${reason}`);
        active = { ...active, degraded_reason: `published policy v${published.version} is invalid: ${reason}` };
      }
    }

    const nextRules = this.deduplicate(effective.flatMap((source) => source.rules).sort((a, b) => b.priority - a.priority));
    const nextSources = effective.map((source) => source.metadata);
    const nextPolicies = new Map(effective.map((source) => [source.metadata.kind, source.rawDocument]));

    // Before activation: the classifier must never answer with a category the database refuses.
    if (syncDatabase && this.policyStore) {
      try {
        await this.policyStore.syncCategories(policyCategories(nextPolicies.get('CATEGORY_POLICY') as never), 'published',
          // The YAML rules know no confidential category, and running on them is a fallback: it must
          // not open one up.
          active.source === 'DATABASE' ? categorySwitches(nextPolicies.get('EXECUTABLE') as never) : []);
      } catch (error) {
        this.logger.error(`Could not record the policy's categories: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    // Everything above is computed off to the side; activation is these assignments with no
    // await between them, so no request can observe a half-applied policy.
    this.rules = nextRules;
    this.sources = nextSources;
    this.policies = nextPolicies;
    this.yamlPolicies = yamlPolicies;
    this.active = active;

    this.logger.log(`Loaded ${this.rules.length} executable rules from ${this.sources.length} sources (policy source: ${active.source}${active.version ? ` v${active.version}` : ''})`);
    return { sources: this.sources, rule_count: this.rules.length, active_policy: this.activePolicy() };
  }

  /**
   * A version published before a document existed carries null for it. Filling that from the YAML
   * that was just loaded is what keeps such a version runnable: the alternative is that adding a
   * new policy document silently degrades every already-published policy to YAML on the next
   * restart, which would be an outage caused by a migration.
   */
  private hydrate(snapshot: RulePolicySnapshot, yaml: Map<RuleSourceMetadata['kind'], unknown>): RulePolicySnapshot {
    const missing = POLICY_DOCUMENT_KEYS.filter((key) => snapshot[key] === undefined || snapshot[key] === null);
    if (!missing.length) return snapshot;
    const hydrated = { ...snapshot } as Record<string, unknown>;
    for (const key of missing) {
      const fallback = yaml.get(KIND_FOR_DOCUMENT[key]);
      if (fallback === undefined) continue;
      hydrated[key] = structuredClone(fallback);
      this.logger.log(`Published policy predates the ${key} document; using the rule/*.yaml default for it`);
    }
    return hydrated as RulePolicySnapshot;
  }

  /** Replaces the documents a published policy owns; every other source is left alone. */
  private overlay(base: AdaptedRuleSource[], published: AdaptedRuleSource[]): AdaptedRuleSource[] {
    const replaced = published.map((source) => source.metadata.kind);
    const kept = base.filter((source) => !OVERLAID_KINDS.has(source.metadata.kind) || !replaced.includes(source.metadata.kind));
    return [...kept, ...published];
  }

  private snapshotFrom(policies: Map<RuleSourceMetadata['kind'], unknown>): RulePolicySnapshot | null {
    const entries = POLICY_DOCUMENT_KEYS.map((key) => [key, policies.get(KIND_FOR_DOCUMENT[key])] as const);
    if (entries.some(([, document]) => document === undefined)) return null;
    return structuredClone(Object.fromEntries(entries)) as RulePolicySnapshot;
  }

  private deduplicate(rules: CompiledRule[]): CompiledRule[] {
    const registry = new Map<string, CompiledRule>();
    for (const rule of rules) if (!registry.has(rule.id)) registry.set(rule.id, rule);
    return [...registry.values()];
  }
}
