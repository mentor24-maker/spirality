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
  assert.deepEqual(dh.parseCleanupSummary(text), { removed: 3, kept: 93, failed: 1, recovered: '45 MB', notMeasured: 0, slim: null, last: true });
  assert.deepEqual(dh.parseCleanupSummary('x\n2 removed, 1 kept, 0 failed, 18.0 GB recovered (1 not measured)\n'), { removed: 2, kept: 1, failed: 0, recovered: '18.0 GB', notMeasured: 1, slim: null, last: true }, 'the ending written when a size could not be read');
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

test('lanesIgnoringHold names a lane only when the wake before AND the wake after its start read space below ITS limit', () => {
  const t = (hhmm) => new Date(`2026-12-27T${hhmm}:00`).getTime();
  const start = (hhmm) => `===== 2026-12-27 ${hhmm}:00 START /x =====\n`;
  const logs = [
    { lane: 'wc-loop-build', job: 'loop-build', text: start('21:00') },
    { lane: 'wc-loop-review', job: 'loop-review', text: start('21:00') },
    { lane: 'proj-relay', job: 'relay', text: start('21:00') },
  ];
  const at = (gb) => gb * GB;
  // 15 GB all evening: below the build limit (20), not below the review one (10).
  const low = [[t('20:50'), at(15)], [t('21:10'), at(15)]];
  assert.deepEqual(dh.lanesIgnoringHold({ logs, samples: low, limits: LIMITS }), ['wc-loop-build'], 'review obeyed (only builds are held at 15 GB); the relay is never named');
  const lower = [[t('20:50'), at(8)], [t('21:10'), at(8)]];
  assert.deepEqual(dh.lanesIgnoringHold({ logs, samples: lower, limits: LIMITS }), ['wc-loop-build', 'wc-loop-review']);
  // A dip between two wakes: space was 22 GB at the wake before the start, so a lane that asked then was allowed.
  const dip = [[t('20:50'), at(22)], [t('21:10'), at(19)]];
  assert.deepEqual(dh.lanesIgnoringHold({ logs, samples: dip, limits: LIMITS }), [], 'a dip that began after the lane asked blames nobody');
  const recovered = [[t('20:50'), at(19)], [t('21:10'), at(22)]];
  assert.deepEqual(dh.lanesIgnoringHold({ logs, samples: recovered, limits: LIMITS }), [], 'space back before the next wake: the lane may have asked after it recovered');
  assert.deepEqual(dh.lanesIgnoringHold({ logs, samples: [[t('21:10'), at(8)]], limits: LIMITS }), [], 'no wake before the start (an earlier day\'s start): never counted');
  assert.deepEqual(dh.lanesIgnoringHold({ logs, samples: [], limits: LIMITS }), []);
});

test('addSample keeps a capped list and ignores an unreadable disk; resetSamples keeps only the newest', () => {
  let list = [];
  for (let i = 0; i < dh.SAMPLES_KEPT + 5; i += 1) list = dh.addSample({ samples: list, reading: reading(30), now: i });
  assert.equal(list.length, dh.SAMPLES_KEPT);
  assert.equal(list[list.length - 1][0], dh.SAMPLES_KEPT + 4);
  assert.deepEqual(dh.addSample({ samples: list, reading: { ok: false, why: 'x' }, now: 9 }), list);
  assert.deepEqual(dh.resetSamples(list), [list[list.length - 1]]);
  assert.deepEqual(dh.resetSamples([]), []);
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

test('a real clean-up log ends with the door\'s request line after the summary, and still counts (the Mini\'s own log ending)', () => {
  const real = 'kept ux-type-filter-rework: UNPUSHED: branch never pushed and no pull request\n1 removed, 94 kept, 0 failed, 15 MB recovered\n  tracker: 3 request(s) this run\n';
  assert.equal(dh.parseCleanupSummary(real).last, true);
  const t = dh.addToTally({ tally: {}, logs: [{ key: 'spirality-worktree-cleanup.log', what: 'worktrees', text: real, mtimeMs: 10 }] });
  assert.equal(t['spirality-worktree-cleanup.log'].runs, 1);
  assert.equal(dh.parseCleanupSummary(`${real}start of the next run\n`).last, false, 'a line that is not the door\'s still means a run in progress');
});

test('resetTally zeroes the counts and keeps each log\'s counted time, so a run is never counted on a second day; other projects add up', () => {
  const log = (key, size, mtimeMs) => ({ key, what: 'worktrees', text: `1 removed, 2 kept, 0 failed, ${size} recovered\n`, mtimeMs });
  let t = dh.addToTally({ tally: {}, logs: [log('a-worktree-cleanup.log', '1.0 GB', 100), log('b-worktree-cleanup.log', '590 MB', 100)] });
  assert.equal(dh.describeTally(t), 'worktrees 2 removed, 1.6 GB recovered over 2 runs', 'every project\'s log is added up');
  t = dh.resetTally(t);
  assert.equal(dh.describeTally(t), null);
  t = dh.addToTally({ tally: t, logs: [log('a-worktree-cleanup.log', '1.0 GB', 100), log('b-worktree-cleanup.log', '590 MB', 100)] });
  assert.equal(dh.describeTally(t), null, 'the same finished runs, on the next day, are not counted again');
  t = dh.addToTally({ tally: t, logs: [log('a-worktree-cleanup.log', '2.0 GB', 200)] });
  assert.equal(dh.describeTally(t), 'worktrees 1 removed, 2.0 GB recovered over 1 run');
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

test('the packages-cleared line is read into the summary, the tally and the daily words (SP-812)', () => {
  const log = 'removed a\npackages cleared: 3 worktrees, 2.1 GB recovered, 1 failed (free space is back above the limit)\n2 removed, 5 kept, 0 failed, 1.0 GB recovered\n  tracker: 2 request(s) this run\n';
  const sum = dh.parseCleanupSummary(log);
  assert.deepEqual(sum.slim, { worktrees: 3, recovered: '2.1 GB', failed: 1 });
  assert.equal(sum.last, true);
  assert.equal(dh.parseCleanupSummary('packages cleared: 2 worktrees, 5 MB would be recovered, 0 failed\n1 removed, 1 kept, 0 failed, 1 MB recovered\n').slim, null, 'a dry run is not a clearing');
  const tally = dh.addToTally({ tally: {}, logs: [{ what: 'worktrees', text: log, mtimeMs: 10 }] });
  const row = tally.worktrees;
  assert.equal(row.slimmed, 3);
  assert.equal(row.failed, 1);
  assert.equal(row.bytes, Math.round(1.0 * 1024 ** 3) + Math.round(2.1 * 1024 ** 3));
  assert.match(dh.describeTally(tally), /worktrees 2 removed, packages cleared in 3 worktrees, 3\.1 GB recovered, 1 FAILED over 1 run/);
  assert.match(dh.describeCleared({ logs: [{ what: 'worktrees', text: log, mtimeMs: 10 }], now: 20 }), /packages cleared in 3 worktrees \(2\.1 GB\), 1\.0 GB recovered, 1 FAILED/);
  assert.equal(dh.resetTally(tally).worktrees.slimmed, 0);
});
