import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { IncomingMessage } from '@integra/shared';
import { DatabaseService } from '../database/database.service';
import { logEvent } from '../observability/structured-log';
import { BURST_LOOKBACK_MS, planBurstClaim, type BurstCandidate } from './conversation-rules';

/**
 * How long intake waits after a message before processing it. WhatsApp users send one thought as
 * several bubbles a few seconds apart — "Halo", then "mau tanya", then the actual question — and
 * every new bubble restarts the wait, so the burst is processed once, shortly after the customer
 * stops typing. Raised from 15s on 2026-09-24: 15 seconds still caught people mid-thought, and
 * answering "Halo" is worse than answering thirty seconds late. 0 switches merging off.
 */
export const DEFAULT_INBOUND_DEBOUNCE_MS = 25_000;
/** Context turns handed to the classifier, and how far back they may reach. */
export const HISTORY_TURNS = 6;
export const HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_HISTORY_TURN_CHARS = 500;
/** A mail thread is read back further than a chat, whole mails at a time, and however old it is. */
const EMAIL_HISTORY_TURNS = 10;
const MAX_EMAIL_TURN_CHARS = 3_000;

export function inboundDebounceMs(): number {
  const configured = Number(process.env.INBOUND_DEBOUNCE_MS);
  return Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_INBOUND_DEBOUNCE_MS;
}

type StoredContent = Partial<IncomingMessage['message']> & { filename?: string | null };

export interface BurstMessageRow {
  id: string;
  created_at: Date | string;
  message_type: string;
  content: unknown;
}

/**
 * An inbound row as the claim reads it. `at_us` is created_at in microseconds, computed by
 * Postgres: node-pg's Date keeps only milliseconds, and a truncated anchor compares as older than
 * its own row — every message would then find "a newer one" (itself) and step aside forever.
 */
interface ClaimRow extends BurstMessageRow {
  at_us: string | number;
  processed_in_message_id: string | null;
}

const MICROS = `(extract(epoch FROM created_at) * 1000000)::bigint::text AS at_us`;
/** Far more than a burst ever holds (MAX_BURST_MESSAGES); only a bound on a runaway conversation. */
const CLAIM_CANDIDATE_LIMIT = 200;

function candidate(row: ClaimRow): BurstCandidate {
  return { id: row.id, at_us: Number(row.at_us), processed_in_message_id: row.processed_in_message_id };
}

interface HistoryOwner { contact_id: string | null; chatbot_id: string; mail_thread?: string | null }

export interface HistoryRow {
  direction: string;
  role: string;
  message_type: string;
  content: unknown;
}

export type BurstClaim =
  | { action: 'skip'; reason: 'newer_message_pending' | 'already_processed'; processed_in_message_id?: string | null }
  | {
      action: 'process';
      /** The burst, oldest first. The last id is the anchor that owns the categorization. */
      message_ids: string[];
      /** What the pipeline treats as the single inbound message. */
      message: IncomingMessage['message'];
      /** Conversation turns before the burst, oldest first, for the classifier. */
      history: string[];
    };

/**
 * Decides, per queued message, whether it processes now and what it processes.
 *
 * The rule is "the newest unprocessed message of a conversation speaks for all of them": a job
 * whose message has a newer unprocessed sibling steps aside, because that sibling's job is due
 * later and will carry it. The job that proceeds stamps every message it covers with its own id,
 * so a retry re-reads exactly the same burst and a later job never processes them twice.
 *
 * Callers hold the per-conversation lock (the worker's withConversationLock); the transaction
 * here makes the claim itself atomic on top of that.
 */
@Injectable()
export class InboundBurstService {
  private readonly logger = new Logger(InboundBurstService.name);

  constructor(private readonly database: DatabaseService) {}

