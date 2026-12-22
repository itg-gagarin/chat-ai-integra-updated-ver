import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QUEUES } from '@integra/shared';
import { RagModule } from '../rag/rag.module';
import { AdminGuard } from '../rules/admin.guard';
import { RulesModule } from '../rules/rules.module';
import { MinioStorageService } from './minio-storage.service';
import { KnowledgeService } from './knowledge.service';
import { KnowledgeController } from './knowledge.controller';

@Module({ imports: [RulesModule, BullModule.registerQueue({ name: QUEUES.ingestion }), RagModule], controllers: [KnowledgeController], providers: [MinioStorageService, KnowledgeService, AdminGuard], exports: [KnowledgeService, MinioStorageService] })
export class KnowledgeModule {}
