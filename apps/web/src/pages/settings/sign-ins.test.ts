import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deviceName, googleProblem, senderAddress } from './sign-ins.ts';

test('names the browser and system, not every engine it claims to be', () => {
  assert.equal(deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0'), 'Edge, Windows');
  assert.equal(deviceName('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36'), 'Chrome, Windows');
  assert.equal(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605 Version/19.0 Mobile Safari/604'), 'Safari, iPhone');
  assert.equal(deviceName(null), '—');
});

test('a refusal names the Google account that was used', () => {
  assert.match(googleProblem('not_listed', 'x@integra.test'), /x@integra\.test/);
  assert.ok(googleProblem('anything', ''));
});

test('shows an address only when it is the person\'s, not the proxy\'s', () => {
  assert.equal(senderAddress('::ffff:10.1.2.3'), '10.1.2.3');
  assert.equal(senderAddress('::ffff:127.0.0.1'), null);
  assert.equal(senderAddress('::1'), null);
  assert.equal(senderAddress(null), null);
});
