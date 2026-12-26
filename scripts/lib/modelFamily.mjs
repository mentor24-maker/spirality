#!/usr/bin/env node
/**
 * modelFamily.mjs — which Claude model family a lane's next pass runs on
 * (SP-762), for the runner to hold a lane whose model is out.
 *
 *   node scripts/lib/modelFamily.mjs <model-id|default> [--cwd <folder>] [--home <folder>]
 *   node scripts/lib/modelFamily.mjs default --setting [--cwd <folder>] [--home <folder>]
 *       prints the raw `model` setting a default pass would read, or `-`.
 *       prints the family ("fable", "sonnet", ...) on one line, or nothing
 *       when it cannot be worked out. Always exits 0.
 *
 * A lane told a model by the Settings page passes `--model <id>`; the family is
 * the word after "claude-" (the ids come from laneModels.mjs, the one list). A
 * lane on "Claude's default" passes none, so the family is read the way Claude
 * Code itself reads its `model` setting, the first one found in: the project's
 * .claude/settings.local.json, the project's .claude/settings.json, then
 * ~/.claude/settings.json. The value may be a short name ("fable", "opus[1m]")
 * or a full id. It is read before every pass, so changing the default by hand
 * frees a held lane at its next check. Anything it cannot read or does not
 * recognise answers nothing: the lane then runs its pass, because a lane is
 * never held on a guess.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODEL, MODELS } from './laneModels.mjs';

/** The families the Settings page's models belong to. */
export const FAMILIES = Object.freeze([...new Set(MODELS.map((m) => String(m.id).split('-')[1]).filter(Boolean))]);

/**
 * The family a model name names: a full id ("claude-fable-5-2"), or a short
 * name with or without a context suffix ("fable", "opus[1m]"). '' when it
 * names none, or names two ("opusplan" is neither, so it is not read).
 */
export function familyOf(name, families = FAMILIES) {
  const words = String(name ?? '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const found = families.filter((f) => words.includes(f));
  return found.length === 1 ? found[0] : '';
}

/** The `model` value in a settings file's text, or '' (absent, unreadable, not a string). */
export function modelSettingIn(text) {
  try {
    const v = JSON.parse(String(text)).model;
    return typeof v === 'string' ? v.trim() : '';
  } catch {
    return '';
  }
}

function readOrEmpty(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/**
 * The `model` setting Claude Code would read for a pass on "Claude's default",
 * as written ('' when no file names one). The runner keeps it beside a family
 * a limit named, so a changed default forgets that family.
 */
export function defaultSetting({ cwd = process.cwd(), home = homedir() } = {}) {
  for (const file of [join(cwd, '.claude', 'settings.local.json'), join(cwd, '.claude', 'settings.json'), join(home, '.claude', 'settings.json')]) {
    const value = modelSettingIn(readOrEmpty(file));
    if (value) return value;
  }
  return '';
}

/**
 * The family a pass on `chosen` runs on: `chosen` is a model id, or "default".
 * Never throws.
 */
export function passFamily({ chosen, cwd = process.cwd(), home = homedir() } = {}) {
  try {
    if (chosen && chosen !== DEFAULT_MODEL) return familyOf(chosen);
    const value = defaultSetting({ cwd, home });
    if (value) return familyOf(value);
  } catch { /* unreadable: no answer */ }
  return '';
}

const isMain = process.argv[1] && (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? '' : String(process.argv[i + 1] || ''); };
  if (process.argv.includes('--setting')) {
    // The raw default setting, for the runner's memory of a limit's family.
    console.log(defaultSetting({ cwd: arg('cwd') || process.cwd(), home: arg('home') || homedir() }) || '-');
    process.exit(0);
  }
  const family = passFamily({ chosen: process.argv[2] || DEFAULT_MODEL, cwd: arg('cwd') || process.cwd(), home: arg('home') || homedir() });
  if (family) console.log(family);
  process.exit(0);
}
