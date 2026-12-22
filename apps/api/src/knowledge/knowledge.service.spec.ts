import { describe, expect, it, vi } from 'vitest';
import { KnowledgeService } from './knowledge.service';

function harness(status: string | null) {
  const database = {
    query: vi.fn()
      .mockResolvedValueOnce({ rows: status ? [{ processing_status: status }] : [] })
      .mockResolvedValueOnce({ rows: [] }),
  };
  const queue = { add: vi.fn().mockResolvedValue({}) };
  const service = new KnowledgeService(
    database as never, {} as never, {} as never, {} as never, {} as never, {} as never, queue as never,
  );
  return { service, database, queue };
}

describe('KnowledgeService retry', () => {
  it('requeues a failed document with a new job id and clears its recorded error', async () => {
    const { service, database, queue } = harness('FAILED');

    await expect(service.retry('document-1')).resolves.toEqual({ document_id: 'document-1', processing_status: 'QUEUED' });

    expect(database.query).toHaveBeenNthCalledWith(2,
      expect.stringContaining("processing_status='QUEUED', error_message=NULL"), ['document-1']);
    expect(queue.add).toHaveBeenCalledWith('ingest-document', { document_id: 'document-1' }, expect.objectContaining({
      jobId: expect.stringMatching(/^retry-document-1-\d+$/), attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
    }));
  });

  it.each(['QUEUED', 'PROCESSING', 'READY'])('refuses to retry a document that is %s', async (status) => {
    const { service, database, queue } = harness(status);

    await expect(service.retry('document-1')).rejects.toThrow(`Only FAILED documents can be retried (current status: ${status})`);

    expect(database.query).toHaveBeenCalledTimes(1);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('returns not found without queuing work for an unknown document', async () => {
    const { service, queue } = harness(null);

    await expect(service.retry('missing')).rejects.toThrow('Knowledge document missing not found');

    expect(queue.add).not.toHaveBeenCalled();
  });
});
