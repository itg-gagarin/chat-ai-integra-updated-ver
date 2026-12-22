import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SIMULATION_NOTICE, eventLabel, wouldLabel } from './sim-labels.ts';
import {
  MAX_REQUEST_BYTES, MAX_STORE_BYTES, SCHEMA_VERSION, STORAGE_KEY, addContact, advanceClock, applyServerContact, clearChats, contactProblem,
  dueBursts, emptyStore, loadStore, offsetLabel, parseAdvance, parseStore, pendingBursts, quietUntilOf, removeContact, requestTooLarge, saveStore,
  messageStamp, secondsLeft, simNow, sortedMessages, suggestNumber, threadStamps, updateContact,
  type SimContact, type SimConversation, type SimMessage,
} from './sim-store.ts';

const T0 = Date.parse('2026-10-28T03:00:00Z');
const iso = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const message = (n: number, seconds: number, patch: Partial<SimMessage> = {}): SimMessage => ({
  id: uuid(n), at: iso(seconds), kind: 'customer', text: `bubble ${n}`, processed_in: null, reply_to: null,
  result: null, author: null, event: null, ...patch,
});
const conversation = (n: number, messages: SimMessage[], patch: Partial<SimConversation> = {}): SimConversation => ({
  id: uuid(100 + n), status: 'AI_ACTIVE', started_at: iso(0), last_message_at: null, summary: null,
  intake: null, matter: null, takeover: null, messages, ...patch,
});
const contact = (...conversations: SimConversation[]): SimContact => ({ id: uuid(1), name: 'Budi', number: '628000000101', conversations });

/** A Storage stand-in that can be made to refuse writes the way a full one does. */
function memoryStorage(options: { full?: boolean; broken?: boolean } = {}) {
  const items = new Map<string, string>();
  return {
    items,
    getItem(key: string) { if (options.broken) throw new Error('SecurityError'); return items.get(key) ?? null; },
    setItem(key: string, value: string) {
      if (options.full) { const error = new Error('quota'); error.name = 'QuotaExceededError'; throw error; }
      items.set(key, value);
    },
    removeItem(key: string) { items.delete(key); },
  };
}

describe('clearing the chats', () => {
  it('empties every conversation and clock, and keeps the contacts', () => {
    const base = addContact(emptyStore(), { id: uuid(1), name: 'Budi', number: '628000000101' });
    const store = { ...base, contacts: base.contacts.map((e) => ({ contact: contact(conversation(1, [])), offset_ms: 5000, swept_until: iso(1) })), selected: { contact_id: uuid(1), conversation_id: uuid(101) } };
    const cleared = clearChats(store);
    assert.deepEqual(cleared.contacts, [{ contact: contact(), offset_ms: 0, swept_until: null }]);
    assert.deepEqual(cleared.selected, { contact_id: uuid(1), conversation_id: null });
  });
  it('has words for a take over that closed itself', () => {
    const event = { status: null, pic_name: null, pic_email: null, conversation_id: null, by: null, reason: null };
    assert.match(eventLabel({ ...event, code: 'closed', reason: 'takeover_window' }), /take-over window/);
    assert.match(eventLabel({ ...event, code: 'unanswered_forwarded', status: 'SENT', pic_name: 'Sari' }), /would forward to Sari/);
  });
});

describe('the stored playground', () => {
  it('saves under a versioned key and reads back the same', () => {
    const storage = memoryStorage();
    const store = addContact(emptyStore(), { id: uuid(1), name: ' Budi ', number: '628000000101' });
    assert.deepEqual(saveStore(storage, store), { ok: true });
    assert.ok(storage.items.has(STORAGE_KEY));
    assert.equal(STORAGE_KEY, 'integra_playground_v1');
    const loaded = loadStore(storage);
    assert.equal(loaded.problem, null);
    assert.deepEqual(loaded.store, store);
    assert.equal(loaded.store.contacts[0]!.contact.name, 'Budi');
  });

  it('starts empty, and says so, when what is stored is unreadable or another version', () => {
    assert.match(parseStore('{not json').problem!, /could not be read/);
    assert.match(parseStore(JSON.stringify({ version: SCHEMA_VERSION + 1, contacts: [] })).problem!, /another version/);
    assert.deepEqual(parseStore(null), { store: emptyStore(), problem: null });
    // A malformed entry is dropped rather than crashing the page.
    const parsed = parseStore(JSON.stringify({ version: SCHEMA_VERSION, debounce_ms: -5, contacts: [{ contact: 'x' }], selected: null }));
    assert.equal(parsed.store.contacts.length, 0);
    assert.equal(parsed.store.debounce_ms, null);
  });

  it('survives storage that throws, and reports a full one instead of losing the change silently', () => {
    assert.match(loadStore(memoryStorage({ broken: true })).problem!, /not available/);
    assert.deepEqual(saveStore(memoryStorage({ full: true }), emptyStore()), { ok: false, reason: 'full' });
    assert.deepEqual(saveStore(null, emptyStore()), { ok: false, reason: 'unavailable' });
  });

  it('refuses to store more than the size limit', () => {
    const big = addContact(emptyStore(), { id: uuid(1), name: 'Budi', number: '628000000101' });
    big.contacts[0]!.contact.conversations = [conversation(1, [message(1, 0, { text: 'x'.repeat(MAX_STORE_BYTES) })])];
    assert.deepEqual(saveStore(memoryStorage(), big), { ok: false, reason: 'too_large' });
    assert.equal(requestTooLarge({ contact: big.contacts[0]!.contact }), true);
    assert.equal(requestTooLarge({ text: 'x'.repeat(MAX_REQUEST_BYTES - 100) }), false);
  });
});

