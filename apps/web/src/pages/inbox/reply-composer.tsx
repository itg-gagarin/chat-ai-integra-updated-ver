import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { SendHorizontal } from 'lucide-react';
import { Alert, Button, Textarea } from '../../components';
import { ApiError, api, cn } from '../../lib';
import { formatTime } from '../conversation-thread';
import {
  REPLY_MAX_LENGTH, composerKeyAction, failedReplyHandling, isDevelopmentGuardError, newClientMessageId, outsideReplyWindow, replyProblem,
  type PendingReply,
} from './takeover';
import { t } from '../../i18n/t.ts';

type SendOutcome = { ok: true } | { ok: false; restore: boolean; message: string; status: number | null };

/**
 * Replies typed in the dashboard for one conversation. Each reply gets a client_message_id once,
 * and every retry of it reuses that id, so the API never sends it to the customer twice. Replies
 * still in flight (or lost in transit) are held here until the refetched thread has them.
 */
export function useAgentReplies(conversationId: string) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<PendingReply[]>([]);
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(new Set());

  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ['conversation', conversationId] }),
    queryClient.invalidateQueries({ queryKey: ['conversations'] }),
  ]);

  const post = (clientMessageId: string, text: string) => api<{ data: { message_id: string; status: string } }>(
    `/channels/conversations/${conversationId}/messages`,
    { method: 'POST', body: JSON.stringify({ text, client_message_id: clientMessageId }) },
  );

  const drop = (clientMessageId: string) => setPending((current) => current.filter((reply) => reply.client_message_id !== clientMessageId));

  async function deliver(clientMessageId: string, text: string): Promise<SendOutcome> {
    try {
      await post(clientMessageId, text);
      await refresh();
      drop(clientMessageId);
      return { ok: true };
    } catch (cause) {
      const status = cause instanceof ApiError ? cause.status : null;
      const message = cause instanceof Error ? cause.message : String(cause);
      // A failed send may have been stored as FAILED; the thread then shows it with its own retry.
      await refresh().catch(() => undefined);
      if (failedReplyHandling(status) === 'restore_text') {
        drop(clientMessageId);
        return { ok: false, restore: true, message, status };
      }
      setPending((current) => current.map((reply) => reply.client_message_id === clientMessageId ? { ...reply, status: 'failed', error: message } : reply));
      return { ok: false, restore: false, message, status };
    }
  }

  return {
    pending,
    retrying,
    /** A new reply: shown at once as "Sending…", then replaced by the stored message. */
    send(text: string) {
      const reply: PendingReply = { client_message_id: newClientMessageId(), text: text.trim(), status: 'sending', error: null };
      setPending((current) => [...current, reply]);
      return deliver(reply.client_message_id, reply.text);
    },
    /** The same reply again, with the same id: a reply the gateway already took is not sent twice. */
    async retry(clientMessageId: string, text: string) {
      setRetrying((current) => new Set(current).add(clientMessageId));
      setPending((current) => current.map((reply) => reply.client_message_id === clientMessageId ? { ...reply, status: 'sending', error: null } : reply));
      try { return await deliver(clientMessageId, text); }
      finally { setRetrying((current) => { const next = new Set(current); next.delete(clientMessageId); return next; }); }
    },
  };
}

/**
 * The reply box under a taken-over thread. Enter sends, Shift+Enter starts a new line. Warns
 * before a WhatsApp reply outside its 24-hour window, and explains the development guard when the
 * API refuses a number that is not on the testing-mode list.
 */
export function ReplyComposer({ lastCustomerMessageAt, onSend, author, email = false, replyTo }: {
  /** The conversation is on email: the reply goes into the customer's thread. */
  email?: boolean;
  /** Email: who receives it, copies included. */
  replyTo?: { to: string; cc: string[] } | null;
  lastCustomerMessageAt: string | null | undefined;
  onSend(text: string): Promise<SendOutcome>;
  /** Who the reply goes out as, for the caption. */
  author: string;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<{ message: string; development: boolean } | null>(null);
  const outside = !email && outsideReplyWindow(lastCustomerMessageAt);
  const length = text.trim().length;

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (sending) return;
    const invalid = replyProblem(text);
    if (invalid) { setProblem({ message: invalid, development: false }); return; }
    const draft = text;
    setSending(true); setProblem(null); setText('');
    try {
      const outcome = await onSend(draft);
      if (!outcome.ok) {
        // Refused before anything was stored: the text comes back so nothing typed is lost.
        if (outcome.restore) setText(draft);
        setProblem({ message: outcome.message, development: isDevelopmentGuardError(outcome.message) });
      }
    } finally { setSending(false); }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composerKeyAction({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, modifier: event.ctrlKey || event.metaKey }, email) !== 'send') return;
    event.preventDefault();
    void submit();
  };

  return <form onSubmit={(event) => void submit(event)} aria-label={t('Reply to the customer')}
    className={cn('flex flex-none flex-col gap-2 bg-card px-4 py-3', email ? 'rounded-lg border border-hairline' : 'border-t border-hairline')}>
    {email && <dl className="m-0 grid grid-cols-[24px_minmax(0,1fr)] gap-x-2 gap-y-1 border-b border-hairline pb-2 text-small">
      <dt className="text-muted">{t('To')}</dt><dd className="m-0 break-all text-ink">{replyTo?.to ?? t('The customer')}</dd>
      {replyTo && replyTo.cc.length > 0 && <><dt className="text-muted">{t('Cc')}</dt><dd className="m-0 break-all text-ink">{replyTo.cc.join(', ')}</dd></>}
    </dl>}
    {outside && <Alert tone="warning" title={t('Outside the WhatsApp 24-hour window')}>
      {lastCustomerMessageAt
        ? t('The customer last wrote {0}. WhatsApp may refuse a free-form reply this late; it is still tried.', formatTime(lastCustomerMessageAt))
        : t('The customer has not written in this session. WhatsApp may refuse a free-form reply; it is still tried.')}
    </Alert>}
    {problem && (problem.development
      ? <Alert tone="warning" title={t('Not sent from this development server')}>
          {problem.message}{t('. Add the number under Testing mode in')}{' '}<Link to="/settings" className="font-medium text-ink underline">{t('Settings')}</Link>{' '}{t('to try a reply.')}</Alert>
      : <Alert tone="critical" title={t('Reply not sent')}>{problem.message}</Alert>)}
    <Textarea value={text} rows={email ? 7 : 2} aria-label={t('Reply')} placeholder={email ? t('Write a reply') : t('Write a reply. Enter sends, Shift+Enter adds a line.')}
      onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown} className={email ? 'max-h-96 min-h-[140px]' : 'max-h-48 min-h-[60px]'}
      error={length > REPLY_MAX_LENGTH ? t('Replies are limited to {0} characters.', REPLY_MAX_LENGTH.toLocaleString()) : undefined}/>
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 flex-1 text-caption text-muted">{email ? t('Sign it yourself. Ctrl+Enter sends.') : t('Sent as {0}', author)}</span>
      <span className="text-caption text-muted tabular-nums" aria-live="polite">{length.toLocaleString()} / {REPLY_MAX_LENGTH.toLocaleString()}</span>
      <Button type="submit" variant="advance" size="sm" icon={SendHorizontal} loading={sending}
        disabled={sending || length === 0 || length > REPLY_MAX_LENGTH}>{sending ? t('Sending…') : t('Send')}</Button>
    </div>
  </form>;
}
