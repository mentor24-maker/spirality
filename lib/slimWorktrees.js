'use strict';

/**
 * SLIMMING IDLE WORKTREES WHEN THE DISK RUNS LOW (SP-812)
 *
 * WHY THIS EXISTS. On 2026-12-27, after the first clean-up, 46 worktrees on
 * the Mini held 18.5 GB of `node_modules` and 32 held 4.5 GB of `.next`. A
 * worktree waiting on a review or on Dane keeps those folders, and one
 * command (`npm ci`) rebuilds them. The disk manager (lib/diskHold.js) can
 * hold builds when space runs low; this gives it something to clear first.
 *
 * WHAT IT DOES. `stale-worktrees --remove` calls this after its removals.
 * Only when free space is below the disk manager's first level (clean-gb),
 * oldest idle worktree first, it deletes each idle worktree's installed
 * packages and build output (never the worktree), and stops the moment free
 * space is back above that level.
 *
 * WHAT IS CLEARED. A folder git ignores (a wholly ignored folder is one entry
 * ending in "/", lib/worktreeFacts.mjs readFiles) whose name is on the
 * slimming list: installed packages and build output only (SLIMMABLE plus the
 * manifest's `slimmableFolders`, onSlimList()), never the wider list the
 * clean-up uses for a finished folder, which holds things `npm ci` does not
 * bring back (a link to a hosting project). Files are never touched, and
 * neither is anything under `.env*` or `supabase/`, even if a manifest lists it.
 *
 * IDLE means: nothing in it changed for six hours (RECENT_MS: git last moved
 * it, and no uncommitted file was written, that long ago), no program uses it
 * (readings in lib/worktreeFacts.mjs, Docker mounts included), it is not
 * locked and not the folder the command runs from, it has a pull request (a
 * folder with none may be a first build, whose ticket is found only through
 * its pull request), and its ticket was read and is not in Building. A reading
 * not taken keeps the folder, as everywhere else here.
 *
 * Pure: the door passes in what it read and the actions to take.
 */

const { RECENT_MS, ageText } = require('./staleWorktrees.js');

const GB = 1024 * 1024 * 1024;

/** Names that are never slimmed, whatever a manifest lists. */
const NEVER = Object.freeze([/^\.env/, /^supabase$/]);

/** True when any part of the path is one of the names slimming never touches. */
function neverSlimmed(path) {
  return String(path).replace(/\/+$/, '').split('/').some((part) => NEVER.some((re) => re.test(part)));
}

/**
 * The folders to clear in one worktree: its ignored entries that end in "/",
 * are rebuildable (`isRebuildable(path)` is true), are not under a `never`
 * name, and are not inside another listed folder. Paths come back without the
 * trailing "/".
 */
function slimmable(ignored, isRebuildable) {
  const folders = (Array.isArray(ignored) ? ignored : [])
    .filter((p) => typeof p === 'string' && p.endsWith('/') && !neverSlimmed(p) && isRebuildable(p))
    .map((p) => p.replace(/\/+$/, ''))
    // The root `npm ci` brings back only the root node_modules: a nested one
    // (workers/x/node_modules) has its own lockfile and is left (SP-812 review).
    .filter((p) => p.split('/').pop() !== 'node_modules' || p === 'node_modules');
  return folders.filter((p) => !folders.some((q) => q !== p && p.startsWith(`${q}/`)));
}

/**
 * Whether one worktree may be slimmed now: `{ slim: true, folders }` or
 * `{ slim: false, why }`.
 *
 * @param {object} w `{ self, locked, unread, ignored (the entries git ignores, or null),
 *                   touchedMs, newestEditMs (when the newest uncommitted file was
 *                   written, or 0 for none), program, hasPr, ticketId (the ticket
 *                   the pull request names, or ''), ticketProblem (the ticket could
 *                   not be read), ticketStatus }`
 * @param {object} opts `{ nowMs, isRebuildable, mtimeOf }` — `mtimeOf(folder)` is when
 *                   the folder (or its install record) was last written, ms, or NaN
 */
