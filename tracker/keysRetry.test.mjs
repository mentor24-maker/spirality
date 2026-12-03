// Asking Doppler again in the background (SP-491): bounded, logged, never thrown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY_RETRY_DELAYS_MS, retryInBackground } from './keysRetry.mjs';

const noWait = (waited) => async (ms) => { waited.push(ms); };

test('stops at the first try that succeeds, with no line for it beyond the failures before', async () => {
  const lines = []; const waited = [];
  let n = 0;
  const ok = await retryInBackground({ what: 'keys', log: (l) => lines.push(l), wait: noWait(waited), attempt: async () => { n += 1; return n === 3; } });
  assert.equal(ok, true);
  assert.equal(n, 3);
  assert.deepEqual(waited, KEY_RETRY_DELAYS_MS.slice(0, 3));
  assert.deepEqual(lines, ['keys: try 1 of 6, Doppler still could not be read.', 'keys: try 2 of 6, Doppler still could not be read.']);
});

test('gives up after the last gap, says so, and a throwing try counts as a failed one', async () => {
  const lines = [];
  let n = 0;
  const ok = await retryInBackground({ what: 'keys', log: (l) => lines.push(l), delaysMs: [1, 2], wait: noWait([]), attempt: async () => { n += 1; if (n === 1) throw new Error('boom'); return false; } });
  assert.equal(ok, false);
  assert.equal(n, 2);
  assert.deepEqual(lines, ['keys: try 1 of 2 failed (boom).', 'keys: try 2 of 2, Doppler still could not be read.', 'keys: gave up after 2 tries; it stays off until the tracker restarts.']);
});

test('the gaps add up to about a quarter hour, so a slow network at boot is covered and a missing key is not asked about forever', () => {
  const total = KEY_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
  assert.ok(total >= 10 * 60_000 && total <= 20 * 60_000, String(total));
});
