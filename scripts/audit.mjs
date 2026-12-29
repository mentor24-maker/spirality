#!/usr/bin/env node
/**
 * audit.mjs — `npm run audit`: file the report ticket of an audit (SP-858,
 * the second slice of SP-850).
 *
 *   npm run audit -- [--project <checkout folder>] [--level light|standard|deep]
 *
 * THIS SLICE FILES THE TICKET AND STOPS. It starts no audit: the background
 * run, the lock, the time limits and the failure handling follow in the next
 * ticket. What it does:
 *
 *   1. checks the level and that the folder is a project (it has a
 *      spirality.project.json); nothing is filed when either is wrong (exit 2);
 *   2. files the report ticket in THAT project's queue through the door
 *      (`scripts/clickup.mjs task`, acting for the folder via
 *      SPIRALITY_PROJECT), named, typed, tagged and marked hand-run only, whose
 *      first line says the audit is running, its level and when it started;
 *   3. reads the ticket back and checks the name, tag and first line;
 *   4. prints the ticket's link (the manifest's trackerUrl) and exits 0.
 *
 * No `--project` means Spirality itself, as with the installer. The shape of
 * the ticket (name, tag, marker lines) lives in lib/auditReport.js; the steps
 * of an audit live only in commands/audit/SKILL.md. No project's name, id or
 * path is written here: they come from the folder's own manifest.
 *
 * Exit: 0 filed and read back, 1 a write or read-back failed (it says what;
 * a ticket that did land is named), 2 asked wrongly (nothing filed).
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ProjectConfigError, loadProjectConfig } from '../lib/projectConfig.mjs';

const require = createRequire(import.meta.url);
const A = require('../lib/auditReport.js');

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SPIRALITY_ROOT = resolve(HERE, '..');
const KNOWN_FLAGS = new Set(['project', 'level']);

/** `--name value` / `--name=value` pairs. Returns { flags } or { error }. */
export function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(argv[i]);
    if (!m || !KNOWN_FLAGS.has(m[1])) return { error: `unknown argument "${argv[i]}"; use --project <folder> and --level light|standard|deep` };
    const value = m[2] !== undefined ? m[2] : argv[i + 1];
    if (m[2] === undefined) i += 1;
    if (value === undefined || value === '' || String(value).startsWith('--')) return { error: `--${m[1]} needs a value` };
    flags[m[1]] = value;
  }
  return { flags };
}

/**
 * Read a folder's manifest through the shared loader (so an older settings
 * file that says productSlug reads the same as a current one):
 * { slug, trackerUrl } or { error }.
 */
export function readProject(folder) {
  let config;
  try { config = loadProjectConfig({ project: folder, env: {} }); } catch (e) {
    if (e instanceof ProjectConfigError) return { error: e.message };
    throw e;
  }
  if (!config.projectSlug) return { error: `${folder}'s settings file names no projectSlug` };
  if (!config.trackerUrl) return { error: `${folder}'s settings file names no trackerUrl` };
  return { slug: String(config.projectSlug), trackerUrl: String(config.trackerUrl).replace(/\/+$/, '') };
}

/** The real door: `scripts/clickup.mjs <args>` acting for `folder`, under Doppler. */
export function realDoor(folder) {
  return (args) => {
    const r = spawnSync(process.execPath, [join(SPIRALITY_ROOT, 'scripts', 'with_doppler.mjs'), process.execPath, join(SPIRALITY_ROOT, 'scripts', 'clickup.mjs'), ...args], {
      cwd: SPIRALITY_ROOT, encoding: 'utf8', env: { ...process.env, SPIRALITY_PROJECT: folder }, timeout: 120_000,
    });
    return { status: r.status === null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
  };
}

/**
 * File the report ticket and read it back. `door(args)` runs one door command
 * and returns { status, stdout, stderr }. Returns { ok, id, link, name, lines }.
 */
export function fileReport({ project, level, when = new Date(), door }) {
  const name = A.reportName({ level, project: project.slug, when });
  const dir = mkdtempSync(join(tmpdir(), 'audit-report-'));
  try {
    const bodyFile = join(dir, 'body.md');
    const idFile = join(dir, 'id.txt');
    writeFileSync(bodyFile, A.runningDescription({ level, when }));
    const made = door(['task', '--name', name, '--body-file', bodyFile, '--status', A.REPORT_STATUS,
      '--tags', A.REPORT_TAG, '--type', A.REPORT_TYPE, '--started-by', 'agent', '--id-out', idFile]);
    const id = existsSync(idFile) ? readFileSync(idFile, 'utf8').trim() : '';
    if (made.status !== 0) {
      // Only a refusal before anything was written (exit 2) proves nothing was filed.
      const landed = id ? ` The ticket ${id} did land but did not read back whole; check it by hand.`
        : made.status === 2 ? ' Nothing was filed.'
          : ` It is not known whether a ticket was filed; look in the queue for one named "${name}".`;
      return { ok: false, id, why: `the door could not file the report ticket (exit ${made.status}): ${(made.stderr || made.stdout).trim().split('\n').slice(-3).join(' | ')}.${landed}` };
    }
    if (!id) return { ok: false, id, why: 'the door said it filed the ticket but gave no id, so it cannot be read back' };
    const back = door(['get', '--task', id]);
    if (back.status !== 0) return { ok: false, id, why: `${id} was filed but could not be read back (exit ${back.status})` };
    const text = back.stdout;
    const first = (text.split(/^---$/m)[1] || '').trim().split('\n', 1)[0];
    const problems = [];
    if (!new RegExp(`^name:\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm').test(text)) problems.push('its name is not the one asked for');
    if (!/^tags:\s.*\baudit-report\b/m.test(text)) problems.push(`it lacks the ${A.REPORT_TAG} tag`);
    if (!first.startsWith(A.RUNNING_PREFIX)) problems.push('its first line does not say the audit is running');
    if (!text.includes(A.HAND_RUN_LINE) || !text.includes(A.FILED_BY_LINE)) problems.push('it lacks a marker line');
    if (problems.length) return { ok: false, id, why: `${id} was filed but read back wrong: ${problems.join('; ')}` };
    return { ok: true, id, name, link: `${project.trackerUrl}/t/${id}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The command. Returns the exit code. */
export function main(argv, { door, out = console.log, err = console.error, when, base } = {}) {
  const parsed = parseArgs(argv);
  if (parsed.error) { err(`audit: ${parsed.error}. Nothing was filed.`); return 2; }
  const lvl = A.parseLevel(parsed.flags.level);
  if (!lvl.ok) { err(`audit: ${lvl.why}. Nothing was filed.`); return 2; }
  // npm runs this from Spirality's folder; a relative path means the one the person typed it in.
  const folder = resolve(base || process.env.INIT_CWD || process.cwd(), parsed.flags.project || SPIRALITY_ROOT);
  const project = readProject(folder);
  if (project.error) { err(`audit: ${project.error}. Nothing was filed.`); return 2; }
  const done = fileReport({ project, level: lvl.level, when, door: door || realDoor(folder) });
  if (!done.ok) { err(`audit: ${done.why}`); return 1; }
  out(`Filed ${done.id}: "${done.name}"`);
  out(`  ${done.link}`);
  out('  (This slice files the ticket only. No audit was started.)');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
