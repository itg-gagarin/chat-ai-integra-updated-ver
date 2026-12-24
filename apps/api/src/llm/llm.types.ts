export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  /** System messages only: mark a stable prefix so the provider sets a cache breakpoint after it. */
  cache?: boolean;
}
export interface LlmUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  cache_creation_input_tokens?: number;
  /** Zero across repeated identical-prefix requests means something is invalidating the cache. */
  cache_read_input_tokens?: number;
}
export interface LlmResponse<T = string> { id?: string; content: T; model: string; usage?: LlmUsage; latency_ms: number; }
/**
 * Why a model was called, recorded on every `llm_calls` row. A fixed list, passed by the caller
 * rather than guessed from the prompt; a new caller adds its own value here.
 */
export const LLM_PURPOSES = [
  'classify_category', 'classify_product', 'intake_extract', 'reply',
  // The clarifying question for a message nobody could place (2026-10-30).
  'unclear_reply',
  'rag_contextualize', 'rag_answer',
  // The knowledge base's own embeddings: a document being indexed, a question being searched.
  'knowledge_index', 'knowledge_search',
  // Labelled examples (2026-11-04): embedding the message to find approved corrections like it,
  // and embedding a correction once when a super admin approves it.
  'label_example_lookup', 'label_example_index',
  // The evaluation set (2026-11-04): the classifier and its example lookup run over approved
  // corrections, counted apart from live traffic.
  'label_evaluation', 'label_evaluation_lookup',
  // The wording of a rule suggestion, drafted on demand from approved corrections (2026-11-04).
  'label_suggestion',
  // Once a month: what keeps coming back in OTHERS (2026-12-22).
  'monthly_review',
  // The topic of a conversation none of whose messages has one, for the reports (2026-12-24).
  'sort_topic',
] as const;
export type LlmPurpose = (typeof LLM_PURPOSES)[number];

export interface ChatOptions {
  /** Required through LlmService, which records it; the providers ignore it. */
  purpose?: LlmPurpose;
  model?: string;
  temperature?: number;
  max_tokens?: number;
  signal?: AbortSignal;
  /** JSON Schema for structured outputs. When set, structuredChat constrains the reply with output_config.format. */
  json_schema?: Record<string, unknown>;
  /** Adaptive thinking. Ignored on models that do not support it; its tokens count against max_tokens. */
  thinking?: boolean;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

export interface ChatProvider {
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<LlmResponse>;
  structuredChat<T>(messages: ChatMessage[], parse: (value: unknown) => T, options?: ChatOptions): Promise<LlmResponse<T>>;
}

export interface EmbeddingProvider {
  embed(texts: string[]): Promise<number[][]>;
  /** The same call, with the model that answered and its token count, when the provider reports them. */
  embedDetailed?(texts: string[]): Promise<EmbeddingResult>;
}

export interface EmbeddingResult { vectors: number[][]; model: string | null; usage?: LlmUsage }

export const CHAT_PROVIDER = Symbol('CHAT_PROVIDER');
export const EMBEDDING_PROVIDER = Symbol('EMBEDDING_PROVIDER');
