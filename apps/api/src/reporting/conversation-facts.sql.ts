import { conversationCategoryJoins } from './conversation-category.sql';

/**
 * One row per conversation, as the reports count them (2026-10-21).
 *
 * Reports used to count classified messages, so one conversation landed in several categories
 * (a Sales enquiry and the "baik pak" that closed it as OTHERS) and a six-question intake weighed
 * six times a job application. Each conversation now gets exactly one category, decided by
 * conversationCategoryJoins (conversation-category.sql.ts), which the Conversations list uses too:
 * the matter it was handed over or closed with, SALES while collecting an intake, else the newest
 * business category among its messages, else OTHERS. Once a super admin has labelled any of its
 * messages by hand (2026-11-04) the matter is no longer trusted: the newest business category
 * among the current labels, else SALES while collecting an intake, else OTHERS.
 *
 * A buyer who changes the subject is already moved to a conversation of their own, so a new
 * matter is a new row here too. An OTHERS conversation the customer then explained keeps its row
 * and takes the new matter's category (2026-10-30). Conversations with nothing classified yet are
 * left out.
 *
 * `start` is the SQL expression for the window's beginning; a conversation counts in the window
 * it STARTED in, so it is counted once whatever happens later.
 */
export function conversationFactsCte(start: string): string {
  return `
  window_conversations AS (
    SELECT c.id, c.status, c.conversation_state, c.topic, c.channel = 'email' AS by_email
    FROM conversations c
    WHERE c.started_at >= ${start}
      -- Colleagues testing the number are not customers (Settings, staff numbers).
      AND NOT EXISTS (SELECT 1 FROM contacts ct WHERE ct.id = c.contact_id AND ct.is_staff)
  ),
  facts AS (
    SELECT
      wc.id,
      labelled.category,
      wc.by_email,
      -- Or the one TopicSorterService gave the whole conversation, while it is of its category.
      COALESCE(about.topic, CASE WHEN split_part(wc.topic, '/', 1) = labelled.category THEN split_part(wc.topic, '/', 2) END) AS topic,
      first_message.others_reason,
      -- Judged on how the conversation opened: an "oke" halfway through a Sales enquiry does not
      -- make the whole enquiry a case for review. Nor does the "halo" in front of a clear question,
      -- which is always low-confidence: the opening is the first message that is not a greeting.
      -- Nor, in a conversation about a real category, do the uncaptioned files it began with.
      COALESCE(first_message.needs_manual_review, false) AS needs_review,
      totals.messages,
      totals.replied,
      totals.forwarded,
      -- Kept from the PIC on purpose throughout: greetings, spam and OTPs the policy withholds,
      -- follow-ups after the PIC's contact was sent, and messages while an admin held the
      -- conversation. Not a miss, so not in the forward rate.
      totals.held_back,
      first_inbound.at AS first_inbound_at,
      totals.first_reply_at,
      totals.first_forward_at
    FROM window_conversations wc
    JOIN LATERAL (
      SELECT
        count(*)::int AS messages,
        bool_or(mc.auto_reply_status = 'SENT') AS replied,
        bool_or(mc.forward_status = 'SENT') AS forwarded,
        -- A forward SKIPPED in a conversation an admin took over was paused on purpose (2026-10-23).
        -- A manual label changes the label only, so a follow-up keeps counting as one under it.
        bool_and(mc.forward_status = 'WITHHELD' OR (mc.label_source = 'conversation' AND mc.forward_status = 'SKIPPED')
          OR (lc.ai_label_source = 'conversation' AND mc.forward_status = 'SKIPPED')
          OR ((wc.conversation_state ? 'takeover' OR wc.conversation_state ? 'released') AND mc.forward_status = 'SKIPPED')) AS held_back,
        min(mc.auto_replied_at) AS first_reply_at,
        min(mc.forwarded_at) AS first_forward_at
      FROM message_categorizations mc
      LEFT JOIN label_corrections lc ON mc.label_source = 'manual' AND lc.inbound_message_id = mc.inbound_message_id
        AND lc.superseded_by IS NULL AND lc.undone_at IS NULL
      WHERE mc.conversation_id = wc.id
    ) totals ON totals.messages > 0
    -- labelled.category: the conversation's one category, the same rule as the Conversations list.
    ${conversationCategoryJoins('wc')}
    LEFT JOIN LATERAL (
      -- The opening message: the first one that is not a bare greeting, or the greeting itself
      -- when that is all the conversation ever held. A conversation about a real category opens
      -- with its first message of a real category (2026-10-30): three videos sent without a word
      -- and then explained as a supplier's offer are a SUPPLIER conversation, not one that opened
      -- with something nobody could place. Its OTHERS messages count only if it has nothing else.
      -- A message a person labelled carries the person's category and reason, and is not in review.
      SELECT mc.others_reason, mc.needs_manual_review
      FROM message_categorizations mc
      JOIN conversation_messages m ON m.id = mc.inbound_message_id
      WHERE mc.conversation_id = wc.id
      ORDER BY (labelled.category <> 'OTHERS' AND mc.category = 'OTHERS') ASC,
               COALESCE(mc.others_reason = 'greeting', false) ASC, m.created_at ASC, m.id ASC
      LIMIT 1
    ) first_message ON true
    LEFT JOIN LATERAL (
      -- What it is about: the first message that said so, among those of its own category. One per
      -- conversation, so the topics of a category add up to its conversations.
      SELECT split_part(mc.topic, '/', 2) AS topic
      FROM message_categorizations mc
      JOIN conversation_messages m ON m.id = mc.inbound_message_id
      WHERE mc.conversation_id = wc.id AND split_part(mc.topic, '/', 1) = labelled.category
      ORDER BY m.created_at ASC, m.id ASC
      LIMIT 1
    ) about ON true
    LEFT JOIN LATERAL (
      SELECT min(m.created_at) AS at
      FROM conversation_messages m
      WHERE m.conversation_id = wc.id AND m.direction = 'INBOUND'
    ) first_inbound ON true
  )`;
}
