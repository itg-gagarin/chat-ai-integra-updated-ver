import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_ALERT_RECIPIENTS, alertAddressProblem, alertServerProblem, sameAddresses } from './alert-recipients.ts';

describe('alert recipients form', () => {
  it('accepts an address in any case and with spaces, as the server stores it', () => {
    assert.equal(alertAddressProblem('  Ops@Integra.TEST ', []), null);
  });

  it('refuses what the server refuses, with the same message', () => {
    assert.equal(alertAddressProblem('  ', []), 'Enter an email address');
    for (const address of ['not-an-address', 'name@', 'two words@integra.test', 'a..b@integra.test']) {
      assert.equal(alertAddressProblem(address, []), `${address} is not a valid email address`);
    }
  });

  it('refuses a duplicate, whatever its case', () => {
    assert.equal(alertAddressProblem('OPS@integra.test', ['ops@integra.test']), 'Already in the list');
  });

  it(`stops at ${MAX_ALERT_RECIPIENTS} addresses`, () => {
    const full = Array.from({ length: MAX_ALERT_RECIPIENTS }, (_, index) => `ops${index}@integra.test`);
    assert.equal(alertAddressProblem('one-more@integra.test', full), 'Add at most 20 alert addresses');
  });

  it('compares lists in order and reads a 400 into one line', () => {
    assert.equal(sameAddresses(['a@x.test'], ['a@x.test']), true);
    assert.equal(sameAddresses(['a@x.test', 'b@x.test'], ['b@x.test', 'a@x.test']), false);
    assert.equal(alertServerProblem({ issues: [{ path: 'recipients.0', message: 'nope is not a valid email address' }] }), 'nope is not a valid email address');
    assert.equal(alertServerProblem({ message: 'x' }), null);
  });
});
