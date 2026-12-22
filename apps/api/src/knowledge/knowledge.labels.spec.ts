import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { KnowledgeService } from './knowledge.service';

/**
 * Relabelling is the only route by which a catalogue uploaded before the metadata fields existed
 * can become product-routing evidence. Re-uploading it is not an option — the checksum is
 * unchanged, so `upload` refuses it as a duplicate — and the bytes never needed to change anyway.
 */
describe('knowledge labels', () => {
  const LEGACY = { title: 'katalog-lama.pdf', category: null, department: null, language: null, processing_status: 'READY' };

  const harness = (rows: unknown[][]) => {
    let call = 0;
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const database = {
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        const result = rows[call++] ?? [];
        return { rows: result, rowCount: result.length };
      }),
    };
    const queue = { add: vi.fn() };
    const service = new KnowledgeService(
      database as never, {} as never, {} as never, {} as never, {} as never, {} as never, queue as never,
    );
    return { service, database, queue, calls, update: () => calls.find((entry) => entry.sql.includes('UPDATE knowledge_documents SET title')) };
  };

  it('turns a legacy untagged document into PRODUCT_CATALOG + SALES without re-uploading it', async () => {
    const { service, queue, update } = harness([[LEGACY], [], []]);
    const result = await service.updateLabels('doc-1', {
      title: 'Katalog Pintu 2026', category: 'PRODUCT_CATALOG', department: 'SALES', language: 'id',
    });

    expect(result).toMatchObject({
      document_id: 'doc-1', title: 'Katalog Pintu 2026',
      category: 'PRODUCT_CATALOG', department: 'SALES', language: 'id',
      reindex_queued: true, processing_status: 'QUEUED',
    });
    expect(update()!.values).toEqual(['doc-1', 'Katalog Pintu 2026', 'PRODUCT_CATALOG', 'SALES', 'id']);
    // The file itself is never touched: no checksum, no object key, no bucket in the statement.
    expect(update()!.sql).not.toMatch(/checksum|object_key|bucket/);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('queues a reindex whenever a filterable label moves, because chunks carry the old one', async () => {
    for (const patch of [
      { category: 'PRODUCT_CATALOG' },
      { department: 'SALES' },
      { language: 'en' },
    ]) {
      const { service, queue } = harness([[{ ...LEGACY, category: 'OTHER', department: 'GENERAL', language: 'id' }], [], []]);
      const result = await service.updateLabels('doc-1', patch);
      expect(result.reindex_queued).toBe(true);
      expect(queue.add).toHaveBeenCalledTimes(1);
    }
  });

  it('does not reindex for a title-only change, which no filter can see', async () => {
    const { service, queue } = harness([[{ ...LEGACY, category: 'PRODUCT_CATALOG', department: 'SALES' }], []]);
    const result = await service.updateLabels('doc-1', { title: 'Nama Baru' });
    expect(result).toMatchObject({ reindex_queued: false, processing_status: 'READY', title: 'Nama Baru' });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('leaves untouched labels alone, so a partial form submit cannot blank them', async () => {
    const tagged = { ...LEGACY, category: 'PRODUCT_CATALOG', department: 'SALES', language: 'id' };
    const { service, update } = harness([[tagged], [], []]);
    await service.updateLabels('doc-1', { department: 'EXIM' });
    expect(update()!.values).toEqual(['doc-1', 'katalog-lama.pdf', 'PRODUCT_CATALOG', 'EXIM', 'id']);
  });

  it('clears a label when it is explicitly set to null', async () => {
    const { service, update } = harness([[{ ...LEGACY, category: 'PRODUCT_CATALOG', department: 'SALES' }], [], []]);
    await service.updateLabels('doc-1', { category: null });
    expect(update()!.values[2]).toBeNull();
  });

  it('reports an unknown document rather than queueing work for it', async () => {
    const { service, queue } = harness([[]]);
    await expect(service.updateLabels('missing', { category: 'PRODUCT_CATALOG' })).rejects.toBeInstanceOf(NotFoundException);
    expect(queue.add).not.toHaveBeenCalled();
  });

  describe('reindex', () => {
    it('requeues a READY document, because its content did not fail — its labels moved', async () => {
      const { service, queue, calls } = harness([[{ id: 'doc-1' }], [], []]);
      const result = await service.reindex('doc-1');

      expect(result).toMatchObject({ document_id: 'doc-1', processing_status: 'QUEUED', reindex_queued: true });
      expect(calls.some((entry) => entry.sql.includes("processing_status='QUEUED'"))).toBe(true);
      expect(queue.add).toHaveBeenCalledWith('ingest-document', { document_id: 'doc-1' }, expect.objectContaining({ attempts: 3 }));
    });

    it('uses a fresh job id each time, so a retained job is never handed back instead', async () => {
      const first = harness([[{ id: 'doc-1' }], [], []]);
      await first.service.reindex('doc-1');
      await new Promise((resolve) => setTimeout(resolve, 2));
      const second = harness([[{ id: 'doc-1' }], [], []]);
      await second.service.reindex('doc-1');

      const jobIdOf = (queue: { add: { mock: { calls: unknown[][] } } }) =>
        (queue.add.mock.calls[0]![2] as { jobId: string }).jobId;
      expect(jobIdOf(first.queue)).toMatch(/^reindex-doc-1-\d+$/);
      expect(jobIdOf(first.queue)).not.toBe(jobIdOf(second.queue));
    });

    it('reports an unknown document', async () => {
      const { service, queue } = harness([[]]);
      await expect(service.reindex('missing')).rejects.toBeInstanceOf(NotFoundException);
      expect(queue.add).not.toHaveBeenCalled();
    });
  });
});
