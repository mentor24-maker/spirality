// The disk hold's heartbeat part (SP-811): forced clean-ups, the one text per
// episode, the daily line. IO is all passed in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runDiskHold, biggestUsers } from '../heartbeat.mjs';
import dh from '../../lib/diskHold.js';

const GB = 1024 ** 3;
const reading = (freeGb) => ({ ok: true, freeBytes: freeGb * GB, totalBytes: 228 * GB });
const SETTINGS = { ok: true, text: 'disk.clean-gb=50\ndisk.hold-build-gb=20\ndisk.hold-all-gb=10\ndisk.resume-gb=25\n' };
const NOW = Date.parse('2026-12-27T20:00:00Z');

function rig(over = {}) {
  const store = new Map(Object.entries(over.files || {}));
  const removed = [];
  const posts = [];
  const lines = [];
  const errs = [];
  const measures = { n: 0 };
  const args = {
    own: true, reading: reading(40), settings: SETTINGS, check: true, host: 'mac-mini', now: NOW,
    biggest: () => { measures.n += 1; return { users: [{ name: '~/WebApps', bytes: 90 * GB }], all: { '~/WebApps': 90 * GB, '~/small': 1 * GB }, complete: true }; },
    lanes: () => over.lanes || [],
    post: (t) => { posts.push(t); return over.postOk === false ? { ok: false, why: 'bus down' } : { ok: true }; },
    files: { readLog: (n) => (over.logs && over.logs[n]) || null, read: (n) => store.get(n) || '', write: (n, t) => store.set(n, t), remove: (n) => { removed.push(n); store.delete(n); } },
    out: (l) => lines.push(l), err: (l) => errs.push(l), ...over.args,
  };
  return { run: () => runDiskHold(args), store, removed, posts, lines, errs, measures };
}

test('below 50 GB the clean-ups are asked for by a .force file once an hour; the stamps are never deleted', () => {
  const r = rig();
  assert.equal(r.run(), 0);
  for (const stamp of ['relay.worktree-cleanup', 'relay.temp-leftovers', 'relay.tmp-ticket-leftovers']) {
    assert.ok(r.store.has(`${stamp}.force`), `${stamp} is asked for`);
    assert.equal(r.removed.includes(stamp), false, `${stamp} stays (the uncleared-for-a-day alarm reads it)`);
  }
  for (const f of ['relay.worktree-cleanup.force', 'relay.temp-leftovers.force', 'relay.tmp-ticket-leftovers.force']) r.store.delete(f);
  assert.equal(r.run(), 0);
  assert.equal(r.store.has('relay.worktree-cleanup.force'), false, 'forced less than an hour ago');
});

test('at or above 50 GB nothing is forced; a project that is not the home project does nothing', () => {
  const r = rig({ args: { reading: reading(60) } });
  r.run();
  assert.equal([...r.store.keys()].some((k) => k.endsWith('.force')), false);
  const other = rig({ args: { own: false } });
  assert.equal(other.run(), 0);
  assert.deepEqual(other.lines, []);
});

test('an unreadable disk forces nothing and posts nothing', () => {
  const r = rig({ args: { reading: { ok: false, why: 'EACCES' } } });
  assert.equal(r.run(), 0);
  assert.equal([...r.store.keys()].some((k) => k.endsWith('.force')), false);
  assert.deepEqual(r.posts, []);
});

test('the lowest-level text is posted once, with the biggest users, and a failed post is tried again', () => {
  const r = rig({ args: { reading: reading(8) } });
  r.run();
  assert.equal(r.posts.length, 1);
  assert.match(r.posts[0], /ALARM: the disk on mac-mini is down to 8\.0 GB free/);
  assert.match(r.posts[0], /~\/WebApps 90\.0 GB/);
  r.run();
  assert.equal(r.posts.length, 1, 'not again in the same episode');
  const failing = rig({ args: { reading: reading(8) }, postOk: false });
  assert.equal(failing.run(), 1);
  assert.match(failing.errs.join('\n'), /FAILED to post/);
  assert.equal(failing.store.has('heartbeat-disk-hold'), false, 'a failed post leaves no memory of it');
});

