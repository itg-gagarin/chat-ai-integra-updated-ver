import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatClock, formatDate, formatDateTime, formatRecent } from './format.ts';

describe('date and time formatting', () => {
  const at = new Date(2026, 9, 23, 13, 5, 26);

  it('writes ISO dates and 24-hour times in local time', () => {
    assert.equal(formatClock(at), '13:05');
    assert.equal(formatDate(at), '2026-10-23');
    assert.equal(formatDateTime(at), '2026-10-23 13:05');
    assert.equal(formatDateTime(at.toISOString()), '2026-10-23 13:05');
    assert.equal(formatDateTime(at.getTime()), '2026-10-23 13:05');
    assert.equal(formatClock(new Date(2026, 0, 2, 0, 7)), '00:07');
  });

  it('shows a dash for missing or unreadable values', () => {
    for (const value of [null, undefined, '', 'not a date']) {
      assert.equal(formatClock(value), '—');
      assert.equal(formatDate(value), '—');
      assert.equal(formatDateTime(value), '—');
      assert.equal(formatRecent(value, at), '—');
    }
  });

  it('keeps only the time for today and only the date before that', () => {
    assert.equal(formatRecent(new Date(2026, 9, 23, 0, 1), at), '00:01');
    assert.equal(formatRecent(new Date(2026, 9, 22, 23, 59), at), '2026-10-22');
    assert.equal(formatRecent(new Date(2025, 11, 30, 9, 5), at), '2025-12-30');
  });
});
