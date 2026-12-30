#!/usr/bin/env node
/**
 * Make a pipeline video (SP-877): the sped-up film of tickets moving through
 * the stages, for one project, one type and a range of dates, the same
 * choices as the Reporting page. Design and the lessons it keeps:
 * docs/PIPELINE_VIDEO.md.
 *
 *   TRACKER_DB=<db> node tracker/film/make.mjs [--project <slug>] [--type <type>]
 *       (--from YYYY-MM-DD --to YYYY-MM-DD | --all) [--workers N]
 *
 * It reads a COPY of the database (SQLite's VACUUM INTO, as the nightly
 * backup does), never the live file. The last line printed is `SAVED <path>`
 * for a film that passed its check; any other end exits non-zero with a
 * plain sentence and leaves no film in the films folder.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setPriority } from 'node:os';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../store.mjs';
import { reportsOf } from '../pageData-reporting.mjs';
import { FilmError, buildTimeline, readFilters } from './timeline.mjs';
import { compareNumbers, joinAndCheck, numbersFromRows } from './check.mjs';
import { renderFrames, shutDown } from './render.mjs';

/** Films kept; older ones go once a new one has passed its check. */
export const KEEP_FILMS = 5;
/** Free disk needed before starting, in GB. */
export const MIN_FREE_GB = 3;
/** Parallel browsers, when --workers is not given (timed on the Mini: docs/PIPELINE_VIDEO.md). */
export const DEFAULT_WORKERS = 3;
const MADE_BY = 'pipeline-video';

const LOCK = '.lock';
const STATUS = 'status.json';

/** Is a process alive? */
export function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

/** When a process started, as the system prints it ('' when it cannot be told): what tells this run from a later program that reuses its id. */
export function startOf(pid) {
  try { return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
}

/** The lock file's text: the process id, then (when it can be told) when that process started. */
function readLock(file) {
  const [pid, ...rest] = readFileSync(file, 'utf8').trim().split(' ');
  return { pid: Number.parseInt(pid, 10), started: rest.join(' ') };
}

/**
 * Take the films folder's lock for `pid`. A lock held by a live run refuses
 * with a plain sentence; one left by a dead run is replaced. The lock names
 * the run's start time as well as its id, so after a restart an unrelated
 * program that was given the same id does not block every film.
 */
export function takeLock(dir, pid = process.pid, isAlive = alive, started = startOf(pid), startedOf = startOf) {
  const file = join(dir, LOCK);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, started ? `${pid} ${started}` : String(pid), { flag: 'wx' });
      return;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let holder = { pid: NaN, started: '' };
      try { holder = readLock(file); } catch { /* gone or unreadable: stale */ }
      const same = !holder.started || startedOf(holder.pid) === holder.started;
      if (Number.isInteger(holder.pid) && isAlive(holder.pid) && same) {
        throw new FilmError(`STOPPED: a film is already being made (process ${holder.pid}). Wait for it to finish, then try again.`, 3);
      }
      // Claim the dead lock by renaming it, so two runs started together cannot each delete the other's new lock.
      try { renameSync(file, `${file}.dead-${pid}`); rmSync(`${file}.dead-${pid}`, { force: true }); } catch { /* the other run got it first: try again */ }
    }
  }
  throw new FilmError('STOPPED: could not take the lock on the films folder.', 3);
}

/** Give the lock back, only when it is this run's. */
export function dropLock(dir, pid = process.pid) {
  const file = join(dir, LOCK);
  try {
    if (readLock(file).pid === pid) rmSync(file, { force: true });
  } catch { /* none */ }
}

/** Remove a folder, trying again when a helper is still writing into it; answers whether it is gone. */
export async function removeFolder(dir, tries = 6, wait = 500) {
  for (let i = 0; i < tries; i++) {
    try { rmSync(dir, { recursive: true, force: true }); return true; } catch { /* still being written */ }
    await new Promise((r) => setTimeout(r, wait));
  }
  return !existsSync(dir);
}

