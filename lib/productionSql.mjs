/**
 * productionSql.mjs — which of a project's database files have not run on
 * production? (SP-682, docs/LOOP_CONTRACT.md "Which database files have not
 * run on production")
 *
 * Reads only, never writes. The project's manifest supplies names: `sqlPaths`
 * (the folders) and `productionSql` (how production records what has run, and
 * the Doppler key names of the access token and project reference). Nothing
 * project-specific is written here.
 *
 * The answer is `{ state, ... }`:
 *   ok          production was read; every file's version is in its history
 *   missing     `files`: versions not in the history, oldest first
 *   cannot-tell `reason`: no reader settings, a key not fetched, a failed
 *               connection or read. Never "ok".
 *   none        the project names no database folder
 *
 * Two kinds of project (`productionSql.history`):
 *   supabase-migrations  numbered files, each recorded in production's
 *                        migration history; `missing` lists the unrecorded
 *   plain-files          hand-run files with no history: production's tables
 *                        and columns are probed for what the files declare
 *                        (lib/unappliedSql.js); `missing` lists the files
 *                        that declare something production lacks, and
 *                        `missingObjects` says what. `explained` in the
 *                        manifest excuses a file with a reason; it is still
 *                        listed, as `excused`, never hidden.
 *
 * The history is read through Supabase's management web interface with plain
 * `fetch` (the Mini has no psql and the repository no database package).
 * A secret value never reaches an answer: every reason is scrubbed of the
 * values this run fetched.
 */

import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import unapplied from './unappliedSql.js';

const run = promisify(execFile);

export const HISTORY_QUERY = 'select version from supabase_migrations.schema_migrations';
/** Every column of every table in the public schema: the plain-files probe. */
export const STRUCTURE_QUERY = `select table_name as "table", column_name as "column" from information_schema.columns where table_schema = 'public'`;

/** The version a migration file's name starts with, or null (not a migration). */
export function migrationVersion(filename) {
  return /^(\d+)_.+\.sql$/.exec(filename)?.[1] ?? null;
}

/** The project's migration files under its database folders: [{ version, path }], oldest first. */
export function listMigrationFiles(root, folders, { readDir = (d) => readdirSync(d) } = {}) {
  const out = [];
  for (const folder of folders) {
    const clean = folder.replace(/^(\.?\/)+/, '').replace(/\/+$/, '');
    for (const name of readDir(join(root, clean))) {
      const version = migrationVersion(name);
      if (version) out.push({ version, path: `${clean}/${name}` });
    }
  }
  return out.sort((a, b) => (a.version < b.version ? -1 : a.version > b.version ? 1 : a.path < b.path ? -1 : 1));
}

