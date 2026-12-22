import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defaultPeriod, exportStatus, periodProblem, previewText } from './bulk-exports.ts';

const preview = (patch = {}) => ({ conversations: 2, messages: 1200, confidential_left_out: 0, max_conversations: 5000, max_messages: 50000, too_large: false, ...patch });

describe('bulk exports', () => {
  it('says what the filters hold, what is left out, and when it is too much', () => {
    assert.deepEqual(previewText(preview()), { ok: true, text: '2 conversations with 1,200 messages.' });
    assert.equal(previewText(preview({ confidential_left_out: 1 })).text, '2 conversations with 1,200 messages. 1 confidential conversation left out.');
    assert.deepEqual(previewText(preview({ conversations: 0, messages: 0 })), { ok: false, text: 'No conversation to export.' });
    assert.match(previewText(preview({ too_large: true })).text, /at most 5,000 conversations and 50,000 messages: choose a shorter period/);
    assert.equal(previewText(preview({ too_large: true })).ok, false);
  });

  it('checks the period and starts with this month', () => {
    assert.equal(periodProblem('2026-12-01', '2026-11-30'), 'The last day is before the first');
    assert.equal(periodProblem('', '2026-11-30'), 'Choose both days');
    assert.equal(periodProblem('2026-12-01', '2026-12-01'), null);
    assert.deepEqual(defaultPeriod(new Date(2026, 11, 5)), { from: '2026-12-01', to: '2026-12-05' });
  });

  it('shows progress while a file is made', () => {
    assert.equal(exportStatus({ status: 'running', conversations_done: 100, conversations_total: 340 }).label, '100 of 340');
    assert.equal(exportStatus({ status: 'expired', conversations_done: 1, conversations_total: 1 }).label, 'File removed');
  });
});
