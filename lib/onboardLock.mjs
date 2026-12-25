/**
 * onboardLock.mjs — the one-run-at-a-time guard for a project's setup.
 *
 * Both ways of starting the wizard (a Terminal, and the tracker's Start Setup
 * call) end up in the wizard's own `main`, which takes this lock before it
 * does anything, so two runs of one project can never go at once. The file is
 * `<logDir>/onboard/<slug>.lock`, holding the wizard's process id and start
 * time. A lock whose process is gone, or is some other program that reused
 * the id, is stale and is taken over.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { onboardDir } from './onboardAnswers.mjs';

/** Where a project's lock is kept, beside its answers file. */
export function lockFile(homeConfig, slug) {
  return join(onboardDir(homeConfig), `${slug}.lock`);
}

/** The command line of a process, or null when there is none (or it cannot be read). */
export function commandOf(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const r = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  const out = String(r.stdout || '').trim();
  return r.status === 0 && out ? out : null;
}

/**
 * Whether `pid` is a live wizard run: the id answers and its command is the
 * wizard's. With a `slug`, also that project's: its command carries
 * `--project <slug>`, so another project's wizard on a reused id is not it.
 */
export function wizardAlive(pid, command = commandOf, slug = null) {
  const c = command(pid);
  if (c == null || !c.includes('onboard.mjs')) return false;
  return slug == null || c.split(/\s+/).some((w, i, all) => w === `--project=${slug}` || (w === '--project' && all[i + 1] === slug));
}

/** The liveness check for one project's runs. */
const aliveFor = (slug) => (pid) => wizardAlive(pid, commandOf, slug);

/** The lock as written, or null (none, or unreadable: an unreadable lock is stale). */
export function readLock(homeConfig, slug) {
  try {
    const v = JSON.parse(readFileSync(lockFile(homeConfig, slug), 'utf8'));
    return v && typeof v === 'object' && Number.isInteger(v.pid) ? v : null;
  } catch { return null; }
}

/** The live holder of `slug`'s lock, or null. */
export function lockHolder(homeConfig, slug, { alive = aliveFor(slug) } = {}) {
  const lock = readLock(homeConfig, slug);
  return lock && alive(lock.pid) ? lock : null;
}

/**
 * Take `slug`'s lock for this process. Answers `{ ok: true, release }`, or
 * `{ ok: false, holder }` when a live wizard holds it. Never throws on a
 * stale lock; it replaces it.
 */
export function takeLock(homeConfig, slug, { pid = process.pid, now = Date.now, alive = aliveFor(slug) } = {}) {
  const holder = lockHolder(homeConfig, slug, { alive });
  if (holder && holder.pid !== pid) return { ok: false, holder };
  const file = lockFile(homeConfig, slug);
  mkdirSync(onboardDir(homeConfig), { recursive: true });
  const text = `${JSON.stringify({ pid, startedAt: new Date(now()).toISOString() })}\n`;
  // Exclusive create: of two starts in the same moment only one makes the file.
  // A stale lock (or the one this pid already holds) is cleared first.
  // Cleared only if still the stale text read just now, never a start's fresh one.
  let stale = null;
  try { stale = readFileSync(file, 'utf8'); } catch { /* none to clear */ }
  if (stale != null) {
    try { if (readFileSync(file, 'utf8') === stale) rmSync(file, { force: true }); } catch { /* gone already */ }
  }
  try {
    writeFileSync(file, text, { flag: 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') return { ok: false, holder: readLock(homeConfig, slug) };
    throw err;
  }
  if (readFileSync(file, 'utf8') !== text) return { ok: false, holder: readLock(homeConfig, slug) };
  return { ok: true, release: () => { if (readLock(homeConfig, slug)?.pid === pid) rmSync(file, { force: true }); } };
}

/** Where the record of a project's last started run is kept: beside its answers file. */
export function runRecordFile(homeConfig, slug) {
  return join(onboardDir(homeConfig), `${slug}.run.json`);
}

/**
 * Write how this wizard ended into the run record, when the record is this
 * process's own (the tracker started it) and has no end yet. The wizard
 * writes it itself, so a run that outlives a restart of the tracker is still
 * recorded. Never throws.
 */
export function recordRunEnd(homeConfig, slug, { pid = process.pid, code = null, signal = null, now = Date.now } = {}) {
  try {
    const file = runRecordFile(homeConfig, slug);
    const run = JSON.parse(readFileSync(file, 'utf8'));
    if (!run || run.pid !== pid || run.endedAt) return;
    writeFileSync(file, `${JSON.stringify({ ...run, endedAt: new Date(now()).toISOString(), exitCode: code, signal }, null, 2)}\n`);
  } catch { /* no record, or none of ours: nothing to end */ }
}
