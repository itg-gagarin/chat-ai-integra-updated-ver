import { conversationCategoryJoins } from '../reporting/conversation-category.sql';

/**
 * A contact's earlier conversations of the last $3 days, newest first, for carriedContext. No
 * status filter: it runs only when no conversation is open, so whatever is left is closed or has a
 * window the sweeper has not reached yet.
 */
export const CLOSED_CONVERSATIONS_SQL = `
  SELECT c.id, c.last_message_at, labelled.category,
         c.conversation_state->'matter' AS matter, c.conversation_state->'intake'->'fields' AS fields,
         c.conversation_state->'intake'->>'category' AS fields_category,
         EXISTS (SELECT 1 FROM message_categorizations f WHERE f.conversation_id = c.id AND 'misconduct_report' = ANY(f.flags))
           OR EXISTS (SELECT 1 FROM message_categories mc WHERE mc.code = labelled.category AND mc.confidential) AS confidential
  FROM conversations c
  ${conversationCategoryJoins('c')}
  WHERE c.chatbot_id = $1 AND c.contact_id = $2 AND c.last_message_at > now() - make_interval(days => $3)
  ORDER BY c.last_message_at DESC
  LIMIT 10`;
