/**
 * scripts/audit.mjs (SP-858): files the audit's report ticket and reads it
 * back. The door is a stand-in that keeps tickets in memory, so nothing here
 * reaches a tracker.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { jobPlist, main, parseArgs, readProject, realLaunch } from './audit.mjs';

const WHEN = new Date('2026-12-29T11:50:00Z');
const SCRIPT = fileURLToPath(new URL('./audit.mjs', import.meta.url));
// A complete settings file (the shared loader wants every field): Spirality's own, with the two fields under test changed.
const REAL = JSON.parse(readFileSync(fileURLToPath(new URL('../spirality.project.json', import.meta.url)), 'utf8'));
const manifest = (over) => JSON.stringify({ ...REAL, ...over });

function scratchProject() {
  const dir = mkdtempSync(join(tmpdir(), 'audit-test-'));
  writeFileSync(join(dir, 'spirality.project.json'), manifest({ projectSlug: 'demo', trackerUrl: 'http://tracker.test:1/' }));
  return dir;
}

/** A stand-in door. `mangle` changes what `get` prints, `failTask` makes `task` exit 1. */
function fakeDoor({ mangle = (t) => t, failTask = false, noId = false } = {}) {
  const calls = [];
  let ticket = null;
  const door = (args) => {
    calls.push(args);
    const flag = (n) => args[args.indexOf(`--${n}`) + 1];
    if (args[0] === 'task') {
      if (failTask) return { status: 1, stdout: '', stderr: 'create task failed' };
      ticket = { name: flag('name'), tags: flag('tags'), body: readFileSync(flag('body-file'), 'utf8') };
      if (!noId) writeFileSync(flag('id-out'), 'DM-7');
      return { status: 0, stdout: 'Created task DM-7', stderr: '' };
    }
    if (args[0] === 'get') {
      return { status: 0, stdout: mangle(`id: DM-7\nname:     ${ticket.name}\nstatus:   ${ticket.status || 'queued'}\ntags:     ${ticket.tags}\n---\n${ticket.body}\n`), stderr: '' };
    }
    if (args[0] === 'describe') { ticket.body = readFileSync(flag('body-file'), 'utf8'); return { status: 0, stdout: '', stderr: '' }; }
    if (args[0] === 'ask') { ticket.status = 'needs your input'; ticket.card = readFileSync(flag('body-file'), 'utf8'); return { status: 0, stdout: '', stderr: '' }; }
    return { status: 1, stdout: '', stderr: 'unexpected' };
  };
  return { door, calls, ticket: () => ticket };
}

/** A release folder that carries the audit command, and a log folder for the lock; both scratch. */
function scratchRelease() {
  const dir = mkdtempSync(join(tmpdir(), 'audit-release-'));
  mkdirSync(join(dir, 'commands', 'audit'), { recursive: true });
  writeFileSync(join(dir, 'commands', 'audit', 'SKILL.md'), '# audit\n');
  return dir;
}

/** What `run` starts with: nothing paused, a release with the command, a launch that only notes what it was given. */
function run(argv, opts = {}) {
  const out = []; const err = [];
  const logDir = opts.logDir || mkdtempSync(join(tmpdir(), 'audit-logs-'));
  const launched = [];
  const code = main(argv, {
    out: (s) => out.push(s), err: (s) => err.push(s), when: WHEN, logDir, env: {},
    paused: () => null, release: () => ({ ok: true, dir: scratchRelease() }), alarm: () => {},
    sweepDoor: () => () => ({ status: 1, stdout: '', stderr: 'no door' }),
    launch: (o) => { launched.push(o); return { ok: true, label: 'com.test.audit' }; },
    ...opts,
  });
  return { code, out: out.join('\n'), err: err.join('\n'), launched, logDir };
}

test('files the report ticket in the named project, reads it back, prints its link', () => {
  const dir = scratchProject();
  const { door, calls } = fakeDoor();
  const r = run(['--project', dir, '--level', 'light'], { door });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Filed DM-7: "Read the December 2026 light audit report for demo"/);
  assert.match(r.out, /http:\/\/tracker\.test:1\/t\/DM-7/);
  assert.match(r.out, /running in the background/);
  assert.equal(r.launched.length, 1);
  assert.equal(r.launched[0].ticket, 'DM-7');
  assert.equal(r.launched[0].level, 'light');
  assert.equal(r.launched[0].foreground, false);
  assert.match(r.launched[0].codeDir, /audit-release-/);
  const task = calls[0];
  assert.equal(task[0], 'task');
  for (const [flag, want] of [['status', 'Queued'], ['tags', 'audit-report'], ['type', 'operational'], ['started-by', 'agent']]) {
    assert.equal(task[task.indexOf(`--${flag}`) + 1], want);
  }
  assert.equal(calls.filter((c) => c[0] === 'task').length, 1);
  assert.equal(calls[1][0], 'get');
  rmSync(dir, { recursive: true, force: true });
});

