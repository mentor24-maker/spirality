/**
 * projectConfig.mjs — the one place a project's ids, names, paths and phrases
 * come from. Every substrate module reads this object instead of a literal,
 * so the same code serves StarCaster, WaveCenter and Spirality itself
 * (CLAUDE.md, engineering rule 2: a literal list id in a module is a bug).
 *
 * The values live in `spirality.project.json` at the consuming repository's
 * root. `loadProjectConfig()` finds it by walking up from the current folder,
 * applies the environment overrides StarCaster already uses, and checks every
 * key. A missing key, an id that is not a number, or a key nobody knows about
 * stops the caller with a message that names the key and the file — a typo
 * never silently becomes "use some other project's queue".
 *
 * THE FIELDS are written down once, in docs/PROJECT_MANIFEST.md: what each
 * is for, its kind, whether it is required, its default and an example, and
 * the manifest's version (`MANIFEST_VERSION`). `SCHEMA` below is the same
 * list in code; projectConfig.test.mjs fails when the two differ. A field
 * added, removed or given a new meaning raises the version, in both places.
 *
 * Ids may be written as numbers or as strings of digits; they come back as
 * strings, so `Number(config.operatorUserId)` is the caller's choice.
 *
 * THE OLD NAMES (SP-130). Until November 2026 two keys were spelled
 * `productSlug` and `productScripts` (and the setup's answers file had a
 * `productName`). A file that still uses them loads exactly as before: the
 * reader moves each old name to its new one (`OLD_NAMES`) before checking,
 * so every caller reads `projectSlug` / `projectScripts` only. A file that
 * gives one field under both names is accepted when the two values are the
 * same and refused, naming both, when they differ, so the reader never
 * silently picks one. Removing the old names is a later ticket, once every
 * project's own settings file has moved over. To show which projects still
 * need the rename, `loadProjectConfig({ onOldName })` reports each old name a
 * file used (`oldNamesIn`), without changing what it loads, and
 * `npm run doctor` and the setup wizard's first look (`npm run onboard:look`)
 * print one warning line per old name (`oldNameWarning`).
 */

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';

export const CONFIG_FILE = 'spirality.project.json';

/**
 * The manifest format this Spirality reads (docs/PROJECT_MANIFEST.md). A
 * manifest must say it, as `"manifestVersion": 2`; any other number is
 * refused before any lane runs, naming what it found and what it expects.
 */
export const MANIFEST_VERSION = 2;

/**
 * The one opt-in for a manifest written before `manifestVersion` existed
 * (SP-507). Only the relay's worktree clean-up sets it, so it can read the few
 * keys `stale-worktrees` needs from Upwork Blaster's, PressPlay's and Normie's
 * older manifests. Set to "1" it lets a manifest with NO `manifestVersion`
 * load; a wrong version number is still refused, and so is every other fault,
 * and with it unset (every lane, every other command) nothing changes.
 */
export const ACCEPT_UNVERSIONED_ENV = 'SPIRALITY_ACCEPT_UNVERSIONED_MANIFEST';

/** Where a project's owner reads the format. */
export const MANIFEST_DOC = 'docs/PROJECT_MANIFEST.md';

