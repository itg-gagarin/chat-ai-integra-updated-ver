import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ClassifierService, type CategoryPolicyDocument } from '../classifier/classifier.service';
import { DatabaseService } from '../database/database.service';
import { errorText, logEvent } from '../observability/structured-log';
import { RuleRegistryService } from '../rules/rule-registry.service';
import { conversationCategoryJoins } from './conversation-category.sql';

/** A conversation still going on is sorted by its own messages. */
const QUIET_MINUTES = 10;
const PER_RUN = 20;
const LANES = 4;
/** No new call after this: the maintenance queue does one job at a time. */
const RUN_MS = 40_000;
const MOST_MESSAGES = 12;
const MESSAGE_LENGTH = 800;

interface DueRow { id: string; message_id: string; texts: string[]; filename: string | null }

/** A conversation is due when it is OTHERS, no person labelled it, and it was not read since its last message or under these rules. */
const DUE_SQL = `
  SELECT c.id, target.message_id,
         ARRAY(SELECT left(m.content->>'text', ${MESSAGE_LENGTH})
               FROM conversation_messages m
               LEFT JOIN message_categorizations g ON g.inbound_message_id = m.id
               WHERE m.conversation_id = c.id AND m.direction = 'INBOUND' AND g.others_reason IS DISTINCT FROM 'greeting'
                 AND NULLIF(btrim(m.content->>'text'), '') IS NOT NULL
               ORDER BY m.created_at, m.id LIMIT ${MOST_MESSAGES}) AS texts,
         (SELECT m.content->>'filename' FROM conversation_messages m
           WHERE m.conversation_id = c.id AND m.direction = 'INBOUND' AND m.content->>'filename' IS NOT NULL
           ORDER BY m.created_at, m.id LIMIT 1) AS filename
  FROM conversations c
  ${conversationCategoryJoins('c')}
  JOIN LATERAL (
    -- The label that moves: the message that says the most, never a bare greeting while there is another.
    SELECT mc.inbound_message_id AS message_id
    FROM message_categorizations mc
    JOIN conversation_messages m ON m.id = mc.inbound_message_id
    WHERE mc.conversation_id = c.id AND mc.category = 'OTHERS' AND mc.label_source = 'classifier' AND mc.pending_turn IS NULL
    ORDER BY COALESCE(mc.others_reason = 'greeting', false), length(COALESCE(m.content->>'text', '')) DESC, m.created_at, m.id
    LIMIT 1
  ) target ON true
  WHERE labelled.category = 'OTHERS' AND NOT COALESCE(labels.manual, false)
    AND c.last_message_at < now() - interval '${QUIET_MINUTES} minutes'
    AND (c.others_checked_at IS NULL OR c.others_checked_at < now() - interval '1 hour')
    AND (c.others_signature IS DISTINCT FROM $1 OR c.last_message_at > c.others_checked_at)
    AND NOT EXISTS (SELECT 1 FROM contacts ct WHERE ct.id = c.contact_id AND ct.is_staff)
  ORDER BY c.started_at DESC
  LIMIT ${PER_RUN}`;

/**
 * Reads conversations left in OTHERS again, whole and under the rules of today, and moves the ones
 * that fit a department (2026-12-28). The list, the thread and the reports all follow the label.
 * Nothing is sent to the customer or to a PIC, and what a person labelled stays as it is.
 */
@Injectable()
export class OthersRecheckService {
  private readonly logger = new Logger(OthersRecheckService.name);

  constructor(private readonly database: DatabaseService, private readonly classifier: ClassifierService, private readonly rules: RuleRegistryService) {}

  async run(): Promise<{ moved: number; kept: number; failed: number }> {
    const result = { moved: 0, kept: 0, failed: 0 };
    const signature = rulesSignature(this.rules.getPolicy<CategoryPolicyDocument>('CATEGORY_POLICY'));
    const due = (await this.database.query<DueRow>(DUE_SQL, [signature])).rows;
    const until = Date.now() + RUN_MS;
    // After one failure the rest wait for the next run: usually the model is down.
    const lane = async () => {
      for (let next = due.shift(); next && !result.failed && Date.now() < until; next = due.shift()) {
        try {
          if (await this.recheck(next)) result.moved += 1; else result.kept += 1;
          await this.checked(next.id, signature);
        } catch (error) {
          result.failed += 1;
          await this.checked(next.id, null);
          logEvent(this.logger, 'warn', 'others_recheck_failed', { conversation_id: next.id, error: errorText(error) });
        }
      }
    };
    await Promise.all(Array.from({ length: LANES }, lane));
    if (result.moved || result.kept) logEvent(this.logger, 'info', 'others_rechecked', result);
    return result;
  }

  /** True when the conversation moved out of OTHERS. An unsure reading leaves it there. */
  private async recheck(row: DueRow): Promise<boolean> {
    if (!row.texts.length && !row.filename) return false;
    const read = await this.classifier.classifyMessage({
      message: row.texts.join('\n'),
      attachment: row.filename ? { type: 'document', filename: row.filename } : null,
      strict: true,
    });
    if (read.category === 'OTHERS' || read.confidence === 'low') return false;
    // Checked again here: a person may have labelled it, or a new turn moved it, while the model read.
    const updated = await this.database.query(
      `UPDATE message_categorizations mc
       SET before_recheck = jsonb_build_object('category', mc.category, 'others_reason', mc.others_reason, 'confidence', mc.confidence,
             'needs_manual_review', mc.needs_manual_review, 'at', now()),
           category = $2, others_reason = NULL, confidence = $3, product_category = $4, topic = $5,
           needs_manual_review = mc.needs_manual_review AND $6, label_source = 'recheck'
       WHERE mc.inbound_message_id = $1 AND mc.category = 'OTHERS' AND mc.label_source = 'classifier'
         AND NOT EXISTS (SELECT 1 FROM message_categorizations x WHERE x.conversation_id = mc.conversation_id AND x.label_source = 'manual')
       RETURNING mc.inbound_message_id`,
      [row.message_id, read.category, read.confidence, read.category === 'SALES' ? read.product_category ?? null : null, read.topic ?? null, read.needs_manual_review],
    );
    return updated.rows.length > 0;
  }

  private checked(id: string, signature: string | null) {
    return this.database.query('UPDATE conversations SET others_signature = $2, others_checked_at = now() WHERE id = $1', [id, signature]);
  }
}

/** Changes when what belongs in a category changes, not when only a topic list or a threshold does. */
export function rulesSignature(policy: CategoryPolicyDocument | undefined): string {
  const { definitions = {}, discriminators = [], others_reasons = {} } = policy?.categories ?? {};
  const read = Object.entries(definitions).map(([code, entry]) => [code, entry.active ?? true, entry.summary, entry.includes, entry.excludes, entry.examples]);
  return createHash('sha256').update(JSON.stringify([read, discriminators, others_reasons])).digest('hex').slice(0, 16);
}
