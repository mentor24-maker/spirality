'use strict';

/**
 * The disk hold's decisions (lib/diskHold.js, SP-811), driven with no disk,
 * network or clock. Each test is written against a way the hold could fail:
 * a lane held that should run, one that flaps at the limit, an unreadable
 * disk that stops every lane, or a text said again and again.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const dh = require('./diskHold.js');

const GB = 1024 * 1024 * 1024;
const reading = (freeGb, totalGb = 228) => ({ ok: true, freeBytes: freeGb * GB, totalBytes: totalGb * GB });
const LIMITS = { ...dh.DEFAULTS, from: 'the Settings page', problem: null };
const SETTINGS = (over = {}) => {
  const v = { 'disk.clean-gb': '50', 'disk.hold-build-gb': '20', 'disk.hold-all-gb': '10', 'disk.resume-gb': '25', ...over };
  return { ok: true, text: `paused=off\n${Object.entries(v).map(([k, x]) => `${k}=${x}`).join('\n')}\n` };
};
const verdict = (freeGb, lane, wasHeld = false) => dh.holdVerdict({ reading: reading(freeGb), limits: LIMITS, lane, wasHeld });

test('the defaults are the ticket\'s: clean 50, builds 20, everything 10, start again 25', () => {
  assert.deepEqual({ ...dh.DEFAULTS }, { cleanGb: 50, holdBuildGb: 20, holdAllGb: 10, resumeGb: 25 });
  assert.deepEqual(dh.holdLimitsFrom(SETTINGS()), { cleanGb: 50, holdBuildGb: 20, holdAllGb: 10, resumeGb: 25, from: 'the Settings page', problem: null });
});

test('below 20 GB the build lane is held; review, intake and the others still run', () => {
  assert.equal(verdict(19.9, 'loop-build').held, true);
  for (const lane of ['loop-review', 'loop-intake', 'loop-spec']) assert.equal(verdict(15, lane).held, false, lane);
});

test('below 10 GB every lane but the relay is held; the relay is never held', () => {
  for (const lane of ['loop-build', 'loop-review', 'loop-intake', 'wavecenter-hand-off']) assert.equal(verdict(9.9, lane).held, true, lane);
  for (const free of [50, 15, 0.7, 0]) assert.equal(verdict(free, 'relay').held, false, `relay at ${free}`);
});

test('exactly at a hold limit is not below it', () => {
  assert.equal(verdict(20, 'loop-build').held, false);
  assert.equal(verdict(10, 'loop-review').held, false);
});

test('no flapping: a held lane stays held through the gap and starts again only above 25 GB', () => {
  assert.equal(verdict(19, 'loop-build').next, true);
  assert.equal(verdict(20, 'loop-build', true).held, true, 'back at the hold limit is not enough');
  assert.equal(verdict(24.9, 'loop-build', true).held, true);
  assert.equal(verdict(25, 'loop-build', true).held, true, 'exactly at the start-again limit is not above it');
  const open = verdict(25.1, 'loop-build', true);
  assert.equal(open.held, false);
  assert.equal(open.next, false, 'the memory clears');
  assert.equal(verdict(22, 'loop-build', false).held, false, 'a lane never held is not held in the gap');
});

test('a held lane says why, in words', () => {
  const v = verdict(12.3, 'loop-build');
  assert.match(v.line, /held for disk space: 12\.3 GB free, below the 20 GB limit for new builds; starts again above 25 GB/);
  assert.match(verdict(3, 'loop-review').line, /below the 10 GB limit for new passes/);
});

test('an unreadable disk holds nothing, says so, and leaves the memory alone', () => {
  for (const bad of [{ ok: false, why: 'EACCES' }, null, { ok: true, freeBytes: NaN, totalBytes: 1 }, { ok: true, freeBytes: 5, totalBytes: 1 }]) {
    for (const wasHeld of [false, true]) {
      const v = dh.holdVerdict({ reading: bad, limits: LIMITS, lane: 'loop-build', wasHeld });
      assert.equal(v.held, false);
      assert.equal(v.unknown, true);
      assert.equal(v.next, wasHeld, 'the memory is as it was');
      assert.match(v.line, /cannot be read/);
    }
  }
});

test('limits fall back to the defaults, saying why, when settings are missing, out of range or out of order', () => {
  const cases = [
    [{ ok: false, why: 'HTTP 500' }, /could not be read \(HTTP 500\)/],
    [{ ok: true, text: 'paused=off\n' }, /no disk\.clean-gb line/],
    [SETTINGS({ 'disk.hold-all-gb': '0' }), /not a whole number from 1 to 1000/],
    [SETTINGS({ 'disk.hold-all-gb': '30' }), /out of order/],
    [SETTINGS({ 'disk.resume-gb': '20' }), /out of order/],
  ];
  for (const [settings, why] of cases) {
    const l = dh.holdLimitsFrom(settings);
    assert.equal(l.from, 'the defaults');
    assert.equal(l.holdBuildGb, 20);
    assert.match(l.problem, why);
  }
  assert.equal(dh.holdLimitsFrom(SETTINGS({ 'disk.hold-build-gb': '30', 'disk.resume-gb': '40' })).holdBuildGb, 30);
});

test('the clean-ups are due below 50 GB, at most once an hour, and never on an unreadable disk', () => {
  const now = Date.parse('2026-12-27T20:00:00Z');
  assert.equal(dh.cleanDue({ reading: reading(49), limits: LIMITS, now }).run, true);
  assert.equal(dh.cleanDue({ reading: reading(50), limits: LIMITS, now }).run, false);
  assert.equal(dh.cleanDue({ reading: reading(10), limits: LIMITS, now, lastForcedMs: now - 59 * 60000 }).run, false);
  assert.equal(dh.cleanDue({ reading: reading(10), limits: LIMITS, now, lastForcedMs: now - 61 * 60000 }).run, true);
  assert.equal(dh.cleanDue({ reading: { ok: false, why: 'x' }, limits: LIMITS, now }).run, false);
});

test('the lowest-level text goes once per episode and again only after space has recovered', () => {
  let rec = {};
  const step = (free) => { const p = dh.planLowestPost({ reading: reading(free), limits: LIMITS, record: rec }); rec = p.next; return p.post; };
  assert.equal(step(15), false, 'not at the lowest level yet');
  assert.equal(step(9), true);
  assert.equal(step(8), false);
  assert.equal(step(12), false, 'above the hold but not recovered');
  assert.equal(step(9), false, 'still the same episode');
  assert.equal(step(26), false, 'recovered: closes the episode');
  assert.equal(step(9), true, 'a new episode');
  const unknown = dh.planLowestPost({ reading: { ok: false, why: 'x' }, limits: LIMITS, record: rec });
  assert.equal(unknown.post, false);
  assert.deepEqual(unknown.next, rec);
});

test('the text names free space, the biggest users and what was cleaned', () => {
  const text = dh.renderLowestPost({ reading: reading(7.5), limits: LIMITS, host: 'mac-mini', biggest: [{ name: '~/WebApps', bytes: 90 * GB }], cleaned: 'worktrees' });
  assert.match(text, /^ALARM: the disk on mac-mini is down to 7\.5 GB free of 228 GB/);
  assert.match(text, /Biggest users: ~\/WebApps 90\.0 GB/);
  assert.match(text, /Already cleaned: worktrees/);
});

test('the daily line says free space, what was cleared and what grew most', () => {
  const today = { freeBytes: 30 * GB, users: { a: 10 * GB, b: 5 * GB }, full: true };
  assert.match(dh.renderDailyLine({ today, yesterday: { users: { a: 9 * GB, b: 1 * GB }, full: true }, cleared: '2 worktrees' }), /^disk today: 30\.0 GB free; cleared: 2 worktrees; b grew most \(\+4\.0 GB\)$/);
  assert.match(dh.renderDailyLine({ today }), /nothing to compare with yet/);
  assert.match(dh.renderDailyLine({ today, yesterday: { users: { a: 20 * GB, b: 9 * GB }, full: true } }), /nothing grew/);
  // A folder missing from yesterday's FULL list counts as new, and one only missing from a top-five list cannot be judged.
  const wide = { freeBytes: 30 * GB, users: { big: 30 * GB, grew: 17 * GB, small: 1 * GB }, full: true };
  assert.match(dh.renderDailyLine({ today: wide, yesterday: { users: { big: 30 * GB, grew: 10 * GB, small: 1 * GB }, full: true } }), /grew grew most \(\+7\.0 GB\)/, 'every folder is kept, so a folder that really grew most is named');
  assert.match(dh.renderDailyLine({ today: wide, yesterday: { users: { big: 30 * GB }, full: false } }), /nothing to compare with yet/, 'a top-five list from yesterday is not a comparison');
});

test('the memory file reads only the word held', () => {
  assert.equal(dh.readHeld('held\n'), true);
  assert.equal(dh.readHeld(''), false);
  assert.equal(dh.readHeld('garbage'), false);
});

test('parseCleanupSummary reads the last summary line of a clean-up log, and nothing from a log without one', () => {
  const text = 'kept a: STALE\n1 removed, 2 kept, 0 failed, 5 MB recovered\nmore\n3 removed, 93 kept, 1 failed, 45 MB recovered\n';
  assert.deepEqual(dh.parseCleanupSummary(text), { removed: 3, kept: 93, failed: 1, recovered: '45 MB', notMeasured: 0, last: true });
  assert.deepEqual(dh.parseCleanupSummary('x\n2 removed, 1 kept, 0 failed, 18.0 GB recovered (1 not measured)\n'), { removed: 2, kept: 1, failed: 0, recovered: '18.0 GB', notMeasured: 1, last: true }, 'the ending written when a size could not be read');
  assert.equal(dh.parseCleanupSummary('nothing here'), null);
  assert.equal(dh.parseCleanupSummary(null), null);
});

test('describeCleared names each clean-up, drops runs older than the window, and says FAILED for failures', () => {
  const now = 1_000_000_000;
  const logs = [
    { what: 'worktrees', text: '3 removed, 9 kept, 0 failed, 45 MB recovered\n', mtimeMs: now - 1000 },
    { what: 'temporary files', text: '5 removed, 9 kept, 2 failed, 1 MB recovered\n', mtimeMs: now - 1000 },
    { what: 'ticket leftovers', text: '9 removed, 9 kept, 0 failed, 2 GB recovered\n', mtimeMs: now - 3 * 86400000 },
    { what: 'other', text: null, mtimeMs: null },
  ];
  assert.equal(dh.describeCleared({ logs, now, withinMs: 86400000 }), 'worktrees 3 removed, 45 MB recovered; temporary files 5 removed, 1 MB recovered, 2 FAILED');
  assert.match(dh.describeCleared({ logs, now }), /ticket leftovers 9 removed, 2 GB recovered/);
  assert.equal(dh.describeCleared({ logs: [], now }), null);
});

test('lanesIgnoringHold names a lane that started after its own level began (past the grace), and never the relay', () => {
  const buildMs = Date.parse('2026-12-27T13:00:00');
  const allMs = Date.parse('2026-12-27T23:50:00');
  const start = (t) => `===== 2026-12-27 ${t} START /x =====\n`;
  const logs = [
    { lane: 'wc-loop-build', job: 'loop-build', text: start('21:00:00') },
    { lane: 'wc-loop-review', job: 'loop-review', text: start('15:00:00') },
    { lane: 'sp-loop-build', job: 'loop-build', text: start('12:00:00') },
    { lane: 'near-loop-build', job: 'loop-build', text: start('13:05:00') },
    { lane: 'proj-relay', job: 'relay', text: start('21:00:00') },
  ];
  // Review rightly ran at 15:00: only builds were held until 23:50.
  assert.deepEqual(dh.lanesIgnoringHold({ logs, since: { buildMs, allMs } }), ['wc-loop-build'], 'review obeyed: its level began at 23:50');
  assert.deepEqual(dh.lanesIgnoringHold({ logs, since: { buildMs, allMs: Date.parse('2026-12-27T14:00:00') } }), ['wc-loop-build', 'wc-loop-review']);
  assert.deepEqual(dh.lanesIgnoringHold({ logs, since: { buildMs: null, allMs: null } }), [], 'not held: none to name');
  assert.deepEqual(dh.lanesIgnoringHold({ logs, since: { buildMs, allMs: null }, untilMs: Date.parse('2026-12-27T20:00:00') }), [], 'a start after the hold lifted is not one');
});

test('readSince reads both level times, an older single time as the build level, and nothing as nothing', () => {
  assert.deepEqual(dh.readSince(JSON.stringify({ build: '2026-12-27T20:00:00.000Z', all: null })), { buildMs: Date.parse('2026-12-27T20:00:00.000Z'), allMs: null });
  assert.deepEqual(dh.readSince('2026-12-27T20:00:00.000Z\n'), { buildMs: Date.parse('2026-12-27T20:00:00.000Z'), allMs: null });
  assert.deepEqual(dh.readSince(''), { buildMs: null, allMs: null });
});

test('nextSince records each level when it begins, keeps both until space is above the start-again limit, and ignores an unreadable disk', () => {
  const now = 5000;
  let since = { buildMs: null, allMs: null };
  since = dh.nextSince({ reading: reading(30), limits: LIMITS, prev: since, now });
  assert.deepEqual(since, { buildMs: null, allMs: null });
  since = dh.nextSince({ reading: reading(15), limits: LIMITS, prev: since, now: 1000 });
  assert.deepEqual(since, { buildMs: 1000, allMs: null });
  since = dh.nextSince({ reading: reading(8), limits: LIMITS, prev: since, now: 2000 });
  assert.deepEqual(since, { buildMs: 1000, allMs: 2000 }, 'each level has its own start');
  since = dh.nextSince({ reading: reading(22), limits: LIMITS, prev: since, now: 3000 });
  assert.deepEqual(since, { buildMs: 1000, allMs: 2000 }, 'kept through the gap');
  assert.deepEqual(dh.nextSince({ reading: { ok: false, why: 'x' }, limits: LIMITS, prev: since, now }), since);
  assert.deepEqual(dh.nextSince({ reading: reading(26), limits: LIMITS, prev: since, now }), { buildMs: null, allMs: null });
});

test('sizeBytes reads the clean-ups\' sizes, and addToTally adds each finished run once (a run still going shows the old summary)', () => {
  assert.equal(dh.sizeBytes('18.0 GB'), 18 * GB);
  assert.equal(dh.sizeBytes('45 MB'), 45 * 1024 * 1024);
  assert.equal(dh.sizeBytes('lots'), null);
  const done = (n, size) => `${n} removed, 9 kept, 0 failed, ${size} recovered\n`;
  const log = (text, mtimeMs) => [{ what: 'worktrees', text, mtimeMs }];
  let t = dh.addToTally({ tally: {}, logs: log(done(3, '1.0 GB'), 100) });
  t = dh.addToTally({ tally: t, logs: log(done(3, '1.0 GB'), 100) });
  assert.equal(t.worktrees.runs, 1, 'the same run is counted once');
  t = dh.addToTally({ tally: t, logs: log(`${done(3, '1.0 GB')}start of the next run\n`, 200) });
  assert.equal(t.worktrees.runs, 1, 'a run still going is not counted');
  t = dh.addToTally({ tally: t, logs: log('2 removed, 9 kept, 0 failed, 2.0 GB recovered (1 not measured)\n', 300) });
  assert.deepEqual([t.worktrees.runs, t.worktrees.removed, t.worktrees.bytes, t.worktrees.notMeasured], [2, 5, 3 * GB, 1]);
  assert.equal(dh.describeTally(t), 'worktrees 5 removed, 3.0 GB recovered (1 not measured) over 2 runs');
  assert.equal(dh.describeTally({}), null);
});

test('limits that could not be read keep an existing hold until space is clearly back, and lift nothing by a guess (SP-811)', () => {
  const guessed = { ...LIMITS, problem: 'the Settings page could not be read' };
  const v = (free, wasHeld) => dh.holdVerdict({ reading: reading(free), limits: guessed, lane: 'loop-build', wasHeld });
  assert.equal(v(30, true).held, true, 'above the default 25 GB, but the real limit may be higher');
  assert.match(v(30, true).line, /limits could not be read/);
  assert.equal(v(60, true).held, false, 'clearly back');
  assert.equal(v(30, false).held, false, 'a lane that was not held is not newly held by a guess');
});

test('the lowest text and the daily line say when the folder measuring was cut off or a lane ignored the hold', () => {
  const reading = { ok: true, freeBytes: 8 * dh.GB_BYTES, totalBytes: 228 * dh.GB_BYTES };
  const limits = { ...dh.DEFAULTS };
  assert.match(dh.renderLowestPost({ reading, limits, host: 'm', biggest: [{ name: '~/a', bytes: dh.GB_BYTES }], complete: false }), /cut off/);
  assert.doesNotMatch(dh.renderLowestPost({ reading, limits, host: 'm', biggest: [{ name: '~/a', bytes: dh.GB_BYTES }], complete: true }), /cut off/);
  const today = { freeBytes: 8 * dh.GB_BYTES, users: { a: 1 }, complete: true };
  assert.match(dh.renderDailyLine({ today, ignoring: ['wc-loop-build'] }), /NOT obeying the hold: wc-loop-build$/);
  assert.match(dh.renderDailyLine({ today, ignoring: [] }), /no lane started a pass while held$/);
  assert.doesNotMatch(dh.renderDailyLine({ today }), /hold/);
});
