// scripts/heartbeat.mjs (SP-266), driven with a fixture log folder and a
// stand-in for the bus: nothing here reaches a tracker. Plus the check that
// no project's id, name or label is written in the heartbeat's code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { runHeartbeat, laneSettings, passLimitMs, readLaneLog, clearStamp, runDiskCheck, readDiskSpace, runMemoryCheck, readMemory, homeProjectOf, runCheckIn, pingCheckIn, PING_RESULT_PREFIX, runOffMiniCheck, runPanicCheck, PANIC_FOLDER, runBootCheck, inspectJobs, readLaunchFile, offMiniCopyState, BACKUP_JOB, OFF_MINI_STALE_MS } from './heartbeat.mjs';
import { spawnSync } from 'node:child_process';
import { LANES } from '../lib/onboardLanes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const hbLib = createRequire(import.meta.url)('../lib/heartbeat.js');
const REPO = join(HERE, '..');
const HOUR = 3600_000;
const NOW = Date.parse('2026-11-14T19:00:00.000Z');

function stamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
const passAt = (lane, ms) => {
  const marker = lane === 'relay' ? 'relay —' : `/${lane}`;
  return `===== ${stamp(ms)} START ${marker} x =====\nreport\n===== ${stamp(ms + 60_000)} END ${marker} (exit 0) =====\n`;
};

const SETTINGS = ['wake.loop-intake=1800', 'wake.loop-build=1800', 'wake.loop-review=1800', 'wake.relay=600',
  'paused=off', 'paused.loop-intake=off', 'paused.loop-build=off', 'paused.loop-review=off', 'paused.relay=off'].join('\n');

/** A scratch project: a log folder with every lane fresh but the ones given an age. */
function scratch({ ages = {}, busProject = 'example-bus', settings = { ok: true, text: SETTINGS }, failPosts = false, installed = LANES, clear = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'heartbeat-'));
  const logDir = join(dir, 'logs');
  mkdirSync(logDir);
  const config = { projectSlug: 'example', logDir, launchdPrefix: 'com.example', ...(busProject ? { busProject } : {}) };
  for (const lane of LANES) {
    writeFileSync(join(logDir, `example-${lane}.log`), passAt(lane, NOW - (ages[lane] ?? 0.2) * HOUR - 60_000));
  }
  const posts = [];
  const lines = [];
  const problems = [];
  const stampFile = (lane) => join(logDir, `example-heartbeat-quiet-${lane}`);
  const run = ({ check = true, now = NOW } = {}) => runHeartbeat({
    config,
    check,
    now,
    env: {},
    readLog: (lane) => ({ readable: true, text: existsSync(join(logDir, `example-${lane}.log`)) ? readFileSync(join(logDir, `example-${lane}.log`), 'utf8') : '' }),
    installed: (lane) => installed.includes(lane),
    settings,
    post: (text) => { posts.push(text); return failPosts ? { ok: false, why: 'tracker down' } : { ok: true }; },
    stamps: {
      read: (lane) => (existsSync(stampFile(lane)) ? readFileSync(stampFile(lane), 'utf8').trim() : null),
      write: (lane, iso) => writeFileSync(stampFile(lane), iso),
      clear: clear || ((lane) => { if (existsSync(stampFile(lane))) unlinkSync(stampFile(lane)); }),
    },
    out: (l) => lines.push(l),
    err: (l) => problems.push(l),
  });
  return { dir, logDir, posts, lines, problems, run, stampFile, config };
}

test('without --check, every lane is one line with its last pass in Mountain time, and nothing is posted', () => {
  const s = scratch();
  assert.equal(s.run({ check: false }), 0);
  assert.equal(s.posts.length, 0);
  assert.equal(s.lines.length, LANES.length);
  for (const lane of LANES) {
    const line = s.lines.find((l) => l.startsWith(`${lane} `));
    assert.ok(line, `a line for ${lane}`);
    assert.match(line, /last pass \d+\/\d+\/\d{4}, \d+:\d{2} (AM|PM) MT {2}running$/);
  }
});

