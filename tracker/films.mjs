/**
 * films.mjs — what the tracker's server tells the Reporting page's video
 * button, and does for it. The film itself is made by tracker/film/make.mjs
 * (docs/PIPELINE_VIDEO.md); this file only starts that command, reads the
 * progress and lock files it keeps in the films folder, and streams a kept
 * film from disk.
 *
 * Nothing here lives in the server's memory: the server restarts after most
 * merges, and a film in the making must go on and still be found afterwards.
 */
import { spawn } from 'node:child_process';
import { closeSync, createReadStream, mkdirSync, openSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { alive, listFilms, startOf, writeStatus } from './film/make.mjs';
import { FilmError, readFilters } from './film/timeline.mjs';

const MAKE = fileURLToPath(new URL('./film/make.mjs', import.meta.url));
/** How long a "making" note with no lock yet is believed: the new run has not taken its lock. */
export const START_GRACE_MS = 30_000;
/** The kept films listed on the page: make.mjs keeps five. */
export const SHOWN_FILMS = 5;
const RUN_LOG = 'last-run.log';
/** Where `brew` puts Chrome's and ffmpeg's neighbours: a launchd job gets no terminal PATH. */
const PATH_EXTRAS = ['/opt/homebrew/bin', '/usr/local/bin'];

/** The films folder beside the database (FILM_DIR overrides it, as for the command). */
export function filmDirOf({ db, env = process.env }) {
  return env.FILM_DIR ? resolve(env.FILM_DIR) : join(dirname(resolve(db)), 'films');
}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

/** The last line of the run's log, for a run that stopped before it could write its own reason. */
function lastLineOf(dir) {
  try {
    const lines = readFileSync(join(dir, RUN_LOG), 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
    return lines.at(-1) ?? null;
  } catch { return null; }
}

/** Is the lock held by a live run (and the same program that took it)? */
function lockHeld(dir, isAlive, startedOf) {
  let text;
  try { text = readFileSync(join(dir, '.lock'), 'utf8').trim(); } catch { return false; }
  const [pid, ...rest] = text.split(' ');
  const started = rest.join(' ');
  const n = Number.parseInt(pid, 10);
  return Number.isInteger(n) && isAlive(n) && (!started || startedOf(n) === started);
}

/**
 * The films folder as one answer:
 *   making: `{ percent, filters, note }` or null
 *   failed: `{ reason, filters, at }` or null (the newest run failed or died)
 *   films:  the kept films, newest first
 * A "making" note with no live run behind it is a run that died: reported as
 * failed, never as making for ever.
 */
export function filmState(dir, { now = Date.now, isAlive = alive, startedOf = startOf } = {}) {
  const status = readJson(join(dir, 'status.json'));
  const films = listFilms(dir).slice(0, SHOWN_FILMS).map(({ info }) => ({
    id: info.file.replace(/\.mp4$/, ''), caption: info.caption, project: info.project, type: info.type, from: info.from, to: info.to, all: Boolean(info.all),
    madeAt: info.madeAt, bytes: info.bytes, closingCount: info.closingCount, seconds: info.seconds,
  }));
  let making = null;
  let failed = null;
  if (status?.state === 'making') {
    const recent = now() - Date.parse(status.at) < START_GRACE_MS;
    if (lockHeld(dir, isAlive, startedOf) || recent) making = { percent: Math.max(0, Math.min(100, Number(status.percent) || 0)), filters: status.filters ?? null, note: status.note ?? null };
    else failed = { reason: lastLineOf(dir) ?? 'The film run stopped before it finished.', filters: status.filters ?? null, at: status.at ?? null };
  } else if (status?.state === 'failed') {
    failed = { reason: String(status.reason ?? 'The film could not be made.'), filters: status.filters ?? null, at: status.at ?? null };
  }
  return { making, failed, films };
}

/**
 * Start one film with the filters given, as a separate process that outlives
 * the server. Answers `{ pid }`. Throws a FilmError (a plain sentence) for
 * filters that are not usable, with `.status` 400, and 409 for one already
 * being made.
 */
export function startFilm(dir, { filters, db, projects, now = Date.now, log = () => {}, env = process.env, script = MAKE, spawnIt = spawn, isAlive = alive, startedOf = startOf }) {
  let checked;
  try { checked = readFilters(filters, { projects, now: now() }); } catch (err) {
    if (err instanceof FilmError) { err.status = 400; }
    throw err;
  }
  mkdirSync(dir, { recursive: true });
  const state = filmState(dir, { now, isAlive, startedOf });
  if (state.making) {
    const err = new FilmError(`A film is already being made${state.making.filters ? ` (${describeFilters(state.making.filters)}), ${state.making.percent}% done` : ''}. Wait for it to finish, then try again.`);
    err.status = 409;
    err.making = state.making;
    throw err;
  }
  const flags = ['--disable-warning=ExperimentalWarning', script];
  if (checked.project) flags.push('--project', checked.project);
  if (checked.type) flags.push('--type', checked.type);
  if (checked.all) flags.push('--all');
  else flags.push('--from', checked.from, '--to', checked.to);
  // The note the page reads at once: the new run has not taken its lock yet.
  writeStatus(dir, { state: 'making', percent: 0, filters: checked, note: 'starting' });
  const logFd = openSync(join(dir, RUN_LOG), 'w');
  let child;
  try {
    child = spawnIt(process.execPath, flags, {
      env: { ...env, TRACKER_DB: db, FILM_DIR: dir, PATH: [...PATH_EXTRAS, ...String(env.PATH ?? '').split(':').filter(Boolean)].join(':') },
      detached: true,
      stdio: ['ignore', logFd, logFd],
    });
  } catch (err) {
    writeStatus(dir, { state: 'failed', percent: 0, reason: `The film could not be started: ${err.code || err.message}.`, filters: checked });
    const failure = new FilmError(`The film could not be started: ${err.code || err.message}.`);
    failure.status = 500;
    throw failure;
  } finally {
    closeSync(logFd);
  }
  child.on?.('error', (err) => {
    log(`film failed to start ${describeFilters(checked)}: ${err.code || err.message}`);
    try { writeStatus(dir, { state: 'failed', percent: 0, reason: `The film could not be started: ${err.code || err.message}.`, filters: checked }); } catch { /* nothing to tell */ }
  });
  child.on?.('exit', (code, signal) => {
    const after = filmState(dir, { now, isAlive, startedOf });
    if (code === 0) log(`film finished ${describeFilters(checked)}${after.films[0] ? ` -> ${after.films[0].id}` : ''}`);
    else {
      log(`film failed ${describeFilters(checked)}: ${lastLineOf(dir) ?? `exit ${code ?? signal}`}`);
      // A run that stopped before it could write its own reason leaves "making" behind.
      const status = readJson(join(dir, 'status.json'));
      if (status?.state === 'making') { try { writeStatus(dir, { state: 'failed', percent: 0, reason: lastLineOf(dir) ?? 'The film run stopped before it finished.', filters: checked }); } catch { /* nothing to tell */ } }
    }
  });
  child.unref?.();
  log(`film started ${describeFilters(checked)} pid=${child.pid ?? '-'}`);
  return { pid: child.pid ?? null };
}

/** The filters in a few plain words, for a log line and a refusal. */
export function describeFilters(f) {
  const range = f.all ? 'All Time' : `${f.from} to ${f.to}`;
  return `${f.project ?? 'all projects'}, ${f.type ?? 'any type'}, ${range}`;
}

/** One kept film, found by the id the kept list gave: never a file name or path. Null when there is none. */
export function findFilm(dir, id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9._-]+$/.test(id) || id.includes('..')) return null;
  const found = listFilms(dir).find(({ info }) => info.file === `${id}.mp4`);
  if (!found) return null;
  const size = statSync(found.video).size;
  return { id, path: found.video, size, name: found.info.file, info: found.info };
}

