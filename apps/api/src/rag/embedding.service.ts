import { Injectable } from '@nestjs/common';
import type { EmbeddingsInterface } from '@langchain/core/embeddings';
import { LlmService } from '../llm/llm.service';

@Injectable()
export class EmbeddingService implements EmbeddingsInterface {
  constructor(private readonly llm: LlmService) {}
  embedDocuments(documents: string[]): Promise<number[][]> { return this.llm.embed(documents); }
  async embedQuery(document: string): Promise<number[]> { return (await this.llm.embed([document]))[0]!; }
}
