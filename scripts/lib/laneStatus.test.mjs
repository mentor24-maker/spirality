/**
 * `install_loop_runner.sh --status` says whether a live lane runner is in a
 * pass or asleep between passes (SP-768). A runner holds its lock for as long
 * as it lives, so the lock cannot say; a runner between passes has no child
 * but its `sleep`. Stand-in runners and logs in a scratch project, never the
 * Mini's live lanes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

function scratch() {
  const home = mkdtempSync(join(tmpdir(), 'installer-home-'));
  mkdirSync(join(home, '.local/bin'), { recursive: true });
  symlinkSync(process.execPath, join(home, '.local/bin/node'));
  mkdirSync(join(home, 'Library/LaunchAgents'), { recursive: true });
  const project = mkdtempSync(join(tmpdir(), 'installer-project-'));
  const logs = join(project, 'logs');
  mkdirSync(logs);
  spawnSync('git', ['init', '-q', project]);
  const manifest = { ...JSON.parse(readFileSync(join(REPO, 'spirality.project.json'), 'utf8')),
    dopplerLaneTokenFile: null, dopplerOperatorConfig: null, projectSlug: 'normie', laneName: 'normie', launchdPrefix: 'com.normie', logDir: logs };
  writeFileSync(join(project, 'spirality.project.json'), JSON.stringify(manifest));
  return { home, project, logs };
}

/** A stand-in runner: a bash that runs `child` (not the last command, so it forks it). */
function standIn(child) {
  const p = spawn('bash', ['-c', `${child}; true`], { stdio: 'ignore', detached: true });
  return p;
}

function lockFor(logs, pid) {
  mkdirSync(join(logs, 'normie-loop-build.lock'));
  writeFileSync(join(logs, 'normie-loop-build.lock/pid'), `${pid}\n`);
}

function buildSection(home, project) {
  const env = { ...process.env, HOME: home };
  delete env.SPIRALITY_PROJECT;
  const r = spawnSync('bash', [join(REPO, 'scripts/install_loop_runner.sh'), '--status', '--project', project], { encoding: 'utf8', env, cwd: REPO });
  assert.equal(r.status, 0, r.stderr);
  const part = r.stdout.split(/^── /m).find((s) => s.startsWith('loop-build'));
  assert.ok(part, r.stdout);
  return part;
}

const hhmmss = (d) => d.toTimeString().slice(0, 8);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function withRunner(child, fn) {
  const t = scratch();
  const p = standIn(child);
  await wait(500);
  try { await fn({ ...t, pid: p.pid }); } finally {
    try { process.kill(-p.pid, 'SIGKILL'); } catch { /* gone */ }
    rmSync(t.home, { recursive: true, force: true });
    rmSync(t.project, { recursive: true, force: true });
  }
}

test('a live runner whose only child is sleep is asleep, and its next pass time comes from the log', async () => {
  await withRunner('sleep 60', ({ home, project, logs, pid }) => {
    lockFor(logs, pid);
    writeFileSync(join(logs, 'normie-loop-build.log'), `===== START /loop-build\n[loop-runner] ${hhmmss(new Date())} sleeping 1800s before the next /loop-build (a wake ends it early)\n`);
    writeFileSync(join(logs, 'normie-loop-build.wake'), '');
    const s = buildSection(home, project);
    assert.match(s, new RegExp(`^lock:     held by live pid ${pid} — asleep between passes; next pass due about \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d \\(in (29|30) min`, 'm'));
    assert.doesNotMatch(s, /a pass is working/);
    assert.match(s, /^wake:     .*the lane is asleep and wakes within seconds/m);
  });
});

test('a live runner with any other child is working', async () => {
  await withRunner('node -e "setTimeout(()=>{},60000)"', ({ home, project, logs, pid }) => {
    lockFor(logs, pid);
    writeFileSync(join(logs, 'normie-loop-build.wake'), '');
    const s = buildSection(home, project);
    assert.match(s, /^lock:     held by live pid \d+ — a pass is working \(in node/m);
    assert.match(s, /^wake:     .*the next pass starts as soon as this one ends/m);
  });
});

test('a sleeping line already past never gives a next start; a log that does not end in one gives none either', async () => {
  await withRunner('sleep 60', ({ home, project, logs, pid }) => {
    lockFor(logs, pid);
    const log = join(logs, 'normie-loop-build.log');
    writeFileSync(log, `[loop-runner] ${hhmmss(new Date(Date.now() - 3600e3))} sleeping 600s before the next /loop-build\n`);
    assert.match(buildSection(home, project), /asleep between passes; the next start time is not known \(the last sleep line, 600s from \d\d:\d\d:\d\d, is already past\)/);
    writeFileSync(log, `[loop-runner] ${hhmmss(new Date())} sleeping 600s before\n===== START /loop-build\n`);
    assert.match(buildSection(home, project), /asleep between passes; the next start time is not known \(the log's newest sleep line is missing or has been followed by a new pass\)/);
    rmSync(log);
    assert.match(buildSection(home, project), /asleep between passes; the next start time is not known \(no log\)/);
  });
});

test('a lane with no live runner says so on the wake line, and a missing lock still starts with none', () => {
  const { home, project, logs } = scratch();
  try {
    writeFileSync(join(logs, 'normie-loop-build.wake'), '');
    const s = buildSection(home, project);
    assert.match(s, /^lock:     none/m);
    assert.match(s, /^wake:     .*no runner is alive, so nothing acts on it until the lane starts/m);
    lockFor(logs, 999999);
    assert.match(buildSection(home, project), /^lock:     STALE/m);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  }
});

test('a usage-limit sleep, with SKIP and heartbeat lines after its sleeping line, still gives a due time; a later START does not', async () => {
  await withRunner('sleep 60', ({ home, project, logs, pid }) => {
    lockFor(logs, pid);
    const log = join(logs, 'normie-loop-build.log');
    const stamp = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hhmmss(d)}`;
    const t0 = new Date(Date.now() - 900e3);
    const t1 = new Date();
    writeFileSync(log, [
      `[loop-runner] ${hhmmss(t0)} usage limit — sleeping 4887s before the next /loop-build, until the limit resets (a wake ends it early)`,
      `===== ${stamp(t0)} SKIP /loop-build (usage limit, 4887s left until it resets; Claude not started) =====`,
      `===== ${stamp(t1)} SKIP /loop-build (usage limit, 3987s left until it resets; Claude not started) =====`,
      'heartbeat: stood down',
    ].join('\n') + '\n');
    assert.match(buildSection(home, project), /asleep between passes; next pass due about \d{4}-\d\d-\d\d \d\d:\d\d \(in (6[5-7]) min/);
    writeFileSync(log, readFileSync(log, 'utf8') + `===== ${stamp(t1)} START /loop-build =====\n`);
    assert.match(buildSection(home, project), /asleep between passes; the next start time is not known/);
  });
});