test('one daily line a day, naming free space and what grew most since yesterday', () => {
  const r = rig();
  r.run();
  assert.equal(r.lines.filter((l) => l.startsWith('disk today:')).length, 1);
  r.lines.length = 0;
  r.run();
  assert.equal(r.lines.filter((l) => l.startsWith('disk today:')).length, 0, 'said already today');
  const next = rig({ files: { 'heartbeat-disk-daily': JSON.stringify({ day: '2026-12-26', freeBytes: 50 * GB, users: { '~/WebApps': 80 * GB, '~/small': 1 * GB }, full: true }) } });
  next.run();
  assert.match(next.lines.join('\n'), /disk today: 40\.0 GB free; .*~\/WebApps grew most \(\+10\.0 GB\)/);
});

test('without --check nothing is written, forced or posted', () => {
  const r = rig({ args: { check: false, reading: reading(8) } });
  r.run();
  assert.deepEqual(r.removed, []);
  assert.deepEqual(r.posts, []);
  assert.equal(r.store.size, 0);
});

test('biggestUsers reads du and keeps the five biggest, shortening the home folder', () => {
  const run = () => ({ stdout: ['10\t/h/a', '900\t/h/b', '50\t/h/c', '1000\t/h', '5\t/h/d', '6\t/h/e', '7\t/h/f'].join('\n') });
  const got = biggestUsers('/h', { run });
  assert.equal(got.users.length, 5);
  assert.equal(got.complete, true);
  assert.deepEqual(got.users[0], { name: '~/b', bytes: 900 * 1024 });
  assert.deepEqual(biggestUsers('/h', { run: () => ({ stdout: '' }) }).users, []);
});

test('a du that was cut off says the list is incomplete, and the text and daily line say so', () => {
  const cut = biggestUsers('/h', { run: () => ({ stdout: '10\t/h/a', error: { code: 'ETIMEDOUT' }, signal: 'SIGTERM' }) });
  assert.equal(cut.complete, false);
  assert.equal(cut.users.length, 1, 'the partial list is kept, never passed off as whole');
  const r = rig({ args: { reading: reading(8), biggest: () => cut } });
  r.run();
  assert.match(r.posts[0], /the measuring was cut off/);
  assert.match(r.lines.join('\n'), /growth not measured \(the folder measuring was cut off\)/);
});

test('the biggest folders are measured once per run, even with the text and the daily line both due', () => {
  const r = rig({ args: { reading: reading(8) } });
  r.run();
  assert.equal(r.posts.length, 1);
  assert.equal(r.lines.filter((l) => l.startsWith('disk today:')).length, 1);
  assert.equal(r.measures.n, 1);
});

