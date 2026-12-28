/**
 * The Pipeline Status pod's answer (SP-168): for each loop stage on this
 * machine, whether a pass is running now, when the last one started, and
 * when the next is due. GET /pipeline serves it; the Tasks page shows it.
 *
 * It reads the same log files `scripts/install_loop_runner.sh --status`
 * reads, named the way the installer names them (`log_of`):
 * `<logDir>/<projectSlug>-<job>.log`, both from the project config. Only
 * the end of each log is read (they grow without limit), and only times and
 * flags leave here, never a line of log text.
 *
 * The lines it reads, each written by one runner:
 *
 *   ===== 2026-11-09 18:22:34 START /loop-review =====          scripts/loop_runner.sh
 *   ===== 2026-11-13 14:02:10 START /loop-review (model: claude-sonnet-5-5) =====   since SP-239
 *   ===== 2026-11-09 18:25:36 END /loop-review (exit 0 ...) =====
 *   [loop-runner] 18:25:36 sleeping 1800s before the next /loop-review (a wake ends it early)
 *   ===== 2026-11-13 18:55:40 SKIP /loop-review (no work: no ticket in In review; Claude not started) =====   SP-292
 *   ===== 2026-11-09 18:37:36 START relay — <repo> =====       scripts/run_relay.sh
 *   ===== 2026-11-09 18:37:52 END relay — pass complete ... =====
 *
 * A lane's next pass is its last "sleeping" line's time plus its seconds;
 * that line carries a time of day only, so its date is the date of the
 * dated line before it (the next day if the clock went past midnight). The
 * relay has no such line: launchd starts it on a one-minute tick and a tick
 * runs a pass once its wake time is up (scripts/run_relay.sh, SP-236), so its
 * next pass is its last start plus the wake time its tick goes by, the one
 * it keeps in `<logDir>/<projectSlug>-relay.interval` (the default in
 * scripts/lib/loopSchedule.mjs until it has read one).
 *
 * Each stage also carries the wake time set on the Settings page (`set`,
 * SP-224) and the one the job last actually used (`used`): a lane's newest
 * sleeping line, the relay's kept wake time. They differ for a while after a
 * change, until the job's next pass reads the new value; until then the
 * next run shown is when the job will really wake, on the value it is using.
 *
 * A lane's START line names the model its pass ran on (SP-239): `model` is
 * the newest START's, an id or `default` (Claude's default), and null when
 * that line names none (a pass from before SP-239, or the relay, which runs
 * no model). Only a value shaped like a model id leaves here.
 *
 * Log times are this machine's own clock, the one the runners wrote them
 * with; the tracker runs on the same machine, so they are read as local time.
 *
 * A stage is **failing** (SP-218) when its newest FAILING_AFTER finished
 * passes all failed, so the page can say so in its header even when the
 * outage is this machine's own network: the logs are read here, locally. A
 * relay pass failed when its END line's exit is not 0 (scripts/run_relay.sh
 * writes an honest code). A lane's exit is "not a verdict"
 * (scripts/loop_runner.sh), so a lane pass failed when its exit is not 0 or
 * its report, between START and END, has a line starting `FAILED:`. The
 * reason is one of FAILING_REASONS, matched in the newest failed pass's text
 * and never copied from it.
 *
 * A pass can also die without writing its END line at all (SP-468: on
 * 2026-11-30 the Mini's disk filled and every relay pass for 40 minutes died
 * that way, while the Console said "running" and its tiles "Now"). So a
 * START followed by another START with no END between them is a failed pass
 * (it never finished), and a START with no END older than its stall limit
 * (stallAfterOf) is one too: that pass is stuck, not running.
 */
