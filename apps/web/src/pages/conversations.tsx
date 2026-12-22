import { Inbox } from './inbox/inbox';

/**
 * The Conversations inbox. The same component serves /conversations and /conversations/:id (see
 * conversation-detail.tsx), so moving between conversations keeps the list, its scroll position
 * and the search box as they are instead of remounting the page.
 */
export function Conversations() {
  return <Inbox/>;
}
