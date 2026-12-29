// heldUpBy (SP-228): is a ticket held up by a lane that keeps failing, rather
// than waiting on Dane? Plain rows in, no store, no clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heldUpBy } from './pageData.mjs';

const DANE = 7;
const LOOP = 9;
const SINCE = '2026-11-11T04:00:00.000Z';

/** GET /pipeline's stages as heldUpBy reads them, with the named jobs failing. */
function lanes(...failing) {
  const stages = [['Relay', 'relay'], ['Build', 'loop-build'], ['Review', 'loop-review'], ['Intake', 'loop-intake']].map(([name, job]) => ({
    name, job,
    failing: failing.includes(job),
    failingSince: failing.includes(job) ? SINCE : null,
    failingReason: failing.includes(job) ? 'keeps failing' : null,
  }));
  return new Map(stages.map((s) => [s.job, s]));
}

const ticket = (status, assignee = DANE) => ({ status, assignee });
let minute = 0;
const said = (author, body) => ({ author, body, createdAt: new Date(Date.UTC(2026, 10, 11, 3, minute++)).toISOString() });
const CARD = said(LOOP, '@@ASKED\nmerge it\n\nYour move: Merge');
const MERGE = said(DANE, 'merge');
const QUESTION = said(LOOP, '@@ASKED\nmerge\n\n@@NEEDED\nWhich one?\nYour move: Reply');

test('a Ready to launch ticket whose newest word is his "merge" is held up by a failing relay, with its name, reason and start (SP-228)', () => {
  assert.deepEqual(heldUpBy(ticket('ready to launch'), [CARD, MERGE], DANE, lanes('relay')),
    { stage: 'Relay', job: 'relay', reason: 'keeps failing', since: SINCE });
  assert.deepEqual(heldUpBy(ticket('needs your input'), [CARD, MERGE], DANE, lanes('relay')).stage, 'Relay');
});

test('a ticket that truly waits on him is never held up, whatever is failing (SP-228)', () => {
  const all = lanes('relay', 'loop-build', 'loop-review', 'loop-intake');
  assert.equal(heldUpBy(ticket('needs your input'), [CARD, MERGE, QUESTION], DANE, all), null, 'a loop\'s question is the newest word, after his');
  assert.equal(heldUpBy(ticket('ready to launch'), [CARD], DANE, all), null);
  // His lane, not assigned: the verdict cannot tell, and his word is not the newest: shown, never hidden.
  assert.equal(heldUpBy(ticket('ready to launch', null), [CARD], DANE, all), null);
});

test('a lane that is passing, or no lanes read, holds nothing up (SP-228)', () => {
  assert.equal(heldUpBy(ticket('ready to launch'), [CARD, MERGE], DANE, lanes('loop-build')), null, 'only the relay acts on his answer');
  assert.equal(heldUpBy(ticket('ready to launch'), [CARD, MERGE], DANE, lanes()), null);
  assert.equal(heldUpBy(ticket('ready to launch'), [CARD, MERGE], DANE, null), null);
  assert.equal(heldUpBy(ticket('ready to launch'), [CARD, MERGE], null, lanes('relay')), null, 'a project with no operator');
});

test('each machine status is held up by the lane that acts on it next; Building and Live by none (SP-228)', () => {
  const by = (status, failing) => heldUpBy(ticket(status, null), [], DANE, lanes(failing))?.stage ?? null;
  assert.equal(by('queued', 'loop-build'), 'Build');
  assert.equal(by('rework', 'loop-build'), 'Build');
  assert.equal(by('in review', 'loop-review'), 'Review');
  assert.equal(by('requested', 'loop-intake'), 'Intake');
  assert.equal(by('queued', 'loop-review'), null, 'another lane failing');
  assert.equal(by('in review', 'relay'), null);
  assert.equal(by('building', 'loop-build'), null, 'a pass is on it');
  assert.equal(by('live', 'relay'), null);
});

test('a failing stage with no reason or start still says it is held up (SP-228)', () => {
  const bare = new Map([['loop-build', { name: 'Build', job: 'loop-build', failing: true }]]);
  assert.deepEqual(heldUpBy(ticket('queued'), [], DANE, bare), { stage: 'Build', job: 'loop-build', reason: 'keeps failing', since: null });
});

