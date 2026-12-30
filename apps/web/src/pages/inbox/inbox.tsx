import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { MessagesSquare } from 'lucide-react';
import { Empty, Segmented, Select } from '../../components';
import { useAuth } from '../../auth';
import { ApiError, api, cn } from '../../lib';
import type { Channel } from '../../channels';
import { useFullBleed } from '../../shell';
import { SESSION_STATUSES, isEmail, sessionPresentation, type ConversationThread } from '../conversation-thread';
import { useCloseSession } from './close-session';
import { ContextPanel } from './context-panel';
import { ConversationList } from './conversation-list';
import { ConversationTable } from './conversation-table';
import { MailList } from './mail-list';
import { MailPane } from './mail-pane';
import { LIVE_REFRESH_MS, REFRESH_MS, useConversationList, type InboxFilter } from './list-state';
import { useConversationModelCalls } from './model-calls';
import { useTakeOver } from './take-over';
import { canActOnConversations } from './takeover';
import { useMarkRead } from './mark-read';
import { ThreadPane } from './thread-pane';
import { t } from '../../i18n/t.ts';

type Layout = 'list' | 'table';

const FILTERS: ReadonlyArray<{ id: InboxFilter; label: string }> = [
  { id: 'all', label: t('All') },
  { id: 'review', label: t('Needs review') },
  { id: 'unanswered', label: t('Not answered') },
];

/** Used less often, so they sit in one menu instead of six more buttons. */
const MORE_FILTERS: ReadonlyArray<{ value: InboxFilter; label: string }> = [
  { value: 'manual', label: t('Manually labelled') },
  ...SESSION_STATUSES.map((status) => ({ value: status, label: sessionPresentation(status).label })),
];

const CHANNELS: ReadonlyArray<{ id: Channel | 'all'; label: string }> = [{ id: 'all', label: t('All channels') }, { id: 'whatsapp', label: 'WhatsApp' }, { id: 'email', label: 'Email' }];

const LAYOUTS: ReadonlyArray<{ id: Layout; label: string }> = [{ id: 'list', label: t('List') }, { id: 'table', label: t('Table') }];

/**
 * The Conversations inbox, for both /conversations and /conversations/:id.
 *
 * List layout (the default): conversations on the left, the selected thread in the middle and its
 * context panel on the right (from 1280px; a toggle below that). /conversations/:id is this layout
 * with that conversation selected. Below 1024px one pane shows at a time: the list, the thread,
 * or its details.
 *
 * Table layout (`?view=table`): the same server-paged list as a table. A row opens the List
 * layout on that conversation; Back returns to the table.
 *
 * Email (`?channel=email`) reads like Gmail instead: the list fills the page (mail-list.tsx) and a
 * thread opens in its place (mail-pane.tsx). An email opened from the mixed list keeps that list
 * beside it.
 */