/** Every key, its kind, and the environment variable that overrides it (if any). */
export const SCHEMA = Object.freeze({
  manifestVersion: { kind: 'version' },
  workspaceId:     { kind: 'id', env: 'CLICKUP_WORKSPACE_ID' },
  spaceId:         { kind: 'id', env: 'CLICKUP_SPACE_ID' },
  loopQueueListId: { kind: 'id', env: 'CLICKUP_LOOP_QUEUE_LIST' },
  operatorUserId:  { kind: 'id', env: 'CLICKUP_OPERATOR_ID' },
  machineUserId:   { kind: 'id', env: 'CLICKUP_MACHINE_ID' },
  githubRepo:      { kind: 'repo' },
  dopplerProject:  { kind: 'string' },
  dopplerConfig:   { kind: 'string' },
  dopplerOperatorConfig: { kind: 'string', optional: true, default: null, nullable: true },
  dopplerLaneTokenFile: { kind: 'string', optional: true, default: null, nullable: true },
  dopplerWriteTokenFile: { kind: 'string', optional: true, default: null, nullable: true },
  ownLanes:        { kind: 'string', optional: true, default: null, nullable: true },
  launchdPrefix:   { kind: 'string' },
  logDir:          { kind: 'string' },
  mergePhrases:    { kind: 'phrases', nonEmpty: true },
  governancePaths: { kind: 'strings' },
  sqlPaths:        { kind: 'strings', optional: true, default: Object.freeze([]) },
  // How Spirality reads which database files have run on production (SP-682):
  // lib/productionSql.mjs. Names only, never a value. No key: no reader.
  productionSql:   { kind: 'productionSql', optional: true, default: null, nullable: true },
  // Ignored files the worktree clean-up may delete (SP-662). Null (no list) is
  // not the same as [] (nothing beyond the built-in names): lib/worktreeFacts.mjs.
  rebuildableIgnored: { kind: 'strings', optional: true, default: null, nullable: true },
  // Build-output folders idle-worktree slimming may delete beyond the built-in
  // tool names (SP-812): lib/worktreeFacts.mjs SLIMMABLE. None: built-ins only.
  slimmableFolders: { kind: 'strings', optional: true, default: Object.freeze([]) },
  // Name starts of this project's own temporary folders the daily sweep may
  // remove (SP-664): lib/tempLeftovers.js. No list: the project is not swept.
  tempLeftoverPrefixes: { kind: 'strings', optional: true, default: Object.freeze([]) },
  autoMergeLanes:  { kind: 'strings' },
  operatorName:    { kind: 'string' },
  projectSlug:     { kind: 'slug' },
  laneName:        { kind: 'slug', optional: true, default: null, nullable: true },
  legacyMachinePrefixes: { kind: 'strings' },
  projectScripts:  { kind: 'pathMap' },
  tracker:         { kind: 'oneOf', values: ['clickup', 'api'], optional: true, default: 'clickup' },
  trackerPrefix:   { kind: 'prefix', optional: true, default: null },
  trackerPort:     { kind: 'port', optional: true, default: null },
  trackerHost:     { kind: 'string', optional: true, default: '127.0.0.1' },
  trackerDataDir:  { kind: 'string', optional: true, default: null },
  trackerUrl:      { kind: 'url', env: 'TRACKER_URL', optional: true, default: null },
  trackerApiUrl:   { kind: 'url', env: 'TRACKER_API_URL', optional: true, default: null },
  trackerPublicUrl: { kind: 'funnelUrl', optional: true, default: null, nullable: true },
  trackerPageUrl:  { kind: 'url', httpsOnly: true, optional: true, default: null, nullable: true },
  tailscaleLabel:  { kind: 'string', optional: true, default: null, nullable: true },
  tailscaleSocket: { kind: 'string', optional: true, default: null, nullable: true },
  busProject:      { kind: 'slug', optional: true, default: null, nullable: true },
  projectLanes:    { kind: 'lanes', optional: true, default: Object.freeze([]) },
  preMergeCommand: { kind: 'command', optional: true, default: null, nullable: true },
  applicationChecks: { kind: 'appChecks', optional: true, default: Object.freeze([]) },
  cardChecks:      { kind: 'cardChecks', optional: true, default: Object.freeze([]) },
  lanePauseCommand: { kind: 'command', optional: true, default: null, nullable: true },
  laneEnv:         { kind: 'envMap', optional: true, default: Object.freeze({}) },
  audit:           { kind: 'audit', optional: true, default: Object.freeze({ changesOnly: false }) },
  usageLimitSleep: { kind: 'boolean', optional: true, default: false },
  // The shared UX rulebook (SP-870): set in Spirality's own file only; and the commit each project's copy matches.
  sharedRulebook:  { kind: 'sharedRulebook', optional: true, default: null, nullable: true },
  rulebookCommit:  { kind: 'rulebookCommit', optional: true, default: null, nullable: true },
  laneHeartbeatCommand: { kind: 'command', optional: true, default: null, nullable: true },
  server:          { kind: 'server', optional: true, default: null, nullable: true },
  checkInUrlKey:   { kind: 'envName', optional: true, default: 'CHECKIN_URL' },
});

/**
 * `server` (SP-442, docs/PROJECT_MANIFEST.md): the project's own server on
 * the Mini, which the runners restart after a pull that changes a path it
 * watches. `job` is the launchd job's name after `<launchdPrefix>.`; these
 * are the runners' own jobs, so a project server may never be named one of
 * them (restarting the relay from inside the relay would kill the pass).
 */
export const PRODUCTION_SQL_FIELDS = Object.freeze(['history', 'dopplerProject', 'dopplerConfig', 'tokenKey', 'refKey']);
// Optional: the files a plain-files project has deliberately not run, each with its reason (SP-683).
export const PRODUCTION_SQL_OPTIONAL_FIELDS = Object.freeze(['explained']);
export const PRODUCTION_SQL_HISTORIES = Object.freeze(['supabase-migrations', 'plain-files']);

export const SERVER_FIELDS = Object.freeze(['job', 'port', 'watch']);
const SERVER_JOBS_TAKEN = Object.freeze(['tracker', 'tracker-backup', 'relay']);

/**
 * `laneEnv` (docs/PROJECT_MANIFEST.md): the variables a project's lanes export
 * for every pass. A name is capitals, digits and underscores, starting with a
 * capital. These are refused, because the runner, git, node or the shell
 * already own them, and a project setting one would quietly change how every
 * pass runs or signs in. The runner hands these to the pass and the pause
 * command only, never sets them in its own shell (scripts/loop_runner.sh).
 */
export const LANE_ENV_RESERVED = Object.freeze([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'PWD', 'OLDPWD', 'IFS', 'LANG', 'TZ',
  // bash's read-only names (setting one fails) and the names that change how
  // a shell behaves.
  'UID', 'EUID', 'PPID', 'SHELLOPTS', 'BASHOPTS', 'ENV', 'POSIXLY_CORRECT', 'CDPATH', 'PS4', 'GLOBIGNORE',
]);
export const LANE_ENV_RESERVED_PREFIXES = Object.freeze([
  'LOOP_', 'TRACKER_', 'SPIRALITY_', 'CLAUDE_', 'ANTHROPIC_', 'DOPPLER_', 'GIT_', 'GH_', 'NODE_', 'NPM_', 'RUN_WITH_',
  // BASH_ENV, BASH_XTRACEFD and the rest; the locale; the macOS and Linux
  // loaders, which change what every program loads.
  'BASH_', 'LC_', 'DYLD_', 'LD_',
]);
/**
 * A name with one of these words in it (between underscores, or at an end)
 * reads like a secret. laneEnv is written in a public file, so it never holds
 * one: secrets come from Doppler.
 */
export const LANE_ENV_SECRET_WORDS = Object.freeze(['TOKEN', 'SECRET', 'PASSWORD', 'PASSWD', 'KEY', 'AUTH', 'CREDENTIAL', 'CREDENTIALS']);

/**
 * One entry of `applicationChecks` (SP-264): each field, and whether it may
 * be left out. The relay ticks every 10 minutes, so a check cannot run more
 * often than that; a check's time limit is at most 5 minutes, so one stuck
 * check cannot hold up the pass.
 */