test('the text carries what the clean-ups logged, and the daily line adds up every finished run of the day', () => {
  const logs = {
    'worktree-cleanup.log': { text: 'kept a: STALE\n3 removed, 93 kept, 0 failed, 45 MB recovered\n', mtimeMs: NOW - 1000 },
    'tmp-ticket-leftovers.log': { text: 'UB: 98 removed\n1361 removed, 618 kept, 0 failed, 10.5 GB recovered (2 not measured)\n', mtimeMs: NOW - 2000 },
    'temp-leftovers.log': { text: '3691 removed, 3886 kept, 0 failed, 90 MB recovered\n', mtimeMs: NOW - 3 * 24 * 3600 * 1000 },
  };
  const r = rig({ logs, args: { reading: reading(8) } });
  r.run();
  assert.match(r.posts[0], /worktrees 3 removed, 45 MB recovered/);
  assert.match(r.posts[0], /ticket leftovers 1361 removed, 10\.5 GB recovered \(2 not measured\)/, 'the ending written when a size could not be read is read');
  const daily = r.lines.find((l) => l.startsWith('disk today:'));
  assert.match(daily, /cleared: worktrees 3 removed, 45\.0 MB recovered over 1 run; ticket leftovers 1361 removed, 10\.5 GB recovered \(2 not measured\) over 1 run \(every project's clean-ups\);/);
  assert.doesNotMatch(daily, /temporary files/, 'a run three days old is not today\'s work');
});

test('the day\'s tally covers every run: a second run is added, and the line clears the tally', () => {
  const state = { log: { text: '2 removed, 9 kept, 0 failed, 1.0 GB recovered\n', mtimeMs: NOW - 5000 } };
  const files = { 'heartbeat-disk-daily': JSON.stringify({ day: '2026-12-27', freeBytes: 50 * GB, users: {}, full: true }) };
  const make = (extra = {}) => rig({ files: { ...files, ...extra }, logs: { 'worktree-cleanup.log': state.log }, args: { reading: reading(40) } });
  const first = make();
  first.run();
  state.log = { text: '4 removed, 9 kept, 0 failed, 2.0 GB recovered\n', mtimeMs: NOW - 1000 };
  const second = make({ 'heartbeat-disk-tally': first.store.get('heartbeat-disk-tally') });
  second.run();
  assert.match(second.store.get('heartbeat-disk-tally'), /"runs":2/);
  const lastDay = make({ 'heartbeat-disk-tally': second.store.get('heartbeat-disk-tally'), 'heartbeat-disk-daily': JSON.stringify({ day: '2026-12-26', freeBytes: 50 * GB, users: {}, full: true }) });
  lastDay.run();
  assert.match(lastDay.lines.find((l) => l.startsWith('disk today:')), /worktrees 6 removed, 3\.0 GB recovered over 2 runs/);
  assert.equal(dh.describeTally(JSON.parse(lastDay.store.get('heartbeat-disk-tally'))), null, 'the next day starts its own counts');
});

test('a failed post leaves no record, and a full disk (every write failing) posts nothing, so the text never repeats', () => {
  const full = rig({ args: { reading: reading(8) } });
  const write = full.store.set.bind(full.store);
  void write;
  let calls = 0;
  const r = rig({ args: { reading: reading(8) } });
  const files = { read: (n) => r.store.get(n) || '', write: () => { calls += 1; const e = new Error('ENOSPC'); e.code = 'ENOSPC'; throw e; }, remove: () => {}, readLog: () => null };
  const posts = [];
  for (let wake = 0; wake < 3; wake += 1) {
    runDiskHold({ own: true, reading: reading(8), settings: SETTINGS, check: true, host: 'm', now: NOW + wake * 600000, biggest: () => ({ users: [], complete: true }), post: (t) => { posts.push(t); return { ok: true }; }, files, out: () => {}, err: () => {} });
  }
  assert.equal(posts.length, 0, 'the record could not be saved, so nothing was said, three wakes running');
  assert.ok(calls > 0);
  // A write that "succeeds" but reads back empty is no record either.
  const lying = { read: () => '', write: () => {}, remove: () => {}, readLog: () => null };
  const posts2 = [];
  runDiskHold({ own: true, reading: reading(8), settings: SETTINGS, check: true, host: 'm', now: NOW, biggest: () => ({ users: [], complete: true }), post: (t) => { posts2.push(t); return { ok: true }; }, files: lying, out: () => {}, err: () => {} });
  assert.equal(posts2.length, 0);
});

test('a post that fails after the record was saved undoes the record, so the next wake tries again', () => {
  let ok = false;
  const r = rig({ args: { reading: reading(8), post: (t) => { r.posts.push(t); return ok ? { ok: true } : { ok: false, why: 'bus down' }; } } });
  assert.equal(r.run(), 1);
  assert.equal(r.store.has('heartbeat-disk-hold'), false);
  ok = true;
  assert.equal(r.run(), 0);
  assert.equal(r.posts.length, 2);
  assert.equal(r.run(), 0);
  assert.equal(r.posts.length, 2, 'said once it landed');
});

test('the daily line names a lane that started a pass with the disk below ITS limit at the wakes either side, and never one that obeyed', () => {
  const local = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
  const mk = (lane, job, ms) => ({ lane, job, text: `===== ${local(ms)} START /${job} =====\n` });
  const files = { 'heartbeat-disk-daily': JSON.stringify({ day: '2026-12-27', freeBytes: 1, users: {}, full: true }) };
  const wake = (store, freeGb, ms, lanes) => { const r = rig({ lanes, args: { reading: reading(freeGb), now: ms }, files: store }); r.run(); return r; };
  // Build lane that ignored the hold: started at 15 GB with 15 GB at both wakes.
  let r = wake(files, 15, NOW - 600000, []);
  r = wake(Object.fromEntries(r.store), 15, NOW + 600000, [mk('wavecenter-loop-build', 'loop-build', NOW), mk('spirality-loop-review', 'loop-review', NOW)]);
  assert.deepEqual(JSON.parse(r.store.get('heartbeat-disk-ignored')), ['wavecenter-loop-build'], 'review is not held at 15 GB');
  // A lane that obeyed: space dipped to 19 GB only between wakes (22 GB at the wake before its start).
  let o = wake(files, 22, NOW - 600000, []);
  o = wake(Object.fromEntries(o.store), 19, NOW + 600000, [mk('spirality-loop-build', 'loop-build', NOW)]);
  assert.equal(o.store.has('heartbeat-disk-ignored'), false, 'it asked at 22 GB and was rightly allowed');
});

test('a multi-day run of wakes with real log endings: each run is counted once, each lane blamed on its own day only', () => {
  const DAY = 24 * 3600 * 1000;
  const local = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
  const day1 = Date.parse('2026-12-27T20:00:00-07:00');
  const real = (n, size) => `kept x: UNPUSHED\n${n} removed, 94 kept, 0 failed, ${size} recovered\n  tracker: 3 request(s) this run\n`;
  let store = { 'heartbeat-disk-daily': JSON.stringify({ day: '2026-12-26', freeBytes: 1, users: {}, full: true }) };
  const run = (freeGb, ms, { logs, lanes } = {}) => {
    const r = rig({ files: store, logs, lanes: lanes || [], args: { reading: reading(freeGb), now: ms, own: true } });
    r.run();
    store = Object.fromEntries(r.store);
    return r;
  };
  const wc = { lane: 'wavecenter-loop-build', job: 'loop-build', text: `===== ${local(day1 + 3600000)} START /loop-build =====\n` };
  const logs1 = { 'worktree-cleanup.log': { text: real(1, '10.0 GB'), mtimeMs: day1 + 1000 } };
  run(15, day1);
  run(15, day1 + 2 * 3600000, { logs: logs1, lanes: [wc] });
  const first = run(15, day1 + 5 * 3600000, { logs: logs1, lanes: [wc] });
  const line1 = first.lines.find((l) => l.startsWith('disk today:'));
  // Day 2: nothing ran, no lane started; the same log and the same old start are still on disk.
  const second = run(40, day1 + DAY + 3600000, { logs: logs1, lanes: [wc] });
  run(40, day1 + DAY + 2 * 3600000, { logs: logs1, lanes: [wc] });
  const day3 = run(40, day1 + 2 * DAY + 3600000, { logs: logs1, lanes: [wc] });
  const l2 = second.lines.find((l) => l.startsWith('disk today:'));
  const l3 = day3.lines.find((l) => l.startsWith('disk today:'));
  assert.ok(line1 || l2, 'a line was written');
  const all = [line1, l2, l3].filter(Boolean).join('\n');
  assert.equal((all.match(/worktrees 1 removed, 10\.0 GB recovered over 1 run/g) || []).length, 1, 'the one 10 GB sweep is reported on exactly one day');
  assert.equal((all.match(/NOT obeying the hold: wavecenter-loop-build/g) || []).length, 1, 'the lane that ignored the hold is named on one day only');
  assert.doesNotMatch(l3 || '', /NOT obeying/);
});
