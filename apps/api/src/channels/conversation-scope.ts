import { NotFoundException } from '@nestjs/common';
import type { DataScope } from '../auth/departments';
import type { DatabaseService } from '../database/database.service';
import { conversationCategoryJoins } from '../reporting/conversation-category.sql';

/** In a scope parameter: every category except the confidential ones. Never a category code. */
export const OPEN_CATEGORIES = '*';

/**
 * A SQL condition: the category `expr` is one the `$n::text[]` parameter allows. Whether a
 * category is confidential is read from the table each time, so publishing the switch applies to
 * the next request and a rollback cannot undo it.
 */
export function categoryInScopeSql(expr: string, param: string): string {
  return `(${expr} = ANY(${param}::text[]) OR ('${OPEN_CATEGORIES}' = ANY(${param}::text[])
    AND NOT EXISTS (SELECT 1 FROM message_categories hidden WHERE hidden.code = ${expr} AND hidden.confidential)))`;
}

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
              THEN labelled.category END AS category,
         EXISTS (SELECT 1 FROM message_categories mc WHERE mc.code = labelled.category AND mc.confidential) AS confidential
  FROM conversations c
  ${conversationCategoryJoins('c')}
  WHERE c.id = $1`;

/**
 * A SQL condition: the conversation `idExpr` is in one of the departments in `param` (a
 * `text[]` placeholder). For queries that count messages or conversations rather than list them
 * (Tahap 3, the reports). Same rule as CATEGORY_SQL: classified, and its category in the list. A
 * caller who sees everything but confidential categories also sees what is not classified yet.
 * Correlated, so it costs per row counted, not per conversation ever stored.
 */
export function conversationInScopeSql(idExpr: string, param: string): string {
  return `EXISTS (
    SELECT 1 FROM conversations sc
    ${conversationCategoryJoins('sc')}
    WHERE sc.id = ${idExpr}
      AND ('${OPEN_CATEGORIES}' = ANY(${param}::text[]) OR EXISTS (SELECT 1 FROM message_categorizations sx WHERE sx.conversation_id = sc.id))
      AND ${categoryInScopeSql('labelled.category', param)}
  )`;
}

/** The `$n::text[]` value for a list query: null for everything, else the categories allowed. */
export function scopeParameter(scope: DataScope): string[] | null {
  if (scope.all) return scope.hide_confidential ? [OPEN_CATEGORIES] : null;
  return [...scope.categories];
}

/** The departments an account is limited to, for the page to say so; null when it is not. */
export function departmentsOf(scope: DataScope): string[] | null {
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
  if (scope.all && !scope.hide_confidential) return;
  const row = (await database.query<{ category: string | null; confidential: boolean }>(CATEGORY_SQL, [conversationId])).rows[0];
  if (scope.all) {
    // A conversation that does not exist is left to the caller, who answers with the same 404.
    if (!row?.confidential) return;
    throw new NotFoundException(`Conversation ${conversationId} not found`);
  }
  const category = row?.category ?? null;
  if (!category || !(scope.categories as readonly string[]).includes(category)) {
    throw new NotFoundException(`Conversation ${conversationId} not found`);
  }
}