test('a lane whose log is 3 hours old is quiet: --check posts one alarm naming it, and a second run within 6 hours posts nothing', () => {
  const s = scratch({ ages: { 'loop-build': 3.1 } });
  assert.equal(s.run({ check: false }), 3, 'read-only, a quiet lane exits 3');
  assert.match(s.lines.find((l) => l.startsWith('loop-build')), /QUIET \(last ran 3h \d+m ago/);
  assert.equal(s.posts.length, 0);

  assert.equal(s.run(), 0);
  assert.equal(s.posts.length, 1, 'one alarm, for the one quiet lane');
  assert.match(s.posts[0], /^ALARM: a lane has stopped running for example: loop-build\./);
  assert.match(s.posts[0], /last pass \d+\/\d+\/\d{4}, \d+:\d{2} (AM|PM) MT/);
  assert.ok(existsSync(s.stampFile('loop-build')), 'the post is remembered, beside the lane\'s own files');

  // The other lanes keep running; only loop-build stays quiet.
  const keepOthersRunning = (now) => {
    for (const lane of LANES.filter((l) => l !== 'loop-build')) writeFileSync(join(s.logDir, `example-${lane}.log`), passAt(lane, now - 10 * 60_000));
  };
  keepOthersRunning(NOW + 5.9 * HOUR);
  assert.equal(s.run({ now: NOW + 5.9 * HOUR }), 0);
  assert.equal(s.posts.length, 1, 'still quiet inside 6 hours: nothing posted again');
  assert.match(s.lines.join('\n'), /loop-build is still quiet; already said on the bus/);
  keepOthersRunning(NOW + 6 * HOUR);
  assert.equal(s.run({ now: NOW + 6 * HOUR }), 0);
  assert.equal(s.posts.length, 2, 'six hours on, said again');
  assert.match(s.posts[1], /^ALARM: .*loop-build/);
});

test('a quiet lane that runs again gets one closing line, and its stamp goes', () => {
  const s = scratch({ ages: { 'loop-review': 4 } });
  s.run();
  assert.equal(s.posts.length, 1);
  writeFileSync(join(s.logDir, 'example-loop-review.log'), passAt('loop-review', NOW + 10 * 60_000));
  assert.equal(s.run({ now: NOW + 20 * 60_000 }), 0);
  assert.equal(s.posts.length, 2);
  assert.match(s.posts[1], /loop-review is running again for example/);
  assert.equal(existsSync(s.stampFile('loop-review')), false, 'cleared when the lane runs again');
  s.run({ now: NOW + 30 * 60_000 });
  assert.equal(s.posts.length, 2, 'no all-clear on a lane nobody was told about');
});

test('a failed bus post exits 1, says so, and is not marked as said', () => {
  const s = scratch({ ages: { relay: 5 }, failPosts: true });
  assert.equal(s.run(), 1);
  assert.equal(s.posts.length, 1);
  assert.match(s.problems.join('\n'), /relay is quiet, and the bus post FAILED \(tracker down\)/);
  assert.equal(existsSync(s.stampFile('relay')), false, 'the next wake tries again');
});

test('a project with no busProject says it has nowhere to post and exits non-zero', () => {
  const s = scratch({ busProject: null, ages: { 'loop-build': 5 } });
  const code = s.run();
  assert.notEqual(code, 0);
  assert.equal(code, 2);
  assert.equal(s.posts.length, 0);
  assert.match(s.problems.join('\n'), /names no busProject .* nowhere to post/);
});

test('a paused lane or one not installed is never judged; a lane with no pass yet is "cannot tell", never quiet', () => {
  const paused = SETTINGS.replace('paused.loop-build=off', 'paused.loop-build=on');
  const s = scratch({ ages: { 'loop-build': 30, 'loop-intake': 30 }, settings: { ok: true, text: paused }, installed: ['relay', 'loop-build', 'loop-review'] });
  writeFileSync(join(s.logDir, 'example-loop-review.log'), '');
  assert.equal(s.run(), 0);
  assert.equal(s.posts.length, 0);
  assert.match(s.lines.find((l) => l.startsWith('loop-build')), /paused/);
  assert.match(s.lines.find((l) => l.startsWith('loop-intake')), /not installed \(no launchd job com\.example\.loop-intake\)/);
  assert.match(s.lines.find((l) => l.startsWith('loop-review')), /no pass yet {2}cannot tell/);

  const whole = scratch({ ages: { relay: 30 }, settings: { ok: true, text: SETTINGS.replace('paused=off', 'paused=on') } });
  assert.equal(whole.run(), 0);
  assert.equal(whole.posts.length, 0, 'the whole pipeline paused: no lane is judged');
});

test('the Settings page\'s wake time sizes the threshold; an unreadable page is paused, as the runners read it', () => {
  assert.deepEqual(laneSettings({ ok: true, text: SETTINGS.replace('wake.loop-build=1800', 'wake.loop-build=14400') }, 'loop-build'),
    { intervalMs: 14400_000, intervalFrom: 'the Settings page', paused: false, pausedWhy: null });
  const down = laneSettings({ ok: false, why: 'down' }, 'relay');
  assert.equal(down.intervalMs, 600_000);
  assert.equal(down.intervalFrom, 'the default');
  assert.equal(down.paused, true, 'pause_check.sh fails safe on an unreadable page, so the heartbeat does too');
  assert.match(down.pausedWhy, /could not read the pipeline settings.*Reason: down/);
  // A page that lacks a lane's switch is paused to the runner too.
  assert.equal(laneSettings({ ok: true, text: SETTINGS.replace('paused.loop-review=off\n', '') }, 'loop-review').paused, true);
  // Four-hourly wakes: five hours of quiet is normal for that lane.
  const s = scratch({ ages: { 'loop-build': 5 }, settings: { ok: true, text: SETTINGS.replace('wake.loop-build=1800', 'wake.loop-build=14400') } });
  assert.equal(s.run(), 0);
  assert.equal(s.posts.length, 0);
  // Settings unreadable: every runner holds off (it fails safe), so no lane is called quiet.
  const u = scratch({ ages: { 'loop-build': 5 }, settings: { ok: false, why: 'down' } });
  assert.equal(u.run(), 0);
  assert.equal(u.posts.length, 0);
  assert.match(u.lines.find((l) => l.startsWith('loop-build')), /paused \(could not read the pipeline settings/);
});

test('a lane paused for a day, then unpaused, is not called quiet when the relay wakes before the lane does', () => {
  // Its last pass was 25 hours ago; while paused, its runner wrote a dated
  // PAUSED line on every wake (scripts/loop_runner.sh), the newest 20 minutes ago.
  const s = scratch();
  const log = passAt('loop-build', NOW - 25 * HOUR)
    + `[loop-runner] 11:40:00 paused by Dane — not starting /loop-build\n===== ${stamp(NOW - 50 * 60_000)} PAUSED /loop-build =====\n`
    + `===== ${stamp(NOW - 20 * 60_000)} PAUSED /loop-build =====\n`;
  writeFileSync(join(s.logDir, 'example-loop-build.log'), log);
  assert.equal(s.run(), 0);
  assert.equal(s.posts.length, 0, 'no false alarm after a pause');
  assert.match(s.lines.find((l) => l.startsWith('loop-build')), /running$/);
});

test('a stamp that cannot be removed is a failure, said by name, never a success line', () => {
  const s = scratch({ ages: { 'loop-review': 4 }, clear: () => { const e = new Error('EACCES: permission denied'); e.code = 'EACCES'; throw e; } });
  s.run();
  writeFileSync(join(s.logDir, 'example-loop-review.log'), passAt('loop-review', NOW + 10 * 60_000));
  assert.equal(s.run({ now: NOW + 20 * 60_000 }), 1);
  assert.match(s.problems.join('\n'), /loop-review runs again and the bus was told, but forgetting its quiet report FAILED \(EACCES\)/);
  assert.doesNotMatch(s.lines.join('\n'), /runs again: said so on the bus/);

  // clearStamp: a stamp already gone is fine; any other error is thrown.
  const dir = mkdtempSync(join(tmpdir(), 'heartbeat-clear-'));
  assert.doesNotThrow(() => clearStamp(join(dir, 'gone')));
  assert.throws(() => clearStamp(dir), (e) => e.code !== 'ENOENT');
});

test('a lane log is read from its end, and whole only when the end holds no dated line for the lane', () => {
  const dir = mkdtempSync(join(tmpdir(), 'heartbeat-tail-'));
  const file = join(dir, 'lane.log');
  const old = passAt('loop-build', NOW - 30 * HOUR);
  const recent = passAt('loop-build', NOW - HOUR);
  writeFileSync(file, old + 'x'.repeat(2000) + '\n' + recent);
  const tail = readLaneLog(file, 'loop-build', { tailBytes: 400 });
  assert.equal(tail.readable, true);
  assert.ok(!tail.text.includes('x'.repeat(500)) && tail.text.includes(recent.trim().split('\n')[0]), 'only the end was read');
  // A long pass: its START is further back than the tail reaches.
  writeFileSync(file, `===== ${stamp(NOW - HOUR)} START /loop-build x =====\n` + 'y'.repeat(2000) + '\n');
  const whole = readLaneLog(file, 'loop-build', { tailBytes: 400 });
  assert.match(whole.text, /START \/loop-build/, 'no dated line in the tail, so the whole log was read');
  assert.deepEqual(readLaneLog(join(dir, 'none.log'), 'loop-build'), { readable: true, text: '' });
});

test('a log the nightly trim just emptied is read after its earlier copy: a pass started before the trim is still running (SP-458)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'heartbeat-trim-'));
  const file = join(dir, 'lane.log');
  writeFileSync(file, '');
  writeFileSync(`${file}.1.gz`, gzipSync(`===== ${stamp(NOW - HOUR)} START /loop-build (model: default) =====\nworking\n`));
  const read = readLaneLog(file, 'loop-build');
  assert.equal(read.readable, true);
  const b = hbLib.lastBeatFromLog(read.text, 'loop-build', { now: NOW, passLimitMs: 2 * HOUR });
  assert.equal(b.found, true);
  assert.equal(b.running, true, 'the START in the copy, with no END after it, is a pass under way');
  // The lane writes again after the trim: the copy comes first, the log after it.
  writeFileSync(file, `===== ${stamp(NOW - HOUR / 2)} END /loop-build (exit 0) =====\n`);
  const later = readLaneLog(file, 'loop-build');
  assert.equal(hbLib.lastBeatFromLog(later.text, 'loop-build', { now: NOW }).running, false);
});

test('a log holding a line for the lane never opens the earlier copy (SP-458)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'heartbeat-trim-'));
  const file = join(dir, 'lane.log');
  const readEarlier = () => { throw new Error('the earlier copy was read'); };
  writeFileSync(file, passAt('loop-build', NOW - HOUR));
  assert.equal(readLaneLog(file, 'loop-build', { readEarlier }).readable, true, 'whole log');
  writeFileSync(file, passAt('loop-build', NOW - HOUR) + 'z'.repeat(2000) + '\n' + passAt('loop-build', NOW - HOUR / 2));
  assert.equal(readLaneLog(file, 'loop-build', { tailBytes: 400, readEarlier }).readable, true, 'tail');
});

