import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { knownAdmin } from '../auth/known-admin.sql';
import { DatabaseService } from '../database/database.service';
import { logEvent } from '../observability/structured-log';
import { conversationCategoryJoins } from '../reporting/conversation-category.sql';

/**
 * The Resolved button (Phase 2, item 14): a person says the matter is settled. It changes nothing
 * about the session: an open conversation stays open and a closed one can still be marked, since
 * most matters are settled long after the chat ended. A new message from the customer in the same
 * conversation clears it (ChannelMessageService.accept).
 */
@Injectable()
export class ConversationResolutionService {
  private readonly logger = new Logger(ConversationResolutionService.name);

  constructor(private readonly database: DatabaseService) {}

  /** Pressing it twice keeps the first person and time. */
  async resolve(id: string, actor: { id: string | null; name: string | null }) {
    const updated = await this.database.query<{ resolved_at: Date | string; resolved_by_name: string | null }>(
      `UPDATE conversations t SET
         resolved_by = CASE WHEN t.resolved_at IS NULL THEN ${knownAdmin('$2')} ELSE t.resolved_by END,
         resolved_by_name = CASE WHEN t.resolved_at IS NULL THEN $3 ELSE t.resolved_by_name END,
         resolved_at = COALESCE(t.resolved_at, now())
       WHERE t.id = $1 AND EXISTS (
         SELECT 1 FROM conversations c ${conversationCategoryJoins('c')}
         JOIN message_categories mc ON mc.code = labelled.category AND mc.resolvable
         WHERE c.id = t.id)
       RETURNING t.resolved_at, t.resolved_by_name`,
      [id, actor.id, actor.name],
    );
    const row = updated.rows[0];
    if (!row) {
      await this.exists(id);
      throw new ConflictException('This category has no Resolved button. Switch it on in Category routing.');
    }
    logEvent(this.logger, 'info', 'conversation_resolved', { conversation_id: id, actor: actor.id });
    return { id, resolved: { at: row.resolved_at, by_name: row.resolved_by_name } };
  }

  /** Allowed even where the button was switched off since, so a mistake can always be undone. */
  async reopen(id: string, actor: { id: string | null }) {
    const updated = await this.database.query(
      'UPDATE conversations SET resolved_at = NULL, resolved_by = NULL, resolved_by_name = NULL WHERE id = $1 RETURNING id', [id]);
    if (!updated.rows[0]) throw new NotFoundException(`Conversation ${id} not found`);
    logEvent(this.logger, 'info', 'conversation_unresolved', { conversation_id: id, actor: actor.id });
    return { id, resolved: null };
  }

  /**
   * "Mark as reviewed": the label was right, or right enough. Correcting the label clears the
   * mark too, but only a super admin may, and only on the message that carries it.
   */
  async review(id: string, actor: { id: string | null }) {
    const updated = await this.database.query(
      'UPDATE message_categorizations SET needs_manual_review = false WHERE conversation_id = $1 AND needs_manual_review RETURNING id', [id]);
    if (updated.rows.length) logEvent(this.logger, 'info', 'conversation_reviewed', { conversation_id: id, messages: updated.rows.length, actor: actor.id });
    return { id, messages: updated.rows.length };
  }

  private async exists(id: string) {
    if (!(await this.database.query('SELECT 1 FROM conversations WHERE id = $1', [id])).rows[0]) throw new NotFoundException(`Conversation ${id} not found`);
  }
}
