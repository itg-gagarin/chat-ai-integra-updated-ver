import assert from 'node:assert/strict';
import { it } from 'node:test';
import { avatarTone } from './avatar-tone.ts';

it('gives one person one colour, spreads people over all eight, and nobody none', () => {
  assert.equal(avatarTone('Diana@X.test'), avatarTone(' diana@x.test'));
  const tones = new Set(Array.from({ length: 200 }, (_, index) => avatarTone(`62812000${index}`)));
  assert.deepEqual([...tones].sort(), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(avatarTone('  '), null);
  assert.equal(avatarTone(null), null);
});
