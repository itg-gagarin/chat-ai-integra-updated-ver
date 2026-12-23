import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { domainProblem, emailSetup, ignoredReason, normalizeDomain, sameForm, withLevel } from './email-channel.ts';

describe('the email channel form', () => {
  it('takes a domain as people write it, once', () => {
    assert.equal(normalizeDomain(' @Integra.Test. '), 'integra.test');
    assert.equal(domainProblem('integra.test', []), null);
    assert.match(domainProblem('sari@integra.test', []) ?? '', /Enter a domain/);
    assert.match(domainProblem('Integra.test', ['integra.test']) ?? '', /Already/);
  });
  it('drops a category that sends nothing, and compares forms whatever the order', () => {
    assert.deepEqual(withLevel({ SALES: 'reply', HR: 'forward' }, 'SALES', 'none'), { HR: 'forward' });
    const form = (categories: Record<string, 'reply' | 'forward'>) => ({ mode: 'live' as const, staff_domains: null, categories });
    assert.ok(sameForm(form({ A: 'reply', B: 'forward' }), form({ B: 'forward', A: 'reply' })));
    assert.ok(!sameForm(form({ A: 'reply' }), form({ A: 'forward' })));
  });
  it('has words for every reason the server gives', () => {
    const source = readFileSync(new URL('../../../../api/src/email/mail-verdict.ts', import.meta.url), 'utf8');
    const type = /export type IgnoreReason =([^;]+);/.exec(source)?.[1] ?? '';
    const reasons = [...type.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]!);
    assert.ok(reasons.length > 5);
    for (const reason of [...reasons, 'unreadable']) assert.notEqual(ignoredReason(reason), reason);
  });
});

describe('the steps before email goes live', () => {
  const desk = { routing_key: 'SALES', label: 'Sales', kind: 'general', assignable: true };
  const pic = { routing_key: 'SALES', active: true, usable: true, email: 'dewi@integra.test' };
  const ready = {
    channel: { mode: 'live' as const, staff_domains: null, categories: {}, staff_domains_used: ['integra.test'], staff_domains_missing: [], shared_with_sender: false,
      mailbox: { configured: true, connected: true, last_error: null } },
    sender: { connected: true, last_error: null },
    pics: { data: [pic], destinations: [desk] },
  };
  const open = (state: typeof ready) => emailSetup(state).filter((step) => !step.done).map((step) => step.id);

  it('is finished when everything is connected and live', () => assert.deepEqual(open(ready), []));

  it('starts with everything open', () => {
    assert.deepEqual(open({
      channel: { ...ready.channel, mode: 'off' as never, staff_domains_used: [], mailbox: { configured: false, connected: false, last_error: null } },
      sender: { connected: false, last_error: null }, pics: { data: [], destinations: [desk] },
    }), ['client', 'sender', 'mailbox', 'domains', 'pics', 'read', 'live']);
  });

  it('does not accept one account as both sender and mailbox, or a PIC without an email', () => {
    assert.deepEqual(open({ ...ready, channel: { ...ready.channel, shared_with_sender: true } }), ['mailbox']);
    assert.deepEqual(open({ ...ready, pics: { data: [{ ...pic, email: null as never }], destinations: [desk] } }), ['pics']);
  });
});
