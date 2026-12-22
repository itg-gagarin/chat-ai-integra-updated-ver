import { Injectable, Logger } from '@nestjs/common';
import type { CompiledRule } from '@integra/shared';
import { DatabaseService } from '../database/database.service';
import type { LoadedRuleFile } from './rule-file-loader.service';
import { RuleSourceAdapterService, RuleValidationError, type AdaptedRuleSource } from './rule-source-adapter.service';

@Injectable()
export class RuleCompilerService {
  private readonly logger = new Logger(RuleCompilerService.name);
  constructor(private readonly adapter: RuleSourceAdapterService, private readonly database: DatabaseService) {}

  compile(files: LoadedRuleFile[]): AdaptedRuleSource[] {
    const sources = files.map((file) => this.adapter.adapt(file));
    const issues = this.adapter.consistencyIssues(sources);
    if (issues.length) throw new RuleValidationError(issues);
    const ids = sources.flatMap((source) => source.rules.map((rule) => rule.id));
    const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
    if (duplicates.length) this.logger.warn(`Logical rule IDs overridden by precedence: ${[...new Set(duplicates)].join(', ')}`);
    return sources;
  }

  async sync(sources: AdaptedRuleSource[], files: LoadedRuleFile[]): Promise<void> {
    await this.database.transaction(async (client) => {
      const activePaths = sources.map((source) => source.metadata.source_file);
      for (const source of sources) {
        const file = files.find((candidate) => candidate.sourceFile === source.metadata.source_file)!;
        const inserted = await client.query<{ id: string }>(`
          INSERT INTO rule_sources(source_file, source_hash, rule_version, rule_set, source_kind, raw_yaml, loaded_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT(source_file, source_hash) DO UPDATE SET loaded_at=EXCLUDED.loaded_at, status='ACTIVE', archived_at=NULL
          RETURNING id`, [source.metadata.source_file, source.metadata.source_hash, source.metadata.rule_version,
          source.metadata.rule_set, source.metadata.kind, file.rawYaml, source.metadata.loaded_at]);
        const sourceId = inserted.rows[0]!.id;
        for (const rule of source.rules) await this.upsertRule(client, sourceId, rule);
      }
      if (activePaths.length) {
        await client.query(`UPDATE rule_sources SET status='ARCHIVED', archived_at=now() WHERE status='ACTIVE' AND NOT (source_file = ANY($1::text[]))`, [activePaths]);
        await client.query(`UPDATE compiled_rules SET status='ARCHIVED', enabled=false, archived_at=now() WHERE source_id IN (SELECT id FROM rule_sources WHERE status='ARCHIVED')`);
      }
    });
  }

  private async upsertRule(client: import('pg').PoolClient, sourceId: string, rule: CompiledRule) {
    await client.query(`
      UPDATE compiled_rules SET status='ARCHIVED', enabled=false, archived_at=now()
      WHERE logical_id=$1 AND status='ACTIVE' AND source_hash<>$2`, [rule.id, rule.source_hash]);
    await client.query(`
      INSERT INTO compiled_rules(logical_id, source_id, source_hash, version, rule_set, rule_type, scope_type, scope_value, phase, priority, stop_on_match, enabled, definition)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      ON CONFLICT(logical_id, source_hash) DO UPDATE SET source_id=EXCLUDED.source_id, enabled=EXCLUDED.enabled, status='ACTIVE', archived_at=NULL, definition=EXCLUDED.definition`,
      [rule.id, sourceId, rule.source_hash, rule.version, rule.rule_set, rule.type, rule.scope.type, rule.scope.value ?? null,
        rule.phase, rule.priority, rule.stop_on_match, rule.enabled, JSON.stringify(rule)]);
  }
}