/** The project's plain SQL files under its database folders: [{ file, sql }], by path. */
export function listPlainFiles(root, folders, { readDir = (d) => readdirSync(d), readFile = (f) => readFileSync(f, 'utf8') } = {}) {
  const out = [];
  for (const folder of folders) {
    const clean = folder.replace(/^(\.?\/)+/, '').replace(/\/+$/, '');
    for (const name of readDir(join(root, clean))) {
      if (name.endsWith('.sql')) out.push({ file: `${clean}/${name}`, sql: readFile(join(root, clean, name)) });
    }
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/**
 * Files that are not on disk yet (a pull request's own, read at its head
 * commit, SP-681), folded into the listing; one already listed is replaced.
 * `extra` is [{ path, sql? }]; plain files need their `sql`.
 */
export function withExtraFiles(files, extra, plain) {
  if (!extra || !extra.length) return files;
  const by = new Map(files.map((f) => [plain ? f.file : f.path, f]));
  for (const e of extra) {
    if (plain) by.set(e.path, { file: e.path, sql: String(e.sql ?? '') });
    else {
      const version = migrationVersion(e.path.split('/').pop());
      if (version) by.set(e.path, { version, path: e.path });
    }
  }
  const key = plain ? 'file' : 'path';
  return [...by.values()].sort((a, b) => (plain ? (a.file < b.file ? -1 : 1) : (a.version < b.version ? -1 : a.version > b.version ? 1 : a[key] < b[key] ? -1 : 1)));
}

/** The default way to fetch a key's value from Doppler. Never printed. */
export async function dopplerSecret(name, { project, config }) {
  const { stdout } = await run('doppler', ['secrets', 'get', name, '--plain', '--project', project, '--config', config, '--no-check-version'], { timeout: 30_000 });
  const value = stdout.replace(/\r?\n$/, '');
  if (!value) throw new Error('the key is empty');
  return value;
}

/** The default history read: the version column, through the management web interface. */
export async function managementQuery({ token, ref, query = HISTORY_QUERY, fetchImpl = fetch }) {
  const res = await fetchImpl(`https://api.supabase.com/v1/projects/${encodeURIComponent(ref)}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`production answered HTTP ${res.status}`);
  return res.json();
}

function scrub(text, secrets) {
  let out = String(text);
  for (const s of secrets) if (s) out = out.split(s).join('[hidden]');
  return out;
}

/**
 * @param {{ root: string, sqlPaths?: string[], productionSql?: object|null }} project
 * @param {{ getSecret?: Function, query?: Function, readDir?: Function }} [deps] stubs for tests
 */
export async function checkProductionSql(project, deps = {}) {
  const { root, sqlPaths = [], productionSql = null } = project;
  const { getSecret = dopplerSecret, query = managementQuery, readDir, readFile, extraFiles = [] } = deps;
  if (!sqlPaths.length) return { state: 'none', reason: 'the project names no database folder (sqlPaths)' };
  if (!productionSql) return { state: 'cannot-tell', noSettings: true, reason: 'no reader settings (productionSql) for a project with a database folder' };

  const secrets = [];
  const cannot = (reason) => ({ state: 'cannot-tell', reason: scrub(reason, secrets) });
  const plain = productionSql.history === 'plain-files';
  let files;
  try {
    files = plain ? listPlainFiles(root, sqlPaths, { readDir, readFile }) : listMigrationFiles(root, sqlPaths, { readDir });
    files = withExtraFiles(files, extraFiles, plain);
  } catch (e) {
    return cannot(`could not list the database files: ${e.message}`);
  }

  const where = { project: productionSql.dopplerProject, config: productionSql.dopplerConfig };
  let token;
  let ref;
  try {
    token = await getSecret(productionSql.tokenKey, where);
    if (token) secrets.push(token);
  } catch (e) {
    return cannot(`could not get ${productionSql.tokenKey} from Doppler: ${e.message}`);
  }
  try {
    ref = await getSecret(productionSql.refKey, where);
    if (ref) secrets.push(ref);
  } catch (e) {
    return cannot(`could not get ${productionSql.refKey} from Doppler: ${e.message}`);
  }
  if (!token || !ref) return cannot('a key came back empty');

  if (plain) return judgePlainFiles({ files, productionSql, query: (q) => query({ token, ref, query: q }), cannot });

  let rows;
  try {
    rows = await query({ token, ref });
  } catch (e) {
    return cannot(`could not read production's migration history: ${e.message}`);
  }
  if (!Array.isArray(rows) || !rows.every((r) => r && typeof r.version === 'string' && r.version)) {
    return cannot("production's migration history came back in a shape that cannot be read");
  }
  const ran = new Set(rows.map((r) => r.version));
  const missing = files.filter((f) => !ran.has(f.version));
  return missing.length ? { state: 'missing', files: missing.map((f) => f.path) } : { state: 'ok', checked: files.length };
}

/**
 * The plain-files half: read production's structure once and judge every
 * declared table and column against it (lib/unappliedSql.js). Anything but a
 * clean reading is cannot-tell.
 */
async function judgePlainFiles({ files, productionSql, query, cannot }) {
  let rows;
  try {
    rows = await query(STRUCTURE_QUERY);
  } catch (e) {
    return cannot(`could not read production's structure: ${e.message}`);
  }
  if (!Array.isArray(rows) || !rows.every((r) => r && typeof r.table === 'string' && typeof r.column === 'string')) {
    return cannot("production's structure came back in a shape that cannot be read");
  }
  const { expected } = unapplied.expectedObjects(files);
  const judged = unapplied.judge({
    expected,
    live: rows,
    explained: productionSql.explained || {},
    present: files.map((f) => f.file),
  });
  if (judged.verdict === unapplied.VERDICT.CANNOT_TELL) return cannot(judged.reason);
  const excused = judged.excused.map((f) => ({ file: f.file, reason: f.reason }));
  const extra = excused.length ? { excused } : {};
  if (judged.verdict === unapplied.VERDICT.OK) return { state: 'ok', checked: files.length, ...extra };
  return {
    state: 'missing',
    files: judged.files.map((f) => f.file),
    missingObjects: Object.fromEntries(judged.files.map((f) => [f.file, f.missing.map(unapplied.describeMissing)])),
    ...extra,
  };
}

function excusedLines(answer) {
  return (answer.excused || []).map((e) => `\n  explained, not counted: ${e.file}: ${e.reason}`).join('');
}

/** One printable line per answer, for the command. */
export function describeAnswer(answer) {
  switch (answer.state) {
    case 'none': return `nothing to check: ${answer.reason}`;
    case 'ok': return `ok: all ${answer.checked} database files have run on production${excusedLines(answer)}`;
    case 'missing': {
      const lines = answer.files.map((f) => `  ${f}${answer.missingObjects?.[f] ? ` (production lacks ${answer.missingObjects[f].join(', ')})` : ''}`);
      return `missing: ${answer.files.length} database file(s) not on production${answer.missingObjects ? '' : ', oldest first'}:\n${lines.join('\n')}${excusedLines(answer)}`;
    }
    default: return `cannot tell: ${answer.reason}`;
  }
}
