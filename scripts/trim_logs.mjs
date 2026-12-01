#!/usr/bin/env node
/**
 * Trim the logs in one log folder to a bounded size (SP-485, lib/logTrim.mjs).
 *
 *   node scripts/trim_logs.mjs --dir <log folder> [--limit-mb <N>]
 *
 * The nightly backup job (scripts/run_backup.sh) runs it on the folder its
 * own log is in, which is the project config's `logDir`, before the backup,
 * so a disk filled by logs is freed before the backup needs room.
 * `LOG_TRIM_LIMIT_MB` sets the limit when `--limit-mb` is not given.
 *
 * Prints one `log trim OK` line (with a line per log it trimmed), or one
 * `log trim FAILED` line per log it could not trim, and exits 1 then.
 */
import { DEFAULT_LIMIT_MB, trimLogs } from '../lib/logTrim.mjs';

function arg(name) {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
}

const stamp = () => new Date().toString();
const dir = arg('--dir');
const limitText = arg('--limit-mb') ?? process.env.LOG_TRIM_LIMIT_MB;
const limitMb = limitText === undefined || limitText === '' ? DEFAULT_LIMIT_MB : Number(limitText);

try {
  const { trimmed, failed, checked } = await trimLogs({ dir, limitMb });
  for (const t of trimmed) {
    console.log(`${stamp()} log trimmed: ${t.log} (${(t.bytes / 1024 / 1024).toFixed(1)} MB moved to ${t.log}.1.gz)`);
  }
  for (const f of failed) {
    console.error(`${stamp()} log trim FAILED: ${f.log}: ${f.message}. That log is left as it was.`);
  }
  if (failed.length) process.exit(1);
  console.log(`${stamp()} log trim OK: ${checked} log(s) in ${dir} checked, ${trimmed.length} over ${limitMb} MB trimmed.`);
} catch (err) {
  console.error(`${stamp()} log trim FAILED: ${err.message} No log was trimmed.`);
  process.exit(1);
}
