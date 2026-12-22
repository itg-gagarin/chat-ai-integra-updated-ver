import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addressProblem, MAX_FORWARD_RECIPIENTS, normalizeAddress, sameRecipients, serverProblems } from './forward-recipients.ts';

const empty = { cc: [], bcc: [] };

describe('forward copies form', () => {
  it('trims and lower-cases an address before checking it', () => {
    assert.equal(normalizeAddress('  Manager@Integra.TEST '), 'manager@integra.test');
    assert.equal(addressProblem('  Manager@Integra.TEST ', 'cc', empty), null);
  });

  it('refuses what the server refuses, with the same message', () => {
    assert.equal(addressProblem('   ', 'cc', empty), 'Enter an email address');
    for (const address of ['not-an-address', 'name@', '@integra.test', 'two words@integra.test', 'name@integra', 'a..b@integra.test']) {
      assert.equal(addressProblem(address, 'cc', empty), `${address} is not a valid email address`);
    }
  });

  it('refuses a duplicate in the same list, and an address already in the other list', () => {
    const lists = { cc: ['manager@integra.test'], bcc: ['audit@integra.test'] };
    assert.equal(addressProblem('MANAGER@integra.test', 'cc', lists), 'Already in CC');
    assert.equal(addressProblem('audit@integra.test', 'cc', lists), 'Already in BCC. An address can be in CC or BCC, not both.');
    assert.equal(addressProblem('manager@integra.test', 'bcc', lists), 'Already in CC. An address can be in CC or BCC, not both.');
  });

  it(`stops a list at ${MAX_FORWARD_RECIPIENTS} addresses`, () => {
    const full = { cc: [], bcc: Array.from({ length: MAX_FORWARD_RECIPIENTS }, (_, index) => `copy${index}@integra.test`) };
    assert.equal(addressProblem('one-more@integra.test', 'bcc', full), 'Add at most 20 BCC addresses');
    assert.equal(addressProblem('one-more@integra.test', 'cc', full), null);
  });

  it('tells changed lists from unchanged ones, order included', () => {
    assert.equal(sameRecipients({ cc: ['a@x.co'], bcc: [] }, { cc: ['a@x.co'], bcc: [] }), true);
    assert.equal(sameRecipients({ cc: ['a@x.co', 'b@x.co'], bcc: [] }, { cc: ['b@x.co', 'a@x.co'], bcc: [] }), false);
    assert.equal(sameRecipients({ cc: [], bcc: [] }, { cc: [], bcc: ['a@x.co'] }), false);
  });

  it('puts each server issue on the list it names', () => {
    const body = { issues: [
      { document: 'request', path: 'cc.1', message: 'nope is not a valid email address' },
      { document: 'request', path: 'bcc', message: 'Already in CC: a@x.co. An address can be in CC or BCC, not both.' },
      { document: 'request', path: '', message: 'Expected object' },
    ] };
    assert.deepEqual(serverProblems(body), {
      cc: 'nope is not a valid email address',
      bcc: 'Already in CC: a@x.co. An address can be in CC or BCC, not both.',
      other: 'Expected object',
    });
    assert.deepEqual(serverProblems({ message: 'Forbidden' }), {});
    assert.deepEqual(serverProblems(null), {});
  });
});