import { closeSync, fstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { intervalOf } from '../scripts/lib/loopSchedule.mjs';
import { earlierCopyOf, readEarlierCopy } from '../lib/logTrim.mjs';

/** The stages the pod shows, in its order, each with the job that runs it. */
export const STAGES = Object.freeze([
  { name: 'Relay', job: 'relay' },
  { name: 'Build', job: 'loop-build' },
  { name: 'Review', job: 'loop-review' },
  { name: 'Intake', job: 'loop-intake' },
]);

/** How much of the end of each log is read. A pass's own report is a few thousand bytes. */
export const TAIL_BYTES = 256 * 1024;

/** The log folder from the project config, with a leading `~/` as the home folder (as scripts/project_config.mjs does). */
export function logFolderOf(logDir, home = homedir()) {
  return /^~(\/|$)/.test(logDir) ? logDir.replace(/^~/, home) : logDir;
}

/** The last `bytes` of `file` as text, starting at a whole line; null when there is no such file. */
export function readTail(file, bytes = TAIL_BYTES) {
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    const { size } = fstatSync(fd);
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const text = buffer.toString('utf8');
    // Cut part way into the file: the first line is a fragment, never read.
    return size > length ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    closeSync(fd);
  }
}

// The end of each earlier copy already read, by path, with the size and time
// it had then: the Console asks every few seconds, and a copy only changes
// once a night, so it is decompressed once per trim, not once per ask.
const earlierSeen = new Map();

/**
 * The end of `log`'s earlier copy (`<log>.1.gz`, left by the nightly trim,
 * SP-485), `tailBytes` of it from a whole line: `{ readable: true, text }`,
 * empty text when there is no copy, or `{ readable: false }` when it is
 * damaged (SP-458). Never throws.
 */
export function readEarlierTail(log, tailBytes = TAIL_BYTES) {
  const copy = earlierCopyOf(log);
  let stamp;
  try {
    const st = statSync(copy);
    stamp = `${st.size}:${st.mtimeMs}:${tailBytes}`;
  } catch (err) {
    earlierSeen.delete(copy);
    if (err?.code === 'ENOENT') return { readable: true, text: '' };
    return { readable: false, why: err?.code || err?.message };
  }
  const seen = earlierSeen.get(copy);
  if (seen && seen.stamp === stamp) return seen.read;
  const read = readEarlierCopy(log, { tailBytes });
  earlierSeen.set(copy, { stamp, read });
  return read;
}

/** Failed passes in a row that make a stage failing: 30 minutes of the relay, 90 of a lane. */
export const FAILING_AFTER = 3;

/** The words the page may say about a failing stage: the only text from a pass that leaves here. */
export const FAILING_REASONS = Object.freeze({
  offline: "can't reach the internet",
  failing: 'keeps failing',
  // Its passes start and die before they write an END line (SP-468).
  unfinished: 'keeps stopping before its passes finish',
  // One pass started and has run far past its stall limit (SP-468).
  stalled: 'is stuck partway through a pass',
  // Claude refused the pass: the account's usage limit is spent (SP-580).
  usageLimit: 'is out of its Claude usage limit',
});

/**
 * How many of a lane's wake times a pass may run before it counts as stuck
 * (SP-468). A lane runs its pass and then sleeps, so a pass longer than one
 * wake time is normal; six is far past any healthy pass of a lane on its
 * default half hour.
 */
export const STALL_INTERVALS = 6;

/**
 * The shortest stall limit for a lane, in seconds, whatever its wake time
 * (SP-468). A lane's pass may run up to its time limit, two hours by default
 * (LOOP_PASS_LIMIT_SECONDS in scripts/loop_runner.sh), so a lane set to wake
 * every minute must still not call a long build stuck: three hours leaves the
 * runner time to stop it and write its END.
 */
export const STALL_FLOOR = 3 * 3600;

/**
 * The relay's stall limit, in seconds (SP-468). A relay pass is cut off at
 * its own time limit, 480 seconds by default (RELAY_PASS_LIMIT_SECONDS in
 * scripts/run_relay.sh), and a healthy one takes about two minutes, whatever
 * its wake time. So a relay START with no END after fifteen minutes is a pass
 * that died: nearly twice the limit, room for the runner to stop it and write
 * its END. On 2026-11-30 an hour's limit kept "Relay: running" up for the
 * whole 40-minute outage; this one flags it within a quarter of an hour.
 */
