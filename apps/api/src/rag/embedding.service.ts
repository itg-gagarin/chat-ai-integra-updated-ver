import { Injectable } from '@nestjs/common';
import type { EmbeddingsInterface } from '@langchain/core/embeddings';
import { LlmService } from '../llm/llm.service';

@Injectable()
export class EmbeddingService implements EmbeddingsInterface {
  constructor(private readonly llm: LlmService) {}
  async embedDocuments(documents: string[]): Promise<number[][]> { return (await this.llm.embedRecorded(documents, { purpose: 'knowledge_index' })).vectors; }
  async embedQuery(document: string): Promise<number[]> { return (await this.llm.embedRecorded([document], { purpose: 'knowledge_search' })).vectors[0]!; }
}