/** The progress file SP-878 reads: state (making, done or failed), percent, and on failure the reason. */
export function writeStatus(dir, status) {
  const file = join(dir, STATUS);
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ ...status, at: new Date().toISOString() })}\n`);
  renameSync(`${file}.tmp`, file);
}

/** The films this command made in `dir`: `[{ video, info, madeAt }]`, newest first. */
export function listFilms(dir) {
  if (!existsSync(dir)) return [];
  const films = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json') || name === STATUS) continue;
    try {
      const info = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      const video = join(dir, name.replace(/\.json$/, '.mp4'));
      if (info.madeBy === MADE_BY && existsSync(video)) films.push({ video, info, sidecar: join(dir, name), madeAt: Date.parse(info.madeAt) });
    } catch { /* not one of ours */ }
  }
  return films.sort((a, b) => b.madeAt - a.madeAt);
}

/** Remove the films beyond the newest `keep`, only ones this command made. Answers the paths removed. */
export function pruneFilms(dir, keep = KEEP_FILMS) {
  const removed = [];
  for (const film of listFilms(dir).slice(keep)) {
    rmSync(film.video, { force: true });
    rmSync(film.sidecar, { force: true });
    removed.push(film.video);
  }
  return removed;
}

/** Remove working folders left by runs that are no longer alive. */
export function clearDeadWork(dir, isAlive = alive) {
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const m = /^\.work-(\d+)$/.exec(name);
    if (m && !isAlive(Number(m[1]))) rmSync(join(dir, name), { recursive: true, force: true });
  }
}

/** A file-name stamp in Mountain time: 2026-12-29-231500. */
function stamp(at) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}-${p.hour}${p.minute}${p.second}`;
}

