import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QUEUES } from '@integra/shared';
import { MailModule } from '../mail/mail.module';
import { AdminGuard } from '../rules/admin.guard';
import { AlertRecipientsController } from './alert-recipients.controller';
import { AlertsService } from './alerts.service';
import { ConversationAlertsModule } from './conversation-alerts.module';
import { LangfuseService } from './langfuse.service';
import { LlmCallsService } from './llm-calls.service';
import { ObservabilityController } from './observability.controller';

/**
 * Reading `llm_calls`, purging it, the alarm check and who it emails (docs/OBSERVABILITY-PLAN.md).
 * Recording a call is LlmModule's job and the correlation id is AppModule's middleware, so nothing
 * on the message path depends on this module.
 */
@Module({
  imports: [BullModule.registerQueue({ name: QUEUES.incoming }), MailModule, ConversationAlertsModule],
  controllers: [ObservabilityController, AlertRecipientsController],
  providers: [LangfuseService, LlmCallsService, AlertsService, AdminGuard],
  exports: [LangfuseService],
})
export class ObservabilityModule {}
