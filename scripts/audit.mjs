#!/usr/bin/env node
/**
 * audit.mjs — `npm run audit`: file the report ticket of an audit (SP-858,
 * the second slice of SP-850).
 *
 *   npm run audit -- [--project <checkout folder>] [--level light|standard|deep] [--changes-only]
 *
 * `--changes-only` (SP-851, for a project whose manifest sets audit.changesOnly) tells a
 * light or standard run to read only what changed since the last audit (the last 30 days
 * when there is none). A deep audit reads the whole project, so the two together are refused.
 *
 * What it does, in order:
 *
 *   1. checks the level and that the folder is a project (it has a
 *      spirality.project.json); nothing is filed when either is wrong (exit 2);
 *   2. ends any run a restart cut off, then refuses (exit 3, nothing filed)
 *      when an audit is already running for any project, the pipeline or the
 *      project is paused, a usage limit is in force, or the project's Spirality
 *      release has no commands/audit/SKILL.md;
 *   3. takes the one lock, files the report ticket in THAT project's queue
 *      through the door (named, typed, tagged, marked hand-run only, first line
 *      saying the audit is running), and reads it back;
 *   4. starts the audit as a one-off launchd job (not kept alive) that removes itself when done
 *      (scripts/run_audit.sh), prints the ticket's link and returns. With
 *      `--foreground` it runs the same script attached instead, for tests and
 *      for watching.
 *
 * No `--project` means Spirality itself, as with the installer. The shape of
 * the ticket (name, tag, marker lines) lives in lib/auditReport.js; the steps
 * of an audit live only in commands/audit/SKILL.md. No project's name, id or
 * path is written here: they come from the folder's own manifest.
 *
 * Exit: 0 started, 1 a write, read-back or launch failed (it says what; a
 * ticket that did land is named and marked failed), 2 asked wrongly (nothing
 * filed), 3 refused for a reason that may pass (nothing filed).
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ProjectConfigError, loadProjectConfig } from '../lib/projectConfig.mjs';
import * as lock from './lib/auditRun.mjs';
import { expandLogDir } from './lib/laneFiles.mjs';

const require = createRequire(import.meta.url);
const A = require('../lib/auditReport.js');

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SPIRALITY_ROOT = resolve(HERE, '..');
const KNOWN_FLAGS = new Set(['project', 'level']);
const BARE_FLAGS = new Set(['foreground', 'changes-only']);

/** `--name value` / `--name=value` pairs. Returns { flags } or { error }. */
export function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(argv[i]);
    if (m && BARE_FLAGS.has(m[1]) && m[2] === undefined) { flags[m[1]] = true; continue; }
    if (!m || !KNOWN_FLAGS.has(m[1])) return { error: `unknown argument "${argv[i]}"; use --project <folder>, --level light|standard|deep, --changes-only and --foreground` };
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
 * { slug, trackerUrl, logDir, laneName } or { error }.
 */
