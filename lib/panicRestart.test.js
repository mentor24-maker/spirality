'use strict';

/** Panic restarts (lib/panicRestart.js), driven with no disk, network or clock. */

const test = require('node:test');
const assert = require('node:assert/strict');

const pr = require('./panicRestart.js');

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 11, 6, 12, 0, 0).getTime();
const REAL_NAME = 'panic-full-2026-12-06-073743.0002.panic';

const report = (panicString, timestamp = '2026-12-06 07:37:43.00 -0700') =>
  `${JSON.stringify({ bug_type: '210', timestamp })}\n${JSON.stringify({ panicString })}\n`;

test('names: only panic-full reports count, oldest first, and the name carries its local time', () => {
  assert.equal(pr.isPanicName(REAL_NAME), true);
  assert.equal(pr.isPanicName('ResetCounter-2026-12-06-073745.diag'), false);
  assert.equal(pr.isPanicName('panic-full-2026-12-06-073743.0002.panic.bak'), false);
  assert.deepEqual(pr.panicNames([REAL_NAME, 'x.diag', 'panic-full-2026-12-02-200651.0002.panic']), ['panic-full-2026-12-02-200651.0002.panic', REAL_NAME]);
  assert.equal(pr.nameTimeMs(REAL_NAME), new Date(2026, 11, 6, 7, 37, 43).getTime());
  assert.equal(pr.nameTimeMs('nope'), null);
});

test('readReport: the header time and the first line of the panic string, without its panic(...) prefix', () => {
  const r = pr.readReport(report('panic(cpu 0 caller 0xfffffe0039dcae00): watchdog timeout: no checkins from watchdogd in 91 seconds (30052 total checkins)\nDebugger message: panic\n'));
  assert.equal(r.at, Date.parse('2026-12-06T07:37:43-07:00'));
  assert.equal(r.reason, 'watchdog timeout: no checkins from watchdogd in 91 seconds (30052 total checkins)');
});

test('readReport: junk gives nulls, never a throw, and a long reason is cut', () => {
  assert.deepEqual(pr.readReport(''), { at: null, reason: null });
  assert.deepEqual(pr.readReport('not json\nstill not'), { at: null, reason: null });
  const long = pr.readReport(report(`panic(cpu 1 caller 0x1): ${'x'.repeat(500)}`));
  assert.equal(long.reason.length, 200);
  // A body cut short (a report still being written) still yields its reason.
  const cut = pr.readReport('{"timestamp":"2026-12-06 07:37:43.00 -0700"}\n{"panicString" : "panic(cpu 0 caller 0x1): kernel trap\\nDebugger');
  assert.equal(cut.reason, 'kernel trap');
});

test('plan: with no stamp, a report older than 7 days is not told, one inside the week is', () => {
  const old = 'panic-full-2026-11-20-100000.0002.panic';
  const recent = 'panic-full-2026-12-02-200651.0002.panic';
  const none = pr.planPanicTells({ names: [old], last: '', now: NOW });
  assert.deepEqual(none, { tell: [], newest: old });
  const some = pr.planPanicTells({ names: [recent, old, REAL_NAME], last: '', now: NOW });
  assert.deepEqual(some.tell, [recent, REAL_NAME]);
  assert.equal(some.newest, REAL_NAME);
  assert.ok(NOW - pr.nameTimeMs(old) > 7 * DAY);
});

test('plan: with a stamp, only newer reports are told, however old; the second run tells nothing', () => {
  const older = 'panic-full-2026-12-02-200651.0002.panic';
  assert.deepEqual(pr.planPanicTells({ names: [older, REAL_NAME], last: older, now: NOW }).tell, [REAL_NAME]);
  assert.deepEqual(pr.planPanicTells({ names: [older, REAL_NAME], last: REAL_NAME, now: NOW }).tell, []);
  assert.deepEqual(pr.planPanicTells({ names: [], last: '', now: NOW }), { tell: [], newest: '' });
});

test('post and line: one ALARM line with Mountain time and reason; none and a report each get a panic: line', () => {
  const when = () => '12/6/2026, 7:37 AM MT';
  assert.equal(pr.renderPanicPost({ at: 1, reason: 'watchdog timeout', host: 'mac-mini', when }), 'ALARM: the Mini restarted after a crash at 12/6/2026, 7:37 AM MT: watchdog timeout (mac-mini)');
  assert.match(pr.renderPanicPost({ at: 1, reason: null, when }), /: the report gives no reason$/);
  const ageText = () => '4h 23m ago';
  assert.equal(pr.panicLine({ newest: null, now: NOW, when, ageText }), 'panic: none');
  assert.equal(pr.panicLine({ newest: { at: 1, reason: 'x' }, now: NOW, when, ageText }), 'panic: newest 12/6/2026, 7:37 AM MT (x), 4h 23m ago');
});