  async claim(conversationId: string, messageId: string): Promise<BurstClaim> {
    return this.database.transaction(async (client) => {
      // created_at comes back as text: node-pg's Date keeps milliseconds, Postgres keeps
      // microseconds, and a truncated anchor compares as older than its own row — every message
      // would then find "a newer one" (itself) and step aside forever.
      const anchor = (await client.query<{ id: string; created_at: Date | string; at_us: string | number; processed_in_message_id: string | null }>(
        `SELECT id, created_at::text AS created_at, ${MICROS}, processed_in_message_id FROM conversation_messages
         WHERE id = $1 AND conversation_id = $2 AND direction = 'INBOUND'
         FOR UPDATE`,
        [messageId, conversationId],
      )).rows[0];
      if (!anchor) throw new NotFoundException(`Inbound message ${messageId} not found in conversation ${conversationId}`);

      const anchorCandidate = candidate({ ...anchor, message_type: 'text', content: {} });
      // Covered by a later message already: nothing else needs reading to know that.
      const covered = planBurstClaim(anchorCandidate, []);
      if (covered.action === 'skip') return covered;

      // Which messages this one carries is decided by planBurstClaim, the rule the playground
      // simulation applies to the bubbles it holds. This only reads the rows it may need.
      const rows = await this.claimCandidates(client, conversationId, anchor);
      const plan = planBurstClaim(anchorCandidate, rows.map(candidate));
      if (plan.action === 'skip') return plan;
      const byId = new Map(rows.map((row) => [row.id, row]));
      const burst: BurstMessageRow[] = plan.message_ids.map((id) => byId.get(id)
        ?? { id: anchor.id, created_at: anchor.created_at, message_type: 'text', content: {} });

      await client.query(
        `UPDATE conversation_messages SET processed_in_message_id = $1 WHERE id = ANY($2::uuid[])`,
        [anchor.id, burst.map((row) => row.id)],
      );
      const history = await this.history(client, conversationId, burst[0]!);

      if (burst.length > 1) {
        // The other messages' jobs step aside; their ids are here so their correlation ids lead to this one.
        logEvent(this.logger, 'info', 'inbound_burst_merged', {
          conversation_id: conversationId, anchor: anchor.id, merged: burst.length,
          merged_message_ids: burst.map((row) => row.id).filter((id) => id !== anchor.id),
        });
      }
      return { action: 'process', message_ids: burst.map((row) => row.id), message: combineBurst(burst), history };
    });
  }

  /** The stored burst an anchor already covered, for a manual resend. Oldest first. */
  async coveredBy(anchorId: string): Promise<IncomingMessage['message'] | null> {
    const rows = (await this.database.query<BurstMessageRow>(
      `SELECT id, created_at, message_type, content FROM conversation_messages
       WHERE processed_in_message_id = $1 ORDER BY created_at ASC, id ASC`,
      [anchorId],
    )).rows;
    return rows.length ? combineBurst(rows) : null;
  }

  /**
   * Every inbound message planBurstClaim may need: the ones already stamped with this anchor (a
   * retry re-reads exactly those), and every unprocessed one from the start of the lookback on,
   * which includes any newer message the anchor would step aside for. Newest first, bounded.
   */
  private async claimCandidates(client: PoolClient, conversationId: string, anchor: { id: string; created_at: Date | string }): Promise<ClaimRow[]> {
    return (await client.query<ClaimRow>(
      `SELECT id, created_at::text AS created_at, ${MICROS}, processed_in_message_id, message_type, content
       FROM conversation_messages
       WHERE conversation_id = $1 AND direction = 'INBOUND'
         AND (processed_in_message_id = $2::uuid
              OR (processed_in_message_id IS NULL AND created_at >= $3::timestamptz - make_interval(secs => $4)))
       ORDER BY created_at DESC, id DESC
       LIMIT $5`,
      [conversationId, anchor.id, anchor.created_at, BURST_LOOKBACK_MS / 1000, CLAIM_CANDIDATE_LIMIT],
    )).rows;
  }

  private async history(client: PoolClient, conversationId: string, first: BurstMessageRow): Promise<string[]> {
    const owner = (await client.query<HistoryOwner>(
      `SELECT contact_id, chatbot_id, CASE WHEN channel = 'email' THEN external_session_id END AS mail_thread FROM conversations WHERE id = $1`,
      [conversationId],
    )).rows[0];
    return owner?.mail_thread
      ? emailHistory(await this.threadRows(client, owner.mail_thread, first), first)
      : formatHistory(await this.historyRows(client, conversationId, owner, first));
  }

  /** Everything said in the thread, whichever of its people wrote and whichever conversation it is filed in. */
  private async threadRows(client: PoolClient, thread: string, first: BurstMessageRow): Promise<HistoryRow[]> {
    return (await client.query<HistoryRow>(
      `SELECT direction, role, message_type, content FROM (
         SELECT cm.direction, cm.role, cm.message_type, cm.content, cm.created_at, cm.id
         FROM conversation_messages cm JOIN conversations cv ON cv.id = cm.conversation_id
         WHERE cv.channel = 'email' AND cv.external_session_id = $1 AND cm.role IN ('USER', 'ASSISTANT')
           AND (cm.created_at, cm.id) < ($2::timestamptz, $3::uuid)
         ORDER BY cm.created_at DESC, cm.id DESC LIMIT $4
       ) recent ORDER BY created_at ASC, id ASC`,
      [thread, first.created_at, first.id, EMAIL_HISTORY_TURNS],
    )).rows;
  }

