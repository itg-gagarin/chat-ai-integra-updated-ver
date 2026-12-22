import { afterEach, describe, expect, it } from 'vitest';
import { Document } from '@langchain/core/documents';
import { RetrievalService } from './retrieval.service';

describe('RetrievalService minimum score', () => {
  const originalMinimum = process.env.RAG_MINIMUM_SCORE;
  afterEach(() => {
    if (originalMinimum === undefined) delete process.env.RAG_MINIMUM_SCORE;
    else process.env.RAG_MINIMUM_SCORE = originalMinimum;
  });

  it('keeps calibrated relevant hits and removes low-similarity hits', async () => {
    delete process.env.RAG_MINIMUM_SCORE;
    const relevant = new Document({ pageContent: 'Warranty policy', metadata: { chunk_index: 3 } });
    const unrelated = new Document({ pageContent: 'Unrelated content', metadata: { chunk_index: 1 } });
    const vectors = { similaritySearch: async () => [[relevant, 0.52], [unrelated, 0.69]] };
    const hits = await new RetrievalService(vectors as never).retrieve('warranty');
    expect(hits.map((hit) => hit.metadata.chunk_index)).toEqual([3]);
    expect(hits[0]?.score).toBeCloseTo(0.48);
  });

  it('allows a per-request threshold override', async () => {
    process.env.RAG_MINIMUM_SCORE = '0.9';
    const document = new Document({ pageContent: 'Warranty policy', metadata: {} });
    const vectors = { similaritySearch: async () => [[document, 0.52]] };
    expect(await new RetrievalService(vectors as never).retrieve('warranty', { minimumScore: 0.45 })).toHaveLength(1);
  });
});