test('standard is the default level', () => {
  const dir = scratchProject();
  const r = run(['--project', dir], { door: fakeDoor().door });
  assert.match(r.out, /standard audit report/);
  rmSync(dir, { recursive: true, force: true });
});

test('a wrong level, flag or folder files nothing and exits 2', () => {
  const dir = scratchProject();
  for (const argv of [['--project', dir, '--level', 'heavy'], ['--project', dir, '--bogus', 'x'], ['--project', join(dir, 'nope')], ['--project']]) {
    const { door, calls } = fakeDoor();
    const r = run(argv, { door });
    assert.equal(r.code, 2, argv.join(' '));
    assert.match(r.err, /Nothing was filed/);
    assert.equal(calls.length, 0);
  }
  rmSync(dir, { recursive: true, force: true });
});

test('a failed write says so and exits 1; no success line', () => {
  const dir = scratchProject();
  const r = run(['--project', dir], { door: fakeDoor({ failTask: true }).door });
  assert.equal(r.code, 1);
  assert.match(r.err, /could not file the report ticket/);
  assert.match(r.err, /not known whether a ticket was filed/);
  assert.equal(r.out, '');
  rmSync(dir, { recursive: true, force: true });
});

test('a ticket that reads back wrong exits 1 and names the ticket', () => {
  const dir = scratchProject();
  const f = fakeDoor({ mangle: (t) => t.replace('AUDIT RUNNING', 'Something else').replace('audit-report', 'x') });
  const r = run(['--project', dir], { door: f.door });
  assert.equal(r.code, 1);
  assert.match(r.err, /DM-7 was filed but read back wrong/);
  assert.match(r.err, /lacks the audit-report tag/);
  assert.match(r.err, /does not say the audit is running/);
  assert.equal(r.out, '');
  // The ticket did land: it is marked failed and the lock is freed, so it never keeps saying AUDIT RUNNING.
  assert.match(f.ticket().body.split('\n')[0], /^AUDIT FAILED: .*read back wrong/);
  assert.equal(existsSync(join(r.logDir, 'audit.lock')), false);
  rmSync(dir, { recursive: true, force: true });
});

test('a door that gives no id is a failure', () => {
  const dir = scratchProject();
  const r = run(['--project', dir], { door: fakeDoor({ noId: true }).door });
  assert.equal(r.code, 1);
  assert.match(r.err, /gave no id/);
  rmSync(dir, { recursive: true, force: true });
});

test('readProject needs a manifest naming a slug and a tracker address', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-test-'));
  assert.match(readProject(dir).error, /no spirality\.project\.json/);
  writeFileSync(join(dir, 'spirality.project.json'), '{}');
  assert.match(readProject(dir).error, /missing required key/);
  writeFileSync(join(dir, 'spirality.project.json'), manifest({ projectSlug: 'a', trackerUrl: null }));
  assert.match(readProject(dir).error, /trackerUrl/);
  assert.equal(readProject(scratchProject()).slug, 'demo');
  rmSync(dir, { recursive: true, force: true });
});

test('a settings file with the older productSlug name is read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-test-'));
  writeFileSync(join(dir, 'spirality.project.json'), (() => { const m = JSON.parse(manifest({ trackerUrl: 'http://tracker.test:1' })); delete m.projectSlug; m.productSlug = 'old'; return JSON.stringify(m); })());
  const p = readProject(dir);
  assert.equal(p.error, undefined);
  assert.equal(p.slug, 'old');
  rmSync(dir, { recursive: true, force: true });
});

test('a relative --project is resolved from where the person typed it', () => {
  const dir = scratchProject();
  const { door, calls } = fakeDoor();
  const parent = join(dir, '..');
  const name = dir.slice(parent.length + 1);
  const r = run(['--project', name], { door, base: parent });
  assert.equal(r.code, 0, r.err);
  assert.equal(calls.length, 2);
  rmSync(dir, { recursive: true, force: true });
});

