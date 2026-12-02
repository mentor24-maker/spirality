'use strict';

/**
 * Disk space: saying on the bus when the machine's disk runs low (SP-447).
 *
 * WHY THIS EXISTS. On 2026-11-30 the Mini's disk was 97% full with 6.4 GB
 * left, and nothing watched it. When a disk fills, SQLite writes fail, so the
 * tracker, every lane, `npm ci` and the nightly backup all stop together, and
 * nothing says why. The heartbeat (scripts/heartbeat.mjs) already runs on
 * every relay pass; it now reads free space too and this module decides what
 * that means and what to post.
 *
 * TWO LIMITS, SET ON THE SETTINGS PAGE (tracker/pipelineControls.mjs, the
 * Disk Space group): below the warning limit the bus gets a warning; below
 * the alarm limit, a post starting `ALARM:` (which the tracker texts). Each
 * level is said at most once every 6 hours (the heartbeat's own repost rule),
 * and one closing line says when space is back above the warning limit.
 *
 * A DISK STILL FILLING IS SAID AGAIN (SP-475). On 2026-12-01 the ALARM was
 * said once at 4.2 GB free and the 6-hour rule kept it quiet while free space
 * fell to 0.3 GB. So below the alarm limit the ALARM is said again, however
 * recently, whenever free space has halved since the last ALARM; and under
 * 1 GB a last level, `stopping`, is said at once whatever was said before.
 *
 * FIVE ANSWERS, NEVER TWO (DOCTRINE 3.11): ok, low, critical, stopping, and
 * unknown (the free-space read failed). An unknown reading is never "fine":
 * it is printed as "cannot tell" and posts nothing, and changes no record.
 *
 * GB here is 1024 x 1024 x 1024 bytes, the unit `df -h` prints, so the
 * heartbeat's numbers match the ones a person reads off `df`.
 *
 * Pure: nothing here touches the disk, the network or the clock; the caller
 * passes in what it read. No machine, project or folder is named here
 * (CLAUDE.md engineering rule 2): the host name comes in from the caller.
 */

const GB = 1024 * 1024 * 1024;

/** The Settings page's two controls, and their defaults (kept in step with tracker/pipelineControls.mjs). */
const WARN_KEY = 'disk.warn-gb';
const ALARM_KEY = 'disk.alarm-gb';
const DEFAULT_WARN_GB = 20;
const DEFAULT_ALARM_GB = 5;
const GB_RANGE = Object.freeze({ min: 1, max: 1000 });

/** One post per level per 6 hours while it stays there: the heartbeat's own rule (lib/heartbeat.js REPOST_EVERY_MS). */
const REPOST_EVERY_MS = 6 * 60 * 60 * 1000;

/**
 * Below the alarm limit, the ALARM is said again, even inside the 6 hours,
 * once free space is at or below this share of the free space at the last
 * ALARM (SP-475). Halving, not a fixed step, so the repeats come closer
 * together in GB as the disk nears empty, which is when they matter: from
 * the 5 GB default that is at most about four more ALARMs before the last
 * level below, not one every relay wake.
 */
const ALARM_AGAIN_AT_SHARE = 0.5;

/**
 * Under this much free space the disk is at the last level, `stopping`: at
 * the rate a lane writes logs, worktrees and `npm ci` caches, 1 GB lasts
 * minutes, and at zero the tracker's database writes fail and every lane
 * stops. Said at once on reaching it, then at most every 6 hours (SP-475).
 * Not a Settings page control: it is the floor below every alarm limit the
 * page allows (GB_RANGE.min is 1).
 */
const STOPPING_BELOW_GB = 1;

const LEVELS = Object.freeze(['ok', 'low', 'critical', 'stopping', 'unknown']);

/** Bytes as GB with one decimal under 100 ("6.4 GB") and none above ("228 GB"). */
function gbText(bytes) {
  const gb = bytes / GB;
  return gb < 100 ? `${(Math.round(gb * 10) / 10).toFixed(1)} GB` : `${Math.round(gb)} GB`;
}

/** A whole number of GB inside GB_RANGE, from a settings value, or null. */
function wholeGb(value) {
  const text = String(value ?? '').trim();
  if (!/^[0-9]+$/.test(text)) return null;
  const n = Number(text);
  return n >= GB_RANGE.min && n <= GB_RANGE.max ? n : null;
}

/**
 * The two limits from the `settings` command's `name=value` lines:
 * `{ warnGb, alarmGb, from, problem }`. `from` is 'the Settings page' when
 * both were read and make sense; otherwise both are the defaults, `from` is
 * 'the defaults', and `problem` says why in words (the read failed, a line is
 * missing or out of range, or the alarm limit is not below the warning one).
 * `settings` is `{ ok, text }` or `{ ok: false, why }`.
 */
