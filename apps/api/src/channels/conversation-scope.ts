import { NotFoundException } from '@nestjs/common';
import type { DataScope } from '../auth/departments';
import type { DatabaseService } from '../database/database.service';
import { conversationCategoryJoins } from '../reporting/conversation-category.sql';

/**
 * Department scope for one conversation (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 2).
 *
 * The conversation's department is its one category, by the same rule the Conversations list and
 * the reports use (conversationCategoryJoins), so a conversation a super admin relabels moves to
 * the new department everywhere at once. A conversation with nothing classified yet has no
 * category, and neither it nor an OTHERS conversation belongs to any department: only callers
 * without a limit see those.
 */
const CATEGORY_SQL = `
  SELECT CASE WHEN EXISTS (SELECT 1 FROM message_categorizations x WHERE x.conversation_id = c.id)
              THEN labelled.category END AS category
  FROM conversations c
  ${conversationCategoryJoins('c')}
  WHERE c.id = $1`;

/**
 * A SQL condition: the conversation `idExpr` is in one of the departments in `param` (a
 * `text[]` placeholder). For queries that count messages or conversations rather than list them
 * (Tahap 3, the reports). Same rule as CATEGORY_SQL: classified, and its category in the list.
 * Correlated, so it costs per row counted, not per conversation ever stored.
 */
export function conversationInScopeSql(idExpr: string, param: string): string {
  return `EXISTS (
    SELECT 1 FROM conversations sc
    ${conversationCategoryJoins('sc')}
    WHERE sc.id = ${idExpr}
      AND EXISTS (SELECT 1 FROM message_categorizations sx WHERE sx.conversation_id = sc.id)
      AND labelled.category = ANY(${param}::text[])
  )`;
}

/** The `$n::text[]` value for a list query: null for everything, else the categories allowed. */
export function scopeParameter(scope: DataScope): string[] | null {
  return scope.all ? null : [...scope.categories];
}

/**
 * Throws 404 unless the caller may see this conversation. 404 rather than 403, and the same
 * message as a conversation that does not exist, so the answer does not tell another department
 * that the conversation is there.
 */
export async function assertConversationVisible(
  database: Pick<DatabaseService, 'query'>,
  conversationId: string,
  scope: DataScope,
): Promise<void> {
  if (scope.all) return;
  const row = (await database.query<{ category: string | null }>(CATEGORY_SQL, [conversationId])).rows[0];
  const category = row?.category ?? null;
  if (!category || !(scope.categories as readonly string[]).includes(category)) {
    throw new NotFoundException(`Conversation ${conversationId} not found`);
  }
}