test('a door that fails with exit 2 proves nothing was filed', () => {
  const dir = scratchProject();
  const r = run(['--project', dir], { door: (args) => (args[0] === 'task' ? { status: 2, stdout: '', stderr: 'refused' } : { status: 1, stdout: '', stderr: '' }) });
  assert.equal(r.code, 1);
  assert.match(r.err, /Nothing was filed/);
  rmSync(dir, { recursive: true, force: true });
});

test('parseArgs reads both spellings', () => {
  assert.deepEqual(parseArgs(['--level=deep', '--project', '/x']).flags, { level: 'deep', project: '/x' });
  assert.deepEqual(parseArgs(['--foreground']).flags, { foreground: true });
});

test('--foreground keeps the run attached', () => {
  const dir = scratchProject();
  const r = run(['--project', dir, '--foreground'], { door: fakeDoor().door });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.launched[0].foreground, true);
  assert.match(r.out, /ran attached/);
});

test('npm eating --project and --level (no bare --) is refused with exit 2 and nothing is filed', () => {
  const { door, calls } = fakeDoor();
  const r = run([], { door, env: { npm_config_project: '/some/folder', npm_config_level: 'deep' } });
  assert.equal(r.code, 2);
  assert.match(r.err, /npm took --project\/--level for itself/);
  assert.match(r.err, /npm run audit -- --project/);
  assert.equal(calls.length, 0);
  assert.equal(r.launched.length, 0);
  // One option eaten by npm is one lost, even when the other arrived.
  const dir = scratchProject();
  const half = run(['--level', 'deep'], { door: fakeDoor().door, env: { npm_config_project: dir } });
  assert.equal(half.code, 2, 'the project npm took must not become an audit of Spirality');
  assert.match(half.err, /npm took --project\/--level for itself/);
  assert.equal(run(['--project', dir], { door: fakeDoor().door, env: { npm_config_level: 'deep' } }).code, 2);
  assert.equal(run(['--project', dir, '--level', 'deep'], { door: fakeDoor().door, env: { npm_config_project: dir, npm_config_level: 'deep' } }).code, 0);
});

