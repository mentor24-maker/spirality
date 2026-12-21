import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUNNER = fileURLToPath(new URL('./run_tests.mjs', import.meta.url));

/**
 * A stand-in machine: `outer` plays the temporary folder the runner is given,
 * with a neighbour in it that must survive, and `body` is one test file.
 */
function scratch(t, body) {
  const root = mkdtempSync(join(tmpdir(), 'run-tests-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const outer = join(root, 'tmp');
  mkdirSync(join(outer, 'someone-elses'), { recursive: true });
  const file = join(root, 'scratch.test.mjs');
  writeFileSync(file, [
    "import { test } from 'node:test';",
    "import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';",
    "import { tmpdir } from 'node:os';",
    "import { join } from 'node:path';",
    `const marker = ${JSON.stringify(join(root, 'made'))};`,
    "const made = mkdtempSync(join(tmpdir(), 'left-behind-'));",
    "writeFileSync(marker, made);",
    body,
  ].join('\n'));
  const start = () => {
    // Without this the inner run reports to the outer runner and not by exit code.
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const child = spawn(process.execPath, [RUNNER, file], { env: { ...env, TMPDIR: outer } });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    const done = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal, output })));
    return { child, done };
  };
  return { root, outer, marker: join(root, 'made'), start };
}

function assertCleared(s) {
  const made = readFileSync(s.marker, 'utf8');
  assert.ok(made.startsWith(join(s.outer, 'spirality-tests-')), `the test's folder was inside the run's own: ${made}`);
  assert.ok(!existsSync(made));
  assert.deepEqual(readdirSync(s.outer), ['someone-elses'], 'only the folder the runner made is gone');
}

test('a passing run exits 0 and leaves no temporary folder', async (t) => {
  const s = scratch(t, "test('passes', () => {});");
  const r = await s.start().done;
  assert.equal(r.code, 0, r.output);
  assertCleared(s);
});

test('a failing run exits non-zero and still leaves no temporary folder', async (t) => {
  const s = scratch(t, "test('fails', () => { throw new Error('on purpose'); });");
  const r = await s.start().done;
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /on purpose/);
  assertCleared(s);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`a run stopped with ${signal} leaves no temporary folder`, { timeout: 60_000 }, async (t) => {
    const s = scratch(t, "test('waits', () => new Promise((resolve) => setTimeout(resolve, 30_000)));");
    const { child, done } = s.start();
    while (!existsSync(s.marker) || !readFileSync(s.marker, 'utf8')) await new Promise((r) => setTimeout(r, 50));
    child.kill(signal);
    const r = await done;
    assert.equal(r.signal, signal, r.output);
    assertCleared(s);
  });
}

test('a folder that cannot be removed is named, and a passing run stays passing', { skip: process.getuid?.() === 0 }, async (t) => {
  const s = scratch(t, [
    "test('locks a folder', () => {",
    "  const locked = join(made, 'locked');",
    "  mkdirSync(locked);",
    "  writeFileSync(join(locked, 'file'), 'x');",
    "  chmodSync(locked, 0o500);",
    "});",
  ].join('\n'));
  const r = await s.start().done;
  // Unlocked before any assertion, so this test can always clear up after itself.
  const locked = join(readFileSync(s.marker, 'utf8'), 'locked');
  if (existsSync(locked)) chmodSync(locked, 0o700);
  assert.equal(r.code, 0, r.output);
  const lines = r.output.split('\n').filter((l) => l.startsWith('run_tests: could not remove'));
  assert.equal(lines.length, 1, r.output);
  assert.ok(lines[0].includes(join(s.outer, 'spirality-tests-')));
});

test('a program a test left running out of the folder is stopped before the folder goes', { timeout: 60_000 }, async (t) => {
  const s = scratch(t, [
    "test('starts a program in a session of its own and never stops it', async () => {",
    "  const { spawn } = await import('node:child_process');",
    "  const script = join(made, 'stays.mjs');",
    "  writeFileSync(script, 'setInterval(() => {}, 1000);');",
    "  const child = spawn(process.execPath, [script], { detached: true, stdio: 'ignore' });",
    "  child.unref();",
    "  writeFileSync(marker + '.pid', String(child.pid));",
    "});",
  ].join('\n'));
  const running = (pid) => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  };
  let pid = null;
  t.after(() => { if (pid && running(pid)) process.kill(pid, 'SIGKILL'); });
  const r = await s.start().done;
  pid = Number(readFileSync(`${s.marker}.pid`, 'utf8'));
  assert.equal(r.code, 0, r.output);
  for (let i = 0; i < 100 && running(pid); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(!running(pid), 'the program is stopped');
  assertCleared(s);
});
