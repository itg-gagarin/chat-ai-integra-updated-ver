/**
 * /conversations/:id is the inbox with that conversation selected (List layout). It is the very
 * same component as /conversations, not a wrapper: React then keeps the inbox mounted when the
 * route switches between the two, so the list does not reload or lose its place.
 */
export { Conversations as ConversationDetail } from './conversations';
