#!/usr/bin/env node
/**
 * plist_drift.mjs — is every launchd job on this machine running the command
 * the installer would write today? (SP-499, the logic is lib/plistDrift.mjs)
 *
 *   node scripts/plist_drift.mjs status --installer <install_loop_runner.sh> [--daemons-dir <dir>]
 *   node scripts/plist_drift.mjs check  --installer <install_loop_runner.sh> [--daemons-dir <dir>] [--dry-run]
 *
 * `status` prints one `<job>: command: ...` line per installed job and exits
 * 0. `check` is the daily relay step: it posts ONE `Warning:` to the bus
 * naming each out-of-date job and the command that updates it, nothing when
 * all match, and not the same list again on a later day (the list it last
 * said is kept in `<logDir>/<slug>-watchdogs/plist-drift.state`, cleared when
 * everything matches so a job that drifts again is said at once).
 *
 * The expected plists come from `bash <installer> --print-expected-plists`,
 * or from standard input with `--expected -` (the installer's own --status
 * pipes them). `--project <checkout>` (with `--label <slug>`) checks the jobs
 * the installer writes for that project, one daily memory file per project;
 * the update commands then carry `--project`. `--from-worktree` makes `status`
 * say that the installer was run from a worktree, whose paths differ from the
 * installed jobs', instead of comparing. `--agent-command` and `--system-command` override the update
 * commands, which default to `<installer> --install` and
 * `sudo <installer> --system-tracker`.
 *
 * EXIT CODES. 0 read and (for `check`) nothing to post, or posted, or said
 * before. 1 the installer could not be run, or the post did not land (it says
 * so; the next check tries again). 2 asked wrongly. The relay never lets any
 * of these change its pass.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { checkAndPost, compareJobs, parseExpected, statusLine } from './lib/plistDrift.mjs';

const require = createRequire(import.meta.url);

/** Where the daily check keeps the list it last said. */
export function stateFile({ logDir, slug }, label = '') {
  return join(logDir, `${slug}-watchdogs`, label ? `plist-drift-${label}.state` : 'plist-drift.state');
}

function fileState(file) {
  return {
    read() { try { return readFileSync(file, 'utf8'); } catch { return ''; } },
    write(text) {
      try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${text}\n`); return ''; } catch (err) { return String(err?.message || err); }
    },
    clear() { try { rmSync(file, { force: true }); } catch { /* nothing to clear */ } },
  };
}

async function main(argv) {
  const mode = argv[0];
  const arg = (name, fallback = '') => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
  };
  if (mode !== 'status' && mode !== 'check') {
    console.error('usage: plist_drift.mjs status|check --installer <script> [--expected -] [--daemons-dir <dir>] [--agent-command <c>] [--system-command <c>] [--dry-run]');
    return 2;
  }
  const installer = arg('installer');
  const project = arg('project');
  const label = arg('label');
  if (label && !/^[a-z0-9][a-z0-9-]*$/i.test(label)) {
    console.error('plist_drift: --label must be a plain project slug.');
    return 2;
  }
  let expectedText;
  if (arg('expected') === '-') {
    expectedText = readFileSync(0, 'utf8');
  } else if (installer) {
    const out = spawnSync('bash', [installer, '--print-expected-plists', ...(project ? ['--project', project] : [])], { encoding: 'utf8', timeout: 120_000 });
    if (out.status !== 0) {
      console.error(`plist drift: could not read what the installer would write (${installer} --print-expected-plists exited ${out.status ?? out.error?.code}: ${String(out.stderr || '').trim().split('\n')[0].slice(0, 200)}). Nothing checked.`);
      return 1;
    }
    expectedText = out.stdout;
  } else {
    console.error('plist_drift: --installer <script> (or --expected -) is required.');
    return 2;
  }
  const commands = {
    agentCommand: arg('agent-command') || (installer ? `${installer} --install${project ? ` --project ${project}` : ''}` : 'the installer with --install'),
    systemCommand: arg('system-command') || (installer ? `sudo ${installer} --system-tracker` : 'the installer with --system-tracker, under sudo'),
    takeOverCommand: arg('take-over-command'),
  };
  const daemonsDir = arg('daemons-dir') || process.env.SPIRALITY_DAEMONS_DIR || '/Library/LaunchDaemons';
  const expected = parseExpected(expectedText);

  if (mode === 'status') {
    const fromWorktree = argv.includes('--from-worktree');
    for (const r of compareJobs({ expected, daemonsDir })) {
      console.log(`${r.job}\t${fromWorktree ? 'command:  not compared: this --status was run from a worktree, whose paths differ from the installed jobs\'. Run it from the main checkout to compare.' : statusLine(r, commands)}`);
    }
    return 0;
  }

  const { watchdogSettings, nodeName, postToBus } = await import('./lib/watchdogDoorCalls.mjs');
  let settings;
  try {
    settings = watchdogSettings();
  } catch (err) {
    console.error(`plist drift: the project config could not be read (${String(err?.message || err)}). Nothing checked.`);
    return 1;
  }
  const posts = require('../lib/watchdogPosts.js');
  const result = await checkAndPost({
    expected,
    daemonsDir,
    commands,
    state: fileState(stateFile(settings, label)),
    post: async (text) => postToBus(text),
    node: label ? `${nodeName()} (project ${label})` : nodeName(),
    when: posts.mountainTime(new Date().toISOString()),
    dry: argv.includes('--dry-run'),
  });
  for (const line of result.lines) (result.code === 0 ? console.log : console.error)(line);
  return result.code;
}

const asScript = () => {
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1] || '')).href; } catch { return false; }
};
if (asScript()) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err) => {
    console.error(`plist drift: ${String(err?.message || err)}`);
    process.exit(1);
  });
}
