/**
 * The one category a conversation is counted under, shared by the reports (conversation-facts.sql.ts)
 * and the Conversations list (conversation-history.service.ts) so the two can never disagree.
 *
 * Without a manual label (the rule since 2026-10-21):
 *   1. the matter it was handed over or closed with, which is what the PIC received;
 *   2. the category whose checklist it is still collecting (SALES unless the intake says otherwise);
 *   3. otherwise the newest business (non-OTHERS) category among its messages, else OTHERS.
 *
 * With at least one manual label (2026-11-04, docs/MANUAL-LABELING-PLAN.md), the matter is no
 * longer trusted: a super admin may have found that the message the matter came from was wrong.
 *   1. the newest business category among its messages' current labels, manual labels included;
 *   2. the category whose checklist it is still collecting (SALES unless the intake says otherwise);
 *   3. otherwise OTHERS.
 * A label from the second reading of OTHERS (others-recheck.service.ts) counts like a manual one here.
 * So relabelling a trailing "ok terima kasih" OTHERS/greeting leaves a Sales conversation SALES,
 * relabelling its only Sales message OTHERS/spam makes it OTHERS, and an undo restores the rule above.
 *
 * "Newest" is by when the message arrived, so a message re-classified after a retry cannot give
 * one conversation two categories on two pages. `conversation` is the alias of the conversation row
 * (it needs `id`, `status` and `conversation_state`). The fragment adds three laterals named
 * `labels`, `business` and `labelled`; `labelled.category` is the answer.
 */
/**
 * SQL: the team a conversation of `category` is with, as a routing key (SALES_DOORS), or the category
 * itself for the general team. It is the team its message went to, so an enquiry about a product
 * nobody is on is with the general team, like one whose product is not known yet. As with the
 * category, the matter decides unless a person labelled a message here, and a label a person gave
 * counts by its product. A scalar subquery, so it costs only the callers who are limited to teams.
 */
export function conversationTeamSql(idExpr: string, category: string): string {
  return `(SELECT COALESCE(
      CASE WHEN tc.conversation_state->'matter'->>'category' = ${category} AND NOT EXISTS (
        SELECT 1 FROM message_categorizations tl WHERE tl.conversation_id = tc.id AND tl.label_source IN ('manual', 'recheck'))
        THEN tc.conversation_state->'matter'->>'routing_key' END,
      (SELECT team.key FROM message_categorizations tx
        JOIN conversation_messages tm ON tm.id = tx.inbound_message_id
        CROSS JOIN LATERAL (SELECT CASE WHEN tx.label_source IN ('manual', 'recheck') THEN tx.category || COALESCE('_' || tx.product_category, '')
          ELSE COALESCE(tx.routing_key, tx.category) END AS key) team
        WHERE tx.conversation_id = tc.id AND tx.category = ${category}
        ORDER BY (team.key = tx.category) ASC, tm.created_at DESC, tm.id DESC LIMIT 1),
      ${category})
    FROM conversations tc WHERE tc.id = ${idExpr})`;
}

export function conversationCategoryJoins(conversation: string): string {
  return `
    LEFT JOIN LATERAL (
      SELECT bool_or(lx.label_source = 'manual') AS manual, bool_or(lx.label_source IN ('manual', 'recheck')) AS corrected
      FROM message_categorizations lx
      WHERE lx.conversation_id = ${conversation}.id
    ) labels ON true
    LEFT JOIN LATERAL (
      SELECT bx.category
      FROM message_categorizations bx
      JOIN conversation_messages bm ON bm.id = bx.inbound_message_id
      WHERE bx.conversation_id = ${conversation}.id AND bx.category <> 'OTHERS'
      ORDER BY bm.created_at DESC, bm.id DESC
      LIMIT 1
    ) business ON true
    CROSS JOIN LATERAL (
      SELECT CASE
        WHEN NOT COALESCE(labels.corrected, false) THEN COALESCE(
          ${conversation}.conversation_state->'matter'->>'category',
          CASE WHEN ${conversation}.status = 'INTAKE' THEN COALESCE(${conversation}.conversation_state->'intake'->>'category', 'SALES') END,
          business.category,
          'OTHERS'
        )
        -- A person, or the second reading, labelled a message here: the matter may rest on the label they corrected.
        ELSE COALESCE(
          business.category,
          CASE WHEN ${conversation}.status = 'INTAKE' THEN COALESCE(${conversation}.conversation_state->'intake'->>'category', 'SALES') END,
          'OTHERS'
        )
      END AS category
    ) labelled`;
}
