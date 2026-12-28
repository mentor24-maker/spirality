#!/usr/bin/env node
/**
 * heartbeat.mjs — is each of this project's lanes still running? (SP-266)
 *
 *   npm run heartbeat              one line per lane: its last pass, in Mountain
 *                                  time, and running / QUIET / paused / not
 *                                  installed / cannot tell. Posts nothing.
 *   npm run heartbeat -- --check   the same, then one alarm on the bus per lane
 *                                  that has gone quiet (at most once every 6
 *                                  hours per lane), and one closing line when a
 *                                  lane reported quiet runs again.
 *
 * scripts/run_relay.sh runs `--check` after the relay part of every pass.
 *
 * Disk space (SP-447): every run also prints one `disk:` line, the free space
 * on the volume holding the project's log folder, read with fs.statfs, against
 * the Settings page's two Disk Space limits (lib/diskSpace.js decides). With
 * --check it posts a warning below the warning limit and an `ALARM:` below the
 * alarm limit, each at most once every 6 hours, and one closing line once
 * space recovers. The ALARM is said again sooner whenever free space halves
 * since the last one, and once more under 1 GB, about to stop (SP-475). Every project's relay runs this on the same machine, so only
 * the tracker's home project (the one whose config sits in this checkout, as
 * the tracker itself decides it) watches the disk; the others print one line
 * saying so. A failed read is "cannot tell", never fine, and never fails the
 * relay pass.
 *
 * Memory (SP-525): the same again for the share of memory the system counts as
 * available (`sysctl -n kern.memorystatus_level`), against the Settings page's
 * two Memory limits (lib/memoryPressure.js decides): one `memory:` line every
 * run; with --check a warning below the warning limit, an `ALARM:` below the
 * alarm limit, each at most once every 6 hours, and one closing line once
 * memory recovers. Only the tracker's home project watches it. It only tells:
 * no job is stopped.
 *
 * Outside check-in (SP-450): every `--check` run of the tracker's home project
 * also pings an outside check-in service (a "dead-man's switch") that texts or
 * emails Dane when the pings stop, so a machine that lost power, network or
 * disk, or a stopped tracker, is heard about from outside instead of going
 * silent. It pings only when the Settings page read back this wake. The
 * address is a secret in Doppler under the key the project config names
 * (`checkInUrlKey`); this file re-runs itself under the Doppler wrapper with
 * `--ping-check-in <key>` to read it, and prints only `check-in: pinged`,
 * `not set up` or `FAILED (<why>)`, never the address. lib/checkIn.js decides.
 * A check-in that fails never changes the exit code.
 *
 * Off-Mini copy (SP-453): every run of the tracker's home project also prints
 * one `off-Mini:` line, the newest `off-Mini copy OK` line in the nightly
 * backup's log and its age (docs/OFF_MINI_BACKUP.md). With --check, a copy
 * older than a day and a half posts one warning, at most once every 6 hours,
 * and one closing line once a fresh copy lands. A log that cannot be read, or
 * holds no good copy, is "cannot tell"; a copy switched off is said and posts
 * nothing. A failed night is the backup job's own ALARM (scripts/run_backup.sh);
 * this catches the night that never ran at all.
 *
 * Panic restarts (SP-512): every run of the tracker's home project also prints
 * one `panic:` line, the newest kernel panic report in the system's
 * DiagnosticReports folder and its age (`none` when there is no report). With
 * --check, each report not yet told posts one `ALARM:` line on the bus (time in
 * Mountain, and the panic's one-line reason), once: a stamp beside the lane
 * logs holds the newest report told. With no stamp a report older than 7 days
 * is not told. A folder that cannot be read is `panic: cannot tell`, never
 * `none`, posts nothing and never fails the relay pass (lib/panicRestart.js).
 *
 * Jobs after a restart (SP-513): every run of the tracker's home project also
 * prints one `after restart:` line (when the Mini booted, and which LaunchAgent
 * jobs are not back). With --check, the first run of a boot and the first one
 * 15 minutes after it read every job in ~/Library/LaunchAgents and post one
 * `ALARM:` naming each RunAtLoad job that is not running and did not exit 0,
 * and `colima status` when it fails. Only tells; restarts nothing
 * (lib/bootRecovery.js).
 *
 * The decisions are lib/heartbeat.js (pure, moved from StarCaster's
 * lib/nodeHeartbeat.js). This file is the IO: it reads each lane's log in the
 * project's log folder, asks the Settings page (through the door's `settings`
 * command) for each lane's wake time and pause switches, and posts through the
 * door's `bus-post`. Every name comes from the project config: the lanes from
 * lib/onboardLanes.mjs LANES, the log folder and slug, the launchd prefix that
 * says whether a lane is installed, and the bus project (CLAUDE.md rule 2).
 *
 * Exit codes:
 *   0  done (every lane read; with --check, every post that was due landed)
 *   1  a post to the bus did not land (said by name; the next wake tries again)
 *   2  --check with no `busProject` in the project config: nowhere to post
 *   3  without --check: at least one lane is QUIET
 */
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync, realpathSync, openSync, readSync, fstatSync, closeSync, statfsSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectConfig, namedProjectFolder } from '../lib/projectConfig.mjs';
import { withAlarmBus } from '../lib/alarmBus.mjs';
import { LANES } from '../lib/onboardLanes.mjs';
import { readEarlierCopy } from '../lib/logTrim.mjs';
import { laneFile } from './lib/laneFiles.mjs';
import { intervalOf } from './lib/loopSchedule.mjs';
import { defaultRead as readSettingsFromDoor, wakeFrom } from './lib/wakeSetting.mjs';

const require = createRequire(import.meta.url);
const hb = require('../lib/heartbeat.js');
const ds = require('../lib/diskSpace.js');
const dh = require('../lib/diskHold.js');
const mem = require('../lib/memoryPressure.js');
const ci = require('../lib/checkIn.js');
const pr = require('../lib/panicRestart.js');
const br = require('../lib/bootRecovery.js');
const { mountainTime } = require('../lib/trackerBus.js');
const { settingsPauseVerdict } = require('../lib/pipelinePause.js');

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

/** How long a pass may run before its runner stops it, as the runners set it. */
export function passLimitMs(lane, env = process.env) {
  const raw = lane === 'relay' ? env.RELAY_PASS_LIMIT_SECONDS : env.LOOP_PASS_LIMIT_SECONDS;
  const n = /^[0-9]+$/.test(String(raw ?? '')) ? Number(raw) : (lane === 'relay' ? 480 : 7200);
  return n * 1000;
}

/**
 * The Settings page's answer for one lane, from the `settings` command's
 * `name=value` lines: `{ intervalMs, intervalFrom, paused, pausedWhy }`.
 *
 * `paused` is the runners' own verdict (lib/pipelinePause.js
 * settingsPauseVerdict, which scripts/pause_check.sh asks through the door),
 * so the heartbeat and the lane never disagree: a page that cannot be read,
 * or that lacks a lane's switch, is PAUSED to the runner (it fails safe), so
 * the lane is deliberately not starting and is never called quiet here. A
 * lane the project config names in `projectLanes` (pass them in) obeys the
 * whole-pipeline switch alone while it has no switch of its own, as the
 * runner's pause-check reads it. Bus
 * posts go through the same tracker, so an outage that hides the page could
 * not carry an alarm either. The interval falls back to the lane's default
 * (scripts/lib/loopSchedule.mjs), as the lanes themselves do.
 */
export function laneSettings(settings, lane, { projectLanes = [] } = {}) {
  const ok = Boolean(settings && settings.ok);
  const controls = ok
    ? String(settings.text).split('\n').map((l) => l.trim()).filter((l) => l.includes('='))
      .map((l) => ({ key: l.slice(0, l.indexOf('=')), value: l.slice(l.indexOf('=') + 1) }))
    : [];
  const verdict = settingsPauseVerdict(ok ? { ok: true, controls } : { ok: false, why: (settings && settings.why) || 'the Settings page could not be read' }, lane, { projectLanes });
  const pause = { paused: verdict.paused, pausedWhy: verdict.paused ? verdict.line : null };
  const { seconds } = ok ? wakeFrom(settings.text, lane) : {};
  return seconds
    ? { intervalMs: seconds * 1000, intervalFrom: 'the Settings page', ...pause }
    : { intervalMs: intervalOf(lane) * 1000, intervalFrom: 'the default', ...pause };
}

