import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  actionOutcome, inactiveLabel, isCorrectionStatus, notUsedReason, personName, queueSearch, queueView, reviewActions, statusTabs, statusTone,
} from './label-corrections.ts';

describe('the page follows the URL', () => {
  const view = (search: string) => queueView(new URLSearchParams(search));

  it('reads the tab, the toggle, the focused correction and the page from it, and only from it', () => {
    assert.deepEqual(view(''), { status: 'pending', includeInactive: false, focusId: null, page: 1, pageSize: 25 });
    assert.deepEqual(view('status=approved&inactive=1&page=3&size=50'), { status: 'approved', includeInactive: true, focusId: null, page: 3, pageSize: 50 });
    assert.equal(view('status=deleted').status, 'pending');
    assert.equal(view('size=7').pageSize, 25);
    assert.equal(view('id=abc').focusId, 'abc');
  });

  it('writes every tab change as its own URL, so Back and Forward land on the tabs visited', () => {
    // A stack of URLs as the browser keeps them: Pending -> Approved -> Rejected.
    const history = [new URLSearchParams('')];
    for (const status of ['approved', 'rejected']) history.push(queueSearch(history.at(-1)!, { status }));
    assert.deepEqual(history.map((entry) => view(entry.toString()).status), ['pending', 'approved', 'rejected']);
    assert.deepEqual(history.map(String), ['', 'status=approved', 'status=rejected']);
    // Back from Rejected is Approved, read from that URL alone.
    assert.equal(view(history[1]!.toString()).status, 'approved');
    assert.equal(queueSearch(history[2]!, { status: 'pending' }).toString(), '');
  });

  it('starts from page 1 on any change but the page, and leaves defaults out', () => {
    const onPage3 = new URLSearchParams('status=approved&page=3');
    assert.equal(queueSearch(onPage3, { inactive: '1' }).toString(), 'status=approved&inactive=1');
    assert.equal(queueSearch(onPage3, { page: '4' }).toString(), 'status=approved&page=4');
    assert.equal(queueSearch(onPage3, { page: '1' }).toString(), 'status=approved');
    assert.equal(queueSearch(onPage3, { size: '25' }).toString(), 'status=approved');
    assert.equal(queueSearch(new URLSearchParams('id=abc'), { id: null }).toString(), '');
  });
});

const MODEL = 'openai/text-embedding-3-small';

describe('the actions on a correction', () => {
  it('follow the API transitions', () => {
    assert.deepEqual(reviewActions({ status: 'pending', active: true }), ['approve', 'reject']);
    assert.deepEqual(reviewActions({ status: 'approved', active: true }), ['disable']);
    assert.deepEqual(reviewActions({ status: 'disabled', active: true }), ['enable']);
    assert.deepEqual(reviewActions({ status: 'rejected', active: true }), []);
  });

  it('never offer to approve or re-enable a replaced or undone correction', () => {
    assert.deepEqual(reviewActions({ status: 'pending', active: false }), ['reject']);
    assert.deepEqual(reviewActions({ status: 'disabled', active: false }), []);
    assert.deepEqual(reviewActions({ status: 'approved', active: false }), ['disable']);
  });

  it('say what the classifier does with it afterwards', () => {
    assert.match(actionOutcome('approve'), /can now show it as an example/);
    assert.match(actionOutcome('disable'), /no longer shows it/);
  });
});

describe('the status tabs', () => {
  const counts = {
    pending: { active: 2, total: 3 }, approved: { active: 1, total: 1 }, rejected: { active: 0, total: 0 }, disabled: { active: 0, total: 2 },
  };
  it('count the corrections in force, or all of them with replaced and undone shown', () => {
    assert.deepEqual(statusTabs(counts, false).map((tab) => [tab.id, tab.label, tab.count]), [
      ['pending', 'Pending', 2], ['approved', 'Approved', 1], ['rejected', 'Rejected', 0], ['disabled', 'Disabled', 0],
    ]);
    assert.deepEqual(statusTabs(counts, true).map((tab) => tab.count), [3, 1, 0, 2]);
    assert.equal(statusTabs(undefined, false)[0]!.count, undefined);
  });

  it('know the four statuses and their tones', () => {
    assert.equal(isCorrectionStatus('approved'), true);
    assert.equal(isCorrectionStatus('deleted'), false);
    assert.equal(statusTone('approved'), 'emerald');
    assert.equal(statusTone('pending'), 'amber');
  });
});

describe('a correction that is not used', () => {
  it('says why', () => {
    assert.equal(inactiveLabel('superseded'), 'Replaced by a newer correction');
    assert.equal(inactiveLabel('undone'), 'Undone');
    assert.equal(inactiveLabel(null), null);
    assert.equal(notUsedReason({ status: 'approved', active: true, usable: true, embedding_model: MODEL }, MODEL), null);
    assert.equal(notUsedReason({ status: 'pending', active: true, usable: false, embedding_model: null }, MODEL), null);
    assert.match(notUsedReason({ status: 'approved', active: true, usable: false, embedding_model: 'old-model' }, MODEL)!, /embedded with old-model/);
    assert.match(notUsedReason({ status: 'approved', active: false, usable: false, embedding_model: MODEL }, MODEL)!, /no longer in force/);
    assert.equal(personName({ name: null, email: 'sari@example.test' }), 'sari@example.test');
  });
});
