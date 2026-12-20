'use strict';

/**
 * Boot recovery: telling Dane which background jobs did not come back after
 * the Mini restarted (SP-513).
 *
 * WHY THIS EXISTS. After the Mini's kernel panic on 2026-12-06 the tracker
 * and every lane came back by themselves, but Colima (the container runtime
 * under StarCaster's and WaveCenter's local databases) did not, and nobody
 * knew for over an hour. The heartbeat (scripts/heartbeat.mjs) now looks at
 * every job in ~/Library/LaunchAgents after a boot and says which ones are
 * down. It only tells; it restarts nothing.
 *
 * A JOB "DID NOT COME BACK" when it is a RunAtLoad job, is not running, and
 * either its last exit was not 0, it never exited at all, or it is not loaded.
 * A job not loaded whose launch file is damaged counts too: nothing can say it
 * was not one, and launchd cannot load it (SP-572).
 * A job that ran and exited 0 is a one-shot that finished: fine. A job
 * without RunAtLoad runs on a schedule: not a boot job, not judged.
 *
 * FOUR ANSWERS, NEVER TWO (DOCTRINE 3.11): back, not back, not a boot job,
 * and cannot tell (the `launchctl print` text did not have the lines this
 * parser needs, so it says so rather than guess: the output differs between
 * macOS versions).
 *
 * WHEN. Once at the first check of a boot (the stamp's boot time differs from
 * the machine's), and once more 15 minutes after boot. One alarm per boot, a
 * later check alarms only for a job it did not already name, and one closing
 * line when every job it named is back.
 *
 * Pure: nothing here touches the disk, the network or the clock. No machine,
 * project or job is named here (CLAUDE.md engineering rule 2).
 */

/** The second look, this long after boot. */
const LATE_CHECK_MS = 15 * 60 * 1000;

