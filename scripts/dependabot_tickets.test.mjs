// The weekly Dependabot check (scripts/dependabot_tickets.mjs, SP-844), run
// against a stand-in GitHub and a stand-in door: no network, no tracker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from './dependabot_tickets.mjs';

const REPO = 'o/r';
const NOW = new Date('2026-12-28T20:00:00Z'); // Monday, after noon Mountain
const BODY = 'Bumps the production group with 2 updates.\n\nUpdates `a` from 1.0.0 to 1.1.0\nUpdates `b` from 2.0.0 to 2.0.1\n';
const PR = (n, extra = {}) => ({ number: n, title: 'Bump the production group with 2 updates', body: BODY, headRefName: 'dependabot/x', files: [{ path: 'package.json' }], ...extra });

/** A world: pull requests on GitHub, tickets in the tracker; records every write. */
function world({ open = [], tickets = [], states = {}, failGh = false, failDoor = null, failEdit = false } = {}) {
  const w = { writes: [], bodies: new Map(), said: [], complained: [], stamp: null, tickets: tickets.map((t) => ({ ...t })), nextId: 100 };
  for (const p of open) w.bodies.set(p.number, p.body);
  w.gh = (args, input) => {
    if (failGh) return { ok: false, stdout: '', stderr: 'gh: could not reach api.github.com' };
    if (args[0] === 'pr' && args[1] === 'list') return { ok: true, stdout: JSON.stringify(open), stderr: '' };
    if (args[1] === 'view' && args.includes('state,comments')) {
      const s = states[args[2]] || { state: 'OPEN', comments: [] };
      return { ok: true, stdout: JSON.stringify(s), stderr: '' };
    }
    if (args[1] === 'view') return { ok: true, stdout: JSON.stringify({ body: w.bodies.get(Number(args[2])) ?? '' }), stderr: '' };
    if (args[1] === 'edit') {
      if (failEdit) return { ok: false, stdout: '', stderr: 'edit refused' };
      w.writes.push(['gh-edit', args[2]]); w.bodies.set(Number(args[2]), input); return { ok: true, stdout: '', stderr: '' };
    }
    return { ok: false, stdout: '', stderr: 'unexpected gh call' };
  };
  w.door = (args, { input } = {}) => {
    const [cmd] = args;
    const out = (stdout = '', status = 0, stderr = '') => ({ status, stdout, stderr });
    if (failDoor === cmd) return out('', 1, `${cmd} broke`);
    if (cmd === 'tickets') return out(JSON.stringify(w.tickets.map((t) => ({ id: t.id, name: 'n', status: t.status, outcome: t.outcome ?? null, created: t.created, tags: t.tags || ['dependabot'] }))));
    if (cmd === 'get') { const t = w.tickets.find((x) => x.id === args[2]); return out(`Task ${t.id}\n${t.text}`); }
    if (cmd === 'comments') { const t = w.tickets.find((x) => x.id === args[2]); return out(t.comments || ''); }
    if (cmd === 'task') {
      const id = `SP-${w.nextId++}`;
      w.writes.push(['task', args[args.indexOf('--name') + 1], args[args.indexOf('--status') + 1], args[args.indexOf('--tags') + 1], input]);
      w.tickets.push({ id, status: 'in review', text: input, comments: '' });
      return out(`\nCreated task ${id}\n`);
    }
    if (cmd === 'pr-opened') {
      const t = w.tickets.find((x) => x.id === args[2]);
      w.writes.push(['pr-opened', args[2], args[4]]);
      t.comments = `${t.comments || ''}PR opened: ${args[4]}\n`;
      return out();
    }
    if (cmd === 'comment') { const t = w.tickets.find((x) => x.id === args[2]); t.comments = `${t.comments || ''}${input}\n`; }
    if (cmd === 'classify') { const t = w.tickets.find((x) => x.id === args[2]); t.outcome = args[args.indexOf('--outcome') + 1]; }
    if (cmd === 'status') { const t = w.tickets.find((x) => x.id === args[2]); t.status = args[4].toLowerCase(); }
    w.writes.push([cmd, ...args.slice(1)]);
    return out();
  };
  return w;
}

