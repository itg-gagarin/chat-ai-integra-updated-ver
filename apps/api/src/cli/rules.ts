import { RuleFileLoaderService } from '../rules/rule-file-loader.service';
import { RuleSourceAdapterService } from '../rules/rule-source-adapter.service';
import { config } from 'dotenv';
import { resolve } from 'node:path';

config({ path: resolve(process.cwd(), '../../.env') });

async function main() {
  const command = process.argv[2] ?? 'validate';
  const loader = new RuleFileLoaderService();
  const adapter = new RuleSourceAdapterService();
  const files = await loader.load(process.env.RULES_DIR ?? '../../rule');
  const sources = files.map((file) => adapter.adapt(file));
  console.log(`Validated ${sources.length} YAML sources and ${sources.flatMap((source) => source.rules).length} executable rules`);
  for (const source of sources) console.log(`${source.metadata.source_file} ${source.metadata.source_hash.slice(0, 12)} ${source.metadata.kind} (${source.metadata.rule_count})`);
  if (command === 'compile') {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for rules:compile');
    const { Pool } = await import('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
      await pool.query('SELECT 1 FROM rule_sources LIMIT 1');
      console.log('Database schema available. Start API or use reload endpoint for atomic registry sync.');
    } finally { await pool.end(); }
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
