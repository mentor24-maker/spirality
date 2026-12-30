// scripts/audit_picks.mjs (SP-855): every branch with a fake door, no tracker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { run } from './audit_picks.mjs';
import { parseCard, validateCard } from './lib/operatorCard.mjs';

const require = createRequire(import.meta.url);
const P = require('../lib/auditPicks.js');

const URL_ = 'http://t.test';
const REPORT = [
  'Scope: level standard; project Demo; read abc1234..def5678; 2026-12-29; took 1 hour.', '',
  'Hand-run session only', 'Filed by: npm run audit', 'Findings: 3', '',
  'Recommended: 1, 2', '',
  '### 1. Fix the first thing', '- **Where**: scripts/a.mjs:10', '- **Total**: 7', 'SECRET-DETAIL-ONE', '',
  '### 2. Fix the second thing', '- **Where**: scripts/a.mjs:44', '- **Total**: 6', '',
  '### 3. Fix the third thing', '- **Where**: other/y.sh', '- **Total**: 2', '',
  '## Not covered', 'Nothing.', '',
].join('\n');

const getText = (o) => `id:       ${o.id}\nname:     ${o.name}\nstatus:   ${o.status}\ntags:     ${o.tags}\nurl:      x\n---\n${o.body}\n`;

/** A fake tracker door. `st` holds the world; `fail` names commands to fail. */
function world({ comments, fail = [], body = REPORT, extra = [], askHalf = false, onTask = null, onAsk = null } = {}) {
  const st = {
    askHalf,
    calls: [], tickets: new Map(), next: 100,
    report: { id: 'SP-50', name: 'Read the December 2026 standard audit report for Demo', status: 'queued', tags: 'audit-report', body },
    comments: comments || [
      { id: '1', author: { kind: 'machine' }, at: '2026-12-29T10:00:00Z', text: 'A) File the recommended findings.' },
      { id: '2', author: { kind: 'human' }, at: '2026-12-29T11:00:00Z', text: 'A' },
    ],
  };
  for (const t of extra) st.tickets.set(t.id, t);
  const door = (args, { input } = {}) => {
    st.calls.push({ args, input });
    const cmd = args[0];
    const out = (stdout = '', status = 0) => ({ status, stdout, stderr: '' });
    if (fail.includes(cmd)) return out('', 1);
    if (cmd === 'queue') return out(`${st.report.status !== 'queued' ? '' : st.report.id}\t${st.report.status}\tnone\t2026-12-29\t${st.report.name}\nSP-7\tqueued\tnone\t2026-12-29\tSomething else\n`);
    if (cmd === 'get') {
      const id = args[2];
      if (id === st.report.id) return out(getText(st.report));
      const t = st.tickets.get(id);
      return t ? out(getText(t)) : out('', 1);
    }
    if (cmd === 'comments') return out(JSON.stringify(st.comments));
    if (cmd === 'tickets') return out(JSON.stringify([{ id: 'SP-50', created: '2026-12-29T09:00:00Z', tags: ['audit-report'] }, ...[...st.tickets.values()].map((t) => ({ id: t.id, created: t.created || '2026-12-29T12:00:00Z', tags: t.tags.split(', ') }))]));
    if (cmd === 'task') {
      if (onTask) onTask(st);
      const id = `SP-${st.next++}`;
      const name = args[args.indexOf('--name') + 1];
      st.tickets.set(id, { id, name, status: args[args.indexOf('--status') + 1].toLowerCase(), tags: args[args.indexOf('--tags') + 1], body: input, created: '2026-12-29T12:00:00Z' });
      return out(`Created task ${id}\n`);
    }
    if (cmd === 'describe') { st.report.body = input; return out(); }
    if (cmd === 'ask') {
      if (onAsk) onAsk(st);
      if (st.askHalf) { st.comments.push({ id: String(st.comments.length + 10), author: { kind: 'machine' }, at: new Date(Date.parse('2026-12-29T13:00:00Z') + st.comments.length * 1000).toISOString(), text: input }); return out('', 1); }
      st.report.status = 'needs your input'; return out();
    }
    if (cmd === 'comment') { st.comments.push({ id: String(st.comments.length + 10), author: { kind: 'machine' }, at: '2026-12-29T13:00:00Z', text: input }); return out(); }
    return out('', 2);
  };
  const lines = [];
  const errs = [];
  const go = (opts = {}) => run({ door, trackerUrl: URL_, say: (l) => lines.push(l), complain: (l) => errs.push(l), ...opts });
  return { st, go, lines, errs, count: (c) => st.calls.filter((x) => x.args[0] === c).length };
}