export const APPLICATION_CHECK_FIELDS = Object.freeze({
  name: { required: true },
  command: { required: true },
  everyMinutes: { required: true },
  alarm: { required: false, default: true },
  timeoutSeconds: { required: false, default: 60 },
});
export const APPLICATION_CHECK_MIN_MINUTES = 10;

/**
 * One entry of `cardChecks` (SP-629): a read-only fact a card may wait on
 * (`Check: project <name>`). The command is a list, never a shell string, and
 * its time limit is short because the relay runs it inside its own pass.
 */
export const CARD_CHECK_FIELDS = Object.freeze({
  name: { required: true },
  command: { required: true },
  timeoutSeconds: { required: false, default: 20 },
});
export const CARD_CHECK_MAX_TIMEOUT = 60;
export const APPLICATION_CHECK_MAX_TIMEOUT = 300;

/**
 * Lane names a project's `projectLanes` may never use, because the secret
 * each would make (TRACKER_TOKEN_<LANE>) is already spoken for: the built-in
 * tracker seats (scripts/lib/expectedSecrets.mjs TRACKER_SEATS, kept in step
 * by its test) and TRACKER_TOKEN_NAME, the variable the runner sets to say
 * which secret to read. Refused when the config loads, so one bad entry can
 * never reach the door and lock every lane out.
 */
export const RESERVED_LANE_NAMES = Object.freeze(['operator', 'loop-build', 'loop-review', 'loop-intake', 'relay', 'hand-run', 'app', 'name']);

/**
 * What is wrong with `value` as a `projectLanes` list, in words that follow
 * `"projectLanes" ...`, or null when it is a good one. Lane names become
 * secret names (TRACKER_TOKEN_<LANE>), so each is lower-case words joined by
 * single dashes: two different names can never make the same secret, and
 * none holds a character a shell or Doppler would trip on. A name listed
 * twice is refused, not merged. The tracker checks the names a project's
 * door sends it (`npm run clickup -- project-lanes`) with this same rule.
 */
export function projectLanesProblem(value) {
  if (!Array.isArray(value)) return `must be a list of lane names, got ${JSON.stringify(value)}`;
  const bad = value.find((v) => typeof v !== 'string' || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(v));
  if (bad !== undefined) return `entry ${JSON.stringify(bad)} is not a lane name (lower-case letters and digits, words joined by single dashes, e.g. "loop-handoff")`;
  const twice = value.find((v, i) => value.indexOf(v) !== i);
  if (twice !== undefined) return `lists ${JSON.stringify(twice)} twice`;
  const taken = value.find((v) => RESERVED_LANE_NAMES.includes(v));
  if (taken !== undefined) {
    return `entry ${JSON.stringify(taken)} is taken: its secret, TRACKER_TOKEN_${taken.toUpperCase().replaceAll('-', '_')}, is ${taken === 'name' ? 'the variable every runner sets to say which secret to read' : 'a built-in tracker seat\'s'}. A project's own lane needs a name of its own`;
  }
  return null;
}

/** The ports Tailscale Funnel can publish on. */
export const FUNNEL_PORTS = Object.freeze([443, 8443, 10000]);

export class ProjectConfigError extends Error {
  constructor(message) { super(message); this.name = 'ProjectConfigError'; }
}

/** Each field's old name and the name it has now (SP-130). */
export const OLD_NAMES = Object.freeze({
  productSlug: 'projectSlug',
  productName: 'projectName',
  productScripts: 'projectScripts',
});

const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A copy of `raw` with every old field name (`OLD_NAMES`) moved to its new
 * one. The same value under both names is fine; two different values are
 * refused with a message naming both names, never one picked silently.
 * Used for the settings file and the setup's answers file alike.
 */
export function withProjectNames(raw, { file = CONFIG_FILE } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const out = { ...raw };
  for (const [oldName, newName] of Object.entries(OLD_NAMES)) {
    if (!Object.hasOwn(out, oldName)) continue;
    if (Object.hasOwn(out, newName) && !sameValue(out[newName], out[oldName])) {
      throw new ProjectConfigError(`${file}: "${newName}" is ${JSON.stringify(out[newName])} but its old name "${oldName}" is ${JSON.stringify(out[oldName])}; keep "${newName}" only`);
    }
    if (!Object.hasOwn(out, newName)) out[newName] = out[oldName];
    delete out[oldName];
  }
  return out;
}

/**
 * The old field names (`OLD_NAMES`) `raw` uses, each with the name it has
 * now, in `OLD_NAMES` order: `[{ oldName, newName }]`, empty for a file that
 * uses the new names only (or is not an object). Reads `raw`, never changes it.
 */
export function oldNamesIn(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.entries(OLD_NAMES)
    .filter(([oldName]) => Object.hasOwn(raw, oldName))
    .map(([oldName, newName]) => ({ oldName, newName }));
}

/** The one warning line for an old name in `file`, as the doctor and the first look print it. */
export function oldNameWarning({ oldName, newName }, file = CONFIG_FILE) {
  return `${file} uses the old name "${oldName}"; rename it to "${newName}".`;
}

