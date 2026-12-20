'use strict';

/**
 * Memory: saying on the bus when the machine's available memory runs low
 * (SP-525).
 *
 * WHY THIS EXISTS. The Mini froze and restarted itself three times in ten days
 * (docs/MINI_CRASHES.md), and memory pressure is the likeliest cause: about
 * 14 MB free of 16 GB in both crash snapshots. Disk space has had a watch
 * since SP-447; memory, the one resource nothing watched, now has the same,
 * so the Mini says so before it freezes instead of after. The heartbeat
 * (scripts/heartbeat.mjs) reads the number and this module decides what it
 * means and what to post. It only tells: no job is stopped or restarted.
 *
 * THE READING is the share of memory the system counts as available, in
 * percent (`sysctl -n kern.memorystatus_level`, the number `memory_pressure`
 * prints as "System-wide memory free percentage"). Raw free pages are not
 * used: macOS keeps them near zero on purpose, so they would alarm all day.
 *
 * TWO LIMITS, SET ON THE SETTINGS PAGE (tracker/pipelineControls.mjs, the
 * Memory group): below the warning limit the bus gets a warning; below the
 * alarm limit, a post starting `ALARM:` (which the tracker texts). Each level
 * is said at most once every 6 hours (the heartbeat's own repost rule), and
 * one closing line says when memory is back above the warning limit.
 *
 * FOUR ANSWERS, NEVER TWO (DOCTRINE 3.11): ok, low, critical, and unknown
 * (the read failed). An unknown reading is never "fine": it is printed as
 * "cannot tell" and posts nothing, and changes no record.
 *
 * Pure: nothing here touches the machine, the network or the clock; the
 * caller passes in what it read. No machine, project or folder is named here
 * (CLAUDE.md engineering rule 2): the host name comes in from the caller.
 */

/** The Settings page's two controls, and their defaults (kept in step with tracker/pipelineControls.mjs). */
const WARN_KEY = 'memory.warn-pct';
const ALARM_KEY = 'memory.alarm-pct';
const DEFAULT_WARN_PCT = 20;
const DEFAULT_ALARM_PCT = 10;
const PCT_RANGE = Object.freeze({ min: 1, max: 99 });

/** One post per level per 6 hours while it stays there: the heartbeat's own rule (lib/heartbeat.js REPOST_EVERY_MS). */
const REPOST_EVERY_MS = 6 * 60 * 60 * 1000;

const LEVELS = Object.freeze(['ok', 'low', 'critical', 'unknown']);

/** A whole number of percent inside PCT_RANGE, from a settings value, or null. */
function wholePct(value) {
  const text = String(value ?? '').trim();
  if (!/^[0-9]+$/.test(text)) return null;
  const n = Number(text);
  return n >= PCT_RANGE.min && n <= PCT_RANGE.max ? n : null;
}

/**
 * The two limits from the `settings` command's `name=value` lines:
 * `{ warnPct, alarmPct, from, problem }`. `from` is 'the Settings page' when
 * both were read and make sense; otherwise both are the defaults, `from` is
 * 'the defaults', and `problem` says why in words. `settings` is
 * `{ ok, text }` or `{ ok: false, why }`.
 */
function limitsFrom(settings) {
  const defaults = (problem) => ({ warnPct: DEFAULT_WARN_PCT, alarmPct: DEFAULT_ALARM_PCT, from: 'the defaults', problem });
  if (!settings || !settings.ok) return defaults(`the Settings page could not be read${settings && settings.why ? ` (${settings.why})` : ''}`);
  const lines = String(settings.text ?? '').split('\n').map((l) => l.trim());
  const valueOf = (key) => {
    const line = lines.find((l) => l.startsWith(`${key}=`));
    return line == null ? undefined : line.slice(key.length + 1);
  };
  const rawWarn = valueOf(WARN_KEY);
  const rawAlarm = valueOf(ALARM_KEY);
  if (rawWarn === undefined || rawAlarm === undefined) return defaults(`the Settings page has no ${rawWarn === undefined ? WARN_KEY : ALARM_KEY} line`);
  const warnPct = wholePct(rawWarn);
  const alarmPct = wholePct(rawAlarm);
  if (warnPct == null) return defaults(`the Settings page answered ${WARN_KEY}=${rawWarn}, not a whole number from ${PCT_RANGE.min} to ${PCT_RANGE.max}`);
  if (alarmPct == null) return defaults(`the Settings page answered ${ALARM_KEY}=${rawAlarm}, not a whole number from ${PCT_RANGE.min} to ${PCT_RANGE.max}`);
  if (alarmPct >= warnPct) return defaults(`the Settings page's alarm limit (${alarmPct}%) is not below its warning limit (${warnPct}%)`);
  return { warnPct, alarmPct, from: 'the Settings page', problem: null };
}

/**
 * The reading from the two commands' output: `{ ok, availablePct, swap }` or
 * `{ ok: false, why }`. `levelText` is what `sysctl -n kern.memorystatus_level`
 * printed; `swapText` is what `sysctl -n vm.swapusage` printed (kept as the
 * system wrote it, for context only; a swap read that fails does not fail the
 * reading).
 */
function parseReading({ levelText, swapText = '' } = {}) {
  const text = String(levelText ?? '').trim();
  if (!/^[0-9]+$/.test(text)) return { ok: false, why: `the memory read gave ${text ? `"${text.slice(0, 40)}"` : 'nothing'}, not a whole number` };
  const availablePct = Number(text);
  if (availablePct > 100) return { ok: false, why: `the memory read gave ${availablePct}%, which cannot be right` };
  const used = /used\s*=\s*([0-9.]+)([KMGT])/i.exec(String(swapText ?? ''));
  return { ok: true, availablePct, swap: used ? `${used[1]} ${used[2].toUpperCase()}B` : null };
}

