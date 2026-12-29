'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('./auditPicks.js');
const A = require('./auditReport.js');

const REPORT = [
  'Scope: level standard; project Demo; read abc1234..def5678; 2026-12-29; took 1 hour.', '',
  'Hand-run session only', 'Filed by: npm run audit', 'Findings: 4', '',
  'Recommended: 1, 3', '',
  '### 1. First thing',
  '- **Where**: scripts/a.mjs:10 and lib/b.js',
  '- **Total**: 7',
  'Waits on: SP-1',
  '```', '### 9. not a finding', '```', '',
  '### 2. Second thing', '- **Where**: docs/x.md', '- **Total**: 3', '',
  '### 3. Third thing', '- **Where**: scripts/a.mjs:44', '- **Total**: 6', '',
  '### 4. Fourth thing', '- **Where**: other/y.sh', '- **Total**: 5', '',
  '## Patterns', '### 5. not a finding either', '',
].join('\n');

test('A, B and C read as the recommended set, all and none', () => {
  const o = { count: 4, recommended: [3, 1] };
  assert.deepEqual(P.parseAnswer('A', o), { ok: true, choice: 'recommended', numbers: [1, 3] });
  assert.deepEqual(P.parseAnswer('Reply B.', o).numbers, [1, 2, 3, 4]);
  assert.deepEqual(P.parseAnswer(' (c) ', o), { ok: true, choice: 'none', numbers: [] });
  assert.equal(P.parseAnswer('Option a)', o).choice, 'recommended');
});

test('typed numbers are read, sorted and de-duplicated', () => {
  const o = { count: 5, recommended: [] };
  assert.deepEqual(P.parseAnswer('1, 3 and 5', o).numbers, [1, 3, 5]);
  assert.deepEqual(P.parseAnswer('#2 & #1, 2', o).numbers, [1, 2]);
  assert.deepEqual(P.parseAnswer('findings 2-4', o).numbers, [2, 3, 4]);
});

test('an unreadable reply says why and reads nothing', () => {
  const o = { count: 4, recommended: [] };
  assert.match(P.parseAnswer('', o).why, /empty/);
  assert.match(P.parseAnswer('file the security ones please', o).why, /not a letter/);
  assert.match(P.parseAnswer('1, 7', o).why, /finding 7 is not on the report, which holds 4/);
  assert.match(P.parseAnswer('0', o).why, /finding 0 is not on the report/);
  assert.equal(P.parseAnswer('D', o).ok, false);
  assert.equal(P.parseAnswer('4-2', o).ok, false);
});

test('the recommended set is the report line, else findings with a Total of 5 or more', () => {
  assert.deepEqual(P.recommendedSet(REPORT), [1, 3]);
  assert.deepEqual(P.recommendedSet(REPORT.replace('Recommended: 1, 3', 'Recommended: none')), []);
  assert.deepEqual(P.recommendedSet(REPORT.replace('Recommended: 1, 3', '')), [1, 3, 4]);
  assert.deepEqual(P.recommendedSet(REPORT.replace('Recommended: 1, 3', 'Recommended: 1, 9')), [1, 3, 4], 'an unreadable line falls back');
});

test('findings keep their whole section, fenced evidence included', () => {
  const blocks = A.findingBlocks(REPORT);
  assert.deepEqual(blocks.map((b) => b.number), [1, 2, 3, 4]);
  assert.match(blocks[0].body, /### 9\. not a finding/);
  assert.doesNotMatch(blocks[3].body, /Patterns/);
});

test('picked findings that name one file are chained, in number order', () => {
  const blocks = A.findingBlocks(REPORT);
  const plan = P.planPicks({ blocks, picked: [1, 3, 4] });
  assert.deepEqual(plan.file, [{ number: 1, title: 'First thing', waitsOn: null }, { number: 3, title: 'Third thing', waitsOn: 1 }, { number: 4, title: 'Fourth thing', waitsOn: null }]);
  assert.deepEqual(plan.turnedDown, [{ number: 2, title: 'Second thing' }]);
  assert.equal(P.planPicks({ blocks, picked: [3] }).file[0].waitsOn, null, 'a file shared only with an unpicked finding chains nothing');
  assert.deepEqual(P.findingFiles('- **Where**: scripts/a.mjs:10 and lib/b.js'), ['scripts/a.mjs', 'lib/b.js']);
});

test('a finding ticket names its report and finding, and quotes loop lines in the copied text', () => {
  const block = A.findingBlocks(REPORT)[0];
  const body = P.findingTicketBody({ reportId: 'SP-9', reportLink: 'http://t/t/SP-9', block, waitsOnId: 'SP-12' });
  assert.ok(P.hasFindingMarker(body, 'SP-9', 1));
  assert.ok(!P.hasFindingMarker(body, 'SP-9', 2));
  assert.ok(!P.hasFindingMarker(body, 'SP-90', 1));
  const waits = body.split('\n').filter((l) => /^waits on:/i.test(l.trim()));
  assert.deepEqual(waits, ['Waits on: SP-12'], 'only the chain line acts; the report\'s own is quoted');
  assert.match(body, /Report text: Waits on: SP-1/);
});

test('the picks section is added once and recognised when present', () => {
  const sec = P.picksSection({ answer: { choice: 'numbers', numbers: [1] }, filed: [{ number: 1, title: 'First  thing', link: 'http://t/t/SP-10' }], turnedDown: [{ number: 2, title: 'Second thing' }] });
  assert.match(sec, /^## Picks\nAnswer: findings 1\.\nFiled: First thing - http:\/\/t\/t\/SP-10\nTurned down: Second thing$/);
  const once = P.withPicks('report', sec);
  assert.equal(P.withPicks(once, sec), once);
  assert.ok(P.picksRecorded(once, sec));
  assert.ok(!P.picksRecorded('report', sec));
});

test('the reply is the newest person comment after the newest card', () => {
  const c = (id, kind, at, text) => ({ id, author: { kind }, at, text });
  const list = [c('1', 'machine', '2026-12-29T10:00:00Z', 'x File the recommended findings x'), c('2', 'human', '2026-12-29T11:00:00Z', 'A'), c('3', 'human', '2026-12-29T12:00:00Z', 'B')];
  assert.equal(P.readReply(list).answer.id, '3');
  assert.equal(P.readReply([...list, c('4', 'machine', '2026-12-29T13:00:00Z', 'File the recommended findings again')]).answer, null);
  assert.equal(P.readReply([c('2', 'human', '2026-12-29T11:00:00Z', 'A')]).card, null);
  assert.equal(P.readReply([list[0], c('5', 'machine', '2026-12-29T11:00:00Z', 'noise')]).answer, null);
});