/** Fetch each project's logo into the working folder; a logo that will not come is reported, not fatal. */
async function fetchLogos(projects, dir, say) {
  mkdirSync(join(dir, 'logos'), { recursive: true });
  await Promise.all(projects.map(async (p) => {
    if (!p.logo) return say(`${p.slug}: no logo set`);
    try {
      const res = await fetch(p.logo, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      writeFileSync(join(dir, 'logos', p.slug), Buffer.from(await res.arrayBuffer()));
    } catch (err) {
      say(`${p.slug}: logo would not load (${err.message})`);
    }
  }));
}

/** Make one film. Answers `{ video, info }`; throws a FilmError (a plain sentence) or an Error. */
export async function makeFilm({ options, env = process.env, say = console.log }) {
  const dbPath = env.TRACKER_DB;
  if (!dbPath) throw new FilmError('TRACKER_DB is not set: it names the tracker database to read a copy of.');
  if (!existsSync(dbPath)) throw new FilmError(`There is no database at ${dbPath}.`);
  const films = env.FILM_DIR ? resolve(env.FILM_DIR) : join(dirname(resolve(dbPath)), 'films');
  const workers = options.workers ?? DEFAULT_WORKERS;
  if (!Number.isInteger(workers) || workers < 1 || workers > 6) throw new FilmError('--workers is a whole number from 1 to 6.');
  mkdirSync(films, { recursive: true });
  const free = statfsSync(films).bavail * statfsSync(films).bsize / 1e9;
  if (free < MIN_FREE_GB) throw new FilmError(`STOPPED: only ${free.toFixed(1)} GB of disk is free, and a film needs ${MIN_FREE_GB}.`, 4);

  takeLock(films);
  const work = join(films, `.work-${process.pid}`);
  const filters = { project: options.project ?? null, type: options.type ?? null, from: options.from ?? null, to: options.to ?? null, all: Boolean(options.all) };
  let finished = false;
  let cleaning = null;
  const cleanup = () => {
    cleaning ??= (async () => {
      // Whatever goes wrong here, the lock is always given back and a saved film is never reported as failed.
      try {
        await shutDown();
        await removeFolder(work); // a folder that will not go is cleared by the next run (clearDeadWork)
        if (!finished) {
          try { writeStatus(films, { state: 'failed', percent: 0, reason: 'The run was stopped before it finished.', filters }); } catch { /* nothing to tell */ }
        }
      } catch { /* the lock below matters most */ } finally {
        dropLock(films);
      }
    })();
    return cleaning;
  };
  const onSignal = (code) => () => { cleanup().finally(() => process.exit(code)); };
  const handlers = [['SIGINT', onSignal(130)], ['SIGTERM', onSignal(143)], ['SIGHUP', onSignal(129)]];
  for (const [sig, fn] of handlers) process.on(sig, fn);
  try {
    clearDeadWork(films);
    const percent = (p, note) => !finished && !cleaning && writeStatus(films, { state: 'making', percent: Math.round(p), filters, note });
    percent(1, 'reading a copy of the tracker');
    try { setPriority(10); } catch { /* keep the usual priority */ }
    mkdirSync(work, { recursive: true });
    const copy = join(work, 'tracker.db');
    const source = new DatabaseSync(dbPath);
    try {
      source.exec('PRAGMA busy_timeout = 5000');
      source.prepare('VACUUM INTO ?').run(copy);
    } finally {
      source.close();
    }
    const store = openStore(copy);
    const raw = new DatabaseSync(copy, { readOnly: true });
    try {
      const now = Date.now();
      const checked = readFilters(filters, { projects: store.listProjects(), now });
      const importedIds = new Set(raw.prepare("SELECT new_id FROM imported_ids WHERE kind = 'ticket'").all().map((r) => r.new_id));
      const timeline = buildTimeline({ store, importedIds, filters: checked, now });
      if (!timeline.tickets.length) throw new FilmError(`There is nothing to film: no tasks fall in ${timeline.caption}.`);
      const range = checked.all ? { all: true } : { from: timeline.fromMs, to: timeline.toMs };
      const reported = reportsOf(store, { project: checked.project, type: checked.type, custom: range, now }).custom;
      if (reported.finished !== timeline.expected.finished) {
        throw new Error(`the timeline holds ${timeline.expected.finished} finished tasks and Reporting counts ${reported.finished}; nothing was drawn`);
      }
      writeFileSync(join(work, 'timeline.json'), JSON.stringify(timeline));
      percent(4, 'fetching logos');
      await fetchLogos(timeline.projects, work, say);
      say(`Drawing ${timeline.caption}: ${timeline.tickets.length} tasks, ${timeline.seconds} seconds of history, ${workers} browsers.`);
      percent(5, 'drawing');
      const drawn = await renderFrames({ workDir: work, workers, onProgress: (done) => percent(5 + done * 80, 'drawing') });
      percent(86, 'checking');
      const rows = numbersFromRows(raw, { project: checked.project, type: checked.type, fromMs: timeline.fromMs, toMs: timeline.toMs });
      const bad = compareNumbers({ stat: drawn.stat, rows, reported: { finished: reported.finished, started: reported.started } });
      if (bad.length) throw new Error(`the film's numbers do not match the tracker: ${bad.slice(0, 5).join('; ')}`);
      const joined = await joinAndCheck({ workDir: work, total: drawn.total, workers });
      const name = `pipeline-${stamp(new Date())}-${checked.project ?? 'all'}`;
      const video = join(films, `${name}.mp4`);
      renameSync(joined, `${video}.partial`);
      renameSync(`${video}.partial`, video);
      let info;
      try {
        info = {
          madeBy: MADE_BY, madeAt: new Date().toISOString(), file: `${name}.mp4`, caption: timeline.caption, project: checked.project, type: checked.type,
          from: checked.from, to: checked.to, all: checked.all, closingCount: drawn.stat.shippedAll, seconds: timeline.seconds, bytes: statSync(video).size,
        };
        writeFileSync(join(films, `${name}.json`), `${JSON.stringify(info, null, 2)}\n`);
      } catch (err) {
        // A video with no record beside it would sit unlisted and never be removed.
        rmSync(video, { force: true });
        throw err;
      }
      const removed = pruneFilms(films);
      if (removed.length) say(`Removed ${removed.length} older film${removed.length === 1 ? '' : 's'}.`);
      finished = true;
      writeStatus(films, { state: 'done', percent: 100, filters, file: info.file, closingCount: info.closingCount });
      return { video, info };
    } finally {
      raw.close();
      store.close();
    }
  } catch (err) {
    if (!finished) {
      try { writeStatus(films, { state: 'failed', percent: 0, reason: err instanceof FilmError ? err.message : `The film could not be made: ${err.message}`, filters }); finished = true; } catch { /* nothing to tell */ }
    }
    throw err;
  } finally {
    await cleanup();
    for (const [sig, fn] of handlers) process.off(sig, fn);
  }
}

const OPTIONS = {
  project: { type: 'string' }, type: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
  all: { type: 'boolean' }, workers: { type: 'string' },
};

async function main() {
  let values;
  try {
    ({ values } = parseArgs({ options: OPTIONS, strict: true }));
  } catch (err) {
    console.error(`${err.message}\nUsage: node tracker/film/make.mjs [--project <slug>] [--type <type>] (--from YYYY-MM-DD --to YYYY-MM-DD | --all)`);
    process.exit(2);
  }
  const options = { ...values, workers: values.workers == null ? undefined : Number(values.workers) };
  try {
    const { video } = await makeFilm({ options });
    console.log(`SAVED ${video}`);
  } catch (err) {
    // A refusal is a plain sentence with its own exit code; anything else is named as a failure.
    console.error(err instanceof FilmError ? err.message : `FAILED: ${err.message}`);
    process.exit(err instanceof FilmError ? err.code : 1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
