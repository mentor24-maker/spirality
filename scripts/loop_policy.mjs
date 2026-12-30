#!/usr/bin/env node
/**
 * The IO half of scripts/builder/loopPolicy.js — one Claude limit shared by
 * every loop lane on this machine and by Dane (task 86bcgjbfk).
 *
 *   node scripts/loop_policy.mjs check --lane <name> [--account <name>]
 *       (--account is the account the Claude switch names now: a usage-limit
 *       stand-down written on a different account is removed and answered
 *       `run 0`, SP-640)
 *       prints ONE line: `<run|quiet|stand-down> <seconds> <sentence>`.
 *       The runner reads it with `read -r action seconds line`.
 *   node scripts/loop_policy.mjs stand-down --lane <name> --seconds <n> [--reason "..."] [--account <name>]
 *       record a usage limit this lane just read, so the other lanes sleep
 *       until it resets instead of hitting it themselves. Never shortens a
 *       stand-down another lane already wrote.
 *   <doppler secrets --only-names --json> | node scripts/loop_policy.mjs account-pick --switch <name>
 *       which Claude account the next pass signs in with (SP-641): the
 *       switch's, or the next stored account when a usage limit closed it.
 *       prints `use <account> [sentence]`, `all-out <account> <sentence>` or
 *       `none` (use the switch's account as before). Updates the record.
 *   <doppler secrets --only-names --json> | node scripts/loop_policy.mjs account-out --account <name> --seconds <n>
 *       a usage limit closed a pass on that account: mark it out until it
 *       resets. prints `rolled 0 <sentence>` (another account has quota: write
 *       no stand-down), `all-out <seconds> <sentence>` or `unknown 0`.
 *   <doppler secrets --only-names --json> | node scripts/loop_policy.mjs account-pick --switch <name> --model <family>
 *       the same, for a pass on that model family (SP-762): an account holding
 *       a mark for it is skipped. Also prints `no-model <seconds> <sentence>`
 *       when some account has quota but none has the model. Without --model
 *       the answer is exactly what it was before.
 *   <doppler secrets --only-names --json> | node scripts/loop_policy.mjs model-out --account <name> --model <family> --seconds <n>
 *       a usage limit named ONE model and closed a pass on that account: hold
 *       that model off that account until it resets (never `out`, never a
 *       stand-down). prints `rolled 0 <sentence>`, `no-model <seconds>
 *       <sentence>` or `unknown 0`.
 *   node scripts/loop_policy.mjs status
 *       the `policy:` line install_loop_runner.sh --status shows.
 *
 * The files live in the project's log folder, named for the project, as every
 * lane file is (scripts/lib/laneFiles.mjs, SP-263): StarCaster's copy used one
 * `~/loop-logs/loops.standdown` for every project, and Spirality never names
 * a file every project would read (SP-396). So the lanes of ONE project hear
 * each other's limits; another project's lanes find the limit for themselves.
 *
 *   <logDir>/<projectSlug>-loops.policy  {"quietWindow": {"days":"weekdays","start":"08:00","end":"18:00"}}
 *                                        ({"quietWindow": null} turns the window off; no file = no window)
 *   <logDir>/<projectSlug>-standdown     written by the lanes; delete it to lift a stand-down
 *   <logDir>/<projectSlug>-claude-accounts  which accounts a limit closed, until when, and the one in use (SP-641);
 *                                        names and times only, never a token; delete it to forget them
 *
 * `--dir <logDir> --slug <projectSlug>` name them (the runner passes its own
 * LOG_DIR and SLUG); without them both come from the project config, read the
 * way scripts/project_config.mjs reads it. LOOP_POLICY_DIR overrides the
 * folder, for tests.
 *
 * NOTHING HERE MAY FAIL THE RUNNER. Every problem prints a note to stderr
 * (which the runner appends to its log) and `check` answers `run 0` — the
 * rule is failure-open, because a bug that silences two repos' loops is worse
 * than four lanes sharing a limit badly. Exit is always 0.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { loadProjectConfig, namedProjectFolder } from '../lib/projectConfig.mjs';
import { laneFile, STANDDOWN } from './lib/laneFiles.mjs';

const require = createRequire(import.meta.url);
const policy = require('../lib/loopPolicy.js');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? '' : String(process.argv[i + 1] || '');
}

function flag(name) {
  return process.argv.includes(`--${name}`);
}

/** The policy file's name after the slug: `<projectSlug>-loops.policy`. */
const POLICY = 'loops.policy';
/** The account record's name after the slug (SP-641). */
const ACCOUNTS = 'claude-accounts';

/**
 * Where this project's two files are. Throws (caught below, failure-open)
 * when neither the options nor the project config name a folder and a slug.
 */
function lanePaths() {
  let logDir = process.env.LOOP_POLICY_DIR || arg('dir');
  let projectSlug = arg('slug');
  if (!logDir || !projectSlug) {
    const config = loadProjectConfig({ project: namedProjectFolder() });
    logDir = logDir || config.logDir;
    projectSlug = projectSlug || config.laneName || config.projectSlug;
  }
  const where = { logDir, projectSlug };
  const markerFile = laneFile(where, STANDDOWN);
  return { dir: path.dirname(markerFile), policyFile: laneFile(where, POLICY), markerFile, accountsFile: laneFile(where, ACCOUNTS) };
}

