import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QUEUES } from '@integra/shared';
import { ClassifierModule } from '../classifier/classifier.module';
import { LlmModule } from '../llm/llm.module';
import { ObservabilityModule } from '../observability/observability.module';
import { AdminGuard } from '../rules/admin.guard';
import { RulesModule } from '../rules/rules.module';
import { ModelUsageService } from './model-usage.service';
import { OperationsOverviewService } from './operations-overview.service';
import { OthersRecheckService } from './others-recheck.service';
import { ReportingController } from './reporting.controller';
import { ReportExportService } from './report-export.service';
import { ReportingService } from './reporting.service';
import { TopicSorterService } from './topic-sorter.service';

@Module({
  imports: [RulesModule, ClassifierModule, LlmModule, ObservabilityModule, BullModule.registerQueue({ name: QUEUES.incoming })],
  controllers: [ReportingController],
  providers: [ReportingService, ReportExportService, OperationsOverviewService, ModelUsageService, TopicSorterService, OthersRecheckService, AdminGuard],
  exports: [ReportingService],
})
export class ReportingModule {}
