import { Injectable, OnModuleDestroy } from '@nestjs/common';
import type { Document } from '@langchain/core/documents';
import { PGVectorStore } from '@langchain/community/vectorstores/pgvector';
import { DatabaseService } from '../database/database.service';
import { EmbeddingService } from './embedding.service';

@Injectable()
export class VectorStoreService implements OnModuleDestroy {
  private readonly store: PGVectorStore;
  constructor(embedding: EmbeddingService, database: DatabaseService) {
    this.store = new PGVectorStore(embedding, {
      pool: database.pool,
      tableName: 'langchain_vectors',
      skipInitializationCheck: true,
      columns: { idColumnName: 'id', vectorColumnName: 'embedding', contentColumnName: 'content', metadataColumnName: 'metadata' },
    });
  }

  addDocuments(documents: Document[], ids: string[]) { return this.store.addDocuments(documents, { ids }); }
  addVectors(vectors: number[][], documents: Document[], ids: string[]) { return this.store.addVectors(vectors, documents, { ids }); }
  deleteByDocument(documentId: string) { return this.store.delete({ filter: { document_id: documentId } }); }
  similaritySearch(query: string, topK: number, filter?: Record<string, unknown>) { return this.store.similaritySearchWithScore(query, topK, filter as never); }
  async onModuleDestroy() { /* shared pool is closed by DatabaseService */ }
}
