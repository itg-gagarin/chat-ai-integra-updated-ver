import { Injectable, Logger } from '@nestjs/common';
import { ChannelMessageService } from '../channels/channel-message.service';
import type { StoredFile } from '../channels/email-reply.service';
import { DatabaseService } from '../database/database.service';
import { GmailApiError, GmailApiService, gmailFileUrl } from '../mail/gmail-api.service';
import { GmailConnectionService } from '../mail/gmail-connection.service';
import { GmailInboxConnection } from '../mail/gmail-inbox';
import { errorText, logEvent } from '../observability/structured-log';
import { EMAIL_POSITION_KEY, EmailChannelService } from '../settings/email-channel.service';
import type { EmailChannelSetting } from './email-policy';
import { copiedAddresses } from './email-rules';
import { parseAddresses, parseGmailMessage, type ParsedMail } from './mail-message';
import { splitMail } from './mail-split';
import { domainOf, inDomains, mailVerdict, senderOf } from './mail-verdict';
import { defaultStaffDomains } from './staff-domains';

/** One run stays well inside the minute between two, and inside the worker's own timeout. */
const RUN_BUDGET_MS = 45_000;
const MESSAGES_PER_RUN = 50;
const HISTORY_PAGES_PER_RUN = 10;
const SEARCH_PAGES = 20;
/** A dated search starts a little before the last good run, so nothing falls between the two. */
const SEARCH_OVERLAP_MS = 60 * 60 * 1000;
/** A mail that fails this many runs in a row is set aside, or it would hold up every mail behind it. */
const MAX_FAILURES = 5;

interface Position {
  email: string;
  history_id: string;
  /** When the mailbox was last read to the end. */
  synced_at: string;
  /** Found but not taken in yet, oldest first. */
  backlog: string[];
  failing?: { id: string; count: number } | null;
}

export interface EmailSyncResult {
  status: 'off' | 'not_connected' | 'started' | 'read' | 'failed';
  accepted: number; ignored: number; staff: number; failed: number; waiting: number; error?: string;
}

export interface EmailSyncStatus { last_read_at: string | null; waiting: number; error: string | null; error_at: string | null }

/**
 * Reads the customer mailbox once a minute (docs/EMAIL-CHANNEL-PLAN.md, §1 and §3): finds what is
 * new, decides what each mail is, and hands customers' mail to the same path WhatsApp takes.
 * Nothing in the mailbox is changed. Every step can run twice: a mail is stored under its Gmail id.
 */
@Injectable()
export class EmailSyncService {
  private readonly logger = new Logger(EmailSyncService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly channel: EmailChannelService,
    private readonly inbox: GmailInboxConnection,
    private readonly sender: GmailConnectionService,
    private readonly gmail: GmailApiService,
    private readonly messages: ChannelMessageService,
  ) {}

  async sync(now = new Date()): Promise<EmailSyncResult> {
    const result: EmailSyncResult = { status: 'off', accepted: 0, ignored: 0, staff: 0, failed: 0, waiting: 0 };
    const setting = await this.channel.get();
    if (setting.mode === 'off') return result;
    if (!await this.inbox.senderEmail()) return { ...result, status: 'not_connected' };
    try {
      const deadline = Date.now() + RUN_BUDGET_MS;
      const position = await this.find(now);
      if (!position) return { ...result, status: 'started' };
      result.status = 'read';
      await this.takeIn(position, setting, deadline, result);
      result.waiting = position.backlog.length;
      if (result.accepted || result.ignored || result.staff || result.failed) logEvent(this.logger, 'info', 'email_sync', { ...result });
      return result;
    } catch (error) {
      const detail = errorText(error);
      logEvent(this.logger, 'error', 'email_sync_failed', { error: detail });
      await this.database.query(
        `UPDATE app_settings SET value = value || jsonb_build_object('error', $2::text, 'error_at', $3::text) WHERE key = $1`,
        [EMAIL_POSITION_KEY, detail.slice(0, 300), now.toISOString()],
      );
      return { ...result, status: 'failed', error: detail };
    }
  }

  async status(): Promise<EmailSyncStatus> {
    const value = await this.stored();
    return { last_read_at: value?.synced_at ?? null, waiting: value?.backlog?.length ?? 0, error: value?.error ?? null, error_at: value?.error_at ?? null };
  }

