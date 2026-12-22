import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { ConversationAlertsModule } from '../observability/conversation-alerts.module';
import { RulesModule } from '../rules/rules.module';
import { AdminGuard } from '../rules/admin.guard';
import { PicController } from './pic.controller';
import { PicForwardPreviewService } from './pic-forward-preview.service';
import { PicForwardingService } from './pic-forwarding.service';
import { PicRegistryService } from './pic-registry.service';

/** PIC forwards leave by email (MailModule) since 2026-10-22, no longer from a WhatsApp device. */
@Module({
  imports: [RulesModule, MailModule, ConversationAlertsModule],
  controllers: [PicController],
  providers: [PicRegistryService, PicForwardingService, PicForwardPreviewService, AdminGuard],
  exports: [PicRegistryService, PicForwardingService, PicForwardPreviewService],
})
export class PicModule {}
