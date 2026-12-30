/**
 * Tests for the Reporting page. One file per page (SP-352),
 * so two tickets changing two pages no longer edit one test file; what they
 * share is tracker/webTestKit.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from './store.mjs';
import { seedDemo, tickingClock } from './demoData.mjs';
import { boardOf, reportsOf, projectOverviewOf, completedCountOf, projectsList, REPORT_RANGES, GROWTH_PERIODS, timeSplitOf, isFailureNote, TIME_BUCKETS, REPORT_TYPES, REPORT_STARTERS } from './pageData.mjs';
import loopStatuses from '../lib/loopStatuses.js';
import loopNoticeboards from '../lib/loopNoticeboards.js';
import { prOpenedComment } from '../scripts/lib/loopTrail.mjs';
import { pageScript } from './pageScripts.mjs';
import { mountainDate, addDays } from './progressReport.mjs';
import { renderProjectPicker } from './web/render.mjs';
import { WEB, fixture } from './webTestKit.mjs';

// ── Reporting ────────────────────────────────────────────────────────────────

const DAY = 24 * 60 * 60_000;

/** A fresh store whose clock the test sets, one project and a loop to move tickets. */
function reportingStore() {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-reports-'));
  const clock = tickingClock();
  const store = openStore(join(dir, 'tracker.db'), { now: clock });
  const loop = store.createActor({ kind: 'machine', name: 'Loop' });
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL' });
  store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
  const now = Date.parse('2026-10-27T15:00:00Z');
  /** File a ticket in `status` `filedDaysAgo` before `now`; each later [days, status] moves it then. */
  const filedAs = (status, project, filedDaysAgo, ...moves) => {
    clock.moveTo(now - filedDaysAgo * DAY);
    const { id } = store.fileTicket({ project, actor: loop.id, name: `filed ${filedDaysAgo} days ago`, status });
    for (const [days, to] of moves) {
      clock.moveTo(now - days * DAY);
      store.changeTicket(id, { actor: loop.id, status: to });
    }
    return id;
  };
  const ticket = (...args) => filedAs('queued', ...args);
  const done = () => { store.close(); rmSync(dir, { recursive: true, force: true }); };
  return { store, loop, ticket, filedAs, now, done, clock };
}

test('Reporting: a task finished 3 days ago counts in all three ranges, 20 days ago in two, 60 days ago only in all time', () => {
  const r = reportingStore();
  try {
    r.ticket('alpha', 70, [3, 'live']);
    r.ticket('alpha', 70, [20, 'live']);
    r.ticket('alpha', 70, [60, 'live']);
    assert.deepEqual(reportsOf(r.store, { now: r.now }).finished, { week: 1, month: 2, all: 3 });
    for (const [days, expected] of [[3, { week: 1, month: 1, all: 1 }], [20, { week: 0, month: 1, all: 1 }], [60, { week: 0, month: 0, all: 1 }]]) {
      const one = reportingStore();
      try {
        one.ticket('alpha', 70, [days, 'live']);
        assert.deepEqual(reportsOf(one.store, { now: one.now }).finished, expected, `${days} days ago`);
      } finally { one.done(); }
    }
  } finally { r.done(); }
});

test('Reporting: a task moved to Live and back out counts nowhere; moved to Live twice, once, at its latest move', () => {
  const r = reportingStore();
  try {
    r.ticket('alpha', 70, [40, 'live'], [35, 'rework']);
    r.ticket('alpha', 70, [40, 'live'], [35, 'rework'], [2, 'live']);
    assert.deepEqual(reportsOf(r.store, { now: r.now }).finished, { week: 1, month: 1, all: 1 });
  } finally { r.done(); }
});

test('Reporting: tasks started are those filed in each range; a task filed already Live counts as finished then', () => {
  const r = reportingStore();
  try {
    r.ticket('alpha', 2);
    r.ticket('alpha', 15);
    r.ticket('beta', 90);
    const born = r.store.fileTicket({ project: 'beta', actor: r.loop.id, name: 'filed already Live', status: 'live' });
    // The clock last stood 90 days back, so that is when it was filed, and finished.
    const back = reportsOf(r.store, { now: Date.parse(born.createdAt) + DAY });
    assert.deepEqual(back.finished, { week: 1, month: 1, all: 1 });
    assert.deepEqual(reportsOf(r.store, { now: r.now }).started, { week: 1, month: 2, all: 4 });
  } finally { r.done(); }
});

test('Reporting: one project or all of them; an unknown project is null; open counts every stage but Live, in STAGE_ORDER, with its colour', () => {
  const r = reportingStore();
  try {
    r.ticket('alpha', 5, [4, 'building']);
    r.ticket('alpha', 5);
    r.ticket('beta', 5);
    r.ticket('beta', 5, [1, 'live']);
    r.store.setStageColours({ Queued: '#2b9cf2' });
    const all = reportsOf(r.store, { now: r.now });
    assert.equal(all.project, null);
    assert.deepEqual(all.ranges, REPORT_RANGES.map(({ key, label }) => ({ key, label })));
    const stages = loopStatuses.STAGE_ORDER.filter((s) => s !== 'Live');
    assert.deepEqual(all.open.map((s) => s.status), stages);
    const count = (rep, s) => rep.open.find((o) => o.status === s).count;
    assert.equal(count(all, 'Queued'), 2);
    assert.equal(count(all, 'Building'), 1);
    assert.equal(all.open.find((o) => o.status === 'Queued').colour, '#2b9cf2');
    assert.equal(all.open.find((o) => o.status === 'Building').colour, null);
    const beta = reportsOf(r.store, { project: 'beta', now: r.now });
    assert.equal(beta.project, 'beta');
    assert.equal(beta.projectName, 'Beta');
    assert.equal(count(beta, 'Queued'), 1);
    assert.equal(count(beta, 'Building'), 0);
    assert.deepEqual(beta.finished, { week: 1, month: 1, all: 1 });
    assert.equal(reportsOf(r.store, { project: 'no-such-thing' }), null);
  } finally { r.done(); }
});

// ── Noticeboards (SP-357) ────────────────────────────────────────────────────

test('Reporting: a Team chat and a ticket tagged noticeboard, both in Live, count in no figure; the work beside them still does', () => {
  const r = reportingStore();
  try {
    r.clock.moveTo(r.now - 10 * DAY);
    const chat = r.store.fileTicket({ project: 'alpha', actor: r.loop.id, name: 'Team chat', status: 'live' });
    const board = r.store.fileTicket({ project: 'alpha', actor: r.loop.id, name: 'Pipeline pulse', status: 'live', tags: ['noticeboard'] });
    // A post to each, as the bus makes, so the boards have time and notes to count if they were counted.
    r.clock.moveTo(r.now - 1 * DAY);
    r.store.postComment({ ticket: chat.id, author: r.loop.id, body: 'MAIN MOVED: a post on the bus' });
    r.store.postComment({ ticket: board.id, author: r.loop.id, body: 'pulse: all quiet' });
    r.ticket('alpha', 5, [2, 'live']);
    const rep = reportsOf(r.store, { now: r.now });
    assert.deepEqual(rep.finished, { week: 1, month: 1, all: 1 }, 'only the work ticket finished');
    assert.deepEqual(rep.started, { week: 1, month: 1, all: 1 });
    assert.equal(rep.byType.none.started.all, 1);
    assert.ok(rep.timeSplit.all.tickets.every((t) => t.id !== chat.id && t.id !== board.id), 'no board in the time split');
    assert.equal(rep.efficiency.all.tasksFinished, 1, 'only the work ticket is a finished task');
    const alone = reportingStore();
    try {
      alone.clock.moveTo(alone.now - 10 * DAY);
      alone.store.fileTicket({ project: 'alpha', actor: alone.loop.id, name: 'Team chat', status: 'live' });
      const none = reportsOf(alone.store, { now: alone.now });
      assert.deepEqual(none.finished, { week: 0, month: 0, all: 0 });
      assert.deepEqual(none.started, { week: 0, month: 0, all: 0 });
      assert.equal(none.timeSplit.all.total, 0);
    } finally { alone.done(); }
  } finally { r.done(); }
});

test('SP-803: a project\'s Completed Tasks (the Projects table) equals Tasks Completed, All Time, with a Won\'t Do task and a noticeboard beside the work', () => {
  const r = reportingStore();
  try {
    r.clock.moveTo(r.now - 10 * DAY);
    r.store.fileTicket({ project: 'alpha', actor: r.loop.id, name: 'Team chat', status: 'live' });
    classedTicket(r, { type: 'feature', liveDaysAgo: 2, outcome: 'done' });
    classedTicket(r, { type: 'fix', liveDaysAgo: 3, outcome: 'wont-do' });
    classedTicket(r, { type: 'fix' });
    const overview = projectOverviewOf(r.store, 'alpha', { now: r.now }).metrics.completed.all;
    assert.equal(overview, reportsOf(r.store, { project: 'alpha', now: r.now }).finished.all);
    assert.equal(completedCountOf(r.store, 'alpha'), overview);
    assert.equal(projectsList(r.store, { withCompleted: true }).find((p) => p.slug === 'alpha').completed, overview);
  } finally { r.done(); }
});

test('Reporting: what a noticeboard is comes only from lib/loopNoticeboards.js', () => {
  const src = readFileSync(new URL('./pageData-reporting.mjs', import.meta.url), 'utf8');
  assert.match(src, /from '\.\.\/lib\/loopNoticeboards\.js'/);
  assert.doesNotMatch(src, /'Team chat'|'noticeboard'/i, 'no second list of names or tags here');
  assert.doesNotMatch(src, /store\.listTickets\(p\.slug\)/, 'every ticket loop goes through reportedTickets');
});

// ── By type (SP-347) ─────────────────────────────────────────────────────────

test('SP-804: the board marks each Live ticket finished by the Completed Tasks rule: a Live task with no ending counts, Won\'t Do and a noticeboard do not', () => {
  const r = reportingStore();
  try {
    r.clock.moveTo(r.now - 10 * DAY);
    r.store.fileTicket({ project: 'alpha', actor: r.loop.id, name: 'Team chat', status: 'live' });
    const done = classedTicket(r, { type: 'feature', liveDaysAgo: 2, outcome: 'done' });
    const none = classedTicket(r, { type: 'feature', liveDaysAgo: 2 });
    const wont = classedTicket(r, { type: 'fix', liveDaysAgo: 3, outcome: 'wont-do' });
    const open = classedTicket(r, { type: 'fix' });
    const live = boardOf(r.store, 'alpha').columns.find((c) => c.status === 'Live').tickets;
    const finished = (id) => live.find((t) => t.id === id)?.finished;
    assert.equal(finished(done), true);
    assert.equal(finished(none), true, 'a Live task with no ending recorded counts');
    assert.equal(finished(wont), false);
    assert.equal(live.find((t) => t.name === 'Team chat').finished, false, 'a noticeboard is never completed');
    assert.equal(live.filter((t) => t.finished).length, completedCountOf(r.store, 'alpha'), 'the board and the Projects table count the same');
    const queued = boardOf(r.store, 'alpha').columns.flatMap((c) => c.tickets).find((t) => t.id === open);
    assert.ok(queued && !('finished' in queued), 'only Live tickets carry the mark');
  } finally { r.done(); }
});

/**
 * File a classed ticket in alpha `filedDaysAgo` before `now`, queue it, and
 * move it Live `liveDaysAgo` ago with `outcome` (or leave it open with null).
 * Two hours in Building on the way, so it has working time.
 */
function classedTicket(r, { type = null, startedBy = null, outcome = null, filedDaysAgo = 10, liveDaysAgo = null, project = 'alpha' } = {}) {
  r.clock.moveTo(r.now - filedDaysAgo * DAY);
  const { id } = r.store.fileTicket({ project, actor: r.loop.id, name: `${type ?? 'no type'} ${outcome ?? 'open'}`, status: 'queued', type, startedBy });
  r.clock.moveTo(r.now - filedDaysAgo * DAY + 60 * 60_000);
  r.store.changeTicket(id, { actor: r.loop.id, status: 'building' });
  r.clock.moveTo(r.now - filedDaysAgo * DAY + 3 * 60 * 60_000);
  r.store.changeTicket(id, { actor: r.loop.id, status: 'in review' });
  if (liveDaysAgo != null) {
    r.clock.moveTo(r.now - liveDaysAgo * DAY);
    r.store.changeTicket(id, { actor: r.loop.id, status: 'live', ...(outcome ? { outcome } : {}) });
  }
  return id;
}

test('Reporting by type: a ticket that ended Won\'t do, Duplicate or Test is not finished anywhere; it is counted apart by its ending', () => {
  const r = reportingStore();
  try {
    classedTicket(r, { type: 'feature', liveDaysAgo: 2, outcome: 'done' });
    classedTicket(r, { type: 'feature', liveDaysAgo: 2 });
    classedTicket(r, { type: 'feature', liveDaysAgo: 2, outcome: 'wont-do' });
    classedTicket(r, { type: 'fix', liveDaysAgo: 20, outcome: 'duplicate' });
    classedTicket(r, { type: 'operational', liveDaysAgo: 3, outcome: 'test' });
    const rep = reportsOf(r.store, { now: r.now });
    assert.deepEqual(rep.finished, { week: 2, month: 2, all: 2 }, 'Done, and no ending recorded');
    assert.equal(rep.flow.all.finished, 2, 'flow counts only the finished ones');
    assert.equal(rep.humanHours.all.finished, 2);
    assert.deepEqual(rep.byType.feature.finished, { week: 2, month: 2, all: 2 });
    assert.deepEqual(rep.byType.fix.finished, { week: 0, month: 0, all: 0 });
    assert.deepEqual(rep.notFinished, {
      'wont-do': { week: 1, month: 1, all: 1 },
      duplicate: { week: 0, month: 1, all: 1 },
      test: { week: 1, month: 1, all: 1 },
    });
    assert.deepEqual(rep.endings.map((e) => e.label), ["Won't Do", 'Duplicate', 'Test']);
    assert.deepEqual(rep.started, { week: 0, month: 5, all: 5 }, 'every one was still started');
  } finally { r.done(); }
});

test('Reporting by type: started and finished per type, a ticket with no type counted as No Type Yet, never guessed', () => {
  const r = reportingStore();
  try {
    classedTicket(r, { type: 'feature', liveDaysAgo: 2 });
    classedTicket(r, { type: 'feature', filedDaysAgo: 40, liveDaysAgo: 35 });
    classedTicket(r, { type: 'fix', filedDaysAgo: 3 });
    classedTicket(r, { type: 'documentation', liveDaysAgo: 1 });
    classedTicket(r, { liveDaysAgo: 1 });
    const rep = reportsOf(r.store, { now: r.now });
    assert.deepEqual(rep.types, REPORT_TYPES.map(({ key, label }) => ({ key, label })));
    assert.deepEqual(rep.types.map((k) => k.label), ['Feature', 'Fix', 'Operational', 'Documentation', 'UX', 'No Type Yet']);
    assert.deepEqual(rep.byType.feature, { started: { week: 0, month: 1, all: 2 }, finished: { week: 1, month: 1, all: 2 } });
    assert.deepEqual(rep.byType.fix, { started: { week: 1, month: 1, all: 1 }, finished: { week: 0, month: 0, all: 0 } });
    assert.deepEqual(rep.byType.documentation.finished, { week: 1, month: 1, all: 1 });
    assert.deepEqual(rep.byType.none.finished, { week: 1, month: 1, all: 1 });
    assert.deepEqual(rep.byType.operational.started, { week: 0, month: 0, all: 0 });
    const sum = (key) => Object.values(rep.byType).reduce((n, k) => n + k.finished[key], 0);
    for (const range of REPORT_RANGES) assert.equal(sum(range.key), rep.finished[range.key], `${range.key}: the types add up to the whole`);
  } finally { r.done(); }
});

test('Reporting efficiency: only a move from In review to Rework is a send-back; Needs your input and Building ones are not (SP-828)', () => {
  const r = reportingStore();
  try {
    // Moved to Rework from Needs your input, and from Building: neither is sent back (the first did need an answer).
    r.ticket('alpha', 6, [5, 'needs your input'], [4, 'rework'], [3, 'building'], [2, 'live']);
    r.ticket('alpha', 6, [5, 'building'], [4, 'rework'], [3, 'building'], [2, 'live']);
    // Sent back by review twice: one task in Tasks Sent Back, in the Twice row.
    r.ticket('alpha', 6, [5, 'building'], [4.5, 'in review'], [4, 'rework'], [3, 'building'], [2.5, 'in review'], [2, 'rework'], [1.5, 'building'], [1, 'live']);
    // Only waited in Ready to launch: counts as never needing an answer.
    r.ticket('alpha', 6, [5, 'ready to launch'], [1, 'live']);
    for (const type of [undefined, 'feature', 'fix']) {
      const week = reportsOf(r.store, { now: r.now, ...(type ? { type } : {}) }).efficiency.week;
      assert.equal(week.tasksFinished, 4, `type ${type}: every type`);
      assert.deepEqual([week.sentBack.count, week.sentBack.of, week.sentBack.share], [1, 4, 0.25], `type ${type}: one task sent back by review`);
      assert.deepEqual([week.noAnswer.count, week.noAnswer.share], [3, 0.75], `type ${type}: three never entered Needs your input`);
      assert.deepEqual(week.sentBackTimes.map((x) => [x.label, x.tasks]), [['Never', 3], ['Once', 0], ['Twice', 1], ['3 Times', 0], ['4 or More', 0]]);
    }
    const empty = reportingStore();
    try {
      const none = reportsOf(empty.store, { now: empty.now }).efficiency.week;
      assert.equal(none.tasksFinished, 0);
      for (const key of ['liveWithinDay', 'noAnswer', 'sentBack']) assert.deepEqual([none[key].share, none[key].previous], [null, null], `${key}: nothing finished is null, never NaN or Infinity`);
      assert.ok(none.sentBackTimes.every((x) => x.tasks === 0 && x.share === null));
    } finally { empty.done(); }
  } finally { r.done(); }
});

