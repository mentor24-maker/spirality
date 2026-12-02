/**
 * Keep every log in the project's log folder (its config's `logDir`) to a
 * bounded size (SP-485).
 *
 * On 12/1 the Mini's disk filled up; the tracker's own log had grown to
 * 560 MB (9.27 million lines, one per request, since 10/29) because nothing
 * ever trimmed it, and with the disk full the crash reason could not be
 * written to it at all. The nightly backup job now runs this first
 * (scripts/trim_logs.mjs, from scripts/run_backup.sh).
 *
 * The rule, for each `*.log` file directly in the folder: once it is larger
 * than the limit (50 MB unless told otherwise), its whole content moves to
 * one compressed earlier copy, `<name>.log.1.gz`, replacing the earlier copy
 * before it, and the log itself starts again from empty. So each log holds at
 * most its limit plus one day's growth, and one earlier stretch of it stays
 * readable (`gunzip -c <name>.log.1.gz`).
 *
 * The log is emptied in place, never renamed: launchd and the runners keep it
 * open and write to it in append mode (checked on the Mini with a throwaway
 * launchd job: after the file was emptied, its next line landed at the start,
 * with no gap), so a renamed file would go on growing under its new name.
 * Lines written while the copy is compressed are picked up just before the
 * log is emptied and go into the copy too (a second gzip member, which
 * `gunzip` reads as one stream); only a line written in the instant between
 * that last read and the emptying can be lost.
 *
 * Plain Node (zlib), no extra tools (engineering rule 8).
 */
import { closeSync, createReadStream, createWriteStream, existsSync, fstatSync, lstatSync, openSync,
  readdirSync, readFileSync, readSync, renameSync, rmSync, truncateSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip, gunzipSync, gzipSync } from 'node:zlib';

/** The size, in megabytes, past which a log is trimmed when nothing else is said. */
export const DEFAULT_LIMIT_MB = 50;

const MB = 1024 * 1024;

/** The logs in `dir` this rule covers: plain `*.log` files directly in it (no folders, no links). */
export function logsIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.log'))
    .map((name) => join(dir, name))
    .filter((path) => lstatSync(path).isFile())
    .sort();
}

/**
 * Move one log's content into `<log>.1.gz` and empty it. Returns the bytes
 * moved. Throws, with the log untouched and the earlier copy still in place,
 * if the compressed copy cannot be written.
 */
export async function trimOne(log) {
  const copy = `${log}.1.gz`;
  const partial = `${copy}.partial`;
  rmSync(partial, { force: true });
  const size = lstatSync(log).size;
  try {
    // Everything up to the size read above, compressed.
    if (size > 0) await pipeline(createReadStream(log, { start: 0, end: size - 1 }), createGzip(), createWriteStream(partial));
    else closeSync(openSync(partial, 'w'));
    // Then whatever was written while that ran, read as late as possible.
    const fd = openSync(log, 'r');
    let tail;
    try {
      const now = fstatSync(fd).size;
      tail = Buffer.alloc(Math.max(0, now - size));
      let at = 0;
      while (at < tail.length) {
        const n = readSync(fd, tail, at, tail.length - at, size + at);
        if (n === 0) break;
        at += n;
      }
      tail = tail.subarray(0, at);
    } finally {
      closeSync(fd);
    }
    if (tail.length) {
      const out = openSync(partial, 'a');
      try { writeSync(out, gzipSync(tail)); } finally { closeSync(out); }
    }
    renameSync(partial, copy);
    truncateSync(log, 0);
    return size + tail.length;
  } catch (err) {
    rmSync(partial, { force: true });
    throw err;
  }
}

/**
 * Trim every log in `dir` larger than `limitMb`. Returns
 * `{ trimmed: [{ log, bytes }], failed: [{ log, message }], checked }`; one
 * log that cannot be trimmed never stops the rest.
 */
export async function trimLogs({ dir, limitMb = DEFAULT_LIMIT_MB }) {
  if (!dir) throw new Error('no log folder given.');
  if (!(Number(limitMb) > 0)) throw new Error(`the limit must be a number of megabytes above 0, not ${limitMb}.`);
  if (!existsSync(dir)) throw new Error(`the log folder ${dir} does not exist.`);
  const logs = logsIn(dir);
  const trimmed = [];
  const failed = [];
  for (const log of logs) {
    try {
      if (lstatSync(log).size <= limitMb * MB) continue;
      trimmed.push({ log, bytes: await trimOne(log) });
    } catch (err) {
      failed.push({ log, message: err?.message ?? String(err) });
    }
  }
  return { trimmed, failed, checked: logs.length };
}

/** The earlier copy trimOne leaves beside `log`. */
export const earlierCopyOf = (log) => `${log}.1.gz`;

/**
 * The text of a log's earlier copy (`<log>.1.gz`), for the readers that look
 * for a lane's last pass (scripts/heartbeat.mjs, tracker/pipeline.mjs): right
 * after a trim the log itself is empty, and the last pass line is only in
 * the copy (SP-458). Returns `{ readable: true, text }`, with empty text
 * when there is no copy, or `{ readable: false, why }` when the copy cannot
 * be read or is damaged; it never throws. A copy holding a second gzip
 * member (lines written while it was compressed) reads as one text.
 *
 * `tailBytes`, when given, keeps only the end of the text, from a whole line.
 */
export function readEarlierCopy(log, { tailBytes = null } = {}) {
  const copy = earlierCopyOf(log);
  let packed;
  try {
    packed = readFileSync(copy);
  } catch (err) {
    if (err?.code === 'ENOENT') return { readable: true, text: '' };
    return { readable: false, why: err?.code || err?.message || String(err) };
  }
  let text;
  try {
    text = packed.length ? gunzipSync(packed).toString('utf8') : '';
  } catch (err) {
    return { readable: false, why: `the earlier copy ${copy} is damaged (${err?.code || err?.message || err})` };
  }
  if (tailBytes != null && Buffer.byteLength(text, 'utf8') > tailBytes) {
    const buf = Buffer.from(text, 'utf8');
    const end = buf.subarray(buf.length - tailBytes).toString('utf8');
    text = end.slice(end.indexOf('\n') + 1);
  }
  return { readable: true, text };
}
