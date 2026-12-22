import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { RuleYamlSchema, type CompiledRule, type RuleSourceMetadata } from '@integra/shared';
import type { LoadedRuleFile } from './rule-file-loader.service';
import {
  CategoryPolicySchema,
  FallbackPolicySchema,
  PicRegistrySchema,
  OPTIONAL_POLICY_DOCUMENT_KEYS,
  POLICY_DOCUMENT_KEYS,
  POLICY_DOCUMENT_SOURCE_FILE,
  ProductRoutingSchema,
  ResponsePolicySchema,
  RoutingRuleSchema,
  RoutingSchema,
  SalesIntakeSchema,
  VersionSchema,
  policyConsistencyIssues,
  type PolicyDocumentKey,
} from './rule-policy.schema';

export interface AdaptedRuleSource { metadata: RuleSourceMetadata; rules: CompiledRule[]; rawDocument: unknown; }

/** One field-level complaint, in the shape the dashboard renders next to the offending input. */
export interface RuleValidationIssue { document: string; path: string; message: string; }

export class RuleValidationError extends Error {
  constructor(readonly issues: RuleValidationIssue[], message?: string) {
    super(message ?? issues.map((issue) => `${issue.document}${issue.path ? ` ${issue.path}` : ''}: ${issue.message}`).join('; '));
    this.name = 'RuleValidationError';
  }
}

@Injectable()
export class RuleSourceAdapterService {
  adapt(file: LoadedRuleFile): AdaptedRuleSource {
    const root = this.asRecord(file.document, file.sourceFile);
    const version = String(VersionSchema.parse(root).version);
    let kind: RuleSourceMetadata['kind'];
    let rules: CompiledRule[] = [];
    let rawDocument: unknown = file.document;

    if ('routing' in root) {
      kind = 'EXECUTABLE';
      const parsed = this.parseWithPath(RoutingSchema, root, file.sourceFile);
      rawDocument = parsed;
      rules = parsed.routing.rules.map((rule, index) => this.compileRouting(rule, index, version, file));
    } else if ('categories' in root) {
      kind = 'CATEGORY_POLICY';
      rawDocument = this.parseWithPath(CategoryPolicySchema, root, file.sourceFile);
    } else if ('pic' in root) {
      kind = 'PIC_REGISTRY';
      rawDocument = this.parseWithPath(PicRegistrySchema, root, file.sourceFile);
    } else if ('response_policy' in root) {
      kind = 'RESPONSE_POLICY';
      rawDocument = this.parseWithPath(ResponsePolicySchema, root, file.sourceFile);
    } else if ('fallback' in root) {
      kind = 'FALLBACK_POLICY';
      rawDocument = this.parseWithPath(FallbackPolicySchema, root, file.sourceFile);
    } else if ('product_routing' in root) {
      kind = 'PRODUCT_ROUTING';
      rawDocument = this.parseWithPath(ProductRoutingSchema, root, file.sourceFile);
    } else if ('sales_intake' in root) {
      kind = 'SALES_INTAKE';
      rawDocument = this.parseWithPath(SalesIntakeSchema, root, file.sourceFile);
    } else if ('id' in root && 'conditions' in root && 'actions' in root) {
      kind = 'EXECUTABLE';
      const normalized = this.parseWithPath(RuleYamlSchema, root, file.sourceFile);
      rules = [this.withMetadata(normalized, file, 'normalized')];
    } else {
      throw new Error(`Unsupported rule schema in ${file.sourceFile}: expected one of categories/routing/pic/response_policy/fallback/product_routing/sales_intake or normalized rule`);
    }

    return {
      metadata: {
        source_file: file.sourceFile, source_hash: file.sourceHash, loaded_at: file.loadedAt,
        rule_version: version, rule_set: file.sourceFile.replace(/\.(yaml|yml)$/i, ''), kind, valid: true, rule_count: rules.length,
      },
      rules,
      rawDocument,
    };
  }

  /**
   * Validates and compiles a whole database-held policy snapshot through the very same path a
   * YAML file takes: every document is wrapped as a synthetic LoadedRuleFile and handed to
   * `adapt`. There is therefore no second copy of the invariants for the database to drift from
   * — a snapshot the dashboard published is held to exactly what `rule/*.yaml` is held to.
   *
   * Throws RuleValidationError, whose per-field issues become the 400 body of a save or publish.
   */
  adaptSnapshot(snapshot: unknown, options: { version: number; loadedAt?: string }): AdaptedRuleSource[] {
    const documents = this.asRecord(snapshot, 'policy snapshot');
    const loadedAt = options.loadedAt ?? new Date().toISOString();
    const issues: RuleValidationIssue[] = [];
    const sources: AdaptedRuleSource[] = [];

    for (const key of POLICY_DOCUMENT_KEYS) {
      const document = documents[key];
      if (document === undefined || document === null) {
        // Optional documents joined the snapshot after versions had been published; a version
        // without one runs on the committed YAML rather than being reported as broken.
        if (!OPTIONAL_POLICY_DOCUMENT_KEYS.includes(key)) {
          issues.push({ document: key, path: '', message: 'document is missing from the policy snapshot' });
        }
        continue;
      }
      try {
        sources.push(this.adapt(this.asSyntheticFile(key, document, options.version, loadedAt)));
      } catch (error) {
        issues.push(...this.toIssues(key, error));
      }
    }

    // A snapshot whose routing document parsed but named the wrong root key would silently
    // compile to zero rules, so the kind mix is checked rather than assumed.
    if (!issues.length) {
      const kinds = sources.map((source) => source.metadata.kind);
      for (const [key, expected] of Object.entries(EXPECTED_KIND) as Array<[PolicyDocumentKey, RuleSourceMetadata['kind']]>) {
        if (OPTIONAL_POLICY_DOCUMENT_KEYS.includes(key) && documents[key] == null) continue;
        if (!kinds.includes(expected)) issues.push({ document: key, path: '', message: `document does not describe a ${expected}` });
      }
    }

    if (!issues.length) issues.push(...this.consistencyIssues(sources));

    if (issues.length) throw new RuleValidationError(issues);
    return sources;
  }