function limitsFrom(settings) {
  const defaults = (problem) => ({ warnGb: DEFAULT_WARN_GB, alarmGb: DEFAULT_ALARM_GB, from: 'the defaults', problem });
  if (!settings || !settings.ok) return defaults(`the Settings page could not be read${settings && settings.why ? ` (${settings.why})` : ''}`);
  const lines = String(settings.text ?? '').split('\n').map((l) => l.trim());
  const valueOf = (key) => {
    const line = lines.find((l) => l.startsWith(`${key}=`));
    return line == null ? undefined : line.slice(key.length + 1);
  };
  const rawWarn = valueOf(WARN_KEY);
  const rawAlarm = valueOf(ALARM_KEY);
  if (rawWarn === undefined || rawAlarm === undefined) return defaults(`the Settings page has no ${rawWarn === undefined ? WARN_KEY : ALARM_KEY} line`);
  const warnGb = wholeGb(rawWarn);
  const alarmGb = wholeGb(rawAlarm);
  if (warnGb == null) return defaults(`the Settings page answered ${WARN_KEY}=${rawWarn}, not a whole number from ${GB_RANGE.min} to ${GB_RANGE.max}`);
  if (alarmGb == null) return defaults(`the Settings page answered ${ALARM_KEY}=${rawAlarm}, not a whole number from ${GB_RANGE.min} to ${GB_RANGE.max}`);
  if (alarmGb >= warnGb) return defaults(`the Settings page's alarm limit (${alarmGb} GB) is not below its warning limit (${warnGb} GB)`);
  return { warnGb, alarmGb, from: 'the Settings page', problem: null };
}

/**
 * Where free space stands: 'ok' (at or above the warning limit), 'low'
 * (below it), 'critical' (below the alarm limit), 'stopping' (under
 * STOPPING_BELOW_GB, and below the alarm limit) or 'unknown' (the read
 * failed, or gave numbers that cannot be right). `reading` is
 * `{ ok: true, freeBytes, totalBytes }` or `{ ok: false, why }`.
 */
function diskLevel(reading, { warnGb, alarmGb }) {
  if (!reading || !reading.ok) return 'unknown';
  const { freeBytes, totalBytes } = reading;
  if (!Number.isFinite(freeBytes) || !Number.isFinite(totalBytes) || freeBytes < 0 || totalBytes <= 0 || freeBytes > totalBytes) return 'unknown';
  if (freeBytes < alarmGb * GB) return freeBytes < STOPPING_BELOW_GB * GB ? 'stopping' : 'critical';
  if (freeBytes < warnGb * GB) return 'low';
  return 'ok';
}

/** Why a reading is unknown, in words. */
function unknownWhy(reading) {
  if (!reading || !reading.ok) return (reading && reading.why) || 'the free-space read gave no answer';
  return `the free-space read gave ${reading.freeBytes} bytes free of ${reading.totalBytes}, which cannot be right`;
}

/**
 * The one `disk:` line the heartbeat prints on every run, e.g.
 * `disk: 6.4 GB free of 228 GB, warning below 20 GB, alarm below 5 GB: LOW`.
 * A failed read is `disk: cannot tell (<why>)`, never fine. When the limits
 * are the defaults because the page could not be used, the line says so.
 */
function diskLine(reading, limits) {
  const level = diskLevel(reading, limits);
  const from = limits.problem ? ` (limits are the defaults: ${limits.problem})` : '';
  if (level === 'unknown') return `disk: cannot tell (${unknownWhy(reading)})${from}`;
  const word = level === 'stopping' ? 'ALARM, about to stop' : level === 'critical' ? 'ALARM' : level === 'low' ? 'LOW' : 'ok';
  return `disk: ${gbText(reading.freeBytes)} free of ${gbText(reading.totalBytes)}, warning below ${limits.warnGb} GB, alarm below ${limits.alarmGb} GB: ${word}${from}`;
}

/** The bus post for a level: a warning for 'low', an `ALARM:` for 'critical' and 'stopping'. */
function renderLevelPost({ level, reading, limits, host, where }) {
  const free = gbText(reading.freeBytes);
  const total = gbText(reading.totalBytes);
  const hours = Math.round(REPOST_EVERY_MS / 3600000);
  const stops = level === 'stopping'
    ? 'At the rate the lanes write, the tracker and every lane stop within minutes: its database writes fail, and `npm ci` and the nightly backup stop with them.'
    : 'When it fills, the tracker\'s database writes fail, and every lane, `npm ci` and the nightly backup stop together.';
  const again = level === 'critical' ? `, and again whenever free space has halved since the last ALARM, however recently` : '';
  const repeat = `_Said at most once every ${hours} hours at this level${again}, until free space is back above ${limits.warnGb} GB. The limits are on the Settings page, under Disk Space._`;
  const head = level === 'stopping'
    ? `ALARM: the disk on ${host} is about to fill: ${free} free of ${total}, under ${STOPPING_BELOW_GB} GB.`
    : level === 'critical'
      ? `ALARM: the disk on ${host} is nearly full: ${free} free of ${total}, below the alarm limit of ${limits.alarmGb} GB.`
      : `**Disk space is low on ${host}: ${free} free of ${total}**, below the warning limit of ${limits.warnGb} GB.`;
  return [head, '', `${stops} (Read on the volume holding ${where}.)`, '', repeat].join('\n');
}

