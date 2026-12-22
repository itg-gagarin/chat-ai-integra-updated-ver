import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { EmbeddingProvider, EmbeddingResult } from './llm.types';

/**
 * Embedding-only provider. Chat and classification moved to Anthropic; embeddings stay here with the
 * same model so existing vectors in langchain_vectors/knowledge_chunks remain comparable (no re-index).
 */
@Injectable()
export class OpenRouterProvider implements EmbeddingProvider {
  private readonly baseUrl = process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1';
  private readonly timeout = Number(process.env.OPENROUTER_TIMEOUT_MS ?? 30000);

  async embed(texts: string[]): Promise<number[][]> {
    return (await this.embedDetailed(texts)).vectors;
  }

  /** The vectors, plus the model and the prompt tokens OpenRouter reports, for llm_calls. */
  async embedDetailed(texts: string[]): Promise<EmbeddingResult> {
    const model = process.env.OPENROUTER_EMBEDDING_MODEL ?? '';
    if (!process.env.OPENROUTER_API_KEY || !model) throw new ServiceUnavailableException('OpenRouter embedding model is not configured');
    const payload = await this.request('/embeddings', { model, input: texts });
    const rows = payload.data as Array<{ index: number; embedding: number[] }> | undefined;
    if (!rows || rows.length !== texts.length) throw new ServiceUnavailableException('Embedding response count mismatch');
    const usage = payload.usage as { prompt_tokens?: number } | undefined;
    return {
      vectors: rows.sort((a, b) => a.index - b.index).map((row) => row.embedding),
      // The configured name, not the provider's echo ("text-embedding-3-small" without its
      // "openai/" prefix): it is what the lookup compares stored embeddings against.
      model,
      usage: typeof usage?.prompt_tokens === 'number' ? { input_tokens: usage.prompt_tokens } : undefined,
    };
  }

  private async request(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.timeout);
      try {
        const response = await fetch(`${this.baseUrl}${path}`, {
          method: 'POST', signal: controller.signal,
          headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json',
            'HTTP-Referer': process.env.FRONTEND_URL ?? 'http://localhost:5173', 'X-Title': process.env.APP_NAME ?? 'Integra AI Assistant' },
          body: JSON.stringify(body),
        });
        if (response.ok) return await response.json() as Record<string, unknown>;
        const detail = (await response.text()).slice(0, 500);
        if (![408, 429, 500, 502, 503, 504].includes(response.status)) throw new Error(`OpenRouter ${response.status}: ${detail}`);
        lastError = new Error(`OpenRouter transient error ${response.status}: ${detail}`);
      } catch (error) {
        lastError = error;
        if (attempt === 2) break;
      } finally { clearTimeout(timeout); }
      await new Promise((resolve) => setTimeout(resolve, 250 * (2 ** attempt)));
    }
    throw new ServiceUnavailableException(lastError instanceof Error ? lastError.message : 'OpenRouter unavailable');
  }
}
