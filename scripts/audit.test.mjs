/**
 * scripts/audit.mjs (SP-858): files the audit's report ticket and reads it
 * back. The door is a stand-in that keeps tickets in memory, so nothing here
 * reaches a tracker.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main, parseArgs, readProject } from './audit.mjs';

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
      return { status: 0, stdout: mangle(`id: DM-7\nname:     ${ticket.name}\ntags:     ${ticket.tags}\n---\n${ticket.body}\n`), stderr: '' };
    }
    return { status: 1, stdout: '', stderr: 'unexpected' };
  };
  return { door, calls };
}

function run(argv, opts) {
  const out = []; const err = [];
  const code = main(argv, { out: (s) => out.push(s), err: (s) => err.push(s), when: WHEN, ...opts });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('files the report ticket in the named project, reads it back, prints its link', () => {
  const dir = scratchProject();
  const { door, calls } = fakeDoor();
  const r = run(['--project', dir, '--level', 'light'], { door });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Filed DM-7: "Read the December 2026 light audit report for demo"/);
  assert.match(r.out, /http:\/\/tracker\.test:1\/t\/DM-7/);
  assert.match(r.out, /No audit was started/);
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
  const r = run(['--project', dir], { door: fakeDoor({ mangle: (t) => t.replace('AUDIT RUNNING', 'Something else').replace('audit-report', 'x') }).door });
  assert.equal(r.code, 1);
  assert.match(r.err, /DM-7 was filed but read back wrong/);
  assert.match(r.err, /lacks the audit-report tag/);
  assert.match(r.err, /does not say the audit is running/);
  assert.equal(r.out, '');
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
});

test('run as a command, a bad level exits 2 before any door is reached', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--level', 'heavy'], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not a level/);
});
