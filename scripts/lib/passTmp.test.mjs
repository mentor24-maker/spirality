// One temporary folder per pass (SP-810): real folders, real programs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const LIB = join(REPO, 'scripts/lib/pass_tmp.sh');

function scratch() {
  const parent = join(realpathSync(mkdtempSync(join(tmpdir(), 'ci-'))), 'p');
  return { parent, done: () => rmSync(join(parent, '..'), { recursive: true, force: true }) };
}
function sh(parent, script) {
  const r = spawnSync('bash', ['-c', `source "${LIB}"\n${script}`], {
    encoding: 'utf8', env: { ...process.env, LOOP_PASS_TMP_PARENT: parent },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
}

test('a pass that finishes: its folder is made, named for lane and skill, and removed', () => {
  const s = scratch();
  try {
    const r = sh(s.parent, 'pass_tmp_make spirality loop-build && echo "$PASS_TMP" && touch "$PASS_TMP/a" && pass_tmp_remove "$PASS_TMP"');
    assert.equal(r.status, 0, r.out);
    const [dir, said] = r.out.split('\n');
    assert.match(dir, /\/p\/spirality-loop-build\.[A-Za-z0-9]{6}$/);
    assert.match(said, /removed/);
    assert.equal(existsSync(dir), false);
  } finally { s.done(); }
});

test('a pass that fails or is stopped at its limit leaves a folder that is removed all the same', () => {
  const s = scratch();
  try {
    // The pass's program dies (exit 1, then killed by the limit's signal); the runner removes after.
    const r = sh(s.parent, `pass_tmp_make a loop-build; d="$PASS_TMP"; (cd "$d" && exit 1); echo "$d" > "${s.parent}.d1"
      pass_tmp_make a loop-build; e="$PASS_TMP"; bash -c 'kill -TERM $$' ; echo "$e" > "${s.parent}.d2"
      pass_tmp_remove "$d"; pass_tmp_remove "$e"`);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(readdirSync(s.parent), []);
  } finally { s.done(); }
});

test('a folder a program still uses stays, the line names the program, and the next pass removes it once free', async () => {
  const s = scratch();
  try {
    const made = sh(s.parent, 'pass_tmp_make a loop-build && echo "$PASS_TMP"');
    const dir = made.out;
    const child = spawn('sleep', ['30'], { cwd: dir, stdio: 'ignore' });
    await new Promise((res) => setTimeout(res, 300));
    const kept = sh(s.parent, `pass_tmp_remove "${dir}"`);
    assert.equal(kept.status, 3, kept.out);
    assert.match(kept.out, /kept: still used by sleep\(\d+\)/);
    assert.equal(existsSync(dir), true);
    child.kill();
    await new Promise((res) => child.on('close', res));
    const next = sh(s.parent, 'pass_tmp_make a loop-build && pass_tmp_clear_stale a loop-build "$PASS_TMP"; echo "$PASS_TMP"');
    assert.match(next.out, /removed/);
    assert.equal(existsSync(dir), false);
    assert.equal(existsSync(next.out.split('\n').pop()), true, 'the new pass folder is kept');
  } finally { s.done(); }
});

test('clearing leftovers touches only this lane and skill, and refuses a path outside the parent', () => {
  const s = scratch();
  try {
    mkdirSync(join(s.parent, 'a-loop-build.AAAAAA'), { recursive: true });
    mkdirSync(join(s.parent, 'a-loop-review.BBBBBB'), { recursive: true });
    mkdirSync(join(s.parent, 'b-loop-build.CCCCCC'), { recursive: true });
    const r = sh(s.parent, 'pass_tmp_clear_stale a loop-build');
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(readdirSync(s.parent).sort(), ['a-loop-review.BBBBBB', 'b-loop-build.CCCCCC']);
    const out = mkdtempSync(join(tmpdir(), 'ci-'));
    writeFileSync(join(out, 'keep'), 'x');
    const bad = sh(s.parent, `pass_tmp_remove "${out}"`);
    assert.equal(bad.status, 1);
    assert.equal(existsSync(join(out, 'keep')), true);
    rmSync(out, { recursive: true, force: true });
  } finally { s.done(); }
});

test('the default parent is short enough for a socket path, and the folder runs under bash 3.2 syntax', () => {
  const r = spawnSync('bash', ['-c', `source "${LIB}"; pass_tmp_parent`], { encoding: 'utf8', env: { ...process.env, LOOP_PASS_TMP_PARENT: '' } });
  assert.ok(r.stdout.trim().length + 40 < 100, r.stdout);
  const src = readFileSync(LIB, 'utf8');
  assert.doesNotMatch(src, /declare -A|mapfile|readarray|\$\{[a-zA-Z_]+,,\}/);
});

test('the runner hands the folder to the pass, removes it after the pass and in its exit trap, and sources the library', () => {
  const run = readFileSync(join(REPO, 'scripts/loop_runner.sh'), 'utf8');
  assert.match(run, /source "\$REPO\/scripts\/lib\/pass_tmp\.sh"/);
  assert.match(run, /export TMPDIR="\$PASS_TMP" LOOP_PASS_TMP="\$PASS_TMP"/);
  assert.match(run, /pass_tmp_clear_stale "\$LANE" "\$SKILL"/);
  assert.match(run, /pass_tmp_remove "\$PASS_TMP" >> "\$LOG"/);
  const trap = run.match(/^trap .*EXIT$/m)[0];
  assert.match(trap, /pass_tmp_exit_remove/);
  assert.ok(trap.indexOf('rm -rf "$LOCK"') < trap.indexOf('pass_tmp_exit_remove'), 'locks are released before the folder is touched');
});

test('no loop skill tells a pass to write straight into /tmp, and each carries the scratch-folder rule', () => {
  for (const skill of ['loop-build', 'loop-review', 'loop-intake', 'loop-spec']) {
    const text = readFileSync(join(REPO, `.claude/skills/${skill}/SKILL.md`), 'utf8');
    assert.match(text, /Scratch files go in this pass's own folder \(SP-810\)/, `${skill} lacks the rule`);
    assert.match(text, /screenshots, browser profiles, logs and preview copies/, `${skill} lacks the list`);
    assert.doesNotMatch(text, /(^|[\s"'=`])\/tmp\//m, `${skill} names /tmp`);
  }
});

function fakeLsof(dir, body) {
  const bin = join(dir, 'fakebin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'lsof'), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  return bin;
}
function shWithPath(parent, bin, script, extraEnv = {}) {
  const r = spawnSync('bash', ['-c', `source "${LIB}"\n${script}`], {
    encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOOP_PASS_TMP_PARENT: parent, ...extraEnv },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
}

test('an lsof that prints an error, exits above 1 or hangs means "cannot tell": the folder is kept', () => {
  const s = scratch();
  try {
    const made = sh(s.parent, 'pass_tmp_make a loop-build && echo "$PASS_TMP"');
    const dir = made.out;
    const cases = [
      ['echo "lsof: WARNING: something" >&2; exit 1', {}],
      ['exit 2', {}],
      ['sleep 30', { LOOP_PASS_TMP_LSOF_SECONDS: '1' }],
    ];
    for (const [body, env] of cases) {
      const bin = fakeLsof(s.parent + '-bin', body);
      const r = shWithPath(s.parent, bin, `pass_tmp_remove "${dir}"`, env);
      assert.equal(r.status, 2, `${body}: ${r.out}`);
      assert.match(r.out, /kept: lsof is missing, failed or timed out/);
      assert.equal(existsSync(dir), true, `${body} deleted the folder`);
    }
    // An lsof that finds nothing exits 1 quietly: that is "free", and the folder goes.
    const quiet = fakeLsof(s.parent + '-bin', 'exit 1');
    const r = shWithPath(s.parent, quiet, `pass_tmp_remove "${dir}"`);
    assert.equal(r.status, 0, r.out);
    assert.equal(existsSync(dir), false);
  } finally { s.done(); rmSync(s.parent + '-bin', { recursive: true, force: true }); }
});

test('the exit trap keeps the folder while the runner still has a child, and the next pass clears it only once that is gone', async () => {
  const s = scratch();
  try {
    const dir = sh(s.parent, 'pass_tmp_make a loop-build && echo "$PASS_TMP"').out;
    const r = sh(s.parent, `sleep 30 & kid=$!; pass_tmp_exit_remove "${dir}"; echo "kid=$kid"; kill $kid`);
    assert.match(r.out, /kept: the runner stopped while its pass \(pid \d+\) is still running/, r.out);
    assert.equal(existsSync(dir), true);
    // A pass program that is still alive: the next pass of the lane leaves the folder.
    const kid = spawn('sleep', ['30'], { stdio: 'ignore' });
    writeFileSync(join(dir, '.pids'), `${kid.pid}\n`);
    const held = sh(s.parent, 'pass_tmp_clear_stale a loop-build');
    assert.match(held.out, /still running/);
    assert.equal(existsSync(dir), true);
    kid.kill();
    await new Promise((res) => kid.on('close', res));
    const freed = sh(s.parent, 'pass_tmp_clear_stale a loop-build');
    assert.match(freed.out, /removed/);
    assert.equal(existsSync(dir), false);
    // With no child at all the exit trap removes it like any end of a pass.
    const dir2 = sh(s.parent, 'pass_tmp_make a loop-build && echo "$PASS_TMP"').out;
    const done = sh(s.parent, `pass_tmp_exit_remove "${dir2}"`);
    assert.match(done.out, /removed/);
    assert.equal(existsSync(dir2), false);
  } finally { s.done(); }
});

test('unreadable and read-only subfolders do not keep a dead pass\'s folder', () => {
  const s = scratch();
  try {
    const dir = sh(s.parent, 'pass_tmp_make a loop-build && echo "$PASS_TMP"').out;
    mkdirSync(join(dir, 'locked'));
    mkdirSync(join(dir, 'ro'));
    writeFileSync(join(dir, 'ro', 'f'), 'x');
    spawnSync('chmod', ['000', join(dir, 'locked')]);
    spawnSync('chmod', ['555', join(dir, 'ro')]);
    const r = sh(s.parent, `pass_tmp_remove "${dir}"`);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /removed/);
    assert.equal(existsSync(dir), false);
  } finally { s.done(); }
});

test('a recorded process number that now belongs to another program does not keep the folder', async () => {
  const s = scratch();
  try {
    const dir = sh(s.parent, 'pass_tmp_make a loop-build && echo "$PASS_TMP"').out;
    const other = spawn('sleep', ['30'], { stdio: 'ignore' });
    // The record says this number started at some other time.
    writeFileSync(join(dir, '.owner'), `${other.pid}|${spawnSync('bash', ['-c', `source "${LIB}"; current_boot`], { encoding: 'utf8' }).stdout.trim()}|Mon Jan  1 00:00:00 2001\n`);
    const r = sh(s.parent, 'pass_tmp_clear_stale a loop-build');
    assert.match(r.out, /removed/, r.out);
    assert.equal(existsSync(dir), false);
    other.kill();
    await new Promise((res) => other.on('close', res));
  } finally { s.done(); }
});

test('a pass program recorded at its start keeps the folder after the runner is killed outright', async () => {
  const s = scratch();
  try {
    const dir = sh(s.parent, 'pass_tmp_make a loop-build && echo "$PASS_TMP"').out;
    const kid = spawn('sleep', ['30'], { stdio: 'ignore' });
    const rec = sh(s.parent, `pass_tmp_record "${dir}/.pids" ${kid.pid}`);
    assert.equal(rec.status, 0, rec.out);
    // The runner (.owner) is long gone; the recorded pass program is not.
    writeFileSync(join(dir, '.owner'), '999999\n');
    const held = sh(s.parent, 'pass_tmp_clear_stale a loop-build');
    assert.match(held.out, /still running/, held.out);
    assert.equal(existsSync(dir), true);
    kid.kill();
    await new Promise((res) => kid.on('close', res));
    assert.match(sh(s.parent, 'pass_tmp_clear_stale a loop-build').out, /removed/);
  } finally { s.done(); }
});

test('the runner records its pass program beside the folder when the pass starts', () => {
  const runner = readFileSync(join(REPO, 'scripts/loop_runner.sh'), 'utf8');
  assert.match(runner, /pass_tmp_record "\$PASS_TMP\/\.pids"/);
});

test('clearing a dead pass\'s folder never changes the mode of a file, only of folders (hard-linked clone objects)', () => {
  const s = scratch();
  try {
    const dir = sh(s.parent, 'pass_tmp_make a loop-build && echo "$PASS_TMP"').out;
    const orig = join(s.parent, '..', 'orig-object');
    writeFileSync(orig, 'x');
    spawnSync('chmod', ['444', orig]);
    spawnSync('ln', [orig, join(dir, 'linked-object')]);
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    spawnSync('chmod', ['000', join(dir, 'a', 'b')]);
    spawnSync('chmod', ['555', join(dir, 'a')]);
    const r = sh(s.parent, `pass_tmp_remove "${dir}"`);
    assert.equal(r.status, 0, r.out);
    assert.equal(existsSync(dir), false);
    assert.equal(statSync(orig).mode & 0o777, 0o444, 'the original file stayed read-only');
  } finally { s.done(); }
});

test('a program listening on a socket inside the folder, with no other file open there, keeps the folder', async () => {
  // A short parent: a socket's path may not pass about 100 characters, and the test temp folder is longer.
  const short = join(realpathSync('/tmp'), `ci-${process.pid}`, 'p');
  const s = { parent: short, done: () => rmSync(join(short, '..'), { recursive: true, force: true }) };
  try {
    const dir = sh(s.parent, 'pass_tmp_make a loop-build && echo "$PASS_TMP"').out;
    const sock = join(dir, 's');
    const child = spawn('node', ['-e', `require('net').createServer().listen(${JSON.stringify(sock)});setTimeout(()=>{},30000)`], { cwd: tmpdir(), stdio: 'ignore' });
    for (let i = 0; i < 50 && !existsSync(sock); i++) await new Promise((res) => setTimeout(res, 100));
    const kept = sh(s.parent, `pass_tmp_remove "${dir}"`);
    assert.equal(kept.status, 3, kept.out);
    assert.match(kept.out, /kept: still used by node\(\d+\)/);
    assert.equal(existsSync(dir), true);
    child.kill();
    await new Promise((res) => child.on('close', res));
    assert.match(sh(s.parent, `pass_tmp_remove "${dir}"`).out, /removed/);
  } finally { s.done(); }
});

test('the runner clears leftovers every turn before the pause and work checks, and only on a release that has the library', () => {
  const run = readFileSync(join(REPO, 'scripts/loop_runner.sh'), 'utf8');
  const turn = run.indexOf('# 1b. Leftover pass folders');
  const pause = run.indexOf('# 2. Paused?');
  assert.ok(turn > 0 && turn < pause, 'the turn-top clear-up comes before the pause check');
  assert.match(run, /\[ -f "\$RUN_DIR\/scripts\/lib\/pass_tmp\.sh" \] && PASS_TMP_RELEASE_OK=yes/);
  assert.match(run, /if \[ -n "\$PASS_TMP_RELEASE_OK" \] && declare -F pass_tmp_make/);
  // A project's lane has no release test passed until a pass has run on one.
  assert.match(run, /if \[ -n "\$OWN" \] && \[ -f "\$REPO\/scripts\/lib\/pass_tmp\.sh" \]; then PASS_TMP_RELEASE_OK=yes/);
});
