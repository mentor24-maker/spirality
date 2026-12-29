#!/usr/bin/env node
/**
 * production_sql_report.mjs — write this project's "Production SQL" health
 * report from Spirality's own reading of production (SP-684).
 *
 *   node scripts/production_sql_report.mjs --project <project folder>
 *        --every-seconds <how often the relay runs> [--dry-run]
 *
 * Run by the relay each pass (scripts/lib/relay_production_sql.sh). Reads the
 * project's database files and production with lib/productionSql.mjs (read
 * only), then says the answer once through the `health-report` door:
 *
 *   missing     alarm, the waiting files in the note (a count when they do
 *               not all fit in its 300 characters)
 *   ok          ok, only when production was read and nothing is missing
 *   cannot-tell warn, "could not read production: <reason>"; a warn keeps
 *               the banner, as the contract says
 *   none        the project names no database folder: its old report is
 *               removed (`health-report --clear`, SP-845), never replaced by an
 *               `ok`, since production was not read. A manifest that cannot be
 *               read, and a database folder with no reader settings, clear
 *               nothing.
 *
 * `--every` is the relay's own gap, so a relay that stopped shows Cannot Tell.
 * Exit 0 written and read back, or cleared (or nothing there to clear), 1 the report did not
 * save, 2 bad usage or a bad manifest. A secret value is never in a note: the
 * reader scrubs every reason of the values it fetched.
 */

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadProjectConfig, ProjectConfigError } from '../lib/projectConfig.mjs';
import { checkProductionSql } from '../lib/productionSql.mjs';
import { PRODUCTION_SQL_CHECK, MAX_NOTE, MAX_EVERY } from '../lib/healthReport.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));

/** The note for files that wait: the paths while they fit, the count when they do not. */
export function missingNote(files) {
  const n = files.length;
  const head = `${n} database file${n === 1 ? '' : 's'} not on production`;
  const full = `${head}: ${files.join(', ')}`;
  if (full.length <= MAX_NOTE) return full;
  const shown = [];
  let text = `${head}: `;
  for (const f of files) {
    const more = `, and ${n - shown.length - 1} more`;
    const next = text + (shown.length ? ', ' : '') + f;
    if (next.length + more.length > MAX_NOTE) break;
    shown.push(f);
    text = next;
  }
  if (!shown.length) return head;
  return `${text}, and ${n - shown.length} more`;
}

function oneLine(text) {
  return String(text).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
}

/** The report an answer becomes, or null when nothing is to be written. */
export function reportFor(answer) {
  switch (answer.state) {
    case 'none': return null;
    case 'ok': return { state: 'ok', note: `production was read; all ${answer.checked} database files have run` };
    case 'missing': return { state: 'alarm', note: missingNote(answer.files) };
    default: {
      const note = oneLine(`could not read production: ${answer.reason}`);
      return { state: 'warn', note: note.length > MAX_NOTE ? `${note.slice(0, MAX_NOTE - 1)}…` : note };
    }
  }
}

/** The door acts for the project it is told of; without this it would use SPIRALITY_PROJECT or Spirality (SP-845 review). */
function doorEnv(project) {
  return project ? { ...process.env, SPIRALITY_PROJECT: project } : process.env;
}

/** The door's clear for the Production SQL report. Its words go to the log. */
export function clearThroughDoor({ cwd = resolve(HERE, '..'), project } = {}) {
  const r = spawnSync('npm', ['run', '--silent', 'clickup', '--', 'health-report', '--check', PRODUCTION_SQL_CHECK, '--clear'], { cwd, env: doorEnv(project), encoding: 'utf8', timeout: 60_000 });
  return { code: r.status ?? 1, said: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

/** Whole minutes for a gap in seconds, never less than 1, never past the door's limit. */
export function everyMinutes(seconds) {
  return Math.min(MAX_EVERY, Math.max(1, Math.ceil(seconds / 60)));
}

/** The default way to say it: the door, from the folder this script lives in. Its words go to the log. */
export function sayThroughDoor(report, { cwd = resolve(HERE, '..'), project } = {}) {
  const r = spawnSync('npm', ['run', '--silent', 'clickup', '--', 'health-report', '--check', PRODUCTION_SQL_CHECK, '--state', report.state, '--every', String(report.every), '--note', report.note], { cwd, env: doorEnv(project), encoding: 'utf8', timeout: 60_000 });
  return { code: r.status ?? 1, said: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

export async function main(argv, deps = {}) {
  const log = deps.log ?? ((l) => console.log(l));
  const err = deps.err ?? ((l) => console.error(l));
  const arg = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  const dry = argv.includes('--dry-run');
  const seconds = Number(arg('every-seconds'));
  if (!arg('project') || !Number.isInteger(seconds) || seconds < 1) {
    err('usage: node scripts/production_sql_report.mjs --project <project folder> --every-seconds <seconds> [--dry-run]');
    return 2;
  }
  const root = resolve(arg('project'));
  let config;
  try {
    config = loadProjectConfig({ project: root, cwd: root });
  } catch (e) {
    if (e instanceof ProjectConfigError) { err(e.message); return 2; }
    throw e;
  }
  const answer = await checkProductionSql({ root, sqlPaths: config.sqlPaths, productionSql: config.productionSql }, deps.reader ?? {});
  const report = reportFor(answer);
  if (!report) {
    if (dry) { log(`production-sql: would clear any old "${PRODUCTION_SQL_CHECK}" report: ${answer.reason}`); return 0; }
    const { code, said } = (deps.clear ?? clearThroughDoor)({ project: root });
    if (code !== 0) {
      log(`production-sql: FAILED — the old "${PRODUCTION_SQL_CHECK}" report was not cleared (the door exited ${code}). ${said}`.trim());
      return 1;
    }
    log(`production-sql: ${answer.reason}; ${/\bcleared\b/.test(said) ? 'the old report was cleared and read back as gone' : 'there was no old report to clear'}`);
    return 0;
  }
  report.every = everyMinutes(seconds);
  if (dry) { log(`production-sql: would report ${report.state} (every ${report.every} min): ${report.note}`); return 0; }
  const { code, said } = (deps.say ?? sayThroughDoor)(report, { project: root });
  if (code !== 0) {
    log(`production-sql: FAILED — the "${PRODUCTION_SQL_CHECK}" report (${report.state}) was not saved (the door exited ${code}). ${said}`.trim());
    return 1;
  }
  log(`production-sql: ${report.state}, saved and read back: ${report.note}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
