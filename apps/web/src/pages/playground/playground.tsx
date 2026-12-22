import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Eraser, FlaskConical, RotateCcw, Users } from 'lucide-react';
import { Alert, Button, ConfirmDialog, Empty, Segmented, StatusPill, formatDate } from '../../components';
import { api, cn } from '../../lib';
import { useFullBleed } from '../../shell';
import { useToast } from '../../toast';
import { SIMULATION_NOTICE } from './sim-labels';
import { ContactDialog, ContactList, SimContext } from './sim-side';
import {
  DEBOUNCE_CHOICES, DEFAULT_DEBOUNCE_MS, MAX_CONTACTS, addContact, advanceClock, applyServerContact, clearChats, clearStore, dueBursts, emptyStore,
  exportJson, findEntry, loadStore, pendingBursts, removeContact, requestTooLarge, saveStore, select, setDebounce, simNow,
  sortedConversations, suggestNumber, updateContact,
  type ContactEntry, type PlaygroundStore, type SimContact,
} from './sim-store';
import { SimThread } from './sim-thread';

/** What the API answers every simulation call with: the contact, changed, and how far the sweeper ran. */
type SimResponse<R> = { contact: SimContact; swept_until: string; report: R };
type SimConfig = {
  debounce_ms: number; quiet_hours: number; relay_hours: number; takeover_hours: number;
  intake: { enabled: boolean; idle_hours: number; max_hours: number };
};

function browserStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

const SAVE_PROBLEM: Record<'too_large' | 'full' | 'unavailable', string> = {
  too_large: 'The playground has grown past 4 MB. Delete contacts or reset it; changes are not being kept.',
  full: 'Browser storage is full. Delete contacts or reset the playground; changes are not being kept.',
  unavailable: 'Browser storage is not available here, so the playground is lost on reload.',
};

const omit = (record: Record<string, string>, key: string) => { const next = { ...record }; delete next[key]; return next; };
const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/**
 * The Playground as a WhatsApp simulation (2026-10-28).
 *
 * Messages typed here are treated as inbound WhatsApp messages from a simulated contact and run
 * through the WhatsApp path's own logic on the server: which conversation they join, which bubbles
 * merge, what the assistant answers and forwards, what the sweeper does as time passes. The server
 * stores nothing and sends nothing; the contacts and their conversations live in this browser
 * (localStorage, `integra_playground_v1`).
 *
 * Each server call carries one contact and returns it changed. Calls for one contact run one at a
 * time, so a reply never lands on a contact that has since moved on.
 */
