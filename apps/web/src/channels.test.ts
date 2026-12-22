import assert from 'node:assert/strict';
import { it } from 'node:test';
import { channelOf } from './channels.ts';

it('reads the channel from the URL, and shows everything for anything else', () => {
  assert.equal(channelOf(new URLSearchParams('channel=email&q=x')), 'email');
  assert.equal(channelOf(new URLSearchParams('channel=whatsapp')), 'whatsapp');
  for (const query of ['', 'channel=', 'channel=sms']) assert.equal(channelOf(new URLSearchParams(query)), null);
});
