import { Injectable } from '@nestjs/common';
import { LlmService } from '../llm/llm.service';
import { ContextBuilderService } from './context-builder.service';
import { QueryContextualizerService } from './query-contextualizer.service';
import { RetrievalService } from './retrieval.service';

@Injectable()
export class RagChainService {
  constructor(
    private readonly contextualizer: QueryContextualizerService,
    private readonly retrieval: RetrievalService,
    private readonly contextBuilder: ContextBuilderService,
    private readonly llm: LlmService,
  ) {}

  async run(question: string, history: string[], options: { filter?: Record<string, unknown>; topK?: number; minimumScore?: number; language?: string; generateAnswer?: boolean; standaloneQuery?: string }) {
    const rewritten_query = options.standaloneQuery ?? await this.contextualizer.contextualize(question, history);
    const hits = await this.retrieval.retrieve(rewritten_query, options);
    const context = this.contextBuilder.build(hits);
    if (!hits.length) return { rewritten_query, hits: [], context: '', answer: null, supported: false };
    if (options.generateAnswer === false) return { rewritten_query, hits, context, answer: null, supported: true };
    const response = await this.llm.chat([
      { role: 'system', content: `Answer in ${options.language ?? 'id'} using only supplied evidence. Use a concise, natural WhatsApp style. If the evidence does not fully answer the question, state what is known and ask at most one necessary question. Never invent facts, output raw JSON, use generic team-confirmation phrases, or add a routine sign-off.` },
      { role: 'user', content: `QUESTION:\n${question}\n\nEVIDENCE:\n${context}` },
    ], { purpose: 'rag_answer' });
    return { rewritten_query, hits, context, answer: response.content, supported: true, model: response.model, usage: response.usage, latency_ms: response.latency_ms };
  }
}
