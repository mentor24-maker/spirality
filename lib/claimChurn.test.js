'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CLAIM_THRESHOLD, countClaims, findChurn, renderChurnPost } = require('./claimChurn.js');

const NOW = Date.parse('2026-12-23T20:00:00Z');
const H = 3600000;
const claimsAt = (...hoursAgo) => [
  { at: String(NOW - 30 * H), to: 'queued' },
  ...hoursAgo.flatMap((h) => [{ at: String(NOW - h * H), to: 'Building' }, { at: String(NOW - h * H + 60000), to: 'queued' }]),
];
const ticket = (id, moves, status = 'queued') => ({ id, name: `Name of ${id}`, status, moves });

test('six claims inside 24 hours is one finding; five are not', () => {
  const six = findChurn([ticket('UB-36', claimsAt(1, 2, 3, 4, 5, 6))], { now: NOW });
  assert.deepEqual(six, [{ id: 'UB-36', name: 'Name of UB-36', status: 'queued', claims: 6 }]);
  assert.deepEqual(findChurn([ticket('UB-36', claimsAt(1, 2, 3, 4, 5))], { now: NOW }), []);
  assert.equal(CLAIM_THRESHOLD, 5);
});

test('six claims spread over 30 hours are not a finding: only the last 24 count', () => {
  const moves = claimsAt(1, 6, 12, 18, 25, 29);
  assert.equal(countClaims(moves, { now: NOW }), 4);
  assert.deepEqual(findChurn([ticket('SP-1', moves)], { now: NOW }), []);
});

test('only moves into Building count, in any letter case; a future move does not', () => {
  const moves = [...claimsAt(1, 2, 3, 4), { at: String(NOW - H), to: 'in review' }, { at: String(NOW + H), to: 'building' }];
  assert.equal(countClaims(moves, { now: NOW }), 4);
});

test('findings come most claims first', () => {
  const out = findChurn([ticket('A-1', claimsAt(1, 2, 3, 4, 5, 6)), ticket('B-1', claimsAt(1, 2, 3, 4, 5, 6, 7, 8))], { now: NOW });
  assert.deepEqual(out.map((f) => [f.id, f.claims]), [['B-1', 8], ['A-1', 6]]);
});

test('a ticket with no list of moves, or a non-list, throws: never counted as zero', () => {
  assert.throws(() => findChurn([{ id: 'SP-2', name: 'x', status: 'queued' }], { now: NOW }), /no status moves were given for SP-2/);
  assert.throws(() => findChurn(null, { now: NOW }), /not a list/);
});

test('the post starts ALARM:, names the ticket id, exact name, claim count, hours and status', () => {
  const text = renderChurnPost({ finding: { id: 'UB-36', name: 'Turn on the usage check', status: 'queued', claims: 6 }, node: 'mini' });
  assert.match(text, /^ALARM: /);
  assert.match(text, /UB-36 "Turn on the usage check" was claimed 6 times in 24 hours/);
  assert.match(text, /It is in queued now/);
  assert.match(text, /at most once every 6 hours/);
});
