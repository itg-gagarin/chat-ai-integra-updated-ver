import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BUILT_IN_CATEGORIES, categoryLabel, selectableCodes, type Category } from './categories.ts';

const list: Category[] = [
  ...BUILT_IN_CATEGORIES.map((category) => (category.code === 'EXIM' ? { ...category, active: false } : category)),
  { code: 'INTERNAL_AUDIT', label: 'Internal audit', active: true, status: 'draft' },
];

describe('categories', () => {
  it('names a code, and shows the code when nothing names it', () => {
    assert.equal(categoryLabel(list, 'INTERNAL_AUDIT'), 'Internal audit');
    assert.equal(categoryLabel(list, 'MARKETING'), 'MARKETING');
  });

  it('offers what is in use, a drafted category included, and leaves archived ones out', () => {
    assert.deepEqual(selectableCodes(list), ['SALES', 'HR', 'SUPPLIER', 'JOB', 'OTHERS', 'INTERNAL_AUDIT']);
  });

  it('keeps an archived or unknown choice visible, so it can be taken off', () => {
    assert.deepEqual(selectableCodes(list, ['EXIM', 'OLD'], false), ['SALES', 'HR', 'SUPPLIER', 'JOB', 'EXIM', 'INTERNAL_AUDIT', 'OLD']);
  });
});