test('Reporting efficiency: the Sent Back table has five rows, 4 and 5 send-backs both in 4 or More, and adds up (SP-828)', () => {
  const r = reportingStore();
  try {
    const sendBack = (times) => {
      const moves = [];
      for (let i = 0; i < times; i += 1) moves.push([5 - i * 0.4, 'in review'], [4.8 - i * 0.4, 'rework'], [4.7 - i * 0.4, 'building']);
      r.ticket('alpha', 6, ...moves, [1, 'live']);
    };
    for (const times of [0, 0, 1, 2, 3, 4, 5]) sendBack(times);
    const week = reportsOf(r.store, { now: r.now }).efficiency.week;
    assert.deepEqual(week.sentBackTimes.map((x) => x.tasks), [2, 1, 1, 1, 2]);
    assert.equal(week.sentBackTimes.reduce((n, x) => n + x.tasks, 0), week.tasksFinished, 'the rows add up to the tasks finished');
    assert.equal(week.sentBackTimes.slice(1).reduce((n, x) => n + x.tasks, 0), week.sentBack.count, 'Once and up add up to Tasks Sent Back');
  } finally { r.done(); }
});

test('Reporting by type: who started what finished, the operator, a client or an agent session, Not Recorded where none', () => {
  const r = reportingStore();
  try {
    classedTicket(r, { type: 'feature', startedBy: 'operator', liveDaysAgo: 2 });
    classedTicket(r, { type: 'feature', startedBy: 'operator', liveDaysAgo: 2 });
    classedTicket(r, { type: 'fix', startedBy: 'client', liveDaysAgo: 2 });
    classedTicket(r, { type: 'operational', startedBy: 'agent', liveDaysAgo: 2 });
    classedTicket(r, { type: 'feature', startedBy: 'agent', filedDaysAgo: 2 });
    const rep = reportsOf(r.store, { now: r.now });
    assert.deepEqual(rep.starters, REPORT_STARTERS.map(({ key, label }) => ({ key, label })));
    assert.deepEqual(rep.starters.map((k) => k.label), ['Operator', 'Client', 'Agent Session', 'Not Recorded']);
    assert.deepEqual(Object.fromEntries(Object.entries(rep.startedBy).map(([k, v]) => [k, v.week])), { operator: 2, client: 1, agent: 1, none: 0 });
    const features = reportsOf(r.store, { now: r.now, type: 'feature' });
    assert.deepEqual(Object.fromEntries(Object.entries(features.startedBy).map(([k, v]) => [k, v.week])), { operator: 2, client: 0, agent: 0, none: 0 });
  } finally { r.done(); }
});

test('Reporting efficiency: Live Within a Day just inside and just past 24 hours, and a task never Queued (SP-828)', () => {
  const r = reportingStore();
  try {
    const at = (hoursAgo) => hoursAgo / 24;
    // Queued at filing, Live 23h59m and 24h01m later; an imported ticket filed straight into Live was never Queued.
    r.filedAs('queued', 'alpha', at(30), [at(30 - 23.98), 'live']);
    r.filedAs('queued', 'alpha', at(30), [at(30 - 24.02), 'live']);
    r.filedAs('live', 'alpha', 3);
    const week = reportsOf(r.store, { now: r.now }).efficiency.week;
    assert.equal(week.tasksFinished, 3);
    assert.deepEqual([week.liveWithinDay.count, week.liveWithinDay.of, week.liveWithinDay.share], [1, 2, 0.5], 'never-Queued is left out of both sides');
  } finally { r.done(); }
});

test('Reporting efficiency: the figure compares with the stretch just before, and stands alone for All Time and a too-young project (SP-828)', () => {
  const r = reportingStore();
  try {
    // Previous week (8 to 14 days ago): two finished, one needing an answer. This week: two finished, neither needing one.
    r.ticket('alpha', 40, [13, 'needs your input'], [12, 'live']);
    r.ticket('alpha', 40, [11, 'building'], [10, 'live']);
    r.ticket('alpha', 40, [3, 'building'], [2, 'live']);
    r.ticket('alpha', 40, [3, 'building'], [1.5, 'live']);
    const rep = reportsOf(r.store, { now: r.now });
    assert.equal(rep.efficiency.week.noAnswer.share, 1);
    assert.equal(rep.efficiency.week.noAnswer.previous, 0.5, 'up: 100% against 50%');
    assert.equal(rep.efficiency.all.noAnswer.previous, null, 'All Time has no earlier period');
    assert.equal(rep.efficiency.week.sentBack.previous, 0, 'none sent back before: down or same, never missing');
    const down = reportingStore();
    try {
      down.ticket('alpha', 40, [3, 'building'], [2, 'live']);
      down.ticket('alpha', 40, [11, 'building'], [10, 'live']);
      down.ticket('alpha', 40, [12, 'building'], [9, 'live']);
      down.ticket('alpha', 40, [9.5, 'needs your input'], [9, 'live']);
      down.ticket('alpha', 40, [4, 'needs your input'], [2, 'live']);
      const e = reportsOf(down.store, { now: down.now }).efficiency.week;
      assert.deepEqual([e.noAnswer.share, e.noAnswer.previous], [0.5, 2 / 3], 'down: 50% against 66.7%');
      const same = reportsOf(down.store, { now: down.now }).efficiency.week.sentBack;
      assert.deepEqual([same.share, same.previous], [0, 0], 'same');
    } finally { down.done(); }
    const young = reportingStore();
    try {
      young.ticket('alpha', 9, [3, 'building'], [2, 'live']);
      const e = reportsOf(young.store, { now: young.now }).efficiency.week;
      assert.equal(e.noAnswer.share, 1);
      assert.equal(e.noAnswer.previous, null, 'the earlier week began before the first task was filed');
    } finally { young.done(); }
    const custom = reportsOf(r.store, { now: r.now, custom: { from: r.now - 6 * DAY, to: r.now } }).custom.efficiency;
    assert.equal(custom.noAnswer.previous, 0.5, 'a picked range compares with the stretch of its length before it');
  } finally { r.done(); }
});

test('Reporting by type: picking a type narrows every figure but the split by type, the efficiency and the conflicts', () => {
  const r = reportingStore();
  try {
    classedTicket(r, { type: 'feature', liveDaysAgo: 2 });
    classedTicket(r, { type: 'operational', liveDaysAgo: 2 });
    classedTicket(r, { type: 'operational', filedDaysAgo: 3 });
    classedTicket(r, { type: 'operational', liveDaysAgo: 2, outcome: 'wont-do' });
    const all = reportsOf(r.store, { now: r.now });
    const op = reportsOf(r.store, { now: r.now, type: 'operational' });
    assert.equal(all.type, null);
    assert.equal(op.type, 'operational');
    assert.equal(op.finished.week, 1);
    assert.deepEqual(op.started, { week: 1, month: 3, all: 3 }, 'the three operational ones, the dropped one too');
    assert.equal(op.flow.week.finished, 1);
    assert.equal(op.humanHours.week.finished, 1);
    assert.equal(op.notFinished['wont-do'].week, 1);
    assert.equal(op.open.find((o) => o.status === 'In review').count, 1);
    assert.equal(all.open.find((o) => o.status === 'In review').count, 1);
    assert.ok(op.timeSplit.all.tickets.every((t) => !/^feature/.test(t.name)), 'only operational tickets in the time split');
    assert.ok(op.timeSplit.all.total < all.timeSplit.all.total);
    assert.deepEqual(op.byType, all.byType, 'the split by type is over every type');
    assert.deepEqual(op.efficiency, all.efficiency);
    assert.deepEqual(op.conflicts, all.conflicts);
    const feature = reportsOf(r.store, { now: r.now, type: 'feature' });
    assert.equal(feature.finished.week, 1);
    assert.equal(feature.notFinished['wont-do'].week, 0);
    assert.equal(reportsOf(r.store, { now: r.now, type: 'none' }).finished.all, 0);
  } finally { r.done(); }
});

test('Reporting is in the header after Tasks and Topics, served at /reporting, and its figures need a sign-in; the demo holds finished tasks', async () => {
  const html = readFileSync(WEB('index.html'), 'utf8');
  assert.match(html, /<a href="\/tasks" data-nav="tasks">Tasks<\/a>\s*<a href="\/topics" data-nav="topics">Topics<\/a>\s*<a href="\/reporting" data-nav="reporting">Reporting<\/a>/);
  const f = await fixture();
  try {
    const page = await f.call('GET', '/reporting', { token: null });
    assert.equal(page.status, 200);
    assert.equal(page.text, html);
    assert.equal((await f.call('GET', '/reports', { token: null })).status, 401);
    assert.equal((await f.call('GET', '/reports?project=alpha', { token: null })).status, 401);
    const all = await f.call('GET', '/reports');
    assert.equal(all.status, 200);
    // The board's Live column is what "all time" finished counts.
    const live = (slug) => f.store.listTickets(slug, { status: 'live' }).length;
    assert.equal(all.body.finished.all, live('alpha') + live('beta'));
    assert.ok(all.body.finished.all >= 7, 'the demo files finished tasks over the last month');
    const alpha = await f.call('GET', '/reports?project=alpha');
    assert.equal(alpha.body.project, 'alpha');
    assert.equal(alpha.body.finished.all, live('alpha'));
    assert.equal((await f.call('GET', '/reports?project=no-such-thing')).status, 404);
  } finally { await f.cleanup(); }
});

