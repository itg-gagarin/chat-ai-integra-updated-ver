import { Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { knownAdmin } from '../auth/known-admin.sql';
import { DatabaseService } from '../database/database.service';
import type { PolicyCategory } from './category-list';
import type { RulePolicySnapshot } from './rule-policy.schema';

export type RulePolicyStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';

export type RulePolicyAuditAction =
  | 'CREATE_DRAFT' | 'SAVE_DRAFT' | 'VALIDATE_DRAFT' | 'SIMULATE_DRAFT' | 'DISCARD_DRAFT'
  | 'PUBLISH' | 'ROLLBACK' | 'ARCHIVE' | 'YAML_RELOAD';

/** Who did it. `id` is null for the machine principal, which may only ever read. */
/** The two category switches the database needs a copy of (migration 031). */
export interface CategorySwitches { code: string; confidential: boolean; resolvable: boolean }

export interface PolicyActor { id: string | null; email: string; role: string; }

export interface RulePolicyVersionRow {
  id: string;
  version: number;
  status: RulePolicyStatus;
  document_hash: string;
  note: string;
  created_by: string | null;
  created_by_email: string;
  created_at: string;
  updated_at: string;
  published_by: string | null;
  published_by_email: string | null;
  published_at: string | null;
  archived_at: string | null;
  rolled_back_from: number | null;
}

export interface RulePolicyVersionRecord extends RulePolicyVersionRow {
  snapshot: RulePolicySnapshot;
}

export interface RulePolicyAuditEntry {
  id: string;
  policy_version: number | null;
  action: RulePolicyAuditAction;
  actor_email: string;
  actor_role: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

const SUMMARY_COLUMNS = `
  id, version, status, document_hash, note,
  created_by, created_by_email, created_at, updated_at,
  published_by, published_by_email, published_at, archived_at, rolled_back_from
`;

const FULL_COLUMNS = `${SUMMARY_COLUMNS}, categories, routing, response_policy, fallback, product_routing, sales_intake`;

type FullRow = RulePolicyVersionRow & {
  categories: unknown; routing: unknown; response_policy: unknown; fallback: unknown; product_routing: unknown;
  sales_intake: unknown;
};

/**
 * Every statement that touches rule_policy_versions and rule_policy_audit_log.
 *
 * Kept apart from RulePolicyService so the registry can read the published policy at startup
 * without depending on the service that edits it — the read path and the write path share a
 * table, not a class.
 */
@Injectable()
export class RulePolicyStoreService {
  private readonly logger = new Logger(RulePolicyStoreService.name);

  constructor(private readonly database: DatabaseService) {}

  /** The one row the runtime cares about. The partial unique index guarantees there is at most one. */
  async findPublished(): Promise<RulePolicyVersionRecord | null> {
    const result = await this.database.query<FullRow>(`SELECT ${FULL_COLUMNS} FROM rule_policy_versions WHERE status = 'PUBLISHED' LIMIT 1`);
    return result.rows[0] ? this.toRecord(result.rows[0]) : null;
  }

  /**
   * Same read, but never throws. Used on the startup path, where a database that is not reachable
   * yet must degrade to the YAML bootstrap rather than take the API down with it.
   */
  async findPublishedOrNull(): Promise<RulePolicyVersionRecord | null> {
    try {
      return await this.findPublished();
    } catch (error) {
      this.logger.warn(`Could not read the published rule policy; falling back to YAML: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  async findByVersion(version: number): Promise<RulePolicyVersionRecord | null> {
    const result = await this.database.query<FullRow>(`SELECT ${FULL_COLUMNS} FROM rule_policy_versions WHERE version = $1`, [version]);
    return result.rows[0] ? this.toRecord(result.rows[0]) : null;
  }

  async listVersions(limit = 50): Promise<RulePolicyVersionRow[]> {
    const result = await this.database.query<RulePolicyVersionRow>(
      `SELECT ${SUMMARY_COLUMNS} FROM rule_policy_versions ORDER BY version DESC LIMIT $1`, [limit]);
    return result.rows;
  }

  // --- message_categories (migration 029) --------------------------------------------------

  async categories(): Promise<Array<{ code: string; label: string; published: boolean; confidential: boolean }>> {
    const result = await this.database.query<{ code: string; label: string; published: boolean; confidential: boolean }>(
      `SELECT code, label, first_published_at IS NOT NULL AS published, confidential FROM message_categories ORDER BY created_at, code`);
    return result.rows;
  }

  /**
   * Gives every category of a policy its row, so messages, PICs and accounts can refer to it.
   *
   * A draft only names what is new: it must not rename a category that is live. It also clears
   * away codes an earlier draft tried and dropped, as long as nothing refers to them.
   *
   * `switches` are the published policy's own (migration 031); a draft's wait for its publish. A
   * category without an entry keeps what it has.
   */
  async syncCategories(categories: readonly PolicyCategory[], state: 'draft' | 'published', switches: readonly CategorySwitches[] = []): Promise<void> {
    const codes = categories.map((category) => category.code);
    await this.database.query(`
      INSERT INTO message_categories (code, label, first_published_at)
      SELECT code, label, CASE WHEN $3 THEN now() END FROM unnest($1::text[], $2::text[]) AS c(code, label)
      ON CONFLICT (code) DO UPDATE SET
        label = CASE WHEN $3 OR message_categories.first_published_at IS NULL THEN EXCLUDED.label ELSE message_categories.label END,
        first_published_at = COALESCE(message_categories.first_published_at, EXCLUDED.first_published_at),
        updated_at = now()`,
    [codes, categories.map((category) => category.label), state === 'published']);
    if (state === 'published') {
      if (switches.length) await this.database.query(`
        UPDATE message_categories c SET confidential = s.confidential, resolvable = s.resolvable, updated_at = now()
        FROM unnest($1::text[], $2::boolean[], $3::boolean[]) AS s(code, confidential, resolvable)
        WHERE c.code = s.code AND (c.confidential, c.resolvable) IS DISTINCT FROM (s.confidential, s.resolvable)`,
      [switches.map((entry) => entry.code), switches.map((entry) => entry.confidential), switches.map((entry) => entry.resolvable)]);
      return;
    }
    await this.database.query(`
      DELETE FROM message_categories c
      WHERE c.first_published_at IS NULL AND NOT (c.code = ANY($1::text[]))
        AND NOT EXISTS (SELECT 1 FROM pic_contacts p WHERE p.category = c.code)
        AND NOT EXISTS (SELECT 1 FROM message_categorizations m WHERE m.category = c.code)
        AND NOT EXISTS (SELECT 1 FROM label_corrections l WHERE l.ai_category = c.code OR l.human_category = c.code)
        AND NOT EXISTS (SELECT 1 FROM admin_users a WHERE c.code = ANY(a.departments))`, [codes]);
  }

  /** The draft an editor is currently working on, if any. */
  async latestDraft(): Promise<RulePolicyVersionRecord | null> {
    const result = await this.database.query<FullRow>(
      `SELECT ${FULL_COLUMNS} FROM rule_policy_versions WHERE status = 'DRAFT' ORDER BY version DESC LIMIT 1`);
    return result.rows[0] ? this.toRecord(result.rows[0]) : null;
  }

  /**
   * Reserves the next version number. Drawn before the insert so the caller can stamp the number
   * into the documents themselves — the alternative, inserting and then updating to stamp, would
   * leave a row on disk whose documents disagree with its own version.
   */
  /** Whether a set-up that is applied once has been, in app_settings. */
  async setupDone(key: string): Promise<boolean> {
    return (await this.database.query('SELECT 1 FROM app_settings WHERE key = $1', [key])).rows.length > 0;
  }

  async recordSetup(key: string, version: number | null): Promise<void> {
    await this.database.query(
      `INSERT INTO app_settings(key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING`, [key, JSON.stringify({ policy_version: version })]);
  }

  async nextVersion(): Promise<number> {
    const result = await this.database.query<{ version: number }>(`SELECT nextval('rule_policy_version_seq')::int AS version`);
    return result.rows[0]!.version;
  }

  async createDraft(input: {
    version: number; snapshot: RulePolicySnapshot; documentHash: string; note: string; actor: PolicyActor; rolledBackFrom?: number | null;
  }): Promise<RulePolicyVersionRecord> {
    const result = await this.database.query<FullRow>(`
      INSERT INTO rule_policy_versions (version, status, categories, routing, response_policy, fallback, product_routing,
        sales_intake, document_hash, note, created_by, created_by_email, rolled_back_from)
      VALUES ($1, 'DRAFT', $2, $3, $4, $5, $6, $7, $8, $9, ${knownAdmin('$10')}, $11, $12)
      RETURNING ${FULL_COLUMNS}`, [
      input.version,
      JSON.stringify(input.snapshot.categories), JSON.stringify(input.snapshot.routing),
      JSON.stringify(input.snapshot.response_policy), JSON.stringify(input.snapshot.fallback),
      JSON.stringify(input.snapshot.product_routing),
      // Null for a snapshot that has no intake document, which is what an older version carries.
      input.snapshot.sales_intake ? JSON.stringify(input.snapshot.sales_intake) : null,
      input.documentHash, input.note, input.actor.id, input.actor.email, input.rolledBackFrom ?? null,
    ]);
    return this.toRecord(result.rows[0]!);
  }

  /** Only a DRAFT is writable. A published or archived version is immutable history. */
  async saveDraft(version: number, input: { snapshot: RulePolicySnapshot; documentHash: string; note?: string }): Promise<RulePolicyVersionRecord | null> {
    const result = await this.database.query<FullRow>(`
      UPDATE rule_policy_versions
      SET categories = $2, routing = $3, response_policy = $4, fallback = $5, product_routing = $6,
          sales_intake = $7, document_hash = $8, note = COALESCE($9, note), updated_at = now()
      WHERE version = $1 AND status = 'DRAFT'
      RETURNING ${FULL_COLUMNS}`, [
      version, JSON.stringify(input.snapshot.categories), JSON.stringify(input.snapshot.routing),
      JSON.stringify(input.snapshot.response_policy), JSON.stringify(input.snapshot.fallback),
      JSON.stringify(input.snapshot.product_routing),
      input.snapshot.sales_intake ? JSON.stringify(input.snapshot.sales_intake) : null,
      input.documentHash, input.note ?? null,
    ]);
    return result.rows[0] ? this.toRecord(result.rows[0]) : null;
  }

  async discardDraft(version: number): Promise<boolean> {
    const result = await this.database.query(
      `UPDATE rule_policy_versions SET status = 'ARCHIVED', archived_at = now(), updated_at = now() WHERE version = $1 AND status = 'DRAFT'`,
      [version]);
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Archive the incumbent and promote the draft in one transaction, so there is never a moment
   * where the table holds two published policies or none. The partial unique index is the
   * backstop: a concurrent publish fails here rather than producing an ambiguous "current".
   */
  async publish(version: number, actor: PolicyActor): Promise<{ published: RulePolicyVersionRecord; previousVersion: number | null }> {
    return this.database.transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('integra:rule_policy_publish'))`);
      const previous = await client.query<{ version: number }>(
        `UPDATE rule_policy_versions SET status = 'ARCHIVED', archived_at = now(), updated_at = now() WHERE status = 'PUBLISHED' RETURNING version`);
      const promoted = await client.query<FullRow>(`
        UPDATE rule_policy_versions
        SET status = 'PUBLISHED', published_by = ${knownAdmin('$2')}, published_by_email = $3, published_at = now(), archived_at = NULL, updated_at = now()
        WHERE version = $1 AND status = 'DRAFT'
        RETURNING ${FULL_COLUMNS}`, [version, actor.id, actor.email]);
      const row = promoted.rows[0];
      if (!row) throw new PolicyNotDraftError(version);
      return { published: this.toRecord(row), previousVersion: previous.rows[0]?.version ?? null };
    });
  }

  async recordAudit(event: {
    action: RulePolicyAuditAction; actor: PolicyActor;
    policyVersionId?: string | null; policyVersion?: number | null;
    metadata?: Record<string, unknown>;
  }, client?: PoolClient): Promise<void> {
    const text = `
      INSERT INTO rule_policy_audit_log (policy_version_id, policy_version, action, actor_id, actor_email, actor_role, metadata)
      VALUES ($1, $2, $3, ${knownAdmin('$4')}, $5, $6, $7)`;
    const values = [
      event.policyVersionId ?? null, event.policyVersion ?? null, event.action,
      event.actor.id, event.actor.email, event.actor.role, JSON.stringify(event.metadata ?? {}),
    ];
    // An audit write must never be the reason a legitimate action fails, but a silent loss would
    // defeat the point of having a trail, so it is logged loudly instead.
    try {
      if (client) await client.query(text, values);
      else await this.database.query(text, values);
    } catch (error) {
      this.logger.error(`Failed to record ${event.action} by ${event.actor.email}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async listAudit(limit = 100, version?: number): Promise<RulePolicyAuditEntry[]> {
    const result = version === undefined
      ? await this.database.query<RulePolicyAuditEntry>(
        `SELECT id, policy_version, action, actor_email, actor_role, metadata, created_at FROM rule_policy_audit_log ORDER BY created_at DESC LIMIT $1`, [limit])
      : await this.database.query<RulePolicyAuditEntry>(
        `SELECT id, policy_version, action, actor_email, actor_role, metadata, created_at FROM rule_policy_audit_log WHERE policy_version = $1 ORDER BY created_at DESC LIMIT $2`, [version, limit]);
    return result.rows;
  }

  /**
   * `product_routing` is null for versions published before product routing existed. It is left
   * null here rather than defaulted, because this layer must report what the row actually holds;
   * RulePolicyService hydrates the gap from the YAML bootstrap when it reads such a version.
   */
  private toRecord(row: FullRow): RulePolicyVersionRecord {
    const { categories, routing, response_policy, fallback, product_routing, sales_intake, ...summary } = row;
    return {
      ...summary,
      snapshot: {
        categories, routing, response_policy, fallback, product_routing,
        // Undefined rather than null: the snapshot schema treats the document as optional, and a
        // null would have to be stripped again by everything that reads it.
        ...(sales_intake ? { sales_intake } : {}),
      } as RulePolicySnapshot,
    };
  }
}

export class PolicyNotDraftError extends Error {
  constructor(readonly version: number) {
    super(`Policy version ${version} is not a draft and cannot be published`);
    this.name = 'PolicyNotDraftError';
  }
}