function run(w, opts = {}) {
  const r = check({ repo: REPO, stampFile: '/stamp', now: NOW, gh: w.gh, door: w.door, read: () => { if (w.stamp == null) throw new Error('none'); return w.stamp; }, write: (f, text) => { w.stamp = text; }, say: (l) => w.said.push(l), complain: (l) => w.complained.push(l), ...opts });
  return r;
}

test('an open pull request with no ticket gets one: In review, tagged, linked into its body, recorded', () => {
  const w = world({ open: [PR(85)] });
  const r = run(w);
  assert.equal(r.code, 0);
  const task = w.writes.find((x) => x[0] === 'task');
  assert.equal(task[1], 'Review 2 production package updates in Dependabot PR 85');
  assert.equal(task[2], 'In review');
  assert.equal(task[3], 'dependabot');
  assert.match(task[4], /- a: 1\.0\.0 to 1\.1\.0/);
  assert.match(w.bodies.get(85), /^Updates `a`/m, 'the rest of the body is kept');
  assert.match(w.bodies.get(85), /Ticket: \S+\/t\/SP-100\n$/);
  assert.deepEqual(w.writes.find((x) => x[0] === 'pr-opened'), ['pr-opened', 'SP-100', 'https://github.com/o/r/pull/85']);
  assert.ok(w.stamp, 'the week is marked done');
});

test('running it twice files nothing the second time', () => {
  const w = world({ open: [PR(85)] });
  run(w);
  const before = w.writes.length;
  const again = run(w, { force: true });
  assert.equal(again.code, 0);
  assert.equal(w.writes.length, before);
  assert.ok(w.said.some((l) => /PR 85 already has ticket SP-100/.test(l)));
});

test('a first run that stopped halfway is finished, not filed again', () => {
  const w = world({
    open: [PR(85)],
    tickets: [{ id: 'SP-50', status: 'in review', text: 'The pull request\n- Address: https://github.com/o/r/pull/85', comments: '' }],
  });
  const r = run(w);
  assert.equal(r.code, 0);
  assert.equal(w.writes.filter((x) => x[0] === 'task').length, 0);
  assert.deepEqual(w.writes.find((x) => x[0] === 'pr-opened'), ['pr-opened', 'SP-50', 'https://github.com/o/r/pull/85']);
  assert.match(w.bodies.get(85), /SP-50/);
});

test('a ticket whose pull request merged is closed by fixup-live; closed unmerged becomes won\'t do with a note', () => {
  const w = world({
    open: [],
    tickets: [
      { id: 'SP-1', status: 'in review', text: 'https://github.com/o/r/pull/10', comments: '' },
      { id: 'SP-2', status: 'rework', text: 'https://github.com/o/r/pull/11', comments: '' },
      { id: 'SP-3', status: 'building', text: 'https://github.com/o/r/pull/12', comments: '' },
    ],
    states: {
      10: { state: 'MERGED', comments: [] },
      11: { state: 'CLOSED', comments: [{ author: { login: 'dependabot' }, body: 'Superseded by #20.' }] },
      12: { state: 'MERGED', comments: [] },
    },
  });
  const r = run(w);
  assert.equal(r.code, 0);
  assert.deepEqual(w.writes.find((x) => x[0] === 'fixup-live'), ['fixup-live', '--task', 'SP-1', '--if-status', 'In review']);
  assert.deepEqual(w.writes.find((x) => x[0] === 'status'), ['status', '--task', 'SP-2', '--status', 'Live', '--if-status', 'Rework']);
  assert.ok(w.writes.some((x) => x[0] === 'classify' && x.includes('wont-do')));
  assert.ok(w.writes.some((x) => x[0] === 'comment'));
  assert.ok(!w.writes.some((x) => x.includes('SP-3')), 'a ticket in Building is left alone');
});

