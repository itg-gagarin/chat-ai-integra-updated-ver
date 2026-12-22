import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module';
import { MailModule } from '../mail/mail.module';
import { AdminGuard } from '../rules/admin.guard';
import { SettingsModule } from '../settings/settings.module';
import { EmailChannelController } from './email-channel.controller';
import { EmailSyncService } from './email-sync.service';

/** Email as a customer channel: the mailbox reader and its settings (docs/EMAIL-CHANNEL-PLAN.md). */
@Module({
  imports: [MailModule, SettingsModule, ChannelsModule],
  controllers: [EmailChannelController],
  providers: [EmailSyncService, AdminGuard],
})
export class EmailModule {}
