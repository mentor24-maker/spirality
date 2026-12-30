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
const SCOPE = A.scopeLine({ level: 'light', project: 'D', from: 'abc1234', to: 'def4567', date: '2026-12-29', took: 'y' });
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

// ---- SP-862: running, failed and finished reports; the prompt and the cards ----

test('a report that is running or failed is unfinished; a finished one is not', () => {
  const running = A.runningDescription({ level: 'standard', when: WHEN });
  assert.equal(A.isUnfinished(running), true);
  assert.equal(A.isRunning(running), true);
  const failed = A.failedDescription({ level: 'deep', reason: 'it was stopped', startedText: '2026-12-29 at 4:50 AM MST', took: '6 hours' });
  assert.equal(A.isUnfinished(failed), true);
  assert.equal(A.isRunning(failed), false);
  assert.match(failed, /^AUDIT FAILED: the deep audit started 2026-12-29 at 4:50 AM MST did not finish: it was stopped\. It ran for 6 hours\./);
  assert.match(failed, /Hand-run session only/);
  assert.equal(A.isUnfinished(report('light', 1)), false);
});

test('the level named in a running report gives its time limit', () => {
  assert.equal(A.runningLevel(A.runningDescription({ level: 'deep', when: WHEN })), 'deep');
  assert.equal(A.runningLimitMs(A.runningDescription({ level: 'standard', when: WHEN })), 4 * 3600000);
  assert.equal(A.runningLimitMs('Scope: level deep'), null);
});

test('tookText says how long in words', () => {
  assert.equal(A.tookText(20), 'under a minute');
  assert.equal(A.tookText(40 * 60), '40 minutes');
  assert.equal(A.tookText(3600), '1 hour');
  assert.equal(A.tookText(2 * 3600 + 5 * 60), '2 hours 5 minutes');
});

test('withTook puts the real length on the scope line and the report still passes the check', () => {
  const r = A.withTook(report('standard', 2), '2 hours 5 minutes');
  assert.match(r.split('\n')[0], /; took 2 hours 5 minutes\.$/);
  assert.equal(A.checkReport(r, 'standard').ok, true);
  assert.equal(A.withTook('no scope here', 'x'), 'no scope here');
});

test('the prompt names the ticket and limits, points at the command file and does not repeat its steps', () => {
  const p = A.auditPrompt({ commandFile: '/rel/commands/audit/SKILL.md', folder: '/p/demo', slug: 'demo', level: 'deep', ticket: 'DM-7', tmp: '/tmp/x' });
  for (const want of ['/rel/commands/audit/SKILL.md', '/p/demo', 'level deep', 'DM-7', 'up to 20 findings', '6 hours', '/tmp/x', 'No Edit tool'.toLowerCase()]) {
    assert.ok(p.toLowerCase().includes(want.toLowerCase()), `prompt lacks ${want}`);
  }
  assert.doesNotMatch(p, /tool sweep|lenses|step 6/i, 'the command\'s steps live only in its own file');
});

test('a changes-only prompt says to read only the changes, and falls back to the last 30 days; the plain prompt does not', () => {
  const base = { commandFile: '/rel/commands/audit/SKILL.md', folder: '/p/demo', slug: 'demo', level: 'standard', ticket: 'DM-7', tmp: '/tmp/x' };
  const on = A.auditPrompt({ ...base, changesOnly: true });
  assert.match(on, /Read ONLY what changed since the last audit/);
  assert.match(on, new RegExp(`last ${A.CHANGES_ONLY_DAYS} days`));
  assert.equal(A.CHANGES_ONLY_DAYS, 30);
  // The scope line keeps its fixed format, so the limit is said under Not covered only.
  assert.match(on, /under Not covered, and nowhere else/);
  assert.doesNotMatch(on, /on the scope line and under/);
  assert.doesNotMatch(A.auditPrompt(base), /Read ONLY what changed/);
});

test('the report card offers the three choices, recommends one, and a card for no findings is a Close card', () => {
  const c = A.reportCard({ level: 'standard', project: 'Demo', findings: 4, link: 'http://t/t/DM-7' });
  assert.match(c, /A\) \*\*File the recommended findings\.\*\*.*\(Recommended\) ④/);
  assert.match(c, /B\) \*\*File all 4 findings\.\*\*/);
  assert.match(c, /C\) \*\*File none of them\.\*\*/);
  assert.match(c, /Your move: Reply A, B or C\.\n$/);
  assert.match(A.reportCard({ level: 'light', project: 'Demo', findings: 0, link: 'http://t/t/DM-7' }), /Your move: Close/);
  assert.match(A.failureCard({ level: 'light', project: 'Demo', reason: 'x', link: 'http://t/t/DM-7' }), /Your move: Close/);
});

test('checkReport refuses a scope line whose date is not YYYY-MM-DD (SP-851)', () => {
  const good = report('light', 0);
  const bad = good.replace(/; \d{4}-\d{2}-\d{2};/, '; December 28, 2026;');
  assert.notEqual(bad, good);
  const out = A.checkReport(bad, 'light');
  assert.equal(out.ok, false);
  assert.match(out.problems.join(' '), /YYYY-MM-DD/);
  assert.equal(A.hasCardTag(['x', 'Audit-Card']), true);
  assert.equal(A.hasCardTag([{ name: 'audit-card' }]), true);
  assert.equal(A.hasCardTag(['audit-report']), false);
});

// SP-851: the check runs before the "took" part is added, so a date at the end of the scope line passes.
test('checkReport accepts a scope line whose date is last, before "took" is added', () => {
  const scope = 'Scope: level standard; project X; read abc1234..def5678; 2026-12-28.';
  assert.deepEqual(A.checkReport(report('standard', 1, { scope }), 'standard').problems, []);
  const noDate = 'Scope: level standard; project X; read abc1234..def5678.';
  assert.equal(A.checkReport(report('standard', 1, { scope: noDate }), 'standard').ok, false);
});
