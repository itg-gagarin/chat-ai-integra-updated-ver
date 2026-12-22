import { Module } from '@nestjs/common';
import { AdminGuard } from '../rules/admin.guard';
import { ForwardRecipientsController } from './forward-recipients.controller';
import { ForwardRecipientsService } from './forward-recipients.service';
import { GmailConnectionService } from './gmail-connection.service';
import { GmailApiService } from './gmail-api.service';
import { GmailInboxConnection, InboxMailerService } from './gmail-inbox';
import { GmailController } from './gmail.controller';
import { MailerService } from './mailer.service';

/**
 * Outgoing email: the Gmail account connected in Settings, the transport that sends from it, and
 * the CC/BCC copies every PIC forward carries; and the customer mailbox of the email channel, which is
 * a connection of its own that is read as well as sent from. It imports nothing, so any module may import it.
 */
@Module({
  controllers: [GmailController, ForwardRecipientsController],
  providers: [GmailConnectionService, MailerService, GmailInboxConnection, InboxMailerService, GmailApiService, ForwardRecipientsService, AdminGuard],
  exports: [GmailConnectionService, MailerService, GmailInboxConnection, InboxMailerService, GmailApiService, ForwardRecipientsService],
})
export class MailModule {}
