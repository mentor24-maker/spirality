#!/usr/bin/env node
/**
 * project_config.mjs — one project-config value, for shell scripts.
 *
 *   node scripts/project_config.mjs launchdPrefix     → com.spirality
 *   node scripts/project_config.mjs logDir            → the log folder, ~ expanded
 *   node scripts/project_config.mjs mergePhrases      → one phrase per line
 *   node scripts/project_config.mjs server.watch      → one field of an object
 *                                                      value, one path per line
 *
 * The installer and the relay runner are bash, and CLAUDE.md engineering
 * rule 2 says nothing project-specific is hard-coded in substrate code — so
 * they ask this script instead of carrying `com.spirality` and `~/loop-logs`
 * of their own. The reader is lib/projectConfig.mjs, the same one every
 * module uses; a broken config fails here, loudly, before a plist is written.
 *
 * A leading `~/` in a path-like value is expanded to the home folder, because
 * launchd gives a plist no shell to expand it with.
 *
 * With SPIRALITY_PROJECT set to a project's checkout folder (SP-270), the
 * value comes from that project's spirality.project.json, so a runner in
 * Spirality's folder can ask about the project it runs for.
 */

import { homedir } from 'node:os';
import { loadProjectConfig, namedProjectFolder, ProjectConfigError, SCHEMA, OLD_NAMES } from '../lib/projectConfig.mjs';
import { alarmBusOf } from '../lib/alarmBus.mjs';

// An old field name (`productSlug`) still answers, as its new one, so a
// project's own copy of an older runner keeps working (SP-130).
// `<key>.<field>` asks for one field of an object value (SP-442: the runners
// read `server.job`, `server.port` and `server.watch`); a key left out
// answers an empty line for every field, as the key itself does.
const [asked, field, ...deeper] = (process.argv[2] ?? '').split('.');
const key = Object.hasOwn(OLD_NAMES, asked) ? OLD_NAMES[asked] : asked;
// `alarmBus` is no manifest key: it is where this project's alarms go (SP-514),
// its own busProject or else the tracker home project's bus. Empty: nowhere.
const ALARM_BUS = 'alarmBus';
if (!key || key === '--help' || (key !== ALARM_BUS && !Object.hasOwn(SCHEMA, key)) || field === '' || deeper.length) {
  console.error(`usage: node scripts/project_config.mjs <key>\n  keys: ${Object.keys(SCHEMA).join(', ')}, ${ALARM_BUS} (where this project's alarms go: its own bus or the home project's)`);
  process.exit(2);
}

let config;
try {
  config = loadProjectConfig({ project: namedProjectFolder() });
} catch (err) {
  if (!(err instanceof ProjectConfigError)) throw err;
  console.error(`project_config: the project config is not usable — ${err.message}`);
  process.exit(1);
}

const expandHome = (v) => (typeof v === 'string' && /^~(\/|$)/.test(v) ? v.replace(/^~/, homedir()) : v);
let value = key === ALARM_BUS ? (alarmBusOf(config).bus ?? null) : config[key];
if (field !== undefined && value != null) {
  if (typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, field)) {
    console.error(`project_config: "${key}" has no field "${field}"`);
    process.exit(2);
  }
  value = value[field];
}
if (value == null) {
  // An optional key left out, with no default: an empty line, so a shell
  // script can test for it with [ -n "$x" ].
  process.stdout.write('\n');
} else if (Array.isArray(value)) {
  for (const v of value) process.stdout.write(`${expandHome(v)}\n`);
} else if (value && typeof value === 'object') {
  process.stdout.write(`${JSON.stringify(value)}\n`);
} else {
  process.stdout.write(`${expandHome(value)}\n`);
}