test('Reporting: Task Productivity opens with the Key Performance Indicators pod: four figures in a 2x2 grid, the old Started / Finished / Growth Rate table gone (SP-517)', () => {
  const app = pageScript();
  const fn = app.slice(app.indexOf('async function drawReporting('));
  const page = fn.slice(fn.indexOf('<h1>Reporting</h1>'));
  const firstHeading = page.match(/<h2>([^<]*)<\/h2>/);
  assert.equal(firstHeading[1], 'Task Productivity');
  assert.doesNotMatch(app, /Tasks Finished and Started/);
  assert.doesNotMatch(app, /Growth Rate|growthCell|table\('productivity'/, 'Growth Rate left the page with the table');
  assert.doesNotMatch(app, /<p class="quiet">Tasks Completed:/, 'the long paragraph is gone: the popups explain each figure');
  assert.match(fn, /\$\{sectionHead\(3, 'Key Performance Indicators'\)\}/);
  // The figures, in order, run here against a timeframe's answer.
  const start = fn.indexOf('const kpiFigures');
  const src = fn.slice(start, fn.indexOf('const kpiKeys'));
  const drawFigures = new Function('f', 'escapeHtml', 'quiet', 'hoursOf', 'WEEKLY_CODER_HOURS', 'commas', 'r = {}', `${src}\nreturn kpiFigures;`);
  const drawDerived = new Function('f', 'escapeHtml', 'quiet', 'hoursOf', 'WEEKLY_CODER_HOURS', 'commas', 'r = {}', `${src}\nreturn kpiDerived;`);
  const quiet = (t) => `<span class="quiet">${t}</span>`;
  const hoursOf = (n) => `${Number(n)} hour${Number(n) === 1 ? '' : 's'}`;
  const esc = (t) => String(t);
  const commas = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 20 });
  const answer = (hours, estimated) => ({ finished: 7, byType: { feature: { finished: 3 } }, humanHours: { hours, estimated, days: 30 } });
  assert.deepEqual(drawFigures(answer(120, 4), esc, quiet, hoursOf, 40, commas), [
    ['Tasks<br>Completed', '7'], ['Features<br>Completed', '3'], ['Human Hours', '120'], ['FT Coders', '0.7'],
  ]);
  const none = drawFigures(answer(null, 0), esc, quiet, hoursOf, 40, commas);
  assert.equal(none[2][1], '<span class="quiet">no estimates yet</span>');
  assert.equal(none[3][1], '<span class="quiet">no estimates yet</span>');
  // Thousands get commas, decimals stay as they are (SP-558).
  const big = drawFigures({ finished: 1234, byType: { feature: { finished: 56789 } }, humanHours: { hours: 12345, estimated: 4, days: 30 } }, esc, quiet, hoursOf, 40, commas);
  assert.deepEqual(big.slice(0, 3).map((x) => x[1]), ['1,234', '56,789', '12,345']);
  assert.doesNotMatch(big[3][1], /hour/);
  // The Human Hours figure is a whole number, rounded to the nearest (SP-569).
  for (const [hours, shown] of [[123.5, '124'], [1.2, '1'], [12345.4, '12,345']]) assert.equal(drawFigures(answer(hours, 4), esc, quiet, hoursOf, 40, commas)[2][1], shown);
  assert.deepEqual(drawFigures(null, esc, quiet, hoursOf, 40, commas) ?? [], [], 'a range the server could not be asked for draws no figures');
  // The second row (SP-556), and its divide-by-zero cases.
  assert.deepEqual(drawDerived(answer(120, 4), esc, quiet, hoursOf, 40, commas), [['% Features', '43%'], ['Human Hours / Feature', '40'], ['Weekly Hours / FT Coder', '40']]);
  const q = (t) => `<span class="quiet">${t}</span>`;
  const noTask = drawDerived({ finished: 0, byType: { feature: { finished: 0 } }, humanHours: { hours: null, estimated: 0, days: 30 } }, esc, quiet, hoursOf, 40, commas);
  assert.equal(noTask[0][1], q('no task finished'));
  assert.equal(noTask[1][1], q('no feature finished'));
  assert.equal(noTask[2][1], '40', 'always 40');
  const noHours = drawDerived(answer(null, 0), esc, quiet, hoursOf, 40, commas);
  assert.equal(noHours[1][1], q('no estimates yet'));
  assert.deepEqual(drawDerived(null, esc, quiet, hoursOf, 40, commas), []);
  // Different numbers for the two ratios, so a mix-up with the fixed 40 would fail: 90 hours / 3 features = 30, 3 of 7 = 43%.
  const ninety = { finished: 7, byType: { feature: { finished: 3 } }, humanHours: { hours: 90, estimated: 4, days: 30 } };
  assert.deepEqual(drawDerived(ninety, esc, quiet, hoursOf, 40, commas, { type: '' }), [['% Features', '43%'], ['Human Hours / Feature', '30'], ['Weekly Hours / FT Coder', '40']]);
  // With a Type picked the two ratios mix sets of tasks, so they show a quiet note; the fixed 40 stays.
  assert.deepEqual(drawDerived(ninety, esc, quiet, hoursOf, 40, commas, { type: 'fix' }), [['% Features', q('every type only')], ['Human Hours / Feature', q('every type only')], ['Weekly Hours / FT Coder', '40']]);
  for (const row of [noTask, noHours]) for (const [, v] of row) assert.doesNotMatch(v, /NaN|Infinity/);
  const css = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.kpi-grid \{ display: grid; grid-template-columns: repeat\(8,/, 'eight half-columns: each top figure spans two');
  assert.match(css, /\.kpi \{ grid-column: span 2; \}/);
  assert.match(css, /\.kpi \{ display: grid; grid-row: span 2; grid-template-rows: subgrid; row-gap: var\(--space-1\); \}/, 'headings share one row, figures the next');
  assert.match(css, /\.kpi dt \{ align-self: end; \}/, 'headings line up along their bottoms');
  assert.match(css, /\.kpi-derived:nth-child\(5\) \{ grid-column: 1 \/ span 2; \}/);
  assert.match(css, /\.kpi-derived:nth-child\(6\) \{ grid-column: 3 \/ span 2; \}/);
  assert.match(css, /\.kpi-derived:nth-child\(7\) \{ grid-column: 5 \/ span 2; \}/);
  assert.match(css, /\.kpi-derived \{ justify-self: end; translate: calc\(50% \+ var\(--space-4\) \/ 2\); \}/, 'centred on the gap: right edge plus half the gap');
  assert.match(css, /\.kpi-derived \{ justify-self: stretch; translate: none; \}/, 'no offset when stacked');
  assert.match(css, /@media \(max-width: 700px\) \{[^\n]*\.kpi, \.kpi-derived:nth-child\(n\), \.kpi-cost:nth-child\(n\) \{ grid-column: auto; \}/, 'the three stack on a narrow window');
  assert.match(css, /\.kpi\.kpi-derived dt, \.kpi\.kpi-cost dt \{ font-size: var\(--text-base\); \}/, 'the cost row is sized like the second');
  assert.match(css, /\.kpi-cost:nth-child\(8\) \{ grid-column: 3 \/ span 2; \}/, 'centred on the second row\'s first gap, no offset');
  assert.match(css, /\.kpi-cost:nth-child\(9\) \{ grid-column: 5 \/ span 2; \}/);
  assert.match(css, /@media \(max-width: 700px\) \{[^\n]*\.kpi-grid \{ grid-template-columns: repeat\(2,/, 'two columns on a narrow window');
  assert.match(css, /\.kpi dt \{[^}]*font-size: var\(--text-lg\); font-weight: 700/);
  assert.match(css, /\.kpi dd \{[^}]*font-size: var\(--text-4xl\); font-weight: 700/);
  assert.match(css, /\.kpi \{ text-align: center; \}/, 'each figure is centred');
  assert.match(css, /\.kpi-open \{[^}]*text-align: center/, 'the label button is centred too');
  assert.match(css, /--kpi-gradient-from: #6699ff;/);
  assert.match(css, /--kpi-pod-padding: 20px;/);
  assert.match(css, /\.kpi-pod \{[^}]*padding: var\(--kpi-pod-padding\)/, 'the box padding is the named 20px');
  assert.match(css, /\.kpi-pod \.section-head \{ margin: 0 0 var\(--space-5\); justify-content: center; \}/, 'more room under the heading, which sits centred with its i');
  assert.match(css, /\.kpi-pod \.section-head > h3 \{ font-size: var\(--text-pod-heading\); \}/, 'the pod heading is at the pod-heading size');
  assert.match(css, /\.kpi-pod \{[^}]*flex: 0 0 auto;[^}]*border: 1px solid var\(--navy\); border-radius: var\(--radius-container\); background: linear-gradient\(to bottom, var\(--kpi-gradient-from\), var\(--bg-surface\)\)/);
});

test('Reporting: a custom range counts tasks started and finished on its start and end dates, not the day before or after (SP-240)', () => {
  const r = reportingStore();
  try {
    const at = (iso) => Date.parse(iso);
    const fileAt = (iso, status = 'queued') => {
      r.clock.moveTo(at(iso));
      return r.store.fileTicket({ project: 'alpha', actor: r.loop.id, name: `filed ${iso}`, status }).id;
    };
    const finishAt = (iso) => {
      const id = fileAt('2026-10-01T12:00:00Z');
      r.clock.moveTo(at(iso));
      r.store.changeTicket(id, { actor: r.loop.id, status: 'live' });
    };
    // The range: the whole of Oct 10 to the whole of Oct 15.
    const custom = { from: at('2026-10-10T00:00:00Z'), to: at('2026-10-15T23:59:59.999Z') };
    fileAt('2026-10-10T00:00:00Z');
    fileAt('2026-10-15T23:00:00Z');
    fileAt('2026-10-09T23:00:00Z');
    fileAt('2026-10-16T01:00:00Z');
    finishAt('2026-10-10T01:00:00Z');
    finishAt('2026-10-15T23:00:00Z');
    finishAt('2026-10-09T23:00:00Z');
    finishAt('2026-10-16T01:00:00Z');
    const rep = reportsOf(r.store, { now: r.now, custom });
    const { from, to, started, finished, days } = rep.custom;
    const totals = { from, to, started, finished };
    assert.deepEqual(totals, { from: '2026-10-10T00:00:00.000Z', to: '2026-10-15T23:59:59.999Z', started: 2, finished: 2 });
    assert.equal(days.length, 6, 'one day each, Oct 10 to Oct 15 (SP-368)');
    // The fixed ranges are counted as before, and with no range there is no custom figure.
    const plain = reportsOf(r.store, { now: r.now });
    assert.equal('custom' in plain, false);
    assert.deepEqual(rep.started, plain.started);
    assert.deepEqual(rep.finished, plain.finished);
    // One project only: beta has none of them.
    const beta = reportsOf(r.store, { project: 'beta', now: r.now, custom }).custom;
    assert.deepEqual({ from: beta.from, to: beta.to, started: beta.started, finished: beta.finished }, { ...totals, started: 0, finished: 0 });
    assert.ok(beta.days.every((d) => d.started === 0 && d.finished === 0));
  } finally { r.done(); }
});

test('Reporting: the custom range splits started and finished by day, one entry per day in order, adding up to the totals (SP-368)', () => {
  const r = reportingStore();
  try {
    const at = (iso) => Date.parse(iso);
    const fileAt = (iso) => {
      r.clock.moveTo(at(iso));
      return r.store.fileTicket({ project: 'alpha', actor: r.loop.id, name: `filed ${iso}`, status: 'queued' }).id;
    };
    // Three days in the range, Oct 10 to Oct 14, and one outside it.
    const a = fileAt('2026-10-10T03:00:00Z');
    fileAt('2026-10-12T12:00:00Z');
    fileAt('2026-10-12T13:00:00Z');
    fileAt('2026-10-14T23:59:00Z');
    fileAt('2026-10-15T01:00:00Z');
    r.clock.moveTo(at('2026-10-12T20:00:00Z'));
    r.store.changeTicket(a, { actor: r.loop.id, status: 'live' });
    const custom = { from: at('2026-10-10T00:00:00Z'), to: at('2026-10-14T23:59:59.999Z') };
    const rep = reportsOf(r.store, { now: r.now, custom });
    // Each day also lists the tasks behind its bars (SP-784): the lists are as long as the numbers.
    for (const d of rep.custom.days) {
      assert.equal(d.tasks.started.length, d.started);
      assert.equal(d.tasks.finished.length, d.finished);
    }
    assert.deepEqual(rep.custom.days[0].tasks.started, [{ id: a, name: 'filed 2026-10-10T03:00:00Z', type: 'none', status: 'live', project: 'alpha' }]);
    assert.deepEqual(rep.custom.days[2].tasks.finished.map((t) => t.id), [a], 'a task finished on a day is in that day\'s Finished list');
    assert.deepEqual(rep.custom.days.map(({ tasks, ...d }) => d), [
      { day: '2026-10-10T00:00:00.000Z', started: 1, finished: 0 },
      { day: '2026-10-11T00:00:00.000Z', started: 0, finished: 0 },
      { day: '2026-10-12T00:00:00.000Z', started: 2, finished: 1 },
      { day: '2026-10-13T00:00:00.000Z', started: 0, finished: 0 },
      { day: '2026-10-14T00:00:00.000Z', started: 1, finished: 0 },
    ]);
    const sum = (k) => rep.custom.days.reduce((n, d) => n + d[k], 0);
    assert.equal(sum('started'), rep.custom.started);
    assert.equal(sum('finished'), rep.custom.finished);
    assert.equal(rep.custom.started, 4, 'the one filed Oct 15 is outside the range');
    // A range across a clock change (an hour longer) still has one entry per date, the last one taking the spare hour.
    const longer = reportsOf(r.store, { now: r.now, custom: { from: custom.from, to: custom.to + 3_600_000 } });
    assert.equal(longer.custom.days.length, 5);
    assert.equal(longer.custom.days.reduce((n, d) => n + d.started, 0), longer.custom.started);
  } finally { r.done(); }
});

test('Reporting: a bar chart sits right of the Key Performance Indicators pod, drawn from the timeframe\'s days and gone on a bad range (SP-368, SP-496)', () => {
  const app = pageScript();
  const fn = app.slice(app.indexOf('async function drawReporting('), app.indexOf('function productivityChart('));
  // Its place: one row, the figures first, the chart after it; the title and pickers above, the report tables below.
  assert.match(fn, /<div class="report-head"><div class="report-title"><h1>Reporting<\/h1><\/div>\s*<div class="report-bar"><form class="report-scope">/);
  assert.match(fn, /<\/form>\$\{canFilm \? filmButtonHtml\(\) : ''\}<\/div><\/div>\s*\$\{canFilm \? filmPlayerHtml\(\) : ''\}\s*\$\{scopeNote\}\s*<p class="quiet custom-range-note"[^\n]*\s*<h2>Task Productivity<\/h2>\s*<div class="productivity-row">/);
  assert.match(fn, /<\/figure>\s*<\/div>\s*<dialog class="kpi-details day-details"[^\n]*<\/dialog>\s*<div class="reporting-columns">\s*<div class="reporting-main">\s*<div class="report-cards">\s*<section class="report-card tile-type">\s*\$\{sectionHead\(2, 'By Type'\)\}/);
  assert.match(fn, /<div class="productivity-row">\s*\$\{kpiPod\}\s*<figure class="productivity-chart"\$\{f \? '' : ' hidden'\}>\$\{f \? productivityChart\(f\.days, chartFrom, chartOff, marksOf\(annotationRead\?\.list\)\) : ''\}<\/figure>\s*<\/div>/);
  assert.match(fn, /const f = r\.custom \?\? null;/, 'the figures are the timeframe\'s: empty on a range the server could not be asked for');
  const css = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.productivity-row \{ display: flex; align-items: stretch;/);
  assert.match(css, /\.productivity-chart \{[^}]*flex: 1 1 0; min-width: 0;/, 'fills the rest of the row');
  assert.match(css, /@media \(max-width: 1150px\) \{[^\n]*\.productivity-chart \{ flex-basis: 100%;/, 'drops below on a narrow window');

  // The chart itself, run here.
  const chartSrc = app.slice(app.indexOf('function productivityChart('), app.indexOf('/** A share as a figure'));
  const helpers = app.slice(app.indexOf('function localDay('), app.indexOf('function dayLabel('));
  const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const productivityChart = new Function('escapeHtml', `${helpers}\n${chartSrc}\nreturn productivityChart;`)(escapeHtml);
  const days = [
    { day: 'x', started: 3, finished: 1 },
    { day: 'x', started: 0, finished: 0 },
    { day: 'x', started: 1, finished: 2 },
  ];
  const svg = productivityChart(days, '2026-11-14');
  assert.match(svg, /<button type="button" class="key started" data-series="created" aria-pressed="true">Tasks Created<\/button><button type="button" class="key finished" data-series="finished" aria-pressed="true">Tasks Finished<\/button>/);
  const noCreated = productivityChart(days, '2026-11-14', { started: true });
  assert.match(noCreated, /class="key started off" data-series="created" aria-pressed="false"/);
  assert.doesNotMatch(noCreated, /class="bar started"|bar-hit started/, 'a hidden series draws no bars, counts or glow');
  assert.equal((noCreated.match(/<rect class="bar finished"/g) ?? []).length, 2);
  assert.match(noCreated, /<rect class="bar finished" x="[\d.]+" y="[\d.]+" width="149\.97"/, 'the shown bars are twice the usual width (usual 74.99)');
  assert.match(noCreated, /<div class="chart-scale"><span class="chart-label">2<\/span>/, 'the scale follows the shown series');
  const noFinished = productivityChart(days, '2026-11-14', { finished: true });
  assert.doesNotMatch(noFinished, /bar finished|bar-hit finished/);
  assert.match(noFinished, /<div class="chart-scale"><span class="chart-label">3<\/span>/);
  const none = productivityChart(days, '2026-11-14', { started: true, finished: true });
  assert.doesNotMatch(none, /<rect class="bar /);
  assert.match(none, /chart-axis/, 'both off keeps the frame, axis and dates');
  assert.match(none, /aria-pressed="false"[^]*aria-pressed="false"/);
  assert.match(css, /\.productivity-chart \.key\.off::before \{ background: var\(--key-off-fill\)/, 'an off bullet keeps its own pale fill, not a border colour');
  assert.match(svg, /<span class="chart-title">Tasks by Day<\/span>/);
  assert.match(svg, /<svg class="chart chart-plot" viewBox="0 0 600 100" preserveAspectRatio="none"/);
  assert.match(svg, /<div class="chart-scale"><span class="chart-label">3<\/span><span class="chart-label">0<\/span><\/div>/, 'the scale tops out at the tallest bar, as text outside the stretched plot');
  assert.match(css, /\.productivity-chart \{ display: flex; flex-direction: column;/, 'the chart box is a column, so the chart takes the height left under the caption');
  assert.match(css, /\.productivity-chart \.chart-body \{ flex: 1 1 auto; display: grid;[^}]*min-height: 9rem;/, 'fills the box, with a floor on a narrow window');
  assert.match(css, /svg\.chart-plot \{ grid-area: 1 \/ 2; height: 100%; min-height: 7rem; \}/);
  assert.match(css, /svg\.chart-counts \{ grid-area: 1 \/ 2;/, 'the counts layer sits in the same grid cell as the plot, and the plot is placed explicitly so grid auto-placement cannot push it out of row 1');
  assert.equal((svg.match(/<rect class="bar started"/g) ?? []).length, 2, 'a day with none draws no bar');
  assert.equal((svg.match(/<rect class="bar finished"/g) ?? []).length, 2);
  const nov14 = new Date(2026, 10, 14, 12).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const nov16 = new Date(2026, 10, 16, 12).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  assert.ok(svg.includes(`<title>${nov14}: 3 created</title>`), 'each bar says its day and count on hover');
  assert.ok(svg.includes(`>${nov14}</text>`) && svg.includes(`>${nov16}</text>`), 'the first and last dates are under the bars');
  const plotSvg = svg.slice(svg.indexOf('chart-plot'), svg.indexOf('chart-counts'));
  assert.doesNotMatch(plotSvg, /<text/, 'no count text is drawn in the stretched plot, where it would be squashed');
  assert.equal((svg.match(/<g class="bar-hit (started|finished)" tabindex="0" role="button" data-day="\d" data-series="(created|finished)" aria-label="[^"]*, open details" aria-haspopup="dialog">/g) ?? []).length, 4, 'each bar has its own hover layer, a button the keyboard reaches');
  assert.ok(svg.includes(`aria-label="${nov14}: 3 created, open details"`), 'a bar is named by its day and count');
  assert.match(svg, /<svg class="chart chart-counts">/, 'the counts sit in an unstretched layer');
  assert.match(svg, /<text class="bar-count" x="[\d.]+%" y="[\d.]+%" dy="-4" text-anchor="middle">3<\/text>/, 'a count sits just above its bar, placed by percentage');
  assert.match(css, /\.productivity-chart \.bar-count \{ visibility: hidden;/, 'a count is hidden until its bar is hovered');
  assert.match(css, /\.bar-hit:hover \.bar-count, [^{]*\.bar-hit:hover \.glow \{ visibility: visible; \}/, 'and shown on hover');
  assert.match(css, /\.bar-hit\.started:hover \.glow \{ filter: drop-shadow\([^)]*var\(--navy\)\)/, 'the hovered bar glows in its own colour');
  assert.match(css, /\.bar-hit\.finished:hover \.glow \{ filter: drop-shadow\([^)]*var\(--status-ok\)\)/);
  assert.doesNotMatch(svg, /style=/, 'no inline style: the page CSP drops it');
  // SP-781: blue gradient pod, navy border, navy created bars, a bold centred top number, black ink readable at both ends.
  assert.match(css, /\.productivity-chart \{[^}]*border: 1px solid var\(--navy\)[^}]*background: linear-gradient\(to bottom, var\(--pod-bg\), var\(--brand-blue\)\)/);
  assert.match(css, /\.productivity-chart rect\.bar\.started \{ fill: var\(--navy\); \}/);
  assert.match(css, /\.productivity-chart rect\.bar \{ stroke: var\(--bg-surface\); stroke-width: 1;/, 'both kinds of bar have a white outline');
  assert.match(css, /--chart-top-size: calc\(var\(--text-sm\) \+ 2pt\);/);
  assert.match(css, /\.chart-scale \.chart-label:first-child \{[^}]*width: var\(--chart-title-width\); text-align: center; font-size: var\(--chart-top-size\); font-weight: 700;/);
  assert.match(css, /\.productivity-chart \.chart-title \{ display: inline-block; width: var\(--chart-title-width\); text-align: center;/, 'heading and top number share one centre');
  const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const token = (name) => css.match(new RegExp(`--${name}: (#[0-9a-fA-F]{6});`))[1];
  const ink = token('ink-primary');
  for (const bg of [token('pod-bg'), token('brand-blue')]) {
    const [hi, lo] = [lum(ink), lum(bg)].sort((a, b) => b - a);
    assert.ok((hi + 0.05) / (lo + 0.05) >= 4.5, `ink on ${bg} is at least 4.5 to 1`);
  }
  for (const rule of ['chart-key', 'key\\.off', 'chart-label', 'chart-empty']) assert.doesNotMatch(css.match(new RegExp(`\\.productivity-chart \\.${rule} \\{[^}]*\\}`))[0], /ink-secondary/, `${rule} is black`);
  assert.match(css, /\.productivity-chart \.chart-empty \{[^}]*color: var\(--ink-primary\)/, 'the empty line is black');
  assert.match(css, /\.productivity-chart \.chart-body \{[^}]*padding-top: calc\(var\(--chart-top-size\) \+ var\(--text-sm\) \+ var\(--space-3\)\)/, 'room for the top number and a hover count above the plot');
  assert.match(css, /svg\.dense rect\.bar \{ stroke: none; \}/, 'narrow bars drop the outline');
  const dayList = (n) => Array.from({ length: n }, (_, i) => ({ day: String(i), started: 1 + (i % 3), finished: 1 }));
  assert.match(productivityChart(dayList(365), '2026-01-01'), /class="chart chart-plot dense"/, 'a long range marks the plot dense');
  assert.doesNotMatch(productivityChart(dayList(30), '2026-01-01'), /chart-plot dense/);
  const empty = productivityChart([{ day: 'x', started: 0, finished: 0 }], '2026-11-14');
  assert.match(empty, /<p class="quiet chart-empty">No tasks created or finished in this range\.<\/p>/);
  assert.match(empty, /Tasks Created/, 'the frame and key stay');
  assert.doesNotMatch(empty, /<svg/);
  const seen = (html) => html.replace(/ class="[^"]*"/g, '');
  assert.doesNotMatch(seen(svg), /started/i, 'the chart says created, never started, anywhere a reader sees');
  assert.doesNotMatch(seen(empty), /started/i);
});

test('Reporting: one Timeframe dropdown with Start Date and End Date beside Project and Type; a preset fills the dates, a date picked makes it Custom Range (SP-240, SP-496)', () => {
  const app = pageScript();
  const fn = app.slice(app.indexOf('async function drawReporting('), app.indexOf('function pickerDay('));
  const bar = fn.slice(fn.indexOf('<form class="report-scope">'), fn.indexOf('</form>'));
  assert.match(bar, /<label class="timeframe-picker">Timeframe: <select id="report-timeframe">/);
  assert.match(bar, /<label class="date-picker">Start Date: <input type="date" id="report-from"/);
  assert.match(bar, /<label class="date-picker">End Date: <input type="date" id="report-to"/);
  assert.ok(bar.indexOf('report-type') < bar.indexOf('report-timeframe') && bar.indexOf('report-timeframe') < bar.indexOf('report-from') && bar.indexOf('report-from') < bar.indexOf('report-to'), 'Project, Type, Timeframe, Start Date, End Date');
  // A preset redraws with its dates; a date changed redraws as Custom Range; Project and Type keep what is picked.
  assert.match(fn, /timeframePicker\.value === 'custom' \? picked\(\) : timeframeOf\(timeframePicker\.value\)/);
  assert.match(fn, /redraw\(r\.project \?\? '', \{ \.\.\.picked\(\), preset: 'custom' \}, r\.type \?\? ''\)/);
  assert.match(fn, /redraw\(e\.target\.value, picked\(\), r\.type \?\? ''\)/, 'a project change keeps the timeframe');
  assert.match(fn, /redraw\(r\.project \?\? '', picked\(\), e\.target\.value\)/, 'a Type change keeps the timeframe');
  assert.match(fn, /if \(mine !== drawn\) return;/, 'the newest ask wins');
  // The helpers, run here: the presets, and the local-day edges sent to the server.
  const helpers = app.slice(app.indexOf('function pickerDay('), app.indexOf('function reportsPath('));
  const reportsPathFn = app.slice(app.indexOf('function reportsPath('));
  const body = reportsPathFn.slice(0, reportsPathFn.indexOf('\n}\n') + 3);
  const { TIMEFRAMES, timeframeOf, reportsPath, rangeProblem } = new Function(`${helpers}\n${body}\nreturn { TIMEFRAMES, timeframeOf, reportsPath, rangeProblem };`)();
  assert.deepEqual(TIMEFRAMES.map((t) => t.label), ['Last 7 Days', 'Last 30 Days', 'Last Quarter', 'All Time', 'Custom Range']);
  const today = new Date(2026, 10, 13, 15, 0);
  assert.deepEqual(timeframeOf('month', today), { preset: 'month', from: '2026-10-14', to: '2026-11-12' });
  assert.deepEqual(timeframeOf('week', today), { preset: 'week', from: '2026-11-06', to: '2026-11-12' });
  const first = new Date(2026, 11, 1);
  assert.equal(timeframeOf('week', first).to, '2026-11-30', 'on the first of a month, yesterday is in the month before');
  assert.equal(timeframeOf('month', first).to, '2026-11-30');
  assert.notEqual(timeframeOf('week', today).to, '2026-11-13');
  assert.notEqual(timeframeOf('month', today).to, '2026-11-13');
  assert.deepEqual(timeframeOf('quarter', today), { preset: 'quarter', from: '2026-08-15', to: '2026-11-13' }, '90 days ago and today');
  assert.deepEqual(timeframeOf('all', today), { preset: 'all', from: '', to: '' }, 'All Time empties the dates');
  // A range over two years is refused here, before the server is asked.
  assert.equal(rangeProblem({ from: '2024-01-01', to: '2025-12-31' }), null, '731 days counting both ends');
  assert.equal(rangeProblem({ from: '2024-01-01', to: '2026-01-01' }), 'Pick a range of two years or less.');
  assert.equal(rangeProblem({ from: '2020-01-01', to: '2026-12-01' }), 'Pick a range of two years or less.');
  assert.equal(rangeProblem({ from: '2026-12-01', to: '2026-11-01' }), 'The start date is after the end date.');
  assert.equal(rangeProblem({ from: '', to: '2026-11-01' }), 'Pick both a start date and an end date.');
  const path = new URL(`http://x${reportsPath('alpha', { preset: 'custom', from: '2026-10-14', to: '2026-11-13' })}`);
  assert.equal(path.searchParams.get('project'), 'alpha');
  assert.equal(path.searchParams.get('from'), new Date(2026, 9, 14, 0, 0, 0, 0).toISOString());
  assert.equal(path.searchParams.get('to'), new Date(2026, 10, 13, 23, 59, 59, 999).toISOString());
  assert.equal(reportsPath('', { from: '2026-11-14', to: '2026-11-13' }), '/reports', 'a start after the end is never asked for');
  assert.equal(reportsPath('', { from: '', to: '2026-11-13' }), '/reports');
  assert.equal(reportsPath('', { preset: 'all', from: '', to: '' }), '/reports?range=all', 'All Time asks for range=all, with no dates');
  assert.equal(reportsPath('alpha', timeframeOf('all'), 'fix'), '/reports?project=alpha&type=fix&range=all');
  // Changing the project or Type redraws through reportsPath with the pickers' range:
  // one over two years is left out, so the page still loads and the note shows.
  assert.equal(reportsPath('alpha', { from: '2020-01-01', to: '2026-12-01' }, 'fix'), '/reports?project=alpha&type=fix', 'a range over two years is never asked for');
  assert.ok(new URL(`http://x${reportsPath('', { from: '2024-01-01', to: '2025-12-31' })}`).searchParams.has('from'), 'exactly two years is asked for');
  assert.equal(new URL(`http://x${reportsPath('alpha', {}, 'operational')}`).searchParams.get('type'), 'operational', 'the Type picker rides along (SP-347)');
  assert.equal(reportsPath('', {}, ''), '/reports', 'every type asks for none');
});

test('Reporting growth: 4 started this week against 2 the week before is +100%, 2 against 4 is -50%, none before or too young says so (SP-241)', () => {
  const growthOf = (setup, project = null) => {
    const r = reportingStore();
    try {
      setup(r);
      return reportsOf(r.store, { project, now: r.now }).growth;
    } finally { r.done(); }
  };
  const many = (r, n, daysAgo) => { for (let i = 0; i < n; i += 1) r.ticket('alpha', daysAgo); };
  // An old ticket, so the project has the history to compare a whole week.
  const old = (r) => r.ticket('alpha', 400);
  const up = growthOf((r) => { old(r); many(r, 4, 3); many(r, 2, 10); });
  assert.deepEqual(up.week.started, { current: 4, previous: 2, change: 100, reason: null });
  const down = growthOf((r) => { old(r); many(r, 2, 3); many(r, 4, 10); });
  assert.deepEqual(down.week.started, { current: 2, previous: 4, change: -50, reason: null });
  const flat = growthOf((r) => { old(r); many(r, 3, 3); many(r, 3, 10); });
  assert.equal(flat.week.started.change, 0);
  const noneBefore = growthOf((r) => { old(r); many(r, 3, 3); });
  assert.deepEqual(noneBefore.week.started, { current: 3, previous: 0, change: null, reason: 'none-before' });
  // A project younger than 14 days: not enough history for Weekly, nor Monthly or Annual.
  const young = growthOf((r) => { many(r, 4, 3); many(r, 2, 10); });
  for (const key of ['week', 'month', 'year']) assert.equal(young[key].started.reason, 'too-young', key);
  assert.equal(young.week.started.change, null);
  // Finished: counted by the move to Live, the same as the fixed ranges.
  const done = growthOf((r) => { old(r); r.ticket('alpha', 50, [2, 'live']); r.ticket('alpha', 50, [3, 'live']); r.ticket('alpha', 50, [9, 'live']); });
  assert.deepEqual(done.week.finished, { current: 2, previous: 1, change: 100, reason: null });
  // Monthly and Annual compare 30 and 365 days.
  const longer = growthOf((r) => { r.ticket('alpha', 800); many(r, 1, 20); many(r, 2, 40); many(r, 3, 100); many(r, 1, 500); });
  assert.deepEqual(longer.month.started, { current: 1, previous: 2, change: -50, reason: null });
  assert.deepEqual(longer.year.started, { current: 6, previous: 1, change: 500, reason: null });
  // The answer names the timeframes for the picker, Weekly first.
  const r = reportingStore();
  try {
    assert.deepEqual(reportsOf(r.store, { now: r.now }).growthPeriods, GROWTH_PERIODS.map(({ key, label }) => ({ key, label })));
    assert.deepEqual(GROWTH_PERIODS.map((g) => g.label), ['Weekly', 'Monthly', 'Annual']);
  } finally { r.done(); }
});

/** True when `ms` is within ten minutes of `days` days: the test clock ticks a minute per reading. */
const near = (ms, days) => ms != null && Math.abs(ms - days * DAY) < 10 * 60_000;

test('Reporting flow: time to finish, sent back and waiting, from known status changes; a task sent back twice counts once; one never Queued is left out', () => {
  const r = reportingStore();
  try {
    // Sent back twice; 9 days from Queued to Live; a day in Ready to launch.
    r.ticket('alpha', 10, [9, 'building'], [8, 'in review'], [7, 'rework'], [6, 'building'], [5, 'in review'],
      [4.5, 'rework'], [4, 'building'], [3, 'in review'], [2, 'ready to launch'], [1, 'live']);
    // 3.5 days from Queued to Live; a day in Needs your input, half a day in Ready to launch.
    r.ticket('beta', 5, [4, 'needs your input'], [3, 'building'], [2, 'ready to launch'], [1.5, 'live']);
    // Filed straight into review, never Queued: left out of time to finish; half a day waiting.
    r.filedAs('in review', 'alpha', 3, [2.5, 'ready to launch'], [2, 'live']);
    // Finished 20 days ago, 5 days from Queued; never waited.
    r.ticket('alpha', 25, [21, 'in review'], [20, 'live']);
    // Still open: counts nowhere in flow; the two in the operator's stages are waiting now.
    r.ticket('alpha', 3, [2, 'building']);
    r.ticket('alpha', 3, [1, 'needs your input']);
    r.ticket('beta', 3, [1, 'ready to launch']);
    const { flow, waitingNow } = reportsOf(r.store, { now: r.now });
    assert.equal(waitingNow, 2);

    const week = flow.week;
    assert.equal(week.finished, 3);
    assert.equal(week.timeToFinish.counted, 2);
    assert.equal(week.timeToFinish.leftOut, 1);
    assert.ok(near(week.timeToFinish.median, (9 + 3.5) / 2), String(week.timeToFinish.median / DAY));
    assert.ok(near(week.timeToFinish.longest, 9));
    assert.deepEqual(week.sentBack, { count: 1, share: 1 / 3 });
    assert.ok(near(week.waiting.total, 1 + 1.5 + 0.5), String(week.waiting.total / DAY));
    assert.ok(near(week.waiting.median, 1));

    const month = flow.month;
    assert.equal(month.finished, 4);
    assert.equal(month.timeToFinish.counted, 3);
    assert.ok(near(month.timeToFinish.median, 5));
    assert.ok(near(month.timeToFinish.longest, 9));
    assert.deepEqual(month.sentBack, { count: 1, share: 1 / 4 });
    assert.ok(near(month.waiting.total, 3));
    assert.ok(near(month.waiting.median, (0.5 + 1) / 2));
    assert.deepEqual(flow.all, month);

    const beta = reportsOf(r.store, { project: 'beta', now: r.now });
    assert.equal(beta.flow.all.finished, 1);
    assert.equal(beta.flow.all.sentBack.count, 0);
    assert.equal(beta.waitingNow, 1);
  } finally { r.done(); }
});

test('Reporting flow: a range with no finished tasks has no times and no share, never a zero', () => {
  const r = reportingStore();
  try {
    r.ticket('alpha', 70, [65, 'rework'], [60, 'live']);
    const { flow } = reportsOf(r.store, { now: r.now });
    assert.deepEqual(flow.week, {
      finished: 0,
      timeToFinish: { counted: 0, leftOut: 0, median: null, longest: null },
      sentBack: { count: 0, share: null },
      waiting: { total: null, median: null },
    });
    assert.deepEqual(flow.month, flow.week);
    assert.equal(flow.all.finished, 1);
    assert.deepEqual(flow.all.sentBack, { count: 1, share: 1 });
    assert.ok(near(flow.all.timeToFinish.median, 10));
  } finally { r.done(); }
});

test('Reporting human hours: the estimates of the tasks finished in each range added up, a task with none counted as not estimated, per day to one decimal', () => {
  const r = reportingStore();
  try {
    let pr = 10;
    const estimate = (id, hours) => r.store.postComment({
      ticket: id, author: r.loop.id, body: prOpenedComment(`https://github.com/o/r/pull/${pr++}`, 'Why that estimate: a test.', { humanHours: hours }),
    });
    estimate(r.ticket('alpha', 5, [2, 'live']), 6);
    estimate(r.ticket('alpha', 5, [3, 'live']), 2.5);
    // Finished this week with a pull request but no estimate on it, and one with no pull request at all.
    const bare = r.ticket('beta', 5, [4, 'live']);
    r.store.postComment({ ticket: bare, author: r.loop.id, body: 'PR opened: https://github.com/o/r/pull/3' });
    // Re-recorded on rework: only the newest PR opened line counts.
    const reworked = r.ticket('alpha', 30, [20, 'live']);
    estimate(reworked, 3);
    estimate(reworked, 10);
    estimate(r.ticket('alpha', 70, [60, 'live']), 4);
    // Still open: counts nowhere, estimate or not.
    estimate(r.ticket('alpha', 5, [1, 'building']), 50);

    const { humanHours } = reportsOf(r.store, { now: r.now });
    assert.deepEqual(humanHours.week, { finished: 3, estimated: 2, notEstimated: 1, hours: 8.5, days: 7, perDay: 1.2 });
    assert.deepEqual(humanHours.month, { finished: 4, estimated: 3, notEstimated: 1, hours: 18.5, days: 30, perDay: 0.6 });
    // All time runs from the first ticket filed, 70 days back.
    assert.deepEqual(humanHours.all, { finished: 5, estimated: 4, notEstimated: 1, hours: 22.5, days: 70, perDay: 0.3 });

    const beta = reportsOf(r.store, { project: 'beta', now: r.now }).humanHours;
    assert.deepEqual(beta.week, { finished: 1, estimated: 0, notEstimated: 1, hours: null, days: 7, perDay: null });
  } finally { r.done(); }
});

test('Reporting human hours: a range with no estimates has no total and no per-day figure, never 0 hours', () => {
  const r = reportingStore();
  try {
    r.ticket('alpha', 70, [60, 'live']);
    const { humanHours } = reportsOf(r.store, { now: r.now });
    assert.deepEqual(humanHours.week, { finished: 0, estimated: 0, notEstimated: 0, hours: null, days: 7, perDay: null });
    assert.deepEqual(humanHours.all, { finished: 1, estimated: 0, notEstimated: 1, hours: null, days: 70, perDay: null });
  } finally { r.done(); }
});

test('the demo spreads its finished tasks over the last month, so every range has some', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-demo-reports-'));
  const clock = tickingClock();
  const store = openStore(join(dir, 'tracker.db'), { now: clock });
  try {
    seedDemo(store, { operatorName: 'Dane', clock });
    const { finished, flow, waitingNow } = reportsOf(store, { now: clock.time() });
    assert.ok(finished.week > 0 && finished.month > finished.week && finished.all > finished.month, JSON.stringify(finished));
    // Every flow report shows a figure in every range. All time leaves two out,
    // never Queued: the oldest, filed into review, and one filed already Live.
    for (const key of ['week', 'month', 'all']) {
      const f = flow[key];
      assert.ok(f.timeToFinish.median > 0 && f.timeToFinish.longest >= f.timeToFinish.median, `${key} ${JSON.stringify(f)}`);
      assert.ok(f.sentBack.count > 0, `${key} sent back`);
      assert.ok(f.waiting.total > 0 && f.waiting.median > 0, `${key} waiting`);
    }
    assert.equal(flow.all.timeToFinish.leftOut, 2);
    assert.ok(waitingNow > 0);
    // Human hours show a total in every range, beside a task with none.
    const { humanHours } = reportsOf(store, { now: clock.time() });
    for (const key of ['week', 'month', 'all']) {
      const h = humanHours[key];
      assert.ok(h.hours > 0 && h.perDay > 0 && h.notEstimated > 0, `${key} ${JSON.stringify(h)}`);
    }
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

/** One fixed range's figures out of a reportsOf answer, in the shape `custom` gives them. */
function fixedFiguresOf(rep, key) {
  const column = (table) => Object.fromEntries(Object.entries(table).map(([row, counts]) => [row, counts[key]]));
  return {
    started: rep.started[key],
    finished: rep.finished[key],
    flow: rep.flow[key],
    humanHours: rep.humanHours[key],
    timeSplit: rep.timeSplit[key],
    byType: Object.fromEntries(Object.entries(rep.byType).map(([k, v]) => [k, { started: v.started[key], finished: v.finished[key] }])),
    efficiency: rep.efficiency[key],
    startedBy: column(rep.startedBy),
    notFinished: column(rep.notFinished),
  };
}

test('Reporting: a custom range of the last 7 days carries every per-range figure, each equal to Last 7 Days (SP-495)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-demo-custom-'));
  const clock = tickingClock();
  const store = openStore(join(dir, 'tracker.db'), { now: clock });
  try {
    seedDemo(store, { operatorName: 'Dane', clock });
    const now = clock.time();
    // Both ends included: a millisecond after 7 days ago, up to now, is the same span as Last 7 Days.
    const custom = { from: now - 7 * DAY + 1, to: now };
    for (const type of [null, 'feature']) {
      const rep = reportsOf(store, { now, custom, type });
      const want = fixedFiguresOf(rep, 'week');
      for (const [figure, value] of Object.entries(want)) {
        assert.deepEqual(rep.custom[figure], value, `${type ?? 'every type'}: custom.${figure} equals week`);
      }
      assert.deepEqual(rep.custom.growth, rep.growth.week, `${type ?? 'every type'}: growth against the 7 days before`);
      // The fixed ranges are unchanged by asking for the custom one.
      const plain = reportsOf(store, { now, type });
      for (const key of ['started', 'finished', 'flow', 'humanHours', 'timeSplit', 'byType', 'efficiency', 'startedBy', 'notFinished', 'growth']) {
        assert.deepEqual(rep[key], plain[key], `${type ?? 'every type'}: ${key} as without a custom range`);
      }
    }
    // The demo gives the comparison something to compare.
    const rep = reportsOf(store, { now, custom });
    assert.ok(rep.custom.finished > 0 && rep.custom.flow.timeToFinish.median > 0 && rep.custom.humanHours.hours > 0, JSON.stringify(rep.custom.flow));
    assert.ok(rep.custom.timeSplit.total > 0 && rep.custom.timeSplit.tickets.length > 0);
    assert.equal(rep.custom.humanHours.days, 7);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('Reporting: a custom range\'s growth compares it with the stretch of the same length just before it (SP-495)', () => {
  const r = reportingStore();
  try {
    const at = (iso) => Date.parse(iso);
    const finishAt = (iso) => {
      r.clock.moveTo(at('2026-09-01T12:00:00Z'));
      const { id } = r.store.fileTicket({ project: 'alpha', actor: r.loop.id, name: `done ${iso}`, status: 'queued' });
      r.clock.moveTo(at(iso));
      r.store.changeTicket(id, { actor: r.loop.id, status: 'live' });
    };
    // Five days, Oct 10 to Oct 14; the five before them are Oct 5 to Oct 9.
    const custom = { from: at('2026-10-10T00:00:00Z'), to: at('2026-10-14T23:59:59.999Z') };
    finishAt('2026-10-10T00:00:00Z');
    finishAt('2026-10-12T10:00:00Z');
    finishAt('2026-10-14T23:00:00Z');
    finishAt('2026-10-05T00:00:00Z');
    finishAt('2026-10-09T23:59:59Z');
    finishAt('2026-10-04T23:00:00Z');
    finishAt('2026-10-15T01:00:00Z');
    const growth = reportsOf(r.store, { now: r.now, custom }).custom.growth;
    assert.deepEqual(growth.finished, { current: 3, previous: 2, change: 50, reason: null });
    assert.deepEqual(growth.started, { current: 0, previous: 0, change: null, reason: 'none-before' });
    // A project younger than the range and the stretch before it: no fair number.
    const young = reportsOf(r.store, { now: r.now, custom: { from: at('2026-09-03T00:00:00Z'), to: at('2026-09-05T23:59:59.999Z') } }).custom.growth;
    assert.equal(young.finished.reason, 'too-young');
    assert.equal(young.finished.change, null);
  } finally { r.done(); }
});

test('Reporting: all time as the custom range equals the fixed All Time figures, its days from the first task\'s filing (SP-495)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-demo-all-'));
  const clock = tickingClock();
  const store = openStore(join(dir, 'tracker.db'), { now: clock });
  try {
    seedDemo(store, { operatorName: 'Dane', clock });
    const now = clock.time();
    for (const type of [null, 'feature']) {
      const rep = reportsOf(store, { now, custom: { all: true }, type });
      for (const [figure, value] of Object.entries(fixedFiguresOf(rep, 'all'))) {
        assert.deepEqual(rep.custom[figure], value, `${type ?? 'every type'}: custom.${figure} equals all`);
      }
      const filed = store.listProjects().flatMap((p) => loopNoticeboards.workTickets(store.listTickets(p.slug)))
        .filter((t) => type == null || t.type === type)
        .map((t) => Date.parse(t.createdAt));
      const firstDate = mountainDate(Math.min(...filed));
      assert.equal(mountainDate(rep.custom.from), firstDate, 'from the first task filed in scope');
      assert.equal(mountainDate(Date.parse(rep.custom.from) - 1), addDays(firstDate, -1), 'at that day\'s Mountain midnight');
      assert.equal(rep.custom.days[0].day, rep.custom.from);
      assert.equal(mountainDate(rep.custom.days.at(-1).day), mountainDate(now), 'through today');
      assert.equal(rep.custom.to, new Date(now).toISOString());
      const sum = (k) => rep.custom.days.reduce((n, d) => n + d[k], 0);
      assert.equal(sum('started'), rep.custom.started);
      assert.equal(sum('finished'), rep.custom.finished);
      assert.equal(rep.custom.growth.finished.reason, 'too-young', 'nothing comes before all time');
      assert.equal(rep.custom.growth.started.current, rep.custom.started, 'growth carries the real started count');
      assert.equal(rep.custom.growth.finished.current, rep.custom.finished, 'growth carries the real finished count');
    }
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('Reporting: all time\'s days are Mountain calendar days, so a task counts on the date it was filed, whatever the hour (SP-495)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-all-days-'));
  const clock = tickingClock();
  const store = openStore(join(dir, 'tracker.db'), { now: clock });
  try {
    const loop = store.createActor({ kind: 'machine', name: 'Loop' });
    store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL' });
    const fileAt = (iso) => { clock.moveTo(Date.parse(iso)); store.fileTicket({ project: 'alpha', actor: loop.id, name: `filed ${iso}`, status: 'queued' }); };
    // Oct 3 4pm, Oct 4 10am and Oct 6 1am, Mountain (MDT is UTC-6), asked at Oct 6 1:30am.
    fileAt('2026-10-03T22:00:00Z');
    fileAt('2026-10-04T16:00:00Z');
    fileAt('2026-10-06T07:00:00Z');
    const c = reportsOf(store, { now: Date.parse('2026-10-06T07:30:00Z'), custom: { all: true } }).custom;
    assert.deepEqual(c.days.map((d) => [d.day, d.started]), [
      ['2026-10-03T06:00:00.000Z', 1],
      ['2026-10-04T06:00:00.000Z', 1],
      ['2026-10-05T06:00:00.000Z', 0],
      ['2026-10-06T06:00:00.000Z', 1],
    ]);
    assert.equal(c.from, '2026-10-03T06:00:00.000Z');
    assert.deepEqual([c.growth.started.current, c.growth.started.reason], [3, 'too-young']);
    // Across the clock change on Nov 1, midnight moves from 6:00 to 7:00 UTC.
    const later = reportsOf(store, { now: Date.parse('2026-11-02T18:00:00Z'), custom: { all: true } }).custom;
    assert.deepEqual(later.days.slice(-3).map((d) => d.day), ['2026-10-31T06:00:00.000Z', '2026-11-01T06:00:00.000Z', '2026-11-02T07:00:00.000Z']);
    assert.equal(later.days.length, 31);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('the demo gives open tasks a type too, so picking Feature changes Open Now as well as the finished figures (SP-367)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-demo-types-'));
  const clock = tickingClock();
  const store = openStore(join(dir, 'tracker.db'), { now: clock });
  try {
    seedDemo(store, { operatorName: 'Dane', clock });
    const openCount = (r) => r.open.reduce((n, s) => n + s.count, 0);
    const all = reportsOf(store, { now: clock.time() });
    const feature = reportsOf(store, { now: clock.time(), type: 'feature' });
    const none = reportsOf(store, { now: clock.time(), type: 'none' });
    assert.equal(feature.type, 'feature');
    assert.ok(feature.finished.all > 0 && feature.finished.all < all.finished.all, JSON.stringify(feature.finished));
    assert.ok(openCount(feature) > 0 && openCount(feature) < openCount(all), `Feature open ${openCount(feature)} of ${openCount(all)}`);
    for (const type of ['fix', 'operational']) {
      assert.ok(openCount(reportsOf(store, { now: clock.time(), type })) > 0, `an open ${type}`);
    }
    // Every ticket is one type or none, so the types add up to every type.
    const sum = REPORT_TYPES.reduce((n, k) => n + openCount(reportsOf(store, { now: clock.time(), type: k.key })), 0);
    assert.equal(sum, openCount(all));
    assert.ok(openCount(none) > 0, 'the rest are No Type Yet');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('the Merge Conflicts explanation says the Type picker does not apply to it (SP-367)', () => {
  const app = pageScript();
  const section = app.slice(app.indexOf('function conflictSection'), app.indexOf('function conflictSection') + 1500);
  assert.match(section, /sectionHead\(2, 'Merge Conflicts'\)/);
  assert.match(app, /'Merge Conflicts': "All time\.[^\n]*all time, per pull request, so the Type picker does not apply\./);
});

// ── Where the Time Goes (SP-220) ────────────────────────────────────────────

const HOUR = 60 * 60_000;
/** Each bucket's total ms in some stretches. */
const sumBuckets = (stretches) => Object.fromEntries(TIME_BUCKETS.map((b) => [b, stretches.filter((s) => s.bucket === b).reduce((n, s) => n + s.to - s.from, 0)]));

test('Time split: Queued, 1h Building, 2h In review, 3h Ready to launch, his "merge", 30 minutes, Live', () => {
  const t0 = Date.parse('2026-11-01T15:00:00Z');
  const at = (h) => t0 + h * HOUR;
  const steps = [[at(0), 'queued'], [at(5), 'building'], [at(6), 'in review'], [at(8), 'ready to launch'], [at(11.5), 'live']];
  const comments = [
    { at: at(8), byMachine: true, byOperator: false, failure: false }, // the card
    { at: at(11), byMachine: false, byOperator: true, failure: false }, // "merge"
  ];
  const stretches = timeSplitOf(steps, comments, { now: at(30) });
  assert.deepEqual(sumBuckets(stretches), { working: 1 * HOUR, lane: 5 * HOUR + 2 * HOUR + 0.5 * HOUR, operator: 3 * HOUR, broken: 0 });
  // Every second of its life before Live is in exactly one bucket, end to end.
  for (let i = 1; i < stretches.length; i += 1) assert.equal(stretches[i].from, stretches[i - 1].to);
  assert.equal(stretches[0].from, at(0));
  assert.equal(stretches[stretches.length - 1].to, at(11.5), 'Live time is not counted');
});

test('Time split (SP-285): after his "merge", a relay conflict note does not put the time back on him; a new review round does', () => {
  const t0 = Date.parse('2026-11-13T14:00:00Z');
  const at = (h) => t0 + h * HOUR;
  const pass = (h) => ({ at: at(h), byMachine: true, byOperator: false, failure: false, verdict: 'pass' });
  const note = (h) => ({ at: at(h), byMachine: true, byOperator: false, failure: false });
  const merge = (h) => ({ at: at(h), byMachine: false, byOperator: true, failure: false, mergeWord: true });
  // SP-237's day: PASS and card, 1h for him, "merge", relay note 1h later, 3h of catch-up, Live.
  const a = timeSplitOf([[at(0), 'ready to launch'], [at(5), 'live']], [pass(0), note(0), merge(1), note(2)], { now: at(6) });
  assert.deepEqual(sumBuckets(a), { working: 0, lane: 4 * HOUR, operator: HOUR, broken: 0 });
  // A new PASS after his merge (a rebuilt round) is his again until he answers it.
  const b = timeSplitOf([[at(0), 'ready to launch']], [pass(0), merge(1), note(2), pass(3)], { now: at(4) });
  assert.deepEqual(sumBuckets(b), { working: 0, lane: 2 * HOUR, operator: 2 * HOUR, broken: 0 });
  // A merge said before any PASS does not stand.
  const c = timeSplitOf([[at(0), 'ready to launch']], [merge(0), note(1)], { now: at(2) });
  assert.deepEqual(sumBuckets(c), { working: 0, lane: HOUR, operator: HOUR, broken: 0 });
});

test('Time split: a loop\'s failure note with no move for 4 hours is broken, until the next move or his next comment', () => {
  const t0 = Date.parse('2026-11-01T15:00:00Z');
  const at = (h) => t0 + h * HOUR;
  const failed = (h) => ({ at: at(h), byMachine: true, byOperator: false, failure: true });
  // Building for an hour, then loop-build FAILED: and nothing moves for 4 hours, then back to Queued.
  const a = timeSplitOf([[at(0), 'building'], [at(5), 'queued']], [failed(1)], { now: at(6) });
  assert.deepEqual(sumBuckets(a), { working: HOUR, lane: HOUR, operator: 0, broken: 4 * HOUR });
  // In Ready to launch: a failure note, then his reply 2 hours later ends it; his reply is the newest word, so a lane owes the move.
  const b = timeSplitOf([[at(0), 'ready to launch']], [failed(1), { at: at(3), byMachine: false, byOperator: true }], { now: at(4) });
  assert.deepEqual(sumBuckets(b), { working: 0, lane: HOUR, operator: HOUR, broken: 2 * HOUR });
  // A machine's ordinary note does not end it; an open ticket counts up to now.
  const c = timeSplitOf([[at(0), 'in review']], [failed(0), { at: at(1), byMachine: true, byOperator: false }], { now: at(2) });
  assert.deepEqual(sumBuckets(c), { working: 0, lane: 0, operator: 0, broken: 2 * HOUR });
  // A person who is not the operator saying something does not clear his stage's wait.
  const d = timeSplitOf([[at(0), 'needs your input']], [{ at: at(1), byMachine: false, byOperator: false }], { now: at(2) });
  assert.deepEqual(sumBuckets(d), { working: 0, lane: 0, operator: 2 * HOUR, broken: 0 });
});

test('Time split: what counts as a failure note is a line that starts with one', () => {
  for (const text of ['loop-build FAILED: verify exited 1', 'FAILED: step 3', 'relay GAVE UP: after 3 tries', 'Round 2\n**loop-review FAILED:** gh down']) {
    assert.ok(isFailureNote(text), text);
  }
  for (const text of ['The relay logged FAILED: twice', 'nothing failed', '', null, 'GAVE UP: no lane named']) {
    assert.ok(!isFailureNote(text), String(text));
  }
});

test('Reporting time split: every ticket\'s open time in exactly one bucket, a stretch over the range start cut at it, the most time first', () => {
  const r = reportingStore();
  try {
    const dane = r.store.createActor({ kind: 'human', name: 'Dane' });
    r.store.createProject({ slug: 'gamma', name: 'Gamma', prefix: 'GA', operator: dane.id });
    // Queued 10 days ago, Building from 9 to 1 day ago (crosses the 7-day start), Live 1 day ago.
    const long = r.ticket('gamma', 10, [9, 'building'], [1, 'live']);
    // Filed 2 days ago, Ready to launch since 1 day ago, open now: waiting on him.
    const open = r.ticket('gamma', 2, [1, 'ready to launch']);
    // Filed into review 3 days ago, a loop's failure note on it a minute later, still there: broken since.
    const failing = r.filedAs('in review', 'gamma', 3);
    r.store.postComment({ ticket: failing, author: r.loop.id, body: 'loop-review FAILED: gh could not be reached' });
    const { timeSplit } = reportsOf(r.store, { project: 'gamma', now: r.now });
    const week = timeSplit.week;
    const row = (id) => week.tickets.find((t) => t.id === id);
    assert.ok(near(row(long).working, 6), `working cut at the range start: ${row(long).working / DAY}`);
    assert.ok(near(row(long).lane, 0));
    assert.ok(near(timeSplit.all.tickets.find((t) => t.id === long).working, 8));
    assert.ok(near(timeSplit.all.tickets.find((t) => t.id === long).lane, 1), 'its day in Queued');
    assert.ok(near(row(open).operator, 1) && near(row(open).lane, 1));
    assert.ok(row(failing).broken > 0 && near(row(failing).broken + row(failing).lane, 3));
    for (const key of ['week', 'month', 'all']) {
      const t = timeSplit[key];
      for (const x of t.tickets) assert.equal(TIME_BUCKETS.reduce((n, b) => n + x[b], 0), x.total, `${key} ${x.id} adds up`);
      assert.equal(TIME_BUCKETS.reduce((n, b) => n + t.buckets[b].ms, 0), t.total, key);
      assert.ok(Math.abs(TIME_BUCKETS.reduce((n, b) => n + t.buckets[b].share, 0) - 1) < 1e-9, `${key} shares`);
      assert.deepEqual(t.tickets.map((x) => x.total), t.tickets.map((x) => x.total).sort((a, b) => b - a), 'most time first');
    }
    assert.equal(row(long).name, r.store.getTicket(long).name, 'its exact name');
  } finally { r.done(); }
});

test('Reporting time split: a range with nothing open has a zero total and no shares, and lists no tasks', () => {
  const r = reportingStore();
  try {
    r.ticket('alpha', 70, [65, 'live']);
    const { timeSplit } = reportsOf(r.store, { now: r.now });
    assert.equal(timeSplit.week.total, 0);
    assert.deepEqual(timeSplit.week.tickets, []);
    for (const b of TIME_BUCKETS) assert.deepEqual(timeSplit.week.buckets[b], { ms: 0, share: null });
    assert.ok(near(timeSplit.all.buckets.lane.ms, 5));
  } finally { r.done(); }
});

test('the Reporting page draws Where the Time Goes from the server: four buckets for the timeframe, its note, the tasks with the most time, task links', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawReporting'), app.indexOf('/**\n * The Settings page'));
  assert.match(draw, /sectionHead\(2, 'Where the Time Goes'\)\}\s*\$\{figures\('time-split'/);
  assert.match(app, /'Where the Time Goes': "[^\n]*Working: in Building[^\n]*Waiting on You:[^\n]*Broken:[^\n]*Waiting for a Lane:[^\n]*In review[^\n]*waiting, not broken\."/);
  for (const label of ['Working', 'Waiting for a Lane', 'Waiting on You', 'Broken']) assert.match(draw, new RegExp(`'${label}'\\]`), label);
  assert.match(draw, /figures\('time-split', splitFigures\)/, 'a Metric and Value row per bucket');
  assert.match(draw, /x\.timeSplit/, 'figures for the timeframe, from the server');
  assert.match(draw, /<span class="quiet">\$\{text\}<\/span>/);
  assert.match(draw, /none\('none in this timeframe'\)/, 'nothing open is a dash, never 0 hours');
  assert.match(draw, /sectionHead\(2, 'Tasks with the Most Time'\)/);
  assert.doesNotMatch(draw, /time-split-range|Tasks with the Most Time In/, 'the list follows the timeframe: no range picker of its own');
  assert.match(draw, /<a href="\/t\/\$\{encodeURIComponent\(x\.id\)\}">/, 'each task id links to its page');
  assert.match(draw, /escapeHtml\(x\.name\)/);
  assert.match(draw, /spanOf\(Number\(ms\)\)/, 'durations in the page\'s own wording');
  for (const heading of ['Task', 'Name', 'Total']) assert.match(draw, new RegExp(`<th(?: class="count")?>${heading}</th>`), heading);
});

test('Reporting: Weekly Reports sits in a side panel beside the report tables, after the report tables on a narrow window (SP-547, SP-559, SP-614)', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawReporting'), app.indexOf('export function diagnosticsSection'));
  assert.doesNotMatch(draw, /diagnosticsSection\(r\.diagnostics\)/, 'Diagnostics is hidden');
  assert.match(draw, /sectionHead\(2, 'Open Now'\)[\s\S]*API Usage<\/a>[^\n]*\s*<\/div>\s*<aside class="reporting-aside">\$\{weeklySection\([^\n]*\)\}<\/aside>\s*<\/div>\s*`;/);
  assert.doesNotMatch(app, /Recent Tasks/, 'no Recent Tasks heading remains');
  const src = readFileSync(WEB('page-reporting.mjs'), 'utf8');
  assert.match(src, /sectionHead\(2, 'Weekly Reports'\)/);
  assert.match(src, /<select data-weekly="project" aria-label="Project">/);
  assert.match(src, /<div class="weekly-head">\$\{sectionHead\(2, 'Weekly Reports'\)\}\s*<select/, 'the picker shares the title row');
  assert.doesNotMatch(src, /Project: <select|weekly-pickers/);
  assert.match(src, /\[\['', 'All Projects'\], \.\.\.projects\.map/, 'All Projects first');
  assert.match(src, /weeklyPick \?\?= \{ project: '' \}/, 'All Projects on arrival');
  const css = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.reporting-columns \{ display: grid; grid-template-columns: minmax\(0, 1fr\) 22rem;/);
  assert.match(css, /\.reporting-aside \{[^}]*position: sticky; top: calc\(3\.5rem[^}]*max-height: calc\(100vh - 7\.5rem[^}]*overflow: auto;/);
  assert.match(css, /@media \(max-width: 800px\) \{ \.reporting-columns \{ grid-template-columns: minmax\(0, 1fr\); \} \.reporting-aside \{ position: static;/);
});

test('Reporting: six small report cards in order, each its own colour and a black-headed table, the waiting line inside Open Now (SP-549, SP-743)', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawReporting'), app.indexOf('export function diagnosticsSection'));
  const grid = draw.slice(draw.indexOf('<div class="report-cards">'), draw.indexOf('${outcomesHtml('));
  const cards = grid.match(/<section class="report-card[^"]*">[\s\S]*?<\/section>/g) ?? [];
  assert.deepEqual(cards.map((c) => c.match(/sectionHead\(2, '([^']*)'\)/)[1]), ['By Type', 'Efficiency', 'Who Started', 'Human Hours', 'Where the Time Goes', 'Open Now']);
  for (const [i, list] of [[1, 'efficiency'], [3, 'human-hours'], [4, 'time-split']]) {
    assert.ok(cards[i].includes(`figures('${list}', `), list);
  }
  assert.match(draw, /const figures = \(cls, pairs\) => table\(`\$\{cls\} named`, \['Metric', 'Value'\]/, 'a figures card is a Metric and Value table, the same table as By Type');
  assert.doesNotMatch(draw, /<dl class="report-figures/, 'no label and value list remains');
  const tones = cards.map((c) => c.match(/^<section class="report-card tile-([a-z]+)">/)?.[1]);
  assert.deepEqual(tones, ['type', 'efficiency', 'started', 'hours', 'time', 'open'], 'every card names its colour');
  const cssText = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  const fills = tones.map((t) => cssText.match(new RegExp(`\\.report-card\\.tile-${t} \\{ background: var\\((--report-tile-[a-z]+)\\); \\}`))?.[1]);
  assert.ok(fills.every(Boolean), 'each tile colour is a token in a class');
  assert.equal(new Set(fills).size, 6, 'no two tiles share a colour');
  const values = fills.map((v) => cssText.match(new RegExp(`${v}: (#[0-9a-f]{6});`))?.[1]);
  assert.ok(values.every(Boolean), 'each token is a named value in :root');
  assert.equal(new Set(values).size, 6, 'six different values');
  assert.match(cards[5], /<\/table><\/div>\s*<p class="waiting-now">Waiting on you right now:/);
  assert.equal(draw.split('Waiting on you right now').length, 2, 'said once on the page');
  const css = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.report-cards \{ display: grid; grid-template-columns: repeat\(auto-fill, minmax\(/);
  assert.match(css, /\.report-card \.table-wrap:has\(> table\.counts\) \{ max-width: none; max-height: none; \}/);
  assert.match(css, /@media \(max-width: 800px\) \{ \.report-cards \{ grid-template-columns: minmax\(0, 1fr\); \} \}/);
});

test('the Reporting page draws the by-type sections from the server: a Type picker, By Type, Efficiency, Who Started (SP-347)', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawReporting'), app.indexOf('/** A share as a figure'));
  assert.match(draw, /<label class="type-picker">Type: <select id="report-type"><option value="">Any<\/option>\$\{r\.types\.map/, 'Type reads as on the Tasks bar: "Type: ", "Any" for no filter (SP-403)');
  assert.match(draw, /#report-type'\)\.addEventListener\('change', \(e\) => redraw\(r\.project \?\? '', picked\(\), e\.target\.value\)\)/);
  assert.match(draw, /redraw\(e\.target\.value, picked\(\), r\.type \?\? ''\)/, 'a project change keeps the type');
  const order = ['Task Productivity', 'By Type', 'Efficiency', 'Who Started', 'Human Hours'];
  const at = order.map((h) => draw.indexOf(h === 'Task Productivity' ? `<h2>${h}</h2>` : `sectionHead(2, '${h}')`));
  assert.ok(at.every((i) => i > 0), 'every section is drawn');
  assert.deepEqual(at.slice().sort((a, b) => a - b), at, 'in this order, after Task Productivity');
  for (const h of order.slice(1, 4)) assert.match(app, new RegExp(`'${h}': ['"]`), `${h} says how it is counted`);
  assert.match(app, /'By Type': 'Every type[^']*No Type Yet, never guessed\.'/);
  assert.doesNotMatch(draw, /x\.byType\[k\.key\]\.started/, 'By Type no longer shows what started');
  assert.match(draw, /x\.byType\[k\.key\]\.finished/);
  assert.match(draw, /table\('by-type named', \['Type', 'Finished', 'Percent'\]/, 'a row per type: how many finished, and their share');
  assert.match(draw, /const typedTotal = f \? r\.types\.reduce\(/, 'the share is of every type\'s finished, whatever type is picked');
  assert.match(draw, /typedTotal \? `\$\{Math\.round\(\(n \/ typedTotal\) \* 100\)\}%` : noneFinished/, 'nothing finished is a dash, never a division by zero');
  assert.doesNotMatch(draw, /Ops per Feature|Ops Time|Sent Back per Task|First-Pass Rate/, 'the Ops and old send-back rows are gone');
  assert.match(draw, /countRows\(r\.starters, 'startedBy'\)/);
  assert.match(draw, /\['Started By', 'Tasks'\]/);
  assert.match(draw, /figures\('efficiency', \[\['Live Within a Day', liveInDay\], \['Never Needed Your Answer', noAnswer\], \['Tasks Sent Back', sentBackShare\]\]\)/);
  assert.match(draw, /table\('sent-back-times named', \['Sent Back', 'Tasks', 'Percent'\]/, 'the table sits under the three rows');
  assert.match(draw, /Showing \$\{escapeHtml\(typePicked\.label\)\} tasks only, except By Type, Efficiency, Suggestions and Merge Conflicts, which count every type\./);
  assert.doesNotMatch(draw, /'Feature'|'Operational'|'Agent Session'|"Won't Do"/, 'the types, starters and endings come from the server, never typed out');
  assert.doesNotMatch(draw, /style="/, 'no inline style: the page\'s rules drop them');
});

test('Reporting outcomes (SP-502): per-task rows and totals for the picked timeframe, from the demo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'outcomes-'));
  const clock = tickingClock();
  const store = openStore(join(dir, 'a.db'), { now: clock });
  try {
    seedDemo(store, { operatorName: 'Dane', clock });
    const now = clock.time();
    const rep = reportsOf(store, { now, custom: { from: now - 30 * DAY + 1, to: now } });
    const o = rep.custom.outcomes;
    assert.ok(o.total > 0 && o.tasks.length === o.listed && o.listed <= o.total);
    const done = o.tasks.filter((x) => x.closed == null);
    assert.equal(o.finished, done.length, 'the demo lists fewer than the cap, so every task is listed');
    assert.equal(o.finished, rep.custom.flow.finished, 'the same finished tasks as the flow figures');
    assert.equal(o.sentBack, done.reduce((n, x) => n + x.sentBack, 0));
    assert.equal(o.closed, o.tasks.length - done.length);
    assert.equal(o.closed, Object.values(rep.custom.notFinished).reduce((a, b) => a + b, 0), 'the same closed tasks as Closed Without Finishing counted');
    assert.equal(o.toFinishMedian, rep.custom.flow.timeToFinish.median);
    assert.equal(o.waitingMedian, rep.custom.flow.waiting.median);
    const times = o.tasks.map((x) => Date.parse(x.at));
    assert.deepEqual(times.slice().sort((a, b) => b - a), times, 'newest first');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('the Reporting page draws only the server\'s figures: ranges and stages from its answer, colours as properties, All Projects on arrival', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawReporting'), app.indexOf('/**\n * The Settings page'));
  assert.ok(draw.length > 0);
  assert.match(draw, /await read\(reportsPath\(slug, range, type\)\)/);
  assert.match(draw, /const f = r\.custom \?\? null;/, 'one timeframe: the server\'s custom figures');
  assert.match(draw, /if \(slug\) query\.set\('project', slug\);/);
  assert.doesNotMatch(draw, /r\.ranges/, 'no fixed-range column is drawn');
  assert.doesNotMatch(draw, /<th class="count">\$\{escapeHtml\(g\.label\)\}<\/th>/, 'no fixed-range header');
  assert.match(draw, /r\.open\.map/);
  assert.match(draw, /project: renderProjectPicker\(projects, r\.project, \{ all: true \}\)/, 'the shared picker, All Projects first (SP-403)');
  assert.doesNotMatch(draw, /'Queued'|'Requested'|'Building'|'Live'/, 'the stages come from the server, never typed out');
  assert.match(draw, /el\.style\.setProperty\('--stage-border', look\.border\);/);
  assert.match(draw, /escapeHtml\(s\.status\)/);
  assert.match(draw, /\$\{outcomesHtml\(f\?\.outcomes, r\.endings\)\}/, 'the one Outcomes table, from the server\'s figures');
  const outcomes = app.slice(app.indexOf('function outcomesHtml'), app.indexOf('/** A share as a figure'));
  assert.ok(outcomes.includes('<th class="count">Sent Back (#)</th>'));
  assert.match(outcomes, /sectionHead\(2, 'Outcomes'\)/);
  assert.match(outcomes, /foldButton\('Show Totals Only', ' outcomes-toggle'\)/, 'a button opens the table past its totals');
  assert.match(app, /'Human Hours': "[^"]*estimate, not a measurement/, 'the human-hours report says where its number comes from');
  assert.match(draw, /x\.humanHours\.estimated \? escapeHtml\(hoursOf\(x\.humanHours\.hours\)\) : none\('no estimates yet in this timeframe'\)/, 'no estimates is a dash, never 0 hours');
  for (const label of ['Total', 'Estimated', 'Per Day']) assert.match(draw, new RegExp(`\\['${label}', \\(x\\) =>`), label);
  assert.match(draw, /\$\{Number\(x\.humanHours\.estimated\)\} of \$\{Number\(x\.humanHours\.finished\)\}`/);
  assert.match(draw, /about \$\{Number\(x\.humanHours\.perDay\)\} human hour/);
  assert.match(draw, /const noneFinished = none\('none finished in this timeframe'\);/);
  assert.match(draw, /r\.waitingNow/);
  assert.match(app, /markNav\(reporting \? 'reporting' :/);
  assert.match(app, /if \(reporting\) \{(?:\s*\/\/[^\n]*)?\s*if \(began\.seq !== drawSeq\) return false;\s*reportingDraw = true;\s*await drawReporting\(\);/);
});

test('Reporting: arriving or reloading asks for every project and shows All Projects, whatever project is remembered (SP-573)', async () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawReporting('));
  // The page's own first lines, up to the answer, run against a remembered Beta.
  const head = draw.slice(0, draw.indexOf('if (mine !== drawn) return;'));
  const projects = [{ slug: 'alpha', name: 'Alpha' }, { slug: 'beta', name: 'Beta' }];
  const ask = async (chosen) => {
    const asked = [];
    const api = async (method, path) => { asked.push(path); return path === '/projects' ? { projects } : {}; };
    const run = new Function('api', 'savedProject', 'timeframeOf', 'reportsPath', 'keptFilters', 'keptReportChoices', 'onReporting', 'LeftReporting', 'SignedOut',
      `let drawn = 0;\nlet weeklyPick = null;\nlet reportChosen = null;\nconst REPORT_FILTERS_KEY = 'k';\n${head}return slug;\n}\nreturn drawReporting;`)(
      api, () => 'beta', () => ({ preset: 'month' }), (slug) => (slug ? `/reports?project=${slug}` : '/reports'),
      () => ({}), () => ({ range: { preset: 'month' }, type: '' }), () => true, class LeftReporting extends Error {}, class SignedOut extends Error {});
    await run(chosen);
    return asked.at(-1);
  };
  assert.equal(await ask(undefined), '/reports', 'no project asked for, though Beta is remembered');
  assert.equal(await ask('beta'), '/reports?project=beta', 'a project picked on the page is still asked for');
  // The server's answer for no project, drawn in the shared picker: All Projects is the one selected.
  const r = reportingStore();
  try {
    const picker = renderProjectPicker(projects, reportsOf(r.store, { now: r.now }).project, { all: true });
    assert.match(picker, /<option value="" selected>All Projects<\/option>/);
    assert.doesNotMatch(picker, /value="beta" selected/);
  } finally { r.done(); }
});

test('Reporting: each Key Performance Indicator\'s list adds up to its figure, for every type picked and timeframe (SP-518)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-demo-kpi-lists-'));
  const clock = tickingClock();
  const store = openStore(join(dir, 'tracker.db'), { now: clock });
  try {
    seedDemo(store, { operatorName: 'Dane', clock });
    const now = clock.time();
    for (const custom of [{ all: true }, { from: now - 7 * DAY + 1, to: now }]) {
      for (const type of [null, 'feature', 'fix', 'operational']) {
        const c = reportsOf(store, { now, custom, type }).custom;
        const label = `${JSON.stringify(custom)} type ${type}`;
        assert.equal(c.lists.tasks.length, c.finished, `${label}: Tasks Completed`);
        assert.equal(c.lists.features.length, c.byType.feature.finished, `${label}: Features Completed`);
        assert.ok(c.lists.features.every((x) => x.type === 'feature'));
        const counted = c.lists.tasks.filter((x) => x.hours != null);
        assert.equal(counted.length, c.humanHours.estimated, `${label}: tasks with an estimate`);
        assert.equal(c.lists.tasks.length - counted.length, c.humanHours.notEstimated);
        const total = counted.reduce((n, x) => n + x.hours, 0);
        assert.equal(counted.length ? total : null, c.humanHours.hours, `${label}: Human Hours`);
        const times = c.lists.tasks.map((x) => Date.parse(x.at));
        assert.deepEqual(times, times.slice().sort((a, b) => b - a), 'newest first');
        for (const x of c.lists.tasks) assert.ok(x.id && x.name && x.type, 'id, name and type on every row');
      }
    }
    const all = reportsOf(store, { now, custom: { all: true } }).custom;
    assert.ok(all.lists.tasks.length > 0 && all.lists.features.length > 0, 'the demo gives the lists something to list');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('Reporting: a Key Performance Indicator opens a popup naming it and the timeframe, with each task linked and escaped (SP-518)', () => {
  const app = readFileSync(new URL('./web/page-reporting.mjs', import.meta.url), 'utf8');
  assert.match(app, /<button type="button" class="kpi-open" data-kpi="\$\{kpiKeys\[i\]\}" aria-haspopup="dialog">/, 'each figure is a real button, reachable by keyboard');
  assert.match(app, /<dialog class="kpi-details kpi-figure-details"[^>]*>.*Close<\/button>/s, 'a Close button is there; Escape shuts a modal dialog itself');
  assert.match(app, /dialog\.close\(\)/);
  assert.match(app, /dialog\.showModal\(\)/);
  const start = app.indexOf('export function kpiPopup');
  const src = app.slice(start, app.indexOf('/** Open a figure', start)).replace('export function', 'function');
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const cphSrc = app.slice(app.indexOf('/** What a month costs, in dollars'), app.indexOf('/** What each section'));
  const { kpiPopup: popup, costTyped } = new Function('escapeHtml', 'WEEKLY_CODER_HOURS', `${cphSrc}\n${src.replaceAll('export function', 'function')}\nreturn { kpiPopup, costTyped };`)(esc, 40);
  const row = (id, name, type, hours) => ({ id, name, type, at: '2026-11-03T18:00:00.000Z', hours });
  const f = {
    lists: { tasks: [row('SP-1', '<b>Bold</b>', 'feature', 3), row('SP-2', 'Fix it', 'fix', null), row('SP-3', 'Third', 'feature', 1.5)], features: [row('SP-1', '<b>Bold</b>', 'feature', 3), row('SP-3', 'Third', 'feature', 1.5)] },
    humanHours: { hours: 4.5, estimated: 2, days: 3 },
  };
  const range = { preset: 'custom', from: '2026-11-01', to: '2026-11-03' };
  const tasks = popup('tasks', f, range);
  assert.match(tasks.title, /^Tasks Completed: 3, 2026-11-01 to 2026-11-03$/);
  assert.equal((tasks.body.match(/<tr>/g) ?? []).length - 1, 3, 'a row per task');
  assert.match(tasks.body, /<a href="\/t\/SP-1">SP-1<\/a>/);
  assert.match(tasks.body, /&lt;b&gt;Bold&lt;\/b&gt;/);
  assert.doesNotMatch(tasks.body, /<b>Bold/);
  assert.match(tasks.body, /Nov 3, 2026/);
  assert.match(popup('tasks', { ...f, lists: { tasks: [row('SP-4', 'Look', 'ux', 1)], features: [] } }, range).body, /<td class="count">UX<\/td>/, 'a UX task reads UX, never Ux');
  assert.equal((popup('features', f, range).body.match(/<tr>/g) ?? []).length - 1, 2);
  const hours = popup('hours', f, range);
  assert.match(hours.title, /^Human Hours: 5 hours,/);
  for (const [total, shown] of [[123.5, '124 hours'], [1.2, '1 hour']]) assert.match(popup('hours', { ...f, humanHours: { ...f.humanHours, hours: total } }, range).title, new RegExp(`^Human Hours: ${shown},`));
  assert.match(hours.body, /<th scope="row" colspan="2">Total<\/th><td class="count">4.5 hours<\/td>/);
  assert.match(hours.body, /1 finished task with no estimate/);
  assert.doesNotMatch(hours.body, /Fix it/, 'a task with no estimate is counted, not listed');
  const coders = popup('coders', f, range);
  assert.match(coders.body, /4\.5 hours ÷ \(3 days × 5\/7\) ÷ 8 hours a day = <strong>0\.3<\/strong>/);
  const g = { ...f, finished: 12, byType: { feature: { finished: 3 } } };
  assert.match(popup('featurePct', g, range).body, /3 features ÷ 12 tasks = <strong>25%<\/strong>/);
  assert.match(popup('hoursPerFeature', g, range).body, /4\.5 hours ÷ 3 features = <strong>1\.5<\/strong>/);
  assert.match(popup('weekHours', g, range).body, /<strong>40<\/strong>/);
  // The cost row with no amounts saved (or unreadable): $100 a month, as before; Cost / Hour is the cost over the days ÷ the hours.
  assert.match(popup('monthlyCost', g, range).title, /^Monthly Cost: \$100,/);
  assert.match(popup('monthlyCost', g, range).body, /could not be read, so every month counts as \$100/);
  assert.match(popup('monthlyCost', g, range, '', { first: '2026-09', months: [] }).body, /No month has an amount yet/);
  const days = (from, n) => Array.from({ length: n }, (_, i) => ({ day: new Date(Date.parse(`${from}T12:00:00Z`) + i * 86_400_000).toISOString() }));
  const h30 = { hours: 6000, estimated: 5, days: 30 };
  assert.match(popup('costPerHour', { ...g, days: days('2026-11-01', 30), humanHours: h30 }, range).body, /\$100 cost ÷ 6000 hours = <strong>\$0\.0167<\/strong>/);
  assert.match(popup('costPerHour', { ...g, days: days('2026-11-01', 30), humanHours: { hours: null, estimated: 0, days: 30 } }, range).body, /No estimates yet/);
  // Amounts per month: December $500, October copied from September's $200, each day at its own month's rate.
  const costs = { first: '2026-09', current: '2026-12', next: '2027-01', months: [{ month: '2026-09', amount: 200, copied: false }, { month: '2026-10', amount: 200, copied: true }, { month: '2026-11', amount: 300, copied: false }, { month: '2026-12', amount: 500, copied: false }] };
  const inDec = popup('monthlyCost', { ...g, days: days('2026-12-05', 10) }, range, '', costs);
  assert.match(inDec.title, /^Monthly Cost: \$500,/, 'a timeframe inside one month shows that month\'s amount');
  assert.match(inDec.body, /December 2026<\/td><td class="count">\$500<\/td><td class="count">Typed in<\/td><td class="count">10 days<\/td><td class="count">\$161\.29<\/td>/);
  assert.doesNotMatch(inDec.body, /cost-save/, 'no editor unless an admin');
  assert.match(popup('monthlyCost', { ...g, days: days('2026-10-10', 5) }, range, '', costs).body, /October 2026<\/td><td class="count">\$200<\/td><td class="count">Copied from the month before/);
  // Two months: Nov 29-30 at 300 ÷ 30, Dec 1-2 at 500 ÷ 31.
  const two = popup('monthlyCost', { ...g, days: days('2026-11-29', 4) }, range, '', costs);
  assert.match(two.body, /November 2026.*2 days.*\$20<\/td>.*December 2026.*2 days.*\$32\.26<\/td>.*Total<\/th><td class="count">\$52\.26<\/td>/s);
  assert.match(two.title, /^Monthly Cost: \$391\.94,/, 'cost per 30 days of the timeframe');
  assert.match(popup('costPerHour', { ...g, days: days('2026-11-29', 4), humanHours: { hours: 10, estimated: 1, days: 4 } }, range, '', costs).body, /\$52\.26 cost ÷ 10 hours = <strong>\$5\.2258<\/strong>/);
  // An admin also gets one row per month from September 2026 to next month, newest first, next month empty.
  const edit = popup('monthlyCost', { ...g, days: days('2026-12-05', 10) }, range, '', costs, true).body;
  assert.deepEqual([...edit.matchAll(/<tr data-month="([^"]+)"/g)].map((m) => m[1]), ['2027-01', '2026-12', '2026-11', '2026-10', '2026-09']);
  assert.match(edit, /id="cost-2027-01" class="cost-amount" type="text" inputmode="decimal" autocomplete="off" value=""/);
  assert.match(edit, /id="cost-2026-12"[^>]*value="500"/);
  assert.equal((edit.match(/cost-save/g) ?? []).length, 5);
  assert.deepEqual(['5', '5.5', ' $12.25 ', '0', '1000000'].map(costTyped), [5, 5.5, 12.25, 0, 1_000_000]);
  assert.deepEqual(['', '-5', 'abc', '1.234', '1000000.01', '1e3'].map(costTyped), [null, null, null, null, null, null]);
  assert.match(popup('costPerHour', g, range, 'fix').title, /Every Type Only/);
  assert.match(popup('featurePct', { ...g, finished: 0, byType: { feature: { finished: 0 } } }, range).body, /No task finished/);
  assert.match(popup('hoursPerFeature', { ...g, byType: { feature: { finished: 0 } } }, range).body, /No feature finished/);
  assert.match(popup('tasks', { ...f, lists: { tasks: [], features: [] } }, { preset: 'all' }).body, /No task finished/);
  assert.match(popup('tasks', f, { preset: 'all' }).title, /All Time$/);
});

test('Reporting: no explanation paragraphs on the page; each section has an "i" button opening its own popup (SP-557)', () => {
  const src = readFileSync(WEB('page-reporting.mjs'), 'utf8');
  const draw = src.slice(src.indexOf('main.innerHTML = `'), src.indexOf('const looks = stageLooks'));
  assert.doesNotMatch(draw, /<h2>[^<]*<\/h2>\s*<p class="quiet">/, 'headings go straight to their figures');
  assert.doesNotMatch(src, /how-open|how-counted|howCountedDialog|HOW_COUNTED/, 'the single How It\'s Counted popup is gone');
  assert.doesNotMatch(src, /<p class="quiet">All time\.<\/p>/);
  const list = src.slice(src.indexOf('const SECTION_INFO'), src.indexOf('SECTION_INFO[\'Tasks with the Most Time\']'));
  assert.deepEqual([...list.matchAll(/^  '([^']+)': /gm)].map((m) => m[1]), ['By Type', 'Efficiency', 'Who Started', 'Key Performance Indicators', 'Human Hours', 'Where the Time Goes', 'Weekly Reports', 'Open Now', 'Outcomes', 'Merge Conflicts', 'Suggestions', 'Tasks with the Most Time']);
  // Every section with a heading draws it through sectionHead, so none lacks its button.
  for (const name of ['Key Performance Indicators', 'By Type', 'Efficiency', 'Who Started', 'Human Hours', 'Where the Time Goes', 'Open Now', 'Tasks with the Most Time', 'Outcomes', 'Suggestions', 'Merge Conflicts', 'Weekly Reports']) {
    assert.ok(src.includes(`sectionHead(${name === 'Key Performance Indicators' ? 3 : 2}, '${name}')`), name);
  }
  assert.match(src, /<button type="button" class="section-info" aria-haspopup="dialog" aria-label="About \$\{escapeHtml\(name\)\}"[^\n]*\$\{INFO_ICON\}<\/button>/);
  assert.match(src, /<dialog class="kpi-details section-info-dialog"[^\n]*<h2 id="\$\{id\}">\$\{escapeHtml\(name\)\}<\/h2>[^\n]*Close<\/button><\/div><\/dialog>/);
  assert.match(src, /head\.querySelector\('button\.section-info'\)\.addEventListener\('click', \(\) => dialog\.showModal\(\)\);/);
  assert.match(src, /All time\. A conflict is a pull request that stopped merging into main/);
  for (const kept of ['tasks are listed', 'conflicts whose note names its files', 'No merges or conflicts recorded yet', 'Waiting on you right now', 'API Usage</a>']) assert.ok(src.includes(kept), kept);
});

test('Reporting: no table cell wraps: a dash with a title for nothing, short headings, one-line cells, long task names cut off', () => {
  const src = readFileSync(WEB('page-reporting.mjs'), 'utf8');
  assert.match(src, /function none\(text\) \{\s*return `<span class="quiet" title="\$\{text\}">–<\/span>`;/);
  assert.match(src, /<span title="about \$\{Number\(x\.humanHours\.perDay\)\} human hour[^\n]*h\/day<\/span>/);
  for (const [full, short] of [['Waiting on You (Median)', 'Waiting (Median)'], ['Closed (Not Finished) (#)', 'Not Finished (#)'], ['Time to Finish (Median)', 'To Finish (Median)'], ['Per Merged Pull Request', 'Per Merge']]) {
    assert.ok(src.includes(`<th class="count" title="${full}">${short}</th>`), short);
  }
  assert.equal(src.split('<td class="name task" title="${escapeHtml(x.name)}">').length - 1, 5, 'every list of tasks: most time, outcomes, conflicts, the two indicator lists');
  const css = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  assert.match(css, /table\.report th, table\.report td \{ white-space: nowrap; \}/);
  assert.match(css, /td\.name\.task \{ max-width: 20rem; overflow: hidden; text-overflow: ellipsis; \}/);
  assert.match(css, /\.report-card table\.counts :is\(th, td\) \{[^}]*white-space: nowrap;/);
});

test('Reporting: the three long lists are drawn shut, each with a Show All button (SP-552)', () => {
  const src = readFileSync(WEB('page-reporting.mjs'), 'utf8');
  const cut = (from, to) => src.slice(src.indexOf(from), src.indexOf(to));
  assert.match(src, /<button type="button" class="btn btn-sm fold-toggle\$\{extra\}" data-open="\$\{open\}" aria-expanded="false">Show All<\/button>/);
  const outcomes = cut('function outcomesHtml', '/** A cell with nothing to show');
  assert.match(outcomes, /<div class="report-fold collapsed">\s*\$\{foldButton\(/);
  assert.match(outcomes, /<tr class="fold-more">/, 'the task rows are hidden, the totals are not');
  const most = cut('const splitTickets', 'const conflictsHtml');
  assert.match(most, /<tr class="total"><td>Totals<\/td>/);
  assert.match(most, /\$\{foldButton\(\)\}[^\n]*<tbody>\$\{totals\}\$\{rows\}<\/tbody>/);
  assert.match(most, /<tr class="fold-more">/);
  assert.match(src, /<div class="time-split-list report-fold collapsed">/);
  const conflicts = cut('function conflictSection', '/** A date picker');
  assert.match(conflicts, /<div class="report-fold collapsed">\s*\$\{summary\}\s*\$\{foldButton\(\)\}/);
  assert.match(conflicts, /<div class="fold-more">\s*<h3>Every Conflict<\/h3>\s*\$\{list\}\s*<\/div>/, 'Every Conflict only when opened');
  assert.match(conflicts, /i < 3 \? '' : ' class="fold-more"'/, 'three files while shut');
  const css = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.report-fold\.collapsed \.fold-more \{ display: none; \}/);
});

test('Reporting: the Suggestions section draws the totals and both splits, or one plain line with no runs (SP-568)', () => {
  const src = readFileSync(WEB('page-reporting.mjs'), 'utf8');
  const fn = src.slice(src.indexOf('export function suggestionsHtml'), src.indexOf('/** A cell with nothing to show')).replace('export ', '');
  const suggestionsHtml = new Function('escapeHtml', 'sectionHead', 'none', `${fn}\nreturn suggestionsHtml;`)(
    (t) => String(t).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll("'", '&#39;'), (level, name) => `<h${level}>${name}</h${level}>`, (title) => `<span title="${title}">–</span>`);
  const tally = (runs, shown, filed, endings) => ({ runs, shown, filed, share: shown ? filed / shown : null, endings: { open: 0, done: 0, duplicate: 0, 'wont-do': 0, other: 0, ...endings } });
  const total = tally(3, 7, 3, { open: 1, done: 1, duplicate: 1 });
  const endings = [['open', 'Still Open'], ['done', 'Done'], ['duplicate', 'Duplicate'], ['wont-do', "Won't Do"], ['other', 'Other']].map(([key, label]) => ({ key, label }));
  const html = suggestionsHtml({ total, endings, byType: [{ label: 'Fix', ...total }], byGuidance: [{ label: 'With Guidance', ...total }] });
  const row = (name) => [...html.match(new RegExp(`<td class="name">${name}</td>(.*?)</tr>`))[1].matchAll(/<td class="count">(.*?)<\/td>/g)].map((m) => m[1]);
  for (const name of ['Totals', 'Fix', 'With Guidance']) assert.deepEqual(row(name), ['3', '7', '3', '43%', '1', '1', '1', '0', '0'], name);
  assert.match(html, /Percent Filed/);
  assert.match(suggestionsHtml({ total: tally(0, 0, 0), endings, byType: [], byGuidance: [] }), /<p class="quiet">No suggestion runs in this timeframe<\/p>/);
});

test('Reporting: the Human Hours tile has an "i" beside its label opening the method dialog, which links to the document (SP-607)', () => {
  const src = readFileSync(WEB('page-reporting.mjs'), 'utf8');
  assert.match(src, /data-kpi="\$\{kpiKeys\[i\]\}" aria-haspopup="dialog">\$\{label\}<\/button>\$\{kpiKeys\[i\] === 'hours' \? HOURS_METHOD_INFO : ''\}<\/dt>/, 'the icon sits right of the label, outside its button');
  const dialog = src.slice(src.indexOf('const HOURS_METHOD_INFO'), src.indexOf('const infoId'));
  assert.match(dialog, /\$\{INFO_ICON\}/);
  assert.match(dialog, /<h2 id="info-human-hours-method">How Human Hours Are Estimated<\/h2>/);
  assert.match(dialog, /has not been validated/);
  assert.match(dialog, /href="\/docs\/spirality\/HUMAN_HOURS\.md"/);
  assert.match(src, /method\.addEventListener\('click', \(\) => dialog\.showModal\(\)\)/);
  const doc = readFileSync(new URL('../docs/HUMAN_HOURS.md', import.meta.url), 'utf8');
  assert.match(doc, /^# How Human Hours Are Estimated/);
  assert.match(doc, /It has not been validated/);
  const css = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  assert.match(css, /^dialog\.section-info-dialog\.kpi-method-dialog p \{ margin: 0 0 var\(--space-2\)/m, 'out-weighs dialog.section-info-dialog p, so the paragraphs keep their gap');
});

test('Reporting: the Weekly Reports list shows ten, Show More Reports holds the rest in a scrolling box, and a failed read says so (SP-614)', async () => {
  const src = readFileSync(WEB('page-reporting.mjs'), 'utf8');
  const fn = src.slice(src.indexOf('export function weeklyList'), src.indexOf('/** Fill the list, and again'));
  const weeklyList = new Function('escapeHtml', 'REPORTS_SHOWN', 'reportHref', `${fn.replace('export ', '')}return weeklyList;`)(
    (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;'), 10, (slug, id) => `/docs/progress-reports/${slug}/${id}`);
  const rows = (n) => Array.from({ length: n }, (_, i) => ({ slug: 'alpha', id: n - i, title: `Report ${n - i}`, projectName: 'Alpha' }));
  const twelve = weeklyList(rows(12), true);
  assert.equal([...twelve.matchAll(/<tr><td>/g)].length, 12);
  assert.match(twelve, /^<div class="table-wrap"><table class="weekly-rows"><thead><tr><th scope="col">Project<\/th><th scope="col">Time Frame<\/th><\/tr><\/thead><tbody>(<tr>[^\n]*?<\/tr>){10}<\/tbody><\/table><\/div><div class="weekly-more" id="weekly-more" hidden><div class="table-wrap"><table class="weekly-rows"><thead>/);
  assert.match(twelve, /<td>Alpha<\/td><td><a href=/, 'All Projects names the project on each row');
  assert.match(weeklyList(rows(2), false), /<th scope="col">Time Frame<\/th><\/tr><\/thead>/);
  assert.doesNotMatch(weeklyList(rows(2), false), /Project<\/th>|Alpha/, 'one project: no project column');
  assert.match(twelve, /Show More Reports<\/button>/);
  assert.doesNotMatch(weeklyList(rows(10), false), /Show More Reports|Alpha/);
  assert.match(weeklyList(null, true), /could not be read/);
  assert.match(weeklyList([], true), /No weekly reports yet/);
  assert.match(weeklyList([], true, 'Bad write'), /class="error">Bad write/);
  const css = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.weekly-more \{ max-height: 16rem; overflow-y: auto; \}/);
  assert.doesNotMatch(css, /recent-pickers|recent-rows/);
  assert.match(css, /--weekly-gradient-from: #c2f5e6;/);
  assert.match(css, /\.weekly-reports \{[^}]*border: 1px solid var\(--navy\)[^}]*linear-gradient\(to bottom, var\(--weekly-gradient-from\), var\(--bg-surface\)\)/);
});

test('Reporting: the Task Productivity switches live outside drawReporting, so a filter change keeps them (SP-736)', () => {
  const app = pageScript();
  const fn = app.slice(app.indexOf('async function drawReporting('), app.indexOf('function productivityChart('));
  assert.match(app, /^const chartOff = \{\};$/m, 'the on/off record is made once, at the top of the file');
  assert.doesNotMatch(fn, /const off = \{\};/, 'a redraw no longer makes a fresh record');
  assert.match(fn, /productivityChart\(f\.days, chartFrom, chartOff, marksOf\(annotationRead\?\.list\)\)/, 'the first draw of a redraw uses the kept record');
  assert.match(fn, /const off = chartOff;/, 'a click flips the kept record');
});

test('Reporting starts from the Type and timeframe kept in the browser, working a preset out again from today (SP-738)', () => {
  const src = pageScript();
  const pick = (name) => new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`).exec(src)[0];
  const frames = /const TIMEFRAMES = \[[\s\S]*?\n\];/.exec(src)[0];
  const code = `${frames}\n${pick('pickerDay')}\n${pick('timeframeOf')}\n${pick('localDay')}\n${pick('keptReportChoices')}\nreturn keptReportChoices;`;
  const kept = new Function(code)();
  const today = new Date(2026, 11, 24);
  assert.deepEqual(kept({ type: 'Fix', preset: 'all', from: '', to: '' }, today), { range: { preset: 'all', from: '', to: '' }, type: 'Fix' });
  assert.deepEqual(kept({ type: '', preset: 'week', from: '2020-01-01', to: '2020-01-08' }, today), { range: { preset: 'week', from: '2026-12-17', to: '2026-12-23' }, type: '' }, 'a preset is dated from today, not from the day it was picked');
  assert.deepEqual(kept({ type: 'UX', preset: 'custom', from: '2026-11-01', to: 'junk' }, today), { range: { preset: 'custom', from: '2026-11-01', to: '' }, type: 'UX' }, 'a custom range keeps its days');
  assert.deepEqual(kept(null, today), { range: { preset: 'month', from: '2026-11-24', to: '2026-12-23' }, type: '' }, 'nothing kept is the usual Last 30 Days, ending yesterday');
  assert.deepEqual(kept({ preset: 'nonsense', type: 7 }, today).range.preset, 'month');
  assert.match(src, /\(\{ range, type \} = keptReportChoices\(reportChosen \?\? keptFilters\(REPORT_FILTERS_KEY\)\)\);/, 'arriving reads them');
  assert.match(src, /reportChosen = \{ type: r\.type \?\? '', preset: range\.preset, from: range\.from, to: range\.to \};\s*keepFilters\(REPORT_FILTERS_KEY, reportChosen\);/, 'every draw keeps what it drew');
});

test('Reporting tiles: the Metric and Value tables use short labels so they fit a 267 pixel tile on one line (SP-743)', () => {
  const draw = readFileSync(new URL('./web/page-reporting.mjs', import.meta.url), 'utf8');
  const css = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  for (const label of ['Live Within a Day', 'Never Needed Your Answer', 'Tasks Sent Back', 'Estimated', 'Per Task', 'Working', 'Waiting for a Lane']) assert.ok(draw.includes(`'${label}'`), label);
  assert.doesNotMatch(draw, /estimated`/, 'the value says "5 of 7", not "5 of 7 estimated"');
  assert.match(css, /\.report-card table\.counts :is\(th, td\) \{[^}]*white-space: nowrap/, 'cells stay on one line, so the labels must be short');
});

test('Reporting: the two pods, the chart pod and every report card share one 20 pixel corner (SP-782)', () => {
  const css = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  for (const sel of ['.kpi-pod', '.weekly-reports', '.productivity-chart', '.report-card']) {
    const escaped = sel.replace('.', '\\.');
    const rule = new RegExp(`^${escaped} \\{[^}]*\\}`, 'm').exec(css);
    assert.ok(rule, `${sel} has a rule`);
    assert.match(rule[0], /border-radius: var\(--radius-container\)/, `${sel} uses the container corner`);
  }
  assert.match(css, /--radius-container: 20px;/, 'the container corner is 20px');
});

// ── Reporting never stays on "Loading…" ──────────────────────────────────────

test('Reporting: one report reads each ticket\'s comments and events from the database once', () => {
  const r = reportingStore();
  try {
    for (let i = 0; i < 3; i += 1) r.ticket('alpha', 5, [4, 'building'], [3, 'live']);
    const plain = reportsOf(r.store, { now: r.now, custom: { all: true } });
    const reads = { listComments: [], listEvents: [] };
    const counted = Object.create(r.store);
    for (const name of Object.keys(reads)) counted[name] = (id) => { reads[name].push(id); return r.store[name](id); };
    assert.deepEqual(reportsOf(counted, { now: r.now, custom: { all: true } }), plain);
    for (const [name, ids] of Object.entries(reads)) {
      assert.equal(new Set(ids).size, 3, `${name} read every ticket`);
      assert.equal(ids.length, 3, `${name} read a ticket more than once`);
    }
  } finally { r.done(); }
});

/** The page script's own readWithin and api, run with a stand-in fetch; `read` is a read with Reporting's time limit. */
function readsWith(fetch) {
  const app = pageScript();
  const take = (name) => new RegExp(`\\n(?:async )?function ${name}\\([\\s\\S]*?\\n\\}\\n`).exec(app)[0];
  const parts = [/\nclass SignedOut [^\n]*\n/, /\nclass Refused [\s\S]*?\n\}\n/].map((p) => p.exec(app)[0]);
  const { api } = new Function('fetch', `const READ_TIMEOUT_MS = 20; let recording = null; let writing = 0; const giveUpIfAsking = () => {};
    ${parts.join('')} ${take('readWithin')} ${take('api')} return { api };`)(fetch);
  return { api, read: (path) => api('GET', path, undefined, { limited: true }) };
}

/** A fetch that never answers, only stopping when it is given up. */
const stalled = (path, { signal }) => new Promise((ok, no) => {
  const alive = setTimeout(() => no(new Error('never given up')), 5_000);
  signal.addEventListener('abort', () => { clearTimeout(alive); no(signal.reason); });
});

test('Reporting: a read that stalls is asked once more, then says the tracker did not answer', async () => {
  let asked = 0;
  await assert.rejects(readsWith((...a) => { asked += 1; return stalled(...a); }).read('/reports'), /The tracker did not answer\. Reload the page to try again\./);
  assert.equal(asked, 2);
  asked = 0;
  const { read } = readsWith((...a) => { asked += 1; return asked === 1 ? stalled(...a) : Promise.resolve(Response.json({ ok: 1 })); });
  assert.deepEqual(await read('/reports'), { ok: 1 });
});

test('Reporting: a read refused at once is not asked again, and a refusal or an answer that is not JSON reads as before', async () => {
  let asked = 0;
  await assert.rejects(readsWith(() => { asked += 1; return Promise.reject(new TypeError('Failed to fetch')); }).read('/reports'), /Failed to fetch/);
  assert.equal(asked, 1);
  await assert.rejects(readsWith(async () => new Response('<p>')).read('/reports'), /not JSON/);
  await assert.rejects(readsWith(async () => Response.json({ message: 'no such type' }, { status: 400 })).read('/reports'), (e) => e.status === 400 && e.message === 'no such type');
});

test('Only the reads that draw Reporting have the time limit: every other read, the Pipeline Status pod\'s included, and any write is one plain fetch', async () => {
  for (const [method, opts] of [['GET', undefined], ['GET', { unrecorded: true }], ['PUT', { limited: true }]]) {
    const seen = [];
    await readsWith(async (path, options) => { seen.push(options); return Response.json({}); }).api(method, '/pipeline', undefined, opts);
    assert.equal(seen.length, 1);
    assert.ok(!('signal' in seen[0]), `${method} ${JSON.stringify(opts)} has no limit`);
  }
  const app = pageScript();
  assert.deepEqual(app.match(/\{ limited: [^}]*\}/g).sort(), ['{ limited: reportingDraw }', '{ limited: true }'], 'asked for by route()\'s sign-in check on Reporting and by drawReporting\'s reads, nowhere else');
});

/** drawReporting up to where it draws, run for real: `answer(path)` answers each read, and it resolves to 'drew'. */
function reportingDraws(answer, page = { on: true }) {
  const draw = pageScript().slice(pageScript().indexOf('async function drawReporting('));
  const head = draw.slice(0, draw.indexOf("setTitle('Reporting · Tracker');"));
  class LeftReporting extends Error {}
  class SignedOut extends Error {}
  class Refused extends Error {}
  const run = new Function('api', 'timeframeOf', 'reportsPath', 'keptFilters', 'keepFilters', 'keptReportChoices', 'keepHeld', 'onReporting', 'LeftReporting', 'SignedOut', 'Refused',
    `let drawn = 0; let weeklyPick = null; let reportChosen = null; const REPORT_FILTERS_KEY = 'k';\n${head}return 'drew';\n}\nreturn drawReporting;`)(
    (method, path) => answer(path), () => ({ preset: 'month' }), (slug, range, type) => `/reports?type=${type}`, () => ({}), () => {},
    () => ({ range: { preset: 'month' }, type: '' }), () => {}, () => page.on, LeftReporting, SignedOut, Refused);
  return { run, page, LeftReporting, SignedOut };
}

test('Reporting: a draw whose place a newer pick or another page took ends without a word, whether its read fails, answers late or is signed out', async () => {
  for (const held of ['/projects', '/reports?type=', '/monthly-costs', '/day-annotations']) {
    for (const how of ['fail', 'answer', 'signed out']) {
      for (const by of ['a newer pick', 'another page']) {
        let first = true;
        let settleHeld;
        const d = reportingDraws((path) => {
          if (path !== held || !first) return Promise.resolve({ projects: [], annotations: [] });
          first = false;
          return new Promise((ok, no) => { settleHeld = () => (how === 'answer' ? ok({ projects: [], annotations: [] }) : no(how === 'fail' ? new Error('The tracker did not answer.') : new d.SignedOut())); });
        });
        const old = d.run();
        await settle();
        if (by === 'another page') d.page.on = false;
        else assert.equal(await d.run('', { preset: 'month' }, 'feature'), 'drew');
        settleHeld();
        await assert.rejects(old, d.LeftReporting, `${held}, ${how}, ${by}`);
      }
    }
  }
  const alone = reportingDraws(async (path) => { if (path.startsWith('/reports')) throw new Error('The tracker did not answer.'); return { projects: [] }; });
  await assert.rejects(alone.run(), /The tracker did not answer\./, 'with nothing newer it is told');
});

test('Reporting: route() and a filter pick say nothing for a draw that was left, and an older draw never draws Reporting', () => {
  const app = pageScript();
  assert.match(app, /if \(err instanceof LeftReporting\) return false;\s*if \(reportingDraw && \(began\.seq !== drawSeq \|\| began\.address !== here\(\)\)\) return false;/);
  assert.match(app, /if \(reportingDraw && !signedIn && reportingAsks\(\) !== asksBefore\) return false;/, 'a pick made while the sign-in check waited stays');
  assert.match(app, /await drawReporting\(\);\s*\/\/[^\n]*\n\s*if \(began\.address !== here\(\)\) return false;/);
  assert.match(app, /drawReporting\(project, picked, kind\)\.catch\(\(err\) => \{ if \(err instanceof LeftReporting\) return undefined;/);
});

/** boot.js run on a stand-in page; `kept` is the tab's session storage, `answers(n)` whether the tracker answers try n, waits pass at once. */
function bootOn({ kept = new Map(), answers = () => true, loaded = [] } = {}) {
  const page = { reloads: 0, said: null, tries: 0, timers: [], started: {} };
  class HTMLScriptElement {}
  const window = { addEventListener: (type, run, capture) => { assert.deepEqual([type, capture], ['error', true]); page.scriptFails = () => run({ target: new HTMLScriptElement() }); } };
  const document = {
    documentElement: { dataset: page.started },
    createElement: () => ({ setAttribute() {} }),
    getElementById: () => ({ replaceChildren: (line) => { page.said = line.textContent; } }),
  };
  const sessionStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
  const fetch = async () => {
    page.tries += 1;
    if (!answers(page.tries, page)) throw new TypeError('Failed to fetch');
    return { ok: true };
  };
  const setTimeout = (run, ms) => { if (ms === 30_000) page.timers.push(run); else setImmediate(run); };
  new Function('window', 'document', 'sessionStorage', 'location', 'setTimeout', 'HTMLScriptElement', 'fetch', 'performance', readFileSync(WEB('boot.js'), 'utf8'))(
    window, document, sessionStorage, { origin: 'http://mini', reload: () => { page.reloads += 1; } }, setTimeout, HTMLScriptElement, fetch, { getEntriesByType: () => loaded },
  );
  return page;
}

/** Let boot.js finish every wait it is on. */
const settle = async () => { for (let i = 0; i < 60; i += 1) await new Promise((r) => { setImmediate(r); }); };

const NOT_LOADED = 'The page did not finish loading. Reload it to try again.';

test('The page: a page file that does not load reloads the page once, then says so instead of Loading…', async () => {
  const kept = new Map();
  const first = bootOn({ kept });
  first.scriptFails();
  await settle();
  assert.deepEqual([first.reloads, first.said], [1, null]);
  const second = bootOn({ kept });
  second.scriptFails();
  await settle();
  assert.deepEqual([second.reloads, second.said], [0, NOT_LOADED]);
});

test('The page: it reloads only once the tracker answers, and says so when the tracker stays down', async () => {
  const back = bootOn({ answers: (n) => n >= 4 });
  back.scriptFails();
  await settle();
  assert.deepEqual([back.tries, back.reloads, back.said], [4, 1, null]);
  const down = bootOn({ answers: () => false });
  down.scriptFails();
  await settle();
  assert.deepEqual([down.tries, down.reloads, down.said], [12, 0, NOT_LOADED]);
});

test('The page: boot.js never holds the page up, and notices a page file that failed before it ran', async () => {
  assert.match(readFileSync(WEB('index.html'), 'utf8'), /<script async src="\/web\/boot\.js"><\/script>/);
  const file = (name, responseStatus) => ({ name: `http://mini/web/${name}`, responseStatus });
  for (const [loaded, reloads] of [[[file('page-docs.mjs', 0)], 1], [[file('page-docs.mjs', 502)], 1], [[file('app.mjs', 200), file('page-docs.mjs', 304), file('page-tasks.mjs', undefined), file('icon.png', 404)], 0]]) {
    const page = bootOn({ loaded });
    await settle();
    assert.equal(page.reloads, reloads, JSON.stringify(loaded));
  }
});

test('The page: one that starts late, while boot.js waits, is not reloaded', async () => {
  const page = bootOn({ answers: (n, p) => { p.started.started = 'yes'; return true; } });
  page.timers[0]();
  await settle();
  assert.deepEqual([page.tries, page.reloads, page.said], [1, 0, null]);
});

test('Reporting: only a refused Type falls back to Any; a read with no answer keeps the Type and is told', () => {
  assert.match(pageScript(), /if \(!\(err instanceof Refused && err\.status === 400\) \|\| chosen !== undefined \|\| !type\) throw err;\s*type = '';/);
});

test('The page: once app.mjs has started, boot.js leaves the page alone; index.html loads it and the server serves it', async () => {
  const page = bootOn();
  page.started.started = 'yes';
  for (const run of page.timers) run();
  assert.deepEqual([page.reloads, page.said], [0, null]);
  assert.match(pageScript(), /document\.documentElement\.dataset\.started = 'yes';\nroute\(\);/);
  const html = readFileSync(WEB('index.html'), 'utf8');
  assert.ok(html.indexOf('/web/boot.js') > 0 && html.indexOf('/web/boot.js') < html.indexOf('/web/app.mjs'), 'asked for first');
  const f = await fixture();
  try {
    const res = await fetch(`${f.url}/web/boot.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/javascript/);
  } finally { await f.cleanup(); }
});

test('Tasks by Day: each bar\'s list is as long as its number, with a Type picked, one project, All Projects and all time (SP-784)', () => {
  const r = reportingStore();
  try {
    r.ticket('alpha', 6, [2, 'live']);
    r.ticket('beta', 6, [2, 'live']);
    r.ticket('alpha', 3);
    r.ticket('beta', 40, [9, 'live']);
    const r2 = r.store.listProjects();
    assert.ok(r2.length >= 2);
    const range = { from: r.now - 14 * DAY, to: r.now };
    for (const opts of [{}, { project: 'alpha' }, { project: 'beta' }, { type: 'none' }, { type: 'fix' }]) {
      for (const custom of [range, { all: true }]) {
        const rep = reportsOf(r.store, { now: r.now, custom, ...opts });
        assert.ok(rep.custom.days.length > 0);
        for (const d of rep.custom.days) {
          assert.equal(d.tasks.started.length, d.started, JSON.stringify(opts));
          assert.equal(d.tasks.finished.length, d.finished, JSON.stringify(opts));
        }
        assert.equal(rep.custom.days.reduce((n, d) => n + d.tasks.finished.length, 0), rep.custom.finished);
      }
    }
  } finally { r.done(); }
});

test('Tasks by Day: the dialog\'s columns show each task, its annotations as plain text, and a form only for a person who may write (SP-784)', () => {
  const src = pageScript();
  const body = /function dayDialogBody\([\s\S]*?\n\}\n/.exec(src)[0];
  const mountain = /const mountainTime = [\s\S]*?\}\);\n/.exec(src)[0];
  const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const draw = new Function('escapeHtml', 'statusName', `${mountain}\n${body}\nreturn dayDialogBody;`)(escapeHtml, (s) => s.replace(/^./, (c) => c.toUpperCase()));
  const types = [{ key: 'fix', label: 'Fix' }];
  const names = new Map([['alpha', 'Alpha']]);
  const tasks = [{ id: 'AL-1', name: 'Fix <b>it</b>', type: 'fix', status: 'in review', project: 'alpha' }];
  const notes = [{ id: 4, project: null, projectName: null, body: '<script>alert(1)</script>', author: 7, authorName: 'Dane', at: '2026-12-14T22:05:00Z' }];
  const html = draw({ tasks, notes, types, names, everyProject: true, may: () => true, canWrite: true });
  assert.ok(!html.includes('<script>') && !html.includes('<b>'), 'typed text is escaped');
  assert.match(html, /<a href="\/t\/AL-1">AL-1<\/a>/);
  assert.match(html, /<td>Fix<\/td><td>In review<\/td><td>Alpha<\/td>/, 'the type, status and (on All Projects) the project');
  assert.match(html, /Dane, Dec 14, 3:05 PM MST · All Projects/, 'who and when, in Mountain time');
  assert.match(html, /<label for="day-note-text">Annotation<\/label>[^]*Add Annotation/);
  assert.match(html, /day-note-delete">Delete</);
  assert.ok(html.indexOf('<form') < html.indexOf('<ul class="day-notes">'), 'the form comes first, the saved annotations under it');
  assert.ok(html.indexOf('</form>') < html.indexOf('day-note-result'), 'the status line is outside the form, so a failed delete is said even with no form');
  assert.match(draw({ tasks: [], notes: [], types, names, everyProject: false, may: () => true, canWrite: false }), /day-note-result/);
  const readOnly = draw({ tasks: [], notes: [], types, names, everyProject: false, may: () => false, canWrite: false });
  assert.doesNotMatch(readOnly, /<form|day-note-delete|<th>Project/);
  assert.match(readOnly, /No tasks in this bar\./);
  assert.match(readOnly, /No annotations on this day yet\./);
  assert.match(draw({ tasks: [], notes: [], types, names, everyProject: false, may: () => false, canWrite: false, notesRead: false }), /could not be read/);
});

test('Tasks by Day: a mark takes the mouse, opens a bar that is on, and a save holds the dialog open (SP-784)', () => {
  const src = pageScript();
  const css = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.productivity-chart \.day-mark \{[^}]*pointer-events: all;[^}]*cursor: pointer;/);
  assert.match(src, /const on = \['started', 'finished'\]\.filter\(\(k\) => !off\[k\]\);/, 'a mark picks a series that is switched on');
  assert.match(src, /dialog\.addEventListener\('cancel', \(e\) => \{ if \(busy\) e\.preventDefault\(\); \}\);/, 'Escape waits for the save or delete');
  assert.match(src, /dialog\.addEventListener\('keydown', \(e\) => \{ if \(busy && e\.key === 'Escape'\) e\.preventDefault\(\); \}\);/, 'the first Escape is stopped at keydown too');
  assert.match(src, /box\.readOnly = on;/, 'the box is read-only while a request waits');
  assert.match(src, /setAttribute\('aria-disabled', String\(on\)\)/, 'busy buttons keep the keyboard focus inside the dialog');
  assert.doesNotMatch(src, /\.day-note-delete'\)\) b\.disabled/, 'a disabled button would drop the focus out of the dialog');
  assert.match(src, /document\.addEventListener\('keydown', holdEscape, true\)/, 'a held Escape is heard on the document too');
  assert.match(src, /showMessage\(\{ kind: 'error', text: /, 'the message strip is given words, not a bare string');
  assert.match(src, /mine === opening && dialog\.isConnected && dialog\.open/, 'a reply for an earlier opening never touches the one showing');
  assert.match(src, /old\?\.setAttribute\('inert', ''\);/, 'the old chart takes no clicks while new figures load');
  assert.match(css, /dialog\.day-details \.table-wrap:has\(> table\.counts\.day-tasks\) \{[^}]*max-height: 60vh;/, 'the list scrolls in the table box, so headings stay put');
  assert.match(src, /const say = \(text, kept = '', mine = opening\) =>/, 'with no dialog to say it, a failure goes to the message strip with the unsaved text');
  assert.match(src, /if \(busy\) return;\n\s+const id = /, 'a delete does nothing while a request waits');
});

test('Reporting outcomes: the Sent Back column counts only moves from In review to Rework, and the project page figure is unchanged (SP-828)', () => {
  const r = reportingStore();
  try {
    r.ticket('alpha', 6, [5, 'building'], [4, 'rework'], [3, 'building'], [2, 'live']);
    r.ticket('alpha', 6, [5, 'in review'], [4, 'rework'], [3, 'building'], [2.5, 'in review'], [2.2, 'rework'], [2, 'live']);
    const rep = reportsOf(r.store, { now: r.now, custom: { from: r.now - 7 * DAY, to: r.now } });
    assert.equal(rep.custom.outcomes.sentBack, 2, 'two review send-backs; the move from Building is not one');
    assert.deepEqual(rep.custom.outcomes.tasks.map((t) => t.sentBack).sort(), [0, 2]);
    assert.equal(rep.flow.week.sentBack.count, 2, 'the project page still counts every task that entered Rework');
  } finally { r.done(); }
});