/**
 * Where available memory stands: 'ok' (at or above the warning limit), 'low'
 * (below it), 'critical' (below the alarm limit) or 'unknown' (the read
 * failed, or gave a number that cannot be right).
 */
function memoryLevel(reading, { warnPct, alarmPct }) {
  if (!reading || !reading.ok) return 'unknown';
  const p = reading.availablePct;
  if (!Number.isFinite(p) || p < 0 || p > 100) return 'unknown';
  if (p < alarmPct) return 'critical';
  if (p < warnPct) return 'low';
  return 'ok';
}

/** Why a reading is unknown, in words. */
function unknownWhy(reading) {
  if (!reading || !reading.ok) return (reading && reading.why) || 'the memory read gave no answer';
  return `the memory read gave ${reading.availablePct}%, which cannot be right`;
}

/**
 * The one `memory:` line the heartbeat prints on every run, e.g.
 * `memory: 34% available (warning below 20%, alarm below 10%), swap 1.2 GB used: ok`.
 * A failed read is `memory: cannot tell (<why>)`, never fine.
 */
function memoryLine(reading, limits) {
  const level = memoryLevel(reading, limits);
  const from = limits.problem ? ` (limits are the defaults: ${limits.problem})` : '';
  if (level === 'unknown') return `memory: cannot tell (${unknownWhy(reading)})${from}`;
  const word = level === 'critical' ? 'ALARM' : level === 'low' ? 'LOW' : 'ok';
  const swap = reading.swap ? `, swap ${reading.swap} used` : '';
  return `memory: ${reading.availablePct}% available (warning below ${limits.warnPct}%, alarm below ${limits.alarmPct}%)${swap}: ${word}${from}`;
}

/** The bus post for a level: a warning for 'low', an `ALARM:` for 'critical'. */
function renderLevelPost({ level, reading, limits, host }) {
  const swap = reading.swap ? ` Swap in use: ${reading.swap}.` : '';
  const hours = Math.round(REPOST_EVERY_MS / 3600000);
  const head = level === 'critical'
    ? `ALARM: the memory on ${host} is nearly used up: ${reading.availablePct}% available, below the alarm limit of ${limits.alarmPct}%.`
    : `**Memory is low on ${host}: ${reading.availablePct}% available**, below the warning limit of ${limits.warnPct}%.`;
  const body = `The Mini has frozen and restarted itself before with memory this short (docs/MINI_CRASHES.md).${swap} Nothing has been stopped; this only tells you. The once-a-minute memory recorder's log holds the picture of what is using it.`;
  const repeat = `_Said at most once every ${hours} hours at this level, until available memory is back above ${limits.warnPct}%. The limits are on the Settings page, under Memory._`;
  return [head, '', body, '', repeat].join('\n');
}

/** The closing line once available memory is back above the warning limit. */
function renderRecoveredPost({ reading, limits, host }) {
  return `**Memory on ${host} is back above the warning limit:** ${reading.availablePct}% available (warning below ${limits.warnPct}%).`;
}

/** A record as stored, or an empty one: `{ low, critical, open }`. Anything unreadable starts empty. */
function readRecord(text) {
  const empty = { low: null, critical: null, open: false };
  if (!String(text ?? '').trim()) return empty;
  try {
    const r = JSON.parse(text);
    const iso = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);
    return { low: iso(r && r.low), critical: iso(r && r.critical), open: Boolean(r && r.open) };
  } catch {
    return empty;
  }
}

/**
 * What to post this run, from the level and the record of what was said:
 * `{ post, next, why }`. `post` is 'low', 'critical', 'recovered' or null;
 * `next` is the record to keep once the post has landed (and only then: a
 * post that did not land must not silence the next try).
 *
 * - unknown: nothing, record unchanged.
 * - ok: one closing line while a warning stands; the times are kept, so
 *   memory hovering at the limit is said at most once per level per 6 hours.
 * - low / critical: said when that level was not said in the last 6 hours.
 */
function planMemoryPost({ level, record, now, everyMs = REPOST_EVERY_MS }) {
  const r = { low: null, critical: null, open: false, ...(record || {}) };
  if (level === 'unknown') return { post: null, next: r, why: 'the memory could not be read, so nothing is said' };
  if (level === 'ok') {
    if (!r.open) return { post: null, next: r, why: 'available memory is above the warning limit' };
    return { post: 'recovered', next: { ...r, open: false }, why: 'available memory is back above the warning limit' };
  }
  const last = r[level];
  const then = last ? Date.parse(last) : NaN;
  if (Number.isFinite(then) && now >= then && now - then < everyMs) {
    return { post: null, next: r, why: `already said at ${last}; not again until ${Math.round(everyMs / 3600000)} hours after that` };
  }
  return {
    post: level,
    next: { ...r, [level]: new Date(now).toISOString(), open: true },
    why: level === 'critical' ? 'available memory is below the alarm limit' : 'available memory is below the warning limit',
  };
}

module.exports = {
  WARN_KEY,
  ALARM_KEY,
  DEFAULT_WARN_PCT,
  DEFAULT_ALARM_PCT,
  PCT_RANGE,
  REPOST_EVERY_MS,
  LEVELS,
  limitsFrom,
  parseReading,
  memoryLevel,
  memoryLine,
  renderLevelPost,
  renderRecoveredPost,
  readRecord,
  planMemoryPost,
};
