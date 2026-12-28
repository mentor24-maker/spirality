// The daily temporary-folder sweep (scripts/temp_leftovers.mjs, SP-664), run for
// real against a scratch folder: what it removes, what it keeps, what it
// names, and that a failed removal is said, never passed over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, symlinkSync, utimesSync, realpathSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeLsof, walkEntry, sweep, readManifestStarts, readManifestTicketPrefix, entriesInUse, registeredWorktrees, containerMounts, touchesAny, realPathOfNearest } from './temp_leftovers.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'temp_leftovers.mjs');
const DAY_S = 86400;
const STARTS = ['ophandoff-', 'door', 'tracker-funnel-'];

function scratch(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'temp-leftovers-test-')));
  t.after(() => { spawnSync('chmod', ['-R', 'u+rwx', dir]); rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

// A folder with a file in it, last changed `ageDays` ago.
function leftover(dir, name, ageDays = 3, bytes = 4000) {
  const d = join(dir, name);
  mkdirSync(d);
  writeFileSync(join(d, 'f.txt'), 'x'.repeat(bytes));
  const when = new Date(Date.now() - ageDays * DAY_S * 1000);
  utimesSync(join(d, 'f.txt'), when, when);
  utimesSync(d, when, when);
  return d;
}

function run(dir, extra = {}) {
  const lines = [];
  const code = sweep({ dir, starts: STARTS, inUse: new Set(), io: { out: (l) => lines.push(l), err: (l) => lines.push(l) }, ...extra });
  return { code, lines, text: lines.join('\n') };
}

test('removes an old listed folder and says how many and how much space', (t) => {
  const dir = scratch(t);
  const gone = leftover(dir, 'ophandoff-aB3xZ9');
  const r = run(dir);
  assert.equal(r.code, 0);
  assert.equal(existsSync(gone), false);
  assert.match(r.lines.at(-1), /^1 removed, 0 kept, 0 failed, \d+ (KB|MB) recovered$/);
  assert.match(r.text, /ophandoff-: 1 removed, 0 kept/);
});

test('keeps every entry with a reason, and names none that is not on a list', (t) => {
  const dir = scratch(t);
  const young = leftover(dir, 'ophandoff-Young1', 0);
  const noEnding = leftover(dir, 'ophandoff-short');
  const unlisted = leftover(dir, 'someone-elses-aB3xZ9');
  const bare = leftover(dir, 'door');
  const used = leftover(dir, 'tracker-funnel-InUse1');
  const target = leftover(dir, 'target-elsewhere');
  symlinkSync(target, join(dir, 'ophandoff-Link12'));
  const r = run(dir, { inUse: new Set(['tracker-funnel-InUse1']) });
  assert.equal(r.code, 0);
  for (const p of [young, noEnding, unlisted, bare, used, target, join(dir, 'ophandoff-Link12')]) assert.equal(existsSync(p), true, p);
  assert.match(r.lines.at(-1), /^0 removed, 3 kept, 0 failed/);
  assert.match(r.text, /ophandoff-: 0 removed, 2 kept \(1 is a link; 1 changed in the last 24 hours\)/);
  assert.match(r.text, /tracker-funnel-: 0 removed, 1 kept \(1 is in use by a running program\)/);
  assert.doesNotMatch(r.text, /someone-elses|target-elsewhere|ophandoff-short/);
});

test('a folder whose newest file is young is kept even when the folder itself is old', (t) => {
  const dir = scratch(t);
  const d = leftover(dir, 'ophandoff-Deep12');
  writeFileSync(join(d, 'fresh.txt'), 'new');
  const r = run(dir);
  assert.equal(existsSync(d), true);
  assert.match(r.lines.at(-1), /^0 removed, 1 kept/);
});

test('another user\'s entry is kept', (t) => {
  const dir = scratch(t);
  const mine = leftover(dir, 'ophandoff-Mine12');
  const r = run(dir, { uid: process.getuid() + 1 });
  assert.equal(existsSync(mine), true);
  assert.match(r.text, /1 belongs to another user/);
});

test('what is in use could not be read: nothing is removed and it says so', (t) => {
  const dir = scratch(t);
  const d = leftover(dir, 'ophandoff-Unrd12');
  const r = run(dir, { inUse: null });
  assert.equal(r.code, 1);
  assert.equal(existsSync(d), true);
  assert.match(r.text, /could not be read \(lsof failed\), so nothing was removed/);
});

test('a dry run prints would-be lines and removes nothing', (t) => {
  const dir = scratch(t);
  const d = leftover(dir, 'ophandoff-Dry123');
  const r = run(dir, { dryRun: true });
  assert.equal(existsSync(d), true);
  assert.match(r.lines.at(-1), /^1 would be removed, 0 kept, 0 failed, \d+ (KB|MB) would be recovered$/);
  assert.match(r.text, /ophandoff-: 1 would be removed/);
});

test('a removal that fails is named and counted, and the rest still go', (t) => {
  const dir = scratch(t);
  const locked = join(dir, 'ophandoff-Lockd1');
  leftover(dir, 'ophandoff-Lockd1');
  // A folder whose parent entry cannot be emptied: the folder inside is read-only.
  mkdirSync(join(locked, 'inner'));
  writeFileSync(join(locked, 'inner', 'g.txt'), 'y');
  const old = new Date(Date.now() - 3 * DAY_S * 1000);
  utimesSync(join(locked, 'inner', 'g.txt'), old, old);
  utimesSync(join(locked, 'inner'), old, old);
  utimesSync(locked, old, old);
  chmodSync(join(locked, 'inner'), 0o500);
  const fine = leftover(dir, 'ophandoff-Fine12');
  const r = run(dir);
  chmodSync(join(locked, 'inner'), 0o700);
  if (process.getuid() === 0) return; // root removes anything
  assert.equal(r.code, 1);
  assert.equal(existsSync(fine), false);
  assert.match(r.text, new RegExp(`FAILED ${locked.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: `));
  assert.match(r.lines.at(-1), /^1 removed, 0 kept, 1 failed/);
});

test('a run past its time limit says so, exits 124 and leaves the rest for the next run', (t) => {
  const dir = scratch(t);
  const a = leftover(dir, 'ophandoff-LimA12');
  const r = run(dir, { limitSeconds: -1 });
  assert.equal(r.code, 124);
  assert.equal(existsSync(a), true);
  assert.match(r.text, /stopped at its -1s limit after looking at 0 listed entries; the rest carries on at the next run/);
});

test('copes with a very large folder: tens of thousands of entries, only listed ones read', (t) => {
  const dir = scratch(t);
  for (let i = 0; i < 20000; i += 1) writeFileSync(join(dir, `unrelated-${i}`), '');
  leftover(dir, 'ophandoff-Many12');
  const started = Date.now();
  const r = run(dir);
  assert.ok(Date.now() - started < 30000, 'it took too long');
  assert.match(r.lines.at(-1), /^1 removed, 0 kept, 0 failed/);
});

test('a project\'s own list comes from its manifest; none, or an unusable one, is said', (t) => {
  const dir = scratch(t);
  const write = (name, body) => { mkdirSync(join(dir, name)); writeFileSync(join(dir, name, 'spirality.project.json'), JSON.stringify(body)); return join(dir, name); };
  assert.deepEqual(readManifestStarts(write('a', { tempLeftoverPrefixes: ['media-intake-', 'door'] })), { starts: ['media-intake-', 'door'], problem: null });
  assert.deepEqual(readManifestStarts(write('b', { projectSlug: 'x' })), { starts: [], problem: null });
  const bad = readManifestStarts(write('c', { tempLeftoverPrefixes: ['x'] }));
  assert.deepEqual(bad.starts, []);
  assert.match(bad.problem, /tempLeftoverPrefixes is not used/);
  assert.match(readManifestStarts(join(dir, 'missing')).problem, /could not be read/);
});

test('entriesInUse reads one lsof answer and returns the top-level names under the folder', () => {
  const out = 'p1\nn/tmp/x/ophandoff-A/deep/file\nn/tmp/x/door1\nn/elsewhere/ophandoff-B\nf3\n';
  const used = entriesInUse('/tmp/x', { run: () => ({ status: 0, stdout: out }) });
  assert.deepEqual([...used].sort(), ['door1', 'ophandoff-A']);
  assert.equal(entriesInUse('/tmp/x', { run: () => ({ status: 2, stdout: '' }) }), null);
  assert.equal(entriesInUse('/tmp/x', { run: () => ({ error: new Error('no lsof') }) }), null);
});

test('the command: --dry-run on a scratch folder prints the count line and removes nothing', (t) => {
  const dir = scratch(t);
  const d = leftover(dir, 'ophandoff-Cmd123');
  const r = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--dir', dir], { encoding: 'utf8' });
  assert.equal(existsSync(d), true);
  assert.match(r.stdout, /^1 would be removed, 0 kept, 0 failed, \d+ (KB|MB) would be recovered$/m);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

// The /private/tmp sweep by ticket name (SP-809).
function tickets(dir, extra = {}) {
  const lines = [];
  const code = sweep({
    dir, starts: [], tickets: ['SP', 'UB'], worktrees: new Set(), mounts: new Set(), inUse: new Set(), useCtime: false, // fixtures are backdated with utimes, which also moves the change time
    io: { out: (l) => lines.push(l), err: (l) => lines.push(l) }, ...extra,
  });
  return { code, lines, text: lines.join('\n') };
}

test('ticket sweep: a day-old sp775r2 goes; young, in use, link, worktree, mounted, claude-502 and an unknown prefix stay', (t) => {
  const dir = scratch(t);
  const gone = leftover(dir, 'sp775r2');
  const gone2 = leftover(dir, 'UB-44-preview');
  const young = leftover(dir, 'sp776r1', 0);
  const used = leftover(dir, 'sp777r1');
  const wt = leftover(dir, 'sp778r1');
  const mounted = leftover(dir, 'sp779r1');
  const claude = leftover(dir, 'claude-502');
  const unknown = leftover(dir, 'zz12-r1');
  const target = leftover(dir, 'target-elsewhere');
  symlinkSync(target, join(dir, 'sp780r1'));
  const r = tickets(dir, { inUse: new Set(['sp777r1']), worktrees: new Set([wt]), mounts: new Set([mounted + '/data']) });
  assert.equal(r.code, 0, r.text);
  for (const p of [gone, gone2]) assert.equal(existsSync(p), false, p);
  for (const p of [young, used, wt, mounted, claude, unknown, target, join(dir, 'sp780r1')]) assert.equal(existsSync(p), true, p);
  assert.match(r.lines.at(-1), /^2 removed, 5 kept, 0 failed, \d+ (KB|MB) recovered$/);
  assert.doesNotMatch(r.text, /claude-502|zz12/);
  assert.match(r.text, /is a git worktree/);
  assert.match(r.text, /is mounted by a container/);
});

test('ticket sweep: a folder holding its own .git file is a worktree and stays', (t) => {
  const dir = scratch(t);
  const d = leftover(dir, 'sp781r1');
  writeFileSync(join(d, '.git'), 'gitdir: /x');
  const old = new Date(Date.now() - 3 * DAY_S * 1000);
  utimesSync(join(d, '.git'), old, old); utimesSync(d, old, old);
  const r = tickets(dir);
  assert.equal(existsSync(d), true);
  assert.match(r.text, /1 is a git worktree/);
});

test('ticket sweep: a failed Docker or worktree read removes nothing, says so and exits 1', (t) => {
  const dir = scratch(t);
  const d = leftover(dir, 'sp782r1');
  const a = tickets(dir, { mounts: null });
  assert.equal(a.code, 1);
  assert.equal(existsSync(d), true);
  assert.match(a.text, /could not be read \(Docker failed\), so nothing was removed/);
  const b = tickets(dir, { worktrees: null });
  assert.equal(b.code, 1);
  assert.equal(existsSync(d), true);
  assert.match(b.text, /git worktree list could not be read, so nothing was removed/);
  const c = tickets(dir, { inUse: null });
  assert.equal(c.code, 1);
  assert.equal(existsSync(d), true);
});

test('ticket sweep: a dry run lists what would go and removes nothing', (t) => {
  const dir = scratch(t);
  const d = leftover(dir, 'sp783r1');
  const r = tickets(dir, { dryRun: true });
  assert.equal(existsSync(d), true);
  assert.match(r.text, /SP: 1 would be removed/);
  assert.match(r.lines.at(-1), /^1 would be removed, 0 kept, 0 failed, \d+ (KB|MB) would be recovered$/);
});

test('ticket sweep: a dry run names each entry that would go', (t) => {
  const dir = scratch(t);
  const d = leftover(dir, 'sp784r1');
  const r = tickets(dir, { dryRun: true });
  assert.ok(r.lines.includes(`would remove ${d}`));
});

test('entriesInUse: a /tmp spelling under /private/tmp and an accented name are both seen (SP-809)', () => {
  const out = 'p1\nn/tmp/x/sp991sock/s.sock\nn/private/tmp/x/sp992\nn/tmp/x/sp993-caf\\xc3\\xa9.log\n';
  const used = entriesInUse('/private/tmp/x', { run: () => ({ status: 0, stdout: out }) });
  assert.deepEqual([...used].sort(), ['sp991sock', 'sp992', 'sp993-café.log']);
  assert.equal(decodeLsof('a\\xc3\\xa9b'), 'aéb');
});

test('walkEntry: a file moved in a moment ago is young by its change time under the ticket rule (SP-809)', (t) => {
  const dir = scratch(t);
  const f = join(dir, 'sp994-moved.log');
  writeFileSync(f, 'x');
  const old = new Date(Date.now() - 3 * DAY_S * 1000);
  utimesSync(f, old, old); // modified long ago, changed just now
  const cutoff = Date.now() - DAY_S * 1000;
  assert.ok(walkEntry(f, cutoff).newestMs < cutoff);
  assert.ok(walkEntry(f, cutoff, { topCtime: true }).newestMs >= cutoff);
});

test('ticket sweep: an entry changed a moment ago stays even when its modified time is old (SP-809)', (t) => {
  const dir = scratch(t);
  const d = leftover(dir, 'sp994-moved');
  const r = tickets(dir, { useCtime: true });
  assert.equal(existsSync(d), true);
  assert.match(r.text, /1 changed in the last 24 hours/);
});

test('tracker prefix comes from the manifest; unusable is said', (t) => {
  const dir = scratch(t);
  const write = (name, body) => { mkdirSync(join(dir, name)); writeFileSync(join(dir, name, 'spirality.project.json'), JSON.stringify(body)); return join(dir, name); };
  assert.deepEqual(readManifestTicketPrefix(write('a', { trackerPrefix: 'UB' })), { prefix: 'UB', problem: null });
  assert.deepEqual(readManifestTicketPrefix(write('b', {})), { prefix: null, problem: null });
  assert.match(readManifestTicketPrefix(write('c', { trackerPrefix: '9-' })).problem, /trackerPrefix .* is not used/);
  assert.match(readManifestTicketPrefix(join(dir, 'missing')).problem, /could not be read/);
});

test('registeredWorktrees and containerMounts: answers, and null on any failed read', () => {
  const porcelain = 'worktree /tmp/a\nHEAD x\n\nworktree /tmp/b\n';
  const got = registeredWorktrees(['/r'], { run: () => ({ status: 0, stdout: porcelain }) });
  assert.ok(got.has('/tmp/a') && got.has('/tmp/b'));
  assert.equal(registeredWorktrees(['/r'], { run: () => ({ status: 128, stdout: '' }) }), null);
  const docker = (calls) => (cmd, args) => {
    if (args[0] === 'ps') return calls.ps;
    return calls.inspect;
  };
  { const m = containerMounts({ run: docker({ ps: { status: 0, stdout: 'abc\n' }, inspect: { status: 0, stdout: '/tmp/sp1\n\n/x\n' } }) }); assert.ok(m.has('/tmp/sp1') && m.has('/x')); }
  assert.equal(containerMounts({ run: docker({ ps: { status: 0, stdout: '' } }) }).size, 0);
  assert.equal(containerMounts({ run: docker({ ps: { status: 1, stdout: '' } }) }), null);
  assert.equal(containerMounts({ run: docker({ ps: { status: 0, stdout: 'abc\n' }, inspect: { status: 1, stdout: '' } }) }), null);
  assert.equal(containerMounts({ run: docker({ ps: { error: Object.assign(new Error('x'), { code: 'ENOENT' }) } }) }).size, 0);
  assert.equal(containerMounts({ run: docker({ ps: { error: Object.assign(new Error('x'), { code: 'EACCES' }) } }) }), null);
});

test('containerMounts adds the real path of a mount given through a linked parent, even for a missing source', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'temp-leftovers-test-')));
  const real = join(base, 'real');
  mkdirSync(real);
  symlinkSync(real, join(base, 'link'));
  const run = (cmd, args) => (args[0] === 'ps' ? { status: 0, stdout: 'abc\n' } : { status: 0, stdout: `${join(base, 'link', 'sp990r1')}\n` });
  const got = containerMounts({ run });
  assert.ok(got.has(join(base, 'link', 'sp990r1')));
  assert.ok(got.has(join(real, 'sp990r1')), 'the real path of a source that no longer exists is added');
  assert.equal(touchesAny(join(real, 'sp990r1'), got), true);
  assert.equal(realPathOfNearest('/nonexistent-root-xyz/a/b'), '/nonexistent-root-xyz/a/b');
  rmSync(base, { recursive: true, force: true });
});

test('touchesAny matches the folder, inside it and holding it, by whole name', () => {
  assert.equal(touchesAny('/tmp/sp1', new Set(['/tmp/sp1'])), true);
  assert.equal(touchesAny('/tmp/sp1', new Set(['/tmp/sp1/deep'])), true);
  assert.equal(touchesAny('/tmp/sp1', new Set(['/tmp'])), true);
  assert.equal(touchesAny('/tmp/sp1', new Set(['/tmp/sp10'])), false);
});
