import { Injectable } from '@nestjs/common';
import { LlmService } from '../llm/llm.service';

@Injectable()
export class QueryContextualizerService {
  constructor(private readonly llm: LlmService) {}
  async contextualize(query: string, history: string[]): Promise<string> {
    if (history.length === 0 || !/\b(ini|itu|tersebut|dia|mereka|kalau|bagaimana dengan|what about|it|that)\b/i.test(query)) return query;
    try {
      const result = await this.llm.chat([
        { role: 'system', content: 'Rewrite the latest message as one standalone factual search query. Preserve language and named entities. Return only the query.' },
        { role: 'user', content: `History:\n${history.slice(-6).join('\n')}\nLatest message: ${query}` },
      ], { purpose: 'rag_contextualize', temperature: 0, max_tokens: 180 });
      return result.content.trim();
    } catch { return query; }
  }
}
