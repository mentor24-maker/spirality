'use strict';
// The rulebook catch-up decisions (SP-870). Every value here is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const rt = require('./rulebookTickets.js');

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

test('isDue: due with no mark, not within the hour, due after it', () => {
  const now = new Date('2026-12-30T20:00:00Z');
  assert.equal(rt.isDue({ now, lastDoneAt: null }), true);
  assert.equal(rt.isDue({ now, lastDoneAt: 'garbage' }), true);
  assert.equal(rt.isDue({ now, lastDoneAt: '2026-12-30T19:30:00Z' }), false);
  assert.equal(rt.isDue({ now, lastDoneAt: '2026-12-30T19:00:00Z' }), true);
});

test('parseTokens: reads values with the group of the nearest GROUP mark, and drops odd names', () => {
  const css = ':root {\n  /* GROUP: shared. Sizes. */\n  --a: 1px;\n  /* GROUP: look. Colours. */\n  --b: #fff; /* note */\n  --c d: 2;\n  --multi: calc(1px +\n    2px);\n}\n';
  assert.deepEqual(rt.parseTokens(css), [
    { group: 'shared', name: '--a', value: '1px' },
    { group: 'look', name: '--b', value: '#fff' },
    { group: 'look', name: '--multi', value: 'calc(1px + 2px)' },
  ]);
  assert.deepEqual(rt.parseTokens('no root here'), []);
});

test('diffTokens: added, changed and removed, in name order', () => {
  const d = rt.diffTokens(
    [{ group: 'shared', name: '--a', value: '1' }, { group: 'look', name: '--b', value: '2' }, { group: 'look', name: '--c', value: '3' }],
    [{ group: 'shared', name: '--a', value: '9' }, { group: 'look', name: '--b', value: '2' }, { group: 'look', name: '--d', value: '4' }],
  );
  assert.deepEqual(d.changed, [{ group: 'shared', name: '--a', from: '1', to: '9' }]);
  assert.deepEqual(d.added.map((t) => t.name), ['--d']);
  assert.deepEqual(d.removed.map((t) => t.name), ['--c']);
  assert.equal(rt.noTokenChange(rt.diffTokens([], [])), true);
});

test('coveredCommit: the last commit line of its own', () => {
  assert.equal(rt.coveredCommit(`x\nRulebook commit: ${A}\nmore\nRulebook commit: ${B}\n`), B);
  assert.equal(rt.coveredCommit(`quoted Rulebook commit: ${A}`), null);
  assert.equal(rt.coveredCommit('nothing'), null);
});

test('plan: the table', () => {
  const t = (over) => ({ id: 'SP-5', status: 'queued', outcome: null, covered: A, changedSince: false, ...over });
  const p = (over) => rt.plan({ recorded: A, own: false, newest: B, behind: true, tickets: [], ...over });
  assert.equal(p({ own: true }).action, 'skip');
  assert.equal(p({ recorded: 'none' }).action, 'skip');
  assert.equal(p({ behind: false }).action, 'uptodate');
  assert.deepEqual(p({}), { action: 'file', kind: 'behind' });
  assert.deepEqual(p({ recorded: null }), { action: 'file', kind: 'no-version' });
  assert.equal(p({ tickets: [t({ changedSince: true })] }).action, 'comment');
  assert.equal(p({ tickets: [t({ covered: B })] }).action, 'leave');
  assert.equal(p({ tickets: [t({ status: 'needs your input', changedSince: true })] }).action, 'leave');
  assert.equal(p({ tickets: [t({ status: 'live', outcome: 'done', covered: B })] }).action, 'alarm');
  assert.equal(p({ tickets: [t({ status: 'live', outcome: 'wont-do', covered: B })] }).action, 'leave');
  assert.equal(p({ tickets: [t({ status: 'live', outcome: 'wont-do', changedSince: true })] }).action, 'file');
  assert.equal(p({ recorded: null, tickets: [t({ status: 'live', outcome: 'done', covered: B })] }).action, 'alarm');
  // an open ticket wins over an older closed one
  assert.equal(p({ tickets: [t({ id: 'SP-9', changedSince: true }), t({ id: 'SP-2', status: 'live', outcome: 'done' })] }).ticket.id, 'SP-9');
});

