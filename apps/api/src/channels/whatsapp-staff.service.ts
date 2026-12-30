import { Injectable, Logger, Optional } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { ConversationSessionService, SESSION_STATUS } from '../intake/conversation-session.service';
import { errorText, logEvent } from '../observability/structured-log';
import { conversationCategoryJoins } from '../reporting/conversation-category.sql';
import { sessionWindows } from '../settings/session-windows';
import { isStaffNumberSql } from '../settings/staff-numbers.service';
import { TestingModeService } from '../settings/testing-mode.service';
import { GatewayBusy, readGateway, type ReadKind } from './gateway-reads';
import { gatewayMessage, isOwnSend, sentByPerson, settling, type GatewayMessage } from './whatsapp-staff';

export const WHATSAPP_STAFF_KEY = 'whatsapp_staff_sync';

const HOUR_MS = 3_600_000;
const PAGE = 200;
const PAGES = 5;
const PER_RUN = 40;
const MESSAGES = 50;
const RUN_TIMEOUT_MS = 8_000;
/** Asked while a customer waits for an answer, so it gives up sooner. */
const CHECK_TIMEOUT_MS = 3_000;
const OVERLAP_MS = 2 * 60_000;
const LOOK_BACK_MS = 24 * HOUR_MS;
const REFUSED_FOR_MS = HOUR_MS;
const FAILURES = 3;
const SEEN = 5_000;
/** Written this soon after the last message of a closed conversation, it is the end of that one. */
const SAME_TALK_MS = 10 * 60_000;

/** `from`: nothing sent before this is brought in. `since`: up to where the chat list has been read. */
interface Cursor { from: Date; since: Date }
/** Without an id: a number the platform has never heard from. */
interface Contact { id: string | null; external_id: string }
interface Target { id: string; status: string; last_message_at: Date | string | null; released_at: string | null; confidential: boolean }
type Counts = { added: number; taken_over: number; own: number };

const staffKey = (message: GatewayMessage) => `wa-staff:${message.id}`;
const instant = (value: unknown): number => (typeof value === 'string' ? new Date(value).getTime() : NaN);

/**
 * Brings in what staff send from WhatsApp itself, and hands those conversations to them: the
 * assistant stops, exactly as when Take over is pressed. Read from the gateway every minute, and
 * for one customer again right before the assistant answers them.
 *
 * Only from the moment this first ran. A chat staff start with a new number is shown from their first
 * message, unless it is a colleague's (Settings, staff numbers). A PIC who writes from their own number is not here: that message never passes the company's number.
 */
