'use strict';

/**
 * The project config, for the CommonJS substrate modules.
 *
 * WHY THIS EXISTS (2026-10-12, task 86bcgmnpy). CLAUDE.md engineering rule 2:
 * nothing project-specific is hard-coded in substrate code — every id, name,
 * path and phrase that differs between projects comes from the project config,
 * and "a literal list id in a module is a bug". The modules moved from
 * StarCaster carry a handful of such literals in the strings they build: the
 * operator's name, and the `[CC-<project>]` tag a loop signs a bus post with.
 *
 * `projectConfig.mjs` is the one reader, and it is ESM. These modules are
 * CommonJS, as they are in StarCaster (rule 3: move, don't rewrite). Node
 * 22.12 and newer let CommonJS `require()` an ESM module that has no top-level
 * await, which `projectConfig.mjs` does not — so the two live together with no
 * second copy of the reader and no rewrite of 13 modules.
 *
 * AN ABSENT CONFIG FALLS BACK; A BROKEN ONE DOES NOT. These are pure decision
 * modules: they are imported to format a sentence or classify a comment, often
 * in a test or a consumer that has no config file yet, so NO config file at all
 * degrades to wording that names no project — "the operator", and a tag of
 * `[CC-loop]`. A project that wants its own name says so in its config.
 *
 * But a file that EXISTS and does not pass its checks is a different thing, and
 * it used to read the same as an absent one (review of 86bcgmnpy, round 2). A
 * single typo'd key — `operatorNmae` — took the whole config down to `null`:
 * the stamp quietly went back to "under the operator's token", the tag to
 * `[CC-loop]`, the project's legacy prefixes were dropped and `projectScripts`
 * became `{}`, which silently re-skipped the very wiring tests that exist to
 * catch an inert fix. Nothing failed, and this PR makes four keys required, so
 * that is exactly what the first project to upgrade would have hit. CLAUDE.md
 * engineering rule 6: a step that fails says so. A config that is present and
 * invalid now THROWS, the same way a Node too old to read it does.
 */

/** Loaded once per working directory (or named project); `null` records that there is no file. */
let cached;
let cachedFor;
/** The same, for `filedTrackerUrl`. */
let filedCache;
let filedCacheFor;

/**
 * The validated project config, or `null` when there is no config file to read.
 * THROWS `ProjectConfigError` when a file is there and does not pass its checks.
 *
 * THE CONFIG IS THE CONSUMER'S, FOUND FROM THE WORKING DIRECTORY — never from
 * this file's own folder. `projectConfig.mjs` walks up from `cwd` by design,
 * and that is the behaviour wanted: once StarCaster depends on this package,
 * `lib/` sits in ITS `node_modules` (a symlink, for a local checkout), so
 * walking up from `__dirname` would find SPIRALITY's config and hand StarCaster
 * a `projectSlug` of "spirality". Caught by installing the package into a
 * throwaway consumer and reading the tag back, 2026-10-12.
 */
function projectConfig() {
  // A Node too old to require() an ESM file is NOT a missing config: falling
  // back here would sign every post `[CC-loop]` with no error at all. So the
  // reader is loaded outside the fallback, and that failure is loud.
  // `package.json` says node >=22.12 for this reason (review of 86bcgmnpy).
  // eslint-disable-next-line global-require
  const { loadProjectConfig, findConfigFile } = require('./projectConfig.mjs');
  const { cwd, project, key } = whereToLook();
  if (cached !== undefined && cachedFor === key) return cached;
  // THE NAMED PROJECT (SP-270). With SPIRALITY_PROJECT naming a checkout, the
  // door runs from Spirality's folder and acts for that project, so these
  // modules must read THAT project's file too, or every note the door posts
  // on its tickets is stamped `[CC-spirality ...]` and judged by Spirality's
  // merge phrases (review of SP-270, round 1). No fallback for a named
  // project: its file missing or broken throws, naming the file, the same
  // way the door itself refuses it.
  if (project) {
    const config = loadProjectConfig({ project, cwd });
    cachedFor = key;
    cached = config;
    return cached;
  }
  // ASK WHETHER THERE IS A FILE FIRST, so "none" and "broken" stay different
  // answers. `loadProjectConfig` reports both as one ProjectConfigError, and
  // catching that is what hid a typo'd key behind the no-project wording.
  const file = findConfigFile(cwd);
  if (!file) {
    cachedFor = key;
    cached = null;
    return cached;
  }
  // No caching around this call: a broken config throws on EVERY read, not
  // once. A cached failure would be a loud first line followed by quiet ones.
  const config = loadProjectConfig({ file, cwd });
  cachedFor = key;
  cached = config;
  return cached;
}

/**
 * Where the config is read from: the checkout SPIRALITY_PROJECT names
 * (SP-270), else the working directory and the folders above it. `key` is
 * what the caches are kept against, so a change to either is a fresh read.
 */
function whereToLook() {
  // eslint-disable-next-line global-require
  const { namedProjectFolder } = require('./projectConfig.mjs');
  const cwd = process.cwd();
  const project = namedProjectFolder(process.env, { cwd });
  return { cwd, project, key: project ? `project:${project}` : `cwd:${cwd}` };
}