/** File text, null when absent; an unreadable file is a note and null. */
function readOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`[loop-policy] could not read ${file} (${err.message}) — treating it as absent`);
    return null;
  }
}

function nowMs() {
  // LOOP_POLICY_NOW lets the by-hand proof in the ticket ("set the window to
  // now and watch one cycle") be rehearsed without waiting for a real hour.
  const forced = Date.parse(process.env.LOOP_POLICY_NOW || '');
  return Number.isFinite(forced) ? forced : Date.now();
}

const cmd = process.argv[2] || '';
try {
  const { dir: DIR, policyFile: POLICY_FILE, markerFile: MARKER_FILE, accountsFile: ACCOUNTS_FILE } = lanePaths();
  if (cmd === 'check') {
    const v = policy.policyVerdict({ policyText: readOrNull(POLICY_FILE), markerText: readOrNull(MARKER_FILE), nowMs: nowMs(), account: arg('account'), paid: flag('paid') });
    for (const n of v.notes) console.error(`[loop-policy] ${n}`);
    if (v.lift) {
      // Rename away first, then delete: of two lanes that see it at once, one
      // rename wins and logs; the other finds no file (SP-640).
      const gone = `${MARKER_FILE}.${process.pid}.lifted`;
      try {
        fs.renameSync(MARKER_FILE, gone);
        fs.rmSync(gone, { force: true });
        console.error(`[loop-policy] ${v.liftLine}`);
      } catch (err) {
        if (err.code !== 'ENOENT') console.error(`[loop-policy] could not lift the stand-down (${err.message}) — answering "run 0" anyway`);
      }
    }
    console.log(v.line ? `${v.action} ${v.sleepSeconds} ${v.line}` : `${v.action} ${v.sleepSeconds}`);
  } else if (cmd === 'stand-down') {
    const lane = arg('lane') || 'an unnamed lane';
    const text = policy.standDownText({
      lane, sleepSeconds: Number(arg('seconds')), reason: arg('reason'), account: arg('account'), allOut: flag('all-out'),
      existingText: readOrNull(MARKER_FILE), nowMs: nowMs(),
    });
    if (!text) {
      console.error('[loop-policy] a stand-down at least this long is already recorded (or no time was given) — leaving it');
    } else {
      fs.mkdirSync(DIR, { recursive: true });
      // Write-then-rename, so a lane reading at the same instant sees the old
      // marker or the new one, never half of one.
      const tmp = `${MARKER_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, MARKER_FILE);
      const until = Date.parse(JSON.parse(text).until);
      console.error(`[loop-policy] recorded a stand-down for every lane until ${policy.instantText(until)} (set by ${lane})`);
    }
  } else if (cmd === 'account-pick' || cmd === 'account-out' || cmd === 'model-out') {
    // The key NAMES Doppler holds arrive on stdin as its --only-names JSON.
    let keys = [];
    try { keys = Object.keys(JSON.parse(fs.readFileSync(0, 'utf8'))); } catch { keys = []; }
    const before = readOrNull(ACCOUNTS_FILE);
    const common = { keys, recordText: before, nowMs: nowMs() };
    const r = cmd === 'account-pick'
      ? policy.accountPick({ ...common, switchAccount: arg('switch'), model: arg('model') })
      : cmd === 'model-out'
        ? policy.modelOut({ ...common, account: arg('account'), model: arg('model'), seconds: Number(arg('seconds')) })
        : policy.accountOut({ ...common, account: arg('account'), seconds: Number(arg('seconds')) });
    if (r.note) console.error(`[loop-policy] ${r.note}`);
    // Only when the text changed, so two lanes reading at once do not trade
    // writes that lose an out mark.
    if (r.recordText && r.recordText !== before) {
      fs.mkdirSync(DIR, { recursive: true });
      const tmp = `${ACCOUNTS_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, r.recordText);
      fs.renameSync(tmp, ACCOUNTS_FILE);
    }
    if (cmd === 'account-pick' && r.kind === 'no-model') console.log(`no-model ${r.seconds} ${r.sentence}`);
    else if (cmd === 'account-pick') console.log(r.kind === 'none' ? 'none' : `${r.kind} ${r.account} ${r.sentence}`.trimEnd());
    else console.log(`${r.kind} ${r.seconds || 0} ${r.sentence || ''}`.trimEnd());
  } else if (cmd === 'status') {
    console.log(policy.describePolicy({ policyText: readOrNull(POLICY_FILE), markerText: readOrNull(MARKER_FILE), nowMs: nowMs() }));
  } else {
    console.error('usage: loop_policy.mjs check --lane <name> | stand-down --lane <name> --seconds <n> [--reason ...] | status');
  }
} catch (err) {
  const answer = cmd === 'account-pick' ? 'none' : cmd === 'account-out' || cmd === 'model-out' ? 'unknown 0' : 'run 0';
  const meaning = cmd === 'account-pick' || cmd === 'account-out' || cmd === 'model-out' ? "the switch's account is used as before" : 'an unreadable rule runs the loops as before';
  console.error(`[loop-policy] failed (${err?.message || err}) — answering "${answer}": ${meaning}`);
  if (cmd === 'check') console.log('run 0');
  if (cmd === 'account-pick') console.log('none');
  if (cmd === 'account-out' || cmd === 'model-out') console.log('unknown 0');
}
process.exit(0);