  /**
   * Recent turns from this CONTACT, not merely this conversation row.
   *
   * A conversation is closed as soon as the bot replies, so the sender's next message starts a
   * fresh row. Scoped to one row, the history of a customer who has been chasing the same answer
   * all morning is always empty — which is precisely the case a human most needs to see, and the
   * reason `repeated_chasing` could never fire. The 24-hour window still bounds it.
   *
   * Falls back to the conversation when the row has no contact, which only older seeded rows do.
   */
  private async historyRows(client: PoolClient, conversationId: string, owner: HistoryOwner | undefined, first: BurstMessageRow): Promise<HistoryRow[]> {
    const scope = owner?.contact_id
      ? { clause: 'cv.contact_id = $1::uuid AND cv.chatbot_id = $6::uuid', key: owner.contact_id, extra: [owner.chatbot_id] }
      : { clause: 'cv.id = $1::uuid', key: conversationId, extra: [] as string[] };

    return (await client.query<HistoryRow>(
      `SELECT direction, role, message_type, content FROM (
         SELECT cm.direction, cm.role, cm.message_type, cm.content, cm.created_at, cm.id
         FROM conversation_messages cm
         JOIN conversations cv ON cv.id = cm.conversation_id
         WHERE ${scope.clause} AND cm.role IN ('USER', 'ASSISTANT')
           AND (cm.created_at, cm.id) < ($2::timestamptz, $3::uuid)
           AND cm.created_at >= $2::timestamptz - make_interval(secs => $4)
         ORDER BY cm.created_at DESC, cm.id DESC
         LIMIT $5
       ) recent ORDER BY created_at ASC, id ASC`,
      [scope.key, first.created_at, first.id, HISTORY_WINDOW_MS / 1000, HISTORY_TURNS, ...scope.extra],
    )).rows;
  }
}

function contentOf(raw: unknown): StoredContent {
  if (raw && typeof raw === 'object') return raw as StoredContent;
  if (typeof raw === 'string') return { text: raw };
  return {};
}

/** How one bubble reads inside a combined message: its text, or a marker for bare media. */
function bubbleText(content: StoredContent, messageType: string): string {
  const text = content.text?.trim();
  const type = content.type ?? messageType;
  if (type === 'text') return text ?? '';
  const marker = `[${type}${content.filename ? `: ${content.filename}` : ''}]`;
  return text ? `${marker} ${text}` : marker;
}

/**
 * The burst as one message: every bubble on its own line, in order. The pipeline carries one
 * attachment, so the newest bubble that has media supplies it — typically the CV sent with or
 * right after the "here is my application" text.
 */
export function combineBurst(rows: BurstMessageRow[]): IncomingMessage['message'] {
  const contents = rows.map((row) => ({ content: contentOf(row.content), type: row.message_type }));
  const text = contents.map(({ content, type }) => bubbleText(content, type)).filter(Boolean).join('\n');
  const newestFirst = [...contents].reverse();
  const kind = ({ content, type }: (typeof contents)[number]) => content.type ?? type;
  // A sticker is a greeting, not a file: it never displaces a real attachment sent in the same burst.
  const media = newestFirst.find((bubble) => kind(bubble) !== 'text' && kind(bubble) !== 'sticker')
    ?? newestFirst.find((bubble) => kind(bubble) === 'sticker');
  const message: IncomingMessage['message'] = { type: (media ? kind(media) : 'text') as IncomingMessage['message']['type'] };
  if (text) message.text = text;
  if (media?.content.media_url) message.media_url = media.content.media_url;
  if (media?.content.mime_type) message.mime_type = media.content.mime_type;
  if (media?.content.filename) message.filename = media.content.filename;
  if (media?.content.media_status) message.media_status = media.content.media_status;
  return message;
}

/** "Customer: …" / "Assistant: …" lines, which is what the classifier's HISTORY policy reads. */
export function formatHistory(rows: HistoryRow[], limit = MAX_HISTORY_TURN_CHARS): string[] {
  return rows.map((row) => {
    const speaker = row.role === 'ASSISTANT' ? 'Assistant' : 'Customer';
    const text = bubbleText(contentOf(row.content), row.message_type).replace(/\s+/g, ' ').trim();
    const clipped = text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
    return `${speaker}: ${clipped || `[${row.message_type}]`}`;
  });
}

/**
 * A mail thread as the model reads it. The first mail the platform saw may answer an older one it
 * never did, and carries that one quoted: it is the only place its words can come from.
 */
export function emailHistory(rows: HistoryRow[], first: BurstMessageRow): string[] {
  if (rows.length) return formatHistory(rows, MAX_EMAIL_TURN_CHARS);
  const quoted = (contentOf(first.content) as { quoted?: unknown }).quoted;
  return typeof quoted === 'string' && quoted.trim() ? [`Quoted under this mail: ${quoted.replace(/\s+/g, ' ').trim().slice(0, MAX_EMAIL_TURN_CHARS)}`] : [];
}
