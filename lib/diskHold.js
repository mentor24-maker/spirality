'use strict';

/**
 * Disk hold: low free space slows the loops by itself (SP-811).
 *
 * WHY THIS EXISTS. lib/diskSpace.js only talks: below its limits the heartbeat
 * posts an alarm while the lanes keep building. On 2026-12-27 it sent alarms at
 * 4.1 GB and again at 1.3 GB while passes went on, and free space reached 0.7
 * GB. This module is the part that acts: it decides, from free space and the
 * lane asking, whether a pass may START. It is asked through the same check as
 * the pipeline pause (`pause-check`, scripts/pause_check.sh), so a held lane
 * logs why, shows on the Console as paused, and never looks like a failure.
 *
 * LEVELS, each a setting beside the Disk Space ones (tracker/pipelineControls.mjs):
 *   below clean-gb (50)       the clean-ups run now, at most once an hour
 *   below hold-build-gb (20)  no new build pass starts
 *   below hold-all-gb (10)    no new pass of any kind starts
 *   above resume-gb (25)      held lanes start again
 * The relay is never held: it does the clean-ups and the merges that make room.
 *
 * NO FLAPPING. A lane held at 19 GB stays held until free space is ABOVE 25,
 * not 20: the gap between the hold and resume limits is the memory, kept by
 * the caller in a small file per lane (`wasHeld`).
 *
 * AN UNREADABLE DISK HOLDS NOTHING (DOCTRINE 3.11 the other way round): the
 * hold exists to protect the disk, and a failed read must not stop every lane.
 * It says so on its line and leaves the memory as it was.
 *
 * Pure: nothing here touches the disk, the network or the clock.
 */

const { GB, GB_RANGE, gbText } = require('./diskSpace.js');

/** A reading with sensible numbers; anything else is unknown, never fine. */
function readable(r) {
  return Boolean(r && r.ok && Number.isFinite(r.freeBytes) && Number.isFinite(r.totalBytes) && r.freeBytes >= 0 && r.totalBytes > 0 && r.freeBytes <= r.totalBytes);
}

const CLEAN_KEY = 'disk.clean-gb';
const HOLD_BUILD_KEY = 'disk.hold-build-gb';
const HOLD_ALL_KEY = 'disk.hold-all-gb';
const RESUME_KEY = 'disk.resume-gb';

const DEFAULTS = Object.freeze({ cleanGb: 50, holdBuildGb: 20, holdAllGb: 10, resumeGb: 25 });
const KEYS = Object.freeze({ cleanGb: CLEAN_KEY, holdBuildGb: HOLD_BUILD_KEY, holdAllGb: HOLD_ALL_KEY, resumeGb: RESUME_KEY });

/** The lane that builds; every other lane but the relay is held only at the lowest level. */
const BUILD_LANE = 'loop-build';
/** Never held: it carries the clean-ups, the merges and the alarms. */
const NEVER_HELD_LANE = 'relay';

/** The clean-ups' own limit: they run at most this often while below clean-gb. */
const CLEAN_EVERY_MS = 60 * 60 * 1000;

function wholeGb(value) {
  const text = String(value ?? '').trim();
  if (!/^[0-9]+$/.test(text)) return null;
  const n = Number(text);
  return n >= GB_RANGE.min && n <= GB_RANGE.max ? n : null;
}

/**
 * Whether these four are in a sensible order: hold-all below hold-build below
 * resume. (clean-gb stands on its own: it may sit anywhere.) Answers a
 * sentence saying what is wrong, or null.
 */
function orderProblem({ holdAllGb, holdBuildGb, resumeGb }) {
  if (!(holdAllGb < holdBuildGb)) return `the stop-everything limit (${holdAllGb} GB) is not below the stop-builds limit (${holdBuildGb} GB)`;
  if (!(holdBuildGb < resumeGb)) return `the stop-builds limit (${holdBuildGb} GB) is not below the start-again limit (${resumeGb} GB)`;
  return null;
}

/**
 * The four limits from the `settings` command's `name=value` lines:
 * `{ cleanGb, holdBuildGb, holdAllGb, resumeGb, from, problem }`. Anything
 * missing, out of range or out of order gives all four defaults, `from` 'the
 * defaults' and `problem` saying why. `settings` is `{ ok, text }` or `{ ok:
 * false, why }`.
 */
