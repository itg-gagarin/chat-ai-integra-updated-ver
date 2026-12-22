import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  correctionsTab, deltaTone, estimateLines, formatDelta, formatShare, isActiveRun, noExamplesNote, policyLabel, progress, runStatusTone, type EvaluationEstimate,
} from './label-evaluation.ts';

const estimate = (patch: Partial<EvaluationEstimate> = {}): EvaluationEstimate => ({
  policy: { kind: 'live', version: 29 }, corrections_available: 12, corrections: 12, capped: false, not_evaluable: 2, evaluable: 10, modes: 1,
  classifier_calls: 10, lookup_embeddings: 10, knowledge_searches: 10, tokens: null, ...patch,
});

describe('the evaluation figures', () => {
  it('read as percentages and percentage points', () => {
    assert.equal(formatShare(0.75), '75.0%');
    assert.equal(formatShare(0.33333), '33.3%');
    assert.equal(formatShare(null), '—');
    assert.equal(formatDelta(0.0833), '+8.3 pts');
    assert.equal(formatDelta(-0.5), '−50.0 pts');
    assert.equal(formatDelta(0), 'No change');
    assert.equal(formatDelta(null), '—');
    assert.equal(deltaTone(0.1), 'emerald');
    assert.equal(deltaTone(-0.1), 'red');
    assert.equal(deltaTone(0.0001), 'neutral');
  });

  it('name the policy and the run state', () => {
    assert.equal(policyLabel({ kind: 'live', version: 29 }), 'Live policy v29');
    assert.equal(policyLabel({ kind: 'live', version: null }), 'Live policy (rule files)');
    assert.equal(policyLabel({ kind: 'draft', version: 31 }), 'Draft v31');
    assert.equal(isActiveRun('running'), true);
    assert.equal(isActiveRun('queued'), true);
    assert.equal(isActiveRun('interrupted'), false);
    assert.equal(runStatusTone('done'), 'emerald');
    assert.equal(runStatusTone('failed'), 'red');
  });

  it('show progress as items done of items to do', () => {
    assert.deepEqual(progress({ items_done: 123, items_total: 400 }), { label: '123 of 400', percent: 31 });
    assert.deepEqual(progress({ items_done: 0, items_total: 0 }), { label: '0 of 0', percent: 0 });
  });
});

describe('the confirmation before a run', () => {
  it('states the calls, and tokens only when the API could estimate them', () => {
    const lines = estimateLines(estimate());
    assert.match(lines[0]!, /10 of 12 corrections can be classified; 2 have no text/);
    assert.match(lines[1]!, /^10 classifier calls\.$/);
    assert.match(lines[2]!, /20 embedding calls: 10 example lookups and up to 10 knowledge-base searches/);
    assert.match(lines.at(-1)!, /only the call counts are shown/);
  });

  it('says when the comparison doubles the calls, when the cap applies, and the token estimate', () => {
    const lines = estimateLines(estimate({
      modes: 2, classifier_calls: 20, capped: true, corrections: 500, corrections_available: 640,
      tokens: { sample: 40, average_input: 3000, average_output: 80, input: 60000, output: 1600 },
    }));
    assert.match(lines[0]!, /Only the newest 500 of 640 approved corrections/);
    assert.ok(lines.some((line) => /20 classifier calls, half of them without examples/.test(line)));
    assert.match(lines.at(-1)!, /About 60,000 input and 1,600 output tokens, from the average of the last 40/);
  });
});

describe('the page tab', () => {
  it('is read from the URL', () => {
    assert.equal(correctionsTab(new URLSearchParams('tab=evaluation')), 'evaluation');
    assert.equal(correctionsTab(new URLSearchParams('status=approved')), 'review');
    assert.equal(correctionsTab(new URLSearchParams('tab=suggestions')), 'suggestions');
    assert.equal(correctionsTab(new URLSearchParams('tab=nope')), 'review');
  });
});

describe('a result without labelled examples', () => {
  const example = { id: 'aaaaaaaa-0000-4000-8000-00000000000a', similarity: 0.76 };
  it('says examples were switched off in the comparison mode, whatever the list holds', () => {
    assert.equal(noExamplesNote({ mode: 'without_examples', examples: [] }), 'Examples switched off for this run');
    assert.equal(noExamplesNote({ mode: 'without_examples', examples: [example] }), 'Examples switched off for this run');
  });

  it('says none was close enough only with examples on, and nothing when some were used', () => {
    assert.equal(noExamplesNote({ mode: 'with_examples', examples: [] }), 'No labelled examples were close enough');
    assert.equal(noExamplesNote({ mode: 'with_examples', examples: [example] }), null);
  });
});
