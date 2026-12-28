// One temporary folder per pass (SP-810): real folders, real programs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
  assert.match(run.match(/^trap .*EXIT$/m)[0], /pass_tmp_remove/);
});

test('no loop skill tells a pass to write straight into /tmp', () => {
  for (const skill of ['loop-build', 'loop-review', 'loop-intake', 'loop-spec']) {
    const text = readFileSync(join(REPO, `.claude/skills/${skill}/SKILL.md`), 'utf8');
    assert.doesNotMatch(text, /(^|[\s"'=`])\/tmp\//m, `${skill} names /tmp`);
  }
});
