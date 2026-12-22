import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { config } from 'dotenv';

config({ path: resolve(process.cwd(), '../../.env') });

async function migrate() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const directory = resolve(process.cwd(), 'migrations');
    const files = (await readdir(directory)).filter((file) => /^\d+_.+\.sql$/.test(file)).sort();
    for (const file of files) {
      const version = file.replace(/\.sql$/, '');
      const applied = await pool.query('SELECT 1 FROM schema_migrations WHERE version=$1', [version]);
      if (applied.rowCount) { console.log(`Migration ${version} already applied`); continue; }
      const sql = await readFile(resolve(directory, file), 'utf8');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(version) VALUES($1) ON CONFLICT DO NOTHING', [version]);
        await client.query('COMMIT');
        console.log(`Migration ${version} applied`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    }
  } finally {
    await pool.end();
  }
}

migrate().catch((error) => { console.error(error); process.exit(1); });
