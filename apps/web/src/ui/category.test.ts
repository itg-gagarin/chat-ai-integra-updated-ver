import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { categoryColor } from './category.ts';

describe('category colours', () => {
  it('gives every built-in category its own colour', () => {
    const codes = ['SALES', 'SUPPLIER', 'HR', 'JOB', 'EXIM', 'INTERNAL_AUDIT', 'FINANCE', 'USED_GOODS', 'OTHERS'];
    assert.equal(new Set(codes.map(categoryColor)).size, codes.length);
  });

  it('keeps one colour for an added category and stone for none', () => {
    assert.equal(categoryColor('LEGAL'), categoryColor('LEGAL'));
    assert.match(categoryColor('LEGAL'), /^var\(--cat-\w+\)$/);
    assert.notEqual(categoryColor('constructor'), undefined);
    assert.equal(categoryColor(null), 'var(--cat-stone)');
  });
});
