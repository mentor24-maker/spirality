// The usage-limit guard in the runner (SP-396): the manifest's
// `usageLimitSleep`, against copies of the real scripts/loop_runner.sh, the
// two guard scripts moved from StarCaster (scripts/loop_runner_delay.mjs,
// scripts/loop_policy.mjs) and their modules, in a scratch folder, with a
// stand-in `claude` that dies on a usage limit the way it does live and a
// stand-in Settings page pause check that always says "running".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { scratchGitEnv } = require('../../lib/scratchGit.js');

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(SCRIPTS, '..');

function executable(file, text) {
  writeFileSync(file, text);
  chmodSync(file, 0o755);
}

/** Claude's own words when a window closes, with a reset an hour from now in Mountain time. */
function limitMessage(nowMs = Date.now()) {
  const at = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', hour: 'numeric', minute: '2-digit', hour12: true })
    .format(new Date(nowMs + 60 * 60 * 1000)).replace(/\s?([AP])M$/, (_, x) => `${x.toLowerCase()}m`);
  return `You've hit your session limit · resets ${at} (America/Denver)`;
}

/**
 * A scratch checkout holding the runner, what it sources, the guard scripts
 * and their modules, a stand-in project_config.mjs answering `usageLimitSleep`
 * with `sleep`, and a stand-in claude that notes each call, prints `say` and
 * exits `exit`.
 */
