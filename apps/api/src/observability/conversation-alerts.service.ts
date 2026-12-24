import { Injectable, Logger, Optional } from '@nestjs/common';
import { ALERT_REPEAT_MS, type ConversationAlertReason } from '../channels/conversation-rules';
import { DatabaseService } from '../database/database.service';
import { MailerService } from '../mail/mailer.service';
import { alertsEnabled } from './alert-rules';
import { AlertRecipientsService } from './alert-recipients.service';
import { errorText, logEvent } from './structured-log';

export interface ConversationAlertInput {
  conversation_id: string;
  /** The customer message it is about: the anchor of its burst. */
  inbound_message_id: string | null;
  reason: ConversationAlertReason;
  category?: string | null;
  pic_name?: string | null;
}

/** What the email says about each reason. English, like the system alarms: it goes to admins. */
const REASON_TEXT: Record<ConversationAlertReason, { title: string; detail: string }> = {
  quiet_complaint: {
    title: 'A customer needs a person',
    detail: 'A customer who already had the PIC contact wrote again with a complaint or a warning label. The assistant answered and forwarded the message to the same PIC.',
  },
  quiet_unread: {
    title: 'A customer message could not be read',
    detail: 'A customer who already had the PIC contact wrote again, and the classifier was unavailable. The assistant did not answer. The message was forwarded to the same PIC.',
  },
  takeover_unanswered: {
    title: 'A taken-over conversation closed unanswered',
    detail: 'Staff took a conversation over and did not answer the customer\'s last messages within the take-over window. The conversation was closed and the messages were sent to the PIC.',
  },
  confidential_unrouted: {
    title: 'A confidential message reached nobody',
    detail: 'A message in a confidential category could not be forwarded, because the category has no active PIC with an email address. It is not sent to anyone else. Add a PIC in Settings, then resend the message from the conversation.',
  },
  reply_undelivered: {
    title: 'A customer never received the reply',
    detail: 'WhatsApp or email did not accept the assistant\'s reply for too long, so it was not sent any more. The enquiry was sent to the PIC, who is asked to contact the customer directly.',
  },
  not_contacted: {
    title: 'A customer says nobody contacted them',
    detail: 'A customer wrote that nobody has contacted them yet. The message was sent to the PIC, marked urgent.',
  },
};

/**
 * Alerts about one conversation (docs/PHASE-2-PLAN.md item 1).
 *
 * The row is what Overview "Needs attention" reads and is written whatever ALERTS_ENABLED says;
 * the email follows that switch and the Settings alert list, like the system alarms. One alert per
 * conversation per hour: an angry customer writes five messages, and five emails would teach
 * people to ignore them. `raise` never throws: an alert that cannot be stored must not make the
 * job retry a reply the customer already has.
 */
@Injectable()
export class ConversationAlertsService {
  private readonly logger = new Logger(ConversationAlertsService.name);

  constructor(
    private readonly database: DatabaseService,
    @Optional() private readonly mailer?: MailerService,
    @Optional() private readonly recipients?: AlertRecipientsService,
  ) {}

  /** True when a new alert was recorded; false when one from the last hour already covers it. */
  async raise(input: ConversationAlertInput, env: Record<string, string | undefined> = process.env): Promise<boolean> {
    let recorded: boolean;
    try {
      recorded = await this.record(input);
    } catch (error) {
      logEvent(this.logger, 'error', 'conversation_alert_failed', { conversation_id: input.conversation_id, reason: input.reason, error: errorText(error) });
      return false;
    }
    if (!recorded) return false;
    const enabled = alertsEnabled(env);
    logEvent(this.logger, 'warn', 'conversation_alert', {
      conversation_id: input.conversation_id, inbound_message_id: input.inbound_message_id, reason: input.reason,
      email: enabled ? 'sending' : 'disabled',
    });
    if (enabled) {
      try {
        await this.email(input, env);
      } catch (error) {
        logEvent(this.logger, 'error', 'alert_email_failed', { conversation_id: input.conversation_id, reason: input.reason, error: errorText(error) });
      }
    }
    return true;
  }

  /** The conversation row is locked first, so two jobs at once cannot both find the hour empty. */
  private record(input: ConversationAlertInput): Promise<boolean> {
    return this.database.transaction(async (client) => {
      await client.query('SELECT id FROM conversations WHERE id = $1 FOR UPDATE', [input.conversation_id]);
      const inserted = await client.query(
        `INSERT INTO conversation_alerts(conversation_id, inbound_message_id, reason)
         SELECT $1::uuid, $2::uuid, $3::text
         WHERE NOT EXISTS (
           SELECT 1 FROM conversation_alerts
           WHERE conversation_id = $1::uuid
             AND (created_at > now() - make_interval(secs => $4::numeric) OR inbound_message_id = $2::uuid)
         )`,
        [input.conversation_id, input.inbound_message_id, input.reason, ALERT_REPEAT_MS / 1000],
      );
      return Boolean(inserted.rowCount);
    });
  }

  /**
   * No name, number or message text: the alert list is a mailing list, and the conversation itself
   * is limited to the departments that may read it.
   */
  private async email(input: ConversationAlertInput, env: Record<string, string | undefined>) {
    const to = this.recipients ? await this.recipients.list() : [];
    if (!to.length || !this.mailer) {
      logEvent(this.logger, 'warn', 'alert_no_recipients', { alerts: [input.reason], hint: 'Settings → Email sender → Alert recipients' });
      return;
    }
    const { title, detail } = REASON_TEXT[input.reason];
    const app = env.APP_NAME?.trim() || 'Integra Assistant';
    const lines = [
      detail,
      [`Category: ${input.category ?? 'unknown'}`, `PIC: ${input.pic_name ?? 'none'}`, `Conversation: ${input.conversation_id}`].join('\n'),
      'Open it from Overview, under Needs attention. You will get at most one of these per conversation per hour.',
    ];
    const domain = await this.mailer.messageIdDomain();
    for (const [index, address] of to.entries()) {
      try {
        await this.mailer.send({
          to: address, subject: `[${app}] ${title}`,
          text: lines.join('\n\n'),
          html: lines.map((line) => `<p>${escapeHtml(line).replace(/\n/g, '<br>')}</p>`).join(''),
          message_id: `<conversation-alert-${input.conversation_id}-${Date.now()}-${index}@${domain}>`,
        });
      } catch (error) {
        logEvent(this.logger, 'error', 'alert_email_failed', { conversation_id: input.conversation_id, reason: input.reason, error: errorText(error) });
      }
    }
  }
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