test('no earlier copy reads as no pass found; a damaged one as unreadable; neither throws (SP-458)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'heartbeat-trim-'));
  const file = join(dir, 'lane.log');
  writeFileSync(file, 'no dated lines here\n');
  const none = readLaneLog(file, 'loop-build');
  assert.equal(none.readable, true);
  assert.equal(hbLib.lastBeatFromLog(none.text, 'loop-build').found, false);
  writeFileSync(`${file}.1.gz`, 'damaged');
  const bad = readLaneLog(file, 'loop-build');
  assert.equal(bad.readable, false);
  assert.match(bad.why, /damaged/);
  assert.equal(readLaneLog(join(dir, 'missing.log'), 'loop-build').readable, true, 'no log and no copy');
});

test('the pass limits are the runners\' own', () => {
  assert.equal(passLimitMs('loop-build', {}), 7200_000);
  assert.equal(passLimitMs('relay', {}), 480_000);
  assert.equal(passLimitMs('loop-review', { LOOP_PASS_LIMIT_SECONDS: '600' }), 600_000);
});

test('no list id, project name or label is written in the heartbeat\'s code: every one comes from the config', () => {
  const config = JSON.parse(readFileSync(join(REPO, 'spirality.project.json'), 'utf8'));
  const literals = ['projectSlug', 'launchdPrefix', 'busProject', 'githubRepo', 'dopplerProject', 'loopQueueListId', 'spaceId', 'workspaceId', 'trackerPrefix', 'trackerUrl']
    .map((k) => config[k])
    .filter((v) => typeof v === 'string' && v.length >= 3);
  assert.ok(literals.includes(config.projectSlug), 'the test reads the real config');
  for (const file of ['lib/heartbeat.js', 'lib/checkIn.js', 'scripts/heartbeat.mjs', 'scripts/lib/relay_heartbeat.sh']) {
    const code = readFileSync(join(REPO, file), 'utf8');
    for (const v of literals) {
      assert.ok(!code.includes(v), `${file} names ${JSON.stringify(v)} from spirality.project.json; it must come from the project config`);
    }
    assert.doesNotMatch(code, /~\/loop-logs|com\.(spirality|starcaster)\b/i, `${file} names a log folder or label of its own`);
  }
});

test('a lane the project config names in projectLanes gets the same paused/running answer as pause-check (SP-400)', () => {
  const { settingsPauseVerdict } = createRequire(import.meta.url)('../lib/pipelinePause.js');
  const opts = { projectLanes: ['loop-handoff'] };
  const asControls = (text) => text.split('\n').map((l) => ({ key: l.slice(0, l.indexOf('=')), value: l.slice(l.indexOf('=') + 1) }));
  for (const text of [SETTINGS, SETTINGS.replace('paused=off', 'paused=on')]) {
    const set = laneSettings({ ok: true, text }, 'loop-handoff', opts);
    const check = settingsPauseVerdict({ ok: true, controls: asControls(text), changes: [] }, 'loop-handoff', opts);
    assert.equal(set.paused, check.paused, text);
    assert.equal(set.pausedWhy, check.paused ? check.line : null);
  }
  assert.equal(laneSettings({ ok: true, text: SETTINGS }, 'loop-handoff', opts).paused, false, 'the whole pipeline is not paused: it runs');
  assert.equal(laneSettings({ ok: true, text: SETTINGS }, 'loop-handoff').paused, true, 'not named in projectLanes: still fails safe');
  assert.equal(laneSettings({ ok: false, why: 'down' }, 'loop-handoff', opts).paused, true, 'an unreadable page still pauses it');
});

// ---- Disk space (SP-447) ----

const GiB = 1024 ** 3;
const diskReading = (freeGb, totalGb = 228) => ({ ok: true, freeBytes: freeGb * GiB, totalBytes: totalGb * GiB, where: '/scratch/logs' });
const DISK_SETTINGS = { ok: true, text: `${SETTINGS}\ndisk.warn-gb=20\ndisk.alarm-gb=5` };

/** One disk check with a stand-in bus and record. */
function diskRun({ reading, own = true, check = true, busProject = 'example-bus', settings = DISK_SETTINGS, failPost = false, kept = { text: '' }, now = NOW, failWrite = false }) {
  const posts = [];
  const lines = [];
  const problems = [];
  const code = runDiskCheck({
    own, homeSlug: 'home-slug', check, busProject, reading, settings, host: 'example-host', now,
    post: (text) => { posts.push(text); return failPost ? { ok: false, why: 'tracker down' } : { ok: true }; },
    record: { read: () => kept.text, write: (text) => { if (failWrite) { const e = new Error('disk full'); e.code = 'ENOSPC'; throw e; } kept.text = text; } },
    out: (l) => lines.push(l),
    err: (l) => problems.push(l),
  });
  return { code, posts, lines, problems, kept };
}

test('disk: every run prints one disk: line with free, total and the warning limit in GB; read-only posts nothing', () => {
  const r = diskRun({ reading: diskReading(6.4), check: false });
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, ['disk: 6.4 GB free of 228 GB, warning below 20 GB, alarm below 5 GB: LOW']);
  assert.equal(r.posts.length, 0);
});

test('disk: below the warning limit --check posts one warning, and nothing again within 6 hours', () => {
  const kept = { text: '' };
  const first = diskRun({ reading: diskReading(6.4), kept });
  assert.equal(first.code, 0);
  assert.equal(first.posts.length, 1);
  assert.match(first.posts[0], /^\*\*Disk space is low on example-host: 6\.4 GB free of 228 GB\*\*/);
  assert.match(first.lines.at(-1), /low: posted the warning on the bus/);
  const again = diskRun({ reading: diskReading(6.3), kept, now: NOW + 2 * HOUR });
  assert.equal(again.posts.length, 0);
  assert.match(again.lines.at(-1), /disk space is low; already said/);
});

test('disk: below the alarm limit the post starts ALARM:, and space coming back gets one closing line', () => {
  const kept = { text: '' };
  const alarm = diskRun({ reading: diskReading(3), kept });
  assert.match(alarm.posts[0], /^ALARM: the disk on example-host is nearly full/);
  const back = diskRun({ reading: diskReading(40), kept, now: NOW + HOUR });
  assert.equal(back.posts.length, 1);
  assert.match(back.posts[0], /back above the warning limit/);
  assert.equal(diskRun({ reading: diskReading(40), kept, now: NOW + 2 * HOUR }).posts.length, 0, 'said once');
});

test('disk: a disk still filling is said again once free space halves, and under 1 GB as about to stop (SP-475)', () => {
  const kept = { text: '' };
  const first = diskRun({ reading: diskReading(4.2), kept });
  assert.equal(first.posts.length, 1);
  assert.equal(JSON.parse(kept.text).criticalFreeBytes, 4.2 * GiB, 'the free space at the ALARM is kept');
  const held = diskRun({ reading: diskReading(3.3), kept, now: NOW + HOUR });
  assert.equal(held.posts.length, 0);
  assert.match(held.lines.at(-1), /below the alarm limit; already said at .*; not again until 6 hours after that, or below 2\.1 GB\.$/);
  const again = diskRun({ reading: diskReading(1.4), kept, now: NOW + 2 * HOUR });
  assert.equal(again.posts.length, 1);
  assert.match(again.posts[0], /^ALARM: the disk on example-host is nearly full: 1\.4 GB/);
  const stop = diskRun({ reading: diskReading(0.3), kept, now: NOW + 2 * HOUR + 60000 });
  assert.equal(stop.posts.length, 1);
  assert.match(stop.posts[0], /^ALARM: the disk on example-host is about to fill: 0\.3 GB/);
  assert.match(stop.lines[0], /: ALARM, about to stop$/);
  assert.match(stop.lines.at(-1), /under 1 GB: posted the about-to-stop ALARM on the bus/);
  const quiet = diskRun({ reading: diskReading(0.2), kept, now: NOW + 3 * HOUR });
  assert.equal(quiet.posts.length, 0);
  assert.match(quiet.lines.at(-1), /disk space is under 1 GB; already said/);
});

