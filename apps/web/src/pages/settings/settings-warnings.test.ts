import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { settingsWarnings } from './settings-warnings.ts';

const desk = (routing_key: string, kind = 'general') => ({ routing_key, label: routing_key, kind, assignable: true });
const pic = (routing_key: string, patch = {}) => ({ routing_key, active: true, usable: true, email: 'a@example.test', ...patch });

describe('the warnings on top of Settings', () => {
  it('says nothing while everything is in order, or not loaded yet', () => {
    assert.deepEqual(settingsWarnings({}), []);
    assert.deepEqual(settingsWarnings({
      testing: { enabled: false, numbers: [] }, gmail: { configured: true, connected: true, last_error: null },
      alerts: { alerts_enabled: true, recipients: ['a@example.test'] }, pics: { data: [pic('SALES')], destinations: [desk('SALES'), desk('SALES_DOOR', 'product')] },
    }), []);
  });

  it('warns about the customer mailbox only while the channel is on', () => {
    const inbox = (mode: string, connected: boolean, error: string | null = null) => settingsWarnings({
      inbox: { mode, mailbox: { connected, last_error: null }, reading: { error } }, testing: { enabled: mode === 'live', numbers: [1] },
    }).map((entry) => entry.id);
    assert.deepEqual(inbox('off', false), []);
    assert.deepEqual(inbox('read_only', false), ['inbox']);
    assert.deepEqual(inbox('read_only', true, 'x'), ['inbox']);
    assert.deepEqual(inbox('live', true), ['testing', 'inbox-testing']);
  });

  it('names each problem once, with the tab that fixes it', () => {
    const found = settingsWarnings({
      testing: { enabled: true, numbers: [] }, gmail: { configured: true, connected: false, last_error: 'x' },
      alerts: { alerts_enabled: false, recipients: [] },
      pics: { data: [pic('SALES'), pic('HR', { email: null }), pic('EXIM', { usable: false })], destinations: [desk('SALES'), desk('HR'), desk('EXIM')] },
    });
    assert.deepEqual(found.map((entry) => [entry.id, entry.tab]), [['testing', 'general'], ['gmail', 'email'], ['alerts', 'email'], ['pic', 'pic'], ['numbers', 'pic']]);
    assert.match(found[0]!.text, /every incoming message is ignored/);
    assert.match(found[3]!.text, /^2 general teams have no active PIC with an email: HR, EXIM\.$/);
  });
});
