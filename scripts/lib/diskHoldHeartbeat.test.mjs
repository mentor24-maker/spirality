// The disk hold's heartbeat part (SP-811): forced clean-ups, the one text per
// episode, the daily line. IO is all passed in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runDiskHold, biggestUsers } from '../heartbeat.mjs';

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
  const args = {
    own: true, reading: reading(40), settings: SETTINGS, check: true, host: 'mac-mini', now: NOW,
    biggest: () => [{ name: '~/WebApps', bytes: 90 * GB }],
    post: (t) => { posts.push(t); return over.postOk === false ? { ok: false, why: 'bus down' } : { ok: true }; },
    files: { read: (n) => store.get(n) || '', write: (n, t) => store.set(n, t), remove: (n) => removed.push(n) },
    out: (l) => lines.push(l), err: (l) => errs.push(l), ...over.args,
  };
  return { run: () => runDiskHold(args), store, removed, posts, lines, errs };
}

test('below 50 GB the clean-up stamps are removed once an hour, and nothing else is deleted', () => {
  const r = rig();
  assert.equal(r.run(), 0);
  assert.deepEqual(r.removed, ['relay.worktree-cleanup', 'relay.temp-leftovers', 'relay.tmp-ticket-leftovers']);
  r.removed.length = 0;
  assert.equal(r.run(), 0);
  assert.deepEqual(r.removed, [], 'forced less than an hour ago');
});

test('at or above 50 GB nothing is forced; a project that is not the home project does nothing', () => {
  const r = rig({ args: { reading: reading(60) } });
  r.run();
  assert.deepEqual(r.removed, []);
  const other = rig({ args: { own: false } });
  assert.equal(other.run(), 0);
  assert.deepEqual(other.lines, []);
});

test('an unreadable disk forces nothing and posts nothing', () => {
  const r = rig({ args: { reading: { ok: false, why: 'EACCES' } } });
  assert.equal(r.run(), 0);
  assert.deepEqual(r.removed, []);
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
  const next = rig({ files: { 'heartbeat-disk-daily': JSON.stringify({ day: '2026-12-26', freeBytes: 50 * GB, users: { '~/WebApps': 80 * GB } }) } });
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
  assert.equal(got.length, 5);
  assert.deepEqual(got[0], { name: '~/b', bytes: 900 * 1024 });
  assert.deepEqual(biggestUsers('/h', { run: () => ({ stdout: '' }) }), []);
});
