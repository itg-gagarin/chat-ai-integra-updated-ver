import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QUEUES } from '@integra/shared';
import { MailModule } from '../mail/mail.module';
import { AdminGuard } from '../rules/admin.guard';
import { AlertRecipientsController } from './alert-recipients.controller';
import { AlertRecipientsService } from './alert-recipients.service';
import { AlertsService } from './alerts.service';
import { LlmCallsService } from './llm-calls.service';
import { ObservabilityController } from './observability.controller';

/**
 * Reading `llm_calls`, purging it, the alarm check and who it emails (docs/OBSERVABILITY-PLAN.md).
 * Recording a call is LlmModule's job and the correlation id is AppModule's middleware, so nothing
 * on the message path depends on this module.
 */
@Module({
  imports: [BullModule.registerQueue({ name: QUEUES.incoming }), MailModule],
  controllers: [ObservabilityController, AlertRecipientsController],
  providers: [LlmCallsService, AlertsService, AlertRecipientsService, AdminGuard],
})
export class ObservabilityModule {}