test('disk: a failed read says "cannot tell", posts nothing and never fails the run', () => {
  const r = diskRun({ reading: { ok: false, why: 'reading free space on /x failed: EIO' } });
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, ['disk: cannot tell (reading free space on /x failed: EIO)']);
  assert.equal(r.posts.length, 0);
  const statfsFails = readDiskSpace('/no/such/folder/at/all', { statfs: () => { const e = new Error('nope'); e.code = 'EIO'; throw e; } });
  assert.equal(statfsFails.ok, false);
  assert.match(statfsFails.why, /^reading free space on \/ failed: EIO$/, 'a folder not made yet reads the nearest one that exists');
});

test('disk: a post that does not land is not recorded, so the next wake tries again; a Settings read that failed uses the defaults and says so', () => {
  const kept = { text: '' };
  const failed = diskRun({ reading: diskReading(6.4), kept, failPost: true, settings: { ok: false, why: 'the settings read exited 1' } });
  assert.equal(failed.code, 1);
  assert.match(failed.problems[0], /bus post FAILED \(tracker down\)\. Not marked as said/);
  assert.equal(kept.text, '');
  assert.match(failed.lines[0], /warning below 20 GB, alarm below 5 GB: LOW \(limits are the defaults: the Settings page could not be read/);
  assert.equal(diskRun({ reading: diskReading(6.4), kept }).posts.length, 1);
  const unkept = diskRun({ reading: diskReading(3), failWrite: true });
  assert.equal(unkept.code, 1);
  assert.match(unkept.problems[0], /keeping its record FAILED \(ENOSPC\)/);
});

test('disk: one machine, one warning: a project that is not the tracker\'s home prints one line and posts nothing', () => {
  const r = diskRun({ reading: diskReading(1), own: false });
  assert.deepEqual(r.lines, ["disk: watched by home-slug's relay, not this project's (one machine, one warning)"]);
  assert.equal(r.posts.length, 0);
  const unsure = diskRun({ reading: diskReading(1), own: { problem: 'no config' } });
  assert.match(unsure.lines[0], /^disk: not checked \(cannot tell which project is the tracker's home: no config\)/);
  assert.deepEqual(homeProjectOf({ projectSlug: 'a' }, { load: () => ({ projectSlug: 'a' }) }), { own: true, homeSlug: 'a' });
  assert.deepEqual(homeProjectOf({ projectSlug: 'b' }, { load: () => ({ projectSlug: 'a' }) }), { own: false, homeSlug: 'a' });
  assert.deepEqual(homeProjectOf({ projectSlug: 'b' }, { load: () => { throw new Error('bad'); } }), { own: { problem: 'bad' }, homeSlug: null });
});

test('disk: with no bus nothing is posted, the line is still printed', () => {
  const r = diskRun({ reading: diskReading(1), busProject: null });
  assert.equal(r.code, 0);
  assert.equal(r.posts.length, 0);
  assert.match(r.lines[0], /: ALARM$/);
});

test('disk: the real free-space read gives sensible numbers for this machine', () => {
  const r = readDiskSpace(REPO);
  assert.equal(r.ok, true, r.why);
  assert.ok(r.totalBytes > 0 && r.freeBytes >= 0 && r.freeBytes <= r.totalBytes);
});

// ── The outside check-in (SP-450) ───────────────────────────────────────────

/** A stand-in address: never a real one, and the tests check it is never printed. */
const ADDRESS = 'https://checkin.example.test/ping/0f1e2d3c-secret-part';

function checkInRun({ own = true, homeSlug = 'example', check = true, settings = { ok: true, text: SETTINGS }, ping = () => ({ ok: true }) } = {}) {
  const lines = [];
  const keys = [];
  const result = runCheckIn({ own, homeSlug, check, settings, key: 'CHECKIN_URL', ping: (key) => { keys.push(key); return ping(key); }, out: (l) => lines.push(l) });
  return { lines, keys, result };
}

test('check-in: with the key set and the tracker answering, one --check run pings exactly once and says so', () => {
  const { lines, keys } = checkInRun();
  assert.deepEqual(keys, ['CHECKIN_URL']);
  assert.deepEqual(lines, ['check-in: pinged']);
});

test('check-in: a Settings read that failed sends nothing and says why', () => {
  const { lines, keys } = checkInRun({ settings: { ok: false, why: 'the settings read exited 1' } });
  assert.deepEqual(keys, []);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^check-in: not sent \(the tracker did not answer this wake: the settings read exited 1\)/);
});

test('check-in: no key in Doppler says "not set up", naming the key; a failed or timed-out ping says FAILED', () => {
  assert.deepEqual(checkInRun({ ping: () => ({ missing: true }) }).lines, ['check-in: not set up (no CHECKIN_URL in Doppler)']);
  assert.deepEqual(checkInRun({ ping: () => ({ ok: false, why: 'no answer within 10 seconds' }) }).lines, ['check-in: FAILED (no answer within 10 seconds)']);
  const thrown = checkInRun({ ping: () => { const e = new Error(`boom ${ADDRESS}`); e.code = 'EBOOM'; throw e; } }).lines;
  assert.deepEqual(thrown, ['check-in: FAILED (the ping could not run: EBOOM)']);
});

test('check-in: a project that is not the tracker\'s home, or a read-only run, sends nothing and says so in one line', () => {
  const other = checkInRun({ own: false, homeSlug: 'home-project' });
  assert.deepEqual(other.keys, []);
  assert.deepEqual(other.lines, ["check-in: sent by home-project's relay, not this project's (one machine, one check-in)"]);
  const unsure = checkInRun({ own: { problem: 'no config' } });
  assert.deepEqual(unsure.keys, []);
  assert.match(unsure.lines[0], /^check-in: not sent \(cannot tell which project is the tracker's home: no config\)/);
  const readOnly = checkInRun({ check: false });
  assert.deepEqual(readOnly.keys, []);
  assert.deepEqual(readOnly.lines, ['check-in: not sent (only a --check run pings)']);
});

test('check-in: the ping GETs the address once with a time limit; failures name a status or code, never the address', async () => {
  const calls = [];
  const fetchOk = async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 200 }; };
  assert.deepEqual(await pingCheckIn({ key: 'CHECKIN_URL', env: { CHECKIN_URL: ADDRESS }, fetch: fetchOk }), { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, ADDRESS);
  assert.equal(calls[0].opts.method, 'GET');
  assert.ok(calls[0].opts.signal, 'a time limit is set');

  assert.deepEqual(await pingCheckIn({ key: 'CHECKIN_URL', env: {}, fetch: fetchOk }), { missing: true });
  assert.deepEqual(await pingCheckIn({ key: 'CHECKIN_URL', env: { CHECKIN_URL: '  ' }, fetch: fetchOk }), { missing: true });
  assert.equal(calls.length, 1, 'no address, no request');

  const answers = [
    await pingCheckIn({ key: 'CHECKIN_URL', env: { CHECKIN_URL: ADDRESS }, fetch: async () => ({ ok: false, status: 404 }) }),
    await pingCheckIn({ key: 'CHECKIN_URL', env: { CHECKIN_URL: ADDRESS }, fetch: async () => { const e = new TypeError(`fetch failed for ${ADDRESS}`); e.cause = { code: 'ENOTFOUND', message: `getaddrinfo ENOTFOUND ${ADDRESS}` }; throw e; } }),
    await pingCheckIn({ key: 'CHECKIN_URL', env: { CHECKIN_URL: ADDRESS }, fetch: async () => { const e = new Error(`timed out ${ADDRESS}`); e.name = 'TimeoutError'; throw e; } }),
    await pingCheckIn({ key: 'CHECKIN_URL', env: { CHECKIN_URL: ADDRESS.replace('https:', 'http:') }, fetch: fetchOk }),
  ];
  assert.deepEqual(answers.map((a) => a.why), [
    'the service answered HTTP 404',
    'the request failed: ENOTFOUND',
    'no answer within 10 seconds',
    'the address in Doppler is not an https:// address',
  ]);
  for (const a of answers) {
    assert.equal(a.ok, false);
    assert.ok(!a.why.includes('checkin.example.test'), `the reason never holds the address: ${a.why}`);
  }
  assert.equal(calls.length, 1, 'an http:// address is never requested');
});

test('check-in: the --ping-check-in command exits 4 with no address and 1 naming why, never printing the address', () => {
  const run = (env) => spawnSync(process.execPath, [join(HERE, 'heartbeat.mjs'), '--ping-check-in', 'CHECKIN_URL'], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env }, timeout: 20_000 });
  const none = run({});
  assert.equal(none.status, 4, none.stderr);
  assert.equal(none.stdout, '');
  const plain = run({ CHECKIN_URL: ADDRESS.replace('https:', 'http:') });
  assert.equal(plain.status, 1, plain.stderr);
  assert.equal(plain.stdout.trim(), `${PING_RESULT_PREFIX}the address in Doppler is not an https:// address`);
  assert.ok(!`${plain.stdout}${plain.stderr}`.includes('checkin.example.test'));
});

// --- the off-Mini copy (SP-453) -------------------------------------------------

/** A backup log line as tracker/backup.mjs writes it: the time (Date#toString), then the words. */
const backupLine = (ms, words) => `${new Date(ms).toString()} ${words}`;
const okNight = (ms) => [backupLine(ms - 20_000, 'backup OK: /b/tracker-x.db (9 ticket(s)); kept the newest 14, removed 0.'),
  backupLine(ms, 'off-Mini copy OK to example/repo: 4 launch agent(s) unchanged; database uploaded and read back.')].join('\n');

/** One off-Mini check with a stand-in log, bus and record. */
function offMiniRun({ text = '', readable = true, own = true, check = true, busProject = 'example-bus', failPost = false, failWrite = false, kept = { at: '' }, now = NOW }) {
  const posts = [];
  const lines = [];
  const errs = [];
  const code = runOffMiniCheck({
    own, homeSlug: 'home-project', check, busProject, logPath: '/scratch/logs/x-tracker-backup.log', now, host: 'example-host',
    read: () => (readable ? { readable: true, text } : { readable: false, why: 'ENOENT' }),
    post: (t) => { posts.push(t); return failPost ? { ok: false, why: 'stub outage' } : { ok: true }; },
    record: {
      read: () => kept.at,
      write: (iso) => { if (failWrite) { const e = new Error('disk full'); e.code = 'ENOSPC'; throw e; } kept.at = iso; },
      clear: () => { kept.at = ''; },
    },
    out: (l) => lines.push(l), err: (l) => errs.push(l),
  });
  return { code, posts, lines, errs, kept };
}

test('off-Mini: the backup job is named as the installer names it, and its log is a lane file', () => {
  const installer = readFileSync(join(REPO, 'scripts/install_loop_runner.sh'), 'utf8');
  assert.equal(installer.match(/^BACKUP=(\S+)$/m)?.[1], BACKUP_JOB);
  assert.equal(OFF_MINI_STALE_MS, 36 * HOUR);
});

test('off-Mini: reads the newest good copy, a newest failure after it, and a copy switched off', () => {
  const at = NOW - 6 * HOUR;
  assert.deepEqual(offMiniCopyState(okNight(at - 24 * HOUR) + '\n' + okNight(at)), { state: 'ok', at: Math.floor(at / 1000) * 1000, newestFailed: false });
  const failed = offMiniCopyState(`${okNight(at)}\n${backupLine(at + HOUR, 'off-Mini copy FAILED: upload: 401. Tonight\'s backup on the Mini is made and kept.')}`);
  assert.equal(failed.state, 'ok');
  assert.equal(failed.newestFailed, true);
  const noBackup = offMiniCopyState(`${okNight(at)}\n${backupLine(at + 24 * HOUR, 'backup FAILED: disk full No new backup was made; older ones are untouched.')}`);
  assert.equal(noBackup.newestFailed, true, 'a night whose backup failed before the off-Mini step is a failed night too');
  assert.equal(noBackup.at, Math.floor(at / 1000) * 1000);
  assert.deepEqual(offMiniCopyState(`${okNight(at)}\n${backupLine(at + HOUR, 'off-Mini copy skipped: TRACKER_OFF_MINI=off.')}`), { state: 'off', line: 'off-Mini copy skipped: TRACKER_OFF_MINI=off.' });
  assert.deepEqual(offMiniCopyState(backupLine(at, 'off-Mini copy FAILED: clone: no network.')), { state: 'none' });
  assert.deepEqual(offMiniCopyState(''), { state: 'none' });
  // The line the real job wrote on the Mini, read as it is.
  const real = offMiniCopyState('Mon Nov 30 2026 03:15:30 GMT-0700 (Mountain Standard Time) off-Mini copy OK to a/b: 48 launch agent(s) unchanged at 908bedd; database read back.');
  assert.equal(new Date(real.at).toISOString(), '2026-11-30T10:15:30.000Z');
});

test('off-Mini: every run prints one off-Mini: line with the good copy\'s Mountain time and age; read-only posts nothing', () => {
  const r = offMiniRun({ text: okNight(NOW - 6 * HOUR), check: false });
  assert.equal(r.code, 0);
  assert.equal(r.posts.length, 0);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0], /^off-Mini: last good copy \d+\/\d+\/\d{4}, \d+:\d\d [AP]M MT \(6h 0m ago\)$/);
});