@Injectable()
export class WhatsAppStaffService {
  private readonly logger = new Logger(WhatsAppStaffService.name);
  private refusedUntil = 0;
  /** By number, the newest message of each chat already read, so an unchanged chat is not asked for again. */
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly database: DatabaseService,
    private readonly sessions: ConversationSessionService,
    @Optional() private readonly testing?: TestingModeService,
  ) {}

  async run(now = new Date()): Promise<Counts & { customers: number }> {
    const total = { customers: 0, added: 0, taken_over: 0, own: 0 };
    if (!this.ready()) return total;
    const cursor = await this.cursor();
    if (!cursor) {
      await this.save({ from: now, since: now });
      return total;
    }
    const sources: Record<string, number> = {};
    try {
      const changed = await this.changedSince(cursor.since.getTime() - OVERLAP_MS);
      const known = (await this.known(changed)).filter((entry) => this.seen.get(entry.contact.external_id) !== entry.at);
      const batch = known.slice(0, PER_RUN);
      let failures = 0;
      let handled = 0;
      for (const entry of batch) {
        try {
          const counts = await this.read(entry.contact, cursor, now, RUN_TIMEOUT_MS, sources);
          total.customers += 1; total.added += counts.added; total.taken_over += counts.taken_over; total.own += counts.own;
          // A message this new may have been left for the next run.
          if (now.getTime() - entry.at > OVERLAP_MS / 2) this.seen.set(entry.contact.external_id, entry.at);
        } catch (error) {
          if (error instanceof GatewayBusy) break;
          failures += 1;
          // One chat that cannot be read must not hold up the others; a gateway that is down stops the run.
          if (failures >= FAILURES || Date.now() < this.refusedUntil) throw error;
          logEvent(this.logger, 'warn', 'whatsapp_staff_chat_unread', { contact_id: entry.contact.id, error: errorText(error) });
        }
        handled += 1;
      }
      // Whoever was not reached is still ahead of the cursor, and first in line next time.
      const next = known[handled];
      await this.save({ from: cursor.from, since: next ? new Date(Math.min(next.at, now.getTime())) : now });
      if (this.seen.size > SEEN) this.seen.clear();
    } catch (error) {
      logEvent(this.logger, 'warn', 'whatsapp_staff_stopped', { ...total, error: errorText(error) });
      return total;
    }
    // The sources are the gateway's own words, and the only way to see what it calls each kind of send.
    if (total.added) logEvent(this.logger, 'info', 'whatsapp_staff_read', { ...total, sources });
    return total;
  }

  /** Before the assistant answers: did somebody already write to this customer? Never holds the message up. */
  async check(conversationId: string, now = new Date()): Promise<void> {
    try {
      if (!this.ready()) return;
      const row = (await this.database.query<Contact & { status: string }>(
        `SELECT ct.id, ct.external_id, c.status FROM conversations c JOIN contacts ct ON ct.id = c.contact_id
         WHERE c.id = $1 AND c.channel = 'whatsapp'`, [conversationId])).rows[0];
      if (!row || row.status === SESSION_STATUS.takenOver) return;
      const cursor = await this.cursor();
      if (!cursor) return;
      // What is already stored counts even when the gateway does not answer now.
      await this.heldSinceClosing(conversationId, row.id!, now);
      await this.read(row, cursor, now, CHECK_TIMEOUT_MS, {}, 'check');
    } catch (error) {
      logEvent(this.logger, 'warn', 'whatsapp_staff_check_failed', { conversation_id: conversationId, error: errorText(error) });
    }
  }

  private onOurLine(listed: unknown): GatewayMessage[] {
    const line = process.env.WHATSAPP_PHONE_NUMBER_ID;
    return (Array.isArray(listed) ? listed : []).map(gatewayMessage)
      .filter((message): message is GatewayMessage => message !== null && (!line || !message.number_id || message.number_id === line));
  }

  private ready(): boolean {
    return process.env.WA_STAFF_SYNC?.trim().toLowerCase() !== 'off'
      && Boolean(process.env.WA_GATEWAY_BASE_URL && process.env.WA_GATEWAY_SERVICE_TOKEN) && Date.now() >= this.refusedUntil;
  }

  private async cursor(): Promise<Cursor | null> {
    const value = (await this.database.query<{ value: { from?: unknown; since?: unknown } | null }>(
      'SELECT value FROM app_settings WHERE key = $1', [WHATSAPP_STAFF_KEY])).rows[0]?.value;
    const from = instant(value?.from);
    const since = instant(value?.since);
    return Number.isFinite(from) && Number.isFinite(since) ? { from: new Date(from), since: new Date(since) } : null;
  }

  private async save(cursor: Cursor): Promise<void> {
    await this.database.query(
      `INSERT INTO app_settings(key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [WHATSAPP_STAFF_KEY, JSON.stringify({ from: cursor.from.toISOString(), since: cursor.since.toISOString() })]);
  }

  /** Numbers whose chat has something newer, oldest first. The list is taken to be newest first. */
  private async changedSince(since: number): Promise<Array<{ digits: string; at: number }>> {
    const changed = new Map<string, number>();
    let next = '';
    for (let page = 0; page < PAGES; page += 1) {
      const body = await this.ask('live', `/public/conversations?limit=${PAGE}&channel=whatsapp${next ? `&cursor=${encodeURIComponent(next)}` : ''}`, RUN_TIMEOUT_MS, page > 0);
      const chats = Array.isArray(body?.data) ? body.data as Array<{ phone_number?: unknown; last_message?: { timestamp?: unknown } | null }> : [];
      let newer = 0;
      for (const chat of chats) {
        const at = instant(chat?.last_message?.timestamp);
        const digits = typeof chat?.phone_number === 'string' ? chat.phone_number.replace(/\D/g, '') : '';
        if (!digits || !(at > since)) continue;
        changed.set(digits, at);
        newer += 1;
      }
      const pagination = body?.pagination as { has_more?: unknown; next_cursor?: unknown } | undefined;
      next = typeof pagination?.next_cursor === 'string' ? pagination.next_cursor : '';
      if (!newer || pagination?.has_more !== true || !next) break;
    }
    return [...changed].map(([digits, at]) => ({ digits, at })).sort((a, b) => a.at - b.at);
  }

  private async known(changed: Array<{ digits: string; at: number }>): Promise<Array<{ contact: Contact; at: number }>> {
    if (!changed.length) return [];
    const at = new Map(changed.map((entry) => [entry.digits, entry.at]));
    const rows = (await this.database.query<Contact>(
      `SELECT id, external_id FROM contacts WHERE channel = 'whatsapp' AND external_id = ANY($1::text[])`,
      [changed.flatMap(({ digits }) => [digits, `+${digits}`])])).rows;
    const met = new Set(rows.map((contact) => contact.external_id.replace(/\D/g, '')));
    const strangers = changed.filter(({ digits }) => !met.has(digits) && digits.length >= 8).map(({ digits }) => ({ id: null, external_id: digits }));
    return [...rows, ...strangers].map((contact) => ({ contact, at: at.get(contact.external_id.replace(/\D/g, '')) ?? 0 })).sort((a, b) => a.at - b.at);
  }

  private async read(contact: Contact, cursor: Cursor, now: Date, timeout: number, sources: Record<string, number> = {}, kind: ReadKind = 'live'): Promise<Counts> {
    const counts: Counts = { added: 0, taken_over: 0, own: 0 };
    if (!await this.mayRead(contact.external_id)) return counts;
    const body = await this.ask(kind, `/public/conversations/${contact.external_id.replace(/\D/g, '')}/messages?limit=${MESSAGES}&direction=outbound`, timeout);
    const listed = (body?.data as { messages?: unknown } | undefined)?.messages;
    const from = Math.max(cursor.from.getTime(), now.getTime() - LOOK_BACK_MS);
    const messages = this.onOurLine(listed)
      .filter((message) => message.at.getTime() > from && !settling(message, now))
      .sort((a, b) => a.at.getTime() - b.at.getTime());
    if (!messages.length) return counts;

    const own = contact.id ? await this.ownSends(contact.id, new Date(from - HOUR_MS)) : { ids: new Set<string>(), texts: [] };
    for (const message of messages) {
      if (isOwnSend(message, own)) { counts.own += 1; continue; }
      const stored = await this.store(contact, message, now);
      if (!stored) continue;
      counts.added += 1;
      sources[message.source || 'NONE'] = (sources[message.source || 'NONE'] ?? 0) + 1;
      if (stored.taken_over) counts.taken_over += 1;
    }
    return counts;
  }

  /** The rules a customer's message goes through: testing mode, and only listed numbers off production. */
  private async mayRead(number: string): Promise<boolean> {
    if (process.env.NODE_ENV !== 'production') return Boolean(await this.testing?.listed(number));
    return this.testing ? (await this.testing.allows(number)).allowed : true;
  }

  private async ownSends(contactId: string, since: Date) {
    const rows = (await this.database.query<{ text: string | null; gateway_message_id: string | null }>(
      `SELECT m.content->>'text' AS text, da.gateway_message_id
       FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id
       LEFT JOIN delivery_attempts da ON da.message_id = m.id AND da.kind IN ('AUTO_REPLY', 'AGENT_REPLY')
       WHERE c.contact_id = $1 AND m.direction = 'OUTBOUND' AND m.created_at > $2 AND m.content->'author'->>'via' IS NULL`,
      [contactId, since.toISOString()])).rows;
    return {
      ids: new Set(rows.flatMap((row) => (row.gateway_message_id ? [row.gateway_message_id] : []))),
      texts: rows.flatMap((row) => (row.text ? [row.text] : [])),
    };
  }

  /** Into the customer's latest conversation, at the time it was sent. Null: already there, or no conversation. */
  private async store(contact: Contact, message: GatewayMessage, now: Date): Promise<{ taken_over: boolean } | null> {
    // Asked first, so that a message already kept never opens a conversation of its own.
    if ((await this.database.query(`SELECT 1 FROM conversation_messages WHERE channel = 'whatsapp' AND external_message_id = $1`, [staffKey(message)])).rows[0]) return null;
    const person = sentByPerson(message);
    let conversation = await this.latest(contact);
    // A report that is closed is over: what staff write later starts something else, and the customer's
    // answer would open a chat under their own name anyway.
    if (person && conversation?.confidential && conversation.status === SESSION_STATUS.closed && this.sinceLast(conversation, message) > SAME_TALK_MS) {
      conversation = await this.latest(contact, true);
    }
    if (!conversation && person) conversation = await this.open(contact, message, now);
    if (!conversation) return null;
    const closed = conversation.status === SESSION_STATUS.closed;
    const afterClosing = person && closed && this.sinceLast(conversation, message) > SAME_TALK_MS;
    const inserted = await this.insert(conversation.id, message, afterClosing);
    if (!inserted) return null;
    await this.database.query('UPDATE conversations SET last_message_at = GREATEST(last_message_at, $2::timestamptz) WHERE id = $1',
      [conversation.id, message.at.toISOString()]);

    const taken = person && !closed && this.holds(message.at, conversation.released_at, now) && await this.takeOver(conversation.id, now);
    logEvent(this.logger, 'info', 'whatsapp_staff_message', { conversation_id: conversation.id, message_id: inserted, source: message.source, taken_over: taken });
    return { taken_over: taken };
  }

  private sinceLast(conversation: Target, message: GatewayMessage): number {
    return message.at.getTime() - (conversation.last_message_at ? new Date(conversation.last_message_at).getTime() : 0);
  }

  private async latest(contact: Contact, named = false, client: Pick<DatabaseService, 'query'> = this.database): Promise<Target | undefined> {
    if (!contact.id) return undefined;
    return (await client.query<Target>(
      `SELECT * FROM (
         SELECT c.id, c.status, c.started_at, c.last_message_at, c.conversation_state->'released'->>'at' AS released_at,
                EXISTS (SELECT 1 FROM message_categories mc WHERE mc.code = labelled.category AND mc.confidential) AS confidential
         FROM conversations c ${conversationCategoryJoins('c')}
         WHERE c.contact_id = $1 AND c.channel = 'whatsapp') found
       WHERE NOT ($2::boolean AND confidential) ORDER BY started_at DESC LIMIT 1`, [contact.id, named])).rows[0];
  }

  /**
   * A conversation staff began. On the line the customer's answer will name, or that answer would open
   * a second one. The contact is locked as an incoming message locks it, so both arriving together
   * still make one. Not for a colleague's number.
   */
  private async open(contact: Contact, message: GatewayMessage, now: Date): Promise<Target | undefined> {
    const line = message.number_id ?? process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!line) return undefined;
    return this.database.transaction(async (client) => {
      if ((await client.query<{ staff: boolean }>(`SELECT ${isStaffNumberSql('$1::text')} AS staff`, [contact.external_id])).rows[0]?.staff) return undefined;
      contact.id = (await client.query<{ id: string }>(
        `INSERT INTO contacts(channel, external_id) VALUES ('whatsapp', $1)
         ON CONFLICT (channel, external_id) DO UPDATE SET updated_at = now() RETURNING id`, [contact.external_id])).rows[0]!.id;
      const existing = await this.latest(contact, true, client as unknown as Pick<DatabaseService, 'query'>);
      if (existing) return existing;
      // Too long ago to hold it: kept as a closed one, for the customer's next message to follow.
      const status = this.holds(message.at, null, now) ? 'AI_ACTIVE' : SESSION_STATUS.closed;
      return (await client.query<Target>(
        `INSERT INTO conversations(chatbot_id, contact_id, channel, external_session_id, status, started_at, last_message_at)
         SELECT id, $1, 'whatsapp', $2, $3, $4, $4 FROM chatbots WHERE code = 'INTEGRA_DEFAULT'
         RETURNING id, status, NULL::timestamptz AS last_message_at, NULL::text AS released_at, false AS confidential`,
        [contact.id, line, status, message.at.toISOString()])).rows[0];
    });
  }

  /** The message at the time it was sent, with its delivery. Null when it is already there. */
  private async insert(conversationId: string, message: GatewayMessage, afterClosing = false): Promise<string | null> {
    const key = staffKey(message);
    const inserted = (await this.database.query<{ id: string }>(
      `INSERT INTO conversation_messages(conversation_id,channel,external_message_id,direction,role,message_type,content,created_at)
       VALUES($1,'whatsapp',$2,'OUTBOUND','ASSISTANT',$3,$4,$5)
       ON CONFLICT (channel, external_message_id) WHERE external_message_id IS NOT NULL DO NOTHING RETURNING id`,
      [conversationId, key, message.type, JSON.stringify({
        type: message.type, ...(message.text ? { text: message.text } : {}), ...(message.media_url ? { media_url: message.media_url } : {}),
        author: { kind: 'agent', admin_id: null, email: null, name: null, via: sentByPerson(message) ? 'whatsapp' : 'api' },
        ...(afterClosing ? { after_closing: true } : {}),
      }), message.at.toISOString()])).rows[0];
    if (!inserted) return null;
    // As a delivery of its own, so the thread shows its ticks and a later receipt finds it.
    await this.database.query(
      `INSERT INTO delivery_attempts(message_id, idempotency_key, endpoint, status, gateway_message_id, kind, attempted_at)
       VALUES ($1,$2,$3,$4,$5,'AGENT_REPLY',$6) ON CONFLICT (idempotency_key, kind) DO NOTHING`,
      [inserted.id, key, process.env.WA_GATEWAY_BASE_URL ?? '', ['DELIVERED', 'READ'].includes(message.status) ? message.status : 'SENT',
        message.wam_id ?? message.id, message.at.toISOString()]);
    return inserted.id;
  }

  /** Not once somebody handed the conversation back after it, and not past the take-over window. */
  private holds(at: Date, releasedAt: string | null, now: Date): boolean {
    const released = instant(releasedAt);
    return !(at.getTime() <= released) && at.getTime() > now.getTime() - sessionWindows().takeover_hours * HOUR_MS;
  }

  /** Staff wrote after the last conversation had closed; this is the customer answering them. */
  private async heldSinceClosing(conversationId: string, contactId: string, now: Date): Promise<void> {
    const row = (await this.database.query<{ at: Date | string; released_at: string | null }>(
      `SELECT m.created_at AS at, c.conversation_state->'released'->>'at' AS released_at
       FROM conversations c
       JOIN conversations earlier ON earlier.contact_id = c.contact_id AND earlier.id <> c.id AND earlier.started_at < c.started_at
       JOIN conversation_messages m ON m.conversation_id = earlier.id AND m.direction = 'OUTBOUND' AND (m.content->>'after_closing')::boolean
       WHERE c.id = $1 AND c.contact_id = $2 AND NOT EXISTS (
         SELECT 1 FROM conversations between_them WHERE between_them.contact_id = c.contact_id
           AND between_them.started_at > m.created_at AND between_them.started_at < c.started_at)
       ORDER BY m.created_at DESC LIMIT 1`, [conversationId, contactId])).rows[0];
    if (row && this.holds(new Date(row.at), row.released_at, now)) await this.takeOver(conversationId, now);
  }

  private async takeOver(conversationId: string, now: Date): Promise<boolean> {
    const result = await this.sessions.takeOver(conversationId, { id: 'whatsapp', email: '', name: 'WhatsApp' }, now);
    return result.outcome === 'taken_over';
  }

  private async ask(kind: ReadKind, path: string, timeout: number, more = false): Promise<Record<string, unknown> | null> {
    const response = await readGateway(kind, path, timeout, more);
    if (response.status === 404) return null;
    if (response.status === 401 || response.status === 403) this.refusedUntil = Date.now() + REFUSED_FOR_MS;
    if (!response.ok) throw new Error(`The gateway answered ${response.status} to a chat lookup`);
    return await response.json() as Record<string, unknown>;
  }
}
