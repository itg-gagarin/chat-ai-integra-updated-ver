import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { AlertRecipientsService } from './alert-recipients.service';
import { ConversationAlertsService } from './conversation-alerts.service';

/** Apart from ObservabilityModule so the message path can raise an alert without importing its controllers. */
@Module({
  imports: [MailModule],
  providers: [ConversationAlertsService, AlertRecipientsService],
  exports: [ConversationAlertsService, AlertRecipientsService],
})
export class ConversationAlertsModule {}