/** Walk up from `startDir` to the nearest folder holding spirality.project.json. */
export function findConfigFile(startDir = process.cwd()) {
  let dir = resolve(startDir);
  for (;;) {
    const candidate = join(dir, CONFIG_FILE);
    if (existsSync(candidate)) return candidate;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function checkValue(key, value, spec, where) {
  const fail = (why) => { throw new ProjectConfigError(`${where}: "${key}" ${why}`); };
  switch (spec.kind) {
    case 'id':
      if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
      if (typeof value === 'string' && /^[0-9]+$/.test(value)) return value;
      return fail(`must be a numeric ClickUp id (digits only), got ${JSON.stringify(value)}`);
    // The manifest's format version: a whole number, and exactly the one
    // this Spirality reads. "1" as a string is refused too, so a manifest
    // written by hand says the number the document says.
    case 'version':
      if (value === MANIFEST_VERSION) return value;
      return fail(`is ${JSON.stringify(value)}, but this Spirality reads manifest version ${MANIFEST_VERSION} (the format is in ${MANIFEST_DOC})`);
    case 'port':
      if (typeof value === 'string' && /^[0-9]+$/.test(value)) value = Number(value);
      if (Number.isInteger(value) && value >= 1 && value <= 65535) return value;
      return fail(`must be a port number from 1 to 65535, got ${JSON.stringify(value)}`);
    case 'repo':
      if (typeof value === 'string' && /^[\w.-]+\/[\w.-]+$/.test(value)) return value;
      return fail(`must be a GitHub repository written owner/name, got ${JSON.stringify(value)}`);
    case 'string':
      if (typeof value === 'string' && value.trim()) return value;
      return fail(`must be a non-empty string, got ${JSON.stringify(value)}`);
    // The name of a key in Doppler (SP-450 `checkInUrlKey`): the name only,
    // never the value, which is a secret.
    case 'envName':
      if (typeof value === 'string' && /^[A-Z][A-Z0-9_]*$/.test(value)) return value;
      return fail(`must be the name of a key in Doppler: capital letters, digits and underscores, starting with a capital (e.g. "CHECKIN_URL"), got ${JSON.stringify(value)}`);
    case 'slug':
      if (typeof value === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(value)) return value;
      return fail(`must be a short lower-case name (letters, digits and dashes), got ${JSON.stringify(value)}`);
    case 'pathMap':
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return fail(`must be an object of name -> path, got ${JSON.stringify(value)}`);
      }
      for (const [k, v] of Object.entries(value)) {
        if (typeof v !== 'string' || !v.trim()) {
          return fail(`entry "${k}" must be a non-empty path, got ${JSON.stringify(v)}`);
        }
      }
      return Object.freeze({ ...value });
    case 'prefix':
      if (typeof value === 'string' && /^[A-Z][A-Z0-9]*$/.test(value)) return value;
      return fail(`must be capital letters and digits, beginning with a letter, got ${JSON.stringify(value)}`);
    case 'url': {
      let u = null;
      try { u = typeof value === 'string' ? new URL(value) : null; } catch { u = null; }
      const schemes = spec.httpsOnly ? ['https:'] : ['http:', 'https:'];
      if (u && schemes.includes(u.protocol) && !u.username && !u.password && /^\/?$/.test(u.pathname) && !u.search && !u.hash) {
        // The parsed origin, never the raw string: "http://host:7420/?" and
        // " http://host:7420 " parse clean but would be stored as written.
        return u.origin;
      }
      return fail(`must be ${spec.httpsOnly ? 'an https' : 'an http or https'} address with no path, query or sign-in in it, got ${JSON.stringify(value)}`);
    }
    case 'funnelUrl': {
      let u = null;
      try { u = typeof value === 'string' ? new URL(value) : null; } catch { u = null; }
      const port = u && (u.port === '' ? 443 : Number(u.port));
      if (u && u.protocol === 'https:' && !u.username && !u.password && /^\/?$/.test(u.pathname) && !u.search && !u.hash && FUNNEL_PORTS.includes(port)) {
        return u.origin;
      }
      return fail(`must be an https address with no path, on a port Tailscale Funnel publishes (${FUNNEL_PORTS.join(', ')}), got ${JSON.stringify(value)}`);
    }
    case 'oneOf':
      if (typeof value === 'string' && spec.values.includes(value)) return value;
      return fail(`must be one of ${spec.values.map((v) => JSON.stringify(v)).join(', ')}, got ${JSON.stringify(value)}`);
    case 'strings':
      if (!Array.isArray(value) || !value.every((v) => typeof v === 'string' && v.trim())) {
        return fail(`must be a list of non-empty strings, got ${JSON.stringify(value)}`);
      }
      if (spec.nonEmpty && value.length === 0) return fail('must list at least one entry');
      return Object.freeze([...value]);
    // The rule is projectLanesProblem's, shared with the tracker.
    case 'lanes': {
      const problem = projectLanesProblem(value);
      if (problem) return fail(problem);
      return Object.freeze([...value]);
    }
    // A list of comment phrases, matched as a WHOLE comment after the comment
    // is normalized (mergeOnComment's `normalizeCommand`: lower-cased, spaces
    // collapsed, emphasis and trailing sentence punctuation dropped). The
    // matcher normalizes these entries too, so casing and punctuation here are
    // harmless. What is NOT harmless is a phrase with no letter or digit in it
    // at all: `"."` normalizes away to the empty string, which would equal
    // every empty comment and merge on silence. That one is refused, naming
    // the entry (review of 86bcgmnpy, round 3).
    case 'phrases': {
      if (!Array.isArray(value) || !value.every((v) => typeof v === 'string' && v.trim())) {
        return fail(`must be a list of non-empty strings, got ${JSON.stringify(value)}`);
      }
      if (spec.nonEmpty && value.length === 0) return fail('must list at least one entry');
      const empty = value.find((v) => !/[a-z0-9]/i.test(v));
      if (empty !== undefined) {
        return fail(`entry ${JSON.stringify(empty)} has no letter or digit, so it can never be a phrase anyone types`);
      }
      return Object.freeze([...value]);
    }
    // A switch: true or false, never a word that reads like one ("yes",
    // "false" as a string), so a lane is never quietly on or off by a typo.
    case 'boolean':
      if (typeof value === 'boolean') return value;
      return fail(`must be true or false, got ${JSON.stringify(value)}`);
    // A command run without a shell: the program, then each argument, as
    // separate strings, so nothing in it is ever re-read by a shell.
    case 'command':
      if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && v.trim())) {
        return fail(`must be a command written as a list of non-empty strings, the program first (e.g. ["node", "scripts/apply_migrations.mjs"]), got ${JSON.stringify(value)}`);
      }
      return Object.freeze([...value]);
    // Environment variables for every lane pass: NAME -> plain text. A bad
    // name is refused naming it, never skipped, so a setting meant to reach
    // the passes is never silently missing.
    case 'envMap': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return fail(`must be an object of NAME -> value, e.g. {"EXAMPLE_CALLER": "scheduled"}, got ${JSON.stringify(value)}`);
      }
      for (const [name, v] of Object.entries(value)) {
        if (!/^[A-Z][A-Z0-9_]*$/.test(name)) {
          return fail(`entry ${JSON.stringify(name)} is not a variable name: capital letters, digits and underscores only, starting with a capital (e.g. "EXAMPLE_CALLER")`);
        }
        if (LANE_ENV_RESERVED.includes(name) || LANE_ENV_RESERVED_PREFIXES.some((p) => name.startsWith(p))) {
          return fail(`entry ${JSON.stringify(name)} is taken: the runner, git, node or the shell already sets it, or it changes how a shell or program behaves (names refused: ${LANE_ENV_RESERVED.join(', ')}, and any starting ${LANE_ENV_RESERVED_PREFIXES.join(', ')})`);
        }
        if (name.split('_').some((w) => LANE_ENV_SECRET_WORDS.includes(w))) {
          return fail(`entry ${JSON.stringify(name)} reads like a secret; this file is public, so a secret goes in Doppler, never here`);
        }
        if (typeof v !== 'string' || /[\u0000-\u001f\u007f]/.test(v)) {
          return fail(`entry ${JSON.stringify(name)} must be plain text on one line, got ${JSON.stringify(v)}`);
        }
      }
      return Object.freeze({ ...value });
    }
    // A project's application checks (SP-264, docs/PROJECT_MANIFEST.md):
    // each `{ name, command, everyMinutes, alarm?, timeoutSeconds? }`. A bad
    // entry is refused naming the entry and the field, never skipped, so a
    // check that was meant to watch something is never silently off.
    case 'appChecks': {
      if (!Array.isArray(value)) return fail(`must be a list of checks, each { "name", "command", "everyMinutes" }, got ${JSON.stringify(value)}`);
      const seen = new Set();
      const out = value.map((entry, i) => {
        const label = `entry ${i + 1}${entry && typeof entry.name === 'string' && entry.name ? ` ("${entry.name}")` : ''}`;
        const bad = (field, why) => fail(`${label}: "${field}" ${why}`);
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return fail(`${label} must be an object { "name", "command", "everyMinutes" }, got ${JSON.stringify(entry)}`);
        for (const field of Object.keys(entry)) {
          if (!Object.hasOwn(APPLICATION_CHECK_FIELDS, field)) return fail(`${label}: unknown field "${field}" (the fields are: ${Object.keys(APPLICATION_CHECK_FIELDS).join(', ')})`);
        }
        for (const [field, f] of Object.entries(APPLICATION_CHECK_FIELDS)) {
          if (f.required && !Object.hasOwn(entry, field)) return fail(`${label}: missing field "${field}"`);
        }
        if (typeof entry.name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(entry.name)) return bad('name', `must be a short lower-case name (letters, digits and dashes), got ${JSON.stringify(entry.name)}`);
        if (seen.has(entry.name)) return bad('name', 'is listed twice; each check needs a name of its own');
        seen.add(entry.name);
        if (typeof entry.command !== 'string' || !entry.command.trim()) return bad('command', `must be the shell command to run, as one non-empty string, got ${JSON.stringify(entry.command)}`);
        if (!Number.isInteger(entry.everyMinutes) || entry.everyMinutes < APPLICATION_CHECK_MIN_MINUTES) {
          return bad('everyMinutes', `must be a whole number of minutes, ${APPLICATION_CHECK_MIN_MINUTES} or more (the relay ticks every ${APPLICATION_CHECK_MIN_MINUTES} minutes), got ${JSON.stringify(entry.everyMinutes)}`);
        }
        if (Object.hasOwn(entry, 'alarm') && typeof entry.alarm !== 'boolean') return bad('alarm', `must be true or false, got ${JSON.stringify(entry.alarm)}`);
        if (Object.hasOwn(entry, 'timeoutSeconds') && (!Number.isInteger(entry.timeoutSeconds) || entry.timeoutSeconds < 1 || entry.timeoutSeconds > APPLICATION_CHECK_MAX_TIMEOUT)) {
          return bad('timeoutSeconds', `must be a whole number of seconds from 1 to ${APPLICATION_CHECK_MAX_TIMEOUT}, got ${JSON.stringify(entry.timeoutSeconds)}`);
        }
        return Object.freeze({
          name: entry.name,
          command: entry.command,
          everyMinutes: entry.everyMinutes,
          alarm: Object.hasOwn(entry, 'alarm') ? entry.alarm : APPLICATION_CHECK_FIELDS.alarm.default,
          timeoutSeconds: Object.hasOwn(entry, 'timeoutSeconds') ? entry.timeoutSeconds : APPLICATION_CHECK_FIELDS.timeoutSeconds.default,
        });
      });
      return Object.freeze(out);
    }
    // A project's card checks (SP-629): `{ name, command, timeoutSeconds? }`,
    // the command a list with no shell. A bad entry is refused naming the
    // entry and the field, never skipped.
    case 'cardChecks': {
      if (!Array.isArray(value)) return fail(`must be a list of checks, each { "name", "command" }, got ${JSON.stringify(value)}`);
      const seen = new Set();
      const out = value.map((entry, i) => {
        const label = `entry ${i + 1}${entry && typeof entry.name === 'string' && entry.name ? ` ("${entry.name}")` : ''}`;
        const bad = (field, why) => fail(`${label}: "${field}" ${why}`);
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return fail(`${label} must be an object { "name", "command" }, got ${JSON.stringify(entry)}`);
        for (const field of Object.keys(entry)) {
          if (!Object.hasOwn(CARD_CHECK_FIELDS, field)) return fail(`${label}: unknown field "${field}" (the fields are: ${Object.keys(CARD_CHECK_FIELDS).join(', ')})`);
        }
        for (const [field, f] of Object.entries(CARD_CHECK_FIELDS)) {
          if (f.required && !Object.hasOwn(entry, field)) return fail(`${label}: missing field "${field}"`);
        }
        if (typeof entry.name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(entry.name)) return bad('name', `must be a short lower-case name (letters, digits and dashes), got ${JSON.stringify(entry.name)}`);
        if (seen.has(entry.name)) return bad('name', 'is listed twice; each check needs a name of its own');
        seen.add(entry.name);
        if (!Array.isArray(entry.command) || entry.command.length === 0 || !entry.command.every((v) => typeof v === 'string' && v.trim())) {
          return bad('command', `must be a command written as a list of non-empty strings, the program first (e.g. ["node", "scripts/has_run.mjs"]), got ${JSON.stringify(entry.command)}`);
        }
        if (Object.hasOwn(entry, 'timeoutSeconds') && (!Number.isInteger(entry.timeoutSeconds) || entry.timeoutSeconds < 1 || entry.timeoutSeconds > CARD_CHECK_MAX_TIMEOUT)) {
          return bad('timeoutSeconds', `must be a whole number of seconds from 1 to ${CARD_CHECK_MAX_TIMEOUT}, got ${JSON.stringify(entry.timeoutSeconds)}`);
        }
        return Object.freeze({
          name: entry.name,
          command: Object.freeze([...entry.command]),
          timeoutSeconds: Object.hasOwn(entry, 'timeoutSeconds') ? entry.timeoutSeconds : CARD_CHECK_FIELDS.timeoutSeconds.default,
        });
      });
      return Object.freeze(out);
    }
    // The shared rulebook (SP-870): `{ name, repo, files }`, each field refused by name. Every word that
    // reaches a ticket from here is held to a plain shape, so a setting can never add a line to one.
    case 'sharedRulebook': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return fail(`must be an object { "name", "repo", "files" }, got ${JSON.stringify(value)}`);
      }
      for (const field of Object.keys(value)) {
        if (!['name', 'repo', 'files'].includes(field)) return fail(`has an unknown field "${field}" (the fields are: name, repo, files)`);
      }
      for (const field of ['name', 'repo', 'files']) {
        if (!Object.hasOwn(value, field)) return fail(`is missing its field "${field}"`);
      }
      if (typeof value.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 .&'-]{0,39}$/.test(value.name)) return fail(`field "name" must be a short display name (letters, digits, spaces), got ${JSON.stringify(value.name)}`);
      if (typeof value.repo !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/.test(value.repo)) return fail(`field "repo" must be "owner/name", got ${JSON.stringify(value.repo)}`);
      if (!Array.isArray(value.files) || value.files.length === 0 || value.files.length > 20 ||
        !value.files.every((f) => typeof f === 'string' && /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(f) && !f.split('/').includes('..'))) {
        return fail(`field "files" must be a list of 1 to 20 repository paths such as "css/tokens.css", got ${JSON.stringify(value.files)}`);
      }
      return Object.freeze({ name: value.name, repo: value.repo, files: Object.freeze([...value.files]) });
    }
    // The commit a project's copy of the rulebook matches (SP-870): 40 hex characters, or "none".
    case 'rulebookCommit': {
      if (typeof value !== 'string' || !(value === 'none' || /^[0-9a-f]{40}$/.test(value))) {
        return fail(`must be a full 40-character commit (lower-case hex) or "none", got ${JSON.stringify(value)}`);
      }
      return value;
    }
    // The monthly audit's settings (SP-851): `{ changesOnly }`, each field refused by name.
    case 'audit': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return fail(`must be an object such as {"changesOnly": true}, got ${JSON.stringify(value)}`);
      }
      for (const field of Object.keys(value)) {
        if (field !== 'changesOnly') return fail(`has an unknown field "${field}" (the only field is: changesOnly)`);
      }
      if (Object.hasOwn(value, 'changesOnly') && typeof value.changesOnly !== 'boolean') {
        return fail(`field "changesOnly" must be true or false, got ${JSON.stringify(value.changesOnly)}`);
      }
      return Object.freeze({ changesOnly: value.changesOnly === true });
    }
    // The project's own server (SP-442): `{ job, port, watch }`, each field
    // refused by name, never skipped, so a server meant to be restarted is
    // never silently left on old code.
    case 'server': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return fail(`must be an object { "job", "port", "watch" }, e.g. {"job": "server", "port": 4190, "watch": ["server/", "package.json"]}, got ${JSON.stringify(value)}`);
      }
      for (const field of Object.keys(value)) {
        if (!SERVER_FIELDS.includes(field)) return fail(`has an unknown field "${field}" (the fields are: ${SERVER_FIELDS.join(', ')})`);
      }
      for (const field of SERVER_FIELDS) {
        if (!Object.hasOwn(value, field)) return fail(`is missing its field "${field}"`);
      }
      const { job, port, watch } = value;
      if (typeof job !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(job)) {
        return fail(`field "job" must be the launchd job's name after "<launchdPrefix>.": lower-case letters, digits and dashes, got ${JSON.stringify(job)}`);
      }
      if (SERVER_JOBS_TAKEN.includes(job) || job.startsWith('loop-')) {
        return fail(`field "job" is ${JSON.stringify(job)}, which is one of Spirality's own jobs (${SERVER_JOBS_TAKEN.join(', ')}, or any loop-…); name the project's server job`);
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return fail(`field "port" must be a port number from 1 to 65535, got ${JSON.stringify(port)}`);
      }
      if (!Array.isArray(watch) || watch.length === 0 || !watch.every((w) => typeof w === 'string' && w.trim())) {
        return fail(`field "watch" must be a list of at least one non-empty path, e.g. ["server/", "package.json"], got ${JSON.stringify(watch)}`);
      }
      const outside = watch.find((w) => w.startsWith('/') || w.startsWith(':') || w.split('/').includes('..'));
      if (outside !== undefined) {
        return fail(`field "watch" entry ${JSON.stringify(outside)} is not a path inside the project's checkout (write it from the checkout's top, e.g. "server/")`);
      }
      return Object.freeze({ job, port, watch: Object.freeze([...watch]) });
    }
    // How production's record of what has run is read (SP-682): every field
    // refused by name. `tokenKey` and `refKey` are NAMES of keys in Doppler,
    // never values (this file is public).
    case 'productionSql': {
      const eg = '{"history": "supabase-migrations", "dopplerProject": "example", "dopplerConfig": "prd", "tokenKey": "EXAMPLE_ACCESS_TOKEN", "refKey": "EXAMPLE_PROJECT_REF"}';
      if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(`must be an object ${eg}, got ${JSON.stringify(value)}`);
      for (const field of Object.keys(value)) {
        if (!PRODUCTION_SQL_FIELDS.includes(field) && !PRODUCTION_SQL_OPTIONAL_FIELDS.includes(field)) {
          return fail(`has an unknown field "${field}" (the fields are: ${[...PRODUCTION_SQL_FIELDS, ...PRODUCTION_SQL_OPTIONAL_FIELDS].join(', ')})`);
        }
      }
      for (const field of PRODUCTION_SQL_FIELDS) {
        if (!Object.hasOwn(value, field)) return fail(`is missing its field "${field}"`);
      }
      if (!PRODUCTION_SQL_HISTORIES.includes(value.history)) {
        return fail(`field "history" must be one of ${PRODUCTION_SQL_HISTORIES.map((v) => JSON.stringify(v)).join(', ')}, got ${JSON.stringify(value.history)}`);
      }
      for (const field of ['dopplerProject', 'dopplerConfig']) {
        if (typeof value[field] !== 'string' || !/^[\w.-]+$/.test(value[field])) return fail(`field "${field}" must be a Doppler name (letters, digits, dots, dashes, underscores), got ${JSON.stringify(value[field])}`);
      }
      for (const field of ['tokenKey', 'refKey']) {
        if (typeof value[field] !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(value[field])) return fail(`field "${field}" must be the NAME of a key in Doppler: capital letters, digits and underscores, starting with a capital, got ${JSON.stringify(value[field])}`);
      }
      const out = Object.fromEntries(PRODUCTION_SQL_FIELDS.map((f) => [f, value[f]]));
      if (Object.hasOwn(value, 'explained')) {
        const ex = value.explained;
        if (value.history !== 'plain-files') return fail('field "explained" belongs to "plain-files" projects only');
        if (!ex || typeof ex !== 'object' || Array.isArray(ex)) return fail(`field "explained" must be an object of file path to reason, got ${JSON.stringify(ex)}`);
        for (const [file, reason] of Object.entries(ex)) {
          if (!file.endsWith('.sql')) return fail(`field "explained" key ${JSON.stringify(file)} must be a database file path ending in .sql`);
          if (typeof reason !== 'string' || !reason.trim()) return fail(`field "explained" needs a reason for ${JSON.stringify(file)}, so the gap stays visible`);
        }
        out.explained = Object.freeze({ ...ex });
      }
      return Object.freeze(out);
    }
    default:
      throw new Error(`projectConfig SCHEMA has an unknown kind for "${key}"`);
  }
}

