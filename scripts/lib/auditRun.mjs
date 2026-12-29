#!/usr/bin/env node
/**
 * auditRun.mjs — the parts of an audit run that are not the Claude pass: the
 * one-at-a-time lock, ending a run (the report check, the card, the alarm) and
 * finding a run a restart cut off (SP-862, the third slice of SP-850).
 *
 *   node scripts/lib/auditRun.mjs adopt  --pid <pid>
 *       the run script says it is now the lock's holder
 *   node scripts/lib/auditRun.mjs finish --code <n> [--out <file>] [--usage-limit]
 *       the pass has ended: check the report, hand the ticket to Dane, free the lock
 *   node scripts/lib/auditRun.mjs sweep
 *       a run whose process is gone is marked failed the same way
 *
 * ONE LOCK FOR EVERY PROJECT. The audits spend real quota, so one runs at a
 * time on the Mini: the folder `<Spirality's logDir>/audit.lock` holds one
 * file, `info.json`, naming the project, the level, the report ticket and the
 * process holding it. A holder that is gone is a run cut off. Until the run
 * script adopts the lock it is held by `npm run audit` itself, so the minutes
 * between the two are never read as a cut-off (LAUNCH_GRACE_MS).
 *
 * Every ticket write goes through the door and is read back (CLAUDE.md rule 5);
 * a step that fails says so and exits 1 (rule 6). No project's name, id or path
 * is written here: they come from the lock and the project's own manifest.
 *
 * Exit: 0 done (or nothing to do), 1 a write or read-back failed, 2 asked wrongly.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expandLogDir } from './laneFiles.mjs';

const require = createRequire(import.meta.url);
const A = require('../../lib/auditReport.js');
const posts = require('../../lib/watchdogPosts.js');

const HERE = fileURLToPath(new URL('.', import.meta.url));
export const SPIRALITY_ROOT = resolve(HERE, '..', '..');

/** How long `npm run audit` may hold the lock before the run script adopts it. */
export const LAUNCH_GRACE_MS = 5 * 60_000;

/** How long a lock with no record is left alone, in case it is being taken right now. */
export const EMPTY_LOCK_GRACE_MS = 60_000;

/**
 * How old a lock may get while its ticket cannot be read or marked before it is
 * given up: the longest time limit (6 hours, deep) with a day's margin. A deleted
 * ticket or a moved project folder would otherwise keep every audit out for good.
 */
export const GIVE_UP_AFTER_MS = 30 * 3600_000;

export const lockPath = (logDir) => join(logDir, 'audit.lock');
const infoPath = (logDir) => join(lockPath(logDir), 'info.json');

/** The lock's record, or null when there is no lock (or it holds nothing readable). */
export function readLock(logDir) {
  try { return JSON.parse(readFileSync(infoPath(logDir), 'utf8')); } catch { return null; }
}

/** Is `pid` a live process of this job? A recycled number that is some other program does not count. */
export function realAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  const r = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  return r.status === 0 && /audit/.test(r.stdout);
}

/**
 * Take the lock, atomically (a folder can be made once). Returns { ok: true }
 * or { ok: false, held } naming the record that stands in the way.
 */
export function acquire(logDir, info) {
  mkdirSync(logDir, { recursive: true });
  try {
    mkdirSync(lockPath(logDir));
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    return { ok: false, held: readLock(logDir) || { unreadable: true } };
  }
  writeRecord(logDir, info);
  return { ok: true };
}

