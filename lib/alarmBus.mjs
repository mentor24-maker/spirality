/**
 * alarmBus.mjs — the reading half of the alarm bus rule (SP-514).
 *
 * The rule itself, with no file access, is `alarmBusFor` in lib/trackerBus.js.
 * This reads the tracker home project's config (the spirality.project.json in
 * this Spirality checkout, which is how the tracker decides its home, the same
 * as `homeProjectOf` in scripts/heartbeat.mjs) and applies it.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectConfig } from './projectConfig.mjs';

const require = createRequire(import.meta.url);
const trackerBus = require('./trackerBus.js');

const SPIRALITY_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The home project's `{ projectSlug, busProject }`, or `{ problem }`. */
export function readHomeProject({ load = () => loadProjectConfig({ project: SPIRALITY_ROOT }) } = {}) {
  try {
    const home = load();
    return { projectSlug: home.projectSlug, busProject: home.busProject ?? null };
  } catch (e) {
    return { problem: e.message };
  }
}

/** Where `config`'s alarms go: see `alarmBusFor`. Reads the home config only when it must. */
export function alarmBusOf(config, { load } = {}) {
  if (config?.busProject) return trackerBus.alarmBusFor(config, null);
  return trackerBus.alarmBusFor(config, readHomeProject({ load }));
}

/**
 * `config` as the watchdogs should see it: with no `busProject` of its own
 * and a home bus to use, `busProject` is that bus, so their "is there
 * somewhere to post" checks pass and their posts go through the door's
 * `bus-post`, which labels them. Anything else comes back unchanged.
 */
export function withAlarmBus(config, { load } = {}) {
  const found = alarmBusOf(config, { load });
  return found.viaHome ? { ...config, busProject: found.bus } : config;
}
