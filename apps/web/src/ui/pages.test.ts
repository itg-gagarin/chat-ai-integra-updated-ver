import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pageWindow } from './pages.ts';

describe('pageWindow', () => {
  it('lists every page while they fit', () => assert.deepEqual(pageWindow(2, 3), [1, 2, 3]));
  it('has one page for an empty list', () => assert.deepEqual(pageWindow(1, 1), [1]));
  it('centres on the current page', () => assert.deepEqual(pageWindow(6, 20), [4, 5, 6, 7, 8]));
  it('stays inside both ends', () => {
    assert.deepEqual(pageWindow(1, 20), [1, 2, 3, 4, 5]);
    assert.deepEqual(pageWindow(20, 20), [16, 17, 18, 19, 20]);
  });
});
