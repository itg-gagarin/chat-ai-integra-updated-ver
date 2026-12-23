import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module';
import { OrchestratorModule } from '../orchestrator/orchestrator.module';
import { PicModule } from '../pic/pic.module';
import { MailModule } from '../mail/mail.module';
import { AdminGuard } from '../rules/admin.guard';
import { RulesModule } from '../rules/rules.module';
import { SettingsModule } from '../settings/settings.module';
import { EmailChannelController } from './email-channel.controller';
import { EmailPreviewService } from './email-preview.service';
import { EmailSyncService } from './email-sync.service';

/** Email as a customer channel: the mailbox reader and its settings (docs/EMAIL-CHANNEL-PLAN.md). */
@Module({
  imports: [MailModule, SettingsModule, ChannelsModule, OrchestratorModule, PicModule, RulesModule],
  controllers: [EmailChannelController],
  providers: [EmailSyncService, EmailPreviewService, AdminGuard],
})
export class EmailModule {}
