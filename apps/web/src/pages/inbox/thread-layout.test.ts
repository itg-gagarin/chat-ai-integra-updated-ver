import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dayLabel, placeMessages } from './thread-layout.ts';

const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
const NOW = new Date(2026, 11, 23, 12);

describe('dayLabel', () => {
  it('names today and yesterday, and dates the rest', () => {
    assert.equal(dayLabel(at(23, 1), NOW), 'Today');
    assert.equal(dayLabel(at(22, 23), NOW), 'Yesterday');
    assert.equal(dayLabel(at(21, 23), NOW), '2026-12-21');
  });
  it('crosses a month', () => assert.equal(dayLabel(new Date(2026, 10, 30, 9).toISOString(), new Date(2026, 11, 1, 9)), 'Yesterday'));
});

describe('placeMessages', () => {
  const places = placeMessages([
    { id: 'a', at: at(22, 9), sender: 'customer' }, { id: 'b', at: at(22, 10), sender: 'customer' },
    { id: 'c', at: at(22, 11), sender: 'assistant' }, { id: 'd', at: at(23, 8), sender: 'assistant' },
  ], NOW);
  it('names a run of messages once', () => assert.deepEqual([places.get('a')!.first, places.get('b')!.first, places.get('c')!.first], [true, false, true]));
  it('starts over on a new day', () => assert.deepEqual(places.get('d'), { day: 'Today', first: true }));
  it('draws one line a day', () => assert.deepEqual([...places.values()].map((place) => place.day), ['Yesterday', null, null, 'Today']));
});
