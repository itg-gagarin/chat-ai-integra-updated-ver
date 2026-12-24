import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseWindows, sameWindows } from './session-windows.ts';

describe('the conversation windows form', () => {
  it('reads whole hours, and lets only the quiet window be switched off', () => {
    assert.deepEqual(parseWindows({ quiet_hours: '0', relay_hours: ' 24 ', takeover_hours: '168', unclear_hours: '0' }), { values: { quiet_hours: 0, relay_hours: 24, takeover_hours: 168, unclear_hours: 0 }, problems: {} });
    const bad = parseWindows({ quiet_hours: '1.5', relay_hours: '0', takeover_hours: '', unclear_hours: '2' });
    assert.equal(bad.values, null);
    assert.deepEqual(Object.keys(bad.problems), ['quiet_hours', 'relay_hours', 'takeover_hours']);
    assert.match(parseWindows({ quiet_hours: '169', relay_hours: '1', takeover_hours: '1', unclear_hours: '1' }).problems.quiet_hours!, /0 to 168/);
  });
  it('knows when nothing changed', () => {
    const windows = { quiet_hours: 24, relay_hours: 24, takeover_hours: 24, unclear_hours: 2 };
    assert.equal(sameWindows(windows, { ...windows }), true);
    assert.equal(sameWindows(windows, { ...windows, takeover_hours: 12 }), false);
  });
});
