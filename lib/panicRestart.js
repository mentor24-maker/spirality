'use strict';

/**
 * Panic restarts: saying on the bus when the Mini restarted after a kernel
 * panic (SP-512).
 *
 * WHY THIS EXISTS. The Mini restarted itself after a watchdog panic on
 * 2026-12-06 and nobody was told; Dane found out because Colima had not come
 * back. macOS leaves one report per panic in /Library/Logs/DiagnosticReports/
 * (`panic-full-2026-12-06-073743.0002.panic`). The heartbeat
 * (scripts/heartbeat.mjs) reads that folder on every relay pass and this
 * module decides which reports are new and what to say about each.
 *
 * A REPORT IS TOLD ONCE. A stamp beside the lane logs holds the name of the
 * newest report already told; later runs post only reports whose name sorts
 * after it (the name starts with its date and time). With no stamp yet, a
 * report older than 7 days is not told (the first run after this ships must
 * not page weeks late), and one from the last 7 days is.
 *
 * FOUR ANSWERS, NEVER TWO (DOCTRINE 3.11): new reports, none, an old report
 * skipped, and cannot tell (the folder could not be read). An unreadable
 * folder is never "none".
 *
 * Pure: nothing here touches the disk, the network or the clock; the caller
 * passes in what it read. No machine, project or folder is named here
 * (CLAUDE.md engineering rule 2).
 */

/** Without a stamp, a report older than this is not told. */
const FIRST_RUN_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** How much of the panic string the post carries. */
const REASON_MAX = 200;

const NAME_RE = /^panic-full-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})(?:\.\d+)?\.panic$/;

/** True for a panic report's file name. */
function isPanicName(name) {
  return NAME_RE.test(String(name || ''));
}

/**
 * The time in a report's file name, in ms (the name is in the machine's own
 * local time), or null for a name that is not a panic report's.
 */
function nameTimeMs(name) {
  const m = NAME_RE.exec(String(name || ''));
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  return new Date(y, mo - 1, d, h, mi, s).getTime();
}

/** The panic report names in `names`, oldest first. */
function panicNames(names) {
  return (names || []).filter(isPanicName).sort();
}

/**
 * What a report says: `{ at, reason }`. The first line of the file is a JSON
 * header with a `timestamp` ("2026-12-06 07:37:43.00 -0700"); the rest is a
 * JSON object whose `panicString` starts "panic(cpu 0 caller 0x...): <reason>".
 * `at` is ms, or null when the header cannot be read; `reason` is the first
 * line of the panic string without its "panic(...): " prefix, or null.
 */
function readReport(text) {
  const body = String(text || '');
  const nl = body.indexOf('\n');
  const head = nl < 0 ? body : body.slice(0, nl);
  const rest = nl < 0 ? '' : body.slice(nl + 1);
  let at = null;
  try {
    const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.\d+)? ([+-])(\d{2})(\d{2})$/.exec(String(JSON.parse(head).timestamp || ''));
    if (m) {
      const ms = Date.parse(`${m[1]}T${m[2]}${m[3]}${m[4]}:${m[5]}`);
      if (Number.isFinite(ms)) at = ms;
    }
  } catch { /* no usable header */ }
  let reason = null;
  let string = null;
  try { string = JSON.parse(rest).panicString; } catch { /* the body is not one JSON object */ }
  if (typeof string !== 'string') {
    const m = /"panicString"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(rest);
    if (m) string = m[1].replace(/\\n[\s\S]*$/, '').replace(/\\(.)/g, '$1');
  }
  if (typeof string === 'string') {
    const first = string.split('\n')[0].replace(/^panic\([^)]*\):\s*/, '').trim();
    if (first) reason = first.length > REASON_MAX ? `${first.slice(0, REASON_MAX - 1)}…` : first;
  }
  return { at, reason };
}

/**
 * Which reports to tell, oldest first.
 *
 *   names  the folder's file names
 *   last   the newest report name already told, or '' for none
 *   now    ms
 *
 * Answers `{ tell: [names], newest }`: `newest` is the newest panic report
 * name present (what the stamp should hold once all of `tell` is told, even
 * when `tell` is empty because every report was older than 7 days), or ''.
 */
function planPanicTells({ names, last = '', now }) {
  const all = panicNames(names);
  const newest = all.length ? all[all.length - 1] : '';
  const stamp = String(last || '').trim();
  const tell = all.filter((n) => {
    if (stamp) return n > stamp;
    return now - nameTimeMs(n) <= FIRST_RUN_WINDOW_MS;
  });
  return { tell, newest };
}

/** The bus line for one report. `when` renders ms in Mountain time. */
function renderPanicPost({ at, reason, host, when }) {
  const hostText = host ? ` (${host})` : '';
  return `ALARM: the Mini restarted after a crash at ${when(at)}: ${reason || 'the report gives no reason'}${hostText}`;
}

/** The one `panic:` line for a plain run. `newest` is `{ name, at, reason }` or null. */
function panicLine({ newest, now, when, ageText }) {
  if (!newest) return 'panic: none';
  const age = ageText(now - newest.at);
  return `panic: newest ${when(newest.at)} (${newest.reason || 'no reason given'}), ${age}`;
}

module.exports = {
  FIRST_RUN_WINDOW_MS,
  isPanicName,
  nameTimeMs,
  panicNames,
  readReport,
  planPanicTells,
  renderPanicPost,
  panicLine,
};
