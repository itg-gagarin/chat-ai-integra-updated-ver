import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ThreadMessage } from '../conversation-thread.ts';
import { ago, awaitingAnswer, foldedMails, mailBody, mailFiles, mailSnippet, openMails, recipientsLine } from './mail.ts';

const content = { type: 'text', text: 'x', mime_type: null, has_media: false };
const mail = (id: string, who: 'customer' | 'ai' | 'agent') => ({
  id, content, direction: who === 'customer' ? 'INBOUND' : 'OUTBOUND', role: who === 'customer' ? 'USER' : 'ASSISTANT',
  author: who === 'agent' ? { kind: 'agent', name: 'Sari', email: null } : null,
} as unknown as ThreadMessage);
const last = (text: string, patch = {}) => ({ direction: 'INBOUND', role: 'USER', type: 'text', text, has_media: false, ...patch });

describe('an email conversation in the inbox', () => {
  it('shows the subject once, as the title', () => {
    assert.equal(mailBody('Subject: Doors\n\nWe need 200 doors.'), 'We need 200 doors.');
    assert.equal(mailBody('We need 200 doors.\nSubject: to approval'), 'We need 200 doors.\nSubject: to approval');
    const row = (text: string, patch = {}) => ({ last_message: last(text, patch), mail: { subject: 'Doors', count: 1, files: [] } });
    assert.equal(mailSnippet(row('Subject: Doors We need 200')), 'We need 200');
    assert.equal(mailSnippet(row('Thank you.', { role: 'ASSISTANT', direction: 'OUTBOUND' })), 'AI: Thank you.');
    assert.equal(mailSnippet(row('Noted.', { role: 'ASSISTANT', direction: 'OUTBOUND', agent: true })), 'Agent: Noted.');
  });
  it('marks a thread the customer wrote in last, until it closes', () => {
    assert.ok(awaitingAnswer({ status: 'HANDED_OVER', last_message: last('Any news?') }));
    assert.ok(!awaitingAnswer({ status: 'CLOSED', last_message: last('Any news?') }));
    assert.ok(!awaitingAnswer({ status: 'INTAKE', last_message: last('Hi', { direction: 'OUTBOUND' }) }));
  });
  it('opens the newest mail and what the customer wrote since the last answer', () => {
    const open = (...list: ThreadMessage[]) => [...openMails(list)].sort();
    assert.deepEqual(open(mail('1', 'customer'), mail('2', 'ai'), mail('3', 'customer'), mail('4', 'customer')), ['3', '4']);
    assert.deepEqual(open(mail('1', 'customer'), mail('2', 'agent')), ['2']);
    assert.deepEqual(open(), []);
  });
  it('folds a long thread between its first mail and the last closed one', () => {
    const ids = ['1', '2', '3', '4', '5', '6', '7'];
    assert.deepEqual(foldedMails(ids, new Set(['7'])), ['2', '3', '4', '5']);
    assert.deepEqual(foldedMails(ids, new Set(['4', '7'])), []);
    assert.deepEqual(foldedMails(['1', '2', '3', '4'], new Set(['4'])), []);
    assert.deepEqual(foldedMails(['1'], new Set(['1'])), []);
  });
  it('says how long ago a mail came for a week', () => {
    const now = new Date('2026-12-10T10:00:00Z');
    assert.equal(ago('2026-12-10T09:59:30Z', now), 'just now');
    assert.equal(ago('2026-12-10T07:00:00Z', now), '3 hours ago');
    assert.equal(ago('2026-12-08T10:00:00Z', now), '2 days ago');
    assert.equal(ago('2026-12-01T10:00:00Z', now), '');
    assert.equal(ago(null, now), '');
  });
  it('names who else reads the mail, and its files', () => {
    assert.equal(recipientsLine(['a@x.test'], ['b@x.test']), 'to a@x.test, b@x.test');
    assert.equal(recipientsLine(['a@x.test'], ['b@x.test', 'c@x.test', 'd@x.test']), 'to a@x.test, b@x.test, c@x.test and 1 more');
    assert.equal(recipientsLine([]), '');
    assert.deepEqual(mailFiles({ content: { ...content, filename: 'spec.pdf' } }), ['spec.pdf']);
    assert.deepEqual(mailFiles({ content: { ...content, filename: 'a.pdf', files: ['a.pdf', 'b.jpg'] } }), ['a.pdf', 'b.jpg']);
  });
});