test('off-Mini: older than 36 hours --check posts one warning, nothing again within 6 hours, and one closing line after a fresh copy', () => {
  const kept = { at: '' };
  const oldCopy = okNight(NOW - 40 * HOUR);
  const first = offMiniRun({ text: oldCopy, kept });
  assert.equal(first.code, 0);
  assert.match(first.lines[0], /STALE, more than 36h 0m old$/);
  assert.equal(first.posts.length, 1);
  assert.match(first.posts[0], /^\*\*The tracker's off-Mini copy is stale on example-host:\*\* the newest good copy is from .* MT, 40h 0m ago/);
  assert.match(first.posts[0], /\/scratch\/logs\/x-tracker-backup\.log/);
  assert.equal(kept.at, new Date(NOW).toISOString());

  const again = offMiniRun({ text: oldCopy, kept, now: NOW + 2 * HOUR });
  assert.equal(again.posts.length, 0, 'said once within 6 hours');
  assert.match(again.lines.at(-1), /still stale; already said/);
  assert.equal(offMiniRun({ text: oldCopy, kept, now: NOW + 7 * HOUR }).posts.length, 1, 'said again after 6 hours');

  const fresh = offMiniRun({ text: `${oldCopy}\n${okNight(NOW + 8 * HOUR)}`, kept, now: NOW + 9 * HOUR });
  assert.equal(fresh.posts.length, 1);
  assert.match(fresh.posts[0], /^\*\*The tracker's off-Mini copy is fresh again on example-host:\*\* a good copy landed at /);
  assert.equal(kept.at, '', 'the warning is forgotten');
  assert.equal(offMiniRun({ text: okNight(NOW + 8 * HOUR), kept, now: NOW + 10 * HOUR }).posts.length, 0, 'closed once');
});

test('off-Mini: a fresh copy with no standing warning posts nothing', () => {
  const r = offMiniRun({ text: okNight(NOW - 6 * HOUR) });
  assert.equal(r.posts.length, 0);
  assert.equal(r.code, 0);
});

test('off-Mini: a failed bus post is said in one line, not marked as said, and answers 1', () => {
  const kept = { at: '' };
  const r = offMiniRun({ text: okNight(NOW - 40 * HOUR), kept, failPost: true });
  assert.equal(r.code, 1);
  assert.equal(r.errs.length, 1);
  assert.match(r.errs[0], /bus post FAILED \(stub outage\)\. Not marked as said/);
  assert.equal(kept.at, '', 'the next wake tries again');
  const closing = offMiniRun({ text: okNight(NOW - HOUR), kept: { at: new Date(NOW - 10 * HOUR).toISOString() }, failPost: true });
  assert.equal(closing.code, 1);
  assert.match(closing.errs[0], /fresh again, but the bus post saying so FAILED/);
  assert.notEqual(closing.kept.at, '', 'the warning stands');
  const unkept = offMiniRun({ text: okNight(NOW - 40 * HOUR), failWrite: true });
  assert.equal(unkept.code, 1);
  assert.match(unkept.errs[0], /marking it as said FAILED \(ENOSPC\)/);
});

test('off-Mini: an unreadable log or one with no good copy is "cannot tell", a skip is "switched off", and none of them posts', () => {
  const gone = offMiniRun({ readable: false, kept: { at: new Date(NOW - 10 * HOUR).toISOString() } });
  assert.deepEqual(gone.lines, ['off-Mini: cannot tell (the backup log /scratch/logs/x-tracker-backup.log could not be read: ENOENT)']);
  assert.equal(gone.posts.length, 0);
  const none = offMiniRun({ text: backupLine(NOW - HOUR, 'off-Mini copy FAILED: clone: no network.') });
  assert.match(none.lines[0], /^off-Mini: cannot tell \(no "off-Mini copy OK" line in /);
  assert.equal(none.posts.length, 0);
  const off = offMiniRun({ text: `${okNight(NOW - 50 * HOUR)}\n${backupLine(NOW - HOUR, 'off-Mini copy skipped: TRACKER_OFF_MINI=off.')}` });
  assert.deepEqual(off.lines, ['off-Mini: switched off (off-Mini copy skipped: TRACKER_OFF_MINI=off.)']);
  assert.equal(off.posts.length, 0);
});

test('off-Mini: only the tracker\'s home project watches the copy (one machine, one warning)', () => {
  const other = offMiniRun({ text: okNight(NOW - 40 * HOUR), own: false });
  assert.deepEqual(other.lines, ['off-Mini: watched by home-project\'s relay, not this project\'s (one machine, one warning)']);
  assert.equal(other.posts.length, 0);
  const unsure = offMiniRun({ text: okNight(NOW - 40 * HOUR), own: { problem: 'no config' } });
  assert.match(unsure.lines[0], /^off-Mini: not checked/);
  assert.equal(offMiniRun({ text: okNight(NOW - 40 * HOUR), busProject: null }).posts.length, 0, 'no bus: nothing posted');
});

// --- panic restarts (SP-512) ------------------------------------------------------

const PANIC_NAME = 'panic-full-2026-12-06-073743.0002.panic';
const panicText = (reason) => `${JSON.stringify({ timestamp: '2026-12-06 07:37:43.00 -0700' })}\n${JSON.stringify({ panicString: `panic(cpu 0 caller 0x1): ${reason}\nDebugger message: panic` })}\n`;

/** One panic check with a stand-in folder, bus and record. */
function panicRun({ files = {}, readable = true, own = true, check = true, busProject = 'example-bus', failPost = false, kept = { name: '' }, now = new Date(2026, 11, 6, 12, 0, 0).getTime() }) {
  const posts = [];
  const lines = [];
  const errs = [];
  const code = runPanicCheck({
    own, homeSlug: 'home-project', check, busProject, now, host: 'example-host',
    list: () => (readable ? { readable: true, names: Object.keys(files) } : { readable: false, why: 'reading the folder failed: EPERM' }),
    readFile: (name) => files[name],
    post: (t) => { posts.push(t); return failPost ? { ok: false, why: 'stub outage' } : { ok: true }; },
    record: { read: () => kept.name, write: (n) => { kept.name = n; } },
    out: (l) => lines.push(l), err: (l) => errs.push(l),
  });
  return { code, posts, lines, errs, kept };
}

test('panic: one new report --check posts exactly one ALARM with its time and reason; a second run posts nothing', () => {
  const kept = { name: '' };
  const files = { [PANIC_NAME]: panicText('watchdog timeout: no checkins from watchdogd in 91 seconds') };
  const first = panicRun({ files, kept });
  assert.equal(first.code, 0);
  assert.equal(first.posts.length, 1);
  assert.match(first.posts[0], /^ALARM: the Mini restarted after a crash at 12\/6\/2026, 7:37 AM MT: watchdog timeout: no checkins from watchdogd in 91 seconds \(example-host\)$/);
  assert.equal(kept.name, PANIC_NAME);
  assert.match(first.lines[0], /^panic: newest .* \(watchdog timeout/);
  const second = panicRun({ files, kept });
  assert.equal(second.code, 0);
  assert.equal(second.posts.length, 0);
});

test('panic: a report older than 7 days with no stamp is not posted, and is remembered so it never surfaces later', () => {
  const kept = { name: '' };
  const r = panicRun({ files: { 'panic-full-2026-11-20-100000.0002.panic': panicText('old') }, kept });
  assert.equal(r.posts.length, 0);
  assert.equal(kept.name, 'panic-full-2026-11-20-100000.0002.panic');
});

test('panic: a plain run prints one panic: line and posts nothing, none included', () => {
  const r = panicRun({ files: { [PANIC_NAME]: panicText('x') }, check: false });
  assert.equal(r.posts.length, 0);
  assert.equal(r.lines.length, 1);
  assert.equal(r.kept.name, '');
  assert.deepEqual(panicRun({ files: {}, check: false }).lines, ['panic: none']);
});

test('panic: an unreadable folder says cannot tell, posts nothing and does not fail the run', () => {
  const r = panicRun({ readable: false });
  assert.equal(r.code, 0);
  assert.equal(r.posts.length, 0);
  assert.deepEqual(r.lines, ['panic: cannot tell (reading the folder failed: EPERM)']);
});

test('panic: only the tracker\'s home project checks; another says so, and an unreadable report is still told by name', () => {
  const other = panicRun({ own: false, files: { [PANIC_NAME]: panicText('x') } });
  assert.equal(other.posts.length, 0);
  assert.match(other.lines[0], /^panic: watched by home-project's relay/);
  const blind = panicRun({ own: { problem: 'no config' } });
  assert.match(blind.lines[0], /^panic: not checked/);
  const bad = panicRun({ files: { [PANIC_NAME]: undefined } });
  assert.equal(bad.posts.length, 1);
  assert.match(bad.posts[0], /^ALARM: the Mini restarted after a crash at .*: the report gives no reason/);
});

test('panic: a failed post is said, exits 1 and is not marked as told, so the next wake tries again', () => {
  const kept = { name: '' };
  const r = panicRun({ files: { [PANIC_NAME]: panicText('x') }, failPost: true, kept });
  assert.equal(r.code, 1);
  assert.equal(kept.name, '');
  assert.match(r.errs[0], /FAILED \(stub outage\)/);
});

test('panic: the folder is the one macOS writes', () => {
  assert.equal(PANIC_FOLDER, '/Library/Logs/DiagnosticReports');
});

// --- jobs after a restart (SP-513) ------------------------------------------------

const BOOT_MS = 1796572640 * 1000;
const bootPrint = ({ state = 'running', exit = '(never exited)', props = 'keepalive | runatload' } = {}) =>
  `gui/501/x = {\n\tstate = ${state}\n\tproperties = ${props}\n\tlast exit code = ${exit}\n}\n`;

/** A stand-in launchctl: one print per label, 113 for a label not in `prints`. */
function standIn({ prints = {}, plists = {}, colima = null }) {
  return inspectJobs({
    labels: Object.keys({ ...prints, ...plists }),
    print: (label) => {
      if (!(label in prints)) return { status: 113, stdout: '' };
      if (prints[label] instanceof Error) throw prints[label];
      return prints[label];
    },
    plist: (label) => {
      const p = label in plists ? plists[label] : null;
      return typeof p === 'string' ? { text: p } : p;
    },
    colima,
  });
}
const up = { status: 0, stdout: bootPrint() };
const downJob = { status: 0, stdout: bootPrint({ state: 'not running', exit: '1' }) };

function bootRun({ results, boot = { ok: true, ms: BOOT_MS }, own = true, check = true, busProject = 'example-bus', failPost = false, kept = { text: '' }, now = BOOT_MS + 120_000, readable = true }) {
  const posts = [];
  const lines = [];
  const errs = [];
  const code = runBootCheck({
    own, homeSlug: 'home-project', check, busProject, now,
    boot: () => boot,
    inspect: () => (readable ? { readable: true, results } : { readable: false, why: 'reading the folder failed: EPERM' }),
    post: (t) => { posts.push(t); return failPost ? { ok: false, why: 'stub outage' } : { ok: true }; },
    record: { read: () => kept.text, write: (t) => { kept.text = t; } },
    out: (l) => lines.push(l), err: (l) => errs.push(l),
  });
  return { code, posts, lines, errs, kept };
}

test('boot: a stopped RunAtLoad job with last exit 1 after a new boot posts one ALARM naming it; the same boot posts nothing more', () => {
  const results = standIn({ prints: { 'com.example.up': up, 'com.example.down': downJob } });
  const kept = { text: '' };
  const first = bootRun({ results, kept });
  assert.equal(first.code, 0);
  assert.equal(first.posts.length, 1);
  assert.match(first.posts[0], /^ALARM: after the Mini restarted at .* MT, these jobs did not come back: com\.example\.down \(last exit 1\)$/);
  assert.match(first.lines[0], /^after restart: the Mini booted .*; not back: com\.example\.down \(last exit 1\)$/);
  const second = bootRun({ results, kept });
  assert.equal(second.posts.length, 0);
  assert.deepEqual(second.lines, []);
});

test('boot: 15 minutes in, a job still down is not said twice, and one that came back gets one closing line', () => {
  const down = standIn({ prints: { 'com.example.down': downJob } });
  const kept = { text: '' };
  bootRun({ results: down, kept });
  assert.equal(bootRun({ results: down, kept, now: BOOT_MS + 16 * 60_000 }).posts.length, 0);
  const kept2 = { text: '' };
  bootRun({ results: down, kept: kept2 });
  const healed = standIn({ prints: { 'com.example.down': up } });
  const back = bootRun({ results: healed, kept: kept2, now: BOOT_MS + 16 * 60_000 });
  assert.equal(back.posts.length, 1);
  assert.match(back.posts[0], /every job named earlier is back: com\.example\.down$/);
  assert.equal(bootRun({ results: healed, kept: kept2, now: BOOT_MS + 17 * 60_000 }).posts.length, 0);
});

test('boot: a failing colima status is named in the alarm with its first line', () => {
  const results = standIn({ prints: { 'com.example.colima': { status: 0, stdout: bootPrint({ state: 'not running', exit: '0' }) } }, colima: () => ({ ok: false, why: 'FATA[0000] connection refused' }) });
  const r = bootRun({ results });
  assert.equal(r.posts.length, 1);
  assert.match(r.posts[0], /did not come back: colima \(colima status failed: FATA\[0000\] connection refused\)$/);
});

test('boot: a job that cannot be read is cannot tell, never fine', () => {
  const results = standIn({ prints: { 'com.example.odd': { status: 0, stdout: 'something else entirely' }, 'com.example.broke': { status: 5, stdout: '' } } });
  const r = bootRun({ results });
  assert.equal(r.posts.length, 1);
  assert.match(r.posts[0], /com\.example\.odd \(cannot tell: no "state" line in launchctl print\), com\.example\.broke \(cannot tell: launchctl print exited 5\)$/);
  const broke = standIn({ prints: { 'com.example.x': Object.assign(new Error('spawn'), { code: 'ETIMEDOUT' }) } });
  assert.match(broke[0].detail, /ETIMEDOUT/);
});

test('boot: a job not loaded is not back only when its plist runs at load', () => {
  const results = standIn({ plists: { 'com.example.boot': '<key>RunAtLoad</key><true/>', 'com.example.timer': '<key>StartInterval</key>', 'com.example.lost': null } });
  assert.deepEqual(results.map((x) => [x.label, x.verdict]), [['com.example.boot', 'not-back'], ['com.example.lost', 'cannot-tell']]);
});

/** A launch file as `plutil -convert xml1 -o -` prints it. */
const launchXml = (more = '') => `<plist version="1.0">\n<dict>\n\t<key>Label</key>\n\t<string>x</string>\n${more}</dict>\n</plist>\n`;
const AT_LOAD = '\t<key>RunAtLoad</key>\n\t<true/>\n';

/** readLaunchFile over a stand-in plutil, keeping the arguments each call was given. */
function launchFile({ lint = { status: 0, stdout: 'f.plist: OK\n' }, xml = { status: 0, stdout: launchXml(AT_LOAD) }, unreadable = false } = {}) {
  const calls = [];
  const answer = readLaunchFile('f.plist', {
    read: () => { if (unreadable) throw new Error('EACCES'); },
    run: (cmd, args) => { calls.push([cmd, ...args]); return args[0] === '-lint' ? lint : xml; },
  });
  return { answer, calls };
}
const judged = (file) => standIn({ plists: { 'com.example.job': file } });

test('boot: a job not loaded with a damaged launch file is named, and the line never says all jobs back', () => {
  const { answer } = launchFile({ lint: { status: 1, stdout: 'f.plist: Unexpected character { at line 1\nmore\n' } });
  const results = judged(answer);
  assert.deepEqual(results, [{ label: 'com.example.job', verdict: 'not-back', detail: 'not loaded, and its launch file is damaged: Unexpected character { at line 1' }]);
  const r = bootRun({ results });
  assert.equal(r.posts.length, 1);
  assert.match(r.posts[0], /did not come back: com\.example\.job \(not loaded, and its launch file is damaged: /);
  assert.doesNotMatch(r.lines[0], /all jobs back/);
});

test('boot: a launch file that is a valid property list but no launch file is damaged too', () => {
  for (const stdout of ['<plist version="1.0">\n<string>com.example.job</string>\n</plist>', '<plist version="1.0">\n<dict>\n\t<key>PATH</key>\n</dict>\n</plist>']) {
    assert.equal(judged(launchFile({ xml: { status: 0, stdout } }).answer)[0].verdict, 'not-back');
  }
});

test('boot: a binary launch file with RunAtLoad true is read through plutil and is not back; plutil never writes', () => {
  const { answer, calls } = launchFile();
  assert.deepEqual(judged(answer), [{ label: 'com.example.job', verdict: 'not-back', detail: 'not loaded' }]);
  assert.deepEqual(calls, [['plutil', '-lint', 'f.plist'], ['plutil', '-convert', 'xml1', '-o', '-', 'f.plist']]);
});

test('boot: a launch file plutil could not check is cannot tell', () => {
  const cases = [
    { lint: { status: null, error: { code: 'ENOENT' } } },
    { lint: { status: null, error: { code: 'ETIMEDOUT' } } },
    { lint: { status: null } },
    { xml: { status: null, error: { code: 'ETIMEDOUT' } } },
    { xml: { status: 1, stderr: 'no' } },
    { unreadable: true },
  ];
  for (const c of cases) assert.equal(judged(launchFile(c).answer)[0].verdict, 'cannot-tell', JSON.stringify(c));
});

test('boot: a scheduled job with a good launch file is still left out', () => {
  assert.deepEqual(judged(launchFile({ xml: { status: 0, stdout: launchXml() } }).answer), []);
});

test('boot: all back posts nothing; a plain run prints one line and writes nothing', () => {
  const r = bootRun({ results: standIn({ prints: { 'com.example.up': up } }) });
  assert.equal(r.posts.length, 0);
  assert.match(r.lines[0], /; all jobs back$/);
  const plain = bootRun({ results: standIn({ prints: { 'com.example.d': downJob } }), check: false });
  assert.equal(plain.posts.length, 0);
  assert.equal(plain.lines.length, 1);
  assert.equal(plain.kept.text, '');
});

test('boot: only the tracker\'s home project checks; an unreadable boot time or folder says cannot tell and posts nothing', () => {
  const results = standIn({ prints: { 'com.example.d': downJob } });
  const other = bootRun({ results, own: false });
  assert.deepEqual(other.lines, ['after restart: watched by home-project\'s relay, not this project\'s (one machine, one warning)']);
  assert.equal(other.posts.length, 0);
  assert.match(bootRun({ results, own: { problem: 'no config' } }).lines[0], /^after restart: not checked/);
  const noBoot = bootRun({ results, boot: { ok: false, why: 'sysctl kern.boottime exited 1' } });
  assert.deepEqual(noBoot.lines, ['after restart: cannot tell (sysctl kern.boottime exited 1)']);
  assert.equal(noBoot.posts.length, 0);
  const noList = bootRun({ results, readable: false });
  assert.match(noList.lines[0], /^after restart: cannot tell \(reading the folder failed/);
  assert.equal(noList.code, 0);
  assert.equal(bootRun({ results, busProject: null }).posts.length, 0, 'no bus: nothing posted');
});

test('boot: a failed post is reported, fails the run and is not marked as said', () => {
  const kept = { text: '' };
  const r = bootRun({ results: standIn({ prints: { 'com.example.d': downJob } }), failPost: true, kept });
  assert.equal(r.code, 1);
  assert.match(r.errs[0], /FAILED \(stub outage\)/);
  assert.equal(kept.text, '');
});

// ---- Memory (SP-525) ----

const memReading = (availablePct, swap = '1.2 GB') => ({ ok: true, availablePct, swap });
const MEMORY_SETTINGS = { ok: true, text: `${SETTINGS}\nmemory.warn-pct=20\nmemory.alarm-pct=10` };

/** One memory check with a stand-in bus and record. */
function memoryRun({ reading, own = true, check = true, busProject = 'example-bus', settings = MEMORY_SETTINGS, failPost = false, kept = { text: '' }, now = NOW, failWrite = false }) {
  const posts = [];
  const lines = [];
  const problems = [];
  const code = runMemoryCheck({
    own, homeSlug: 'home-slug', check, busProject, reading, settings, host: 'example-host', now,
    post: (text) => { posts.push(text); return failPost ? { ok: false, why: 'tracker down' } : { ok: true }; },
    record: { read: () => kept.text, write: (text) => { if (failWrite) { const e = new Error('disk full'); e.code = 'ENOSPC'; throw e; } kept.text = text; } },
    out: (l) => lines.push(l),
    err: (l) => problems.push(l),
  });
  return { code, posts, lines, problems, kept };
}

test('memory: every run prints one memory: line with the percent, both limits and swap; read-only posts nothing', () => {
  const r = memoryRun({ reading: memReading(34), check: false });
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, ['memory: 34% available (warning below 20%, alarm below 10%), swap 1.2 GB used: ok']);
  assert.equal(r.posts.length, 0);
});

test('memory: below the warning limit --check posts one warning, and nothing again within 6 hours', () => {
  const kept = { text: '' };
  const first = memoryRun({ reading: memReading(15), kept });
  assert.equal(first.code, 0);
  assert.equal(first.posts.length, 1);
  assert.match(first.posts[0], /^\*\*Memory is low on example-host: 15% available\*\*/);
  assert.match(first.lines.at(-1), /low: posted the warning on the bus/);
  const again = memoryRun({ reading: memReading(14), kept, now: NOW + 2 * HOUR });
  assert.equal(again.posts.length, 0);
  assert.match(again.lines.at(-1), /memory is low; already said/);
});

test('memory: below the alarm limit the post starts ALARM:, and recovery gets one closing line', () => {
  const kept = { text: '' };
  const alarm = memoryRun({ reading: memReading(4), kept });
  assert.match(alarm.posts[0], /^ALARM: the memory on example-host is nearly used up/);
  const back = memoryRun({ reading: memReading(40), kept, now: NOW + HOUR });
  assert.equal(back.posts.length, 1);
  assert.match(back.posts[0], /back above the warning limit/);
  assert.equal(memoryRun({ reading: memReading(40), kept, now: NOW + 2 * HOUR }).posts.length, 0, 'said once');
});

test('memory: a failed post is not marked as said, exits 1, and the next wake tries again', () => {
  const kept = { text: '' };
  const failed = memoryRun({ reading: memReading(15), kept, failPost: true });
  assert.equal(failed.code, 1);
  assert.match(failed.problems[0], /bus post FAILED \(tracker down\)/);
  assert.equal(kept.text, '', 'nothing recorded');
  assert.equal(memoryRun({ reading: memReading(15), kept, now: NOW + 600000 }).posts.length, 1);
});

test('memory: a record that cannot be kept says so and exits 1', () => {
  const r = memoryRun({ reading: memReading(15), failWrite: true });
  assert.equal(r.code, 1);
  assert.match(r.problems[0], /keeping its record FAILED \(ENOSPC\)/);
});

test('memory: a failed read prints "cannot tell", posts nothing and leaves the record as it was', () => {
  const kept = { text: JSON.stringify({ low: new Date(NOW).toISOString(), critical: null, open: true }) };
  const before = kept.text;
  const r = memoryRun({ reading: { ok: false, why: 'sysctl exited 1' }, kept, now: NOW + 7 * HOUR });
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, ['memory: cannot tell (sysctl exited 1)']);
  assert.equal(r.posts.length, 0);
  assert.equal(kept.text, before);
});

test('memory: another project prints one line naming the home project and posts nothing', () => {
  const r = memoryRun({ reading: memReading(4), own: false });
  assert.deepEqual(r.lines, ["memory: watched by home-slug's relay, not this project's (one machine, one warning)"]);
  assert.equal(r.posts.length, 0);
  const unsure = memoryRun({ reading: memReading(4), own: { problem: 'no config' } });
  assert.match(unsure.lines[0], /^memory: not checked/);
  assert.equal(unsure.posts.length, 0);
});

test('memory: with no bus project nothing is posted', () => {
  const r = memoryRun({ reading: memReading(4), busProject: null });
  assert.equal(r.posts.length, 0);
});

test('readMemory: reads the percent and swap with sysctl, and a failed sysctl is a failed read', () => {
  const ok = readMemory({ sysctl: (n) => (n === 'kern.memorystatus_level' ? '34\n' : 'total = 3072.00M  used = 1748.38M  free = 1323.62M  (encrypted)') });
  assert.deepEqual(ok, { ok: true, availablePct: 34, swap: '1748.38 MB' });
  const noSwap = readMemory({ sysctl: (n) => { if (n === 'vm.swapusage') throw new Error('x'); return '34'; } });
  assert.deepEqual(noSwap, { ok: true, availablePct: 34, swap: null });
  const bad = readMemory({ sysctl: () => { const e = new Error('nope'); e.code = 'ENOENT'; throw e; } });
  assert.equal(bad.ok, false);
  assert.match(bad.why, /ENOENT/);
});
