import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { GmailConnectionService } from './gmail-connection.service';
import { MailerService } from './mailer.service';

export const GMAIL_INBOX_KEY = 'gmail_inbox';

/**
 * The mailbox customers write to (docs/EMAIL-CHANNEL-PLAN.md), connected apart from the account PIC
 * forwards leave from, so customer mail and forwards never share a mailbox unless someone connects
 * the same account twice.
 */
@Injectable()
export class GmailInboxConnection extends GmailConnectionService {
  protected override readonly settingKey = GMAIL_INBOX_KEY;
  protected override readonly missingMessage = 'Mailbox pelanggan belum dihubungkan. Hubungkan di Settings → Email channel.';

  constructor(database: DatabaseService) { super(database); }
}

/** Answers customers from their own mailbox: the forward mailer's transport, another account and name. */
@Injectable()
export class InboxMailerService extends MailerService {
  constructor(private readonly inbox: GmailInboxConnection) { super(inbox); }

  /** The mailbox customers write to. */
  address(): Promise<string | null> { return this.inbox.senderEmail(); }

  protected override senderName(): string {
    return process.env.EMAIL_REPLY_NAME?.trim() || 'Integra Group';
  }
}
