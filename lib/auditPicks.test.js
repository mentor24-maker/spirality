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
  assert.deepEqual(P.recommendedSet(REPORT.replace('Recommended: 1, 3', 'Recommended: 1, 9')), null, 'an unreadable line means unknown, never the Totals');
  assert.equal(P.recommendedSet(REPORT.replace('Recommended: 1, 3', 'Recommended: 1 (2 can wait)')), null);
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
  assert.deepEqual(plan.file, [{ number: 1, title: 'First thing', waitsOn: [] }, { number: 3, title: 'Third thing', waitsOn: [1] }, { number: 4, title: 'Fourth thing', waitsOn: [] }]);
  assert.deepEqual(plan.turnedDown, [{ number: 2, title: 'Second thing' }]);
  assert.deepEqual(P.planPicks({ blocks, picked: [3] }).file[0].waitsOn, [], 'a file shared only with an unpicked finding chains nothing');
  assert.deepEqual(P.findingFiles('- **Where**: scripts/a.mjs:10 and lib/b.js'), ['scripts/a.mjs', 'lib/b.js']);
});

test('a finding ticket names its report and finding, and quotes loop lines in the copied text', () => {
  const block = A.findingBlocks(REPORT)[0];
  const body = P.findingTicketBody({ reportId: 'SP-9', reportLink: 'http://t/t/SP-9', block, waitsOnIds: ['SP-12'] });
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

test('"no 3" is not a pick of finding 3', () => {
  assert.equal(P.parseAnswer('no 3', { count: 4, recommended: [] }).ok, false);
  assert.equal(P.parseAnswer('No. 3', { count: 4, recommended: [] }).ok, false);
});

test('a long run of bad numbers is named briefly, so the ask-again card stays under its limit', () => {
  const r = P.parseAnswer('1-20', { count: 4, recommended: [] });
  assert.equal(r.ok, false);
  assert.match(r.why, /finding 5, 6, 7 and 13 more is not on the report, which holds 4/);
  const card = P.rereadCard({ level: 'standard', project: 'Demo', findings: 4, link: 'http://t.test/t/SP-50', why: r.why });
  const context = /@@CONTEXT\n(.*)\n/.exec(card)[1];
  assert.ok(context.split(/\s+/).length <= 100, `${context.split(/\s+/).length} words`);
});

test('the Total is the Total label line outside fences, not a word in the evidence', () => {
  assert.equal(P.findingTotal('### 1. x\n```\ntotal 48\n```\n- **Total**: 3'), 3);
  assert.equal(P.findingTotal('### 1. x\n```\ntotal 48\n```'), null);
  assert.equal(P.findingTotal('### 1. x\nwe saw a total of 9 failures'), null);
  assert.equal(P.findingTotal('### 1. x\n- **Total**: 6.5'), 6.5);
});

test('a finding ends at any other ### heading, such as an unnumbered one', () => {
  const blocks = A.findingBlocks(REPORT.replace('### 4. Fourth thing', '### 4. Fourth thing\n- body line').replace('## Patterns', '### Also seen\nnot part of finding 4\n\n## Patterns'));
  const four = blocks.find((b) => b.number === 4);
  assert.match(four.body, /body line/);
  assert.doesNotMatch(four.body, /Also seen|not part of finding 4/);
});

test('every earlier file-mate is listed, and an already filed finding counts as one', () => {
  const blocks = [
    { number: 1, title: 'a', body: '### 1. a\n- **Where**: x/a.js' },
    { number: 2, title: 'b', body: '### 2. b\n- **Where**: x/b.js' },
    { number: 3, title: 'c', body: '### 3. c\n- **Where**: x/a.js and x/b.js' },
    { number: 4, title: 'd', body: '### 4. d\n- **Where**: x/a.js' },
  ];
  assert.deepEqual(P.planPicks({ blocks, picked: [1, 2, 3] }).file.map((f) => f.waitsOn), [[], [], [1, 2]]);
  assert.deepEqual(P.planPicks({ blocks, picked: [4], filedNumbers: [1, 3] }).file.map((f) => f.waitsOn), [[1, 3]]);
});

test('a later reply replaces the picks section instead of leaving the old one', () => {
  const first = P.picksSection({ answer: { choice: 'numbers', numbers: [1] }, filed: [{ number: 1, title: 'a', link: 'L1' }], turnedDown: [{ number: 2, title: 'b' }] });
  const second = P.picksSection({ answer: { choice: 'numbers', numbers: [2] }, filed: [{ number: 1, title: 'a', link: 'L1' }, { number: 2, title: 'b', link: 'L2' }], turnedDown: [] });
  const once = P.withPicks('Report text\n\n## Not covered\nNothing.', first);
  const twice = P.withPicks(once, second);
  assert.ok(P.picksRecorded(twice, second));
  assert.ok(!P.picksRecorded(twice, first));
  assert.equal((twice.match(/^## Picks$/gm) || []).length, 1);
  assert.doesNotMatch(twice, /Turned down: b/);
  assert.match(twice, /## Not covered/);
  assert.deepEqual(P.picksCounts(twice), { filed: 2, turnedDown: 0 });
});

test('a Next slice: line in a finding is quoted, and a delegate reply counts', () => {
  assert.match(P.defang('Next slice: SP-9'), /^Report text: Next slice/);
  const comments = [{ author: { kind: 'machine' }, at: '2026-12-29T10:00:00Z', text: 'File the recommended findings' }, { author: { kind: 'delegate' }, at: '2026-12-29T11:00:00Z', text: 'A' }];
  assert.ok(P.readReply(comments).answer);
});

test('a Total on a shared scores line is read, and an unreadable Total never means none recommended', () => {
  assert.equal(P.findingTotal('### 1. x\n- **Urgency** 7, **Importance** 7, **Total** 7'), 7);
  assert.equal(P.findingTotal('### 1. x\n- Urgency 4 | Importance 5 | Total: 9'), 9);
  const rep = (tot) => ['### 1. A', tot[0], '### 2. B', tot[1], '### 3. C', tot[2], '## Not covered'].join('\n');
  const shared = rep(['- **Urgency** 7, **Importance** 7, **Total** 7', '- **Urgency** 6, **Importance** 6, **Total** 6', '- **Urgency** 2, **Importance** 2, **Total** 2']);
  assert.deepEqual(P.recommendedSet(shared), [1, 2]);
  const unreadable = rep(['- scores: high', '- **Total**: 6', '- **Total**: 2']);
  assert.equal(P.recommendedSet(unreadable), null);
  const r = P.parseAnswer('A', { count: 3, recommended: null });
  assert.equal(r.ok, false);
  assert.match(r.why, /letter A has nothing to file/);
  assert.equal(P.parseAnswer('B', { count: 3, recommended: null }).ok, true);
});

test('file names lose closing punctuation; n/a, and/or and dates are not files; bracket paths stay whole', () => {
  assert.deepEqual(P.findingFiles('- **Where**: scripts/a.mjs.'), ['scripts/a.mjs']);
  assert.deepEqual(P.findingFiles('- **Where**: n/a, and/or 12/29/2026'), []);
  assert.deepEqual(P.findingFiles('- **Where**: app/blog/[slug]/page.tsx:12'), ['app/blog/[slug]/page.tsx']);
  const blocks = [{ number: 1, title: 'a', body: '- **Where**: scripts/a.mjs.' }, { number: 2, title: 'b', body: '- **Where**: scripts/a.mjs' }, { number: 3, title: 'c', body: '- **Where**: n/a' }, { number: 4, title: 'd', body: '- **Where**: and/or' }];
  assert.deepEqual(P.planPicks({ blocks, picked: [1, 2, 3, 4] }).file.map((f) => f.waitsOn), [[], [1], [], []]);
});

test('"the 3 findings" and "3 findings" ask again; "findings 3" still files 3', () => {
  const o = { count: 4, recommended: [] };
  assert.equal(P.parseAnswer('the 3 findings', o).ok, false);
  assert.equal(P.parseAnswer('3 findings', o).ok, false);
  assert.deepEqual(P.parseAnswer('findings 3', o).numbers, [3]);
});

test('a word of thanks after "A" is not the reply', () => {
  const c = (id, kind, at, text) => ({ id, author: { kind }, at, text });
  const list = [c('1', 'machine', '2026-12-29T10:00:00Z', 'File the recommended findings'), c('2', 'human', '2026-12-29T11:00:00Z', 'A'), c('3', 'human', '2026-12-29T12:00:00Z', 'Thanks!')];
  assert.equal(P.readReply(list).answer.id, '2');
});

test('picking an earlier-numbered finding after a later one is filed waits on the later one', () => {
  const blocks = [
    { number: 1, title: 'a', body: '### 1. a\n- **Where**: x/a.js' },
    { number: 2, title: 'b', body: '### 2. b\n- **Where**: x/a.js' },
  ];
  assert.deepEqual(P.planPicks({ blocks, picked: [1], filedNumbers: [2] }).file.map((f) => f.waitsOn), [[2]]);
});

test('filedLines reads the ticket ids from a picks section', () => {
  const sec = P.picksSection({ answer: { choice: 'numbers', numbers: [1] }, filed: [{ number: 1, title: 'First thing', link: 'http://t/t/SP-10' }], turnedDown: [] });
  assert.deepEqual(P.filedLines(`Report\n\n${sec}\n`), [{ title: 'First thing', id: 'SP-10' }]);
  assert.deepEqual(P.filedLines('Report'), []);
});

test('only a word of thanks after the card is read as the reply, so it is asked about again', () => {
  const c = (id, kind, at, text) => ({ id, author: { kind }, at, text });
  const card = c('1', 'machine', '2026-12-29T10:00:00Z', 'File the recommended findings');
  assert.equal(P.readReply([card, c('2', 'human', '2026-12-29T11:00:00Z', 'ok')]).answer.id, '2');
  assert.equal(P.parseAnswer('ok', { count: 3, recommended: [1] }).ok, false);
  assert.equal(P.readReply([card, c('2', 'human', '2026-12-29T11:00:00Z', 'A'), c('3', 'human', '2026-12-29T12:00:00Z', 'ok')]).answer.id, '2');
  assert.equal(P.lastPersonAt([card, c('2', 'human', '2026-12-29T11:00:00Z', 'A'), c('3', 'human', '2026-12-29T12:00:00Z', 'ok')]), Date.parse('2026-12-29T12:00:00Z'));
});

test('a comment whose author kind is unknown is not a reply', () => {
  const c = (id, kind, at, text) => ({ id, author: { kind }, at, text });
  const card = c('1', 'machine', '2026-12-29T10:00:00Z', 'File the recommended findings');
  assert.equal(P.readReply([card, c('2', undefined, '2026-12-29T11:00:00Z', 'A')]).answer, null);
  assert.equal(P.readReply([card, c('2', 'delegate', '2026-12-29T11:00:00Z', 'A')]).answer.id, '2');
});

test('a "## Picks" line inside a fence or indented is not the section, and no finding is lost writing it', () => {
  const body = ['Intro', '', '### 1. One', '```', '## Picks', 'Filed: x - http://t/t/SP-1', '```', '', '### 2. Two', '  ## Picks', 'text', '### 3. Three', ''].join('\n');
  assert.equal(P.sectionOf(body), null);
  const next = P.withPicks(body, '## Picks\nAnswer: none.');
  for (const t of ['### 1. One', '### 2. Two', '### 3. Three', 'Filed: x - http://t/t/SP-1']) assert.ok(next.includes(t), t);
  assert.equal(P.sectionOf(next).text, '## Picks\nAnswer: none.');
});

test('the Total is a scores-line Total, never a word in prose', () => {
  assert.equal(P.findingTotal('### 1. x\n3 pages (total 48 lines)\n- **Total**: 3'), 3);
  assert.equal(P.findingTotal('### 1. x\n3 pages (total 48 lines)'), null);
  assert.equal(P.findingTotal('### 1. x\n- Urgency 4, Importance 4 (total 8)'), 8);
});

test('file names: markdown links keep their path, route folders stay whole', () => {
  assert.deepEqual(P.findingFiles('- **Where**: [lib/a.js](https://x.test/b/lib/a.js), app/(auth)/page.tsx, app/blog/[slug]/page.tsx.'), ['lib/a.js', 'app/(auth)/page.tsx', 'app/blog/[slug]/page.tsx']);
  assert.deepEqual(P.findingFiles('- **Where**: ([scripts/a.mjs](x))'), ['scripts/a.mjs']);
});

test('the ask-again card passes the card check for every reason, even with a long project name, and leaves A out with no recommended set', async () => {
  const { parseCard, validateCard } = await import('../scripts/lib/operatorCard.mjs');
  const whys = ['it is not a letter or a list of finding numbers', 'a number followed by the word finding could mean a count, not a finding number', 'the report names no recommended set and a Total could not be read, so letter A has nothing to file; type finding numbers', 'finding 1, 2, 3 and 400 more is not on the report, which holds 4'];
  for (const project of ['Demo', 'Alphire Spirality', 'The Very Long Named Project Of Many Words Indeed']) {
    for (const why of whys) for (const hasRecommended of [true, false]) for (const earlier of [true, false]) {
      const text = P.rereadCard({ level: 'standard', project, findings: 12, link: 'http://mac-mini.local:4180/t/SP-1234', why, earlier, hasRecommended });
      const problems = validateCard(parseCard(text));
      assert.deepEqual(problems, [], `${project} / ${why} / ${hasRecommended}: ${problems.join(' | ')}`);
      assert.equal(/^A\) /m.test(text), hasRecommended);
    }
  }
});