// SP-302 (Dane's choice A, 2026-11-14): PP-8 showed on both Dane's and Rich's
// Waiting on You lists; Rich answered it and it stayed on Dane's. Through a
// real store, the way GET /waiting reads it for each of them.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from './store.mjs';
import { waitingFor, threadOf } from './pageData.mjs';
import operatorCard from '../lib/operatorCard.js';
import busRelayPlan from '../lib/busRelayPlan.js';

const ASK_CARD = `@@NEEDED\nWhich feed?\n${operatorCard.BANNER_LABEL}Your move: Reply`;

function teamStore() {
  const dir = mkdtempSync(join(tmpdir(), 'sp302-'));
  // A clock that moves a second each write: a reply is always AFTER the card
  // it answers, as it is in life (the same millisecond reads as before it).
  let tick = Date.parse('2026-11-14T21:00:00Z');
  const store = openStore(join(dir, 'tracker.db'), { now: () => new Date((tick += 1000)).toISOString() });
  const dane = store.createActor({ kind: 'human', name: 'Dane' });
  const rich = store.createActor({ kind: 'human', name: 'Rich' });
  const loop = store.createActor({ kind: 'machine', name: 'Loop' });
  store.createProject({ slug: 'pp', name: 'PressPlay', prefix: 'PP', operator: dane.id });
  return { store, dane, rich, loop, done: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const listed = (w) => [...w.waiting, ...w.unsure].map((x) => x.id);

test('SP-302: a teammate\'s reply to a Needs your input card takes it off every list, and the page says the answer is in', () => {
  const { store, dane, rich, loop, done } = teamStore();
  try {
    const t = store.fileTicket({ project: 'pp', actor: loop.id, name: 'Add a feed', status: 'Needs your input', assignee: dane.id });
    store.postComment({ ticket: t.id, author: loop.id, body: ASK_CARD, parent: null });
    assert.ok(listed(waitingFor(store, dane.id)).includes(t.id), 'on Dane\'s list before anyone answers');
    assert.ok(listed(waitingFor(store, rich.id)).includes(t.id), 'and on Rich\'s');

    store.postComment({ ticket: t.id, author: rich.id, body: 'UPI ok', parent: null });
    assert.deepEqual(listed(waitingFor(store, dane.id)), [], 'off Dane\'s list once Rich answered');
    assert.deepEqual(listed(waitingFor(store, rich.id)), [], 'and off Rich\'s');
    assert.equal(threadOf(store, t.id).answerIn, true);
  } finally { done(); }
});

test('SP-302: in Ready to launch a teammate\'s comment leaves it on Dane\'s list: only his merge word merges', () => {
  const { store, dane, rich, loop, done } = teamStore();
  try {
    const t = store.fileTicket({ project: 'pp', actor: loop.id, name: 'Add a feed', status: 'Ready to launch', assignee: dane.id });
    store.postComment({ ticket: t.id, author: loop.id, body: 'REVIEW: PASSED — all green.', parent: null });
    store.postComment({ ticket: t.id, author: rich.id, body: 'looks good', parent: null });
    assert.ok(waitingFor(store, dane.id).waiting.map((x) => x.id).includes(t.id));
    assert.equal(threadOf(store, t.id).answerIn, false);
  } finally { done(); }
});

test('SP-302: a teammate\'s comment on a ticket parked with no card leaves it on Dane\'s list (the relay never moves it)', () => {
  const { store, dane, rich, loop, done } = teamStore();
  try {
    const t = store.fileTicket({ project: 'pp', actor: loop.id, name: 'Add a feed', status: 'Needs your input', assignee: dane.id });
    store.postComment({ ticket: t.id, author: loop.id, body: 'Parked for Dane by hand.', parent: null });
    store.postComment({ ticket: t.id, author: rich.id, body: 'I will look later', parent: null });
    assert.ok(listed(waitingFor(store, dane.id)).includes(t.id));
    assert.equal(threadOf(store, t.id).answerIn, false);
  } finally { done(); }
});

test('SP-302: after an answer the relay already acted on, a teammate\'s "any update?" leaves it on Dane\'s list', () => {
  const { store, dane, rich, loop, done } = teamStore();
  try {
    const t = store.fileTicket({ project: 'pp', actor: loop.id, name: 'Add a feed', status: 'Needs your input', assignee: dane.id });
    store.postComment({ ticket: t.id, author: loop.id, body: ASK_CARD, parent: null });
    const his = store.postComment({ ticket: t.id, author: dane.id, body: 'B', parent: null });
    store.postComment({ ticket: t.id, author: loop.id, body: busRelayPlan.handbackDoneText({ target: 'Queued' }), parent: his.id });
    store.postComment({ ticket: t.id, author: rich.id, body: 'any update?', parent: null });
    assert.ok(listed(waitingFor(store, dane.id)).includes(t.id));
    assert.equal(threadOf(store, t.id).answerIn, false);
  } finally { done(); }
});

// SP-364: the page's data is split one file per page. pageData.mjs, the one
// name every importer uses, re-exports each page's file; pageData-common.mjs
// holds only what they share and is not re-exported.
test('pageData.mjs re-exports every page\'s data file, and the style check reads them all', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const here = fileURLToPath(new URL('.', import.meta.url));
  const pages = readdirSync(here).filter((n) => /^pageData-[a-z-]+\.mjs$/.test(n) && n !== 'pageData-common.mjs').sort();
  assert.ok(pages.length >= 2, 'the Reporting and search files');
  const hub = readFileSync(`${here}/pageData.mjs`, 'utf8');
  const gathered = [...hub.matchAll(/^export \* from '\.\/(pageData-[\w-]+\.mjs)';$/gm)].map((m) => m[1]).sort();
  assert.deepEqual(gathered, pages);
  const style = readFileSync(`${here}/style.test.mjs`, 'utf8');
  for (const name of [...pages, 'pageData-common.mjs']) assert.ok(style.includes(`'./${name}'`), `style.test.mjs reads ${name}`);
});

// everyProjectBoardOf (SP-402): All Projects on List and Lanes.
test('every project\'s board is each project\'s board merged: the same eight columns, each column in the door\'s order across projects, each ticket naming its project (SP-402)', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { openStore } = await import('./store.mjs');
  const { boardOf, everyProjectBoardOf } = await import('./pageData.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'every-board-'));
  const store = openStore(join(dir, 'tracker.db'));
  try {
    const op = store.createActor({ kind: 'human', name: 'Operator' });
    store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: op.id });
    store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: op.id });
    const file = (project, name, priority = null) => store.fileTicket({ project, name, status: 'queued', priority, actor: op.id });
    const a1 = file('alpha', 'alpha normal', 'normal');
    const b1 = file('beta', 'beta urgent', 'urgent');
    const a2 = file('alpha', 'alpha none');
    const b2 = file('beta', 'beta high', 'high');
    store.addTopic({ project: 'beta', name: 'Docs', actor: op.id });
    // SP-429: Live tickets are counted, never sent.
    const liveA = store.fileTicket({ project: 'alpha', name: 'alpha shipped', status: 'live', actor: op.id });
    store.fileTicket({ project: 'beta', name: 'beta shipped', status: 'live', actor: op.id });
    store.fileTicket({ project: 'beta', name: 'beta shipped too', status: 'live', actor: op.id });
    const every = everyProjectBoardOf(store);
    const live = every.columns.find((c) => c.status === 'Live');
    assert.equal(live.count, 3);
    assert.deepEqual(live.tickets, []);
    assert.ok(every.columns.filter((c) => c.status !== 'Live').every((c) => !('count' in c)), 'only Live is a count');
    assert.doesNotMatch(JSON.stringify(every), /shipped/, 'no Live ticket is in the answer');
    // One project's own board still lists its Live tickets, with no count of its own.
    const alphaLive = boardOf(store, 'alpha').columns.find((c) => c.status === 'Live');
    assert.deepEqual(alphaLive.tickets.map((t) => t.id), [liveA.id]);
    assert.equal('count' in alphaLive, false);
    assert.equal(everyProjectBoardOf(store, { only: new Set(['alpha']) }).columns.find((c) => c.status === 'Live').count, 1);
    const queued = every.columns.find((c) => c.status === 'Queued').tickets;
    // Urgent, high, normal, then none: one order for both projects' tickets together.
    assert.deepEqual(queued.map((t) => t.id), [b1.id, b2.id, a1.id, a2.id]);
    // Inside each project, the same order as that project's own board.
    for (const slug of ['alpha', 'beta']) {
      const own = boardOf(store, slug).columns.find((c) => c.status === 'Queued').tickets.map((t) => t.id);
      assert.deepEqual(queued.filter((t) => t.project === slug).map((t) => t.id), own, slug);
    }
    assert.deepEqual(queued.map((t) => t.projectName), ['Beta', 'Beta', 'Alpha', 'Alpha']);
    assert.deepEqual(every.columns.map((c) => c.status), boardOf(store, 'alpha').columns.map((c) => c.status));
    assert.deepEqual(every.topics.map((t) => [t.name, t.project, t.projectName]), [['Docs', 'beta', 'Beta']]);
    assert.deepEqual(every.projects.map((p) => [p.slug, p.operator?.id]), [['alpha', op.id], ['beta', op.id]]);
    // `only` narrows it, as on the server.
    assert.deepEqual(everyProjectBoardOf(store, { only: new Set(['alpha']) }).columns.flatMap((c) => c.tickets).map((t) => t.id).sort(), [a1.id, a2.id].sort());
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SP-433: threadOf carries the ticket\'s topics and the project\'s to pick from, alphabetical, and no other project\'s', () => {
  const { store, dane, loop, done } = teamStore();
  try {
    store.createProject({ slug: 'qq', name: 'Other', prefix: 'QQ', operator: dane.id });
    const zeta = store.addTopic({ project: 'pp', name: 'zeta', actor: dane.id });
    const alpha = store.addTopic({ project: 'pp', name: 'Alpha', actor: dane.id });
    store.addTopic({ project: 'qq', name: 'Elsewhere', actor: dane.id });
    const t = store.fileTicket({ project: 'pp', actor: loop.id, name: 'Add a feed', status: 'Queued' });
    const bare = threadOf(store, t.id);
    assert.deepEqual(bare.topics, []);
    assert.deepEqual(bare.projectTopics, [{ id: alpha.id, name: 'Alpha' }, { id: zeta.id, name: 'zeta' }]);
    store.changeTicket(t.id, { actor: dane.id, topics: [zeta.id, alpha.id] });
    assert.deepEqual(threadOf(store, t.id).topics, [{ id: alpha.id, name: 'Alpha' }, { id: zeta.id, name: 'zeta' }]);
  } finally { done(); }
});