/** Write the record whole or not at all: a sweep reading it at that moment sees the old one or the new one, never half. */
function writeRecord(logDir, info) {
  const tmp = `${infoPath(logDir)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(info));
  renameSync(tmp, infoPath(logDir));
}

/** Change fields of the held lock's record. */
export function update(logDir, fields) {
  const now = readLock(logDir);
  if (!now) return false;
  writeRecord(logDir, { ...now, ...fields });
  return true;
}

export function release(logDir) {
  rmSync(lockPath(logDir), { recursive: true, force: true });
}

/**
 * Free the lock only if it is still the one `info` was read from (same ticket,
 * same start). A sweep spends seconds on the tracker between reading the lock
 * and freeing it; a newer audit may have taken it meanwhile, and its lock must
 * never be deleted. Returns true when it freed the lock.
 */
export function releaseIf(logDir, info) {
  const now = readLock(logDir);
  if (!now || now.ticket !== info.ticket || Number(now.startedAt) !== Number(info.startedAt)) return false;
  release(logDir);
  return true;
}

/** Is the record's run still going? A launch that has not yet been adopted counts for LAUNCH_GRACE_MS. */
export function holderLive(info, { now = Date.now(), alive = realAlive } = {}) {
  if (!info || info.unreadable) return false;
  if (!info.adopted && now - Number(info.startedAt) < LAUNCH_GRACE_MS) return true;
  return alive(Number(info.pid));
}

/** One line saying which run holds the lock, for a refused start. */
export function heldSentence(info) {
  if (!info || info.unreadable) return 'an audit lock is held and its record cannot be read';
  return `an audit is already running: ${info.level} audit of ${info.slug} (${info.ticket}, started ${new Date(info.startedAt).toISOString()})`;
}

/** The text after the `---` line of a door `get`, or ''. */
export function bodyOf(getOutput) {
  // Only the FIRST `---` line ends the header: a report may hold rules of its own.
  const text = String(getOutput || '');
  const m = /^---$/m.exec(text);
  if (!m) return '';
  return text.slice(m.index + m[0].length).replace(/^\n/, '').replace(/\n+[ \t]*tracker: \d+ request[^\n]*\s*$/, '');
}

/** The status line of a door `get`, lowercase, or ''. */
export function statusOf(getOutput) {
  const m = /^status:\s*(.+?)\s*$/m.exec(String(getOutput || ''));
  return m ? m[1].toLowerCase() : '';
}

/** Statuses in which a report ticket is already handed over (or finished): nothing more to end. */
const HANDED_OVER = new Set(['needs your input', 'ready to launch', 'live', 'closed', 'done']);

/** Does the door's output show the usage limit message Claude prints? */
export function sawUsageLimit(text) {
  return /usage limit|rate limit reached|limit reached.*resets/i.test(String(text || ''));
}

/**
 * Put a text on the ticket (`describe`), read back that its first line is the
 * one asked for. Returns null, or a sentence saying what failed.
 */
function describeBack(door, id, text) {
  const dir = mkdtempSync(join(tmpdir(), 'audit-describe-'));
  try {
    const file = join(dir, 'body.md');
    writeFileSync(file, text);
    const w = door(['describe', '--task', id, '--body-file', file]);
    if (w.status !== 0) return `describe on ${id} failed (exit ${w.status}): ${(w.stderr || w.stdout).trim().split('\n').slice(-2).join(' | ')}`;
    const back = door(['get', '--task', id]);
    if (back.status !== 0) return `${id} could not be read back after describe (exit ${back.status})`;
    if (A.firstLine(bodyOf(back.stdout)) !== A.firstLine(text)) return `${id} read back with a different first line than was written`;
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Hand the ticket to Dane with a card (`ask`), read back that it is in Needs your input. Returns null or a sentence. */
function askBack(door, id, card) {
  const dir = mkdtempSync(join(tmpdir(), 'audit-ask-'));
  try {
    const file = join(dir, 'card.txt');
    writeFileSync(file, card);
    const w = door(['ask', '--task', id, '--status', 'Needs your input', '--body-file', file]);
    if (w.status !== 0) return `the card on ${id} was refused or failed (exit ${w.status}): ${(w.stderr || w.stdout).trim().split('\n').slice(-3).join(' | ')}`;
    const back = door(['get', '--task', id]);
    if (back.status !== 0) return `${id} could not be read back after the card (exit ${back.status})`;
    if (statusOf(back.stdout) !== 'needs your input') return `${id} is in "${statusOf(back.stdout) || 'an unknown status'}" after the card, not Needs your input`;
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * End a run. `outcome` is one of:
 *   { kind: 'exited', code, usageLimit }   the pass ended on its own (0 is a clean exit)
 *   { kind: 'cut-off' }                    its process is gone
 *   { kind: 'not-started', why }           the launch itself failed
 * Reads the ticket, and:
 *   - a clean exit with a report that passes the check: records the real
 *     length of the run on the scope line and hands the ticket to Dane with
 *     the findings card (or a Close card for none);
 *   - anything else: puts the reason in the first line, hands it to Dane with
 *     a Close card, and raises the failed-job alarm.
 * Returns { ok, failed, say } (`say` is plain lines for the log); ok false when
 * a write or read-back failed.
 */
export function endRun({ door, info, outcome, alarm, now = Date.now() }) {
  const say = [];
  const level = info.level;
  const link = info.link;
  const took = A.tookText((now - Number(info.startedAt)) / 1000);
  const got = door(['get', '--task', info.ticket]);
  if (got.status !== 0) {
    say.push(`the report ticket ${info.ticket} could not be read (exit ${got.status}), so the run could not be ended; the lock is kept`);
    return { ok: false, failed: true, say };
  }
  const text = bodyOf(got.stdout);
  // Already handed to Dane (or closed): a card posted whose read-back failed, or a
  // ticket he has dealt with. A second card is refused, so the lock would never go.
  if (HANDED_OVER.has(statusOf(got.stdout))) {
    say.push(`${info.ticket} is already ${statusOf(got.stdout)}, so there is nothing left to hand over`);
    return { ok: true, failed: false, say };
  }
  const alreadyFailed = A.firstLine(text).startsWith(A.FAILED_PREFIX);
  let reason = '';
  if (outcome.kind === 'not-started') reason = `it could not be started: ${outcome.why}`;
  else if (outcome.kind === 'cut-off') reason = 'the run was cut off before it finished (the Mini restarted or the process was stopped)';
  else if (outcome.code === 124) reason = `it was stopped at its ${A.LEVELS[level].timeLimitHours}-hour time limit`;
  else if (outcome.usageLimit) reason = 'it met a Claude usage limit';
  else if (outcome.code !== 0) reason = `the Claude pass exited with code ${outcome.code}`;
  // A report that is on the ticket and passes the check is handed over even when
  // the run could not say so (the tracker was down once, then the run was swept
  // as cut off): the hours it took are never wiped for a late failure.
  let report = null;
  // Every pass that started is checked, not only a cut-off one: a pass that wrote a good
  // report and then ended badly (time limit, a crash on the way out) keeps its report.
  if (outcome.kind !== 'not-started' && !A.isUnfinished(text)) {
    const check = A.checkReport(text, level);
    if (check.ok) { report = check; reason = ''; }
  }
  if (!reason && !report) {
    const check = A.checkReport(text, level);
    if (check.ok) report = check; else reason = `it filed an incomplete report: ${check.problems.join('; ')}`;
  }
  if (reason && alreadyFailed) {
    // The first line already says why it failed, and the text below it is the report kept: leave both, retry only the card.
    const said = /did not finish: (.*?)\. It ran for /.exec(A.firstLine(text));
    const shown = said ? said[1] : reason;
    const problem = askBack(door, info.ticket, A.failureCard({ level, project: info.slug, reason: shown, link }));
    try { alarm(`audit ${level} of ${info.slug} (${info.ticket}): ${shown}`, { folder: info.folder, log: info.log }); } catch (e) { say.push(`the failed-job alarm could not be raised (${e.message})`); }
    say.push(`FAILED: ${shown}`);
    if (problem) { say.push(`and the ticket could not be marked: ${problem}`); return { ok: false, failed: true, say }; }
    return { ok: true, failed: true, say };
  }
  if (reason) {
    const p = A.mountainParts(new Date(Number(info.startedAt)));
    const startedText = info.startedAt ? `${p.year}-${String(p.month).padStart(2, '0')}-${p.day} at ${p.time} ${p.zone}` : '';
    const problem = describeBack(door, info.ticket, A.failedDescription({ level, reason, startedText, took, keep: A.isUnfinished(text) ? '' : text }))
      || askBack(door, info.ticket, A.failureCard({ level, project: info.slug, reason, link }));
    try { alarm(`audit ${level} of ${info.slug} (${info.ticket}): ${reason}`, { folder: info.folder, log: info.log }); } catch (e) { say.push(`the failed-job alarm could not be raised (${e.message})`); }
    say.push(`FAILED: ${reason}`);
    if (problem) { say.push(`and the ticket could not be marked: ${problem}`); return { ok: false, failed: true, say }; }
    return { ok: true, failed: true, say };
  }
  const problem = describeBack(door, info.ticket, A.withTook(text, took))
    || askBack(door, info.ticket, A.reportCard({ level, project: info.slug, findings: report.findings.length, link }));
  if (problem) { say.push(problem); return { ok: false, failed: false, say }; }
  say.push(`finished: ${report.findings.length} finding(s), took ${took}; ${info.ticket} is with Dane`);
  return { ok: true, failed: false, say };
}

/** Remove the run's leftovers: its pass folder and the worktree git still lists for it. */
export function cleanUp(info, { run = spawnSync } = {}) {
  if (info.tmp && existsSync(info.tmp)) rmSync(info.tmp, { recursive: true, force: true });
  if (info.folder && existsSync(info.folder)) run('git', ['-C', info.folder, 'worktree', 'prune'], { encoding: 'utf8' });
}

/** cleanUp that never throws: a folder that cannot be deleted is a line to say, not a reason to keep the lock. */
function cleanUpSaying(info, say, run) {
  try { cleanUp(info, { run }); } catch (e) { say.push(`the run's leftovers could not be cleaned up (${e.message}); remove ${info.tmp || 'its temporary folder'} by hand`); }
}

