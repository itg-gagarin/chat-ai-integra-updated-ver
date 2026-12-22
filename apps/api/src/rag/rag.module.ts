import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module';
import { EmbeddingService } from './embedding.service';
import { DocumentLoaderService } from './document-loader.service';
import { DocumentSplitterService } from './document-splitter.service';
import { VectorStoreService } from './vector-store.service';
import { RetrievalService } from './retrieval.service';
import { ContextBuilderService } from './context-builder.service';
import { QueryContextualizerService } from './query-contextualizer.service';
import { RagChainService } from './rag-chain.service';
import { RagController } from './rag.controller';
import { AdminGuard } from '../rules/admin.guard';

@Module({ imports: [LlmModule], controllers: [RagController], providers: [EmbeddingService, DocumentLoaderService, DocumentSplitterService, VectorStoreService, RetrievalService, ContextBuilderService, QueryContextualizerService, RagChainService, AdminGuard], exports: [EmbeddingService, DocumentLoaderService, DocumentSplitterService, VectorStoreService, RetrievalService, ContextBuilderService, QueryContextualizerService, RagChainService] })
export class RagModule {}
