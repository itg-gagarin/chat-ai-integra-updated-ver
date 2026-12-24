import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QUEUES } from '@integra/shared';
import { LlmModule } from '../llm/llm.module';
import { ObservabilityModule } from '../observability/observability.module';
import { AdminGuard } from '../rules/admin.guard';
import { RulesModule } from '../rules/rules.module';
import { ModelUsageService } from './model-usage.service';
import { OperationsOverviewService } from './operations-overview.service';
import { ReportingController } from './reporting.controller';
import { ReportExportService } from './report-export.service';
import { ReportingService } from './reporting.service';
import { TopicSorterService } from './topic-sorter.service';

@Module({
  imports: [RulesModule, LlmModule, ObservabilityModule, BullModule.registerQueue({ name: QUEUES.incoming })],
  controllers: [ReportingController],
  providers: [ReportingService, ReportExportService, OperationsOverviewService, ModelUsageService, TopicSorterService, AdminGuard],
  exports: [ReportingService],
})
export class ReportingModule {}