test('a second start while one runs, for any project, is refused and files nothing', () => {
  const dir = scratchProject();
  const first = run(['--project', dir], { door: fakeDoor().door });
  assert.equal(first.code, 0, first.err);
  const { door, calls } = fakeDoor();
  const second = run(['--project', dir], { door, logDir: first.logDir, alive: () => true });
  assert.equal(second.code, 3);
  assert.match(second.err, /an audit is already running: standard audit of demo \(DM-7/);
  assert.match(second.err, /Nothing was filed/);
  assert.equal(calls.length, 0);
  assert.equal(second.launched.length, 0);
  // A different project is refused just the same.
  const other = scratchProject();
  assert.equal(run(['--project', other], { door, logDir: first.logDir, alive: () => true }).code, 3);
});

test('a lock whose process is gone is not in the way: the cut-off run is ended and the new one starts', () => {
  const dir = scratchProject();
  const first = run(['--project', dir], { door: fakeDoor().door });
  assert.equal(first.code, 0);
  const calls = [];
  const sweepDoor = () => (args) => { calls.push(args[0]); return args[0] === 'get' ? { status: 0, stdout: 'status: queued\n---\nAUDIT RUNNING: x\n', stderr: '' } : { status: 0, stdout: '', stderr: '' }; };
  const second = run(['--project', dir], { door: fakeDoor().door, logDir: first.logDir, alive: () => false, now: Date.now() + 10 * 60_000, sweepDoor });
  assert.ok(calls.includes('describe'), 'the old ticket was marked');
  assert.match(second.out, /had no process any more/);
});

test('a paused pipeline, a paused project or a usage limit stops a start, with the reason printed', () => {
  const dir = scratchProject();
  for (const why of ['the pipeline is paused (Settings page)', 'demo is paused', 'a usage limit is in force until 3:00 PM']) {
    const { door, calls } = fakeDoor();
    const r = run(['--project', dir], { door, paused: () => why });
    assert.equal(r.code, 3);
    assert.ok(r.err.includes(`not starting: ${why}`), r.err);
    assert.match(r.err, /Nothing was filed/);
    assert.equal(calls.length, 0);
    assert.equal(existsSync(join(r.logDir, 'audit.lock')), false, 'no lock taken');
  }
});

test('a release without the audit command is refused with one line, before any ticket is filed', () => {
  const dir = scratchProject();
  const bare = mkdtempSync(join(tmpdir(), 'audit-release-'));
  const { door, calls } = fakeDoor();
  const r = run(['--project', dir], { door, release: () => ({ ok: true, dir: bare }) });
  assert.equal(r.code, 3);
  assert.match(r.err, /has no commands\/audit\/SKILL\.md/);
  assert.equal(calls.length, 0);
  const none = run(['--project', dir], { door, release: () => ({ ok: false, why: 'no Spirality release is ready for demo' }) });
  assert.equal(none.code, 3);
  assert.match(none.err, /no Spirality release is ready/);
  assert.equal(calls.length, 0);
});

test('a failed ticket write frees the lock so the next start is not blocked', () => {
  const dir = scratchProject();
  const first = run(['--project', dir], { door: fakeDoor({ failTask: true }).door });
  assert.equal(first.code, 1);
  assert.equal(existsSync(join(first.logDir, 'audit.lock')), false);
  assert.equal(run(['--project', dir], { door: fakeDoor().door, logDir: first.logDir }).code, 0);
});

test('a launch that fails says so on the ticket, frees the lock and exits 1', () => {
  const dir = scratchProject();
  const f = fakeDoor();
  const r = run(['--project', dir], { door: f.door, launch: () => ({ ok: false, why: 'launchctl submit failed (exit 5)' }) });
  assert.equal(r.code, 1);
  assert.match(r.err, /the audit could not be started: launchctl submit failed/);
  assert.match(f.ticket().body.split('\n')[0], /^AUDIT FAILED: .*could not be started: launchctl submit failed/);
  assert.equal(f.ticket().status, 'needs your input');
  assert.match(f.ticket().card, /Your move: Close/);
  assert.equal(existsSync(join(r.logDir, 'audit.lock')), false);
});

test('the one-off job really starts under launchd, with its environment, and is never started twice', { skip: process.platform !== 'darwin' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-test-'));
  const label = `com.spirality.audit.test${process.pid}${Date.now()}`;
  t.after(() => {
    spawnSync('launchctl', ['remove', label]);
    rmSync(dir, { recursive: true, force: true });
  });
  // A stand-in for run_audit.sh: notes each start and the environment it was given, then exits 2 (a failure launchd must not retry).
  const script = join(dir, 'stand-in.sh');
  writeFileSync(script, `#!/bin/bash\necho "start HOME=$HOME PATH_SET=\${PATH:+yes} args=$*" >> "${dir}/starts.txt"\nexit 2\n`);
  spawnSync('chmod', ['755', script]);
  const r = realLaunch({ foreground: false, folder: dir, level: 'light', ticket: 'DM-7', codeDir: dir, log: join(dir, 'x.log'), logDir: dir, script, label });
  assert.deepEqual(r, { ok: true, label });
  for (let i = 0; i < 50 && !existsSync(join(dir, 'starts.txt')); i += 1) await new Promise((res) => setTimeout(res, 200));
  assert.ok(existsSync(join(dir, 'starts.txt')), 'the job never ran the script');
  await new Promise((res) => setTimeout(res, 13_000)); // longer than launchd's ten-second restart of a kept-alive job
  const starts = readFileSync(join(dir, 'starts.txt'), 'utf8').trim().split('\n');
  assert.equal(starts.length, 1, `the script was started ${starts.length} times`);
  assert.match(starts[0], new RegExp(`HOME=${process.env.HOME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} PATH_SET=yes args=--project .* --level light --ticket DM-7 .* --label ${label}$`));
});

test('the job file is not kept alive and carries the environment as values', () => {
  const p = jobPlist({ label: 'com.x.y', argv: ['/bin/bash', 'a&b.sh'], out: '/tmp/o.log', env: { HOME: '/h', PATH: '/p' } });
  assert.match(p, /<key>KeepAlive<\/key>\s*<false\/>/);
  assert.match(p, /<key>HOME<\/key>\s*<string>\/h<\/string>/);
  assert.match(p, /a&amp;b\.sh/);
});

test('--foreground: a run whose hand-over failed is left to the sweep, never marked failed here', () => {
  const dir = scratchProject();
  const f = fakeDoor();
  const r = run(['--project', dir, '--foreground'], { door: f.door, launch: () => ({ ok: true, handoverFailed: true }) });
  assert.equal(r.code, 1);
  assert.match(r.err, /handing DM-7 over failed/);
  assert.equal(f.calls.some((c) => c[0] === 'describe' || c[0] === 'ask'), false, 'the ticket is not touched');
  assert.equal(f.ticket().body.split('\n')[0].startsWith('AUDIT RUNNING'), true);
  assert.notEqual(existsSync(join(r.logDir, 'audit.lock')), false, 'the lock stays for the sweep');
});

test('realLaunch attached: exit 4 from the run script is a failed hand-over, any other non-zero is a failed start', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-test-'));
  try {
    const mk = (code) => { const f = join(dir, `s${code}.sh`); writeFileSync(f, `exit ${code}\n`); return f; };
    const base = { foreground: true, folder: dir, level: 'light', ticket: 'DM-7', codeDir: dir, log: join(dir, 'x.log'), logDir: dir };
    assert.deepEqual(realLaunch({ ...base, script: mk(0) }), { ok: true });
    assert.deepEqual(realLaunch({ ...base, script: mk(4) }), { ok: true, handoverFailed: true });
    assert.equal(realLaunch({ ...base, script: mk(1) }).ok, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a log folder written with ~ (as the shipped manifest writes it) is made a real path before the lock and the launch use it', () => {
  const home = mkdtempSync(join(tmpdir(), 'audit-home-'));
  const keep = process.env.HOME;
  process.env.HOME = home;
  const cwdBefore = process.cwd();
  try {
    assert.match(REAL.logDir, /^~\//, 'the shipped manifest writes logDir with a ~');
    const dir = scratchProject();
    const { door } = fakeDoor();
    const launched = [];
    const out = []; const err = [];
    const code = main(['--project', dir, '--level', 'light'], {
      out: (s) => out.push(s), err: (s) => err.push(s), when: WHEN, door, env: { AUDIT_LOG_DIR: '~/loop-logs' },
      paused: () => null, release: () => ({ ok: true, dir: scratchRelease() }), alarm: () => {},
      sweepDoor: () => () => ({ status: 1, stdout: '', stderr: 'no door' }),
      launch: (o) => { launched.push(o); return { ok: true, label: 'com.test.audit' }; },
    });
    assert.equal(code, 0, err.join('\n'));
    assert.equal(launched[0].logDir, join(home, 'loop-logs'));
    assert.equal(launched[0].log.startsWith(join(home, 'loop-logs')), true);
    assert.equal(existsSync(join(home, 'loop-logs', 'audit.lock', 'info.json')), true);
    assert.equal(existsSync(join(cwdBefore, '~')), false);
    // The manifest's own value goes through the same expansion when nothing overrides it.
    assert.equal(readProject(dir).logDir, join(home, 'loop-logs'));
  } finally {
    if (keep === undefined) delete process.env.HOME; else process.env.HOME = keep;
  }
});

test('--changes-only is handed to the launch for light and standard, and refused with deep (SP-851)', () => {
  const dir = scratchProject();
  for (const level of ['light', 'standard']) {
    const r = run(['--project', dir, '--level', level, '--changes-only'], { door: fakeDoor().door });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.launched[0].changesOnly, true);
  }
  const plain = run(['--project', dir, '--level', 'light'], { door: fakeDoor().door });
  assert.equal(plain.launched[0].changesOnly, false);
  const { door, calls } = fakeDoor();
  const deep = run(['--project', dir, '--level', 'deep', '--changes-only'], { door });
  assert.equal(deep.code, 2);
  assert.match(deep.err, /deep audit, which reads the whole project/);
  assert.equal(calls.length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('run_audit.sh is given --changes-only only when asked', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-launch-'));
  const script = join(dir, 'stand-in.sh');
  const seen = join(dir, 'args.txt');
  writeFileSync(script, `#!/bin/bash\necho "$@" > "${seen}"\n`);
  const base = { foreground: true, folder: '/p', level: 'light', ticket: 'DM-1', codeDir: '/c', log: '/l', logDir: dir, script };
  assert.equal(realLaunch({ ...base, changesOnly: true }).ok, true);
  assert.match(readFileSync(seen, 'utf8'), /--level light .* --changes-only/);
  assert.equal(realLaunch({ ...base }).ok, true);
  assert.doesNotMatch(readFileSync(seen, 'utf8'), /changes-only/);
  rmSync(dir, { recursive: true, force: true });
});