function holdLimitsFrom(settings) {
  const defaults = (problem) => ({ ...DEFAULTS, from: 'the defaults', problem });
  if (!settings || !settings.ok) return defaults(`the Settings page could not be read${settings && settings.why ? ` (${settings.why})` : ''}`);
  const lines = String(settings.text ?? '').split('\n').map((l) => l.trim());
  const out = {};
  for (const [field, key] of Object.entries(KEYS)) {
    const line = lines.find((l) => l.startsWith(`${key}=`));
    if (line == null) return defaults(`the Settings page has no ${key} line`);
    const raw = line.slice(key.length + 1);
    const n = wholeGb(raw);
    if (n == null) return defaults(`the Settings page answered ${key}=${raw}, not a whole number from ${GB_RANGE.min} to ${GB_RANGE.max}`);
    out[field] = n;
  }
  const bad = orderProblem(out);
  if (bad) return defaults(`the Settings page's limits are out of order: ${bad}`);
  return { ...out, from: 'the Settings page', problem: null };
}

/** The limit below which a lane may not start a pass, or null for the relay. */
function holdLimitFor(lane, limits) {
  if (lane === NEVER_HELD_LANE) return null;
  return lane === BUILD_LANE ? limits.holdBuildGb : limits.holdAllGb;
}

/**
 * May this lane start a pass? `{ held, unknown, next, line }`.
 *
 * `reading` is readDiskSpace's answer (`{ ok, freeBytes, totalBytes }` or
 * `{ ok: false, why }`), `wasHeld` whether the last answer for this lane was
 * held. `next` is the memory to keep: unchanged when the disk could not be read.
 *
 * - below the lane's limit: held.
 * - held before, and not yet ABOVE the start-again limit: still held.
 * - otherwise runs. Exactly at a hold limit is not below it; exactly at the
 *   start-again limit is not above it.
 */
function holdVerdict({ reading, limits, lane, wasHeld = false }) {
  const limit = holdLimitFor(lane, limits);
  if (limit == null) return { held: false, unknown: false, next: false, line: null };
  const kept = Boolean(wasHeld);
  if (!readable(reading)) {
    const why = reading && reading.ok === false ? reading.why : 'the free-space read gave numbers that cannot be right';
    return { held: false, unknown: true, next: kept, line: `free disk space cannot be read (${why}), so nothing is held for it` };
  }
  const free = reading.freeBytes;
  const freeText = gbText(free);
  const what = lane === BUILD_LANE ? 'new builds' : 'new passes';
  if (free < limit * GB) {
    return { held: true, unknown: false, next: true, line: `held for disk space: ${freeText} free, below the ${limit} GB limit for ${what}; starts again above ${limits.resumeGb} GB` };
  }
  if (kept && free <= limits.resumeGb * GB) {
    return { held: true, unknown: false, next: true, line: `held for disk space: ${freeText} free, still not above the ${limits.resumeGb} GB needed to start ${what} again (held below ${limit} GB)` };
  }
  // The limits fell back to the defaults because they could not be read: the
  // real start-again limit may be higher, so an existing hold stays until space
  // is clearly back (above the clean-up limit too), never lifted by a guess.
  if (kept && limits.problem && free <= Math.max(limits.resumeGb, limits.cleanGb) * GB) {
    return { held: true, unknown: false, next: true, line: `held for disk space: ${freeText} free; the limits could not be read, so the hold stays until space is clearly back (above ${Math.max(limits.resumeGb, limits.cleanGb)} GB)` };
  }
  return { held: false, unknown: false, next: false, line: null };
}

/** The `disk-hold` state file's text, and back: 'held' or nothing. */
function readHeld(text) {
  return String(text ?? '').trim() === 'held';
}

/**
 * Should the clean-ups be run now? Below clean-gb, and not already forced in
 * the last hour (`lastForcedMs`, or null). `{ run, why }`. An unreadable disk
 * runs nothing.
 */
function cleanDue({ reading, limits, lastForcedMs = null, now }) {
  if (!readable(reading)) return { run: false, why: 'free space could not be read' };
  if (!(reading.freeBytes < limits.cleanGb * GB)) return { run: false, why: `${gbText(reading.freeBytes)} free is not below ${limits.cleanGb} GB` };
  if (Number.isFinite(lastForcedMs) && now >= lastForcedMs && now - lastForcedMs < CLEAN_EVERY_MS) {
    return { run: false, why: 'the clean-ups were forced less than an hour ago' };
  }
  return { run: true, why: `${gbText(reading.freeBytes)} free is below ${limits.cleanGb} GB` };
}