describe('simulated contacts', () => {
  it('suggests unused placeholder numbers, never a real-looking one', () => {
    const store = addContact(emptyStore(), { id: uuid(1), name: 'A', number: suggestNumber([]) });
    assert.equal(store.contacts[0]!.contact.number, '628000000101');
    assert.equal(suggestNumber(store.contacts), '628000000102');
  });

  it('checks names and numbers as the API does, and keeps numbers unique', () => {
    const store = addContact(emptyStore(), { id: uuid(1), name: 'A', number: '628000000101' });
    assert.equal(contactProblem({ name: ' ', number: '628000000102' }, store.contacts)?.field, 'name');
    assert.equal(contactProblem({ name: 'B', number: '62abc' }, store.contacts)?.field, 'number');
    assert.match(contactProblem({ name: 'B', number: '628000000101' }, store.contacts)!.message, /already uses/);
    assert.equal(contactProblem({ name: 'A2', number: '628000000101' }, store.contacts, uuid(1)), null);
  });

  it('renames, removes and selects', () => {
    let store = addContact(emptyStore(), { id: uuid(1), name: 'A', number: '628000000101' });
    store = addContact(store, { id: uuid(2), name: 'B', number: '628000000102' });
    assert.equal(store.selected.contact_id, uuid(2));
    store = updateContact(store, uuid(1), { name: 'Anna', number: '628000000109' });
    assert.equal(store.contacts[0]!.contact.name, 'Anna');
    store = removeContact(store, uuid(2));
    assert.deepEqual(store.contacts.map((entry) => entry.contact.id), [uuid(1)]);
    assert.equal(store.selected.contact_id, uuid(1));
  });

  it('takes the server conversations but keeps the name typed in the browser', () => {
    let store = addContact(emptyStore(), { id: uuid(1), name: 'A', number: '628000000101' });
    store = updateContact(store, uuid(1), { name: 'Renamed', number: '628000000101' });
    const fromServer = { ...contact(conversation(1, [message(1, 0)])), name: 'A' };
    store = applyServerContact(store, fromServer, iso(10));
    assert.equal(store.contacts[0]!.contact.name, 'Renamed');
    assert.equal(store.contacts[0]!.contact.conversations.length, 1);
    assert.equal(store.contacts[0]!.swept_until, iso(10));
  });
});

describe('the contact clock', () => {
  it('runs with real time plus every advance', () => {
    let store = addContact(emptyStore(), { id: uuid(1), name: 'A', number: '628000000101' });
    store = advanceClock(advanceClock(store, uuid(1), 2 * 3_600_000), uuid(1), 30 * 60_000);
    assert.equal(simNow(store.contacts[0]!, T0), T0 + 2.5 * 3_600_000);
    assert.equal(offsetLabel(store.contacts[0]!.offset_ms), '+2h 30m');
    assert.equal(offsetLabel(25 * 3_600_000), '+1d 1h');
    assert.equal(offsetLabel(0), '');
  });

  it('reads a free advance and refuses nonsense', () => {
    assert.deepEqual(parseAdvance('90', 'minutes'), { ms: 90 * 60_000 });
    assert.deepEqual(parseAdvance('1,5', 'hours'), { ms: 1.5 * 3_600_000 });
    assert.ok('problem' in parseAdvance('0', 'hours'));
    assert.ok('problem' in parseAdvance('abc', 'hours'));
    assert.ok('problem' in parseAdvance('31', 'days'));
  });
});