// projectOverviewOf: the Overview page's figures are the Details page's and
// the Reporting page's own, never a second count.
test('a project\'s overview carries the Details page\'s stage counts and the Reporting page\'s finished, waiting and flow figures; an unknown project is null', async () => {
  const { fixture } = await import('./webTestKit.mjs');
  const { projectOverviewOf, projectDetailsOf, reportsOf } = await import('./pageData.mjs');
  const f = await fixture();
  try {
    const now = Date.now();
    const o = projectOverviewOf(f.store, 'alpha', { now });
    const d = projectDetailsOf(f.store, 'alpha');
    const r = reportsOf(f.store, { project: 'alpha', now });
    assert.deepEqual(o.statuses, d.statuses);
    assert.equal(o.open, d.open);
    assert.equal(o.name, d.name);
    assert.equal(o.members, undefined, 'the members stay on the Details page');
    assert.equal(o.alertEmail, undefined, 'never the alert address');
    assert.deepEqual(o.metrics, {
      completed: { all: r.finished.all, month: r.finished.month },
      waitingNow: r.waitingNow,
      month: {
        finished: r.flow.month.finished,
        medianToLive: r.flow.month.timeToFinish.median,
        counted: r.flow.month.timeToFinish.counted,
        sentBack: r.flow.month.sentBack.count,
        sentBackShare: r.flow.month.sentBack.share,
      },
    });
    assert.ok(o.metrics.completed.all > 0, 'the demo data has finished tickets, so the check is not all zeros');
    assert.equal(projectOverviewOf(f.store, 'no-such-thing'), null);
  } finally { await f.cleanup(); }
});