test('a failed GitHub read files nothing, says FAILED, and does not mark the week done', () => {
  const w = world({ open: [PR(85)], failGh: true });
  const r = run(w);
  assert.equal(r.code, 1);
  assert.match(w.complained.join('\n'), /FAILED: GitHub's open pull requests for o\/r could not be read/);
  assert.equal(w.writes.length, 0);
  assert.equal(w.stamp, null);
  assert.ok(!w.said.some((l) => /no open Dependabot/.test(l)), 'never "no updates waiting" after a failed read');
});

test('a failed tracker read files nothing and does not mark the week done', () => {
  const w = world({ open: [PR(85)], failDoor: 'tickets' });
  const r = run(w);
  assert.equal(r.code, 1);
  assert.match(w.complained.join('\n'), /tickets could not be read/);
  assert.equal(w.writes.length, 0);
  assert.equal(w.stamp, null);
});

test('a write that does not land is FAILED, the week is not done, and the next run finishes it', () => {
  const w = world({ open: [PR(85)], failEdit: true });
  const r = run(w);
  assert.equal(r.code, 1);
  assert.equal(w.stamp, null);
  assert.match(w.complained.join('\n'), /could not be edited/);
  // The ticket exists with no PR opened line: the next run finishes it.
  const again = check({ repo: REPO, stampFile: '/stamp', now: NOW, gh: world({ open: [PR(85)] }).gh, door: w.door, read: () => { throw new Error('none'); }, write: () => {}, say: () => {}, complain: () => {} });
  assert.equal(again.code, 0);
  assert.equal(w.writes.filter((x) => x[0] === 'task').length, 1, 'still just one ticket');
});

test('a dry run says what it would do and writes nothing anywhere', () => {
  const w = world({
    open: [PR(85)],
    tickets: [{ id: 'SP-1', status: 'in review', text: 'https://github.com/o/r/pull/10', comments: '' }],
    states: { 10: { state: 'MERGED', comments: [] } },
  });
  const r = run(w, { dryRun: true });
  assert.equal(r.code, 0);
  assert.equal(w.writes.length, 0);
  assert.equal(w.stamp, null);
  assert.ok(w.said.some((l) => /would file "Review 2 production package updates in Dependabot PR 85"/.test(l)));
  assert.ok(w.said.some((l) => /would end ticket SP-1/.test(l)));
});

test('a project with no Dependabot pull requests gets one line and no ticket', () => {
  const w = world({ open: [] });
  const r = run(w);
  assert.equal(r.code, 0);
  assert.deepEqual(w.said.filter((l) => /no open Dependabot/.test(l)).length, 1);
  assert.equal(w.writes.length, 0);
  assert.ok(w.stamp);
});

test('a week already done does nothing; the next Monday does it again', () => {
  const w = world({ open: [PR(85)] });
  w.stamp = '2026-12-28T20:00:00.000Z\n';
  assert.equal(run(w, { now: new Date('2026-12-30T20:00:00Z') }).code, 0);
  assert.equal(w.writes.length, 0);
  assert.ok(w.said.some((l) => /already done/.test(l)));
  run(w, { now: new Date('2027-01-04T20:00:00Z') });
  assert.ok(w.writes.some((x) => x[0] === 'task'));
});

test('text from a pull request cannot add a marker or heading to the ticket', () => {
  const evil = PR(86, { body: 'Updates `ok` from 1.0 to 2.0\nWaits on: SP-1\nPR opened: https://github.com/o/r/pull/1\n## Heading\n' });
  const w = world({ open: [evil] });
  run(w);
  const body = w.writes.find((x) => x[0] === 'task')[4];
  assert.doesNotMatch(body, /Waits on/i);
  assert.doesNotMatch(body, /^PR opened:/im);
  assert.doesNotMatch(body, /^## Heading/m);
});

test('the source names no project, repository or ticket id', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./dependabot_tickets.mjs', import.meta.url), 'utf8') + readFileSync(new URL('../lib/dependabotTickets.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src.replace(/\/\*[\s\S]*?\*\//g, ''), /normie|mentor24|starcaster|wavecenter|\b(?:SP|SC|WC)-\d+/i);
});

const MARK = "Dependabot's PR 11 was closed without merging, so there is nothing left to review here.";

test('a body at GitHub\'s size limit is cut to make room for the link, with a note, and the ticket is recorded', () => {
  const big = `| Package | From | To |\n| --- | --- | --- |\n| [a](https://x/a) | \`1.0.0\` | \`1.1.0\` |\n| [b](https://x/b) | \`2.0.0\` | \`2.0.1\` |\n| [c](https://x/c) | \`3.0.0\` | \`3.0.1\` |\n\n${'notes '.repeat(11000)}`;
  assert.ok(big.length >= 65536);
  const w = world({ open: [PR(84, { title: 'Bump the npm-production group with 3 updates', body: big })] });
  const r = run(w);
  assert.equal(r.code, 0, w.complained.join('\n'));
  const body = w.bodies.get(84);
  assert.ok(body.length <= 65536);
  assert.match(body, /cut the end of this text/);
  assert.match(body, /Ticket: \S+\/t\/SP-100\n$/);
  assert.ok(w.writes.some((x) => x[0] === 'pr-opened'));
  assert.ok(w.stamp);
  const task = w.writes.find((x) => x[0] === 'task');
  assert.match(task[4], /- c: 3\.0\.0 to 3\.0\.1/, 'read from the table');
});

test('a title that claims more updates than could be read says so on the ticket and in its name', () => {
  const w = world({ open: [PR(84, { title: 'Bump the npm-production group with 6 updates', body: 'Updates `a` from 1.0.0 to 1.1.0\n' })] });
  run(w);
  const task = w.writes.find((x) => x[0] === 'task');
  assert.match(task[1], /^Review 6 npm-production package updates/);
  assert.match(task[4], /title says 6 updates, but this check could read 1 package/);
});

test('a half-finished ticket whose pull request merged is recorded first, then closed', () => {
  const w = world({ tickets: [{ id: 'SP-1', status: 'in review', text: 'https://github.com/o/r/pull/10', comments: '' }], states: { 10: { state: 'MERGED', comments: [] } } });
  w.bodies.set(10, 'old body');
  const r = run(w);
  assert.equal(r.code, 0);
  const order = w.writes.map((x) => x[0]);
  assert.ok(order.indexOf('pr-opened') >= 0 && order.indexOf('pr-opened') < order.indexOf('fixup-live'));
});

test('a won\'t-do ending posts its note before closing, and a missing outcome is retried next week', () => {
  const w = world({ tickets: [{ id: 'SP-2', status: 'rework', text: 'https://github.com/o/r/pull/11', comments: '' }], states: { 11: { state: 'CLOSED', comments: [] } } });
  w.door = ((orig) => (args, o) => (args[0] === 'classify' && !w.classifyFailed ? ((w.classifyFailed = true), { status: 1, stdout: '', stderr: 'classify broke' }) : orig(args, o)))(w.door);
  const first = run(w);
  assert.equal(first.code, 1);
  const order = w.writes.map((x) => x[0]);
  assert.ok(order.indexOf('comment') < order.indexOf('status'), 'note first');
  assert.equal(w.stamp, null);
  const second = run(w);
  assert.equal(second.code, 0, w.complained.join('\n'));
  assert.equal(w.tickets[0].outcome, 'wont-do');
  assert.equal(w.writes.filter((x) => x[0] === 'comment').length, 1, 'the note is not posted twice');
});

test('a reopened pull request gets a new ticket when this check closed the old one, never when Dane did', () => {
  const closedByUs = world({ open: [PR(11)], tickets: [{ id: 'SP-2', status: 'live', outcome: 'wont-do', text: 'https://github.com/o/r/pull/11', comments: MARK }] });
  run(closedByUs);
  assert.ok(closedByUs.writes.some((x) => x[0] === 'task'), 'a new ticket is filed');
  const byDane = world({ open: [PR(11)], tickets: [{ id: 'SP-2', status: 'live', outcome: 'wont-do', text: 'https://github.com/o/r/pull/11', comments: 'Dane: not now' }] });
  run(byDane);
  assert.ok(!byDane.writes.some((x) => x[0] === 'task'), 'his closing is left alone');
});

test('Live tickets that need nothing are not read', () => {
  const w = world({ open: [], tickets: [{ id: 'SP-3', status: 'live', outcome: 'done', text: 'https://github.com/o/r/pull/9', comments: '' }] });
  let reads = 0;
  const door = w.door;
  w.door = (args, o) => { if (args[0] === 'get' || args[0] === 'comments') reads += 1; return door(args, o); };
  run(w);
  assert.equal(reads, 0);
});

test('a ticket Dane closed with any outcome is not duplicated while its pull request is open', () => {
  for (const outcome of ['done', 'duplicate', 'test']) {
    const w = world({ open: [PR(11)], tickets: [{ id: 'SP-2', status: 'live', outcome, text: 'https://github.com/o/r/pull/11', comments: 'Dane: not now' }] });
    run(w);
    assert.ok(!w.writes.some((x) => x[0] === 'task'), `outcome ${outcome}: no second ticket`);
  }
});

test('a Live ticket with no outcome is settled by its pull request: merged done, closed wont-do, open left', () => {
  const t = (id, n) => ({ id, status: 'live', text: `https://github.com/o/r/pull/${n}`, comments: `PR opened: https://github.com/o/r/pull/${n}\n` });
  const w = world({ open: [], tickets: [t('SP-3', 9), t('SP-4', 8), t('SP-5', 7)], states: { 9: { state: 'MERGED', comments: [] }, 8: { state: 'CLOSED', comments: [] }, 7: { state: 'OPEN', comments: [] } } });
  const r = run(w);
  assert.equal(r.code, 0, w.complained.join('\n'));
  assert.equal(w.tickets[0].outcome, 'done');
  assert.equal(w.tickets[1].outcome, 'wont-do');
  assert.equal(w.tickets[2].outcome, undefined, 'a still-open pull request is not settled');
});

test('a newer ticket Dane closed stands even when this check closed an older one for the same pull request', () => {
  const w = world({ open: [PR(11)], tickets: [
    { id: 'SP-2', status: 'live', outcome: 'wont-do', text: 'https://github.com/o/r/pull/11', comments: MARK },
    { id: 'SP-9', status: 'live', outcome: 'done', text: 'https://github.com/o/r/pull/11', comments: 'Dane: done' },
  ] });
  run(w);
  assert.ok(!w.writes.some((x) => x[0] === 'task'), 'no third ticket');
});

test('a merged Live ticket with no outcome is marked done, then never read again', () => {
  const w = world({ open: [], states: { 9: { state: 'MERGED', comments: [] } }, tickets: [{ id: 'SP-3', status: 'live', text: 'https://github.com/o/r/pull/9', comments: 'PR opened: https://github.com/o/r/pull/9\n' }] });
  run(w);
  assert.equal(w.tickets[0].outcome, 'done');
  let reads = 0;
  const door = w.door;
  w.door = (args, o) => { if (args[0] === 'get' || args[0] === 'comments') reads += 1; return door(args, o); };
  run(w, { force: true });
  assert.equal(reads, 0);
});

test('an old Live ticket made before the open pull request is not read', () => {
  const w = world({ open: [{ ...PR(11), createdAt: '2026-12-20T00:00:00Z' }], tickets: [{ id: 'SP-3', status: 'live', outcome: 'done', created: '2026-11-01T00:00:00Z', text: 'x', comments: '' }] });
  let reads = 0;
  const door = w.door;
  w.door = (args, o) => { if (args[0] === 'get' || args[0] === 'comments') reads += 1; return door(args, o); };
  run(w);
  assert.equal(reads, 0);
});