/**
 * The one text when free space reaches the hold-all level: said once per
 * episode, and not again until space has recovered (above the start-again
 * limit). `record` is `{ open }`; answers `{ post, next }`. An unreadable
 * disk posts nothing and changes nothing.
 */
function planLowestPost({ reading, limits, record }) {
  const r = { open: false, ...(record || {}) };
  if (!readable(reading)) return { post: false, next: r };
  if (reading.freeBytes < limits.holdAllGb * GB) return r.open ? { post: false, next: r } : { post: true, next: { open: true } };
  if (r.open && reading.freeBytes > limits.resumeGb * GB) return { post: false, next: { open: false } };
  return { post: false, next: r };
}

/** The text for that post: free space, the biggest users, what was already cleaned. */
function renderLowestPost({ reading, limits, host, biggest = [], complete = true, cleaned = null }) {
  const shown = biggest.length ? biggest.map((b) => `${b.name} ${gbText(b.bytes)}`).join(', ') : 'not measured';
  const users = biggest.length && !complete ? `${shown} (the measuring was cut off, so the list may be missing the largest folder)` : shown;
  return [
    `ALARM: the disk on ${host} is down to ${gbText(reading.freeBytes)} free of ${gbText(reading.totalBytes)}, below ${limits.holdAllGb} GB. No new pass of any kind starts until it is above ${limits.resumeGb} GB; the relay keeps running.`,
    '',
    `Biggest users: ${users}.`,
    `Already cleaned: ${cleaned || 'nothing reported'}.`,
    '',
    '_Said once; not again until space has recovered._',
  ].join('\n');
}

/**
 * The one line a day on the disk report: free space, what was cleared since
 * yesterday, and what grew most. `today` and `yesterday` are `{ freeBytes,
 * users: { name: bytes } }`; `yesterday` may be null. `cleared` is words.
 */
function renderDailyLine({ today, yesterday = null, cleared = null, ignoring = null }) {
  let grew = 'nothing to compare with yet';
  if (today.complete === false) grew = 'growth not measured (the folder measuring was cut off)';
  else if (yesterday && yesterday.users && yesterday.complete !== false && yesterday.full === true && today.full === true) {
    const rows = Object.entries(today.users || {})
      .map(([name, bytes]) => ({ name, delta: bytes - (yesterday.users[name] ?? 0) }))
      .filter((r) => r.delta > 0)
      .sort((a, b) => b.delta - a.delta);
    grew = rows.length ? `${rows[0].name} grew most (+${gbText(rows[0].delta)})` : 'nothing grew';
  }
  const lanes = ignoring == null ? '' : ignoring.length ? `; NOT obeying the hold: ${ignoring.join(', ')}` : '; no lane started a pass while held';
  return `disk today: ${gbText(today.freeBytes)} free; cleared: ${cleared || 'nothing reported'}; ${grew}${lanes}`;
}

/**
 * One clean-up log's last summary line (`3 removed, 93 kept, 0 failed, 45 MB
 * recovered`) as `{ removed, kept, failed, recovered }`, or null when the log
 * has none. The relay's three clean-ups each end a run with it.
 */
function parseCleanupSummary(text) {
  const all = [...String(text ?? '').matchAll(/^(\d+) removed, (\d+) kept, (\d+) failed, (.+?) recovered(?: \((\d+) not measured\))?\s*$/gm)];
  if (!all.length) return null;
  const m = all[all.length - 1];
  return { removed: Number(m[1]), kept: Number(m[2]), failed: Number(m[3]), recovered: m[4], notMeasured: m[5] ? Number(m[5]) : 0, slim: parseSlimLine(text), last: isLastLine(text, m[0]) };
}

/**
 * The newest `packages cleared: 3 worktrees, 2.1 GB recovered, 1 failed` line
 * (SP-812: idle worktrees' installed packages and build output) as
 * `{ worktrees, recovered, failed }`, or null. A dry run's "would be recovered"
 * is not a clearing and does not match.
 */
function parseSlimLine(text) {
  const all = [...String(text ?? '').matchAll(/^packages cleared: (\d+) worktrees?, ([0-9.]+ [KMGT]?B) recovered, (\d+) failed/gm)];
  if (!all.length) return null;
  const m = all[all.length - 1];
  return { worktrees: Number(m[1]), recovered: m[2], failed: Number(m[3]) };
}