/** The boot time, in ms, from `sysctl -n kern.boottime` ("{ sec = 1796572640, usec = 5 } Sun ..."), or null. */
function parseBootTime(text) {
  const m = /\bsec\s*=\s*(\d+)/.exec(String(text || ''));
  if (!m) return null;
  const ms = Number(m[1]) * 1000;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/** Whether a LaunchAgent plist's text sets RunAtLoad to true. */
function plistRunsAtLoad(text) {
  return /<key>RunAtLoad<\/key>\s*<true\s*\/>/.test(String(text || ''));
}

/**
 * Whether the XML `plutil -convert xml1 -o -` made of a launch file is a launch
 * file at all: a dictionary with a Label. A file overwritten with one value
 * lifted out of itself can still be a valid property list (SP-572).
 */
function isLaunchFileXml(xml) {
  const body = String(xml || '');
  return /<plist\b[^>]*>\s*<dict>/.test(body) && /<key>Label<\/key>/.test(body);
}

/**
 * Judge one job from `launchctl print gui/<uid>/<label>`'s text. Answers
 * `{ verdict: 'back' | 'not-back' | 'not-boot' | 'cannot-tell', detail }`.
 * The job's own lines are the ones indented by exactly one tab; deeper ones
 * belong to nested blocks.
 */
function judgeJob(text) {
  const body = String(text || '');
  const state = /^\tstate = (.+)$/m.exec(body);
  if (!state) return { verdict: 'cannot-tell', detail: 'no "state" line in launchctl print' };
  if (state[1].trim() === 'running') return { verdict: 'back', detail: 'running' };
  const props = /^\tproperties = (.*)$/m.exec(body);
  if (!props) return { verdict: 'cannot-tell', detail: 'no "properties" line in launchctl print' };
  if (!/\brunatload\b/i.test(props[1])) return { verdict: 'not-boot', detail: 'not a RunAtLoad job' };
  const exit = /^\tlast exit code = (.+)$/m.exec(body);
  if (!exit) return { verdict: 'cannot-tell', detail: 'no "last exit code" line in launchctl print' };
  const code = exit[1].trim();
  if (code === '0') return { verdict: 'back', detail: 'finished, last exit 0' };
  if (/^\(never exited\)$/i.test(code)) return { verdict: 'not-back', detail: 'never started' };
  if (/^-?\d+$/.test(code)) return { verdict: 'not-back', detail: `last exit ${code}` };
  return { verdict: 'cannot-tell', detail: `last exit code reads "${code.slice(0, 40)}"` };
}

/**
 * The jobs to name. `results` is a list of `{ label, verdict, detail }`
 * (the job's judgement, or the colima check as a `not-back` / `cannot-tell`
 * entry). Answers `{ down: [{label, detail}], unsure: [{label, detail}] }`.
 */
function sortResults(results) {
  const down = [];
  const unsure = [];
  for (const r of results || []) {
    if (r.verdict === 'not-back') down.push({ label: r.label, detail: r.detail });
    else if (r.verdict === 'cannot-tell') unsure.push({ label: r.label, detail: r.detail });
  }
  return { down, unsure };
}

/**
 * Which look this is. `record` is `{ boot, told: [labels], late }` from the
 * stamp (or null). Answers `'first'` (a boot not yet looked at), `'late'`
 * (15 minutes in and not yet looked again) or `'none'`.
 */
function planBootLook({ bootMs, now, record }) {
  if (!record || record.boot !== bootMs) return 'first';
  if (!record.late && now - bootMs >= LATE_CHECK_MS) return 'late';
  return 'none';
}

/** The stamp's text from a record, and back. A stamp that does not read is "no record". */
function renderRecord(record) {
  return JSON.stringify({ boot: record.boot, told: record.told || [], late: !!record.late });
}
function parseRecord(text) {
  try {
    const o = JSON.parse(String(text || ''));
    if (o && Number.isFinite(o.boot)) return { boot: o.boot, told: Array.isArray(o.told) ? o.told.map(String) : [], late: !!o.late };
  } catch { /* no usable record */ }
  return null;
}

const itemText = (i) => `${i.label} (${i.detail})`;

/**
 * What to post for a look. `told` is the labels already named this boot.
 * Answers `{ posts: [text], told: [labels] }`.
 */
function planBootPosts({ look, bootMs, results, told = [], when }) {
  const { down, unsure } = sortResults(results);
  const named = new Set(told);
  const fresh = [
    ...down.map((d) => ({ label: d.label, text: itemText(d) })),
    ...unsure.map((u) => ({ label: u.label, text: `${u.label} (cannot tell: ${u.detail})` })),
  ].filter((f) => !named.has(f.label));
  const posts = [];
  if (fresh.length) {
    posts.push(`ALARM: after the Mini restarted at ${when(bootMs)}, these jobs did not come back: ${fresh.map((f) => f.text).join(', ')}`);
  }
  const still = new Set([...down, ...unsure].map((d) => d.label));
  if (look === 'late' && told.length && !still.size) {
    posts.push(`after the Mini restarted at ${when(bootMs)}, every job named earlier is back: ${told.join(', ')}`);
  }
  return { posts, told: [...new Set([...told, ...fresh.map((f) => f.label)])] };
}

/** The one `after restart:` line for a plain run. */
function bootLine({ bootMs, results, when }) {
  const { down, unsure } = sortResults(results);
  const head = `after restart: the Mini booted ${when(bootMs)}`;
  if (!down.length && !unsure.length) return `${head}; all jobs back`;
  const parts = [];
  if (down.length) parts.push(`not back: ${down.map(itemText).join(', ')}`);
  if (unsure.length) parts.push(`cannot tell: ${unsure.map(itemText).join(', ')}`);
  return `${head}; ${parts.join('; ')}`;
}

module.exports = {
  LATE_CHECK_MS,
  parseBootTime,
  plistRunsAtLoad,
  isLaunchFileXml,
  judgeJob,
  sortResults,
  planBootLook,
  parseRecord,
  renderRecord,
  planBootPosts,
  bootLine,
};
