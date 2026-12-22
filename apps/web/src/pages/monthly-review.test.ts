import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { monthName, proposalText, shareOf, skippedNote } from './monthly-review.ts';

describe('monthly review wording', () => {
  it('names a month and a share', () => {
    assert.equal(monthName('2026-11'), 'November 2026');
    assert.equal(shareOf(1, 8), '13%');
    assert.equal(shareOf(0, 0), '—');
  });

  it('says what a group proposes, and why nothing was measured', () => {
    assert.equal(proposalText({ proposal: 'new', category: null }), 'Could be a new category');
    assert.equal(proposalText({ proposal: 'existing', category: 'HR' }), 'Looks like HR');
    assert.equal(proposalText({ proposal: 'none', category: null }), 'No change proposed');
    assert.match(skippedNote('unchanged'), /changed since the last evaluation/);
    assert.match(skippedNote(null), /No evaluation/);
  });
});
