import { Injectable } from '@nestjs/common';
import type { RetrievalHit } from './retrieval.service';

@Injectable()
export class ContextBuilderService {
  build(hits: RetrievalHit[]): string {
    return hits.map((hit, index) => {
      const source = String(hit.metadata.source ?? hit.metadata.document_title ?? 'knowledge');
      const page = hit.metadata.page ? `, page ${String(hit.metadata.page)}` : '';
      return `SOURCE ${index + 1} (${source}${page}, relevance ${hit.score.toFixed(3)}):\n${hit.document.pageContent}`;
    }).join('\n\n');
  }
}
