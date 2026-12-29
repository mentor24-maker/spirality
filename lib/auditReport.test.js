'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const A = require('./auditReport.js');

// 2026-12-29 04:50 Mountain is 11:50 UTC.
const WHEN = new Date('2026-12-29T11:50:00Z');

const finding = (n) => `### ${n}. Fix thing ${n}\nLens: Correctness\n`;
const report = (level, n, extra = {}) => A.reportDescription({
  scope: extra.scope || A.scopeLine({ level, project: 'Demo', from: 'abc1234', to: 'def4567', date: '2026-12-29', took: '40 minutes' }),
  body: ['Bottom line.', ...Array.from({ length: n }, (_, i) => finding(i + 1))].join('\n'),
  findings: extra.findings === undefined ? n : extra.findings,
});
const SCOPE = A.scopeLine({ level: 'light', project: 'D', from: 'abc1234', to: 'def4567', date: 'x', took: 'y' });
const withBody = (body, findings) => A.reportDescription({ scope: SCOPE, body, findings });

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

test('scope line always carries the commit read up to', () => {
  const first = A.scopeLine({ level: 'light', project: 'D', to: 'def4567', date: '2026-12-29', took: '1 hour' });
  assert.match(first, /read whole project up to def4567;/);
  assert.equal(A.scopeCommit(first), 'def4567');
  assert.equal(A.scopeCommit(A.scopeLine({ level: 'light', project: 'D', from: 'abc1234', to: 'def4567', date: 'x', took: 'y' })), 'def4567');
  assert.throws(() => A.scopeLine({ level: 'light', project: 'D', date: 'x', took: 'y' }), /commit read up to/);
  const bare = report('light', 1, { scope: 'Scope: level light' });
  assert.match(A.checkReport(bare, 'light').problems.join(' '), /does not name the commit/);
});

test('checkReport ignores numbered headings in fenced blocks and in later sections', () => {
  const body = report('light', 2) + '\n```\n### 1. Example in a fence\n```\n\n## Patterns\n### 1. A pattern, not a finding\n';
  const out = A.checkReport(body, 'light');
  assert.equal(out.ok, true, out.problems.join(' '));
  assert.equal(out.findings.length, 2);
});

test('readFindings reads number and title, and only the ### N. shape', () => {
  const found = A.readFindings('## Ranked\n### 1. Close the gap\n#### 2. not one\n### 2. Second one  \n### x. nope');
  assert.deepEqual(found, [{ number: 1, title: 'Close the gap' }, { number: 2, title: 'Second one' }]);
});

test('the stated count must be there and match the headings read', () => {
  const noLine = report('light', 1).replace('Findings: 1\n', '');
  assert.match(A.checkReport(noLine, 'light').problems.join(' '), /"Findings: <N>" line is missing/);
  const out = A.checkReport(report('light', 2, { findings: 3 }), 'light');
  assert.equal(out.ok, false);
  assert.match(out.problems.join(' '), /states "Findings: 3" but 2 "### N\. Title" finding headings could be read/);
  assert.throws(() => A.reportDescription({ scope: SCOPE, body: 'x' }), /needs findings/);
  assert.throws(() => A.reportDescription({ scope: SCOPE, body: 'x', findings: -1 }), /needs findings/);
});

test('findings grouped under their own ## headings fail on the count', () => {
  const out = A.checkReport(withBody('## Security\n### 1. A\nx\n## Usability\n### 2. B\nx\n### 3. C\nx\n', 3), 'light');
  assert.equal(out.ok, false);
  assert.match(out.problems.join(' '), /states "Findings: 3" but 1 /);
});

test('findings with no number fail on the count', () => {
  const out = A.checkReport(withBody('### Fix login\nx\n### Fix logout\nx\n', 2), 'light');
  assert.equal(out.ok, false);
  assert.match(out.problems.join(' '), /states "Findings: 2" but 0 "### N\. Title" finding headings/);
});

test('numbered headings of another shape are named as the likely cause when the count is off', () => {
  for (const bad of ['## 2. B', '### 1: A', '### Finding 1. A', '### **1. A**']) {
    const out = A.checkReport(withBody(`### 1. A\nx\n${bad}\nx\n### 3. C\nx\n`, 3), 'light');
    assert.equal(out.ok, false, bad);
    assert.ok(out.problems.some((p) => p.includes('likely cause') && p.includes(`"${bad}"`)), bad + ' :: ' + out.problems.join(' | '));
  }
});

test('Windows line endings read the same as plain ones', () => {
  const crlf = report('light', 2).replace(/\n/g, '\r\n');
  const out = A.checkReport(crlf, 'light');
  assert.equal(out.ok, true, out.problems.join(' '));
  assert.equal(out.findings.length, 2);
  assert.equal(A.readFindings(crlf).length, 2);
});

test('numbered report sections and a later number-led heading do not fail a good report', () => {
  const body = '## 1. Bottom line\nAll good.\n\n## 3. Findings\n### 1. A\nx\n### 2. B\nx\n\n## 4. Patterns\n### 1. Not a finding\n';
  const out = A.checkReport(withBody(body, 2), 'light');
  assert.equal(out.ok, true, out.problems.join(' '));
  const late = A.checkReport(withBody('### 1. A\nx\n## 3 findings fixed since the last audit\nx\n', 1), 'light');
  assert.equal(late.ok, true, late.problems.join(' '));
});

test('fences: an unclosed fence is a problem; inline triple backticks open nothing; a longer fence holds a shorter one', () => {
  const unclosed = A.checkReport(report('light', 1, { findings: 2 }) + '\n```\n### 2. hidden\n', 'light');
  assert.equal(unclosed.ok, false);
  assert.match(unclosed.problems.join(' '), /never closed/);
  const inline = A.checkReport(report('light', 1, { findings: 2 }) + '\n```js inline ```\n### 2. Second\nx\n', 'light');
  assert.equal(inline.ok, true, inline.problems.join(' '));
  assert.equal(inline.findings.length, 2);
  const nested = A.checkReport(report('light', 2) + '\n````\n```\n### 1. in fence\n```\n````\n', 'light');
  assert.equal(nested.ok, true, nested.problems.join(' '));
  assert.equal(nested.findings.length, 2);
  // A closing fence with text after it does not close.
  assert.equal(A.checkReport(report('light', 1) + '\n```\ncode\n``` more\n', 'light').ok, false);
});

test('an empty report is not a clean audit', () => {
  const empty = A.reportDescription({ scope: SCOPE, body: '', findings: 0 });
  const out = A.checkReport(empty, 'light');
  assert.equal(out.ok, false);
  assert.match(out.problems.join(' '), /no text under the marker lines/);
});