/**
 * Check a parsed config object against SCHEMA and return a frozen copy with
 * environment overrides applied. `file` is only used to name the file in
 * error messages.
 */
export function validateProjectConfig(raw, { file = CONFIG_FILE, env = {}, acceptUnversioned = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ProjectConfigError(`${file}: must hold one JSON object of settings`);
  }
  raw = withProjectNames(raw, { file });
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(SCHEMA, key)) {
      throw new ProjectConfigError(`${file}: unknown key "${key}" (the known keys are: ${Object.keys(SCHEMA).join(', ')})`);
    }
  }
  const out = {};
  for (const [key, spec] of Object.entries(SCHEMA)) {
    const override = spec.env ? env[spec.env] : undefined;
    if (override !== undefined && override !== '') {
      out[key] = checkValue(key, override, spec, `${spec.env} (overriding ${file})`);
      continue;
    }
    if (!Object.hasOwn(raw, key) && spec.optional) { out[key] = spec.default; continue; }
    // A `nullable` key written as null is the same as left out, so a checked
    // config (which holds it as null) checks again.
    if (spec.nullable && raw[key] === null) { out[key] = null; continue; }
    if (acceptUnversioned && spec.kind === 'version' && !Object.hasOwn(raw, key)) { out[key] = null; continue; }
    if (!Object.hasOwn(raw, key)) {
      const hint = spec.kind === 'version' ? ` (add "${key}": ${MANIFEST_VERSION}, the manifest version this Spirality reads; the format is in ${MANIFEST_DOC})` : '';
      throw new ProjectConfigError(`${file}: missing required key "${key}"${hint}`);
    }
    out[key] = checkValue(key, raw[key], spec, file);
  }
  if (out.tracker === 'api' && !out.trackerUrl) {
    throw new ProjectConfigError(`${file}: "trackerUrl" is required when "tracker" is "api" (the tracker's address, e.g. "http://mini.local:7420")`);
  }
  if (out.applicationChecks.length && !out.busProject) {
    throw new ProjectConfigError(`${file}: "applicationChecks" lists ${out.applicationChecks.length} check(s) but "busProject" names no bus, so what they find would have nowhere to post (docs/TRACKER_MVP.md, "The bus")`);
  }
  if (out.applicationChecks.length && out.tracker !== 'api') {
    throw new ProjectConfigError(`${file}: "applicationChecks" lists ${out.applicationChecks.length} check(s) but "tracker" is "${out.tracker}", and the bus is a tracker project, so every post would be refused (set "tracker": "api", or list no checks yet)`);
  }
  if (out.trackerApiUrl == null) out.trackerApiUrl = out.trackerUrl;
  // The lanes' short name for their files in the log folder: its own field
  // when the manifest writes one, else the tracker slug (docs/PROJECT_MANIFEST.md).
  if (out.laneName == null) out.laneName = out.projectSlug;
  return Object.freeze(out);
}

