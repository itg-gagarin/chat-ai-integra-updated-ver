import { Module } from '@nestjs/common';
import { AnthropicProvider } from './anthropic.provider';
import { LlmCallRecorder } from './llm-call-recorder.service';
import { AdminGuard } from '../rules/admin.guard';
import { ReplyModelsController } from './reply-models.controller';
import { ReplyModelsService } from './reply-models.service';
import { LlmService } from './llm.service';
import { CHAT_PROVIDER, EMBEDDING_PROVIDER } from './llm.types';
import { OpenRouterProvider } from './openrouter.provider';

@Module({
  controllers: [ReplyModelsController],
  providers: [
    AnthropicProvider,
    OpenRouterProvider,
    { provide: CHAT_PROVIDER, useExisting: AnthropicProvider },
    { provide: EMBEDDING_PROVIDER, useExisting: OpenRouterProvider },
    LlmCallRecorder,
    ReplyModelsService,
    AdminGuard,
    LlmService,
  ],
  exports: [LlmService, CHAT_PROVIDER, EMBEDDING_PROVIDER],
})
export class LlmModule {}