/**
 * Whether `line` is the last non-empty line of `text`: the run ended with it.
 * The door's own `tracker: N request(s) this run` lines come after the summary
 * in the real logs and are not part of the run (SP-811, found on the Mini's logs).
 */
function isLastLine(text, line) {
  const lines = String(text ?? '').split('\n').map((l) => l.trim()).filter((l) => l && !/^tracker: \d+ request\(s\) this run$/.test(l));
  return lines.length > 0 && lines[lines.length - 1] === line.trim();
}

const UNIT = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
/** "18.0 GB" or "45 MB" in bytes, or null when it is not a size. */
function sizeBytes(text) {
  const m = /^([0-9]+(?:\.[0-9]+)?)\s*(B|KB|MB|GB|TB)$/.exec(String(text ?? '').trim());
  return m ? Math.round(Number(m[1]) * UNIT[m[2]]) : null;
}

/**
 * Adds each clean-up log's newest FINISHED run to a running tally, so the
 * daily line covers the day and not only the last run (each run overwrites its
 * log). `logs` is `[{ key, what, text, mtimeMs }]`: `key` names the log (one
 * per project and clean-up, default `what`). `tally` is `{ [key]: { what,
 * mtimeMs, runs, removed, failed, bytes, notMeasured } }`; a log counts once
 * per modified time, and only when its last line is the summary (a run still
 * going shows the previous run's summary). Answers the new tally.
 */
function addToTally({ tally, logs }) {
  const next = JSON.parse(JSON.stringify(tally || {}));
  for (const l of logs) {
    const sum = l && l.text != null ? parseCleanupSummary(l.text) : null;
    if (!sum || !sum.last || !Number.isFinite(l.mtimeMs)) continue;
    const key = l.key || l.what;
    const row = next[key] || { what: l.what, mtimeMs: 0, runs: 0, removed: 0, failed: 0, bytes: 0, notMeasured: 0, slimmed: 0 };
    if (!(l.mtimeMs > row.mtimeMs)) { next[key] = row; continue; }
    row.mtimeMs = l.mtimeMs;
    row.runs += 1;
    row.removed += sum.removed;
    row.failed += sum.failed;
    row.bytes += sizeBytes(sum.recovered) ?? 0;
    row.notMeasured += sum.notMeasured;
    if (sum.slim) {
      row.slimmed = (row.slimmed || 0) + sum.slim.worktrees;
      row.failed += sum.slim.failed;
      row.bytes += sizeBytes(sum.slim.recovered) ?? 0;
    }
    next[key] = row;
  }
  return next;
}

/**
 * The tally at the end of a day: counts back to nothing, each log's last
 * counted time kept, so the same finished run is never counted on a second day.
 */
function resetTally(tally) {
  const next = {};
  for (const [key, r] of Object.entries(tally || {})) next[key] = { what: r.what, mtimeMs: r.mtimeMs, runs: 0, removed: 0, failed: 0, bytes: 0, notMeasured: 0, slimmed: 0 };
  return next;
}

