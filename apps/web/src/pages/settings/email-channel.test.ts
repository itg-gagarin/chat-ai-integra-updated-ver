import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { domainProblem, ignoredReason, normalizeDomain, sameForm, withLevel } from './email-channel.ts';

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