export function Playground() {
  useFullBleed();
  const toast = useToast();
  const loaded = useMemo(() => loadStore(browserStorage()), []);
  const [store, setStore] = useState<PlaygroundStore>(loaded.store);
  const storeRef = useRef(store);
  const [loadProblem, setLoadProblem] = useState(loaded.problem);
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  const [realNow, setRealNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [outbox, setOutbox] = useState<Record<string, string[]>>({});
  const [pane, setPane] = useState<'list' | 'thread'>('list');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [dialog, setDialog] = useState<
    | { kind: 'contact'; editing: ContactEntry | null }
    | { kind: 'delete'; entry: ContactEntry }
    | { kind: 'reset' | 'clear' }
    | { kind: 'close' | 'takeover'; contactId: string; conversationId: string; name: string }
    | null
  >(null);
  const queues = useRef(new Map<string, Promise<void>>());
  const scheduled = useRef(new Set<string>());

  const config = useQuery({
    queryKey: ['playground-simulation-config'],
    queryFn: () => api<SimConfig>('/playground/simulate/config'),
    staleTime: Infinity,
  });
  const debounce = store.debounce_ms ?? config.data?.debounce_ms ?? DEFAULT_DEBOUNCE_MS;
  const quietHours = config.data?.quiet_hours ?? 24;

  /** Every change goes through here, so the queue always reads the newest store. */
  const commit = useCallback((change: (current: PlaygroundStore) => PlaygroundStore) => {
    storeRef.current = change(storeRef.current);
    setStore(storeRef.current);
  }, []);

  useEffect(() => {
    const outcome = saveStore(browserStorage(), store);
    setSaveProblem(outcome.ok ? null : SAVE_PROBLEM[outcome.reason]);
  }, [store]);

  // The clocks run with real time; the countdowns and the merge timer read this.
  useEffect(() => {
    const timer = window.setInterval(() => setRealNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const call = useCallback(async <R,>(path: string, body: Record<string, unknown>): Promise<SimResponse<R>> => {
    if (requestTooLarge(body)) {
      throw new Error('This contact has too much history to simulate (the request would be over 95 kB). Delete it or add a new contact.');
    }
    return api<SimResponse<R>>(`/playground/simulate/${path}`, { method: 'POST', body: JSON.stringify(body) });
  }, []);

  const apply = useCallback((response: SimResponse<unknown>) => {
    commit((current) => applyServerContact(current, response.contact, response.swept_until));
  }, [commit]);

  /** Runs one step for a contact after the steps already queued for it. */
  const enqueue = useCallback((contactId: string, label: string, work: () => Promise<void>) => {
    const previous = queues.current.get(contactId) ?? Promise.resolve();
    const next = previous.then(async () => {
      if (!findEntry(storeRef.current, contactId)) return;
      setBusy((current) => ({ ...current, [contactId]: label }));
      try {
        await work();
        setErrors((current) => omit(current, contactId));
      } catch (cause) {
        setErrors((current) => ({ ...current, [contactId]: message(cause) }));
      } finally {
        setBusy((current) => omit(current, contactId));
      }
    });
    queues.current.set(contactId, next);
    return next;
  }, []);

  /** One burst, processed at simulated time `at` — when its merge delay ran out, or now. */
  const processBurst = useCallback(async (contactId: string, conversationId: string, anchorId: string, at: number) => {
    const entry = findEntry(storeRef.current, contactId);
    const anchor = entry?.contact.conversations.find((c) => c.id === conversationId)?.messages.find((m) => m.id === anchorId);
    // Already covered by an earlier run: nothing to do, exactly as a stale job steps aside.
    if (!entry || !anchor || anchor.processed_in) return;
    apply(await call('process', {
      contact: entry.contact, conversation_id: conversationId, message_id: anchorId,
      now: new Date(at).toISOString(), swept_until: entry.swept_until,
    }));
  }, [apply, call]);

  // The merge timer: a burst whose delay has run out is processed, one contact step at a time.
  useEffect(() => {
    for (const entry of store.contacts) {
      const id = entry.contact.id;
      // After a failure it waits for "Process now" rather than retrying every second.
      if (busy[id] || errors[id] || scheduled.current.has(id)) continue;
      const [due] = dueBursts(entry.contact, debounce, simNow(entry, realNow));
      if (!due) continue;
      scheduled.current.add(id);
      void enqueue(id, 'Processing…', () => processBurst(id, due.conversation_id, due.anchor_id, due.due_at))
        .finally(() => scheduled.current.delete(id));
    }
  }, [store, realNow, busy, errors, debounce, enqueue, processBurst]);

  // --- actions -----------------------------------------------------------------------------------

  const send = (contactId: string, text: string) => {
    setOutbox((current) => ({ ...current, [contactId]: [...(current[contactId] ?? []), text] }));
    void enqueue(contactId, 'Receiving…', async () => {
      try {
        const entry = findEntry(storeRef.current, contactId)!;
        const response = await call<{ conversation_id: string }>('inbound', {
          contact: entry.contact, text, at: new Date(simNow(entry, Date.now())).toISOString(), swept_until: entry.swept_until,
        });
        apply(response);
        commit((current) => select(current, contactId, response.report.conversation_id));
      } finally {
        setOutbox((current) => ({ ...current, [contactId]: (current[contactId] ?? []).slice(1) }));
      }
    });
  };

  const processNow = (contactId: string) => {
    void enqueue(contactId, 'Processing…', async () => {
      const entry = findEntry(storeRef.current, contactId)!;
      const at = simNow(entry, Date.now());
      for (const burst of pendingBursts(entry.contact, debounce)) await processBurst(contactId, burst.conversation_id, burst.anchor_id, at);
    });
  };

  /**
   * "Advance time": the clock jumps, waiting bubbles are processed at the moment their delay would
   * have run out, then the sweeper runs over everything in between.
   */
  const advance = (contactId: string, ms: number) => {
    void enqueue(contactId, 'Advancing time…', async () => {
      commit((current) => advanceClock(current, contactId, ms));
      const target = simNow(findEntry(storeRef.current, contactId)!, Date.now());
      for (const burst of dueBursts(findEntry(storeRef.current, contactId)!.contact, debounce, target)) {
        await processBurst(contactId, burst.conversation_id, burst.anchor_id, burst.due_at);
      }
      const entry = findEntry(storeRef.current, contactId)!;
      apply(await call('sweep', { contact: entry.contact, from: entry.swept_until, to: new Date(target).toISOString() }));
    });
  };

  const action = (kind: 'close' | 'takeover', contactId: string, conversationId: string) => {
    void enqueue(contactId, kind === 'close' ? 'Closing…' : 'Taking over…', async () => {
      const entry = findEntry(storeRef.current, contactId)!;
      apply(await call(kind, {
        contact: entry.contact, conversation_id: conversationId, now: new Date(simNow(entry, Date.now())).toISOString(), swept_until: entry.swept_until,
      }));
    });
  };

  const reply = async (contactId: string, conversationId: string, text: string): Promise<boolean> => {
    let ok = false;
    await enqueue(contactId, 'Recording…', async () => {
      const entry = findEntry(storeRef.current, contactId)!;
      apply(await call('agent-reply', {
        contact: entry.contact, conversation_id: conversationId, text, now: new Date(simNow(entry, Date.now())).toISOString(), swept_until: entry.swept_until,
      }));
      ok = true;
    });
    return ok;
  };

  const exportStore = () => {
    const blob = new Blob([exportJson(storeRef.current)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `integra-playground-${formatDate(Date.now())}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  // --- what is on screen -------------------------------------------------------------------------

  const entry = findEntry(store, store.selected.contact_id) ?? store.contacts[0];
  const conversations = entry ? sortedConversations(entry.contact) : [];
  const conversation = conversations.find((c) => c.id === store.selected.conversation_id) ?? conversations[0];
  const clock = entry ? simNow(entry, realNow) : realNow;
  const pending = entry ? pendingBursts(entry.contact, debounce) : [];
  const anyBusy = Object.keys(busy).length > 0;
  const debounceOptions = [...new Set([...(config.data ? [config.data.debounce_ms] : []), ...DEBOUNCE_CHOICES])]
    .map((ms) => ({ id: String(ms), label: `${Math.round(ms / 100) / 10} s` }));

  const choose = (contactId: string, conversationId: string | null) => {
    commit((current) => select(current, contactId, conversationId));
    setPane('thread');
    setDetailsOpen(false);
  };

  return <div className="flex h-[calc(100vh-56px)] min-h-0 flex-col">
    <div className={cn('flex-none flex-wrap items-center gap-x-3 gap-y-2 border-b border-hairline bg-card px-4 py-2.5 sm:px-6', pane === 'thread' && entry ? 'hidden lg:flex' : 'flex')}>
      <StatusPill tone="commit" dot><FlaskConical size={12} aria-hidden="true" className="mr-1 inline"/>{SIMULATION_NOTICE}</StatusPill>
      <div className="flex-1"/>
      <div className="flex items-center gap-2">
        <span className="text-label text-muted" aria-hidden="true">Merge delay</span>
        <Segmented label="Merge delay for consecutive messages" size="sm" value={String(debounce)} options={debounceOptions}
          onChange={(next) => commit((current) => setDebounce(current, Number(next) === config.data?.debounce_ms ? null : Number(next)))}/>
      </div>
      <Button variant="ghost" size="sm" icon={Download} disabled={!store.contacts.length} onClick={exportStore}>Export JSON</Button>
      <Button variant="outline" size="sm" icon={Eraser} disabled={!store.contacts.some((item) => item.contact.conversations.length) || anyBusy} onClick={() => setDialog({ kind: 'clear' })}>Clear chats</Button>
      <Button variant="outline" size="sm" icon={RotateCcw} disabled={!store.contacts.length || anyBusy} onClick={() => setDialog({ kind: 'reset' })}>Reset playground</Button>
    </div>

    {(loadProblem || saveProblem) && <div className="flex-none border-b border-hairline bg-card px-4 py-2.5 sm:px-6">
      {loadProblem && <Alert tone="warning" title="Saved playground not loaded" action={<Button variant="ghost" size="sm" onClick={() => setLoadProblem(null)}>Dismiss</Button>}>{loadProblem}</Alert>}
      {saveProblem && <Alert tone="warning" title="Playground not saved">{saveProblem}</Alert>}
    </div>}

    <div className="flex min-h-0 flex-1">
      <ContactList entries={store.contacts} selectedContact={entry?.contact.id ?? null} selectedConversation={conversation?.id ?? null}
        busy={busy} onSelect={choose}
        onAdd={() => store.contacts.length >= MAX_CONTACTS
          ? toast({ tone: 'error', title: 'Contact limit reached', body: `The playground holds up to ${MAX_CONTACTS} simulated contacts. Delete one first.` })
          : setDialog({ kind: 'contact', editing: null })}
        onEdit={(target) => setDialog({ kind: 'contact', editing: target })}
        onDelete={(target) => setDialog({ kind: 'delete', entry: target })}
        className={cn(pane === 'thread' && entry ? 'hidden lg:flex' : 'flex', detailsOpen && 'lg:hidden xl:flex')}/>
      {entry
        ? <>
            <SimThread entry={entry} conversation={conversation} clock={clock} quietHours={quietHours} pending={pending}
              outbox={outbox[entry.contact.id] ?? []} busy={busy[entry.contact.id] ?? null} error={errors[entry.contact.id] ?? null}
              onBack={() => setPane('list')} detailsOpen={detailsOpen} onToggleDetails={() => setDetailsOpen(!detailsOpen)}
              onSend={(text) => send(entry.contact.id, text)}
              onReply={(text) => (conversation ? reply(entry.contact.id, conversation.id, text) : Promise.resolve(false))}
              onProcessNow={() => processNow(entry.contact.id)}
              onRequestTakeOver={() => conversation && setDialog({ kind: 'takeover', contactId: entry.contact.id, conversationId: conversation.id, name: entry.contact.name })}
              onSelectConversation={(id) => choose(entry.contact.id, id)}
              className={cn(pane === 'thread' ? 'flex' : 'hidden lg:flex', detailsOpen && 'hidden lg:flex')}/>
            <SimContext entry={entry} conversation={conversation} clock={clock} quietHours={quietHours} busy={Boolean(busy[entry.contact.id])}
              onHide={() => setDetailsOpen(false)} onAdvance={(ms) => advance(entry.contact.id, ms)}
              onRequestClose={() => conversation && setDialog({ kind: 'close', contactId: entry.contact.id, conversationId: conversation.id, name: entry.contact.name })}
              className={detailsOpen ? 'flex' : 'hidden xl:flex'}/>
          </>
        : <div className="hidden min-w-0 flex-1 items-center justify-center bg-page lg:flex">
            <Empty icon={Users} title="Simulate a WhatsApp customer"
              body="Add a contact and type as them. Each message is processed exactly as a WhatsApp message would be: merged, classified, answered, forwarded and handed over. Nothing is sent or stored on the server."
              action={<Button variant="outline" onClick={() => setDialog({ kind: 'contact', editing: null })}>Add contact</Button>}/>
          </div>}
    </div>

    {dialog?.kind === 'contact' && <ContactDialog editing={dialog.editing} entries={store.contacts} suggested={suggestNumber(store.contacts)}
      onClose={() => setDialog(null)}
      onSave={(input) => {
        const editing = dialog.editing;
        commit((current) => editing ? updateContact(current, editing.contact.id, input) : addContact(current, { id: crypto.randomUUID(), ...input }));
        setDialog(null);
        setPane('thread');
      }}/>}
    {dialog?.kind === 'delete' && <ConfirmDialog title={`Delete ${dialog.entry.contact.name}?`} confirmLabel="Delete contact"
      body={<>The contact and its {dialog.entry.contact.conversations.length === 1 ? 'conversation are' : `${dialog.entry.contact.conversations.length} conversations are`} removed from this browser. This cannot be undone.</>}
      onCancel={() => setDialog(null)}
      onConfirm={() => { commit((current) => removeContact(current, dialog.entry.contact.id)); setDialog(null); }}/>}
    {dialog?.kind === 'clear' && <ConfirmDialog title="Clear every chat?" confirmLabel="Clear chats"
      body={<>The conversations of every simulated contact are removed from this browser and their clocks return to the present. The contacts stay. This cannot be undone.</>}
      onCancel={() => setDialog(null)}
      onConfirm={() => { commit(clearChats); setErrors({}); setOutbox({}); setDialog(null); }}/>}
    {dialog?.kind === 'reset' && <ConfirmDialog title="Reset the playground?" confirmLabel="Reset playground"
      body={<>Every simulated contact and conversation is removed from this browser. Export JSON first to keep the scenario. This cannot be undone.</>}
      onCancel={() => setDialog(null)}
      onConfirm={() => { clearStore(browserStorage()); commit(() => emptyStore()); setErrors({}); setOutbox({}); setDialog(null); }}/>}
    {dialog?.kind === 'close' && <ConfirmDialog title="Close this session?" confirmLabel="Close session"
      body={<>Close the simulated session for <span className="font-semibold text-ink">{dialog.name}</span>. Their next message will start a new conversation. A running intake is handed over first, as in the inbox. Nothing is sent.</>}
      onCancel={() => setDialog(null)}
      onConfirm={() => { action('close', dialog.contactId, dialog.conversationId); setDialog(null); }}/>}
    {dialog?.kind === 'takeover' && <ConfirmDialog title="Take over this conversation?" confirmLabel="Take over" tone="primary"
      body={<div className="flex flex-col gap-2">
        <p className="m-0">You will answer <span className="font-semibold text-ink">{dialog.name}</span> yourself. In this simulation your replies are recorded, not sent.</p>
        <p className="m-0">From now on the bot stops replying and nothing is forwarded to a PIC until the session closes. Their messages are still classified.</p>
        <p className="m-0">This cannot be handed back to the bot. Close the session when you are done. {config.data?.takeover_hours ?? 24} hours after the last staff message it closes by itself, and unanswered messages are forwarded to the PIC.</p>
      </div>}
      onCancel={() => setDialog(null)}
      onConfirm={() => { action('takeover', dialog.contactId, dialog.conversationId); setDialog(null); }}/>}
  </div>;
}
