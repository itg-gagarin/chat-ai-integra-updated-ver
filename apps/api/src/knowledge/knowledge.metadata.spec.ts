import { describe, expect, it, vi } from 'vitest';
import { KnowledgeService } from './knowledge.service';

/**
 * Retrieval can only filter on what ingestion stored. These tests pin the path a document's tags
 * take — upload form -> knowledge_documents -> chunk metadata -> pgvector — because the product
 * classifier's `category=PRODUCT_CATALOG, department=SALES` filter matches nothing at all if any
 * link in it is dropped.
 */
/**
 * KnowledgeService refuses to store vectors whose width disagrees with EMBEDDING_DIMENSION —
 * a real guard against a silently swapped embedding model, which must not be weakened for a test.
 * The fixture therefore follows the configured width instead of picking its own, so the spec
 * behaves the same whether or not the ambient `.env` is loaded.
 */
const embeddingFixture = (): number[] => {
  const configured = Number(process.env.EMBEDDING_DIMENSION);
  const width = Number.isFinite(configured) && configured > 0 ? configured : 1536;
  return Array.from({ length: width }, (_, index) => (index % 10) / 10);
};

describe('knowledge document metadata', () => {
  const file = (patch: Partial<Express.Multer.File> = {}) => ({
    originalname: 'katalog-pintu.pdf', mimetype: 'application/pdf',
    buffer: Buffer.from('katalog'), size: 1024, ...patch,
  } as Express.Multer.File);

  /** A database that answers each query in the order KnowledgeService issues them. */
  const database = (rows: unknown[][]) => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    let call = 0;
    return {
      calls,
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        return { rows: rows[call++] ?? [], rowCount: (rows[call - 1] ?? []).length };
      }),
      transaction: vi.fn(async (work: (client: unknown) => Promise<unknown>) => work({ query: vi.fn(async () => ({ rows: [] })) })),
    };
  };

  const service = (parts: Record<string, unknown>) => new KnowledgeService(
    parts.database as never, parts.minio as never, parts.loader as never, parts.splitter as never,
    parts.embedding as never, parts.vectors as never, parts.queue as never,
  );

  describe('upload', () => {
    const upload = async (input: Record<string, string>) => {
      // chatbot lookup -> duplicate check -> insert
      const db = database([[{ id: 'bot-1' }], [], []]);
      const minio = { put: vi.fn() };
      const queue = { add: vi.fn() };
      await service({ database: db, minio, queue }).upload(file(), input);
      const insert = db.calls.find((call) => call.sql.includes('INSERT INTO knowledge_documents'))!;
      return insert.values;
    };

    it('stores the tags the upload form supplies', async () => {
      const values = await upload({ title: 'Katalog Pintu 2026', category: 'PRODUCT_CATALOG', department: 'SALES', language: 'id' });
      expect(values).toContain('Katalog Pintu 2026');
      expect(values).toContain('PRODUCT_CATALOG');
      expect(values).toContain('SALES');
      expect(values).toContain('id');
    });

    it('falls back to the file name when no title is given, and leaves untagged fields null', async () => {
      const values = await upload({});
      expect(values).toContain('katalog-pintu.pdf');
      // An untagged upload is still a valid upload — existing documents predate these fields.
      expect(values.filter((value) => value === null).length).toBeGreaterThanOrEqual(3);
    });
  });

  describe('ingestion', () => {
    /** Runs `process` far enough to capture what the loader and the chunk writer were handed. */
    const ingest = async (document: Record<string, unknown>) => {
      const chunks = [{ pageContent: 'Pintu tahan api model P-100.', metadata: {} as Record<string, unknown> }];
      const db = database([[{ ...document, chatbot_code: 'INTEGRA_DEFAULT' }], [], [], []]);
      // Mirrors DocumentLoaderService: the document metadata is stamped onto every extracted
      // document, and DocumentSplitterService carries it down to each chunk.
      const loader = {
        load: vi.fn(async (input: { metadata: Record<string, unknown>; filename: string; mimeType: string }) => {
          chunks[0]!.metadata = { ...input.metadata, source: input.filename, mime_type: input.mimeType };
          return chunks;
        }),
      };
      const parts = {
        database: db,
        minio: { get: vi.fn(async () => [Buffer.from('pdf')]) },
        loader,
        splitter: { split: vi.fn(async () => chunks) },
        embedding: { embedDocuments: vi.fn(async () => [embeddingFixture()]) },
        vectors: { deleteByDocument: vi.fn(), addVectors: vi.fn() },
        queue: { add: vi.fn() },
      };
      await service(parts).process(String(document.id));
      return {
        loaderMetadata: loader.load.mock.calls[0]![0].metadata,
        chunks, vectors: parts.vectors,
        // `process` rewrites chunks inside a transaction, so the DELETE lands on the client.
        deleteSql: db.transaction.mock.calls.length > 0,
      };
    };

    const CATALOGUE = {
      id: 'doc-1', bucket: 'ai-knowledge', object_key: 'k', mime_type: 'application/pdf',
      original_filename: 'katalog.pdf', title: 'Katalog Pintu', chatbot_id: 'bot-1',
      category: 'PRODUCT_CATALOG', department: 'SALES', language: 'id',
    };

    it('carries the document tags into the metadata every chunk inherits', async () => {
      const { loaderMetadata } = await ingest(CATALOGUE);
      expect(loaderMetadata).toMatchObject({
        document_id: 'doc-1', document_title: 'Katalog Pintu',
        category: 'PRODUCT_CATALOG', department: 'SALES', language: 'id',
      });
    });

    it('writes those tags onto each chunk, which is what pgvector filters on', async () => {
      const { chunks, vectors } = await ingest(CATALOGUE);
      expect(chunks[0]!.metadata).toMatchObject({ chunk_index: 0 });
      expect(vectors.addVectors).toHaveBeenCalledTimes(1);
      const stored = (vectors.addVectors.mock.calls[0]![1] as Array<{ metadata: Record<string, unknown> }>)[0]!;
      expect(stored.metadata).toMatchObject({ category: 'PRODUCT_CATALOG', department: 'SALES' });
    });

    it('ingests an untagged legacy document without inventing tags for it', async () => {
      const { loaderMetadata } = await ingest({ ...CATALOGUE, category: null, department: null, language: null });
      expect(loaderMetadata).toMatchObject({ document_id: 'doc-1', category: null, department: null });
      // It simply will not match the product-catalogue filter, which is the correct outcome.
    });

    /**
     * The point of reindexing after a relabel: the chunks written the second time must satisfy the
     * filter the product classifier uses. Before the relabel they must not.
     */
    it('produces chunks that a PRODUCT_CATALOG + SALES filter matches, and did not before', async () => {
      const matchesProductFilter = (metadata: Record<string, unknown>) =>
        metadata.category === 'PRODUCT_CATALOG' && metadata.department === 'SALES';

      const before = await ingest({ ...CATALOGUE, category: null, department: null, language: null });
      expect(matchesProductFilter(before.chunks[0]!.metadata)).toBe(false);

      // …the operator relabels the document, and the queued reindex runs `process` again.
      const after = await ingest(CATALOGUE);
      expect(matchesProductFilter(after.chunks[0]!.metadata)).toBe(true);

      const stored = (after.vectors.addVectors.mock.calls[0]![1] as Array<{ metadata: Record<string, unknown> }>)[0]!;
      expect(matchesProductFilter(stored.metadata)).toBe(true);
      // The identity fields survive the rewrite, so the chunk is still traceable to its document.
      expect(stored.metadata).toMatchObject({ document_id: 'doc-1', document_title: 'Katalog Pintu', chunk_index: 0 });
    });

    it('deletes the stale chunks before writing the new ones, so old labels cannot survive', async () => {
      const { vectors, deleteSql } = await ingest(CATALOGUE);
      expect(vectors.deleteByDocument).toHaveBeenCalledWith('doc-1');
      expect(deleteSql).toBe(true);
    });
  });
});