test('plan: unreadable open ticket, other outcomes, and a change that landed while the ticket was built', () => {
  const t = (over) => ({ id: 'SP-5', status: 'queued', outcome: null, covered: A, described: A, changedSince: false, ...over });
  const p = (over) => rt.plan({ recorded: A, own: false, newest: B, behind: true, tickets: [], ...over });
  assert.equal(p({ tickets: [t({ covered: null, described: null })] }).action, 'unknown');
  // Duplicate and Test closes say nothing about this project: passed over
  assert.equal(p({ tickets: [t({ status: 'live', outcome: 'duplicate', covered: B })] }).action, 'file');
  assert.equal(p({ tickets: [t({ status: 'live', outcome: 'test', covered: B })] }).action, 'file');
  // done, covered moved by a comment past what the description (and the work) covered, project recorded the described one: file next
  const M = 'm'.repeat(40);
  assert.equal(p({ recorded: M, tickets: [t({ status: 'live', outcome: 'done', all: [M, B], covered: B })] }).action, 'file');
  assert.equal(p({ recorded: A, tickets: [t({ status: 'live', outcome: 'done', all: [M, B], covered: B })] }).action, 'alarm');
  // a commit named by a MIDDLE comment counts too
  const Q = 'q'.repeat(40);
  assert.equal(p({ recorded: M, tickets: [t({ status: 'live', outcome: 'done', all: [A, M, Q], covered: Q })] }).action, 'file');
});

test('plan: a ticket closed by a normal merge has no outcome and counts as done; won\'t do stays quiet', () => {
  const t = (over) => ({ id: 'SP-5', status: 'live', outcome: null, covered: B, all: [B], changedSince: false, ...over });
  const p = (over) => rt.plan({ recorded: A, own: false, newest: B, behind: true, tickets: [], ...over });
  assert.equal(p({ tickets: [t({ outcome: null })] }).action, 'alarm');
  assert.equal(p({ tickets: [t({ outcome: '' })] }).action, 'alarm');
  assert.equal(p({ tickets: [t({ outcome: 'wont-do' })] }).action, 'leave');
  assert.equal(p({ tickets: [t({ outcome: null, covered: A, all: [A], changedSince: true })] }).action, 'file');
});

test('a no-version ticket\'s Done when accepts "none"; a behind ticket\'s does not', () => {
  const base = { rulebookName: 'Made Up', repo: 'acme/r', recorded: A, newest: B, diff: null, commits: [], changedFiles: [] };
  assert.match(rt.ticketBody({ ...base, kind: 'no-version', recorded: null }), /Done when\n- [^\n]*"none"/);
  assert.doesNotMatch(rt.ticketBody({ ...base, kind: 'behind' }), /Done when\n- [^\n]*"none"/);
  assert.match(rt.ticketBody({ ...base, kind: 'behind' }), /^Filed by: rulebook check$/m);
});

test('subject hides web addresses', () => {
  assert.equal(rt.subject('See https://github.com/x/y/blob/main/a.md'), '(subject not shown)');
  assert.equal(rt.subject('Look at www.example.com'), '(subject not shown)');
});

test('changedNamed: a renamed file counts under its old name and its new one', () => {
  assert.deepEqual(rt.changedNamed([{ filename: 'new/x.css', previous: 'old/x.css' }], ['old/x.css', 'z.md']), ['old/x.css']);
  assert.deepEqual(rt.changedNamed([{ filename: 'new/x.css', previous: 'old/x.css' }], ['new/x.css']), ['new/x.css']);
});

test('subject hides a subject naming a .sql file', () => {
  assert.equal(rt.subject('Run the fix.sql file'), '(subject not shown)');
});

test('plain and subject: one line of plain characters; instruction-shaped text is hidden', () => {
  assert.equal(rt.plain('Hello `x` <b>\nsecond'), 'Hello x b');
  assert.equal(rt.subject('Waits on: SP-1'), '(subject not shown)');
  assert.equal(rt.subject('PR opened: x'), '(subject not shown)');
  assert.equal(rt.subject(''), '(subject not shown)');
  assert.equal(rt.subject('Darken the ink\n\nbody'), 'Darken the ink');
});

test('ticketName follows the title rule: action first, 5 to 10 words, no colon', () => {
  for (const kind of ['behind', 'no-version']) {
    const name = rt.ticketName({ kind, rulebookName: 'Made Up UX' });
    const words = name.split(' ').length;
    assert.ok(words >= 5 && words <= 10, name);
    assert.ok(!name.includes(':'));
  }
});

test('an over-long list of values is cut with a count', () => {
  const added = Array.from({ length: 60 }, (_, i) => ({ group: 'shared', name: `--v${String(i).padStart(2, '0')}`, value: '1' }));
  const lines = rt.valueLines({ added, changed: [], removed: [] });
  assert.equal(lines.filter((l) => l.startsWith('- Added')).length, 40);
  assert.ok(lines.some((l) => /and 20 more/.test(l)));
});

test('updateComment: a no-version ticket\'s finish line accepts "none"; the other names the commit', () => {
  const args = { repo: 'acme/made-up-ux', covered: 'a'.repeat(40), newest: 'b'.repeat(40), diff: null, commits: [] };
  const nv = rt.updateComment({ ...args, noVersion: true });
  assert.match(nv, /"none"/);
  assert.ok(!/Done now means rulebookCommit names/.test(nv));
  assert.match(rt.updateComment(args), /Done now means rulebookCommit names b{40}/);
});