export const RELAY_STALL_AFTER = 15 * 60;

/**
 * Seconds a pass of `job` may go without an END line before it is stuck: the
 * relay's RELAY_STALL_AFTER, or for a lane STALL_INTERVALS of its wake time
 * (`interval`, else its default) and never less than STALL_FLOOR.
 */
export function stallAfterOf(job, interval) {
  if (job === 'relay') return RELAY_STALL_AFTER;
  const every = Number.isFinite(interval) && interval > 0 ? interval : intervalOf(job);
  return Math.max(STALL_INTERVALS * every, STALL_FLOOR);
}

/** A name lookup that failed: the machine has lost its connection (or its DNS). */
const NO_INTERNET = /Could not resolve host|ENOTFOUND|getaddrinfo/;
/**
 * Claude's own line when the account's usage limit is spent (SP-580):
 * "You've hit your weekly limit · resets 4pm (America/Denver)", or
 * "resets Dec 5 at 4pm". Only the reset time in that fixed shape is kept,
 * so nothing else a pass printed leaves this module.
 */
const USAGE_LIMIT = /You've hit your (?:[a-z0-9-]+ )?limit\b.*?\bresets ((?:[A-Z][a-z]{2} \d{1,2} at )?\d{1,2}(?::\d{2})?[ap]m)\b/;
/** A lane's report line that says a step failed (the skills print it). */
const REPORT_FAILED = /^FAILED:/;

// SKIP (SP-292): a lane pass the runner's work check found nothing for, with
// no Claude session. Not a pass: it only dates the sleeping lines after it.
const DATED = /^===== (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) (START|END|SKIP) (\S+)/;
const EXIT = /\(exit (\d+)/;
// The model a lane's START line names (SP-239): `default` or an id, nothing else.
const MODEL = /\(model: ([a-z0-9.-]{1,60})(?:, [^)]{0,100})?\)/;
// The runner adds "(a wake ends it early)" after the lane's name (SP-219).
const SLEEPING = /^\[loop-runner\] (\d{2}):(\d{2}):(\d{2}) sleeping (\d+)s before the next \/(\S+)(?: .*)?$/;