/**
 * Find a run whose process is gone and end it as cut off. Returns
 * { found: false } when there is none to end. The lock is freed only once the
 * ticket is marked, so a failed write is tried again by the next sweep.
 */
export function sweep({ logDir, door, alarm, alive = realAlive, now = Date.now(), run = spawnSync }) {
  const info = readLock(logDir);
  if (!info || info.unreadable) {
    if (existsSync(lockPath(logDir)) && !info) {
      // A lock being taken has no record for a moment: only an old one with none is cleared.
      let age = Infinity;
      try { age = now - statSync(lockPath(logDir)).mtimeMs; } catch { /* gone already */ }
      if (age < EMPTY_LOCK_GRACE_MS) return { found: false };
      release(logDir);
      return { found: true, ok: true, say: ['an audit lock with no readable record was cleared'] };
    }
    return { found: false };
  }
  if (holderLive(info, { now, alive })) return { found: false };
  // `npm run audit` stopped between taking the lock and filing the ticket: nothing to mark, so the lock goes.
  if (!/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(String(info.ticket || ''))) {
    release(logDir);
    const said = [`the lock of a ${info.level} audit of ${info.slug} that filed no ticket was cleared`];
    cleanUpSaying(info, said, run);
    return { found: true, ok: true, say: said };
  }
  const r = endRun({ door: door(info.folder), info, outcome: { kind: 'cut-off' }, alarm, now });
  const said = [`the ${info.level} audit of ${info.slug} (${info.ticket}) had no process any more`, ...r.say];
  // The lock is freed first: a clean-up that fails must never keep every later audit out.
  if (r.ok) {
    if (!releaseIf(logDir, info)) said.push('a newer audit holds the lock now, so it was left alone');
  } else if (now - Number(info.startedAt) > GIVE_UP_AFTER_MS) {
    // A ticket that can never be read or marked must not block every audit for good.
    const why = `the ${info.level} audit of ${info.slug} (${info.ticket}) could not be ended for ${Math.round(GIVE_UP_AFTER_MS / 3600_000)} hours, so its lock was given up`;
    try { alarm(`${why}: ${r.say.join('; ')}`, { folder: info.folder, log: info.log }); } catch (e) { said.push(`the alarm for it could not be raised (${e.message})`); }
    said.push(`GAVE UP: ${why}; look at ${info.ticket} by hand`);
    releaseIf(logDir, info);
    cleanUpSaying(info, said, run);
    return { found: true, ok: true, failed: true, say: said };
  }
  cleanUpSaying(info, said, run);
  return { found: true, ...r, say: said };
}