/**
 * A Range header against a file of `size` bytes: `{ start, end }` (both
 * inclusive), null for no usable header (the whole file is sent), or
 * 'unsatisfiable' for a part outside the file (416).
 */
export function readRange(header, size) {
  if (header == null || header === '') return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    const last = Number(m[2]);
    if (!(last > 0)) return 'unsatisfiable';
    return { start: Math.max(0, size - last), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || start > end) return 'unsatisfiable';
  return { start, end };
}

/**
 * The route's answer for a film: `[status, body, write, file]`, with `file`
 * carrying `stream` (a path and byte range) instead of the bytes, so the
 * server pipes from disk and never holds a whole film in memory.
 */
export function filmReply(film, { range, download = false }) {
  const base = {
    'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
    ...(download ? { 'content-disposition': `attachment; filename="${film.name}"` } : {}),
  };
  const part = readRange(range, film.size);
  if (part === 'unsatisfiable') return [416, null, null, { ...base, 'content-range': `bytes */${film.size}`, 'content-length': 0, body: Buffer.alloc(0) }];
  if (part) {
    return [206, null, null, { ...base, 'content-range': `bytes ${part.start}-${part.end}/${film.size}`, 'content-length': part.end - part.start + 1, stream: { path: film.path, start: part.start, end: part.end } }];
  }
  return [200, null, null, { ...base, 'content-length': film.size, stream: { path: film.path, start: 0, end: film.size - 1 } }];
}

/** Pipe a stream reply to the response; a closed connection stops the read. */
export function pipeFilm(res, code, headers) {
  const { stream, ...rest } = headers;
  res.writeHead(code, rest);
  if (!stream || stream.end < stream.start) { res.end(); return; }
  const reading = createReadStream(stream.path, { start: stream.start, end: stream.end });
  reading.on('error', () => res.destroy());
  res.on('close', () => reading.destroy());
  reading.pipe(res);
}