function scratch({ sleep = true, say = limitMessage(), exit = 1, env: extraEnv = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'usage-limit-'));
  const repo = join(dir, 'repo');
  const logs = join(dir, 'logs');
  mkdirSync(join(repo, 'scripts', 'lib'), { recursive: true });
  mkdirSync(join(repo, 'lib'), { recursive: true });
  mkdirSync(join(dir, 'bin'));
  mkdirSync(logs);
  for (const f of ['loop_runner.sh', 'run_with_time_limit.sh', 'loop_runner_delay.mjs', 'loop_policy.mjs']) copyFileSync(join(SCRIPTS, f), join(repo, 'scripts', f));
  for (const f of ['back_to_main.sh', 'lock_holder.sh', 'lane_signin.sh', 'tracker_restart.sh', 'laneFiles.mjs', 'claude_account.sh', 'model_wait.sh', 'modelFamily.mjs', 'laneModels.mjs']) copyFileSync(join(SCRIPTS, 'lib', f), join(repo, 'scripts', 'lib', f));
  for (const f of ['loopRunnerGuard.js', 'loopPolicy.js', 'passClaim.js', 'pipelinePause.js', 'projectConfig.mjs', 'package.json']) copyFileSync(join(ROOT, 'lib', f), join(repo, 'lib', f));
  writeFileSync(join(repo, 'scripts', 'project_config.mjs'),
    `const v = { projectSlug: 'proj', laneName: 'proj', logDir: ${JSON.stringify(logs)}, launchdPrefix: 'com.example', trackerPort: '', dopplerProject: 'proj', dopplerConfig: 'cfg', usageLimitSleep: ${sleep} };\n`
    + 'console.log(v[process.argv[2]] ?? "");\n');
  executable(join(repo, 'scripts', 'pause_check.sh'), '#!/bin/bash\necho "running"\nexit 0\n');
  executable(join(dir, 'bin', 'claude'),
    `#!/bin/bash\necho "$*" >> ${JSON.stringify(join(dir, 'claude-called'))}\necho ${JSON.stringify(say)}\nexit ${exit}\n`);
  const env = {
    ...scratchGitEnv(),
    GIT_CEILING_DIRECTORIES: dir,
    CLAUDE_BIN: join(dir, 'bin', 'claude'),
    DOPPLER_BIN: join(dir, 'bin', 'no-doppler'),
    LOOP_WAKE_POLL_SECONDS: '1',
    RUN_WITH_TIME_LIMIT_POLL: '1',
    ...extraEnv,
  };
  return { dir, repo, logs, env, standdown: join(logs, 'proj-standdown'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Runs loop_runner.sh until its log matches `until`, then stops it; answers the lane's log. */
async function runUntil(s, skill, until) {
  const child = spawn('bash', [join(s.repo, 'scripts', 'loop_runner.sh'), skill, '3600'], { cwd: s.repo, env: s.env, detached: true, stdio: 'ignore' });
  const log = join(s.logs, `proj-${skill}.log`);
  const deadline = Date.now() + 20_000;
  try {
    while (Date.now() < deadline) {
      if (existsSync(log) && until.test(readFileSync(log, 'utf8'))) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  } finally {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
  }
  return existsSync(log) ? readFileSync(log, 'utf8') : '';
}

const calls = (s) => (existsSync(join(s.dir, 'claude-called')) ? readFileSync(join(s.dir, 'claude-called'), 'utf8').trim().split('\n').filter(Boolean) : []);
const WAKE_SLEEP = /sleeping 3600s before the next \/loop-build/;
const LIMIT_SLEEP = /usage limit — sleeping (\d+)s before the next \/loop-build/;

test('on: a pass a usage limit closed sleeps the lane until the reset and writes the stand-down file', async () => {
  const s = scratch();
  try {
    const log = await runUntil(s, 'loop-build', LIMIT_SLEEP);
    const m = LIMIT_SLEEP.exec(log);
    assert.ok(m, `the log shows the limit sleep:\n${log}`);
    const secs = Number(m[1]);
    assert.ok(secs > 3000 && secs <= 3600 + 180, `an hour to the reset plus the 2-minute margin, got ${secs}s`);
    assert.match(log, /usageLimitSleep is on/);
    assert.match(log, /END \/loop-build \(exit 1/);
    assert.doesNotMatch(log, WAKE_SLEEP, 'the limit outranks the wake time');
    const marker = JSON.parse(readFileSync(s.standdown, 'utf8'));
    assert.equal(marker.setBy, 'proj/loop-build');
    assert.ok(Date.parse(marker.until) > Date.now() + 50 * 60 * 1000, 'it holds until the reset');
    assert.equal(existsSync(join(s.logs, 'loops.standdown')), false, 'never a file every project would read');
  } finally {
    s.cleanup();
  }
});

/** The weekly limit's own words, its reset `days` days from now, in Mountain time. */
function weeklyMessage(days, nowMs = Date.now()) {
  const at = new Date(nowMs + days * 24 * 60 * 60 * 1000);
  const part = (o) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', ...o }).format(at);
  const time = part({ hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?([AP])M$/, (_, x) => `${x.toLowerCase()}m`);
  return `You've hit your weekly limit · resets ${part({ month: 'short' })} ${part({ day: 'numeric' })} at ${time} (America/Denver)`;
}

test('a days-long weekly-limit sleep keeps writing dated beats, so the heartbeat calls the lane fresh, never quiet (SP-484)', async () => {
  const { lastBeatFromLog, recencyReport } = require('../../lib/heartbeat.js');
  const s = scratch({ say: weeklyMessage(3), env: { LOOP_USAGE_LIMIT_BEAT_SECONDS: '1' } });
  try {
    const beats = /^===== .* SKIP \/loop-build \(usage limit, \d+s left until it resets; Claude not started\) =====$/gm;
    const log = await runUntil(s, 'loop-build', { test: (t) => (t.match(beats) || []).length >= 3 });
    const m = LIMIT_SLEEP.exec(log);
    assert.ok(m, `the log shows the limit sleep:\n${log}`);
    assert.ok(Number(m[1]) > 2 * 24 * 3600, `the weekly reset three days out is obeyed, got ${m[1]}s`);
    assert.ok((log.match(beats) || []).length >= 3, `a dated SKIP line every step of the sleep:\n${log}`);
    assert.equal(calls(s).length, 1, 'Claude is not started again while the limit holds');
    const beat = lastBeatFromLog(log, 'loop-build');
    const end = /^===== (\S+ \S+) END \/loop-build/m.exec(log)[1];
    assert.ok(Date.parse(beat.lastLineAt) >= new Date(end.replace(' ', 'T')).getTime(), 'the newest beat is a sleep step, after the pass ended');
    // Two hours into the sleep with the old single sleep there would be no new
    // line; with a beat each step the newest line is never older than a step.
    const report = recencyReport({
      entries: [{ role: 'loop-build', beat: { readable: true, found: true, beat } }],
      now: Date.parse(beat.at) + 15 * 60 * 1000,
      emitters: { 'loop-build': { intervalMs: 30 * 60 * 1000, beatMeans: 'liveness' } },
    });
    assert.equal(report.quiet.length, 0, JSON.stringify(report));
    assert.equal(report.fresh.length, 1);
  } finally {
    s.cleanup();
  }
});

test('off: the same pass sleeps the normal wake time and writes no stand-down file', async () => {
  const s = scratch({ sleep: false });
  try {
    const log = await runUntil(s, 'loop-build', WAKE_SLEEP);
    assert.match(log, WAKE_SLEEP);
    assert.match(log, /END \/loop-build \(exit 1/);
    assert.doesNotMatch(log, /usage limit|usageLimitSleep/);
    assert.equal(existsSync(s.standdown), false);
  } finally {
    s.cleanup();
  }
});

test('a second lane started while the stand-down holds sleeps without starting Claude', async () => {
  const s = scratch();
  try {
    await runUntil(s, 'loop-build', LIMIT_SLEEP);
    assert.equal(calls(s).length, 1, 'the first lane met the limit once');
    const log = await runUntil(s, 'loop-review', /sleeping \d+s before asking again whether \/loop-review may start/);
    assert.match(log, /^===== \d{4}-\d\d-\d\d \d\d:\d\d:\d\d SKIP \/loop-review \(standing down until .* \(set by proj\/loop-build\); Claude not started\) =====$/m);
    assert.match(log, /sleeping 900s before asking again/, 'asked again within 15 minutes, so a lifted stand-down is noticed');
    assert.doesNotMatch(log, /START \/loop-review/);
    assert.equal(calls(s).length, 1, 'claude was not started for the second lane');
  } finally {
    s.cleanup();
  }
});

test('a broken guard (exits 1, prints nothing) never stops the runner: the pass counts as blocked and the lane sleeps its wake time', async () => {
  const s = scratch();
  executable(join(s.repo, 'scripts', 'loop_runner_delay.mjs'), 'process.exit(1);\n');
  try {
    const log = await runUntil(s, 'loop-build', WAKE_SLEEP);
    assert.match(log, /the usage-limit guard gave no answer the runner can use \(nothing\) — counting this pass as blocked and sleeping the usual wake time/);
    assert.match(log, WAKE_SLEEP);
    assert.equal(existsSync(s.standdown), false);
  } finally {
    s.cleanup();
  }
});

test('on: a pass that exits 0 is never read for a limit, even when it writes about one', async () => {
  const s = scratch({ exit: 0 });
  try {
    const log = await runUntil(s, 'loop-build', WAKE_SLEEP);
    assert.match(log, WAKE_SLEEP);
    assert.doesNotMatch(log, LIMIT_SLEEP);
    assert.equal(existsSync(s.standdown), false);
  } finally {
    s.cleanup();
  }
});

// SP-762: a limit on ONE model holds back only the lanes on that model.
/** Fable's own words, its reset two days from now. */
const fableLimit = () => weeklyMessage(2).replace('your weekly limit', 'your Fable limit');

/**
 * A scratch with two stored accounts, account alpha already out (a whole-account
 * limit, as at 1:03pm on 2026-12-25), a stand-in secret store that holds them, a
 * stand-in Settings page answering each lane's model from `model-<lane>` files,
 * a stand-in npm that keeps every bus post, and a stand-in claude that meets the
 * Fable limit when it is asked for Fable and works otherwise.
 */
function twoAccounts({ models = { 'loop-review': 'claude-fable-5-2', 'loop-build': 'claude-sonnet-5-5' }, home = null, record = null, sleep = true, byToken = false } = {}) {
  const s = scratch({ env: {}, say: 'unused', sleep });
  s.home = join(s.dir, 'home');
  mkdirSync(join(s.home, '.claude'), { recursive: true });
  if (home) writeFileSync(join(s.home, '.claude', 'settings.json'), JSON.stringify({ model: home }));
  s.env.HOME = s.home;
  s.env.DOPPLER_BIN = join(s.dir, 'bin', 'secretstore');
  for (const [lane, id] of Object.entries(models)) writeFileSync(join(s.dir, `model-${lane}`), id);
  executable(join(s.repo, 'scripts', 'lib', 'modelSetting.mjs'),
    "import { readFileSync } from 'node:fs';\n"
    + `try { console.log(readFileSync(${JSON.stringify(s.dir)} + '/model-' + process.argv[2], 'utf8').trim()); } catch { console.log('default'); }\n`);
  const keys = JSON.stringify({ CLAUDE_ACCOUNT: {}, CLAUDE_CODE_OAUTH_TOKEN_ALPHA: {}, CLAUDE_CODE_OAUTH_TOKEN_BETA: {} });
  executable(join(s.dir, 'bin', 'secretstore'), `#!/bin/bash
if [ "$2" = "--project" ]; then [ -e ${JSON.stringify(join(s.dir, 'names-fail'))} ] && { echo "Doppler Error: unreachable" >&2; exit 1; }; echo '${keys}'; exit 0; fi
case "$3" in
  CLAUDE_ACCOUNT) printf 'alpha' ;;
  CLAUDE_CODE_OAUTH_TOKEN_ALPHA) printf 'alpha-token' ;;
  CLAUDE_CODE_OAUTH_TOKEN_BETA) printf 'beta-token' ;;
  *) echo "Doppler Error: Could not find requested secret: $3" >&2; exit 1 ;;
esac
`);
  // The runner puts the real npm first on PATH, so the stand-in door is the
  // scratch checkout's own `clickup` script, which keeps every bus post.
  writeFileSync(join(s.repo, 'package.json'), JSON.stringify({ name: 'scratch', scripts: { clickup: 'node scripts/clickup_stub.mjs' } }));
  writeFileSync(join(s.repo, 'scripts', 'clickup_stub.mjs'),
    "import { appendFileSync, readFileSync } from 'node:fs';\n"
    + "const a = process.argv.slice(2);\n"
    + `if (a[0] === 'bus-post') appendFileSync(${JSON.stringify(join(s.dir, 'bus-posts'))}, readFileSync(a[a.indexOf('--body-file') + 1], 'utf8') + '\\n');\n`);
  executable(join(s.dir, 'bin', 'claude'), `#!/bin/bash
echo "$* | token=$CLAUDE_CODE_OAUTH_TOKEN" >> ${JSON.stringify(join(s.dir, 'claude-called'))}
case "$*" in *claude-fable*) echo ${JSON.stringify(fableLimit())}; exit 1 ;; esac
${byToken ? `case "$CLAUDE_CODE_OAUTH_TOKEN" in ${byToken}) echo ${JSON.stringify(fableLimit())}; exit 1 ;; esac` : ''}
echo "done"; exit 0
`);
  writeFileSync(join(s.logs, 'proj-claude-accounts'), record ?? JSON.stringify({ out: { alpha: new Date(Date.now() + 2 * 3600_000).toISOString() }, inUse: 'alpha', switchSeen: 'alpha' }));
  s.record = () => JSON.parse(readFileSync(join(s.logs, 'proj-claude-accounts'), 'utf8'));
  s.busPosts = () => (existsSync(join(s.dir, 'bus-posts')) ? readFileSync(join(s.dir, 'bus-posts'), 'utf8').trim().split('\n').filter(Boolean) : []);
  return s;
}
const HOLD = (lane) => new RegExp(`SKIP /${lane} \\(no Claude account has fable until [^)]*; Claude not started\\)`, 'g');
const holds = (text, lane) => (text.match(HOLD(lane)) || []).length;

/** Wakes `lane` whenever it sleeps, until its log matches `until`. */
function wakeAlways(s, lane, until) {
  const wake = join(s.logs, `proj-${lane}.wake`);
  return { test: (text) => { if (/sleeping \d+s before/.test(text)) writeFileSync(wake, ''); return until(text); } };
}

/** Wakes `lane`'s sleep, again and again, until its log matches `until`. */
function wakeUntil(s, lane, until) {
  const wake = join(s.logs, `proj-${lane}.wake`);
  return { test: (text) => { if (holds(text, lane) > 0) writeFileSync(wake, ''); return until(text); } };
}

test('a limit on one model leaves the lanes on other models running', async () => {
  const s = twoAccounts();
  try {
    const review = await runUntil(s, 'loop-review', { test: (t) => holds(t, 'loop-review') >= 1 });
    assert.match(review, /START \/loop-review \(model: claude-fable-5-2\)/);
    assert.equal(existsSync(s.standdown), false, 'a model limit writes no stand-down');
    const rec = s.record();
    assert.deepEqual(Object.keys(rec.out), ['alpha'], 'beta is not marked out');
    assert.ok(Date.parse(rec.models.beta.fable) > Date.now() + 7 * 3600_000, 'Fable is held off beta to the ceiling');
    assert.equal(calls(s).length, 1, 'the review lane met the limit once');
    assert.match(calls(s)[0], /--model claude-fable-5-2 .*token=beta-token/);
    // The review lane does not start Claude again; its SKIP line names Fable and when it resumes.
    assert.match(review, /SKIP \/loop-review \(no Claude account has fable until [A-Z][a-z]{2} \d+ \d+(:\d\d)?[ap]m MT; Claude not started\)/);
    // A build lane on Sonnet starts its next pass on beta.
    const build = await runUntil(s, 'loop-build', /END \/loop-build \(exit 0/);
    assert.match(build, /START \/loop-build \(model: claude-sonnet-5-5\)/);
    assert.match(build, /signs in to Claude with CLAUDE_CODE_OAUTH_TOKEN_BETA \(account beta\)/);
    assert.match(calls(s)[1], /--model claude-sonnet-5-5 .*token=beta-token/);
    assert.equal(existsSync(s.standdown), false);
    assert.deepEqual(Object.keys(s.record().out), ['alpha']);
  } finally {
    s.cleanup();
  }
});

test('a held lane says it once on the bus, never as an ALARM, and starts Claude once its model is changed on the Settings page', async () => {
  const s = twoAccounts();
  try {
    const log = await runUntil(s, 'loop-review', wakeUntil(s, 'loop-review', (t) => holds(t, 'loop-review') >= 3));
    assert.ok(holds(log, 'loop-review') >= 3, 'asked again at each check');
    assert.match(log, /sleeping 900s before asking again whether \/loop-review may start/, 'a check at least every 15 minutes');
    assert.equal(calls(s).length, 1, 'Claude is not started again while the model is out');
    const posts = s.busPosts();
    assert.equal(posts.length, 1, `one line per wait, not one per check: ${posts.join(' / ')}`);
    assert.match(posts[0], /\/loop-review lane is waiting: no Claude account has fable until/);
    assert.match(posts[0], /Model per Lane on the Settings page/);
    assert.doesNotMatch(posts[0], /ALARM/);
    // Dane picks Sonnet for the lane: the next check starts a pass on it.
    writeFileSync(join(s.dir, 'model-loop-review'), 'claude-sonnet-5-5');
    const after = await runUntil(s, 'loop-review', /END \/loop-review \(exit 0/);
    assert.match(after, /START \/loop-review \(model: claude-sonnet-5-5\)/);
    assert.equal(calls(s).length, 2);
  } finally {
    s.cleanup();
  }
});

test("with a second account that still has the model, the held lane's next pass runs on that account", async () => {
  // Fable is held off beta only; alpha is back in.
  const record = JSON.stringify({ out: {}, models: { beta: { fable: new Date(Date.now() + 3600_000).toISOString() } }, inUse: 'alpha', switchSeen: 'alpha' });
  const s = twoAccounts({ record });
  try {
    const log = await runUntil(s, 'loop-review', /END \/loop-review \(exit 1/);
    assert.match(log, /signs in to Claude with CLAUDE_CODE_OAUTH_TOKEN_ALPHA \(account alpha\)/);
    assert.match(calls(s)[0], /token=alpha-token/);
  } finally {
    s.cleanup();
  }
});

test("a lane on Claude's default is held on the default model, freed when it is changed, and runs when the default cannot be worked out", async () => {
  const s = twoAccounts({ models: {}, home: 'fable' });
  try {
    // Fable is held off beta already, and alpha is out: a default of Fable waits.
    writeFileSync(join(s.logs, 'proj-claude-accounts'), JSON.stringify({
      out: { alpha: new Date(Date.now() + 2 * 3600_000).toISOString() },
      models: { beta: { fable: new Date(Date.now() + 3600_000).toISOString() } }, inUse: 'beta', switchSeen: 'alpha',
    }));
    const held = await runUntil(s, 'loop-review', { test: (t) => holds(t, 'loop-review') >= 1 });
    assert.ok(holds(held, 'loop-review') >= 1);
    assert.equal(calls(s).length, 0, 'held before Claude started');
    // Changing the default by hand frees it at the next check.
    writeFileSync(join(s.home, '.claude', 'settings.json'), JSON.stringify({ model: 'sonnet' }));
    const freed = await runUntil(s, 'loop-review', /END \/loop-review \(exit 0/);
    assert.match(freed, /END \/loop-review \(exit 0/);
    // A default that cannot be worked out is never held on a guess.
    writeFileSync(join(s.home, '.claude', 'settings.json'), '{ not json');
    const unknown = await runUntil(s, 'loop-build', /END \/loop-build \(exit 0/);
    assert.match(unknown, /END \/loop-build \(exit 0/);
  } finally {
    s.cleanup();
  }
});

test("a default-model lane with no readable setting remembers the family the limit named, and moves to the account that has it", async () => {
  // Alpha is closed to Fable; beta works. The settings name no model at all.
  const s = twoAccounts({ models: {}, byToken: 'alpha-token', record: JSON.stringify({ out: {}, inUse: 'alpha', switchSeen: 'alpha' }) });
  try {
    await runUntil(s, 'loop-review', wakeAlways(s, 'loop-review', () => calls(s).length >= 3));
    const tokens = calls(s).map((c) => /token=(\S+)/.exec(c)[1]);
    assert.deepEqual(tokens.slice(0, 3), ['alpha-token', 'beta-token', 'beta-token'], `the lane left the closed account: ${tokens}`);
    assert.equal(existsSync(s.standdown), false);
  } finally {
    s.cleanup();
  }
});

test("a default-model lane with no readable setting holds once no account has the model: Claude is not started again, one bus line", async () => {
  const s = twoAccounts({ models: {}, byToken: 'alpha-token|beta-token', record: JSON.stringify({ out: {}, inUse: 'alpha', switchSeen: 'alpha' }) });
  try {
    const log = await runUntil(s, 'loop-review', wakeAlways(s, 'loop-review', (t) => holds(t, 'loop-review') >= 3));
    assert.ok(holds(log, 'loop-review') >= 3, `held at each check:\n${log}`);
    assert.equal(calls(s).length, 2, 'each account met the limit once; no pass is started after that');
    assert.equal(s.busPosts().length, 1, `one line per wait, not one per check: ${s.busPosts().join(' / ')}`);
    assert.equal(existsSync(s.standdown), false);
  } finally {
    s.cleanup();
  }
});

test('with usageLimitSleep off, model marks in the record hold no lane', async () => {
  const mark = new Date(Date.now() + 3600_000).toISOString();
  const s = twoAccounts({ sleep: false, record: JSON.stringify({ out: {}, models: { alpha: { fable: mark }, beta: { fable: mark } }, inUse: 'alpha', switchSeen: 'alpha' }) });
  try {
    const log = await runUntil(s, 'loop-review', /END \/loop-review/);
    assert.match(log, /START \/loop-review \(model: claude-fable-5-2\)/);
    assert.equal(holds(log, 'loop-review'), 0);
    assert.equal(calls(s).length, 1, 'the pass ran');
  } finally {
    s.cleanup();
  }
});

test('when the account names cannot be listed, a lane closed by a model limit holds in 15-minute steps, says so once, and does not sleep to the reset', async () => {
  const s = twoAccounts({ byToken: 'alpha-token', models: {}, record: JSON.stringify({ out: {}, inUse: 'alpha', switchSeen: 'alpha' }) });
  try {
    // The list works for the pick before the pass and fails when the limit is marked.
    const claude = readFileSync(join(s.dir, 'bin', 'claude'), 'utf8');
    executable(join(s.dir, 'bin', 'claude'), claude.replace('echo "$* |', `touch ${JSON.stringify(join(s.dir, 'names-fail'))}\necho "$* |`));
    const log = await runUntil(s, 'loop-review', { test: (t) => /SKIP \/loop-review \(a fable limit closed this pass and the Claude account names could not be read/.test(t) && /sleeping 900s before asking again/.test(t) });
    assert.match(log, /the Claude account names could not be listed/);
    assert.doesNotMatch(log, /usage limit — sleeping \d+s/, 'not asleep until a reset days away');
    assert.equal(existsSync(s.standdown), false);
    assert.equal(s.busPosts().length, 1);
    assert.match(s.busPosts()[0], /names could not be read/);
  } finally {
    s.cleanup();
  }
});

test('a damaged account record holds a lane that has an account name in 15-minute steps and says why (SP-762)', async () => {
  const s = twoAccounts({ models: { 'loop-review': 'claude-fable-5-2' }, record: '{ not json' });
  try {
    const log = await runUntil(s, 'loop-review', { test: (t) => /SKIP \/loop-review \(a fable limit closed this pass and the Claude account record could not be used/.test(t) && /sleeping 900s before asking again/.test(t) });
    assert.doesNotMatch(log, /usage limit — sleeping \d+s/, 'not asleep until a reset days away');
    assert.equal(existsSync(s.standdown), false);
    assert.doesNotMatch(s.busPosts().join('\n'), /no account name to mark/);
  } finally {
    s.cleanup();
  }
});

test('a pass closed by a model limit never clears the said-once stamp, and the no-name line does not promise the Settings page frees the lane (SP-762)', () => {
  const src = readFileSync(join(SCRIPTS, 'loop_runner.sh'), 'utf8');
  assert.match(src, /\[ -z "\$MODEL_LIMIT_FAMILY" \]; then clear_model_wait/);
  assert.match(src, /This sleep does not read the Settings page/);
  assert.doesNotMatch(src, /at the next pass after you pick another model/);
});

test('a lane signed in with no account name that meets a model limit sleeps alone until the reset and writes no stand-down', async () => {
  const s = scratch({ say: fableLimit(), env: {} });
  executable(join(s.repo, 'scripts', 'lib', 'modelSetting.mjs'), "console.log('claude-fable-5-2');\n");
  try {
    const log = await runUntil(s, 'loop-build', LIMIT_SLEEP);
    const m = LIMIT_SLEEP.exec(log);
    assert.ok(m && Number(m[1]) > 24 * 3600, `sleeps to Fable's reset, got ${m && m[1]}s`);
    assert.equal(existsSync(s.standdown), false, 'no stand-down for the project');
  } finally {
    s.cleanup();
  }
});

test('a lane runner started before this change still gets answers it understands from the new scripts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'old-runner-'));
  try {
    const out = join(dir, 'pass.log');
    writeFileSync(out, `===== 2026-12-25 13:03:00 START /loop-review =====\n${fableLimit()}\n`);
    // An old runner passes neither --model-aware nor --model.
    const old = spawnSync('node', [join(SCRIPTS, 'loop_runner_delay.mjs'), out, '--exit', '1', '--skill', 'loop-review'], { encoding: 'utf8' });
    assert.match(old.stdout, /^stood-down \d+\n$/, 'the whole-account answer it always got');
    const aware = spawnSync('node', [join(SCRIPTS, 'loop_runner_delay.mjs'), out, '--exit', '1', '--skill', 'loop-review', '--model-aware'], { encoding: 'utf8' });
    assert.match(aware.stdout, /^model-limit \d+ fable\n$/);
    const keys = JSON.stringify({ CLAUDE_CODE_OAUTH_TOKEN_ALPHA: {}, CLAUDE_CODE_OAUTH_TOKEN_BETA: {} });
    const policy = (...args) => spawnSync('node', [join(SCRIPTS, 'loop_policy.mjs'), ...args, '--dir', dir, '--slug', 'proj'], { input: keys, encoding: 'utf8' });
    assert.match(policy('model-out', '--account', 'alpha', '--model', 'fable', '--seconds', '3600').stdout, /^rolled 0 /);
    // The record now carries a mark; an old runner's calls name no model and are answered as before.
    assert.match(policy('account-pick', '--switch', 'alpha').stdout, /^use alpha\n$/);
    assert.match(policy('account-out', '--account', 'beta', '--seconds', '3600').stdout, /^rolled 0 /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the runner and its helpers name no model, account or project (SP-762)', () => {
  const code = (f) => readFileSync(join(SCRIPTS, f), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.doesNotMatch(code('loop_runner.sh'), /fable|sonnet|opus|haiku/i);
  assert.doesNotMatch(code('lib/model_wait.sh'), /fable|sonnet|opus|haiku|starcaster|wavecenter|spirality/i);
});

test('the moved guard code names no project, tracker address or home folder (CLAUDE.md rule 2)', () => {
  for (const f of ['lib/loopRunnerGuard.js', 'lib/loopPolicy.js', 'scripts/loop_runner_delay.mjs', 'scripts/loop_policy.mjs']) {
    const code = readFileSync(join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    assert.doesNotMatch(code, /starcaster|wavecenter|spirality|clickup\.com|loop-logs|\/Users\//i, f);
  }
});
