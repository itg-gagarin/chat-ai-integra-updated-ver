import { describe, expect, it } from 'vitest';
import { MONTH_PATTERN, cleanThemes, evaluationSkip, finishedMonth, monthStart, shiftMonth } from './monthly-review.logic';

describe('which month is due', () => {
  it('turns over at midnight in Jakarta, not in UTC', () => {
    expect(finishedMonth(new Date('2026-12-31T16:59:59Z'))).toBe('2026-11');
    expect(finishedMonth(new Date('2026-12-31T17:00:00Z'))).toBe('2026-12');
    expect(finishedMonth(new Date('2027-01-15T00:00:00Z'))).toBe('2026-12');
  });

  it('steps over a year', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(new Date(monthStart('2026-12')).toISOString()).toBe('2026-11-30T17:00:00.000Z');
    expect(MONTH_PATTERN.test('2026-13')).toBe(false);
  });
});

describe('what the model may propose', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const theme = (patch: object) => ({ title: 'Factory visits', why: 'They ask to visit.', proposal: 'new' as const, category: null, messages: [1, 2, 3], ...patch });
  const clean = (...themes: object[]) => cleanThemes({ themes: themes.map(theme) } as never, ids, ['SALES', 'HR', 'OTHERS']);

  it('keeps a group of three or more and maps it to its conversations', () => {
    expect(clean({})).toEqual([{ title: 'Factory visits', why: 'They ask to visit.', proposal: 'new', category: null, conversation_ids: ['a', 'b', 'c'] }]);
    expect(clean({ messages: [1, 2, 2] })).toEqual([]);
  });

  it('counts a message once and drops numbers it was never given', () => {
    expect(clean({}, { title: 'Second', messages: [3, 4, 5, 99, 0] })[1]).toBeUndefined();
    const [first, second] = clean({ messages: [1, 2, 3] }, { title: 'Second', messages: [4, 5, 6, 99] });
    expect([first!.conversation_ids, second!.conversation_ids]).toEqual([['a', 'b', 'c'], ['d', 'e', 'f']]);
  });

  it('believes "existing" only about a category the policy has, and never OTHERS', () => {
    expect(clean({ proposal: 'existing', category: 'HR' })[0]).toMatchObject({ proposal: 'existing', category: 'HR' });
    expect(clean({ proposal: 'existing', category: 'LEGAL' })[0]).toMatchObject({ proposal: 'none', category: null });
    expect(clean({ proposal: 'existing', category: 'OTHERS' })[0]).toMatchObject({ proposal: 'none', category: null });
    expect(clean({ proposal: 'new', category: 'HR' })[0]).toMatchObject({ proposal: 'new', category: null });
  });
});

describe('when the evaluation is worth its model calls', () => {
  const at = (day: number) => new Date(Date.UTC(2026, 10, day));
  const last = { policy_version: 4, created_at: at(10) };

  it('runs the first time, after a new policy and after a changed correction', () => {
    expect(evaluationSkip({ corrections: 5, policy_version: 4, last: null, last_correction_change: at(1) })).toBeNull();
    expect(evaluationSkip({ corrections: 5, policy_version: 5, last, last_correction_change: at(1) })).toBeNull();
    expect(evaluationSkip({ corrections: 5, policy_version: 4, last, last_correction_change: at(11) })).toBeNull();
  });

  it('is skipped when it could only repeat itself, or has nothing to check', () => {
    expect(evaluationSkip({ corrections: 5, policy_version: 4, last, last_correction_change: at(9) })).toBe('unchanged');
    expect(evaluationSkip({ corrections: 0, policy_version: 4, last: null, last_correction_change: null })).toBe('no_corrections');
  });
});