export function Inbox() {
  const { id } = useParams();
  useFullBleed(Boolean(id));
  const navigate = useNavigate();
  const list = useConversationList();
  const closeSession = useCloseSession();
  const takeOver = useTakeOver();
  const { user } = useAuth();
  // Taking over, replying and closing: every role but VIEWER, as the API enforces.
  const canAct = canActOnConversations(user?.role);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const mailbox = list.channel === 'email';
  const layout: Layout = !id && !mailbox && list.params.get('view') === 'table' ? 'table' : 'list';

  // Each conversation opens on its thread, not on the panel the previous one had open.
  useEffect(() => { setDetailsOpen(false); }, [id]);

  const thread = useQuery({
    queryKey: ['conversation', id],
    queryFn: () => api<{ data: ConversationThread }>(`/channels/conversations/${id}`),
    enabled: Boolean(id),
    // A 400 or 404 will not change on retry.
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 1,
    // While a person holds the conversation, new customer messages should appear without a click.
    refetchInterval: (query) => query.state.data?.data.status === 'TAKEN_OVER' ? LIVE_REFRESH_MS : REFRESH_MS,
  });
  useMarkRead(thread.data?.data);
  // One request per conversation, shared by the thread (per message) and the context panel (total).
  const modelCalls = useConversationModelCalls(id, thread.dataUpdatedAt);

  const linkSearch = list.linkSearch();
  const linkTo = (conversationId: string) => `/conversations/${conversationId}${linkSearch}`;
  const listPath = `/conversations${linkSearch}`;

  const setLayout = (next: Layout) => {
    const params = new URLSearchParams(list.params);
    if (next === 'table') params.set('view', 'table'); else params.delete('view');
    const query = params.toString();
    // Leaving a conversation for the table is a step the browser's Back should undo.
    if (id) navigate(`/conversations${query ? `?${query}` : ''}`);
    else navigate({ search: query ? `?${query}` : '' }, { replace: true });
  };

  const current = thread.data?.data;
  // The customer wrote again while their chat is open: it goes on in the new conversation, so the page
  // follows. One opened from further back stays where it is.
  const newest = useRef<string | null>(null);
  const shownId = current?.id;
  const nextId = current?.next?.id;
  useEffect(() => {
    if (!shownId || shownId !== id) return;
    if (!nextId) newest.current = shownId;
    else if (newest.current === shownId) navigate(`/conversations/${nextId}${linkSearch}`, { replace: true });
  }, [shownId, nextId, id, linkSearch, navigate]);
  const targetOf = (conversation: ConversationThread) => ({
    id: conversation.id, name: conversation.contact.display_name ?? conversation.contact.external_id ?? t('this customer'),
  });
  const position = mailbox && id ? list.rows.findIndex((row) => row.id === id) : -1;
  const neighbours = position < 0 ? {} : { newer: list.rows[position - 1]?.id, older: list.rows[position + 1]?.id };
  const pane = id ? {
    conversationId: id, query: thread, modelCalls: modelCalls.data?.data, backTo: listPath, linkTo, detailsOpen,
    onToggleDetails: () => setDetailsOpen(!detailsOpen),
    closeError: closeSession.error?.id === id ? closeSession.error.message : null,
    canAct, actorName: user?.display_name || user?.email || t('you'),
    onRequestTakeOver: () => requestTakeOver(), onRequestHandBack: () => current && takeOver.request({ ...targetOf(current), back: true }), takingOver: takeOver.pendingId === id,
    takeOverError: takeOver.error?.id === id ? takeOver.error : null,
    className: detailsOpen && !thread.isError ? 'hidden lg:flex' : 'flex',
  } : null;
  const requestClose = () => current && closeSession.request(targetOf(current));
  const requestTakeOver = () => current && takeOver.request({ ...targetOf(current), email: current.channel === 'email' });

  return <div className="flex page-fill min-h-0 flex-col">
    <div className={cn('flex-none flex-wrap items-center gap-x-3 gap-y-2 border-b border-hairline bg-card px-4 py-2.5 max-sm:flex-nowrap max-sm:gap-x-2 max-sm:px-3 sm:px-6', !id ? 'flex' : mailbox ? 'hidden' : 'hidden lg:flex')}>
      <Segmented label={t('Channel')} value={list.channel ?? 'all'} onChange={list.setChannel} options={CHANNELS}/>
      <Segmented className="max-sm:hidden" label={t('Filter conversations')} value={list.filter} onChange={list.setFilter} options={FILTERS}/>
      <Select compact aria-label={t('Filter by status')} className="w-44 max-sm:hidden" value={MORE_FILTERS.some((entry) => entry.value === list.filter) ? list.filter : ''}
        onChange={(event) => list.setFilter((event.target.value || 'all') as InboxFilter)} options={[{ value: '', label: t('Any status') }, ...MORE_FILTERS]}/>
      {/* On a phone both filters are one list, so the conversations start near the top. */}
      <div className="min-w-0 flex-1 sm:hidden"><Select compact aria-label={t('Filter conversations')} value={list.filter}
        onChange={(event) => list.setFilter(event.target.value as InboxFilter)} options={[...FILTERS.map((entry) => ({ value: entry.id, label: String(entry.label) })), ...MORE_FILTERS]}/></div>
      <div className="flex-1 max-sm:hidden"/>
      {!mailbox && <div className="flex items-center gap-2 max-md:hidden">
        <Segmented label={t('Layout')} value={layout} onChange={setLayout} options={LAYOUTS}/>
      </div>}
    </div>

    {layout === 'table'
      ? <div className="scrollbar min-h-0 flex-1 overflow-auto p-4 sm:p-6">
          <ConversationTable list={list} linkTo={linkTo} onRequestClose={closeSession.request} canClose={canAct}
            closingId={closeSession.closingId} closeError={closeSession.error?.message ?? null}/>
        </div>
      : <div className="flex min-h-0 flex-1">
          {mailbox ? !id && <MailList list={list} linkTo={linkTo} className="flex"/> : <ConversationList list={list} selectedId={id} linkTo={linkTo}
            className={cn(id ? 'hidden lg:flex' : 'flex', id && detailsOpen && 'lg:hidden xl:flex')}/>}
          {id && pane
            ? <>
                {mailbox || isEmail(current?.channel) ? <MailPane key={id} {...pane} alwaysBack={mailbox} neighbours={neighbours}/> : <ThreadPane {...pane}/>}
                {!thread.isError && <ContextPanel thread={current} modelCalls={modelCalls} onHide={() => setDetailsOpen(false)}
                  onRequestClose={requestClose} closing={closeSession.closingId === id} canClose={canAct}
                  className={detailsOpen ? 'flex' : 'hidden xl:flex'}/>}
              </>
            : !mailbox && <div className="hidden min-w-0 flex-1 items-center justify-center bg-page lg:flex">
                <Empty icon={MessagesSquare} title={t('Select a conversation')}/>
              </div>}
        </div>}

    {closeSession.dialog}
    {takeOver.dialog}
  </div>;
}
