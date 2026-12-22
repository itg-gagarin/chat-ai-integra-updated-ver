import { z } from 'zod';

const bool = z.preprocess((value) => value === true || value === 'true', z.boolean());
const optionalUrl = z.string().url().or(z.literal('')).default('');

export const EnvironmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_NAME: z.string().default('Integra AI Assistant'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  FRONTEND_URL: z.string().url().default('http://localhost:5173'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  OPENROUTER_API_KEY: z.string().default(''),
  OPENROUTER_BASE_URL: z.string().url().default('https://openrouter.ai/api/v1'),
  OPENROUTER_EMBEDDING_MODEL: z.string().default(''),
  OPENROUTER_TIMEOUT_MS: z.coerce.number().positive().default(30000),
  ANTHROPIC_API_KEY: z.string().default(''),
  ANTHROPIC_MODEL: z.string().default('claude-sonnet-5'),
  ANTHROPIC_CLASSIFIER_MODEL: z.string().default('claude-haiku-4-5'),
  ANTHROPIC_MAX_TOKENS: z.coerce.number().int().positive().default(1024),
  EMBEDDING_DIMENSION: z.coerce.number().int().positive().default(1536),
  RAG_MINIMUM_SCORE: z.coerce.number().min(0).max(1).default(0.4),
  RECENT_MESSAGE_LIMIT: z.coerce.number().int().min(2).max(20).default(8),
  MAX_RESPONSE_LENGTH: z.coerce.number().int().min(160).max(4000).default(1200),
  CONVERSATION_SUMMARY_ENABLED: bool.default(true),
  MINIO_ENDPOINT: z.string().default(''),
  MINIO_PORT: z.coerce.number().int().positive().default(443),
  MINIO_USE_SSL: bool.default(true),
  MINIO_ACCESS_KEY: z.string().default(''),
  MINIO_SECRET_KEY: z.string().default(''),
  MINIO_BUCKET_RAG: z.string().default('ai-knowledge'),
  MINIO_REGION: z.string().default(''),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(20 * 1024 * 1024),
  WA_GATEWAY_BASE_URL: optionalUrl,
  WA_GATEWAY_SERVICE_TOKEN: z.string().default(''),
  WHATSAPP_PHONE_NUMBER_ID: z.string().default(''),
  DEVICE_TOKEN: z.string().default(''),
  // PIC forwards leave by email (2026-10-22) from the Gmail account connected in Settings, with
  // this Google OAuth client.
  GOOGLE_OAUTH_CLIENT_ID: z.string().default(''),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().default(''),
  GOOGLE_OAUTH_REDIRECT_URI: optionalUrl,
  FORWARD_EMAIL_NAME: z.string().default('Integra Assistant'),
  FORWARD_ATTACHMENT_MAX_BYTES: z.coerce.number().int().positive().default(18 * 1024 * 1024),
  WA_WEBHOOK_SECRET: z.string().default(''),
  AI_SERVICE_TOKEN: z.string().min(1),
  RULES_DIR: z.string().default('./rule'),
  RULES_REQUIRED: bool.default(true),
  RULES_RELOAD_ON_START: bool.default(true),
  JWT_SECRET: z.string().min(16),
  JWT_EXPIRES_IN_SECONDS: z.coerce.number().int().min(300).max(86400).default(28800),
  ADMIN_EMAIL: z.string().email().default('admin@integra.local'),
  ADMIN_PASSWORD: z.string().min(10).default('change-me-admin'),
  ADMIN_DISPLAY_NAME: z.string().min(1).default('Integra Administrator'),
}).superRefine((env, ctx) => {
  if (env.NODE_ENV === 'production' && (env.JWT_SECRET === 'change-me-in-production' || env.ADMIN_PASSWORD === 'change-me-admin')) {
    ctx.addIssue({ code: 'custom', path: ['ADMIN_PASSWORD'], message: 'Production must replace default admin password and JWT secret' });
  }
});

export type Environment = z.infer<typeof EnvironmentSchema>;

export function validateEnvironment(input: Record<string, unknown>): Environment {
  const result = EnvironmentSchema.safeParse(input);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${fields}`);
  }
  return result.data;
}