/**
 * THE NAMED PROJECT (SP-270, docs/INTEGRATION.md move 2). Loop code lives
 * only in Spirality, so Spirality's door, its config reader and its Doppler
 * wrapper must be able to act for another project's checkout from
 * Spirality's own folder. The runner says which by setting this variable to
 * the project's checkout folder (`SPIRALITY_PROJECT=~/WebApps/starcaster`);
 * the scripts that honour it (scripts/clickup.mjs, scripts/project_config.mjs,
 * scripts/with_doppler.mjs) pass it as `project`. An environment variable,
 * not a `--project` option, because it has to reach all three through
 * `npm run` and `doppler run` unchanged, and a session started by hand sets
 * it the same way the runner does. Unset or empty: today's behaviour, the
 * manifest found from the current folder up.
 */
export const PROJECT_ENV = 'SPIRALITY_PROJECT';

/** The checkout folder `env` names in PROJECT_ENV, absolute with `~` expanded, or null. */
export function namedProjectFolder(env = process.env, { cwd = process.cwd(), home = homedir() } = {}) {
  const raw = env?.[PROJECT_ENV];
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const v = raw.trim();
  return resolve(cwd, /^~(\/|$)/.test(v) ? v.replace(/^~/, home) : v);
}

/**
 * Find, read and check the project config. Throws ProjectConfigError with a
 * message naming the file (and the key, when one is at fault).
 *
 * `project`, a checkout folder (namedProjectFolder), reads that folder's own
 * manifest and no other: no walking up, so a named folder with no manifest is
 * refused, naming the file it looked for, rather than quietly falling back to
 * a folder above it (or to Spirality's own queue). `file` wins over both.
 *
 * `onOldName(oldName, newName, path)`, when given, is called once per old
 * field name the file used (`oldNamesIn`), after the file has loaded, so a
 * file that is refused reports nothing. The config returned is the same
 * with or without it.
 */