describe('merging bubbles', () => {
  it('schedules one burst per conversation, a merge delay after its newest bubble', () => {
    const c = contact(conversation(1, [message(1, 0), message(2, 4), message(3, 9)]));
    const [burst] = pendingBursts(c, 25_000);
    assert.deepEqual(burst, { conversation_id: uuid(101), anchor_id: uuid(3), due_at: T0 + 34_000, waiting: 3 });
    // Each new bubble restarts the wait: nothing is due 25 s after the first one.
    assert.deepEqual(dueBursts(c, 25_000, T0 + 25_000), []);
    assert.equal(dueBursts(c, 25_000, T0 + 34_000).length, 1);
    assert.equal(secondsLeft(burst!, T0 + 20_000), 14);
    assert.equal(secondsLeft(burst!, T0 + 40_000), 0);
  });

  it('honours a shorter delay chosen for testing', () => {
    const c = contact(conversation(1, [message(1, 0)]));
    assert.equal(dueBursts(c, 3_000, T0 + 3_000).length, 1);
    assert.equal(dueBursts(c, 25_000, T0 + 3_000).length, 0);
  });

  it('ignores bubbles already processed, and replies', () => {
    const c = contact(
      conversation(1, [message(1, 0, { processed_in: uuid(1) }), message(2, 1, { kind: 'assistant' })]),
      conversation(2, [message(3, 50)]),
    );
    assert.deepEqual(pendingBursts(c, 25_000).map((burst) => burst.anchor_id), [uuid(3)]);
  });

  it('orders a thread by time, keeping same-moment entries in the order the server wrote them', () => {
    const c = conversation(1, [message(3, 10, { kind: 'assistant' }), message(1, 0), message(2, 10, { kind: 'event' })]);
    assert.deepEqual(sortedMessages(c).map((m) => m.id), [uuid(1), uuid(3), uuid(2)]);
  });
});

describe('times in the thread', () => {
  it('adds the date once the simulated clock has moved to another day', () => {
    // Built from local times, so the test holds in any time zone the helpers format in.
    const local = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute).toISOString();
    const c = conversation(1, [
      message(1, 0, { at: local(28, 21, 21) }),
      message(2, 0, { at: local(28, 21, 22), kind: 'assistant' }),
      message(3, 0, { at: local(29, 15, 21), kind: 'event' }),
      message(4, 0, { at: local(29, 15, 30) }),
    ], { started_at: local(28, 21, 21) });
    const stamps = threadStamps(c);
    assert.equal(stamps.get(uuid(1)), '21:21');
    assert.equal(stamps.get(uuid(2)), '21:22');
    assert.equal(stamps.get(uuid(3)), '2026-10-29 15:21');
    assert.equal(stamps.get(uuid(4)), '15:30');
    assert.equal(messageStamp(local(29, 9), null), '2026-10-29 09:00');
  });
});

describe('the quiet window', () => {
  it('ends the set hours after the later of the contact and the last message', () => {
    const matter = { category: 'SALES', routing_key: 'SALES', pic_id: null, pic_name: null, handed_over_at: iso(0) };
    const at = (last_message_at: string | null, status: SimConversation['status'] = 'CONTACT_SENT') =>
      quietUntilOf({ status, matter, last_message_at }, 24);
    assert.equal(at(null), iso(24 * 3600));
    assert.equal(at(iso(3600)), iso(25 * 3600));
    assert.equal(at(iso(3600), 'CLOSED'), null);
  });
});

describe('simulation wording', () => {
  it('always speaks of what would happen', () => {
    assert.equal(wouldLabel('SENT', 'reply').label, 'Would send');
    assert.equal(wouldLabel('SENT', 'forward').label, 'Would forward');
    assert.equal(wouldLabel('UNROUTED', 'forward').tone, 'red');
    assert.equal(SIMULATION_NOTICE, 'Simulation — nothing is sent or stored on the server');
    assert.match(eventLabel({ code: 'intake_handed_over', reason: 'idle_timeout', status: 'SENT', pic_name: 'Sales PIC', pic_email: 's@example.test', conversation_id: null, by: null }),
      /stopped replying: would forward to Sales PIC \(s@example\.test\) by email/);
    assert.match(eventLabel({ code: 'closed', reason: 'quiet_window', status: null, pic_name: null, pic_email: null, conversation_id: null, by: null }), /quiet window/);
  });
});