test('answer A files the recommended findings, notes the rest, and hands back with a valid Close card', () => {
  const w = world();
  const r = w.go();
  assert.equal(r.code, 0, w.errs.join('\n'));
  const filed = [...w.st.tickets.values()];
  assert.equal(filed.length, 2);
  assert.deepEqual(filed.map((t) => t.name), ['Fix the first thing', 'Fix the second thing']);
  for (const t of filed) {
    assert.equal(t.status, 'requested');
    assert.equal(t.tags, 'audit');
    assert.ok(P.hasFindingMarker(t.body, 'SP-50', t === filed[0] ? 1 : 2));
    assert.match(t.body, new RegExp(`Audit report: ${URL_}/t/SP-50`));
  }
  assert.match(filed[0].body, /SECRET-DETAIL-ONE/);
  assert.match(filed[1].body, /^Waits on: SP-100$/m, 'two findings in one file are chained');
  assert.doesNotMatch(filed[0].body, /^Waits on:/m);
  const task = w.st.calls.find((c) => c.args[0] === 'task').args;
  assert.deepEqual(task.slice(task.indexOf('--started-by'), task.indexOf('--started-by') + 2), ['--started-by', 'agent']);
  assert.match(w.st.report.body, /^Filed: Fix the first thing - http:\/\/t\.test\/t\/SP-100$/m);
  assert.match(w.st.report.body, /^Turned down: Fix the third thing$/m);
  assert.equal(w.st.report.status, 'needs your input');
  const askCall = w.st.calls.find((c) => c.args[0] === 'ask');
  assert.ok(askCall.args.includes('--after-his-answer'));
  assert.deepEqual(validateCard(parseCard(askCall.input), 'Needs your input'), []);
  assert.match(askCall.input, /Your move: Close/);
  assert.doesNotMatch(w.lines.concat(w.errs).join('\n'), /SECRET-DETAIL-ONE|Fix the first thing/, 'logs name ids and numbers, never finding text');
});

test('typed numbers, B and C each file exactly what they name', () => {
  for (const [text, want] of [['3', ['Fix the third thing']], ['B', ['Fix the first thing', 'Fix the second thing', 'Fix the third thing']], ['C', []], ['1 and 3', ['Fix the first thing', 'Fix the third thing']]]) {
    const w = world({ comments: [{ id: '1', author: { kind: 'machine' }, at: '2026-12-29T10:00:00Z', text: 'File the recommended findings' }, { id: '2', author: { kind: 'human' }, at: '2026-12-29T11:00:00Z', text }] });
    assert.equal(w.go().code, 0, w.errs.join('\n'));
    assert.deepEqual([...w.st.tickets.values()].map((t) => t.name), want, text);
    assert.equal((w.st.report.body.match(/^Turned down: /gm) || []).length, 3 - want.length, text);
  }
});