export function loadProjectConfig({ file, project, cwd = process.cwd(), env = process.env, onOldName } = {}) {
  let path;
  if (file) {
    path = resolve(cwd, file);
  } else if (project) {
    const folder = resolve(cwd, project);
    path = join(folder, CONFIG_FILE);
    if (!existsSync(folder)) throw new ProjectConfigError(`${PROJECT_ENV} names ${folder}, which does not exist (no ${path} to read)`);
    if (!existsSync(path)) throw new ProjectConfigError(`${path}: not found (${PROJECT_ENV} names ${folder} as the project's checkout, and it holds no ${CONFIG_FILE})`);
  } else {
    path = findConfigFile(cwd);
  }
  if (!path) throw new ProjectConfigError(`no ${CONFIG_FILE} found in ${resolve(cwd)} or any folder above it`);
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new ProjectConfigError(`${path}: could not be read (${err.code || err.message})`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ProjectConfigError(`${path}: is not valid JSON (${err.message})`);
  }
  const config = validateProjectConfig(raw, { file: path, env, acceptUnversioned: env?.[ACCEPT_UNVERSIONED_ENV] === '1' });
  if (onOldName) for (const { oldName, newName } of oldNamesIn(raw)) onOldName(oldName, newName, path);
  return config;
}

/**
 * The decision that says project `slug` runs its own lanes (SP-636), read from
 * the `ownLanes` key of the manifest of the project's checkout among `dirs`
 * (the folders that hold the checkouts), or null when no manifest names that
 * slug or none sets the key. An unreadable manifest is skipped: this only
 * adds a refusal, it never blocks on a file it cannot read.
 */
export function ownLanesDecision(slug, dirs) {
  for (const dir of dirs) {
    let names;
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      let raw;
      try { raw = JSON.parse(readFileSync(join(dir, name, CONFIG_FILE), 'utf8')); } catch { continue; }
      if (raw?.projectSlug === slug && typeof raw.ownLanes === 'string' && raw.ownLanes.trim()) return raw.ownLanes.trim();
    }
  }
  return null;
}
