import type { DataScope } from '../auth/departments';
import { conversationInScopeSql, scopeParameter } from './conversation-scope';

/** What an account has not opened yet (041_conversation_reads.sql). */

interface Queryable { query<T extends object>(text: string, values?: unknown[]): Promise<{ rows: T[] }> }

/** `m` came from a customer after what account `$1` last saw of conversation `m.conversation_id`. */
const NEW_TO_ACCOUNT = `m.direction = 'INBOUND' AND m.created_at > (
  SELECT COALESCE((SELECT r.read_at FROM conversation_reads r WHERE r.admin_id = a.id AND r.conversation_id = m.conversation_id), a.unread_since)
  FROM admin_users a WHERE a.id = $1::uuid)`;

/** New customer messages per conversation; one with none is left out. */
export async function unreadMessages(database: Queryable, adminId: string, conversationIds: string[]): Promise<Map<string, number>> {
  const { rows } = await database.query<{ id: string; unread: number }>(
    `SELECT m.conversation_id AS id, count(*)::int AS unread FROM conversation_messages m
     WHERE m.conversation_id = ANY($2::uuid[]) AND ${NEW_TO_ACCOUNT} GROUP BY m.conversation_id`, [adminId, conversationIds]);
  return new Map(rows.map((row) => [row.id, row.unread]));
}

/** Conversations with something new, per channel, within the account's departments. */
export async function unreadConversations(database: Queryable, adminId: string, scope: DataScope): Promise<Map<string, number>> {
  const allowed = scopeParameter(scope);
  const { rows } = await database.query<{ channel: string; unread: number }>(
    `SELECT c.channel, count(*)::int AS unread FROM conversations c
     WHERE EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = c.id AND ${NEW_TO_ACCOUNT})
       ${allowed ? `AND ${conversationInScopeSql('c.id', '$2')}` : ''}
     GROUP BY c.channel`, allowed ? [adminId, allowed] : [adminId]);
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
