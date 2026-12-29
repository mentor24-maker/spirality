'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const A = require('./auditReport.js');

// 2026-12-29 04:50 Mountain is 11:50 UTC.
const WHEN = new Date('2026-12-29T11:50:00Z');

const finding = (n) => `### ${n}. Fix thing ${n}\nLens: Correctness\n`;
const report = (level, n, extra = {}) => A.reportDescription({
  scope: extra.scope || A.scopeLine({ level, project: 'Demo', range: 'abc123..def456', date: '2026-12-29', took: '40 minutes' }),
  body: ['Bottom line.', ...Array.from({ length: n }, (_, i) => finding(i + 1))].join('\n'),
});

test('parseLevel: standard by default, three levels, anything else refused', () => {
  assert.deepEqual(A.parseLevel(undefined), { ok: true, level: 'standard' });
  assert.deepEqual(A.parseLevel(' Deep '), { ok: true, level: 'deep' });
  const bad = A.parseLevel('heavy');
  assert.equal(bad.ok, false);
  assert.match(bad.why, /light, standard, deep/);
});

test('levels: caps and time limits match the command and live in one place', () => {
  assert.deepEqual(Object.keys(A.LEVELS), ['light', 'standard', 'deep']);
  assert.deepEqual(Object.values(A.LEVELS).map((l) => l.cap), [5, 10, 20]);
  assert.equal(A.timeLimitSeconds('light'), 3600);
  assert.equal(A.timeLimitSeconds('standard'), 4 * 3600);
  assert.equal(A.timeLimitSeconds('deep'), 6 * 3600);
});

test('reportName follows the command, in Mountain time', () => {
  assert.equal(A.reportName({ level: 'light', project: 'PressPlay', when: WHEN }), 'Read the December 2026 light audit report for PressPlay');
  // 2027-01-01 03:00 UTC is still 31 December in Denver.
  assert.match(A.reportName({ level: 'deep', project: 'X', when: new Date('2027-01-01T03:00:00Z') }), /December 2026/);
});

test('runningDescription: first line says running, level and start time; both marker lines follow', () => {
  const lines = A.runningDescription({ level: 'light', when: WHEN }).split('\n');
  assert.match(lines[0], /^AUDIT RUNNING: a light audit started 2026-12-29 at 4:50 AM MST\./);
  assert.ok(lines.includes(A.HAND_RUN_LINE));
  assert.ok(lines.includes(A.FILED_BY_LINE));
});

test('the hand-run line is the one the queue reads', () => {
  const { handRunOnly } = require('./waitsOn.js');
  assert.equal(handRunOnly(A.runningDescription({ level: 'light', when: WHEN })), true);
});

test('checkReport accepts a good report at each level, up to its cap', () => {
  for (const [level, cap] of [['light', 5], ['standard', 10], ['deep', 20]]) {
    const out = A.checkReport(report(level, cap), level);
    assert.deepEqual(out.problems, []);
    assert.equal(out.ok, true);
    assert.equal(out.findings.length, cap);
  }
});

test('checkReport accepts a report with no findings', () => {
  assert.equal(A.checkReport(report('light', 0), 'light').ok, true);
});

test('checkReport fails a report that is still the running text', () => {
  const out = A.checkReport(A.runningDescription({ level: 'light', when: WHEN }), 'light');
  assert.equal(out.ok, false);
  assert.match(out.problems[0], /still says the audit is running/);
});

test('checkReport fails a missing or wrong scope line, a missing marker, bad numbering, too many findings', () => {
  assert.match(A.checkReport('Bottom line\n### 1. A', 'light').problems.join(' '), /not a "Scope:" line/);
  assert.match(A.checkReport(report('deep', 1), 'light').problems.join(' '), /does not say level light/);
  const noMarkers = report('light', 1).replace(A.FILED_BY_LINE, '').replace(A.HAND_RUN_LINE, '');
  const out = A.checkReport(noMarkers, 'light');
  assert.ok(out.problems.some((p) => /Hand-run session only/.test(p)));
  assert.ok(out.problems.some((p) => /Filed by/.test(p)));
  const skipped = report('light', 2).replace('### 2.', '### 3.');
  assert.match(A.checkReport(skipped, 'light').problems.join(' '), /not numbered 1, 2, 3 in order/);
  assert.match(A.checkReport(report('light', 6), 'light').problems.join(' '), /6 findings is more than the light cap of 5/);
  assert.match(A.checkReport(report('light', 1), 'huge').problems.join(' '), /not a level/);
});

test('readFindings reads number and title, and only the ### N. shape', () => {
  const found = A.readFindings('## Ranked\n### 1. Close the gap\n#### 2. not one\n### 2. Second one  \n### x. nope');
  assert.deepEqual(found, [{ number: 1, title: 'Close the gap' }, { number: 2, title: 'Second one' }]);
});