// Production SQL waiting: a project's "Production SQL" health report counts as waiting on the person, with no ticket moving.
{
  const { PRODUCTION_SQL_CHECK } = await import('../lib/healthReport.mjs');
  const report = (store, loop, state, every = 60) => store.recordHealthReport({ project: 'pp', check: PRODUCTION_SQL_CHECK, state, note: '1 file(s) waiting: a.sql', every, actor: loop.id });
  // The test store's clock is fixed in 2026-11; `soon` and `minutes` are read from the report's own time.
  const minutes = (r, m) => Date.parse(r.at) + m * 60_000;

  test('an alarm report adds one productionSql row and moves no ticket', () => {
    const { store, dane, loop, done } = teamStore();
    try {
      assert.deepEqual(waitingFor(store, dane.id).productionSql, []);
      const r = report(store, loop, 'alarm');
      const w = waitingFor(store, dane.id, { now: minutes(r, 1) });
      assert.equal(w.productionSql.length, 1);
      assert.equal(w.productionSql[0].project, 'pp');
      assert.equal(w.productionSql[0].stale, false);
      assert.equal(w.productionSql[0].note, '1 file(s) waiting: a.sql');
      assert.deepEqual(w.waiting, [], 'no ticket is made to wait');
    } finally { done(); }
  });

  test('a stale report that last said alarm keeps the row, marked stale', () => {
    const { store, dane, loop, done } = teamStore();
    try {
      const r = report(store, loop, 'alarm', 60);
      const w = waitingFor(store, dane.id, { now: minutes(r, 60 * 3) });
      assert.equal(w.productionSql.length, 1);
      assert.equal(w.productionSql[0].stale, true);
    } finally { done(); }
  });

  test('a warn report ("could not read production") keeps the row; it is not an all-clear', () => {
    const { store, dane, loop, done } = teamStore();
    try {
      report(store, loop, 'alarm');
      const warn = report(store, loop, 'warn');
      const w = waitingFor(store, dane.id, { now: minutes(warn, 1) });
      assert.equal(w.productionSql.length, 1);
      assert.equal(w.productionSql[0].stale, false);
    } finally { done(); }
  });

  test('only a fresh ok report clears it; a stale ok or another check never raises it', () => {
    const { store, dane, loop, done } = teamStore();
    try {
      report(store, loop, 'alarm');
      const ok = report(store, loop, 'ok');
      assert.deepEqual(waitingFor(store, dane.id, { now: minutes(ok, 1) }).productionSql, []);
      assert.deepEqual(waitingFor(store, dane.id, { now: minutes(ok, 60 * 5) }).productionSql, [], 'a stale ok was never an alarm');
      const other = store.recordHealthReport({ project: 'pp', check: 'Something Else', state: 'alarm', note: '', every: 60, actor: loop.id });
      assert.deepEqual(waitingFor(store, dane.id, { now: minutes(other, 1) }).productionSql, [], 'another check\'s alarm is not this one');
    } finally { done(); }
  });
}

