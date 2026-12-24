import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { channelOf, type Channel } from '../../channels';
import { api } from '../../lib';
import { isSessionStatus, type ConversationSummary, type SessionStatus } from '../conversation-thread';

export type ConversationPage = {
  data: ConversationSummary[];
  meta: { page: number; page_size: number; total: number; total_pages: number; count: number };
};

export const PAGE_SIZES = [25, 50, 100] as const;
/** How often a taken-over thread and the list holding one refetch, so new customer messages show. */
export const LIVE_REFRESH_MS = 5_000;
/** How often the list and an open thread look for something new otherwise. */
export const REFRESH_MS = 30_000;
/** How long typing pauses before the search goes to the server. */
const SEARCH_DELAY_MS = 300;

/** The toolbar filter: everything, the review queue, customers nobody answered, the manually labelled ones, or one session status. */
export type InboxFilter = 'all' | 'review' | 'unanswered' | 'manual' | SessionStatus;

export type ListState = ReturnType<typeof useConversationList>;

/**
 * The conversation list, paged and filtered on the server (2026-10-21): the search box and the
 * filters look at every conversation, not only the page on screen. Page, size, search, filter and
 * layout live in the URL (`channel`, `page`, `size`, `q`, `review=1`, `unanswered=1`, `labelled=1`, `status`, `view=table`), so opening a
 * thread and coming back lands on the same page, and a link reproduces the view.
 */
export function useConversationList() {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page')) || 1);
  const pageSize = PAGE_SIZES.includes(Number(params.get('size')) as (typeof PAGE_SIZES)[number]) ? Number(params.get('size')) : PAGE_SIZES[0];
  const search = params.get('q') ?? '';
  const onlyReview = params.get('review') === '1';
  /** Conversations with a message a super admin labelled by hand (2026-11-04). */
  const onlyUnanswered = !onlyReview && params.get('unanswered') === '1';
  const onlyManual = !onlyReview && !onlyUnanswered && params.get('labelled') === '1';
  const rawStatus = params.get('status');
  const status = isSessionStatus(rawStatus) ? rawStatus : null;
  const filter: InboxFilter = onlyReview ? 'review' : onlyUnanswered ? 'unanswered' : onlyManual ? 'manual' : status ?? 'all';
  /** Email or WhatsApp only, chosen in the sidebar or the toolbar; null shows both. */
  const channel = channelOf(params);
  const [typed, setTyped] = useState(search);
  // The sidebar opens the other channel without the search; the box must not keep the old one.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setTyped(search), [channel]);

  /** Any change other than the page itself starts again from page 1. */
  const update = (changes: Record<string, string | null>) => setParams((current) => {
    const next = new URLSearchParams(current);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === '') next.delete(key); else next.set(key, value);
    }
    if (!('page' in changes)) next.delete('page');
    return next;
  }, { replace: true });

  useEffect(() => {
    if (typed.trim() === search) return;
    const timer = setTimeout(() => update({ q: typed.trim() || null }), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);

  const query: UseQueryResult<ConversationPage, Error> = useQuery({
    queryKey: ['conversations', { page, pageSize, search, onlyReview, onlyUnanswered, onlyManual, status, channel }],
    queryFn: () => {
      const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
      if (search) query.set('search', search);
      if (onlyReview) query.set('review_only', 'true');
      if (onlyUnanswered) query.set('not_answered', 'true');
      if (status) query.set('status', status);
      if (channel) query.set('channel', channel);
      // The same list, paging and masking, narrowed on the server to manually labelled conversations.
      return api<ConversationPage>(`/channels/${onlyManual ? 'manually-labelled-conversations' : 'conversations'}?${query}`);
    },
    // The list keeps the page it has while the next one loads, instead of flashing empty.
    // Not across channels: WhatsApp rows must never show under Email, however briefly.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] as { channel?: unknown } | undefined)?.channel === channel ? previous : undefined,
    // New messages show by themselves; quicker while a person is answering somebody on this page.
    refetchInterval: (current) => status === 'TAKEN_OVER' || current.state.data?.data.some((row) => row.status === 'TAKEN_OVER')
      ? LIVE_REFRESH_MS : REFRESH_MS,
  });

  return {
    query,
    rows: query.data?.data ?? [],
    meta: query.data?.meta,
    filter,
    channel,
    /** A search or filter is narrowing the list (for the empty state's wording). */
    filtered: Boolean(search || onlyReview || onlyUnanswered || onlyManual || status),
    typed,
    setTyped,
    setFilter(next: InboxFilter) {
      update({ review: next === 'review' ? '1' : null, unanswered: next === 'unanswered' ? '1' : null, labelled: next === 'manual' ? '1' : null, status: isSessionStatus(next) ? next : null });
    },
    /** The table is WhatsApp's and the mixed list's; email has its own layout. */
    setChannel(next: Channel | 'all') { update({ channel: next === 'all' ? null : next, ...(next === 'email' ? { view: null } : {}) }); },
    setPage(next: number) { update({ page: next > 1 ? String(next) : null }); },
    setPageSize(size: number) { update({ size: size === PAGE_SIZES[0] ? null : String(size) }); },
    /** The query string for links to a conversation or back to the list (the layout is left out). */
    linkSearch() {
      const next = new URLSearchParams(params);
      next.delete('view');
      const value = next.toString();
      return value ? `?${value}` : '';
    },
    params,
  };
}
