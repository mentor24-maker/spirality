'use strict';

/**
 * STOP AT A USAGE CUTOFF, NOT AT THE WALL (SP-647).
 *
 * WHY THIS EXISTS (Dane, 2026-12-18): "We need to stop the loop when the
 * current account reaches 95% usage." The lanes only learned of a limit when
 * Claude refused a pass, at 100 percent, which leaves nothing on the account
 * for Dane's own sessions. Claude Code reports the account's usage on every
 * run: with `--output-format stream-json --verbose` it prints a
 * `rate_limit_event` line whose `rate_limit_info.unifiedWindows` holds the
 * five-hour and seven-day windows, each `{ utilization: 0..1, resetsAt:
 * <epoch seconds> }`. scripts/lib/usageProbe.mjs makes one tiny run before
 * each pass and asks this module whether the account is past the cutoff Dane
 * set on the Settings page (`usage.stop-at`, 95 by default; 100 turns the
 * cutoff off, leaving only the limit Claude itself enforces).
 *
 * Past the cutoff in either window, the runner treats the account exactly as
 * if a usage limit had closed a pass (SP-641's account-out): the lanes move
 * to another account with quota, or stand down until the earliest reset.
 *
 * This module is pure: text and a clock in, a verdict out.
 */

const STOP_KEY = 'usage.stop-at';
const DEFAULT_STOP_PCT = 95;
const PCT_RANGE = Object.freeze({ min: 50, max: 100 });

/**
 * The tiny run that makes Claude print its usage report: Haiku, no tools, no
 * MCP servers, no saved session. The lanes' check (usageProbe.mjs) and the
 * Settings page's reading (tracker/accountUsage.mjs) both make it.
 */
const PROBE_ARGS = Object.freeze(['-p', 'Reply with the single word ok.', '--model', 'haiku', '--output-format', 'stream-json', '--verbose',
  '--tools', '', '--strict-mcp-config', '--no-session-persistence']);

/** The windows read, and how a sentence names them. */
const WINDOWS = Object.freeze({ seven_day: 'weekly', five_hour: 'five-hour' });

/** A whole number of percent inside PCT_RANGE, from a settings value, or null. */
function wholePct(value) {
  const text = String(value ?? '').trim();
  if (!/^[0-9]+$/.test(text)) return null;
  const n = Number(text);
  return n >= PCT_RANGE.min && n <= PCT_RANGE.max ? n : null;
}

/**
 * The cutoff from the `settings` command's `name=value` lines:
 * `{ pct, note }`. A missing or bad line is the default, with a note.
 */
function stopPctFrom(text) {
  const key = `${STOP_KEY}=`;
  const line = String(text ?? '').split('\n').map((l) => l.trim()).find((l) => l.startsWith(key));
  if (line == null) return { pct: DEFAULT_STOP_PCT, note: `the tracker's settings have no ${STOP_KEY} line, so the cutoff is ${DEFAULT_STOP_PCT}%` };
  const pct = wholePct(line.slice(key.length));
  if (pct == null) return { pct: DEFAULT_STOP_PCT, note: `the tracker answered ${line}, not a whole number from ${PCT_RANGE.min} to ${PCT_RANGE.max}, so the cutoff is ${DEFAULT_STOP_PCT}%` };
  return { pct, note: '' };
}

/**
 * The usage windows in a stream-json run's output: `[{ window, utilization,
 * resetsAtMs }]`, the last report of each window, or [] when none was printed.
 * Lines that are not JSON, or not a rate_limit_event, are skipped.
 */
function parseUsage(text) {
  const found = new Map();
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('{') || !line.includes('rate_limit_event')) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev?.type !== 'rate_limit_event') continue;
    const info = ev.rate_limit_info || {};
    const windows = info.unifiedWindows && typeof info.unifiedWindows === 'object' ? { ...info.unifiedWindows } : {};
    // An older report names one window at the top level only.
    if (info.rateLimitType && !windows[info.rateLimitType] && info.utilization != null) {
      windows[info.rateLimitType] = { utilization: info.utilization, resetsAt: info.resetsAt };
    }
    for (const [name, w] of Object.entries(windows)) {
      if (!WINDOWS[name]) continue;
      const utilization = Number(w?.utilization);
      const resetsAtMs = Number(w?.resetsAt) * 1000;
      if (!Number.isFinite(utilization) || utilization < 0) continue;
      found.set(name, { window: name, utilization, resetsAtMs: Number.isFinite(resetsAtMs) && resetsAtMs > 0 ? resetsAtMs : null });
    }
  }
  return [...found.values()];
}

const pctText = (u) => `${Math.round(u * 100)}%`;

/**
 * May the pass run on this account?
 *   kind 'under'    yes; `sentence` gives the readings
 *   kind 'over'     no: past the cutoff in `window`; stand the account down
 *                   for `seconds` (to that window's reset; at least 15 minutes
 *                   when the reset is unknown or past, so the probe is asked
 *                   again rather than every few seconds)
 *   kind 'unknown'  the run reported no usage: run as before (failure-open)
 * With both windows over, the one that resets later is named: the account
 * stays over until both have reset.
 */
function usageVerdict({ usage = [], stopPct = DEFAULT_STOP_PCT, nowMs } = {}) {
  if (!usage.length) return { kind: 'unknown', seconds: 0, sentence: 'Claude reported no usage for this account, so the pass runs as before' };
  const readings = usage.map((u) => `${WINDOWS[u.window]} ${pctText(u.utilization)}`).join(', ');
  const cut = Number(stopPct);
  if (!Number.isFinite(cut) || cut >= 100) return { kind: 'under', seconds: 0, sentence: `usage ${readings}; no cutoff below 100%` };
  const over = usage.filter((u) => u.utilization * 100 >= cut);
  if (!over.length) return { kind: 'under', seconds: 0, sentence: `usage ${readings}, under the ${cut}% cutoff` };
  const floor = 15 * 60;
  const secsOf = (u) => (u.resetsAtMs ? Math.ceil((u.resetsAtMs - nowMs) / 1000) : 0);
  const worst = over.reduce((a, b) => (secsOf(b) > secsOf(a) ? b : a));
  const seconds = Math.max(floor, secsOf(worst));
  return {
    kind: 'over',
    window: worst.window,
    seconds,
    sentence: `the account's ${WINDOWS[worst.window]} usage is ${pctText(worst.utilization)}, at or past the ${cut}% cutoff set on the Settings page`,
  };
}

module.exports = {
  STOP_KEY,
  DEFAULT_STOP_PCT,
  PCT_RANGE,
  WINDOWS,
  PROBE_ARGS,
  wholePct,
  stopPctFrom,
  parseUsage,
  usageVerdict,
};