/** How much of the end of a lane log is read first: the newest dated line is near the end. */
export const LOG_TAIL_BYTES = 512 * 1024;

/**
 * A lane's log, the end of it first (SP-266 review): the heartbeat runs every
 * relay wake. When the tail holds no dated line for the lane (a long pass's
 * output pushed its START further back), the whole file is read, so a
 * running pass is never missed for being long.
 *
 * The nightly trim (SP-485, lib/logTrim.mjs) empties a log past its limit
 * and keeps what it held as `<log>.1.gz`. Only when the whole log holds no
 * dated line for the lane is that earlier copy read (SP-458), and the text
 * returned is the copy followed by the log, so a pass that started before
 * the trim still reads as running. A damaged copy reads as unreadable.
 */
export function readLaneLog(file, lane, { tailBytes = LOG_TAIL_BYTES, readEarlier = readEarlierCopy } = {}) {
  let text = '';
  let fd;
  try {
    if (existsSync(file)) {
      fd = openSync(file, 'r');
      const size = fstatSync(fd).size;
      if (size > tailBytes) {
        const buf = Buffer.alloc(tailBytes);
        const got = readSync(fd, buf, 0, tailBytes, size - tailBytes);
        const tail = buf.subarray(0, got).toString('utf8');
        // The first line of the tail may be cut part-way; drop it.
        const end = tail.slice(tail.indexOf('\n') + 1);
        if (hb.lastBeatFromLog(end, lane).found) return { readable: true, text: end };
      }
      text = readFileSync(file, 'utf8');
      if (hb.lastBeatFromLog(text, lane).found) return { readable: true, text };
    }
  } catch (e) {
    return { readable: false, why: e.code || e.message };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const earlier = readEarlier(file);
  if (!earlier.readable) return { readable: false, why: earlier.why };
  if (!earlier.text) return { readable: true, text };
  return { readable: true, text: text ? `${earlier.text.replace(/\n?$/, '\n')}${text}` : earlier.text };
}

/**
 * Forget a lane's "said quiet" stamp. Only "already gone" is fine: a stamp
 * that stays would repeat the "running again" post on every wake, so any
 * other error is thrown for the caller to report as a failure.
 */
export function clearStamp(file) {
  try { unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}

/** A stamp file's ISO time, or null (missing or empty). */
function readStamp(file) {
  try { return readFileSync(file, 'utf8').trim() || null; } catch { return null; }
}

/**
 * One heartbeat run. Every piece of IO is passed in, so the tests drive it
 * with a fixture log folder and a stand-in for the bus.
 *
 *   config     the project config (projectSlug, logDir, launchdPrefix, busProject)
 *   check      true for --check
 *   now        the clock, in milliseconds
 *   readLog    (lane) -> { readable, text, why }
 *   installed  (lane) -> boolean
 *   settings   { ok, text } | { ok: false, why }
 *   post       (text) -> { ok, why }
 *   stamps     { read(lane), write(lane, iso), clear(lane) }
 *   env        for the pass limits
 *   out, err   line printers
 */
export function runHeartbeat({ config, check = false, now = Date.now(), readLog, installed, settings, post, stamps, env = process.env, out = console.log, err = console.error }) {
  const project = config.projectSlug;
  const when = (iso) => mountainTime(Date.parse(iso));
  const rows = [];
  const emitters = {};
  const entries = [];
  for (const lane of LANES) {
    const set = laneSettings(settings, lane, { projectLanes: config.projectLanes ?? [] });
    if (!installed(lane)) { rows.push({ lane, word: 'not installed', note: `no launchd job ${config.launchdPrefix}.${lane}` }); continue; }
    if (set.paused) { rows.push({ lane, word: 'paused', note: `${set.pausedWhy}; a quiet log is expected` }); continue; }
    const log = readLog(lane);
    const beat = !log.readable
      ? { readable: false, found: false, why: log.why }
      : (() => {
        const b = hb.lastBeatFromLog(log.text, lane, { now, passLimitMs: passLimitMs(lane, env) });
        return b.found ? { readable: true, found: true, beat: b } : { readable: true, found: false };
      })();
    emitters[lane] = { intervalMs: set.intervalMs, beatMeans: 'liveness' };
    entries.push({ role: lane, beat, set });
    rows.push({ lane, entry: entries[entries.length - 1] });
  }
  const report = hb.recencyReport({ entries, now, emitters });
  const verdictOf = (lane) => report.quiet.find((q) => q.role === lane)
    || report.fresh.find((f) => f.role === lane)
    || report.unknown.find((u) => u.role === lane);

  const width = Math.max(...LANES.map((l) => l.length));
  for (const row of rows) {
    const name = row.lane.padEnd(width);
    if (!row.entry) { out(`${name}  ${row.word} (${row.note})`); continue; }
    const v = verdictOf(row.lane);
    const b = row.entry.beat.beat;
    const last = b ? `last pass ${when(b.lastLineAt)}` : 'no pass yet';
    if (report.quiet.includes(v)) {
      out(`${name}  ${last}  QUIET (${v.reason}; quiet after ${hb.durationText(v.thresholdMs)})`);
    } else if (report.fresh.includes(v)) {
      out(`${name}  ${last}  running${b.running ? ' (a pass is under way)' : ''}`);
    } else {
      out(`${name}  ${last}  cannot tell (${v.why})`);
    }
  }
  if (!config.busProject) out(`${project} has no busProject in its project config, so there is nowhere to post an alarm.`);

  if (!check) return report.quiet.length ? 3 : 0;
  if (!config.busProject) {
    err(`heartbeat --check: ${project} names no busProject in its project config, so it has nowhere to post. Nothing was posted.`);
    return 2;
  }

  let failed = 0;
  // Closing an alarm: only a lane that was reported quiet, and has written a
  // dated line since that report, gets one line saying it runs again.
  for (const f of report.fresh) {
    const since = stamps.read(f.role);
    if (!since) continue;
    const lineAt = entries.find((e) => e.role === f.role).beat.beat.lastLineAt;
    if (!(Date.parse(lineAt) > Date.parse(since)) && Number.isFinite(Date.parse(since))) continue;
    const said = post(hb.renderRecoveredPost({ role: f.role, project, quietSince: since, when }));
    if (said.ok) {
      try {
        stamps.clear(f.role);
        out(`heartbeat: ${f.role} was reported quiet at ${when(since)} and runs again: said so on the bus.`);
      } catch (e) {
        failed++;
        err(`heartbeat: ${f.role} runs again and the bus was told, but forgetting its quiet report FAILED (${e.code || e.message}), so the next wake will say it again.`);
      }
    } else {
      failed++;
      err(`heartbeat: ${f.role} runs again, but the bus post saying so FAILED (${said.why}); its quiet report stands and the next wake tries again.`);
    }
  }
  // One alarm per quiet lane, at most once every 6 hours per lane. The stamp
  // is written only after the post read back, so a post that did not land
  // never silences the alarm.
  for (const q of report.quiet) {
    if (!hb.dueAgain({ lastAt: stamps.read(q.role), now, everyMs: hb.REPOST_EVERY_MS })) {
      out(`heartbeat: ${q.role} is still quiet; already said on the bus at ${when(stamps.read(q.role))}, not again until ${Math.round(hb.REPOST_EVERY_MS / 3600000)} hours after that.`);
      continue;
    }
    const said = post(hb.renderStalePost({ quiet: [q], project, now, when }));
    if (said.ok) {
      out(`heartbeat: ${q.role} is quiet: posted the alarm to the bus.`);
      try {
        stamps.write(q.role, new Date(now).toISOString());
      } catch (e) {
        failed++;
        err(`heartbeat: the alarm about ${q.role} was posted, but marking it as said FAILED (${e.code || e.message}), so the next wake will post it again.`);
      }
    } else {
      failed++;
      err(`heartbeat: ${q.role} is quiet, and the bus post FAILED (${said.why}). Not marked as said, so the next wake tries again.`);
    }
  }
  return failed ? 1 : 0;
}

/**
 * Free space on the volume holding `folder` (the nearest folder that exists,
 * so a log folder not made yet still reads its disk): `{ ok, freeBytes,
 * totalBytes, where }`, or `{ ok: false, why }`. `statfs` is passed in for the
 * tests. Free is what an ordinary user may still write (bavail), as df shows.
 */
export function readDiskSpace(folder, { statfs = (p) => statfsSync(p) } = {}) {
  let at = folder;
  while (at && !existsSync(at) && dirname(at) !== at) at = dirname(at);
  try {
    const s = statfs(at);
    return { ok: true, freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize), where: at };
  } catch (e) {
    return { ok: false, why: `reading free space on ${at} failed: ${e.code || e.message}`, where: at };
  }
}

/**
 * The disk part of one heartbeat run (SP-447). Every piece of IO is passed
 * in, as for runHeartbeat:
 *
 *   own       true when this project is the tracker's home, false when not,
 *             or `{ problem }` when that could not be told
 *   homeSlug  the home project's slug, for the line saying who watches
 *   check     true for --check
 *   busProject  where posts go (from the project config); none: nothing posted
 *   reading   readDiskSpace's answer
 *   settings  the same `{ ok, text }` the lanes' part read
 *   host      the machine's name, for the post
 *   post      (text) -> { ok, why }
 *   record    { read() -> text, write(text) }
 *
 * Answers 0, or 1 when a post that was due, or keeping its record, failed.
 * A failed read is printed and posts nothing: it never fails the run.
 */
export function runDiskCheck({ own, homeSlug = null, check = false, busProject = null, reading, settings, host, post, record, now = Date.now(), out = console.log, err = console.error }) {
  if (own && own.problem) { out(`disk: not checked (cannot tell which project is the tracker's home: ${own.problem})`); return 0; }
  if (!own) { out(`disk: watched by ${homeSlug || 'the tracker\'s home project'}'s relay, not this project's (one machine, one warning)`); return 0; }
  const limits = ds.limitsFrom(settings);
  out(ds.diskLine(reading, limits));
  if (!check || !busProject) return 0;
  const level = ds.diskLevel(reading, limits);
  let kept;
  try { kept = ds.readRecord(record.read()); } catch { kept = ds.readRecord(''); }
  const plan = ds.planDiskPost({ level, record: kept, now, freeBytes: reading.freeBytes });
  const where = { low: 'low', critical: 'below the alarm limit', stopping: `under ${ds.STOPPING_BELOW_GB} GB` };
  if (!plan.post) {
    if (where[level]) out(`heartbeat: disk space is ${where[level]}; ${plan.why}.`);
    return 0;
  }
  const text = plan.post === 'recovered'
    ? ds.renderRecoveredPost({ reading, limits, host })
    : ds.renderLevelPost({ level: plan.post, reading, limits, host, where: reading.where || 'the log folder' });
  const said = post(text);
  if (!said.ok) {
    err(`heartbeat: disk space is ${plan.post === 'recovered' ? 'back above the warning limit' : level}, and the bus post FAILED (${said.why}). Not marked as said, so the next wake tries again.`);
    return 1;
  }
  const posted = { low: 'low: posted the warning', critical: 'below the alarm limit: posted the ALARM', stopping: `under ${ds.STOPPING_BELOW_GB} GB: posted the about-to-stop ALARM` };
  out(`heartbeat: disk space ${plan.post === 'recovered' ? 'is back above the warning limit: said so' : `is ${posted[plan.post]}`} on the bus.`);
  try {
    record.write(JSON.stringify(plan.next));
  } catch (e) {
    err(`heartbeat: the disk post landed, but keeping its record FAILED (${e.code || e.message}), so the next wake may say it again.`);
    return 1;
  }
  return 0;
}

/**
 * The disk hold's heartbeat part (SP-811; the hold itself is asked through
 * `pause-check`, lib/diskHold.js). Run only by the tracker's home project's
 * relay, after runDiskCheck. Three things, each its own try so one failing
 * never stops the others, and none of them changes the run's verdict beyond
 * a failed post:
 *
 *   clean-ups   below the clean-up limit, at most once an hour: remove the
 *               stamps that gate the relay's worktree and temporary-file
 *               clean-ups, so the next relay wake runs them now. They only
 *               do what they would do anyway; nothing new is deleted here.
 *   the text    free space under the stop-everything limit: one ALARM with
 *               the free space, the biggest users and what was cleaned, once
 *               per episode (until space is above the start-again limit).
 *   the day     one `disk today:` line a day: free space, what was cleared
 *               and what grew most since yesterday.
 *
 * An unreadable disk does none of it. IO is passed in: `reading`, `settings`,
 * `files` ({ read(name), write(name, text), remove(name), readLog(name) ->
 * { text, mtimeMs } | null, otherLogs() -> [{ name, kind, text, mtimeMs }] the other projects' own clean-up logs } on the lane files), `biggest()` -> { users: [{
 * name, bytes }] (the five biggest), all: { name: bytes } (every folder), complete } (measured at most once per run, here), `lanes()`
 * -> [{ lane, job, text }] the lanes' own logs, `post(text)`, `host`, `now`.
 */
export function runDiskHold({ own, reading, settings, files, biggest, lanes = () => [], post, host, check = false, now = Date.now(), out = console.log, err = console.error }) {
  if (own !== true) return 0;
  const limits = dh.holdLimitsFrom(settings);
  // Measuring the biggest folders is slow (du took 59.7 s on the Mini): once
  // per run, only when the text or the daily line needs it, and the answer
  // says whether it was cut off.
  let measured = null;
  const measure = () => {
    if (!measured) { try { measured = biggest(); } catch { measured = { users: [], complete: false }; } }
    return measured;
  };
  const WHAT = { 'worktree-cleanup': 'worktrees', 'temp-leftovers': 'temporary files', 'tmp-ticket-leftovers': 'ticket leftovers' };
  const logs = () => {
    const own = Object.keys(WHAT).map((n) => {
      let got = null;
      try { got = files.readLog(`${n}.log`); } catch { got = null; }
      return { key: `${n}.log`, what: WHAT[n], text: got ? got.text : null, mtimeMs: got ? got.mtimeMs : null };
    });
    // Every other project's own clean-up logs: the disk is shared (SP-811).
    let others = [];
    try { others = files.otherLogs ? files.otherLogs() : []; } catch { others = []; }
    return [...own, ...others.map((o) => ({ key: o.name, what: WHAT[o.kind], text: o.text, mtimeMs: o.mtimeMs }))];
  };
  const mountain = (ms) => new Date(ms).toLocaleString('en-US', { timeZone: 'America/Denver', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  let code = 0;
  const stamps = ['relay.worktree-cleanup', 'relay.temp-leftovers', 'relay.tmp-ticket-leftovers'];
  let cleaned = null;
  try {
    const lastRaw = files.read('heartbeat-disk-clean');
    const due = dh.cleanDue({ reading, limits, lastForcedMs: lastRaw ? Date.parse(String(lastRaw).trim()) : null, now });
    if (due.run && check) {
      // Ask by a `.force` file beside each stamp; the stamps stay, since the
      // uncleared-for-a-day alarm reads the worktree one (SP-811).
      for (const stamp of stamps) files.write(`${stamp}.force`, `${new Date(now).toISOString()}\n`);
      files.write('heartbeat-disk-clean', `${new Date(now).toISOString()}\n`);
      cleaned = `asked for the worktree and temporary-file clean-ups on the next relay wake (${due.why})`;
      out(`heartbeat: disk clean-ups: ${cleaned}.`);
    } else if (!due.run) out(`heartbeat: disk clean-ups not forced: ${due.why}.`);
  } catch (e) { err(`heartbeat: disk clean-ups could not be asked for (${e.code || e.message}).`); code = 1; }
  try {
    const rec = (() => { try { return JSON.parse(files.read('heartbeat-disk-hold') || '{}'); } catch { return {}; } })();
    const plan = dh.planLowestPost({ reading, limits, record: rec });
    if (plan.post && check) {
      const m = measure();
      const ran = dh.describeCleared({ logs: logs(), now, timeText: mountain });
      const text = dh.renderLowestPost({ reading, limits, host, biggest: m.users, complete: m.complete, cleaned: [ran ? `latest runs: ${ran}` : null, cleaned].filter(Boolean).join('; ') || null });
      // Save the record and read it back BEFORE posting: with a full disk every
      // write fails, and a text posted first would repeat on every wake. A
      // failed post undoes the record so the next wake tries again.
      const before = files.read('heartbeat-disk-hold');
      const record = JSON.stringify(plan.next);
      files.write('heartbeat-disk-hold', record);
      if (files.read('heartbeat-disk-hold') !== record) throw new Error('the record of the text could not be read back');
      const said = post(text);
      if (said.ok) out('heartbeat: disk is under the stop-everything limit: posted the one text for this episode.');
      else {
        try { if (before) files.write('heartbeat-disk-hold', before); else files.remove('heartbeat-disk-hold'); } catch (e) { err(`heartbeat: the record of the text could not be undone (${e.code || e.message}).`); }
        err(`heartbeat: the lowest-level disk text FAILED to post (${said.why}); the next wake tries again.`); code = 1;
      }
    } else if (check) files.write('heartbeat-disk-hold', JSON.stringify(plan.next));
  } catch (e) { err(`heartbeat: the lowest-level disk text stopped (${e.code || e.message}).`); code = 1; }
  // Each wake: the reading is kept as a sample, and the lanes that started a
  // pass with the disk below their limit at the wake before AND the wake after
  // are recorded (kept until the daily line is written, so a lane that ignored
  // the hold at noon is still named when space has recovered by midnight), and
  // the clean-ups' finished runs added to the day's tally.
  try {
    if (check && reading && reading.ok) {
      let samples = [];
      try { samples = JSON.parse(files.read('heartbeat-disk-samples') || '[]'); } catch { samples = []; }
      samples = dh.addSample({ samples, reading, now });
      files.write('heartbeat-disk-samples', JSON.stringify(samples));
      const names = dh.lanesIgnoringHold({ logs: lanes(), samples, limits });
      if (names.length) {
        let known = [];
        try { known = JSON.parse(files.read('heartbeat-disk-ignored') || '[]'); } catch { known = []; }
        const all = [...new Set([...(Array.isArray(known) ? known : []), ...names])];
        if (all.length !== known.length) files.write('heartbeat-disk-ignored', JSON.stringify(all));
      }
    }
  } catch (e) { err(`heartbeat: the disk readings or lane record could not be kept (${e.code || e.message}).`); }
  try {
    if (check && reading && reading.ok) {
      let tally = {};
      try { tally = JSON.parse(files.read('heartbeat-disk-tally') || '{}'); } catch { tally = {}; }
      // A log older than a day is a run already in an earlier day's line.
      const next = dh.addToTally({ tally, logs: logs().filter((l) => Number.isFinite(l.mtimeMs) && now - l.mtimeMs <= 26 * 3600 * 1000) });
      if (JSON.stringify(next) !== JSON.stringify(tally)) files.write('heartbeat-disk-tally', JSON.stringify(next));
    }
  } catch (e) { err(`heartbeat: the clean-up tally could not be kept (${e.code || e.message}).`); }
  try {
    if (reading && reading.ok) {
      const day = new Date(now).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
      const prev = (() => { try { return JSON.parse(files.read('heartbeat-disk-daily') || 'null'); } catch { return null; } })();
      if (!prev || prev.day !== day) {
        const m = measure();
        // Every folder's size, not the five biggest: a folder newly in the
        // top five is not "new growth" (the comparison needs yesterday's size).
        const users = { ...(m.all || {}) };
        const todayRow = { day, freeBytes: reading.freeBytes, users, complete: m.complete, full: Boolean(m.all) };
        let tally = {};
        try { tally = JSON.parse(files.read('heartbeat-disk-tally') || '{}'); } catch { tally = {}; }
        const d = dh.describeTally(tally);
        const cleared = d ? `${d} (every project's clean-ups)` : null;
        // Lanes that started a pass while the disk was below their limit: the
        // lanes of a project's own copy of the loop never ask pause-check, so
        // the lane's own log is the only evidence (the ticket's non-goal).
        let ignoring = null;
        let samples = [];
        try {
          try { samples = JSON.parse(files.read('heartbeat-disk-samples') || '[]'); } catch { samples = []; }
          const named = JSON.parse(files.read('heartbeat-disk-ignored') || '[]');
          const live = dh.lanesIgnoringHold({ logs: lanes(), samples, limits });
          const sawHold = (Array.isArray(samples) ? samples : []).some((x) => Array.isArray(x) && x[1] < limits.holdBuildGb * dh.GB_BYTES) || (Array.isArray(named) && named.length > 0);
          ignoring = sawHold ? [...new Set([...(Array.isArray(named) ? named : []), ...live])] : null;
        } catch { ignoring = null; }
        out(dh.renderDailyLine({ today: todayRow, yesterday: prev, cleared, ignoring }));
        if (check) {
          files.write('heartbeat-disk-daily', JSON.stringify(todayRow));
          // The day is written: the next one starts its own record, readings and
          // tally. The tally keeps each log's last counted time, so a run counted
          // today is never counted again tomorrow.
          try {
            files.remove('heartbeat-disk-ignored');
            files.write('heartbeat-disk-samples', JSON.stringify(dh.resetSamples(samples)));
            files.write('heartbeat-disk-tally', JSON.stringify(dh.resetTally(tally)));
          } catch (e) { err(`heartbeat: the day's lane record could not be cleared (${e.code || e.message}).`); }
        }
      }
    }
  } catch (e) { err(`heartbeat: the daily disk line stopped (${e.code || e.message}).`); }
  return code;
}

/**
 * The biggest folders directly under `home`: `{ users: [{ name, bytes }],
 * complete }` (du, 90 seconds at most). `complete` is false when du was cut
 * off or could not run: the list is then a partial one and says so wherever it
 * is shown (the largest folder may be missing).
 */
export function biggestUsers(home, { run = spawnSync } = {}) {
  const r = run('du', ['-k', '-d', '1', home], { encoding: 'utf8', timeout: 90_000, maxBuffer: 8 * 1024 * 1024 });
  const text = String(r && r.stdout || '');
  const users = text.split('\n').map((l) => /^(\d+)\s+(.+)$/.exec(l)).filter(Boolean)
    .map((m) => ({ name: m[2].replace(home, '~'), bytes: Number(m[1]) * 1024 }))
    .filter((b) => b.name !== '~')
    .sort((a, b) => b.bytes - a.bytes);
  return { users: users.slice(0, 5), all: Object.fromEntries(users.map((b) => [b.name, b.bytes])), complete: Boolean(r) && !r.error && !r.signal };
}

/**
 * Available memory, in percent, and swap in use: `{ ok, availablePct, swap }`
 * or `{ ok: false, why }`. `sysctl` is passed in for the tests: (name) ->
 * the text it printed, or a throw.
 */
export function readMemory({ sysctl = (name) => {
  const r = spawnSync('sysctl', ['-n', name], { encoding: 'utf8', timeout: 10_000 });
  if (r.status !== 0) { const e = new Error(String(r.stderr || '').trim() || `sysctl exited ${r.status}`); e.code = r.error && r.error.code; throw e; }
  return r.stdout;
} } = {}) {
  let levelText;
  try {
    levelText = sysctl('kern.memorystatus_level');
  } catch (e) {
    return { ok: false, why: `reading kern.memorystatus_level failed: ${e.code || e.message}` };
  }
  let swapText = '';
  try { swapText = sysctl('vm.swapusage'); } catch { /* swap is context only */ }
  return mem.parseReading({ levelText, swapText });
}

/**
 * The memory part of one heartbeat run (SP-525), built like runDiskCheck and
 * taking the same pieces (`reading` is readMemory's answer). Answers 0, or 1
 * when a post that was due, or keeping its record, failed. A failed read is
 * printed and posts nothing: it never fails the run.
 */
export function runMemoryCheck({ own, homeSlug = null, check = false, busProject = null, reading, settings, host, post, record, now = Date.now(), out = console.log, err = console.error }) {
  if (own && own.problem) { out(`memory: not checked (cannot tell which project is the tracker's home: ${own.problem})`); return 0; }
  if (!own) { out(`memory: watched by ${homeSlug || 'the tracker\'s home project'}'s relay, not this project's (one machine, one warning)`); return 0; }
  const limits = mem.limitsFrom(settings);
  out(mem.memoryLine(reading, limits));
  if (!check || !busProject) return 0;
  const level = mem.memoryLevel(reading, limits);
  let kept;
  try { kept = mem.readRecord(record.read()); } catch { kept = mem.readRecord(''); }
  const plan = mem.planMemoryPost({ level, record: kept, now });
  const where = { low: 'low', critical: 'below the alarm limit' };
  if (!plan.post) {
    if (where[level]) out(`heartbeat: memory is ${where[level]}; ${plan.why}.`);
    return 0;
  }
  const text = plan.post === 'recovered'
    ? mem.renderRecoveredPost({ reading, limits, host })
    : mem.renderLevelPost({ level: plan.post, reading, limits, host });
  const said = post(text);
  if (!said.ok) {
    err(`heartbeat: memory is ${plan.post === 'recovered' ? 'back above the warning limit' : level}, and the bus post FAILED (${said.why}). Not marked as said, so the next wake tries again.`);
    return 1;
  }
  const posted = { low: 'low: posted the warning', critical: 'below the alarm limit: posted the ALARM' };
  out(`heartbeat: memory ${plan.post === 'recovered' ? 'is back above the warning limit: said so' : `is ${posted[plan.post]}`} on the bus.`);
  try {
    record.write(JSON.stringify(plan.next));
  } catch (e) {
    err(`heartbeat: the memory post landed, but keeping its record FAILED (${e.code || e.message}), so the next wake may say it again.`);
    return 1;
  }
  return 0;
}

/**
 * The installer's name for the nightly backup job (scripts/install_loop_runner.sh,
 * BACKUP): its log is the lane file `<job>.log` in the project's log folder.
 */
export const BACKUP_JOB = 'tracker-backup';

/**
 * How old the newest good off-Mini copy may be before the heartbeat warns.
 * The copy runs nightly, so a day and a half is one missed night with half a
 * day to spare: a copy that landed at 03:15 is still fine at 15:14 the next
 * day, and a night that never ran is said by the next afternoon. A constant on
 * purpose, not a Settings page field (SP-453's non-goal).
 */
export const OFF_MINI_STALE_MS = 36 * 60 * 60 * 1000;

// A night whose backup itself failed writes no off-Mini line at all, only
// `backup FAILED`, so that line counts as a failed night too.
const OFF_MINI_LINE = /^(.+?) (?:off-Mini copy (OK|FAILED|skipped)|backup (FAILED))\b/;

/**
 * What the backup log says of the off-Mini copy. Each night's line starts with
 * the time it was written (`Date.prototype.toString`, tracker/backup.mjs).
 * Answers `{ state: 'off', line }` when the newest such line is a skip,
 * `{ state: 'ok', at, newestFailed }` with the newest good copy's time in
 * milliseconds, or `{ state: 'none' }` when no good copy is in the log.
 */
export function offMiniCopyState(text) {
  let newest = null;
  let lastOk = null;
  for (const line of String(text || '').split('\n')) {
    const m = line.match(OFF_MINI_LINE);
    if (!m) continue;
    const at = Date.parse(m[1]);
    if (!Number.isFinite(at)) continue;
    const kind = m[2] || m[3];
    newest = { kind, at, line: line.trim() };
    if (kind === 'OK') lastOk = at;
  }
  if (newest && newest.kind === 'skipped') return { state: 'off', line: newest.line.slice(newest.line.indexOf('off-Mini copy')) };
  if (lastOk === null) return { state: 'none' };
  return { state: 'ok', at: lastOk, newestFailed: newest.kind === 'FAILED' };
}

/** The bus post when the newest good copy is too old. */
export function renderOffMiniStalePost({ at, now, host, logPath, when }) {
  return [
    `**The tracker's off-Mini copy is stale on ${host}:** the newest good copy is from ${when(at)}, ${hb.ageText(now - at)}, more than ${hb.durationText(OFF_MINI_STALE_MS)} without one.`,
    '',
    `Every project's tickets have no copy off this machine newer than that. The nightly backup's log, ${logPath}, says why: its newest lines name the failed step, or show the job has not run.`,
    '',
    `_Said at most once every ${Math.round(hb.REPOST_EVERY_MS / 3600000)} hours until a good copy lands._`,
  ].join('\n');
}

/** The closing line once a good copy lands after a stale warning. */
export function renderOffMiniFreshPost({ at, host, when }) {
  return `**The tracker's off-Mini copy is fresh again on ${host}:** a good copy landed at ${when(at)}.`;
}

/**
 * The off-Mini part of one heartbeat run (SP-453). Every piece of IO is
 * passed in, as for runDiskCheck:
 *
 *   own, homeSlug  as for runDiskCheck: only the tracker's home project watches
 *   check          true for --check
 *   busProject     where posts go (from the project config); none: nothing posted
 *   logPath        the backup log's path, for the lines and the post
 *   read           () -> { readable, text, why }
 *   host           the machine's name, for the post
 *   post           (text) -> { ok, why }
 *   record         { read() -> ISO time of the standing warning or '', write(iso), clear() }
 *
 * Answers 0, or 1 when a post that was due, or keeping its record, failed.
 * "Cannot tell" and "switched off" print one line and post nothing.
 */
export function runOffMiniCheck({ own, homeSlug = null, check = false, busProject = null, logPath, read, host, post, record, now = Date.now(), out = console.log, err = console.error }) {
  if (own && own.problem) { out(`off-Mini: not checked (cannot tell which project is the tracker's home: ${own.problem})`); return 0; }
  if (!own) { out(`off-Mini: watched by ${homeSlug || 'the tracker\'s home project'}'s relay, not this project's (one machine, one warning)`); return 0; }
  const when = (ms) => mountainTime(ms);
  const log = read();
  if (!log.readable) { out(`off-Mini: cannot tell (the backup log ${logPath} could not be read: ${log.why})`); return 0; }
  const copy = offMiniCopyState(log.text);
  if (copy.state === 'off') { out(`off-Mini: switched off (${copy.line})`); return 0; }
  if (copy.state === 'none') { out(`off-Mini: cannot tell (no "off-Mini copy OK" line in ${logPath})`); return 0; }
  const stale = now - copy.at > OFF_MINI_STALE_MS;
  out(`off-Mini: last good copy ${when(copy.at)} (${hb.ageText(now - copy.at)})`
    + `${copy.newestFailed ? '; the newest night FAILED' : ''}${stale ? `: STALE, more than ${hb.durationText(OFF_MINI_STALE_MS)} old` : ''}`);
  if (!check || !busProject) return 0;
  let saidAt;
  try { saidAt = String(record.read() || '').trim(); } catch { saidAt = ''; }
  if (!stale) {
    if (!saidAt) return 0;
    const said = post(renderOffMiniFreshPost({ at: copy.at, host, when }));
    if (!said.ok) {
      err(`heartbeat: the off-Mini copy is fresh again, but the bus post saying so FAILED (${said.why}); its stale warning stands and the next wake tries again.`);
      return 1;
    }
    out('heartbeat: the off-Mini copy is fresh again: said so on the bus.');
    try { record.clear(); } catch (e) {
      err(`heartbeat: the off-Mini copy is fresh again and the bus was told, but forgetting its stale warning FAILED (${e.code || e.message}), so the next wake will say it again.`);
      return 1;
    }
    return 0;
  }
  if (!hb.dueAgain({ lastAt: saidAt, now, everyMs: hb.REPOST_EVERY_MS })) {
    out(`heartbeat: the off-Mini copy is still stale; already said on the bus at ${when(Date.parse(saidAt))}, not again until ${Math.round(hb.REPOST_EVERY_MS / 3600000)} hours after that.`);
    return 0;
  }
  const said = post(renderOffMiniStalePost({ at: copy.at, now, host, logPath, when }));
  if (!said.ok) {
    err(`heartbeat: the off-Mini copy is stale, and the bus post FAILED (${said.why}). Not marked as said, so the next wake tries again.`);
    return 1;
  }
  out('heartbeat: the off-Mini copy is stale: posted the warning to the bus.');
  try { record.write(new Date(now).toISOString()); } catch (e) {
    err(`heartbeat: the off-Mini warning was posted, but marking it as said FAILED (${e.code || e.message}), so the next wake will post it again.`);
    return 1;
  }
  return 0;
}

/** Where macOS keeps the panic reports. */
export const PANIC_FOLDER = '/Library/Logs/DiagnosticReports';

/**
 * The panic part of one heartbeat run (SP-512). Every piece of IO is passed
 * in, as for runOffMiniCheck:
 *
 *   own, homeSlug  as for runDiskCheck: only the tracker's home project watches
 *   check          true for --check
 *   busProject     where posts go (from the project config); none: nothing posted
 *   list           () -> { readable, names, why }  the report folder's file names
 *   readFile       (name) -> text (throws when it cannot be read)
 *   host           the machine's name, for the post
 *   post           (text) -> { ok, why }
 *   record         { read() -> newest report name told or '', write(name) }
 *
 * Answers 0, or 1 when a post that was due, or keeping its record, failed.
 * A folder that cannot be read prints `panic: cannot tell (<why>)` and posts
 * nothing: it never fails the run.
 */
export function runPanicCheck({ own, homeSlug = null, check = false, busProject = null, list, readFile, host, post, record, now = Date.now(), out = console.log, err = console.error }) {
  if (own && own.problem) { out(`panic: not checked (cannot tell which project is the tracker's home: ${own.problem})`); return 0; }
  if (!own) { out(`panic: watched by ${homeSlug || 'the tracker\'s home project'}'s relay, not this project's (one machine, one warning)`); return 0; }
  const listing = list();
  if (!listing.readable) { out(`panic: cannot tell (${listing.why})`); return 0; }
  const reportOf = (name) => {
    let text = '';
    try { text = readFile(name); } catch { /* an unreadable report is still told, by its name */ }
    const said = pr.readReport(text);
    return { name, at: said.at ?? pr.nameTimeMs(name), reason: said.reason };
  };
  let last = '';
  try { last = String(record.read() || '').trim(); } catch { last = ''; }
  const plan = pr.planPanicTells({ names: listing.names, last, now });
  const when = (ms) => mountainTime(ms);
  out(pr.panicLine({ newest: plan.newest ? reportOf(plan.newest) : null, now, when, ageText: hb.ageText }));
  if (!check || !busProject) return 0;
  let kept = last;
  for (const name of plan.tell) {
    const report = reportOf(name);
    const said = post(pr.renderPanicPost({ at: report.at, reason: report.reason, host, when }));
    if (!said.ok) {
      err(`heartbeat: the Mini restarted after a crash (${name}), and the bus post FAILED (${said.why}). Not marked as said, so the next wake tries again.`);
      return 1;
    }
    out(`heartbeat: told the bus the Mini restarted after a crash at ${when(report.at)}.`);
    try { record.write(name); kept = name; } catch (e) {
      err(`heartbeat: the panic post landed, but keeping its record FAILED (${e.code || e.message}), so the next wake may say it again.`);
      return 1;
    }
  }
  if (plan.newest && plan.newest !== kept) {
    try { record.write(plan.newest); } catch (e) {
      err(`heartbeat: keeping the panic record FAILED (${e.code || e.message}); the next wake looks again.`);
      return 1;
    }
  }
  return 0;
}

/**
 * What a job's launch file holds, for inspectJobs. Answers one of:
 *
 *   null              the file could not be read
 *   { text }          a good launch file, as XML (a binary one reads too)
 *   { damaged: why }  it reads, and is not a launch file
 *   { unchecked: why } plutil could not say
 *
 * plutil runs with `-lint` or `-o -` and nothing else: without them it writes
 * over the file it was asked to read (DOCTRINE 6.27).
 */
export function readLaunchFile(file, { read = (f) => readFileSync(f), run = spawnSync } = {}) {
  try { read(file); } catch { return null; }
  const plutil = (args) => run('plutil', [...args, file], { encoding: 'utf8', timeout: 20_000 });
  const stopped = (r) => (r.error ? `plutil could not be run: ${r.error.code || r.error.message}` : r.status == null ? 'plutil was stopped before it answered' : null);
  const said = (r) => (String(r.stdout || r.stderr || '').trim().split('\n')[0].replace(`${file}: `, '') || `plutil exited ${r.status}`).slice(0, 200);
  const lint = plutil(['-lint']);
  if (stopped(lint)) return { unchecked: stopped(lint) };
  if (lint.status !== 0) return { damaged: said(lint) };
  const xml = plutil(['-convert', 'xml1', '-o', '-']);
  if (stopped(xml)) return { unchecked: stopped(xml) };
  if (xml.status !== 0) return { unchecked: `plutil -convert failed: ${said(xml)}` };
  if (!br.isLaunchFileXml(xml.stdout)) return { damaged: 'not a dictionary with a Label' };
  return { text: xml.stdout };
}

/**
 * Judge every job: `results` for lib/bootRecovery.js. Pure over what it is
 * given, so the tests drive it with stand-ins.
 *
 *   labels  the LaunchAgent labels (plist file names without .plist)
 *   print   (label) -> { status, stdout }   `launchctl print gui/<uid>/<label>`
 *   plist   (label) -> readLaunchFile's answer for the job's plist
 *   colima  null when Colima is not set up here, else () -> { ok, why }
 */
export function inspectJobs({ labels, print, plist, colima = null }) {
  const results = [];
  for (const label of labels) {
    let r;
    try { r = print(label); } catch (e) { r = { status: null, stdout: '', why: e.code || e.message }; }
    if (r.status === 0) {
      results.push({ label, ...br.judgeJob(r.stdout) });
    } else if (r.status === 113) {
      const file = plist(label);
      if (file == null) results.push({ label, verdict: 'cannot-tell', detail: 'not loaded, and its plist could not be read' });
      else if (file.damaged) results.push({ label, verdict: 'not-back', detail: `not loaded, and its launch file is damaged: ${file.damaged}` });
      else if (file.unchecked) results.push({ label, verdict: 'cannot-tell', detail: `not loaded, and its launch file could not be checked: ${file.unchecked}` });
      else if (br.plistRunsAtLoad(file.text)) results.push({ label, verdict: 'not-back', detail: 'not loaded' });
    } else {
      results.push({ label, verdict: 'cannot-tell', detail: `launchctl print exited ${r.status ?? 'without a code'}${r.why ? ` (${r.why})` : ''}` });
    }
  }
  if (colima) {
    const c = colima();
    if (!c.ok) results.push({ label: 'colima', verdict: c.cannotTell ? 'cannot-tell' : 'not-back', detail: `colima status failed: ${c.why}` });
  }
  return results;
}

/**
 * The boot part of one heartbeat run (SP-513). Every piece of IO is passed
 * in, as for runPanicCheck:
 *
 *   own, homeSlug  as for runDiskCheck: only the tracker's home project watches
 *   check          true for --check
 *   busProject     where posts go; none: nothing posted
 *   boot           () -> { ok, ms, why }   when the Mini booted
 *   inspect        () -> { readable, results, why }   lib/bootRecovery.js results
 *   post           (text) -> { ok, why }
 *   record         { read() -> text, write(text) }
 *
 * Answers 0, or 1 when a post that was due, or keeping its record, failed.
 * Anything unreadable prints `after restart: cannot tell (<why>)` and posts
 * nothing: it never fails the run.
 */
export function runBootCheck({ own, homeSlug = null, check = false, busProject = null, boot, inspect, post, record, now = Date.now(), out = console.log, err = console.error }) {
  if (own && own.problem) { out(`after restart: not checked (cannot tell which project is the tracker's home: ${own.problem})`); return 0; }
  if (!own) { out(`after restart: watched by ${homeSlug || 'the tracker\'s home project'}'s relay, not this project's (one machine, one warning)`); return 0; }
  const b = boot();
  if (!b.ok) { out(`after restart: cannot tell (${b.why})`); return 0; }
  const when = (ms) => mountainTime(ms);
  let rec = null;
  try { rec = br.parseRecord(record.read()); } catch { rec = null; }
  const look = br.planBootLook({ bootMs: b.ms, now, record: rec });
  if (check && busProject && look === 'none') return 0;
  const seen = inspect();
  if (!seen.readable) { out(`after restart: cannot tell (${seen.why})`); return 0; }
  out(br.bootLine({ bootMs: b.ms, results: seen.results, when }));
  if (!check || !busProject) return 0;
  const told = rec && rec.boot === b.ms ? rec.told : [];
  const plan = br.planBootPosts({ look, bootMs: b.ms, results: seen.results, told, when });
  let kept = told;
  for (const text of plan.posts) {
    const said = post(text);
    if (!said.ok) {
      err(`heartbeat: jobs after the Mini's restart need a bus post, and it FAILED (${said.why}). Not marked as said, so the next wake tries again.`);
      return 1;
    }
    out(`heartbeat: told the bus about the jobs after the Mini restarted at ${when(b.ms)}.`);
    kept = plan.told;
  }
  try {
    record.write(br.renderRecord({ boot: b.ms, told: plan.told, late: look === 'late' || !!(rec && rec.boot === b.ms && rec.late) }));
  } catch (e) {
    err(`heartbeat: keeping the boot record FAILED (${e.code || e.message}), so the next wake may say it again.`);
    return 1;
  }
  return 0;
}

/**
 * Whether `config` is the tracker's home project: the one whose project
 * config sits in this checkout, which is how the tracker decides it
 * (tracker/server.mjs loads the config from the folder it runs in).
 */
export function homeProjectOf(config, { load = () => loadProjectConfig({ project: REPO }) } = {}) {
  try {
    const home = load().projectSlug;
    return { own: home === config.projectSlug, homeSlug: home };
  } catch (e) {
    return { own: { problem: e.message }, homeSlug: null };
  }
}

/**
 * The check-in part of one heartbeat run (SP-450). `ping(key)` sends it and
 * answers `{ ok }`, `{ missing }` or `{ ok: false, why }`; it is called at
 * most once, and only when lib/checkIn.js checkInPlan says so. Prints one
 * line. Answers nothing: a check-in never changes the run's exit code.
 */
export function runCheckIn({ own, homeSlug = null, check = false, settings, key = ci.DEFAULT_KEY, ping, out = console.log }) {
  const plan = ci.checkInPlan({ own, homeSlug, check, settingsOk: Boolean(settings && settings.ok), settingsWhy: settings && settings.why });
  if (!plan.ping) { out(plan.line); return; }
  let result;
  try {
    result = ping(key);
  } catch (e) {
    result = { ok: false, why: `the ping could not run: ${e.code || 'an error with no code'}` };
  }
  out(ci.checkInLine(result, { key }));
}

/** What `--ping-check-in` prints before its reason, so the caller can tell its line from Doppler's. */
export const PING_RESULT_PREFIX = 'check-in-result: ';

/**
 * Send the ping, run under Doppler: reads the address from `env[key]` and
 * GETs it once with a 10-second limit. Answers `{ ok }`, `{ missing }` or
 * `{ ok: false, why }`, the why never holding the address. `fetch` is passed
 * in for the tests.
 */
export async function pingCheckIn({ key, env = process.env, fetch = globalThis.fetch, timeoutMs = ci.PING_TIMEOUT_MS } = {}) {
  const address = String(env[key] ?? '').trim();
  if (!address) return { missing: true };
  const usable = ci.checkAddress(address);
  if (!usable.ok) return { ok: false, why: usable.why };
  try {
    const res = await fetch(address, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) return { ok: true };
    return { ok: false, why: ci.pingFailureWhy({ status: res.status }) };
  } catch (error) {
    return { ok: false, why: ci.pingFailureWhy({ error, timeoutMs }) };
  }
}

/** How long the Doppler wrapper and the ping together may take, in milliseconds. */
export const PING_RUN_TIMEOUT_MS = 30_000;

/**
 * The real ping: this file again, under the Doppler wrapper, so the address
 * goes from Doppler to the request and nowhere else. Reads the child's one
 * result line; anything else is Doppler's own failure, said by its exit code
 * and last line (which never holds a value).
 */
function pingThroughDoppler(key) {
  const r = spawnSync('node', [join(REPO, 'scripts', 'with_doppler.mjs'), 'node', fileURLToPath(import.meta.url), '--ping-check-in', key],
    { cwd: REPO, encoding: 'utf8', timeout: PING_RUN_TIMEOUT_MS });
  if (r.error && r.error.code === 'ETIMEDOUT') return { ok: false, why: `the ping, Doppler included, took longer than ${PING_RUN_TIMEOUT_MS / 1000} seconds and was stopped` };
  if (r.error) return { ok: false, why: `the ping could not run: ${r.error.code || 'an error with no code'}` };
  if (r.status === 0) return { ok: true };
  if (r.status === 4) return { missing: true };
  const said = String(r.stdout || '').split('\n').find((l) => l.startsWith(PING_RESULT_PREFIX));
  if (said) return { ok: false, why: said.slice(PING_RESULT_PREFIX.length).slice(0, 200) };
  const last = String(r.stderr || '').trim().split('\n').filter(Boolean).pop() || '';
  return { ok: false, why: `reading the address from Doppler failed (exit ${r.status ?? 'without a code'}${last ? `: ${last.slice(0, 200)}` : ''})` };
}

/** `--ping-check-in <key>`, run under Doppler: exit 0 pinged, 4 no address, 1 failed (one line says why). */
async function pingCommand(key) {
  if (!key || !/^[A-Z][A-Z0-9_]*$/.test(key)) {
    console.log(`${PING_RESULT_PREFIX}the key to read is not a variable name`);
    return 1;
  }
  const result = await pingCheckIn({ key });
  if (result.ok) return 0;
  if (result.missing) return 4;
  console.log(`${PING_RESULT_PREFIX}${result.why}`);
  return 1;
}

/** The real IO, for the command. */
function main(argv) {
  const check = argv.includes('--check');
  const config = withAlarmBus(loadProjectConfig({ project: namedProjectFolder() }));
  const home = homedir();
  const logOf = (lane) => laneFile(config, `${lane}.log`, { home });
  const stampOf = (lane) => laneFile(config, `heartbeat-quiet-${lane}`, { home });
  const read = readSettingsFromDoor();
  const settings = read.status === 0 ? { ok: true, text: read.stdout } : { ok: false, why: `the settings read exited ${read.status}` };
  if (!settings.ok) console.error(`heartbeat: could not read the Settings page (${settings.why}): the lanes treat that as paused (they fail safe), so no lane is judged this wake.`);
  const busPost = (text) => {
    const r = spawnSync('npm', ['run', '--silent', 'clickup', '--', 'bus-post', '--body-file', '-'], { cwd: REPO, input: text, encoding: 'utf8', timeout: 60_000 });
    if (r.status === 0) return { ok: true };
    const said = String(r.stderr || r.stdout || '').trim().split('\n').filter(Boolean).pop() || '';
    return { ok: false, why: `bus-post exited ${r.status ?? (r.error && r.error.code) ?? 'without a code'}${said ? `: ${said.slice(0, 200)}` : ''}` };
  };
  const lanesCode = runHeartbeat({
    config,
    check,
    readLog: (lane) => readLaneLog(logOf(lane), lane),
    installed: (lane) => existsSync(join(home, 'Library', 'LaunchAgents', `${config.launchdPrefix}.${lane}.plist`)),
    settings,
    post: busPost,
    stamps: {
      read: (lane) => readStamp(stampOf(lane)),
      write: (lane, iso) => { mkdirSync(dirname(stampOf(lane)), { recursive: true }); writeFileSync(stampOf(lane), `${iso}\n`); },
      clear: (lane) => clearStamp(stampOf(lane)),
    },
  });
  const homeProject = homeProjectOf(config);
  const diskRecord = laneFile(config, 'heartbeat-disk', { home });
  let diskCode = 0;
  try {
    diskCode = runDiskCheck({
      ...homeProject,
      check,
      busProject: config.busProject ?? null,
      reading: readDiskSpace(dirname(diskRecord)),
      settings,
      host: hostname().replace(/\.local$/, ''),
      post: busPost,
      record: {
        read: () => (existsSync(diskRecord) ? readFileSync(diskRecord, 'utf8') : ''),
        write: (text) => { mkdirSync(dirname(diskRecord), { recursive: true }); writeFileSync(diskRecord, `${text}\n`); },
      },
    });
  } catch (e) {
    console.log(`disk: cannot tell (the disk check stopped: ${e.message})`);
  }
  try {
    const hold = runDiskHold({
      own: homeProject.own,
      reading: readDiskSpace(dirname(diskRecord)),
      settings,
      check,
      host: hostname().replace(/\.local$/, ''),
      post: busPost,
      biggest: () => biggestUsers(home),
      lanes: () => ['loop-build', 'loop-review', 'loop-intake'].flatMap((job) => {
        let names = [];
        try { names = readdirSync(dirname(diskRecord)).filter((n) => n.endsWith(`-${job}.log`)); } catch { return []; }
        return names.map((n) => { try { return { lane: n.replace(/\.log$/, ''), job, text: readFileSync(join(dirname(diskRecord), n), 'utf8').slice(-262144) }; } catch { return null; } }).filter(Boolean);
      }),
      files: {
        otherLogs: () => {
          const folder = dirname(diskRecord);
          const own = new Set(['worktree-cleanup', 'temp-leftovers', 'tmp-ticket-leftovers'].map((n) => laneFile(config, `${n}.log`, { home })));
          return readdirSync(folder).map((n) => ({ n, m: /-(worktree-cleanup|temp-leftovers|tmp-ticket-leftovers)\.log$/.exec(n) })).filter((x) => x.m && !own.has(join(folder, x.n)))
            .map((x) => { try { const f = join(folder, x.n); return { name: x.n, kind: x.m[1], text: readFileSync(f, 'utf8').slice(-65536), mtimeMs: statSync(f).mtimeMs }; } catch { return null; } }).filter(Boolean);
        },
        readLog: (name) => { const f = laneFile(config, name, { home }); if (!existsSync(f)) return null; return { text: readFileSync(f, 'utf8').slice(-65536), mtimeMs: statSync(f).mtimeMs }; },
        read: (name) => { const f = laneFile(config, name, { home }); return existsSync(f) ? readFileSync(f, 'utf8') : ''; },
        write: (name, text) => { const f = laneFile(config, name, { home }); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); },
        remove: (name) => { try { unlinkSync(laneFile(config, name, { home })); } catch (e) { if (e.code !== 'ENOENT') throw e; } },
      },
    });
    diskCode = diskCode || hold;
  } catch (e) {
    console.log(`disk hold: stopped (${e.message})`);
  }
  const memoryRecord = laneFile(config, 'heartbeat-memory', { home });
  let memoryCode = 0;
  try {
    memoryCode = runMemoryCheck({
      ...homeProject,
      check,
      busProject: config.busProject ?? null,
      reading: homeProject.own === true ? readMemory() : { ok: false, why: 'not read: another project watches it' },
      settings,
      host: hostname().replace(/\.local$/, ''),
      post: busPost,
      record: {
        read: () => (existsSync(memoryRecord) ? readFileSync(memoryRecord, 'utf8') : ''),
        write: (text) => { mkdirSync(dirname(memoryRecord), { recursive: true }); writeFileSync(memoryRecord, `${text}\n`); },
      },
    });
  } catch (e) {
    console.log(`memory: cannot tell (the memory check stopped: ${e.message})`);
  }
  const backupLog = laneFile(config, `${BACKUP_JOB}.log`, { home });
  const offMiniRecord = laneFile(config, 'heartbeat-off-mini', { home });
  let offMiniCode = 0;
  try {
    offMiniCode = runOffMiniCheck({
      ...homeProject,
      check,
      busProject: config.busProject ?? null,
      logPath: backupLog,
      read: () => {
        try { return { readable: true, text: readFileSync(backupLog, 'utf8') }; } catch (e) { return { readable: false, why: e.code || e.message }; }
      },
      host: hostname().replace(/\.local$/, ''),
      post: busPost,
      record: {
        read: () => readStamp(offMiniRecord) || '',
        write: (iso) => { mkdirSync(dirname(offMiniRecord), { recursive: true }); writeFileSync(offMiniRecord, `${iso}\n`); },
        clear: () => clearStamp(offMiniRecord),
      },
    });
  } catch (e) {
    console.log(`off-Mini: cannot tell (the off-Mini check stopped: ${e.message})`);
  }
  const panicRecord = laneFile(config, 'heartbeat-panic', { home });
  let panicCode = 0;
  try {
    panicCode = runPanicCheck({
      ...homeProject,
      check,
      busProject: config.busProject ?? null,
      list: () => {
        try { return { readable: true, names: readdirSync(PANIC_FOLDER) }; } catch (e) { return { readable: false, why: `reading ${PANIC_FOLDER} failed: ${e.code || e.message}` }; }
      },
      readFile: (name) => readFileSync(join(PANIC_FOLDER, name), 'utf8'),
      host: hostname().replace(/\.local$/, ''),
      post: busPost,
      record: {
        read: () => readStamp(panicRecord) || '',
        write: (name) => { mkdirSync(dirname(panicRecord), { recursive: true }); writeFileSync(panicRecord, `${name}\n`); },
      },
    });
  } catch (e) {
    console.log(`panic: cannot tell (the panic check stopped: ${e.message})`);
  }
  const bootRecord = laneFile(config, 'heartbeat-boot', { home });
  let bootCode = 0;
  try {
    const agents = join(home, 'Library', 'LaunchAgents');
    const uid = process.getuid();
    bootCode = runBootCheck({
      ...homeProject,
      check,
      busProject: config.busProject ?? null,
      boot: () => {
        const r = spawnSync('sysctl', ['-n', 'kern.boottime'], { encoding: 'utf8', timeout: 10_000 });
        const ms = r.status === 0 ? br.parseBootTime(r.stdout) : null;
        return ms ? { ok: true, ms } : { ok: false, why: `sysctl kern.boottime ${r.status === 0 ? 'gave no boot time' : `exited ${r.status ?? (r.error && r.error.code) ?? 'without a code'}`}` };
      },
      inspect: () => {
        let names;
        try { names = readdirSync(agents).filter((n) => n.endsWith('.plist')).sort(); } catch (e) { return { readable: false, why: `reading ${agents} failed: ${e.code || e.message}` }; }
        const labels = names.map((n) => n.slice(0, -'.plist'.length));
        const withPath = { ...process.env, PATH: `${process.env.PATH || ''}:/opt/homebrew/bin:/usr/local/bin` };
        return {
          readable: true,
          results: inspectJobs({
            labels,
            print: (label) => {
              const r = spawnSync('launchctl', ['print', `gui/${uid}/${label}`], { encoding: 'utf8', timeout: 20_000 });
              return { status: r.status, stdout: r.stdout || '', why: r.error && r.error.code };
            },
            plist: (label) => readLaunchFile(join(agents, `${label}.plist`)),
            colima: labels.some((l) => /colima/i.test(l)) ? () => {
              const r = spawnSync('colima', ['status'], { encoding: 'utf8', timeout: 30_000, env: withPath });
              if (r.error) return { ok: false, cannotTell: true, why: `colima could not be run: ${r.error.code || r.error.message}` };
              if (r.status === 0) return { ok: true };
              const first = String(r.stderr || r.stdout || '').trim().split('\n').filter(Boolean)[0] || `exited ${r.status}`;
              return { ok: false, why: first.slice(0, 200) };
            } : null,
          }),
        };
      },
      post: busPost,
      record: {
        read: () => readStamp(bootRecord) || '',
        write: (text) => { mkdirSync(dirname(bootRecord), { recursive: true }); writeFileSync(bootRecord, `${text}\n`); },
      },
    });
  } catch (e) {
    console.log(`after restart: cannot tell (the boot check stopped: ${e.message})`);
  }
  try {
    runCheckIn({ ...homeProject, check, settings, key: config.checkInUrlKey || ci.DEFAULT_KEY, ping: pingThroughDoppler });
  } catch (e) {
    console.log(`check-in: FAILED (the check-in step stopped: ${e.code || 'an error with no code'})`);
  }
  process.exit(lanesCode || diskCode || memoryCode || offMiniCode || panicCode || bootCode);
}

function runAsCommand() {
  try {
    return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (runAsCommand()) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--ping-check-in');
  if (at >= 0) process.exitCode = await pingCommand(args[at + 1]);
  else main(args);
}
