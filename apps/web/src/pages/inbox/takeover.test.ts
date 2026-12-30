import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ThreadDelivery } from '../conversation-thread.ts';
import {
  AGENT_REPLY_LABEL, DEVELOPMENT_GUARD_MESSAGE, REPLY_MAX_LENGTH, agentByline, agentReplyState, canActOnConversations, canTakeOver,
  composerKeyAction, failedReplyHandling, isDevelopmentGuardError, newClientMessageId, outsideReplyWindow, replyProblem, unsettledReplies,
  type PendingReply,
} from './takeover.ts';

const delivery = (overrides: Partial<ThreadDelivery> = {}): ThreadDelivery => ({
  id: 'd1', kind: 'AGENT_REPLY', status: 'SENT', attempted_at: '2026-10-23T04:00:00Z', last_ack_at: null,
  gateway_tracked: true, target_name: null, error: null, ...overrides,
});

describe('who may act on a conversation', () => {
  it('is every role but VIEWER', () => {
    for (const role of ['SUPER_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST']) assert.equal(canActOnConversations(role), true);
    assert.equal(canActOnConversations('VIEWER'), false);
    assert.equal(canActOnConversations(undefined), false);
  });

  it('takes over only from the statuses the API allows', () => {
    for (const status of ['AI_ACTIVE', 'INTAKE', 'HANDED_OVER', 'CONTACT_SENT']) assert.equal(canTakeOver(status), true);
    assert.equal(canTakeOver('TAKEN_OVER'), false);
    assert.equal(canTakeOver('CLOSED'), false);
    assert.equal(canTakeOver(null), false);
  });
});

describe('the composer', () => {
  it('needs some text and at most 4096 characters', () => {
    assert.equal(replyProblem('   '), 'Write a reply first.');
    assert.equal(replyProblem('  Baik pak  '), null);
    assert.equal(replyProblem('x'.repeat(REPLY_MAX_LENGTH)), null);
    assert.match(replyProblem('x'.repeat(REPLY_MAX_LENGTH + 1)) ?? '', /limited to 4,096 characters/);
  });

  it('sends on Enter, adds a line on Shift+Enter, and leaves IME composition alone', () => {
    assert.equal(composerKeyAction({ key: 'Enter', shiftKey: false }), 'send');
    assert.equal(composerKeyAction({ key: 'Enter', shiftKey: true }), 'newline');
    assert.equal(composerKeyAction({ key: 'Enter', shiftKey: false }, true), 'newline');
    assert.equal(composerKeyAction({ key: 'Enter', shiftKey: false, modifier: true }, true), 'send');
    assert.equal(composerKeyAction({ key: 'Enter', shiftKey: false, isComposing: true }), null);
    assert.equal(composerKeyAction({ key: 'a', shiftKey: false }), null);
  });

  it('warns when the customer last wrote more than 24 hours ago, or never', () => {
    const now = new Date('2026-10-23T12:00:00Z');
    assert.equal(outsideReplyWindow('2026-10-23T00:00:00Z', now), false);
    assert.equal(outsideReplyWindow('2026-10-22T12:00:00Z', now), false);
    assert.equal(outsideReplyWindow('2026-10-22T11:59:00Z', now), true);
    assert.equal(outsideReplyWindow(null, now), true);
    assert.equal(outsideReplyWindow('not a date', now), true);
  });

  it('makes a v4 uuid the API accepts, without crypto.randomUUID', () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    assert.match(newClientMessageId(), uuid);
    assert.equal(newClientMessageId((bytes) => bytes.fill(255)), 'ffffffff-ffff-4fff-bfff-ffffffffffff');
    assert.notEqual(newClientMessageId(), newClientMessageId());
  });

  it('recognises the development guard refusal', () => {
    assert.equal(isDevelopmentGuardError(DEVELOPMENT_GUARD_MESSAGE), true);
    assert.equal(isDevelopmentGuardError('Replies can only be sent from the dashboard while the conversation is taken over'), false);
    assert.equal(isDevelopmentGuardError(null), false);
  });

  it('puts the text back after a refusal and keeps the bubble for a retry otherwise', () => {
    assert.equal(failedReplyHandling(409), 'restore_text');
    assert.equal(failedReplyHandling(400), 'restore_text');
    assert.equal(failedReplyHandling(502), 'keep_for_retry');
    // No response at all: the reply may have been stored, so it is retried with the same id.
    assert.equal(failedReplyHandling(null), 'keep_for_retry');
  });
});

describe('dashboard replies in the thread', () => {
  it('reads its state from the newest AGENT_REPLY attempt', () => {
    assert.equal(agentReplyState([delivery({ status: 'PENDING' })]).state, 'sending');
    assert.equal(agentReplyState([delivery({ status: 'SENT' })]).state, 'sent');
    assert.equal(agentReplyState([delivery({ status: 'DELIVERED' })]).state, 'delivered');
    assert.equal(agentReplyState([delivery({ status: 'READ' })]).state, 'read');
    assert.equal(agentReplyState([delivery({ status: 'FAILED' })]).state, 'failed');
    assert.equal(agentReplyState([
      delivery({ id: 'a', status: 'FAILED', attempted_at: '2026-10-23T04:00:00Z' }),
      delivery({ id: 'b', status: 'SENT', attempted_at: '2026-10-23T04:01:00Z' }),
    ]).state, 'sent');
    // Stored without an attempt: interrupted, so it can be retried.
    assert.equal(agentReplyState([]).state, 'failed');
    assert.equal(agentReplyState([delivery({ kind: 'AUTO_REPLY' })]).state, 'failed');
    assert.equal(AGENT_REPLY_LABEL.sending, 'Sending…');
  });

  it('names the agent', () => {
    assert.equal(agentByline({ kind: 'agent', name: 'Sari', email: 'sari@example.test' }), 'Sari (agent)');
    assert.equal(agentByline({ kind: 'agent', name: null, email: 'sari@example.test' }), 'sari@example.test (agent)');
    assert.equal(agentByline(null), 'Admin (agent)');
    assert.equal(agentByline({ kind: 'agent', name: null, email: null, via: 'whatsapp' }), 'Staff, from WhatsApp');
    assert.equal(agentByline({ kind: 'agent', name: null, email: null, via: 'api' }), 'Sent by another system');
  });

  it('drops a pending reply once the thread holds the stored message', () => {
    const pending: PendingReply[] = [
      { client_message_id: 'c-1', text: 'one', status: 'sending', error: null },
      { client_message_id: 'c-2', text: 'two', status: 'failed', error: 'offline' },
    ];
    assert.deepEqual(unsettledReplies(pending, [{ client_message_id: 'c-1' }, { client_message_id: null }]).map((reply) => reply.client_message_id), ['c-2']);
    assert.equal(unsettledReplies(pending, []).length, 2);
  });
});