  /** Categories that one document has and another does not, and a checklist that could not be asked; empty when they agree. */
  consistencyIssues(sources: readonly AdaptedRuleSource[]): RuleValidationIssue[] {
    const document = (kind: RuleSourceMetadata['kind']) => sources.find((source) => source.metadata.kind === kind)?.rawDocument;
    const categories = document('CATEGORY_POLICY');
    // The normalized rule format shares the EXECUTABLE kind but has no routing block.
    const routing = sources.map((source) => source.rawDocument).find((raw) => Boolean((raw as { routing?: unknown })?.routing));
    const response = document('RESPONSE_POLICY');
    if (!categories || !routing || !response) return [];
    return policyConsistencyIssues({ categories, routing, response_policy: response, sales_intake: document('SALES_INTAKE') } as Parameters<typeof policyConsistencyIssues>[0]);
  }

  /**
   * The identity of a database document, used the way a file's sha256 is used: `compiled_rules`
   * keys on it, and a snapshot that did not change re-uses its own row instead of archiving it.
   */
  hashDocument(document: unknown): string {
    return createHash('sha256').update(stableStringify(document)).digest('hex');
  }

  private asSyntheticFile(key: PolicyDocumentKey, document: unknown, version: number, loadedAt: string): LoadedRuleFile {
    return {
      absolutePath: `db://rule_policy_versions/${version}/${key}`,
      sourceFile: POLICY_DOCUMENT_SOURCE_FILE[key],
      sourceHash: this.hashDocument(document),
      // Nothing serialises a database policy back to YAML: the runtime consumes the parsed
      // document, and rule_policy_versions is the record of what was published.
      rawYaml: '',
      document,
      loadedAt,
    };
  }

  private toIssues(document: string, error: unknown): RuleValidationIssue[] {
    if (error instanceof RuleValidationError) return error.issues.map((issue) => ({ ...issue, document }));
    return [{ document, path: '', message: error instanceof Error ? error.message : String(error) }];
  }

  /**
   * One executable rule per category. The auto-reply action comes before the PIC hand-off: the
   * sender is answered — with the PIC's contact inside that answer — before the content is
   * forwarded.
   */
  private compileRouting(rule: z.infer<typeof RoutingRuleSchema>, index: number, version: string, file: LoadedRuleFile): CompiledRule {
    const actions: Array<{ type: string; payload: Record<string, unknown> }> = [
      rule.auto_reply
        ? { type: 'SEND_AUTO_REPLY', payload: { category: rule.category } }
        : { type: 'NO_AUTO_REPLY', payload: { category: rule.category, reason: 'category_has_no_auto_reply' } },
    ];
    if (rule.special_action === 'MANUAL_REVIEW') {
      actions.push({ type: 'MANUAL_REVIEW', payload: { category: rule.category } });
    }
    if (rule.forward.enabled) {
      actions.push({ type: 'SET_PIC', payload: { pic_category: rule.forward.pic_category, include_pic_contact: rule.include_pic_contact } });
    }
    return this.withMetadata(RuleYamlSchema.parse({
      id: rule.id, name: rule.id, type: 'ROUTING', phase: 'POST_CLASSIFICATION',
      priority: 500 - index, stop_on_match: true,
      conditions: [{ field: 'category', operator: 'equals', value: rule.category }],
      actions, version,
    }), file, 'routing');
  }

  private withMetadata(rule: z.infer<typeof RuleYamlSchema>, file: LoadedRuleFile, ruleSet: string): CompiledRule {
    return { ...rule, source_file: file.sourceFile, source_hash: file.sourceHash, loaded_at: file.loadedAt, rule_set: ruleSet };
  }

  private asRecord(value: unknown, source: string): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid root in ${source}: expected YAML object`);
    return value as Record<string, unknown>;
  }

  private parseWithPath<S extends z.ZodTypeAny>(schema: S, value: unknown, source: string): z.output<S> {
    const result = schema.safeParse(value);
    if (!result.success) {
      const issues = result.error.issues.map((issue) => ({ document: source, path: issue.path.join('.'), message: issue.message }));
      // The thrown message keeps the exact wording the YAML specs already assert on; the
      // structured issues ride alongside for the HTTP layer to render field by field.
      const details = issues.map((issue) => `${issue.path || '<root>'}: ${issue.message}`).join('; ');
      throw new RuleValidationError(issues, `Rule schema validation failed in ${source}: ${details}`);
    }
    return result.data as z.output<S>;
  }
}

const EXPECTED_KIND: Record<PolicyDocumentKey, RuleSourceMetadata['kind']> = {
  categories: 'CATEGORY_POLICY',
  routing: 'EXECUTABLE',
  response_policy: 'RESPONSE_POLICY',
  fallback: 'FALLBACK_POLICY',
  product_routing: 'PRODUCT_ROUTING',
  sales_intake: 'SALES_INTAKE',
};

/** Key-sorted JSON, so a document that only changed key order keeps its hash. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`;
}