  /**
   * The domains whose mail is a colleague's: the saved list, or those of the connected accounts, the
   * PICs and everyone copied in on answers. A PIC on a second company domain would otherwise be
   * taken for a customer, and answered.
   */
  async staffDomains(setting: Pick<EmailChannelSetting, 'staff_domains'>): Promise<string[]> {
    return setting.staff_domains
      ?? defaultStaffDomains([await this.inbox.senderEmail(), await this.sender.senderEmail(), ...await this.colleagues()]);
  }

  /** Every PIC, and everyone the email rules copy in. Colleagues whatever the domain list says. */
  private async colleagues(): Promise<string[]> {
    await this.channel.refreshRules();
    const pics = (await this.database.query<{ email: string }>(
      `SELECT DISTINCT lower(trim(email)) AS email FROM pic_contacts WHERE active AND email LIKE '%_@_%'`)).rows;
    return [...new Set([...pics.map((row) => row.email), ...copiedAddresses()])];
  }

  /** Brings the backlog up to date. Null on the first run, which only marks where reading starts. */
  private async find(now: Date): Promise<Position | null> {
    const email = (await this.inbox.senderEmail())!;
    const stored = await this.stored();
    if (!stored || stored.email !== email) {
      await this.save({ email, history_id: (await this.gmail.profile()).history_id, synced_at: now.toISOString(), backlog: [] });
      logEvent(this.logger, 'info', 'email_sync_started', {});
      return null;
    }
    const position: Position = {
      email, history_id: stored.history_id, synced_at: stored.synced_at, backlog: stored.backlog ?? [], failing: stored.failing ?? null,
    };
    const found: string[] = [];
    try {
      let page: string | null = null;
      for (let count = 0; count < HISTORY_PAGES_PER_RUN; count += 1) {
        const answer = await this.gmail.history(stored.history_id, page);
        found.push(...answer.records.flatMap((record) => record.message_ids));
        page = answer.next;
        // Stopped early, the next run goes on from the last record read, not from the newest one.
        position.history_id = page ? answer.records.at(-1)?.id ?? position.history_id : answer.history_id;
        if (!page) break;
      }
      if (!page) position.synced_at = now.toISOString();
    } catch (error) {
      if (!(error instanceof GmailApiError) || error.status !== 404) throw error;
      // Google keeps history for about a week, sometimes less. The position is taken before the
      // search: mail that arrives in between is then found twice rather than never.
      const next = (await this.gmail.profile()).history_id;
      found.length = 0;
      let page: string | null = null;
      for (let count = 0; count < SEARCH_PAGES; count += 1) {
        const answer = await this.gmail.since(new Date(Date.parse(stored.synced_at) - SEARCH_OVERLAP_MS), page);
        found.push(...answer.ids);
        page = answer.next;
        if (!page) break;
      }
      found.reverse();
      position.history_id = next;
      position.synced_at = now.toISOString();
      logEvent(this.logger, 'warn', 'email_history_expired', { found: found.length, truncated: Boolean(page) });
    }
    const known = await this.alreadyTaken(found);
    position.backlog = [...new Set([...position.backlog, ...found.filter((id) => !known.has(id))])];
    await this.save(position);
    return position;
  }

  private async takeIn(position: Position, setting: EmailChannelSetting, deadline: number, result: EmailSyncResult): Promise<void> {
    const staffDomains = [...await this.staffDomains(setting), ...await this.colleagues()];
    const sender = await this.sender.senderEmail();
    const ownAddresses = sender && sender !== position.email ? [sender] : [];
    for (let count = 0; count < MESSAGES_PER_RUN && position.backlog.length && Date.now() < deadline; count += 1) {
      const id = position.backlog[0]!;
      try {
        const raw = await this.gmail.message(id);
        // Null: deleted before it was read.
        if (raw) result[await this.handle(parseGmailMessage(raw), position.email, ownAddresses, staffDomains)] += 1;
      } catch (error) {
        const failures = position.failing?.id === id ? position.failing.count + 1 : 1;
        logEvent(this.logger, 'error', 'email_not_taken_in', { gmail_id: id, attempt: failures, error: errorText(error) });
        result.failed += 1;
        if (failures < MAX_FAILURES) {
          position.failing = { id, count: failures };
          await this.save(position);
          return;
        }
        await this.messages.ignoreEmail({ gmail_id: id, thread_id: id, received_at: new Date(), from: null, subject: '', reason: 'unreadable' });
      }
      position.backlog = position.backlog.slice(1);
      position.failing = null;
      await this.save(position);
    }
  }