/** Forget the cached config. For tests that write a config and re-read it. */
function resetProjectConfig() { cached = undefined; cachedFor = undefined; filedCache = undefined; filedCacheFor = undefined; }

/**
 * The tracker address WRITTEN IN THE CONFIG FILE, ignoring Doppler's
 * TRACKER_URL. The loops reach the tracker by the override (`127.0.0.1` on
 * the Mini); a link a person clicks, from another machine or from GitHub,
 * needs the network name the file holds (review of SP-32, round 1). `null`
 * with no config file or no trackerUrl in it.
 */
function filedTrackerUrl() {
  // eslint-disable-next-line global-require
  const { loadProjectConfig, findConfigFile } = require('./projectConfig.mjs');
  const { cwd, project, key } = whereToLook();
  if (filedCache !== undefined && filedCacheFor === key) return filedCache;
  // An empty value is "no override" to the reader, so every other override still applies.
  const env = { ...process.env, TRACKER_URL: '' };
  let config;
  if (project) config = loadProjectConfig({ project, cwd, env });
  else {
    const file = findConfigFile(cwd);
    config = file ? loadProjectConfig({ file, cwd, env }) : null;
  }
  filedCacheFor = key;
  filedCache = (config && config.trackerUrl) || null;
  return filedCache;
}

/** What the loops call the operator in anything he reads. */
function operatorName() {
  const config = projectConfig();
  return (config && config.operatorName) || 'the operator';
}

/**
 * The tag a loop signs a post with: `[CC-spirality bus-relay]`, or
 * `[CC-spirality]` with no role. `CC` is the agent that runs the loop.
 */
function machineSenderTag(role, { agent = 'CC' } = {}) {
  const config = projectConfig();
  const slug = (config && config.projectSlug) || 'loop';
  return role ? `[${agent}-${slug} ${role}]` : `[${agent}-${slug}]`;
}

/**
 * The exact comment phrases that mean "merge it" for this project. CLAUDE.md
 * engineering rule 2 names merge phrases as config: a project that adds a
 * phrase must be able to merge with it, and a project that drops one must not.
 * The fallback is StarCaster's four, which is what all three configs list
 * today, so no project's behaviour changes with this read (review of
 * 86bcgmnpy, round 2).
 */
function mergePhrases() {
  const config = projectConfig();
  return (config && config.mergePhrases) || ['merge', 'merge it', 'ship it', 'approve'];
}

/**
 * Comment prefixes this project's loops used before the `[machine]` stamp
 * existed. Per-project history; empty where a project has none.
 */
function legacyMachinePrefixes() {
  const config = projectConfig();
  return (config && config.legacyMachinePrefixes) || [];
}

/**
 * The project's own protected files: `governancePaths` in its config, on top of
 * the floor `autoMergeLane.js` holds for every project. No auto-merge lane may
 * carry a pull request that touches one (SP-199). Empty with no config, so a
 * consumer without one gets the floor and nothing else.
 */
function governancePaths() {
  const config = projectConfig();
  return (config && config.governancePaths) || [];
}

/**
 * The folder the loop runners write their logs to, as the operator would type
 * it (`~/loop-logs`), for a sentence that tells him where to look. The config
 * key is `logDir`; the fallback is what every project uses today.
 */
function logDir() {
  const config = projectConfig();
  return (config && config.logDir) || '~/loop-logs';
}

/**
 * Where a lane's log is, as the operator would type it:
 * `~/loop-logs/spirality-loop-build.log`. Named for the project, the way
 * scripts/loop_runner.sh names it, because the log folder is shared by every
 * project on the machine (SP-263). With no `projectSlug` it says "the
 * <skill> lane's log" rather than invent a file name.
 */
function laneLogFile(skill) {
  const config = projectConfig();
  const slug = String((config && (config.laneName || config.projectSlug)) || '').trim();
  // No slug, no name to invent: laneFile (scripts/lib/laneFiles.mjs) refuses
  // a missing slug, and a guessed `loop-<skill>.log` points at a file that
  // does not exist. Say what it is instead.
  if (!slug) return `the ${skill} lane's log`;
  return `${logDir()}/${slug}-${skill}.log`;
}

/**
 * The environment variable a project's scheduled jobs set to say "this is a
 * background job" (`STARCASTER_CALLER=scheduled` in StarCaster). Named for
 * the project, so it is built from `projectSlug`: `SPIRALITY_CALLER`, or
 * `LOOP_CALLER` with no config. Only sentences read it here — the door that
 * honours it is the project's own.
 */
function callerEnvVar() {
  const config = projectConfig();
  const slug = (config && config.projectSlug) || 'loop';
  return `${slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_CALLER`;
}

module.exports = {
  projectConfig, resetProjectConfig, filedTrackerUrl, operatorName, machineSenderTag, legacyMachinePrefixes,
  mergePhrases, governancePaths, logDir, laneLogFile, callerEnvVar,
};
