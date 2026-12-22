import { Injectable } from '@nestjs/common';
import type { Document } from '@langchain/core/documents';
import { VectorStoreService } from './vector-store.service';

export interface RetrievalHit { document: Document; score: number; metadata: Record<string, unknown>; }

@Injectable()
export class RetrievalService {
  constructor(private readonly vectors: VectorStoreService) {}
  async retrieve(query: string, options: { topK?: number; minimumScore?: number; filter?: Record<string, unknown> } = {}): Promise<RetrievalHit[]> {
    const results = await this.vectors.similaritySearch(query, options.topK ?? 5, options.filter);
    const configuredMinimum = Number(process.env.RAG_MINIMUM_SCORE ?? 0.4);
    const minimumScore = options.minimumScore ?? (Number.isFinite(configuredMinimum) ? configuredMinimum : 0.4);
    // PGVectorStore returns cosine distance: lower is more relevant. Convert it to a 0..1 similarity.
    return results.map(([document, distance]) => ({ document, score: Math.max(0, Math.min(1, 1 - distance)), metadata: document.metadata }))
      .filter((hit) => hit.score >= minimumScore);
  }
}