test('running again files nothing twice, and a run that stopped halfway finishes', () => {
  const w = world();
  assert.equal(w.go().code, 0);
  // Back to the state after his answer, with the picks already filed and noted.
  w.st.report.status = 'queued';
  w.st.calls.length = 0;
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  assert.equal(w.st.tickets.size, 2, 'no duplicates');
  assert.equal(w.count('task'), 0);
  assert.equal((w.st.report.body.match(/^## Picks$/gm) || []).length, 1);

  // Halfway: finding 1 filed, nothing else.
  const h = world();
  h.st.tickets.set('SP-99', { id: 'SP-99', name: 'Fix the first thing', status: 'requested', tags: 'audit', body: P.findingTicketBody({ reportId: 'SP-50', reportLink: `${URL_}/t/SP-50`, block: { number: 1, title: 'x', body: '### 1. x' } }), created: '2026-12-29T12:00:00Z' });
  assert.equal(h.go().code, 0, h.errs.join('\n'));
  assert.equal(h.st.tickets.size, 2);
  const second = [...h.st.tickets.values()].find((t) => t.id !== 'SP-99');
  assert.match(second.body, /^Waits on: SP-99$/m, 'the chain points at the ticket an earlier pass filed');
});

test('a reply it cannot read files nothing and asks once more; after that card it waits', () => {
  const w = world({ comments: [{ id: '1', author: { kind: 'machine' }, at: '2026-12-29T10:00:00Z', text: 'File the recommended findings' }, { id: '2', author: { kind: 'human' }, at: '2026-12-29T11:00:00Z', text: 'maybe the security ones, 9' }] });
  assert.equal(w.go().code, 0);
  assert.equal(w.st.tickets.size, 0);
  assert.equal(w.count('describe'), 0);
  const ask = w.st.calls.find((c) => c.args[0] === 'ask');
  assert.deepEqual(validateCard(parseCard(ask.input), 'Needs your input'), []);
  assert.match(ask.input, /could not read your last reply/);
  // His out-of-range number is named too.
  const n = world({ comments: [{ id: '1', author: { kind: 'machine' }, at: '2026-12-29T10:00:00Z', text: 'File the recommended findings' }, { id: '2', author: { kind: 'human' }, at: '2026-12-29T11:00:00Z', text: '2, 9' }] });
  n.go();
  assert.match(n.st.calls.find((c) => c.args[0] === 'ask').input, /finding 9 is not on the report, which holds 3/);
  // The new card is posted and the ticket moved: he is asked, so nothing more happens.
  w.st.comments.push({ id: '3', author: { kind: 'machine' }, at: '2026-12-29T12:00:00Z', text: ask.input });
  w.st.report.status = 'needs your input';
  w.st.calls.length = 0;
  w.go();
  assert.equal(w.count('ask'), 0, 'the ask-again card was moved fine; not repeated');
});

test('an ask-again card posted without the move is finished next pass; the audit\'s own card is only waited on', () => {
  const w = world({ askHalf: true, comments: [{ id: '1', author: { kind: 'machine' }, at: '2026-12-29T10:00:00Z', text: 'File the recommended findings' }, { id: '2', author: { kind: 'human' }, at: '2026-12-29T11:00:00Z', text: 'the security ones' }] });
  assert.equal(w.go().code, 1);
  assert.equal(w.st.report.status, 'queued');
  assert.equal(w.count('ask'), 1);
  w.st.calls.length = 0;
  const again = w.go();
  assert.equal(w.count('ask'), 1, 'the next pass retries the move');
  assert.equal(again.code, 1);
  const ok = world({ comments: [{ id: '1', author: { kind: 'machine' }, at: '2026-12-29T10:00:00Z', text: 'File the recommended findings' }] });
  ok.go();
  assert.equal(ok.count('ask'), 0);
});

test('reports it leaves alone: no card, no reply, hand-made, unfinished, wrong tag', () => {
  const noReply = world({ comments: [{ id: '1', author: { kind: 'machine' }, at: '2026-12-29T10:00:00Z', text: 'File the recommended findings' }] });
  noReply.go(); assert.equal(noReply.count('task'), 0); assert.match(noReply.lines.join('\n'), /no reply to its card/);
  const noCard = world({ comments: [{ id: '2', author: { kind: 'human' }, at: '2026-12-29T11:00:00Z', text: 'A' }] });
  noCard.go(); assert.equal(noCard.count('task'), 0);
  const hand = world({ body: REPORT.replace('Filed by: npm run audit', '') });
  hand.go(); assert.equal(hand.count('comments'), 0); assert.match(hand.lines.join('\n'), /not filed by npm run audit/);
  const running = world({ body: `AUDIT RUNNING: a standard audit started today.\n\nHand-run session only\nFiled by: npm run audit\n` });
  running.go(); assert.equal(running.count('comments'), 0);
  const tag = world(); tag.st.report.tags = 'something'; tag.go(); assert.equal(tag.count('comments'), 0);
  const zero = world({ body: REPORT.replace(/### 1[\s\S]*?(?=## Not covered)/, '').replace('Findings: 3', 'Findings: 0').replace('Recommended: 1, 2', '') });
  zero.go(); assert.equal(zero.count('task'), 0);
  const none = world(); none.st.report.name = 'Some other ticket'; none.go(); assert.equal(none.count('get'), 0);
});

test('a report whose Close card was posted but whose move failed is finished, filing nothing twice', () => {
  const w = world();
  w.go();
  w.st.report.status = 'queued';
  w.st.comments.push({ id: '9', author: { kind: 'machine' }, at: '2026-12-29T14:00:00Z', text: 'Your picks are filed and noted on the report.' });
  w.st.calls.length = 0;
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  assert.equal(w.count('ask'), 1);
  assert.equal(w.count('task'), 0);
  assert.equal(w.count('describe'), 0);
  assert.match(w.st.calls.find((c) => c.args[0] === 'ask').input, /2 tickets were filed/);
  assert.equal(w.st.report.status, 'needs your input');
});

test('a second reply after the Close card merges into the picks, keeps filed findings out of Turned down, and closes again', () => {
  const w = world();
  w.go();
  assert.equal(w.st.tickets.size, 2);
  w.st.report.status = 'queued';
  w.st.comments.push({ id: '9', author: { kind: 'machine' }, at: '2026-12-29T14:00:00Z', text: 'Your picks are filed and noted on the report.' });
  w.st.comments.push({ id: '10', author: { kind: 'human' }, at: '2026-12-29T15:00:00Z', text: '3' });
  w.st.calls.length = 0;
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  assert.equal(w.st.tickets.size, 3, 'finding 3 filed, 1 and 2 not again');
  assert.equal((w.st.report.body.match(/^## Picks$/gm) || []).length, 1);
  assert.equal((w.st.report.body.match(/^Filed: /gm) || []).length, 3);
  assert.equal((w.st.report.body.match(/^Turned down: /gm) || []).length, 0);
  assert.equal(w.st.report.status, 'needs your input');
  assert.match(w.st.calls.find((c) => c.args[0] === 'ask').input, /3 tickets were filed/);
  const third = [...w.st.tickets.values()].find((t) => t.name === 'Fix the third thing');
  assert.doesNotMatch(third.body, /^Waits on:/m);
});

test('free text after an earlier pick asks again without claiming nothing was filed', () => {
  const w = world();
  w.go();
  w.st.report.status = 'queued';
  w.st.comments.push({ id: '9', author: { kind: 'machine' }, at: '2026-12-29T14:00:00Z', text: 'Your picks are filed and noted on the report.' });
  w.st.comments.push({ id: '10', author: { kind: 'human' }, at: '2026-12-29T15:00:00Z', text: 'what about the rest' });
  w.st.calls.length = 0;
  w.go();
  const ask = w.st.calls.find((c) => c.args[0] === 'ask').input;
  assert.match(ask, /Nothing new has been filed from that reply/);
  assert.doesNotMatch(ask, /nothing was turned down/);
});

test('a reply from a delegate sign-in is read like a human one', () => {
  const w = world({ comments: [{ id: '1', author: { kind: 'machine' }, at: '2026-12-29T10:00:00Z', text: 'File the recommended findings' }, { id: '2', author: { kind: 'delegate' }, at: '2026-12-29T11:00:00Z', text: 'C' }] });
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  assert.equal(w.count('ask'), 1);
});

test('an answered report that no longer passes the report check is said so on the ticket and fails the pass', () => {
  const w = world({ body: REPORT.replace('Findings: 3', 'Findings: 7') });
  assert.equal(w.go().code, 1);
  assert.match(w.errs.join('\n'), /no longer passes the report check/);
  assert.equal(w.st.comments.filter((c) => /no longer passes the report check/.test(c.text)).length, 1);
  assert.equal(w.count('task'), 0);
});

test('a finding that shares files with two earlier picks waits on both', () => {
  const body = REPORT.replace('- **Where**: other/y.sh', '- **Where**: scripts/a.mjs and other/y.sh').replace('Recommended: 1, 2', 'Recommended: 1, 2, 3');
  const w = world({ body });
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  const third = [...w.st.tickets.values()].find((t) => t.name === 'Fix the third thing');
  assert.match(third.body, /^Waits on: SP-100, SP-101$/m);
});

test('a failed read or write says so on the report, once, and returns 1 without handing back', () => {
  for (const cmd of ['queue', 'comments', 'describe', 'ask']) {
    const w = world({ fail: [cmd] });
    const r = w.go();
    assert.equal(r.code, 1, cmd);
    assert.match(w.errs.join('\n'), /FAILED/, cmd);
    if (cmd !== 'queue') assert.notEqual(w.st.report.status, 'needs your input');
  }
  const w = world({ fail: ['describe'] });
  w.go();
  const notes = w.st.comments.filter((c) => /Audit picks FAILED/.test(c.text));
  assert.equal(notes.length, 1);
  assert.doesNotMatch(notes[0].text, /SECRET-DETAIL-ONE|Fix the first thing/);
  w.go();
  assert.equal(w.st.comments.filter((c) => /Audit picks FAILED/.test(c.text)).length, 1, 'the same failure is not noted every pass');
  const t = world({ fail: ['task'] });
  assert.equal(t.go().code, 1);
  assert.equal(t.count('describe'), 0);
  assert.equal(t.count('ask'), 0);
});

test('a dry run writes nothing', () => {
  const w = world();
  assert.equal(w.go({ dryRun: true }).code, 0);
  for (const c of ['task', 'describe', 'ask', 'comment']) assert.equal(w.count(c), 0, c);
  assert.match(w.lines.join('\n'), /2 to file \(findings 1, 2\), 1 turned down/);
});

test('nothing queued prints one line', () => {
  const w = world();
  w.st.report.name = 'Not a report';
  assert.equal(w.go().code, 0);
  assert.equal(w.count('get'), 0);
});

const CARD = { id: '1', author: { kind: 'machine' }, at: '2026-12-29T10:00:00Z', text: 'File the recommended findings' };
const reply = (text, id = '2', at = '2026-12-29T11:00:00Z') => ({ id, author: { kind: 'human' }, at, text });

test('A on a report with no Recommended line and Totals on one scores line files the findings scoring 5 or more', () => {
  const scores = (n) => `- **Urgency** ${n}, **Importance** ${n}, **Total** ${n}`;
  const body = REPORT.replace('Recommended: 1, 2\n\n', '').replace('- **Total**: 7', scores(7)).replace('- **Total**: 6', scores(6)).replace('- **Total**: 2', scores(2));
  const w = world({ body, comments: [CARD, reply('A')] });
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  assert.deepEqual([...w.st.tickets.values()].map((t) => t.name), ['Fix the first thing', 'Fix the second thing']);
});

test('A when no Total can be read and no Recommended line files nothing, turns nothing down and asks for numbers', () => {
  const body = REPORT.replace('Recommended: 1, 2\n\n', '').replace('- **Total**: 7', '- scores: high');
  const w = world({ body, comments: [CARD, reply('A')] });
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  assert.equal(w.st.tickets.size, 0);
  assert.equal(w.count('describe'), 0);
  assert.match(w.st.calls.find((c) => c.args[0] === 'ask').input, /letter A has nothing to file/);
});

test('a hand-back whose move keeps failing posts at most two cards and one note per failure', () => {
  const w = world({ askHalf: true });
  const soon = () => Date.parse('2026-12-29T13:10:00Z');
  for (let i = 0; i < 5; i++) w.go({ now: soon });
  assert.equal(w.st.comments.filter((c) => c.text.includes(P.CLOSE_MARK)).length, 2, 'the card is posted once more, never a third time within the hour');
  const notes = w.st.comments.filter((c) => /Audit picks FAILED/.test(c.text)).map((c) => c.text);
  assert.equal(new Set(notes).size, notes.length, 'no failure note twice, even when it is not the newest comment');
  assert.equal(w.st.tickets.size, 2);
});

test('a reply written while the step runs is left for the next pass, not buried under the Close card', () => {
  let injected = false;
  const w = world({ onTask: (st) => { if (!injected) { injected = true; st.comments.push(reply('3', '9', '2026-12-29T12:30:00Z')); } } });
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  assert.equal(w.count('ask'), 0, 'no Close card over his newer reply');
  assert.match(w.lines.join('\n'), /a newer reply \(comment 9\) arrived/);
  w.st.calls.length = 0;
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  assert.equal(w.st.tickets.size, 3, 'the next pass acts on the new reply');
  assert.equal(w.count('ask'), 1);
});

test('a filed finding whose ticket lost its audit tag is still trusted from the report, never filed twice or turned down', () => {
  const w = world();
  w.go();
  for (const t of w.st.tickets.values()) t.tags = 'moved';
  w.st.report.status = 'queued';
  w.st.comments.push({ id: '9', author: { kind: 'machine' }, at: '2026-12-29T14:00:00Z', text: 'Your picks are filed and noted on the report.' });
  w.st.comments.push(reply('3', '10', '2026-12-29T15:00:00Z'));
  w.st.calls.length = 0;
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  assert.equal(w.st.tickets.size, 3, 'only finding 3 was filed');
  assert.equal((w.st.report.body.match(/^Filed: /gm) || []).length, 3);
  assert.equal((w.st.report.body.match(/^Turned down: /gm) || []).length, 0);
});

test('a ticket noted as filed that cannot be read files nothing and says so', () => {
  const w = world();
  w.go();
  w.st.tickets.delete('SP-100');
  w.st.report.status = 'queued';
  w.st.comments.push({ id: '9', author: { kind: 'machine' }, at: '2026-12-29T14:00:00Z', text: 'Your picks are filed and noted on the report.' });
  w.st.comments.push(reply('3', '10', '2026-12-29T15:00:00Z'));
  w.st.calls.length = 0;
  assert.equal(w.go().code, 1);
  assert.equal(w.count('task'), 0);
});

test('"A" then "thanks" is still the answer A', () => {
  const w = world({ comments: [CARD, reply('A'), reply('Thanks!', '3', '2026-12-29T12:00:00Z')] });
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  assert.equal(w.st.tickets.size, 2);
});

test('two failed moves do not strand the report: an hour later one more card is tried and the move finishes', () => {
  const w = world({ askHalf: true });
  const soon = () => Date.parse('2026-12-29T13:10:00Z');
  for (let i = 0; i < 4; i++) w.go({ now: soon });
  assert.equal(w.st.report.status, 'queued');
  w.st.askHalf = false;
  assert.equal(w.go({ now: soon }).code, 1, 'still held within the hour');
  assert.equal(w.st.report.status, 'queued');
  assert.equal(w.go({ now: () => Date.parse('2026-12-29T15:00:00Z') }).code, 0, w.errs.join('\n'));
  assert.equal(w.st.report.status, 'needs your input');
  assert.equal(w.st.tickets.size, 2, 'nothing filed twice');
});

test('"thanks" after the Close card finishes the hand-back again, however many times, and files nothing', () => {
  const w = world();
  w.go();
  assert.equal(w.st.report.status, 'needs your input');
  for (let i = 0; i < 3; i++) {
    w.st.report.status = 'queued';
    w.st.comments.push(reply('thanks', String(50 + i), `2026-12-29T1${5 + i}:00:00Z`));
    assert.equal(w.go({ now: () => Date.parse('2026-12-30T00:00:00Z') }).code, 0, w.errs.join('\n'));
    assert.equal(w.st.report.status, 'needs your input', `round ${i}`);
  }
  assert.equal(w.st.tickets.size, 2);
});

test('"ok" as the only reply to the findings card is asked about again, not stranded', () => {
  const w = world({ comments: [CARD, reply('ok')] });
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  assert.equal(w.st.tickets.size, 0);
  assert.equal(w.st.report.status, 'needs your input');
  assert.match(w.st.calls.find((c) => c.args[0] === 'ask').input, /could not read your last reply/);
});

test('a Recommended line that cannot be read makes A ask for numbers, filing nothing', () => {
  const w = world({ body: REPORT.replace('Recommended: 1, 2', 'Recommended: 1 (2 can wait)'), comments: [CARD, reply('A')] });
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  assert.equal(w.st.tickets.size, 0);
  assert.equal(w.count('describe'), 0);
  const asked = w.st.calls.find((c) => c.args[0] === 'ask').input;
  assert.doesNotMatch(asked, /^A\) /m, 'option A is not offered when it cannot work');
  assert.equal(validateCard(parseCard(asked)).length, 0);
});

test('a reply that lands between the last check and the Close card is said on the report, not lost', () => {
  const w = world({ onAsk: (st) => st.comments.push(reply('3', '77', '2026-12-29T12:45:00Z')) });
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  const notes = w.st.comments.filter((c) => c.author.kind === 'machine' && /comment 77/.test(c.text));
  assert.equal(notes.length, 1);
  assert.match(w.lines.join('\n'), /comment 77\) was written while this pass ran/);
});

test('a comment from an unknown author kind is not a reply', () => {
  const w = world({ comments: [CARD, { id: '2', author: { kind: undefined }, at: '2026-12-29T11:00:00Z', text: 'A' }] });
  assert.equal(w.go().code, 0, w.errs.join('\n'));
  assert.equal(w.st.tickets.size, 0);
  assert.match(w.lines.join('\n'), /no reply to its card/);
});
