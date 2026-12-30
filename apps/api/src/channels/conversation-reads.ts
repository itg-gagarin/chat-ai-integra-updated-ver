import type { DataScope } from '../auth/departments';
import { conversationCategoryJoins } from '../reporting/conversation-category.sql';
import { conversationInScopeSql, scopeParameter } from './conversation-scope';

/** What an account has not opened yet (041_conversation_reads.sql). */

interface Queryable { query<T extends object>(text: string, values?: unknown[]): Promise<{ rows: T[] }> }

/** `m` came from a customer after what account `$1` last saw of conversation `m.conversation_id`. */
const NEW_TO_ACCOUNT = `m.direction = 'INBOUND' AND m.created_at > (
  SELECT COALESCE((SELECT r.read_at FROM conversation_reads r WHERE r.admin_id = a.id AND r.conversation_id = m.conversation_id), a.unread_since)
  FROM admin_users a WHERE a.id = $1::uuid)`;

/** What one row of the inbox stands for: a WhatsApp customer, or a single conversation when it is confidential or an email thread. */
export const customerKeySql = (conversation: string, confidential: string): string =>
  `CASE WHEN ${conversation}.channel = 'whatsapp' AND ${conversation}.contact_id IS NOT NULL AND NOT ${confidential} THEN ${conversation}.contact_id ELSE ${conversation}.id END`;

const CONFIDENTIAL = 'EXISTS (SELECT 1 FROM message_categories mc WHERE mc.code = labelled.category AND mc.confidential)';

/** New customer messages per conversation; one with none is left out. */
export async function unreadMessages(database: Queryable, adminId: string, conversationIds: string[]): Promise<Map<string, number>> {
  const { rows } = await database.query<{ id: string; unread: number }>(
    `SELECT m.conversation_id AS id, count(*)::int AS unread FROM conversation_messages m
     WHERE m.conversation_id = ANY($2::uuid[]) AND ${NEW_TO_ACCOUNT} GROUP BY m.conversation_id`, [adminId, conversationIds]);
  return new Map(rows.map((row) => [row.id, row.unread]));
}

/** Rows of the inbox with something new, per channel, within the account's departments. */
export async function unreadConversations(database: Queryable, adminId: string, scope: DataScope): Promise<Map<string, number>> {
  const allowed = scopeParameter(scope);
  const { rows } = await database.query<{ channel: string; unread: number }>(
    `WITH fresh AS MATERIALIZED (SELECT c.* FROM conversations c
     WHERE EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id AND ${NEW_TO_ACCOUNT})
       ${allowed ? `AND ${conversationInScopeSql('c.id', '$2')}` : ''})
     SELECT c.channel, count(DISTINCT ${customerKeySql('c', CONFIDENTIAL)})::int AS unread
     FROM fresh c ${conversationCategoryJoins('c')} GROUP BY c.channel`, allowed ? [adminId, allowed] : [adminId]);
  return new Map(rows.map((row) => [row.channel, row.unread]));
}

/**
 * Seen up to and including this message. A message that arrives while the page is loading stays new,
 * and an older tab never makes something unread again.
 */
export async function markRead(database: Queryable, adminId: string, conversationId: string, messageId: string): Promise<void> {
  await database.query(
    `INSERT INTO conversation_reads(admin_id, conversation_id, read_at)
     SELECT $1::uuid, m.conversation_id, m.created_at FROM conversation_messages m WHERE m.id = $3::uuid AND m.conversation_id = $2::uuid
     ON CONFLICT (admin_id, conversation_id) DO UPDATE SET read_at = GREATEST(conversation_reads.read_at, EXCLUDED.read_at)`,
    [adminId, conversationId, messageId]);
}

/**
 * Opening a WhatsApp customer opens the whole chat: what the account had not seen in their earlier
 * conversations is seen too. Not a confidential one, and not another department's: those have a row of
 * their own, or none.
 */
export async function markEarlierRead(database: Queryable, adminId: string, conversationId: string, scope: DataScope): Promise<void> {
  const allowed = scopeParameter(scope);
  await database.query(
    `WITH earlier AS MATERIALIZED (
       SELECT c.* FROM conversations self
       JOIN conversations c ON c.contact_id = self.contact_id AND c.channel = 'whatsapp' AND (c.started_at, c.id) < (self.started_at, self.id)
       WHERE self.id = $2::uuid AND self.channel = 'whatsapp'
         AND EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id AND ${NEW_TO_ACCOUNT})
         AND NOT EXISTS (SELECT 1 FROM conversations o ${conversationCategoryJoins('o')} WHERE o.id = self.id AND ${CONFIDENTIAL})
         ${allowed ? `AND ${conversationInScopeSql('c.id', '$3')}` : ''})
     INSERT INTO conversation_reads(admin_id, conversation_id, read_at)
     SELECT $1::uuid, c.id, (SELECT max(m.created_at) FROM conversation_messages m WHERE m.conversation_id = c.id)
     FROM earlier c ${conversationCategoryJoins('c')} WHERE NOT ${CONFIDENTIAL}
     ON CONFLICT (admin_id, conversation_id) DO UPDATE SET read_at = GREATEST(conversation_reads.read_at, EXCLUDED.read_at)`,
    allowed ? [adminId, conversationId, allowed] : [adminId, conversationId]);
}
