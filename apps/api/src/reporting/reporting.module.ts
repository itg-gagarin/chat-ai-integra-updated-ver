import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QUEUES } from '@integra/shared';
import { AdminGuard } from '../rules/admin.guard';
import { RulesModule } from '../rules/rules.module';
import { ModelUsageService } from './model-usage.service';
import { OperationsOverviewService } from './operations-overview.service';
import { ReportingController } from './reporting.controller';
import { ReportingService } from './reporting.service';

@Module({
  imports: [RulesModule, BullModule.registerQueue({ name: QUEUES.incoming })],
  controllers: [ReportingController],
  providers: [ReportingService, OperationsOverviewService, ModelUsageService, AdminGuard],
  exports: [ReportingService],
})
export class ReportingModule {}