  private async handle(mail: ParsedMail, mailbox: string, ownAddresses: string[], staffDomains: string[]): Promise<'accepted' | 'ignored' | 'staff'> {
    const known = Boolean((await this.database.query(
      `SELECT 1 FROM conversations WHERE channel = 'email' AND external_session_id = $1 LIMIT 1`, [mail.thread_id],
    )).rows[0]);
    const verdict = mailVerdict(mail, { mailbox, own_addresses: ownAddresses, staff_domains: staffDomains, known_thread: known });
    const { newest, rest } = splitMail(mail.text);
    const files: StoredFile[] = mail.files.map((file) => ({
      type: file.type, mime_type: file.mime_type, filename: file.filename, media_url: gmailFileUrl(mail.gmail_id, file.part_id),
    }));
    const ignore = async (reason: string) => {
      await this.messages.ignoreEmail({
        gmail_id: mail.gmail_id, thread_id: mail.thread_id, received_at: mail.received_at, from: mail.from?.address ?? null, subject: mail.subject, reason,
      });
      return 'ignored' as const;
    };
    if (verdict.kind === 'ignore') return ignore(verdict.reason);
    if (verdict.kind === 'staff_reply') {
      const recorded = await this.messages.recordStaffEmail({
        gmail_id: mail.gmail_id, thread_id: mail.thread_id, from: mail.from!.address, from_name: mail.from!.name,
        customers: verdict.customers, text: newest, quoted: rest, files,
      });
      // A colleague writing to somebody the platform has never heard from starts no conversation.
      return recorded ? 'staff' : ignore('staff');
    }
    const from = senderOf(mail, staffDomains)!;
    const wanted = mail.reply_to?.address;
    // An answer in a thread the platform has never seen: a colleague may already be handling it.
    const staffInThread = !known && mail.references.length > 0 && parseAddresses((await this.gmail.threadSenders(mail.thread_id)).join(', '))
      .some((entry) => entry.address !== mailbox && !ownAddresses.includes(entry.address) && inDomains(entry.address, staffDomains));
    await this.messages.acceptEmail({
      gmail_id: mail.gmail_id, thread_id: mail.thread_id, received_at: mail.received_at, subject: mail.subject, text: newest, quoted: rest, files,
      mail: {
        message_id: mail.message_id, references: mail.references, subject: mail.subject, from: from.address, from_name: from.name,
        answer_to: wanted && wanted !== mailbox && !ownAddresses.includes(wanted) && !inDomains(wanted, staffDomains) ? wanted : from.address,
        date: mail.received_at.toISOString(), to: mail.to.map((entry) => entry.address).slice(0, 50), cc: mail.cc.map((entry) => entry.address).slice(0, 50),
        ...(staffInThread ? { staff_in_thread: true } : {}),
      },
    });
    logEvent(this.logger, 'info', 'email_accepted', { gmail_id: mail.gmail_id, domain: domainOf(from.address), files: files.length, split: Boolean(rest) });
    return 'accepted';
  }

  private async alreadyTaken(ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = (await this.database.query<{ id: string }>(
      `SELECT external_message_id AS id FROM conversation_messages WHERE channel = 'email' AND external_message_id = ANY($1::text[])
       UNION SELECT external_message_id FROM channel_webhook_events WHERE channel = 'email' AND external_message_id = ANY($1::text[])`,
      [ids],
    )).rows;
    return new Set(rows.map((row) => row.id));
  }

  private async stored(): Promise<(Position & { error?: string | null; error_at?: string | null }) | null> {
    const row = (await this.database.query<{ value: Position }>('SELECT value FROM app_settings WHERE key = $1', [EMAIL_POSITION_KEY])).rows[0];
    return row?.value?.history_id ? row.value : null;
  }

  /** Written whole, so an error from an earlier run is cleared by the first one that works. */
  private async save(position: Position): Promise<void> {
    await this.database.query(
      `INSERT INTO app_settings(key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [EMAIL_POSITION_KEY, JSON.stringify(position)],
    );
  }
}