// ---- command line ----

function arg(argv, name) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : '';
}

/** The door for a project's folder, under Doppler, signed in as the intake lane when the name is set. */
export function doorFor(folder) {
  return (args) => {
    // Tests name a stand-in door, so a scratch run never reaches a real tracker.
    if (process.env.AUDIT_TEST_DOOR) {
      const t = spawnSync(process.execPath, [process.env.AUDIT_TEST_DOOR, ...args], { encoding: 'utf8', env: process.env, timeout: 60_000 });
      return { status: t.status === null ? 1 : t.status, stdout: t.stdout || '', stderr: t.stderr || '' };
    }
    const r = spawnSync(process.execPath, [join(SPIRALITY_ROOT, 'scripts', 'with_doppler.mjs'), process.execPath, join(SPIRALITY_ROOT, 'scripts', 'clickup.mjs'), ...args], {
      cwd: SPIRALITY_ROOT, encoding: 'utf8', env: { ...process.env, SPIRALITY_PROJECT: folder }, timeout: 120_000,
    });
    return { status: r.status === null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
  };
}

/**
 * The real failed-job alarm: scripts/report_job_failure.mjs, which posts to the
 * project's bus at most once every 6 hours. The post shows the end of a log file,
 * so the reason is written first in a small file of its own (above the end of the
 * run's log) and that file is the one named: the text says which audit failed and why.
 */
export function realAlarm(logFile, folder = '') {
  return (why, ctx = {}) => {
    const log = ctx.log || logFile;
    const project = ctx.folder || folder;
    if (process.env.AUDIT_TEST_ALARM_FILE) { appendFileSync(process.env.AUDIT_TEST_ALARM_FILE, `${why}\n`); return; }
    const dir = mkdtempSync(join(tmpdir(), 'audit-alarm-'));
    try {
      const file = join(dir, 'alarm.txt');
      let tail = '';
      try { tail = readFileSync(log, 'utf8').split('\n').slice(-8).join('\n'); } catch { /* no log yet */ }
      writeFileSync(file, `${why}\n${tail ? `--- end of the run's log (${log}) ---\n${tail}\n` : ''}`);
      const env = { ...process.env };
      if (project) env.SPIRALITY_PROJECT = project;
      const r = spawnSync(process.execPath, [join(SPIRALITY_ROOT, 'scripts', 'report_job_failure.mjs'), '--job', 'audit', '--status', '1', '--log', file, '--tail', '12'], {
        cwd: SPIRALITY_ROOT, encoding: 'utf8', env, timeout: 120_000,
      });
      if (r.status !== 0) throw new Error(`report_job_failure exited ${r.status}: ${(r.stderr || r.stdout || why).trim().split('\n').pop()}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/**
 * A good run clears the failed-job reminder, as a good lane pass does, so a later
 * failure is said again at once. `logDir` and `slug` are the project's own, the
 * place report_job_failure.mjs keeps it. Returns a sentence only when it failed.
 */
export function clearFailureReminder({ logDir, slug }) {
  try {
    rmSync(posts.failureStampFile({ logDir: expandLogDir(logDir), slug, job: 'audit' }), { force: true });
    return '';
  } catch (e) { return `the failed-job reminder could not be cleared (${e.message})`; }
}

/** Spirality's own log folder, from its own manifest, unless AUDIT_LOG_DIR names one (tests). `~` is made a real path. */
export async function logDirOf() {
  if (process.env.AUDIT_LOG_DIR) return expandLogDir(process.env.AUDIT_LOG_DIR);
  const { loadProjectConfig } = await import('../../lib/projectConfig.mjs');
  return expandLogDir(loadProjectConfig({ project: SPIRALITY_ROOT, env: {} }).logDir);
}

async function cli(argv) {
  const [cmd] = argv;
  if (!['adopt', 'finish', 'sweep', 'set-tmp'].includes(cmd)) { console.error('usage: auditRun.mjs adopt --pid <pid> | set-tmp --tmp <folder> | finish --code <n> [--out <file>] | sweep'); return 2; }
  const logDir = await logDirOf();
  if (cmd === 'adopt') {
    const pid = Number(arg(argv, 'pid'));
    if (!Number.isInteger(pid) || pid < 1) { console.error('auditRun adopt: --pid needs a process number'); return 2; }
    if (!update(logDir, { pid, adopted: true })) { console.error('auditRun adopt: no audit lock is held'); return 1; }
    return 0;
  }
  if (cmd === 'set-tmp') {
    if (!arg(argv, 'tmp')) { console.error('auditRun set-tmp: --tmp needs a folder'); return 2; }
    if (!update(logDir, { tmp: arg(argv, 'tmp') })) { console.error('auditRun set-tmp: no audit lock is held'); return 1; }
    return 0;
  }
  if (cmd === 'sweep') {
    const r = sweep({ logDir, door: doorFor, alarm: realAlarm('', '') });
    if (!r.found) return 0;
    for (const l of r.say) console.log(`[audit] ${l}`);
    return r.ok ? 0 : 1;
  }
  const info = readLock(logDir);
  if (!info || info.unreadable) { console.error('auditRun finish: no audit lock record to end'); return 1; }
  const code = Number(arg(argv, 'code'));
  if (!Number.isInteger(code)) { console.error('auditRun finish: --code needs the pass\'s exit code'); return 2; }
  const outFile = arg(argv, 'out');
  const usageLimit = argv.includes('--usage-limit') || (outFile && existsSync(outFile) ? sawUsageLimit(readFileSync(outFile, 'utf8')) : false);
  const r = endRun({ door: doorFor(info.folder), info, outcome: { kind: 'exited', code, usageLimit: code !== 0 && usageLimit }, alarm: realAlarm(info.log, info.folder) });
  if (r.ok && !releaseIf(logDir, info)) r.say.push('a newer audit holds the lock now, so it was left alone');
  if (r.ok && !r.failed) {
    try {
      const { loadProjectConfig } = await import('../../lib/projectConfig.mjs');
      const own = loadProjectConfig({ project: info.folder, env: {} });
      const bad = clearFailureReminder({ logDir: own.logDir, slug: own.laneName || own.projectSlug });
      if (bad) r.say.push(bad);
    } catch (e) { r.say.push(`the failed-job reminder could not be cleared (${e.message})`); }
  }
  cleanUpSaying(info, r.say, spawnSync);
  for (const l of r.say) console.log(`[audit] ${l}`);
  return r.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cli(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`auditRun: ${e.message}`); process.exit(1); });
}