test('forgetHealthReport removes only that check in that project, and a person may not (SP-845)', async () => {
  const { openStore } = await import('./store.mjs');
  const store = openStore(':memory:');
  const human = store.createActor({ kind: 'human', name: 'Dana' });
  const machine = store.createActor({ kind: 'machine', name: 'Loop' });
  store.createProject({ slug: 'a', name: 'A', prefix: 'AA', operator: human.id });
  store.createProject({ slug: 'b', name: 'B', prefix: 'BB', operator: human.id });
  for (const [project, check] of [['a', 'Production SQL'], ['a', 'Other'], ['b', 'Production SQL']]) {
    store.recordHealthReport({ project, check, state: 'alarm', note: 'x', every: 10, actor: machine.id });
  }
  assert.throws(() => store.forgetHealthReport({ project: 'a', check: 'Production SQL', actor: human.id }), (e) => e.code === 'not-allowed');
  assert.deepEqual(store.forgetHealthReport({ project: 'a', check: 'Production SQL', actor: machine.id }), { project: 'a', check: 'Production SQL', cleared: true });
  assert.deepEqual(store.healthReports('a').map((r) => r.check), ['Other']);
  assert.deepEqual(store.healthReports('b').map((r) => r.check), ['Production SQL']);
  assert.equal(store.forgetHealthReport({ project: 'a', check: 'Production SQL', actor: machine.id }).cleared, false);
  store.close();
});
