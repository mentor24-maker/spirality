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
  assert.match(daily, /cleared: worktrees 3 removed, 45\.0 MB recovered over 1 run; ticket leftovers 1361 removed, 10\.5 GB recovered \(2 not measured\) over 1 run;/);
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
  assert.equal(lastDay.store.has('heartbeat-disk-tally'), false, 'the next day starts its own tally');
});

test('the daily line names a lane that started a pass while the disk was below ITS limit, even when space recovered before the line', () => {
  const local = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
  const sinceBuild = new Date(NOW - 10 * 3600 * 1000).toISOString();
  const lanes = [
    { lane: 'wavecenter-loop-build', job: 'loop-build', text: `===== ${local(NOW - 6 * 3600 * 1000)} START /loop-build =====\n` },
    { lane: 'spirality-loop-build', job: 'loop-build', text: `===== ${local(NOW - 12 * 3600 * 1000)} START /loop-build =====\n` },
    // Review ran at -6h, long before the lowest level began (-1h): it obeyed.
    { lane: 'spirality-loop-review', job: 'loop-review', text: `===== ${local(NOW - 6 * 3600 * 1000)} START /loop-review =====\n` },
  ];
  const heldsince = JSON.stringify({ build: sinceBuild, all: new Date(NOW - 3600 * 1000).toISOString() });
  // While the disk is low a wake records who ignored the hold...
  const low = rig({ lanes, args: { reading: reading(8) }, files: { 'heartbeat-disk-heldsince': heldsince, 'heartbeat-disk-daily': JSON.stringify({ day: '2026-12-27', freeBytes: 1, users: {}, full: true }) } });
  low.run();
  assert.deepEqual(JSON.parse(low.store.get('heartbeat-disk-ignored')), ['wavecenter-loop-build']);
  // ...and when the day's line is written after space recovered, the record is still named.
  const later = rig({ lanes: [], args: { reading: reading(40) }, files: { 'heartbeat-disk-ignored': low.store.get('heartbeat-disk-ignored') } });
  later.run();
  assert.match(later.lines.find((l) => l.startsWith('disk today:')), /NOT obeying the hold: wavecenter-loop-build$/);
  assert.equal(later.store.has('heartbeat-disk-ignored'), false, 'cleared once the line is written');
  const quiet = rig({ lanes: [lanes[1]], args: { reading: reading(15) }, files: { 'heartbeat-disk-heldsince': heldsince } });
  quiet.run();
  assert.match(quiet.lines.find((l) => l.startsWith('disk today:')), /no lane started a pass while held$/);
});

test('each level\'s start time is kept below its limit and both are dropped above the start-again limit', () => {
  const r = rig({ args: { reading: reading(15) } });
  r.run();
  assert.deepEqual(JSON.parse(r.store.get('heartbeat-disk-heldsince')), { build: '2026-12-27T20:00:00.000Z', all: null });
  const above = rig({ args: { reading: reading(30) }, files: { 'heartbeat-disk-heldsince': JSON.stringify({ build: '2026-12-27T10:00:00.000Z', all: null }) } });
  above.run();
  assert.ok(above.removed.includes('heartbeat-disk-heldsince'));
});
