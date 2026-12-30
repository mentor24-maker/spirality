/**
 * The pipeline video's independent check (SP-877). Nothing here reads the
 * timeline code: the closing numbers are worked out again from the tracker
 * copy's own rows (plain SQL, its own date handling), then compared with what
 * the drawing ended on and with Reporting's figures. The video itself is
 * joined and looked over with ffprobe and ffmpeg.
 */
import { join } from 'node:path';
import loopNoticeboards from '../../lib/loopNoticeboards.js';
import { ffmpegPath, ffprobePath, start } from './render.mjs';

/** A Mountain-time calendar date for a moment, by its own formatter. */
const denverDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' });

/**
 * What the tracker copy says for these filters, from its rows alone:
 * `{ finished, started, byProject, finishedByDay, startedByDay }`. `db` is a
 * DatabaseSync on the copy; `filters` has project and type (null for all);
 * the range is `fromMs` to `toMs`.
 */
export function numbersFromRows(db, { project, type, fromMs, toMs }) {
  const normal = (v) => String(v ?? '').trim().toLowerCase().replaceAll("'", '').replaceAll(' ', '-');
  const notFinished = new Set(['wont-do', 'duplicate', 'test']);
  const liveMoves = new Map();
  for (const e of db.prepare("SELECT ticket, at FROM events WHERE field IN ('status', 'created') AND lower(to_value) = 'live' ORDER BY id").all()) {
    liveMoves.set(e.ticket, e.at);
  }
  const out = { finished: 0, started: 0, byProject: {}, finishedByDay: {}, startedByDay: {} };
  for (const t of db.prepare('SELECT id, project, name, status, outcome, type, tags, created_at FROM tickets').all()) {
    if (loopNoticeboards.isNoticeboard({ name: t.name, tags: JSON.parse(t.tags || '[]') })) continue;
    if (project != null && t.project !== project) continue;
    const kind = ['feature', 'fix', 'operational', 'documentation', 'ux'].includes(t.type) ? t.type : 'none';
    if (type != null && kind !== type) continue;
    const filed = Date.parse(t.created_at);
    if (filed >= fromMs && filed <= toMs) {
      out.started += 1;
      const day = denverDay.format(filed);
      out.startedByDay[day] = (out.startedByDay[day] ?? 0) + 1;
    }
    if (String(t.status).toLowerCase() !== 'live' || notFinished.has(normal(t.outcome))) continue;
    const done = Date.parse(liveMoves.get(t.id));
    if (Number.isNaN(done) || done < fromMs || done > toMs) continue;
    out.finished += 1;
    out.byProject[t.project] = (out.byProject[t.project] ?? 0) + 1;
    const day = denverDay.format(done);
    out.finishedByDay[day] = (out.finishedByDay[day] ?? 0) + 1;
  }
  return out;
}

/**
 * Compare the drawing's closing numbers (`stat`, film.stat()) with the rows'
 * (`rows`, numbersFromRows) and Reporting's (`reported`: { finished, started
 * }). Answers a list of plain sentences, empty when every number matches.
 */
export function compareNumbers({ stat, rows, reported }) {
  const bad = [];
  if (stat.shippedAll !== rows.finished) bad.push(`the film ends on ${stat.shippedAll} completed, the tracker's rows say ${rows.finished}`);
  if (stat.shippedAll !== reported.finished) bad.push(`the film ends on ${stat.shippedAll} completed, Reporting says ${reported.finished}`);
  if (rows.started !== reported.started) bad.push(`the tracker's rows say ${rows.started} filed, Reporting says ${reported.started}`);
  for (const slug of new Set([...Object.keys(rows.byProject), ...Object.keys(stat.shipped ?? {})])) {
    const a = rows.byProject[slug] ?? 0;
    const b = stat.shipped?.[slug] ?? 0;
    if (a !== b) bad.push(`${slug}: the film ends on ${b} completed, the rows say ${a}`);
  }
  const chart = new Map((stat.days ?? []).map(([day, filed, finished]) => [day, { filed, finished }]));
  for (const day of new Set([...chart.keys(), ...Object.keys(rows.startedByDay), ...Object.keys(rows.finishedByDay)])) {
    const got = chart.get(day) ?? { filed: 0, finished: 0 };
    if (got.filed !== (rows.startedByDay[day] ?? 0)) bad.push(`${day}: the chart shows ${got.filed} filed, the rows say ${rows.startedByDay[day] ?? 0}`);
    if (got.finished !== (rows.finishedByDay[day] ?? 0)) bad.push(`${day}: the chart shows ${got.finished} finished, the rows say ${rows.finishedByDay[day] ?? 0}`);
  }
  if (stat.lag) bad.push(`${stat.lag} tickets were still catching up on their moves when the film ended`);
  return bad;
}

/** Run a program to the end: `{ code, out }` with its output and error text together. Started through render.mjs's tracked helper, so a stop can stop it. */
function run(program, args) {
  return new Promise((resolve) => {
    const child = start(program, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    child.on('error', (e) => resolve({ code: -1, out: String(e.message) }));
    child.on('close', (code) => resolve({ code, out }));
  });
}

/**
 * Join the parts (no re-encode) into `joined.mp4` in `workDir`, then look
 * the film over: the picture size and frame count, a full decode in four
 * quarters, and a frame either side of each join. Throws, saying what, when
 * anything is wrong. Answers the file's path.
 */
export async function joinAndCheck({ workDir, total, workers }) {
  const ffmpeg = ffmpegPath();
  const ffprobe = ffprobePath();
  const file = join(workDir, 'joined.mp4');
  const joined = await run(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(workDir, 'parts.txt'), '-c', 'copy', '-movflags', '+faststart', file]);
  if (joined.code !== 0) throw new Error(`joining the parts failed: ${joined.out.trim().slice(0, 300)}`);
  const probe = await run(ffprobe, ['-v', 'error', '-select_streams', 'v', '-count_packets', '-show_entries', 'stream=width,height,nb_read_packets,duration', '-of', 'default=nw=1', file]);
  const read = Object.fromEntries(probe.out.split('\n').map((l) => l.split('=')).filter((p) => p.length === 2));
  if (probe.code !== 0 || Number(read.width) !== 1920 || Number(read.height) !== 1080) throw new Error(`the video is not 1920 by 1080: ${probe.out.trim().slice(0, 200)}`);
  if (Number(read.nb_read_packets) !== total) throw new Error(`the video has ${read.nb_read_packets} frames, it should have ${total}`);
  const seconds = Number(read.duration);
  const quarter = Math.floor(seconds / 4) + 1;
  const steps = [0, 1, 2, 3].map((q) => run(ffmpeg, ['-v', 'error', '-threads', '2', '-ss', String(q * quarter), '-t', String(quarter), '-i', file, '-f', 'null', '-']));
  const edges = [];
  for (let i = 1; i < workers; i++) {
    const at = Math.floor((total * i) / workers);
    edges.push(`eq(n,${at - 1})+eq(n,${at})`);
  }
  if (edges.length) {
    steps.push(run(ffmpeg, ['-v', 'error', '-i', file, '-vf', `select='${edges.join('+')}',scale=480:-1`, '-f', 'null', '-']));
  }
  const results = await Promise.all(steps);
  const failed = results.find((r) => r.code !== 0 || r.out.trim());
  if (failed) throw new Error(`the video did not decode cleanly: ${failed.out.trim().slice(0, 300)}`);
  return file;
}