/** The closing line once free space is back above the warning limit. */
function renderRecoveredPost({ reading, limits, host }) {
  return `**Disk space on ${host} is back above the warning limit:** ${gbText(reading.freeBytes)} free of ${gbText(reading.totalBytes)} (warning below ${limits.warnGb} GB).`;
}

/**
 * A record as stored, or an empty one: `{ low, critical, stopping,
 * criticalFreeBytes, open }`. Anything unreadable starts empty. A record
 * kept before SP-475 has no `stopping` or `criticalFreeBytes`: both read as
 * null, so the next critical reading follows the 6-hour rule as before.
 */
function readRecord(text) {
  const empty = { low: null, critical: null, stopping: null, criticalFreeBytes: null, open: false };
  if (!String(text ?? '').trim()) return empty;
  try {
    const r = JSON.parse(text);
    const iso = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);
    const bytes = (v) => (Number.isFinite(v) && v >= 0 ? v : null);
    return {
      low: iso(r && r.low),
      critical: iso(r && r.critical),
      stopping: iso(r && r.stopping),
      criticalFreeBytes: bytes(r && r.criticalFreeBytes),
      open: Boolean(r && r.open),
    };
  } catch {
    return empty;
  }
}

/**
 * What to post this run, from the level, the free bytes read and the record
 * of what was said: `{ post, next, why }`. `post` is 'low', 'critical',
 * 'stopping', 'recovered' or null; `next` is the record to keep once the
 * post has landed (and only then: a post that did not land must not silence
 * the next try). `record` is readRecord's shape: when each level was last
 * said, the free bytes at the last ALARM, and whether a warning stands with
 * no closing line yet.
 *
 * - unknown: nothing, record unchanged.
 * - ok: one closing line while a warning stands; the times are kept, so a
 *   disk hovering at the limit is said at most once per level per 6 hours.
 * - low / stopping: said when that level was not said in the last 6 hours.
 *   A 'stopping' never said in 6 hours is said at once, however recently
 *   the critical ALARM was.
 * - critical: the same, and also said again, however recently, once free
 *   space is at or below half of the free space at the last ALARM (SP-475).
 *
 * Every ALARM (critical or stopping) keeps its free bytes, so the halving
 * is measured from the last ALARM said, whichever level said it.
 */
function planDiskPost({ level, record, now, freeBytes = null, everyMs = REPOST_EVERY_MS }) {
  const r = { low: null, critical: null, stopping: null, criticalFreeBytes: null, open: false, ...(record || {}) };
  if (level === 'unknown') return { post: null, next: r, why: 'the free space could not be read, so nothing is said' };
  if (level === 'ok') {
    if (!r.open) return { post: null, next: r, why: 'free space is above the warning limit' };
    return { post: 'recovered', next: { ...r, open: false }, why: 'free space is back above the warning limit' };
  }
  const alarm = level === 'critical' || level === 'stopping';
  const free = Number.isFinite(freeBytes) && freeBytes >= 0 ? freeBytes : null;
  const againAt = level === 'critical' && Number.isFinite(r.criticalFreeBytes) ? r.criticalFreeBytes * ALARM_AGAIN_AT_SHARE : null;
  const said = (why) => {
    const next = { ...r, [level]: new Date(now).toISOString(), open: true };
    if (alarm) next.criticalFreeBytes = free;
    return { post: level, next, why };
  };
  const reason = level === 'stopping'
    ? `free space is under ${STOPPING_BELOW_GB} GB`
    : level === 'critical' ? 'free space is below the alarm limit' : 'free space is below the warning limit';
  if (againAt != null && free != null && free <= againAt) {
    return said(`free space has halved since the last ALARM (${gbText(r.criticalFreeBytes)} then, ${gbText(free)} now)`);
  }
  const last = r[level];
  const then = last ? Date.parse(last) : NaN;
  if (Number.isFinite(then) && now >= then && now - then < everyMs) {
    const orBelow = againAt != null ? `, or below ${gbText(againAt)}` : '';
    return { post: null, next: r, why: `already said at ${last}; not again until ${Math.round(everyMs / 3600000)} hours after that${orBelow}` };
  }
  return said(reason);
}

module.exports = {
  GB,
  WARN_KEY,
  ALARM_KEY,
  DEFAULT_WARN_GB,
  DEFAULT_ALARM_GB,
  GB_RANGE,
  REPOST_EVERY_MS,
  ALARM_AGAIN_AT_SHARE,
  STOPPING_BELOW_GB,
  LEVELS,
  gbText,
  limitsFrom,
  diskLevel,
  diskLine,
  renderLevelPost,
  renderRecoveredPost,
  readRecord,
  planDiskPost,
};