function slimPlan(w, { nowMs = Date.now(), isRebuildable = () => false, mtimeOf = () => 0 } = {}) {
  const keep = (why) => ({ slim: false, why, folders: [] });
  if (w.self) return keep('this command is running from it');
  if (typeof w.locked === 'string') return keep('it is locked');
  if (w.unread) return keep('its files could not be read');
  if (!Array.isArray(w.ignored)) return keep('its ignored folders could not be read');
  const touched = Number(w.touchedMs);
  if (!Number.isFinite(touched)) return keep('when it was made or last used could not be read');
  if (nowMs - touched < RECENT_MS) return keep(`made or last used ${ageText(nowMs - touched)} ago, under ${RECENT_MS / 3600000} hours`);
  const edit = Number(w.newestEditMs);
  if (!Number.isFinite(edit)) return keep('when its uncommitted files were last written could not be read');
  if (edit > 0 && nowMs - edit < RECENT_MS) return keep(`a file in it was written ${ageText(nowMs - edit)} ago, under ${RECENT_MS / 3600000} hours`);
  if (!w.hasPr) return keep('it has no pull request, so it may be a first build whose ticket cannot be found');
  if (!w.ticketId) return keep('its pull request names no ticket, so its ticket was never read');
  if (w.ticketProblem) return keep('its ticket could not be read, so it may be in Building');
  if (String(w.ticketStatus || '').toLowerCase() === 'building') return keep('its ticket is in Building');
  if (typeof w.program !== 'string') return keep('whether a running program is using it could not be checked');
  if (w.program) return keep(`a running program is using it: ${w.program}`);
  const folders = slimmable(w.ignored, isRebuildable);
  if (!folders.length) return keep('it holds no installed packages or build output');
  // A fresh install or build is use: a pass that just ran `npm ci` here wrote these folders, and git's own record does not show it.
  for (const f of folders) {
    const m = Number(mtimeOf(f));
    if (!Number.isFinite(m)) return keep(`when ${f} was last written could not be read`);
    if (nowMs - m < RECENT_MS) return keep(`${f} was written ${ageText(nowMs - m)} ago, under ${RECENT_MS / 3600000} hours`);
  }
  return { slim: true, why: '', folders };
}

/**
 * The whole pass. `entries` are `{ folder, touchedMs, plan }` (plan from
 * slimPlan, or `{ slim: false, why }`); they are taken oldest first. Before
 * each one `freeBytes()` is read: at or above `stopAtBytes` it stops, and a
 * reading that fails (null) stops it too, since the point of stopping is
 * knowing. `slim(entry)` (may be async) re-reads the worktree and clears it, answering
 * `{ ok, kb, error }`, or `{ kept: why }` when the fresh reading says keep it. A pass
 * past `deadlineMs` (by `now()`) stops, so it finishes inside the relay's own limit.
 * Returns `{ lines, cleared, failed, kb, stopped }`.
 */
async function runSlim({ entries, freeBytes, stopAtBytes, slim, dryRun = false, deadlineMs = Infinity, now = Date.now }) {
  const lines = [];
  let cleared = 0;
  let failed = 0;
  let kb = 0;
  let stopped = '';
  const ordered = [...entries].sort((a, b) => (a.touchedMs || 0) - (b.touchedMs || 0));
  for (const e of ordered) {
    if (!e.plan.slim) { lines.push(`kept ${e.folder}: not slimmed, ${e.plan.why}`); continue; }
    if (stopped) { lines.push(`kept ${e.folder}: not slimmed, ${stopped}`); continue; }
    if (now() >= deadlineMs) { stopped = 'its own time limit was reached'; lines.push(`kept ${e.folder}: not slimmed, ${stopped}`); continue; }
    const free = freeBytes();
    if (!Number.isFinite(free)) { stopped = 'free space could not be read, so slimming stopped'; lines.push(`kept ${e.folder}: not slimmed, ${stopped}`); continue; }
    if (free >= stopAtBytes) { stopped = 'free space is back above the limit'; lines.push(`kept ${e.folder}: not slimmed, ${stopped}`); continue; }
    if (dryRun) { cleared += 1; lines.push(`would clear ${e.folder}: ${e.plan.folders.join(', ')}`); continue; }
    const r = await slim(e);
    if (r.kept) { lines.push(`kept ${e.folder}: not slimmed, ${r.kept}`); continue; }
    if (!r.ok) { failed += 1; lines.push(`FAILED ${e.folder}: packages not cleared: ${r.error}`); continue; }
    cleared += 1;
    kb += Number.isFinite(r.kb) ? r.kb : 0;
    lines.push(`cleared ${e.folder}: ${e.plan.folders.join(', ')} (${r.kb === null || r.kb === undefined ? 'size not measured' : `${Math.round(r.kb / 1024)} MB`})`);
  }
  return { lines, cleared, failed, kb, stopped };
}

/**
 * The closing line the relay prints and the daily disk line reads:
 * `packages cleared: 3 worktrees, 2.1 GB recovered, 0 failed (stopped: ...)`.
 */
function slimCountLine({ cleared, failed, kb, stopped }, dryRun = false) {
  const size = kb >= 1024 * 1024 ? `${(kb / (1024 * 1024)).toFixed(1)} GB` : `${Math.round(kb / 1024)} MB`;
  const tail = stopped ? ` (${stopped})` : '';
  return `packages cleared: ${cleared} worktree${cleared === 1 ? '' : 's'}, ${size} ${dryRun ? 'would be recovered' : 'recovered'}, ${failed} failed${tail}`;
}

module.exports = { GB, neverSlimmed, slimmable, slimPlan, runSlim, slimCountLine };
