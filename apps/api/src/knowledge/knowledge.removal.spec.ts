import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { KnowledgeService } from './knowledge.service';

/**
 * Taking a document out of use, and the one ordering mistake that would make the whole feature a
 * lie.
 *
 * Embeddings live in two places. `knowledge_chunks` is what the dashboard reads; `langchain_vectors`
 * is what retrieval searches, and it has no foreign key to the document. So the tests below care
 * less about which rows disappear than about the sequence: the retrieval store has to be emptied
 * before anything else changes, because every other order leaves a window — or, for a delete, a
 * permanent orphan — in which excerpts of a "removed" document can still reach a customer.
 */
describe('knowledge removal', () => {
  /**
   * Records every side effect in one ordered trace, so a test can assert what happened *before*
   * what. `rows` is consumed one SELECT/DELETE at a time in the order the service issues them.
   */
  const harness = (rows: unknown[][] = [], options: { minioFails?: boolean } = {}) => {
    let call = 0;
    const trace: string[] = [];
    const statements: string[] = [];
    const database = {
      query: vi.fn(async (sql: string) => {
        statements.push(sql);
        trace.push(`sql:${sql.trim().split(/\s+/).slice(0, 3).join(' ')}`);
        const result = rows[call++] ?? [];
        return { rows: result, rowCount: result.length };
      }),
    };
    const vectors = {
      deleteByDocument: vi.fn(async () => { trace.push('vectors:delete'); }),
      addVectors: vi.fn(),
    };
    const minio = {
      remove: vi.fn(async () => {
        trace.push('minio:remove');
        // The shape Node throws for a refused connection: an AggregateError whose own `message` is
        // the empty string. Anything simpler would not exercise the logging this test checks.
        if (options.minioFails) {
          throw Object.assign(new AggregateError([
            Object.assign(new Error('connect ECONNREFUSED 192.168.65.254:9000'), { code: 'ECONNREFUSED' }),
          ]), { code: 'ECONNREFUSED' });
        }
      }),
      get: vi.fn(),
    };
    const queue = { add: vi.fn(async () => { trace.push('queue:add'); }) };
    const service = new KnowledgeService(
      database as never, minio as never, {} as never, {} as never, {} as never, vectors as never, queue as never,
    );
    const written: string[] = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      vi.spyOn((service as unknown as { logger: Record<string, (message: string) => void> }).logger, level)
        .mockImplementation((message) => { written.push(String(message)); });
    }
    return { service, database, vectors, minio, queue, trace, statements, logs: () => written };
  };

  const ACTIVE = [{ status: 'ACTIVE', title: 'Katalog Pintu 2026' }];
  const CHUNKS = [{ id: 'chunk-1' }, { id: 'chunk-2' }, { id: 'chunk-3' }];

  // --- archive ------------------------------------------------------------------------------

  it('empties the retrieval store before it flips the flag, and keeps the file', async () => {
    const { service, trace, statements, minio } = harness([ACTIVE, CHUNKS, []]);

    await expect(service.archive('doc-1', 'admin@integra.test')).resolves.toEqual({
      document_id: 'doc-1', status: 'ARCHIVED', chunks_removed: 3, already_archived: false,
    });

    // The order is the guarantee: while the row still says ACTIVE the worker may re-ingest, so a
    // crash here leaves a recoverable document rather than an archive that never happened.
    expect(trace).toEqual(['sql:SELECT status, title', 'vectors:delete', 'sql:DELETE FROM knowledge_chunks', 'sql:UPDATE knowledge_documents SET']);
    expect(statements.find((sql) => sql.startsWith('UPDATE'))).toContain('archived_at=now()');
    // Nothing about the stored file moves; that is the difference from a delete.
    expect(minio.remove).not.toHaveBeenCalled();
    expect(statements.some((sql) => /bucket|object_key|checksum/.test(sql))).toBe(false);
  });

  it('is idempotent, so a second click purges nothing and rewrites nothing', async () => {
    const { service, vectors, database } = harness([[{ status: 'ARCHIVED', title: 'Katalog' }]]);

    await expect(service.archive('doc-1', 'admin@integra.test')).resolves.toEqual({
      document_id: 'doc-1', status: 'ARCHIVED', chunks_removed: 0, already_archived: true,
    });
    expect(vectors.deleteByDocument).not.toHaveBeenCalled();
    expect(database.query).toHaveBeenCalledTimes(1);
  });

  it('refuses an unknown document without touching either store', async () => {
    const { service, vectors, minio } = harness([[]]);
    await expect(service.archive('missing', null)).rejects.toThrow(NotFoundException);
    expect(vectors.deleteByDocument).not.toHaveBeenCalled();
    expect(minio.remove).not.toHaveBeenCalled();
  });

  // --- the race that would undo an archive --------------------------------------------------

  it('refuses to ingest an archived document, so an in-flight job cannot resurrect it', async () => {
    // The job was queued a moment before the archive and is still in the queue afterwards. If
    // `process` ran it, the vectors would come back with nobody watching.
    const { service, database, vectors } = harness([[{ id: 'doc-1', status: 'ARCHIVED', bucket: 'b', object_key: 'k' }]]);

    await expect(service.process('doc-1')).rejects.toThrow(ConflictException);

    // It failed before claiming the document, so the status is left as the archive set it.
    expect(database.query).toHaveBeenCalledTimes(1);
    expect(vectors.addVectors).not.toHaveBeenCalled();
  });

  it('refuses a reindex and a retry of an archived document, pointing at restore instead', async () => {
    const reindex = harness([[{ id: 'doc-1', status: 'ARCHIVED' }]]);
    await expect(reindex.service.reindex('doc-1')).rejects.toThrow(/Pulihkan dulu/);
    expect(reindex.queue.add).not.toHaveBeenCalled();

    const retry = harness([[{ processing_status: 'ARCHIVED' }]]);
    await expect(retry.service.retry('doc-1')).rejects.toThrow(/Pulihkan dulu/);
    expect(retry.queue.add).not.toHaveBeenCalled();
  });

  it('saves a label change on an archived document but does not queue work that would be refused', async () => {
    const { service, queue } = harness([
      [{ title: 'Katalog', category: null, department: null, language: null, processing_status: 'ARCHIVED', status: 'ARCHIVED' }],
      [],
    ]);

    await expect(service.updateLabels('doc-1', { category: 'PRODUCT_CATALOG', department: 'SALES' }))
      .resolves.toMatchObject({ category: 'PRODUCT_CATALOG', department: 'SALES', reindex_queued: false });
    expect(queue.add).not.toHaveBeenCalled();
  });

  // --- restore ------------------------------------------------------------------------------

  it('marks a document active before queueing the work that rebuilds it', async () => {
    const { service, trace } = harness([[{ status: 'ARCHIVED' }], [], []]);

    await expect(service.restore('doc-1')).resolves.toEqual({
      document_id: 'doc-1', status: 'ACTIVE', processing_status: 'QUEUED', reindex_queued: true,
    });

    // The reverse order would hand the worker a job that `process` refuses on sight.
    expect(trace).toEqual(['sql:SELECT status FROM', 'sql:UPDATE knowledge_documents SET', 'sql:UPDATE knowledge_documents SET', 'queue:add']);
  });

  it('refuses to restore a document that was never archived', async () => {
    const { service, queue } = harness([[{ status: 'ACTIVE' }]]);
    await expect(service.restore('doc-1')).rejects.toThrow(/tidak diarsipkan/);
    expect(queue.add).not.toHaveBeenCalled();
  });

  // --- permanent delete ---------------------------------------------------------------------

  it('deletes the vectors before the row, so nothing retrievable can outlive the document', async () => {
    const { service, trace } = harness([[{ bucket: 'ai-knowledge', object_key: 'chatbots/X/doc.pdf', title: 'Katalog' }], CHUNKS, []]);

    await expect(service.remove('doc-1', 'admin@integra.test')).resolves.toEqual({
      document_id: 'doc-1', chunks_removed: 3, file_removed: true,
    });

    // langchain_vectors has no foreign key to the document: deleting the row first would orphan
    // the embeddings for good, and those embeddings are the ones retrieval actually reads.
    expect(trace).toEqual([
      'sql:SELECT bucket, object_key,', 'vectors:delete', 'sql:DELETE FROM knowledge_chunks',
      'sql:DELETE FROM knowledge_documents', 'minio:remove',
    ]);
  });

  it('still completes when the stored file cannot be removed, and says so', async () => {
    const { service, statements, logs } = harness(
      [[{ bucket: 'ai-knowledge', object_key: 'chatbots/X/doc.pdf', title: 'Katalog' }], CHUNKS, []],
      { minioFails: true },
    );

    // By this point the document is already unreachable. Failing the request would leave the
    // caller pressing delete on something that is, for every purpose that matters, gone.
    await expect(service.remove('doc-1', null)).resolves.toEqual({
      document_id: 'doc-1', chunks_removed: 3, file_removed: false,
    });
    expect(statements.some((sql) => sql.startsWith('DELETE FROM knowledge_documents'))).toBe(true);

    // The orphan's address has to be in the log, because once the row is gone nothing else knows
    // where the file is — and the reason has to be there too. An AggregateError carries an empty
    // `message`, which once produced a line that stopped dead at the colon.
    const orphan = logs().find((line) => line.includes('its file remains at'))!;
    expect(orphan).toContain('ai-knowledge/chatbots/X/doc.pdf');
    expect(orphan).toMatch(/doc\.pdf: .*ECONNREFUSED/);
  });

  it('refuses an unknown document rather than reporting a successful delete', async () => {
    const { service, vectors, minio } = harness([[]]);
    await expect(service.remove('missing', null)).rejects.toThrow(NotFoundException);
    expect(vectors.deleteByDocument).not.toHaveBeenCalled();
    expect(minio.remove).not.toHaveBeenCalled();
  });
});