/** The job a START or END line names: `/loop-build` or `relay`. */
const jobOf = (word) => word.replace(/^\//, '');

/**
 * What a log's last lines say about `job`: `{ logged, running, lastStart,
 * lastEnd, lastExit, interval, nextDue, failing, failedPasses, failingSince,
 * failingReason }`, times as Date objects or null.
 * `lastEnd` and `lastExit` are the newest END line's time and exit code
 * (while a pass runs, the one before it); the code is the number in its
 * "(exit N)", null when it has none. `interval` (seconds) is how often the
 * job wakes: the newest sleeping line's own seconds (a lane), else the one
 * given (the relay, which has no such line). `slept` is that sleeping
 * line's seconds alone, null when none is in view. `model` is the model
 * the newest START line names, null when it names none.
 *
 * `failedPasses` counts the newest finished passes that failed, one after
 * another (a pass under way neither adds to it nor breaks it), and
 * `failingSince` is when the first of them started (its END, when its START
 * is out of view). `failing` is that count reaching FAILING_AFTER, and only
 * then is `failingReason` one of FAILING_REASONS rather than null.
 *
 * A START with another START after it and no END between is a finished,
 * failed pass: it died (SP-468). A START with no END that is older than
 * stallAfterOf at `now` (milliseconds, given so a test can fix the clock) is
 * stuck: a failed pass too, `running` false, `nextDue` null (nothing is due
 * while it holds the job), and the stage failing on its own, reason
 * `stalled`. And while the passes before it keep dying unfinished, a fresh
 * START is not taken as a pass under way: those did not finish either, so
 * `running` is false and the Console stops saying "Now".
 */
export function readStage(text, job, { interval = null, now = Date.now() } = {}) {
  let lastStart = null;
  let lastEnd = null;
  let model = null;
  let sleep = null;
  let lastDated = null;
  let index = 0;
  // The passes in view, oldest first: when each started, and whether it failed and why.
  const passes = [];
  let open = null; // the pass between its START and its END
  for (const line of String(text ?? '').split('\n')) {
    index += 1;
    const dated = DATED.exec(line);
    if (dated) {
      const [, y, mo, d, h, mi, s, kind, word] = dated;
      const at = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
      lastDated = at;
      if (jobOf(word) !== job || kind === 'SKIP') continue;
      if (kind === 'START') {
        // A START with the last one still open: that pass died before its END (SP-468).
        if (open) passes.push({ start: open.start, failed: true, offline: open.offline, limit: open.limit, unfinished: true });
        lastStart = { at, index };
        model = MODEL.exec(line)?.[1] ?? null;
        open = { start: at, reportFailed: false, offline: false, limit: null };
      } else {
        const code = EXIT.exec(line);
        lastEnd = { at, index, exit: code ? Number(code[1]) : null };
        const pass = open ?? { start: null, reportFailed: false, offline: false, limit: null };
        const badExit = lastEnd.exit != null && lastEnd.exit !== 0;
        passes.push({ start: pass.start ?? at, failed: badExit || (job !== 'relay' && pass.reportFailed), offline: pass.offline, limit: pass.limit });
        open = null;
      }
      continue;
    }
    if (open) {
      if (REPORT_FAILED.test(line)) open.reportFailed = true;
      if (NO_INTERNET.test(line)) open.offline = true;
      const limit = USAGE_LIMIT.exec(line);
      if (limit) open.limit = limit[1];
    }
    const sleeping = SLEEPING.exec(line);
    if (sleeping && sleeping[5] === job && lastDated) {
      const [, h, mi, s, seconds] = sleeping;
      const at = new Date(lastDated);
      at.setHours(Number(h), Number(mi), Number(s), 0);
      if (at < lastDated) at.setDate(at.getDate() + 1);
      sleep = { at, seconds: Number(seconds), index };
    }
  }
  const every = sleep ? sleep.seconds : interval;
  // The pass still open: stuck once it has gone past its stall limit (SP-468).
  const stalled = Boolean(open) && now - open.start.getTime() > stallAfterOf(job, every) * 1000;
  if (stalled) passes.push({ start: open.start, failed: true, offline: open.offline, limit: open.limit, unfinished: true, stalled: true });
  let failedPasses = 0;
  while (failedPasses < passes.length && passes[passes.length - 1 - failedPasses].failed) failedPasses += 1;
  const failing = failedPasses >= FAILING_AFTER || stalled;
  const newest = passes[passes.length - 1];
  const reason = () => {
    if (newest.offline) return FAILING_REASONS.offline;
    if (newest.stalled) return FAILING_REASONS.stalled;
    if (newest.unfinished) return FAILING_REASONS.unfinished;
    if (newest.limit) return FAILING_REASONS.usageLimit;
    return FAILING_REASONS.failing;
  };
  const health = {
    failing,
    failedPasses,
    failingSince: failedPasses ? passes[passes.length - failedPasses].start : null,
    failingReason: failing ? reason() : null,
    // When Claude said the limit resets, in its own fixed shape (SP-580).
    limitResets: failing && reason() === FAILING_REASONS.usageLimit ? newest.limit : null,
  };
  const slept = sleep ? sleep.seconds : null;
  if (!lastStart && !sleep && !lastEnd) return { logged: false, running: false, lastStart: null, lastEnd: null, lastExit: null, interval: every, slept, nextDue: null, model: null, ...NOT_FAILING };
  // Open and fresh, and not after a run of passes that died unfinished (SP-468).
  const running = Boolean(open) && !stalled && !(failing && newest.unfinished);
  let nextDue = null;
  if (!running && !stalled) {
    if (sleep && sleep.index > (lastStart?.index ?? 0)) nextDue = new Date(sleep.at.getTime() + sleep.seconds * 1000);
    else if (interval != null && lastStart) nextDue = new Date(lastStart.at.getTime() + interval * 1000);
  }
  return { logged: true, running, lastStart: lastStart?.at ?? null, lastEnd: lastEnd?.at ?? null, lastExit: lastEnd?.exit ?? null, interval: every, slept, nextDue, model, ...health };
}

/** A stage with nothing failing, or nothing known: the health fields' quiet values. */
const NOT_FAILING = Object.freeze({ failing: false, failedPasses: 0, failingSince: null, failingReason: null, limitResets: null });

const iso = (d) => (d ? d.toISOString() : null);

/** A whole number of seconds a job could wake on, or null. */
const seconds = (v) => {
  const n = /^[0-9]+$/.test(String(v ?? '').trim()) ? Number(String(v).trim()) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * The wake time the relay's tick goes by (scripts/run_relay.sh), kept beside
 * its log, or null when there is none yet (it then goes by the default).
 */
export function relayIntervalOf(folder, slug) {
  try {
    return seconds(readFileSync(join(folder, `${slug}-relay.interval`), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Whether a stage is paused on the Settings page (SP-237), from the
 * project's pipeline controls (`[{ key, value }]`, tracker/
 * pipelineControls.mjs): 'pipeline' when the whole pipeline is, 'lane' when
 * only this one is, null when neither (or the controls are not known). The
 * same two switches the runners ask before every pass (lib/pipelinePause.js
 * settingsPauseVerdict).
 */
export function pausedBy(controls, job) {
  if (!Array.isArray(controls)) return null;
  const on = (key) => controls.some((c) => c && c.key === key && c.value === 'on');
  if (on('paused')) return 'pipeline';
  if (on(`paused.${job}`)) return 'lane';
  return null;
}

/** How old a held lane's PAUSED line may be and still count: two wakes and five minutes. */
export function heldFreshMs(intervalSeconds) {
  return (2 * Number(intervalSeconds) + 300) * 1000;
}

/**
 * Whether a lane is held for low disk space right now (SP-811), from its log:
 * the reason, or null. Only the runner's own two lines count: its dated
 * `[loop-runner] HH:MM:SS held for disk space: ...` line DIRECTLY followed by
 * its `===== date PAUSED /skill =====` line, so a pass's report that merely
 * says the words (or a held lane's own text) is never read as a hold. Any
 * later dated line (START, SKIP or END; a PAUSED for another reason too)
 * means the hold has lifted: a lane that wakes with room and no work writes a
 * SKIP, never a START.
 */
export function heldForDisk(text, { now = null, maxAgeMs = null } = {}) {
  const lines = String(text ?? '').split('\n');
  const isDated = (l) => /^===== \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} /.test(l);
  let found = null;
  for (let i = 0; i < lines.length - 1; i++) {
    if (/^\[loop-runner\] \d{2}:\d{2}:\d{2} held for disk space/.test(lines[i]) && /^===== \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} PAUSED \//.test(lines[i + 1])) found = i;
  }
  if (found == null) return null;
  if (lines.slice(found + 2).some(isDated)) return null;
  // A hold counts only while its PAUSED line is recent enough for the lane's
  // wake time: a held lane writes a new pair every wake, so an old pair is a
  // lane that died while held, and must fall through to the quiet check.
  if (Number.isFinite(now) && Number.isFinite(maxAgeMs)) {
    const m = /^===== (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) /.exec(lines[found + 1]);
    const at = m ? new Date(`${m[1]}T${m[2]}`).getTime() : NaN;
    if (!Number.isFinite(at) || now - at > maxAgeMs) return null;
  }
  return lines[found].replace(/^\[loop-runner\] \d{2}:\d{2}:\d{2} /, '').replace(/ — not starting.*$/, '').trim();
}

/**
 * GET /pipeline's answer: `{ stages: [{ name, job, logged, running,
 * lastStart, lastEnd, lastExit, interval, set, used, nextDue, failing,
 * failedPasses, failingSince, failingReason, paused, model }] }`, `model`
 * the model the lane's last pass ran on (readStage; null when not known), times as ISO
 * strings, the exit code and the seconds as numbers or null, the reason one
 * of FAILING_REASONS or null, `paused` pausedBy's answer from `controls` (the
 * project's pipeline controls; null leaves every stage unpaused).
 *
 * `wake` is `{ job: seconds }`, the wake times set on the Settings page for
 * this project (wakeTimesOf); a job missing from it is on its default.
 * `set` is that value; `used` the one the job last used (a lane's newest
 * sleeping line, null when none is in view; the relay's kept wake time, or
 * its default); `interval` is how often it wakes now: `used`, else `set`
 * (a lane with no sleeping line in view sleeps the set value next).
 * A stage whose log is
 * missing, or has no pass in it yet, answers `logged: false`; one whose log
 * cannot be read answers that too, with `unreadable: true`. A log with
 * nothing of its job's in it is read after its earlier copy, the
 * `<log>.1.gz` the nightly trim leaves (`readEarlier`, readEarlierTail);
 * a damaged copy is `unreadable` too. One stage never
 * fails the others. `now` (milliseconds) is the clock a pass's stall limit
 * is read against (readStage), given so a test can fix it.
 */
export function pipelineOf({ logDir, slug, lane = slug }, { tailBytes = TAIL_BYTES, wake = {}, controls = null, readEarlier = readEarlierTail, now = Date.now() } = {}) {
  const folder = logFolderOf(logDir);
  return {
    stages: STAGES.map(({ name, job }) => {
      const switched = pausedBy(controls, job);
      const set = seconds(wake?.[job]) ?? intervalOf(job);
      // The relay's next start comes from the wake time its tick goes by; the lanes write theirs as a sleeping line.
      const relayUsed = job === 'relay' ? (relayIntervalOf(folder, lane) ?? intervalOf(job)) : null;
      const log = join(folder, `${lane}-${job}.log`);
      const unreadable = { name, job, logged: false, running: false, lastStart: null, lastEnd: null, lastExit: null, interval: relayUsed ?? set, set, used: relayUsed, nextDue: null, ...NOT_FAILING, paused: switched, held: null, model: null, unreadable: true };
      let text;
      try {
        text = readTail(log, tailBytes);
      } catch {
        return unreadable;
      }
      let stage = readStage(text, job, { interval: relayUsed ?? set, now });
      // A lane held for low disk space is paused in the Console's eyes, with
      // the reason (SP-811); a switch on the Settings page still wins.
      const held = job === 'relay' ? null : heldForDisk(text, { now, maxAgeMs: heldFreshMs(relayUsed ?? set) });
      const paused = switched ?? (held ? 'disk' : null);
      if (!stage.logged) {
        // Nothing of this job's in the log: the nightly trim may just have
        // emptied it, so its last pass is in the earlier copy (SP-458).
        const earlier = readEarlier(log, tailBytes);
        if (!earlier.readable) return unreadable;
        if (earlier.text) {
          const joined = text ? `${earlier.text.replace(/\n?$/, '\n')}${text}` : earlier.text;
          stage = readStage(joined, job, { interval: relayUsed ?? set, now });
        }
      }
      const used = job === 'relay' ? relayUsed : stage.slept;
      return {
        name, job, logged: stage.logged, running: stage.running,
        lastStart: iso(stage.lastStart), lastEnd: iso(stage.lastEnd), lastExit: stage.lastExit,
        interval: used ?? set, set, used,
        nextDue: iso(stage.nextDue),
        failing: stage.failing, failedPasses: stage.failedPasses,
        failingSince: iso(stage.failingSince), failingReason: stage.failingReason, limitResets: stage.limitResets ?? null,
        paused,
        held,
        model: stage.model,
      };
    }),
  };
}

/**
 * The wake times set on the Settings page for `slug`, as pipelineOf takes
 * them: `{ job: seconds }` from the store's pipeline controls, `{}` when the
 * project is not in this tracker (every job then on its default).
 */
export function wakeTimesOf(store, slug) {
  if (!slug || !store.getProject(slug)) return {};
  const out = {};
  for (const c of store.pipelineSettings(slug)) {
    if (c.key.startsWith('wake.')) out[c.key.slice('wake.'.length)] = Number(c.value);
  }
  return out;
}
