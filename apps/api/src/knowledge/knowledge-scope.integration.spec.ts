import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertDocumentReadable, assertDocumentWritable } from './knowledge-scope';
import { KnowledgeService } from './knowledge.service';

/**
 * Department-scoped knowledge against a real Postgres (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 4):
 * the list query and the per-document lookup run, and a Sales account gets SALES and GENERAL
 * documents only. Documents already in the database are fine: the checks look at the seeded ids.
 *
 * Opt-in, because it needs a database: set TEST_DATABASE_URL, e.g. inside the api container
 *   TEST_DATABASE_URL=postgresql://integra:integra@postgres:5432/integra_ai npx vitest run src/knowledge
 * Every test runs in a transaction that is rolled back.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!DATABASE_URL)('department-scoped knowledge in Postgres', () => {
  let pool: Pool;
  let client: PoolClient;
  let database: { query: (text: string, values?: unknown[]) => Promise<{ rows: never[] }> };
  const ids: Record<string, string> = {};

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => { await pool?.end(); });

  beforeEach(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    database = { query: (text, values = []) => client.query(text, values) as never };
    const chatbot = (await client.query<{ id: string }>(
      `INSERT INTO chatbots(code, name) VALUES ($1, 'Knowledge scope test') RETURNING id`, [`knowledge-scope-${randomUUID()}`],
    )).rows[0]!.id;
    for (const [name, department] of [['sales', 'SALES'], ['general', 'GENERAL'], ['hr', 'HR'], ['unlabelled', null]] as const) {
      ids[name] = (await client.query<{ id: string }>(
        `INSERT INTO knowledge_documents(chatbot_id, title, department, mime_type, original_filename, bucket, object_key, checksum, file_size)
         VALUES ($1, $2, $3, 'text/plain', 'a.txt', 'b', 'k', $4, 1) RETURNING id`,
        [chatbot, name, department, randomUUID()],
      )).rows[0]!.id;
    }
  });

  afterEach(async () => {
    await client.query('ROLLBACK');
    client.release();
  });

  it('lists SALES and GENERAL documents to a Sales account, and every document to everyone else', async () => {
    const knowledge = new KnowledgeService(database as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    const seeded = new Set(Object.values(ids));
    const titles = (rows: Array<{ id: string; title: string }>) => rows.filter((row) => seeded.has(row.id)).map((row) => row.title).sort();

    expect(titles(await knowledge.list({ all: false, categories: ['SALES'] }) as never)).toEqual(['general', 'sales']);
    expect(titles(await knowledge.list({ all: true }) as never)).toEqual(['general', 'hr', 'sales', 'unlabelled']);
  });

  it('looks a document up by id, and answers 404 for one that is out of scope or not a uuid', async () => {
    const sales = { all: false, categories: ['SALES'] } as const;
    await expect(assertDocumentReadable(database, ids.general!, sales)).resolves.toBeUndefined();
    await expect(assertDocumentWritable(database, ids.sales!, sales)).resolves.toBeUndefined();
    await expect(assertDocumentReadable(database, ids.hr!, sales)).rejects.toBeInstanceOf(NotFoundException);
    // Compared as text, so a malformed id is simply not found rather than a database error.
    await expect(assertDocumentReadable(database, 'not-a-uuid', sales)).rejects.toBeInstanceOf(NotFoundException);
  });
});