export function readProject(folder) {
  let config;
  try { config = loadProjectConfig({ project: folder, env: {} }); } catch (e) {
    if (e instanceof ProjectConfigError) return { error: e.message };
    throw e;
  }
  if (!config.projectSlug) return { error: `${folder}'s settings file names no projectSlug` };
  if (!config.trackerUrl) return { error: `${folder}'s settings file names no trackerUrl` };
  return { slug: String(config.projectSlug), trackerUrl: String(config.trackerUrl).replace(/\/+$/, ''), logDir: expandLogDir(config.logDir), laneName: config.laneName };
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

/** The Spirality folder this project's audit reads its command from: its own `main`, or the release the tracker names. */
export function realRelease({ folder, slug, logDir }) {
  if (resolve(folder) === SPIRALITY_ROOT) return { ok: true, dir: SPIRALITY_ROOT };
  const r = spawnSync(process.execPath, [join(SPIRALITY_ROOT, 'scripts', 'lib', 'releaseCheckout.mjs'), 'prepare', '--root', SPIRALITY_ROOT, '--project', slug, '--pid', String(process.pid), '--dry-run'], { encoding: 'utf8', timeout: 300_000 });
  const first = (r.stdout || '').split('\n')[0].trim();
  if (!first || !existsSync(first)) return { ok: false, why: `no Spirality release is ready for ${slug} (the release check exited ${r.status}: ${(r.stdout || r.stderr || '').trim().split('\n').slice(1, 3).join(' | ')})` };
  return { ok: true, dir: first };
}

/** The project's lane environment as `NAME=value` words, as the lanes hand it to its pause command. */
function laneEnvPairs(env) {
  const r = spawnSync(process.execPath, [join(SPIRALITY_ROOT, 'scripts', 'lib', 'laneSettings.mjs'), 'env'], { encoding: 'utf8', env, timeout: 60_000 });
  if (r.status !== 0) return { error: (r.stderr || '').trim().split('\n')[0] || `exit ${r.status}` };
  return { pairs: (r.stdout || '').split('\0').filter(Boolean) };
}

/** The Claude account the switch names now (CLAUDE_ACCOUNT in the Doppler project the lanes sign in from), or '' when it cannot be read: a limit on another account then holds as before. */
function switchAccount({ env }) {
  const own = loadProjectConfig({ project: SPIRALITY_ROOT, env: {} });
  if (!own.dopplerProject || !own.dopplerConfig) return '';
  const r = spawnSync(env.DOPPLER_BIN || 'doppler', ['secrets', 'get', 'CLAUDE_ACCOUNT', '--plain', '--project', own.dopplerProject, '--config', own.dopplerConfig, '--no-check-version'], { cwd: SPIRALITY_ROOT, encoding: 'utf8', env, timeout: 60_000 });
  const who = r.status === 0 ? String(r.stdout || '').trim() : '';
  return /^[A-Za-z0-9][A-Za-z0-9_]*$/.test(who) ? who : '';
}

/** A usage limit or quiet window recorded for a lane name in a log folder: the reason, or null. */
function policyHold({ laneName, logDir, env, account }) {
  const policy = spawnSync(process.execPath, [join(SPIRALITY_ROOT, 'scripts', 'loop_policy.mjs'), 'check', '--lane', `${laneName}/audit`, '--dir', expandLogDir(logDir), '--slug', laneName, ...(account ? ['--account', account] : [])], { encoding: 'utf8', env, timeout: 60_000 });
  const [action, seconds, ...rest] = (policy.stdout || '').trim().split(/\s+/);
  if ((action === 'stand-down' || action === 'quiet') && Number(seconds) > 0) return `a usage limit or quiet window is in force: ${rest.join(' ').split(' — not starting')[0]}`;
  return null;
}

/**
 * Is the pipeline or the project paused, or a usage limit in force? Returns
 * null, or the reason. The run signs in with Spirality's own Claude account and
 * records its limits in Spirality's log folder (as every project's lanes do), so
 * both the project's own record and Spirality's are read.
 */
export function realPaused({ folder, project, limits = true, lane = 'loop-build' }) {
  const env = { ...process.env, SPIRALITY_PROJECT: folder };
  const door = spawnSync(join(SPIRALITY_ROOT, 'scripts', 'pause_check.sh'), [lane], { encoding: 'utf8', env, timeout: 120_000 });
  // pause_check.sh answers for ONE lane (loop-build for the audit, which has none of its own; the relay for the monthly card): its words name it.
  if (door.status !== 0) return `the pipeline or its ${lane === 'loop-build' ? 'build lane' : `${lane} lane`} is paused, or the pause could not be read: ${(door.stdout || door.stderr || `exit ${door.status}`).trim().split('\n')[0]}`;
  const cmd = spawnSync(process.execPath, [join(SPIRALITY_ROOT, 'scripts', 'lib', 'laneSettings.mjs'), 'pause-command'], { encoding: 'utf8', env, timeout: 60_000 });
  if (cmd.status !== 0) return `the project's pause command could not be read (${(cmd.stderr || '').trim().split('\n')[0]})`;
  const argv = (cmd.stdout || '').split('\0').filter(Boolean);
  if (argv.length) {
    const laneEnv = laneEnvPairs(env);
    if (laneEnv.error) return `the project's lane environment could not be read (${laneEnv.error})`;
    const ran = spawnSync('env', [...laneEnv.pairs, ...argv], { encoding: 'utf8', cwd: folder, env, timeout: 120_000 });
    if (ran.status !== 0) {
      const said = String(ran.stdout || '').trim().split('\n')[0];
      const how = ran.status === null ? `could not be run${ran.error ? `: ${ran.error.message}` : ''}` : `exited ${ran.status}${said ? `: ${said}` : ''}`;
      return `${project.slug} is treated as paused (its pause command ${how})`;
    }
  }
  // The monthly card (SP-851) asks only whether the project or pipeline is paused: a usage limit holds the audit, not the question.
  if (!limits) return null;
  const own = loadProjectConfig({ project: SPIRALITY_ROOT, env: {} });
  // The account the switch names now, so a limit written on another account is lifted, as the lanes do. Read only while a stand-down is on file.
  const standFile = (c) => join(expandLogDir(c.logDir), `${c.laneName}-standdown`);
  const account = existsSync(standFile(own)) || existsSync(standFile(project)) ? switchAccount({ env }) : '';
  return policyHold({ laneName: project.laneName, logDir: project.logDir, env, account })
    || policyHold({ laneName: own.laneName, logDir: own.logDir, env: { ...process.env, SPIRALITY_PROJECT: SPIRALITY_ROOT }, account });
}

/** run_audit.sh's exit code for a run whose hand-over (the report check, the card) failed. */
export const HANDOVER_FAILED = 4;

/** The label of the one-off launchd job for a report ticket. */
const jobLabel = (ticket) => `com.spirality.audit.${String(ticket).toLowerCase().replace(/[^a-z0-9]/g, '')}`;

const xml = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The one-off job's property list: it runs once at load and is NOT kept alive,
 * so a script that exits early (a bad level, a file that will not load) or is
 * killed is never started again (`launchctl submit` restarts a job every ten
 * seconds, and its `-e` is the error-log path, not an environment value).
 */
export function jobPlist({ label, argv, out, env }) {
  const strings = (list) => list.map((v) => `    <string>${xml(v)}</string>`).join('\n');
  const pairs = Object.entries(env).map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`).join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">', '<dict>',
    `  <key>Label</key>\n  <string>${xml(label)}</string>`,
    `  <key>ProgramArguments</key>\n  <array>\n${strings(argv)}\n  </array>`,
    `  <key>EnvironmentVariables</key>\n  <dict>\n${pairs}\n  </dict>`,
    `  <key>StandardOutPath</key>\n  <string>${xml(out)}</string>`,
    `  <key>StandardErrorPath</key>\n  <string>${xml(out)}</string>`,
    '  <key>RunAtLoad</key>\n  <true/>',
    '  <key>KeepAlive</key>\n  <false/>',
    '</dict>', '</plist>', '',
  ].join('\n');
}

/**
 * Start run_audit.sh: attached when `foreground`, otherwise as a one-off
 * launchd job (a property list loaded into the user's domain, not kept alive),
 * which the script removes when it ends. `script` is a test's stand-in.
 * Returns { ok } or { ok: false, why }.
 */
export function realLaunch({ foreground, folder, level, ticket, codeDir, log, logDir, changesOnly = false, script = join(SPIRALITY_ROOT, 'scripts', 'run_audit.sh'), label: given }) {
  const args = ['--project', folder, '--level', level, '--ticket', ticket, '--code-dir', codeDir, '--log', log, ...(changesOnly ? ['--changes-only'] : [])];
  if (foreground) {
    const r = spawnSync('/bin/bash', [script, ...args], { stdio: 'inherit', env: process.env });
    // 4 is "the run happened but its ticket could not be marked": the ticket is not ours to call failed, the next sweep ends it.
    if (r.status === HANDOVER_FAILED) return { ok: true, handoverFailed: true };
    return r.status === 0 ? { ok: true } : { ok: false, why: `run_audit.sh exited ${r.status === null ? `on ${r.signal}` : r.status}` };
  }
  const label = given || jobLabel(ticket);
  const out = join(logDir, `audit-${String(ticket).toLowerCase()}.launchd.log`);
  const plist = join(logDir, `${label}.plist`);
  const env = Object.fromEntries(['PATH', 'HOME', 'DOPPLER_BIN', 'CLAUDE_BIN', 'AUDIT_LOG_DIR'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  writeFileSync(plist, jobPlist({ label, argv: ['/bin/bash', script, ...args, '--label', label], out, env }));
  const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
  const r = spawnSync(process.env.LAUNCHCTL_BIN || 'launchctl', ['bootstrap', `gui/${uid}`, plist], { encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) { rmSync(plist, { force: true }); return { ok: false, why: `launchctl bootstrap failed (exit ${r.status}): ${(r.stderr || r.stdout || '').trim().split('\n').pop()}` }; }
  return { ok: true, label };
}

/** The command. Returns the exit code. */
export function main(argv, deps = {}) {
  const { door, out = console.log, err = console.error, when, base, env = process.env } = deps;
  const parsed = parseArgs(argv);
  if (parsed.error) { err(`audit: ${parsed.error}. Nothing was filed.`); return 2; }
  // `npm run audit --project=<folder>` without the bare `--` is eaten by npm, which would audit Spirality at standard.
  if ((env.npm_config_project && !parsed.flags.project) || (env.npm_config_level && !parsed.flags.level)) {
    err('audit: npm took --project/--level for itself, so they never reached the command. Write npm run audit -- --project <folder> --level <level> (note the bare --). Nothing was filed.');
    return 2;
  }
  const lvl = A.parseLevel(parsed.flags.level);
  if (!lvl.ok) { err(`audit: ${lvl.why}. Nothing was filed.`); return 2; }
  if (parsed.flags['changes-only'] && lvl.level === 'deep') { err('audit: --changes-only cannot go with a deep audit, which reads the whole project. Nothing was filed.'); return 2; }
  // npm runs this from Spirality's folder; a relative path means the one the person typed it in.
  const folder = resolve(base || process.env.INIT_CWD || process.cwd(), parsed.flags.project || SPIRALITY_ROOT);
  const project = readProject(folder);
  if (project.error) { err(`audit: ${project.error}. Nothing was filed.`); return 2; }
  const theDoor = door || realDoor(folder);
  // `~/loop-logs` as the manifest writes it is made a real path: launchd and the lock folder both need one.
  const logDir = expandLogDir(deps.logDir || env.AUDIT_LOG_DIR || loadProjectConfig({ project: SPIRALITY_ROOT, env: {} }).logDir);
  const alarm = deps.alarm || lock.realAlarm('', folder);

  // A run a restart cut off is ended first, so its lock never blocks this start.
  const swept = lock.sweep({ logDir, door: deps.sweepDoor || lock.doorFor, alarm, alive: deps.alive, now: deps.now });
  if (swept.found) for (const l of swept.say) out(`audit: ${l}`);

  const held = lock.readLock(logDir);
  if (held && lock.holderLive(held, { alive: deps.alive, now: deps.now })) { err(`audit: ${lock.heldSentence(held)}. One audit runs at a time. Nothing was filed.`); return 3; }
  const paused = (deps.paused || realPaused)({ folder, project });
  if (paused) { err(`audit: not starting: ${paused}. Nothing was filed.`); return 3; }
  const release = (deps.release || realRelease)({ folder, slug: project.slug, logDir });
  if (!release.ok) { err(`audit: ${release.why}. Nothing was filed.`); return 3; }
  const commandFile = join(release.dir, 'commands', 'audit', 'SKILL.md');
  if (!existsSync(commandFile)) { err(`audit: ${project.slug}'s Spirality release (${release.dir}) has no commands/audit/SKILL.md, so it cannot run an audit yet. Nothing was filed.`); return 3; }

  const startedAt = (when || new Date()).getTime();
  const taken = lock.acquire(logDir, { pid: process.pid, adopted: false, startedAt, folder, slug: project.slug, level: lvl.level, ticket: 'not yet filed', link: '', log: '' });
  if (!taken.ok) { err(`audit: ${lock.heldSentence(taken.held)}. One audit runs at a time. Nothing was filed.`); return 3; }
  const done = fileReport({ project, level: lvl.level, when, door: theDoor });
  if (!done.ok) {
    // A ticket that landed but read back wrong is marked failed (the lock keeps its id, so a failed marking is retried by a sweep).
    if (!done.id) { lock.release(logDir); err(`audit: ${done.why}`); return 1; }
    lock.update(logDir, { ticket: done.id, link: `${project.trackerUrl}/t/${done.id}` });
    const info = lock.readLock(logDir);
    const ended = info ? lock.endRun({ door: theDoor, info, outcome: { kind: 'not-started', why: done.why }, alarm }) : { ok: false };
    if (ended.ok) lock.release(logDir);
    err(`audit: ${done.why} ${done.id} says so${ended.ok ? '' : ' (and could not be marked; the next audit or relay pass tries again)'}.`);
    return 1;
  }
  const log = join(logDir, `audit-${done.id.toLowerCase()}.log`);
  lock.update(logDir, { ticket: done.id, link: done.link, log });
  out(`Filed ${done.id}: "${done.name}"`);
  out(`  ${done.link}`);

  const started = (deps.launch || realLaunch)({ foreground: Boolean(parsed.flags.foreground), folder, level: lvl.level, ticket: done.id, codeDir: release.dir, log, logDir, changesOnly: Boolean(parsed.flags['changes-only']) });
  if (!started.ok) {
    // The ticket landed but nothing runs: say so on it, free the lock.
    const info = lock.readLock(logDir);
    const ended = info ? lock.endRun({ door: theDoor, info, outcome: { kind: 'not-started', why: started.why }, alarm }) : { ok: false };
    if (ended.ok) lock.release(logDir);
    err(`audit: the audit could not be started: ${started.why}. ${done.id} says so${ended.ok ? '' : ' (and could not be marked; look at it by hand)'}.`);
    return 1;
  }
  if (started.handoverFailed) {
    err(`audit: the audit ran, but handing ${done.id} over failed (the run's own log says why); the ticket and the lock are left for the next audit or relay pass to end.`);
    return 1;
  }
  if (parsed.flags.foreground) out('  (The audit ran attached; the ticket says how it ended.)');
  else out(`  The audit is running in the background (${started.label || 'launchd job'}); the ticket's first line says when it started.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