/** Bytes as the clean-ups write them: GB, MB or KB. */
function sizeText(bytes) {
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

/** The tally in words (every project's logs added up per kind), or null when no run was counted. */
function describeTally(tally) {
  const by = new Map();
  for (const r of Object.values(tally || {})) {
    if (!(r.runs > 0)) continue;
    const t = by.get(r.what) || { runs: 0, removed: 0, failed: 0, bytes: 0, notMeasured: 0, slimmed: 0 };
    for (const f of ['runs', 'removed', 'failed', 'bytes', 'notMeasured', 'slimmed']) t[f] += r[f] || 0;
    by.set(r.what, t);
  }
  const parts = [...by.entries()].map(([what, r]) => (
    `${what} ${r.removed} removed${r.slimmed ? `, packages cleared in ${r.slimmed} worktree${r.slimmed === 1 ? '' : 's'}` : ''}, ${sizeText(r.bytes)} recovered${r.notMeasured ? ` (${r.notMeasured} not measured)` : ''}${r.failed ? `, ${r.failed} FAILED` : ''} over ${r.runs} run${r.runs === 1 ? '' : 's'}`));
  return parts.length ? parts.join('; ') : null;
}

/**
 * What the clean-ups report, in words, from their own logs. `logs` is
 * `[{ what, text, mtimeMs }]` (text null when the log cannot be read). A log
 * whose newest run is older than `withinMs` (when given) is left out, so the
 * daily line counts only the day's work. Answers null when nothing is known.
 */
function describeCleared({ logs, now, withinMs = null, timeText = null }) {
  const parts = [];
  for (const l of logs) {
    const sum = l && l.text != null ? parseCleanupSummary(l.text) : null;
    if (!sum) continue;
    if (withinMs != null && !(Number.isFinite(l.mtimeMs) && now - l.mtimeMs <= withinMs)) continue;
    const when = timeText && Number.isFinite(l.mtimeMs) ? ` at ${timeText(l.mtimeMs)}` : '';
    parts.push(`${l.what} ${sum.removed} removed${sum.slim ? `, packages cleared in ${sum.slim.worktrees} worktree${sum.slim.worktrees === 1 ? '' : 's'} (${sum.slim.recovered})` : ''}, ${sum.recovered} recovered${sum.notMeasured ? ` (${sum.notMeasured} not measured)` : ''}${sum.failed + (sum.slim ? sum.slim.failed : 0) ? `, ${sum.failed + (sum.slim ? sum.slim.failed : 0)} FAILED` : ''}${when}`);
  }
  return parts.length ? parts.join('; ') : null;
}

/**
 * Lanes that started a pass while they should have been held: the heartbeat
 * cannot see inside another project's own copy of the loop, so it reads what
 * the lane did. `logs` is `[{ lane, job, text }]` (the lane's own log).
 * `samples` is the heartbeat's own readings, `[[atMs, freeBytes], ...]`, one
 * per wake since the last daily line. A start counts only when the wake just
 * BEFORE it and the wake just AFTER it both read free space below that lane's
 * limit: a dip between two wakes, or one that recovered before the lane
 * asked, never blames a lane that obeyed. A start before the first sample
 * (an earlier day's) has no wake before it and is never counted. Answers the
 * lanes' names, or [] when none.
 */
function lanesIgnoringHold({ logs, samples, limits }) {
  const list = (Array.isArray(samples) ? samples : [])
    .filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1])).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const l of logs) {
    if (!l || l.job === NEVER_HELD_LANE || l.job === 'relay') continue;
    const limit = holdLimitFor(l.job, limits);
    if (limit == null) continue;
    const starts = [...String(l.text ?? '').matchAll(/^===== (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) START /gm)]
      .map((m) => new Date(`${m[1]}T${m[2]}`).getTime()).filter(Number.isFinite);
    const ignored = starts.some((t) => {
      const before = [...list].reverse().find((x) => x[0] <= t);
      const after = list.find((x) => x[0] >= t);
      return before && after && before[1] < limit * GB && after[1] < limit * GB;
    });
    if (ignored) out.push(l.lane);
  }
  return out;
}

/** Most wakes kept: two days of ten-minute wakes. */
const SAMPLES_KEPT = 300;

/** Adds this wake's reading to the samples, newest last, the oldest dropped past the cap. */
function addSample({ samples, reading, now }) {
  const list = (Array.isArray(samples) ? samples : []).filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1]));
  if (!readable(reading)) return list;
  return [...list, [now, reading.freeBytes]].slice(-SAMPLES_KEPT);
}

/** At the end of a day only the newest sample stays: the next day's starts are judged on their own readings. */
function resetSamples(samples) {
  const list = Array.isArray(samples) ? samples : [];
  return list.length ? [list[list.length - 1]] : [];
}

module.exports = {
  GB_BYTES: GB,
  CLEAN_KEY,
  HOLD_BUILD_KEY,
  HOLD_ALL_KEY,
  RESUME_KEY,
  DEFAULTS,
  KEYS,
  BUILD_LANE,
  NEVER_HELD_LANE,
  CLEAN_EVERY_MS,
  orderProblem,
  holdLimitsFrom,
  holdLimitFor,
  holdVerdict,
  readHeld,
  cleanDue,
  planLowestPost,
  renderLowestPost,
  renderDailyLine,
  parseCleanupSummary,
  describeCleared,
  lanesIgnoringHold,
  addSample,
  resetSamples,
  resetTally,
  SAMPLES_KEPT,
  sizeBytes,
  addToTally,
  describeTally,
};
