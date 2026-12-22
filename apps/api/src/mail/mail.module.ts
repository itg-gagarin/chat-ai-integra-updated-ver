import { Module } from '@nestjs/common';
import { AdminGuard } from '../rules/admin.guard';
import { ForwardRecipientsController } from './forward-recipients.controller';
import { ForwardRecipientsService } from './forward-recipients.service';
import { GmailConnectionService } from './gmail-connection.service';
import { GmailController } from './gmail.controller';
import { MailerService } from './mailer.service';

/**
 * Outgoing email: the Gmail account connected in Settings, the transport that sends from it, and
 * the CC/BCC copies every PIC forward carries. PIC forwards are its only user today. It imports
 * nothing, so any module may import it.
 */
@Module({
  controllers: [GmailController, ForwardRecipientsController],
  providers: [GmailConnectionService, MailerService, ForwardRecipientsService, AdminGuard],
  exports: [MailerService, ForwardRecipientsService],
})
export class MailModule {}
