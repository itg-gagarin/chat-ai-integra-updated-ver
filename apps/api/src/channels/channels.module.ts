import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QUEUES } from '@integra/shared';
import { PicModule } from '../pic/pic.module';
import { AdminGuard } from '../rules/admin.guard';
import { GatewayClientService } from './gateway-client.service';
import { ChannelMessageService } from './channel-message.service';
import { ChannelsController } from './channels.controller';
import { MailModule } from '../mail/mail.module';
import { EmailReplyService } from './email-reply.service';
import { IntakeModule } from '../intake/intake.module';
import { ConversationAlertsModule } from '../observability/conversation-alerts.module';
import { SettingsModule } from '../settings/settings.module';
import { BulkExportController, BulkExportJobController } from './bulk-export.controller';
import { BulkExportService } from './bulk-export.service';
import { ContactNamesService } from './contact-names.service';
import { WhatsAppStaffService } from './whatsapp-staff.service';
import { ConversationExportService } from './conversation-export.service';
import { ConversationHistoryService } from './conversation-history.service';
import { ConversationResolutionService } from './conversation-resolution.service';
import { InboundBurstService } from './inbound-burst.service';
import { WebhookSignatureGuard } from './webhook-signature.guard';

@Module({ imports: [BullModule.registerQueue({ name: QUEUES.incoming }), PicModule, MailModule, IntakeModule, SettingsModule, ConversationAlertsModule], controllers: [ChannelsController, BulkExportController, BulkExportJobController], providers: [GatewayClientService, EmailReplyService, ChannelMessageService, ConversationHistoryService, ConversationExportService, BulkExportService, ConversationResolutionService, InboundBurstService, ContactNamesService, WhatsAppStaffService, AdminGuard, WebhookSignatureGuard], exports: [ChannelMessageService] })
export class ChannelsModule {}
