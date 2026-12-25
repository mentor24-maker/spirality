import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { validateProjectConfig } from '../../lib/projectConfig.mjs';
import { settingsDraft, resolveAnswers } from '../../lib/onboardAnswers.mjs';
import {
  DANE_FIELDS, STEPS, answerValue, fieldNamed, loggedDone, mainVerifyVerdict, mountainStamp, onboard,
  cloneAddress, commandLine, parseOnboardArgs, pasteBlock, saidYes, signinCommands, protectionDropped, protectionGaps, protectionRequest, rerunCommand, shellQuote,
  unanswered, worktreesOnBranch, waitingIndex, CLICKUP_RUN_STEPS, normalizeCost, yourSteps, stopIsFor, withStopDetails, HANDOFFS,
} from './onboard.mjs';
import { CLICKUP_STEPS, lanesStepBegun, logSinceOldLanesBack, oldLanesBack, passInFlight, readInstallerStatus, runsOldLoop, safeToSwitch, snapshotArgs, withClickupSteps } from './fromClickup.mjs';

// GitHub's answer on a private repository on the Free plan (Cassidy's, 2026-11-17): the body on stdout, gh's line on stderr.
const PLAN_MESSAGE = 'Upgrade to GitHub Pro or make this repository public to enable this feature.';
const PLAN_403 = Object.freeze({ code: 1, out: JSON.stringify({ message: PLAN_MESSAGE, status: '403' }), err: `gh: ${PLAN_MESSAGE} (HTTP 403)` });
const GOOD_PROTECTION = {
  required_status_checks: { strict: true, contexts: ['verify'], checks: [{ context: 'verify' }] },
  enforce_admins: { enabled: true },
  allow_force_pushes: { enabled: false },
  allow_deletions: { enabled: false },
};

// --- The pure parts ------------------------------------------------------

test('protectionGaps names each rule that is off, and nothing for a main protected as the setup protects it', () => {
  assert.deepEqual(protectionGaps(GOOD_PROTECTION), []);
  assert.deepEqual(protectionGaps(null), ['no protection']);
  const loose = {
    required_status_checks: { strict: false, contexts: ['vercel'] },
    enforce_admins: { enabled: false },
    allow_force_pushes: { enabled: true },
    allow_deletions: { enabled: true },
    required_pull_request_reviews: { required_approving_review_count: 1 },
  };
  assert.equal(protectionGaps(loose).length, 6);
});

test('protectionRequest keeps the required checks already there, and adds verify', () => {
  const body = protectionRequest({ required_status_checks: { contexts: ['vercel'], checks: [{ context: 'vercel' }] } });
  assert.deepEqual(body.required_status_checks, { strict: true, contexts: ['verify', 'vercel'] });
  assert.equal(body.enforce_admins, true);
  assert.equal(body.required_pull_request_reviews, null);
  assert.equal(body.allow_force_pushes, false);
  assert.equal(body.allow_deletions, false);
  assert.deepEqual(protectionRequest(null).required_status_checks.contexts, ['verify']);
});

test('mainVerifyVerdict reads verify on a commit: pass, pending, fail, or none at all', () => {
  const r = (status, conclusion, name = 'verify') => ({ check_runs: [{ name, status, conclusion }] });
  assert.equal(mainVerifyVerdict(r('completed', 'success')).verdict, 'pass');
  assert.equal(mainVerifyVerdict(r('in_progress', null)).verdict, 'pending');
  assert.equal(mainVerifyVerdict(r('completed', 'failure')).verdict, 'fail');
  assert.equal(mainVerifyVerdict(r('completed', 'success', 'vercel')).verdict, 'none');
  assert.equal(mainVerifyVerdict(null).verdict, 'none');
});

test('a typed answer: blank takes the default, lists split on commas, "none" is an empty list', () => {
  const list = DANE_FIELDS.find((f) => f.key === 'mergePhrases');
  const name = DANE_FIELDS.find((f) => f.key === 'projectName');
  assert.equal(answerValue(name, '  PressPlay '), 'PressPlay');
  assert.equal(answerValue(name, ''), null);
  assert.deepEqual(answerValue(list, 'merge, ship it ,'), ['merge', 'ship it']);
  assert.deepEqual(answerValue(list, 'None'), []);
  assert.equal(answerValue(list, ' '), null);
});

test('only the fields that are Dane\'s decisions are asked, and one set to null counts as answered', () => {
  assert.deepEqual(DANE_FIELDS.map((f) => f.key), ['projectName', 'githubRepo', 'trackerPrefix', 'mergePhrases', 'autoMergeLanes', 'extraGovernancePaths', 'hasBus', 'repoVisibility', 'needsDatabase', 'needsVercel', 'domain', 'description']);
  assert.deepEqual(unanswered({ projectName: 'X', trackerPrefix: null }).map((f) => f.key), ['githubRepo', 'mergePhrases', 'autoMergeLanes', 'extraGovernancePaths', 'hasBus', 'repoVisibility', 'needsDatabase', 'needsVercel', 'domain', 'description']);
  // SP-204: an answers file from before the bus question has every other
  // answer, so it is not stopped for that one alone: no bus stands.
  const before = { projectName: 'X', githubRepo: 'o/x', trackerPrefix: null, mergePhrases: null, autoMergeLanes: null, extraGovernancePaths: null, description: 'd' };
  assert.deepEqual(unanswered(before), []);
  assert.deepEqual(unanswered({ ...before, hasBus: true }), []);
  // The repository's visibility was added the same way: an answers file with hasBus and no repoVisibility is not stopped for it.
  assert.ok(!('repoVisibility' in { ...before, hasBus: true }));
  const vis = DANE_FIELDS.find((f) => f.key === 'repoVisibility');
  assert.equal(answerValue(vis, 'Public'), 'public');
  assert.equal(answerValue(vis, ' PRIVATE '), 'private');
  assert.equal(answerValue(vis, 'pubic'), 'pubic');
  assert.equal(answerValue(vis, ''), null);
  assert.equal(fieldNamed('/x.json: "githubRepo" must be owner/name'), 'githubRepo');
});

test('the paste block makes the Doppler project only when it is missing, and quotes what it must', () => {
  const answers = { dopplerProject: 'pressplay', dopplerConfig: 'dev', projectName: "Press Play's", trackerPrefix: 'PP' };
  const base = { spiralityDir: '/Users/d/WebApps/spirality', answers, settingsFile: '/Users/d/loop-logs/onboard/pressplay-settings/spirality.project.json', trackerDb: '/Users/d/spirality-tracker/tracker.db' };
  const fresh = pasteBlock({ ...base, projectExists: false, configExists: false });
  assert.deepEqual(fresh, [
    'cd /Users/d/WebApps/spirality',
    'doppler projects create pressplay',
    "TRACKER_DB=/Users/d/spirality-tracker/tracker.db npm run tracker:signins -- create --name 'Press Play'\\''s' --prefix PP --config /Users/d/loop-logs/onboard/pressplay-settings/spirality.project.json",
    // SP-611: the lanes' own token, made from the same settings folder.
    'bash scripts/scope_project_lanes.sh --setting-up /Users/d/loop-logs/onboard/pressplay-settings',
  ]);
  // A rerun: sign-ins that answer are not made again, and a token file that is there is not remade.
  const tokenOnly = signinCommands({ ...base, projectExists: true, configExists: true, signinsPresent: true, laneTokenPresent: false });
  assert.deepEqual(tokenOnly.map(commandLine), ['bash scripts/scope_project_lanes.sh --setting-up /Users/d/loop-logs/onboard/pressplay-settings']);
  assert.deepEqual(signinCommands({ ...base, projectExists: true, configExists: true, signinsPresent: true, laneTokenPresent: true }), []);
  const noToken = signinCommands({ ...base, projectExists: true, configExists: true, laneTokenPresent: true });
  assert.ok(!noToken.some((c) => c.cmd === 'bash'), 'the token step is skipped with its file there');
  const there = pasteBlock({ ...base, projectExists: true, configExists: true });
  assert.equal(there.length, 3);
  assert.ok(!there.some((l) => l.startsWith('doppler')));
  const branchConfig = pasteBlock({ ...base, answers: { ...answers, dopplerConfig: 'dev_loop' }, projectExists: true, configExists: false });
  assert.ok(branchConfig.includes('doppler configs create dev_loop --project pressplay --environment dev'));
  assert.equal(shellQuote('a b'), "'a b'");
  // What is printed is what runs: the same commands, word for word.
  const cmds = signinCommands({ ...base, projectExists: false, configExists: false });
  assert.deepEqual(cmds.map(commandLine), fresh.slice(1));
  assert.deepEqual(cmds.at(-2).env, { TRACKER_DB: '/Users/d/spirality-tracker/tracker.db' });
  assert.equal(cmds.at(-2).args[cmds.at(-2).args.indexOf('--name') + 1], "Press Play's", 'run as one word, unquoted');
});

test('only y or yes runs the sign-ins', () => {
  for (const yes of ['y', 'Y', ' yes ', 'YES']) assert.equal(saidYes(yes), true, yes);
  for (const no of ['', 'n', 'no', 'done', 'yep', null, undefined]) assert.equal(saidYes(no), false, String(no));
});

test('the step log: Mountain time, and a done step is found by name', () => {
  assert.match(mountainStamp(new Date('2026-11-05T05:00:00Z')), /^2026-11-04 22:00:00 MT$/);
  const log = '2026-11-04 22:00:00 MT | look | done | nothing is BLOCKED\n2026-11-04 22:01:00 MT | settings | FAILED | x\n';
  assert.equal(loggedDone(log, 'look'), true);
  assert.equal(loggedDone(log, 'settings'), false);
  assert.equal(loggedDone(null, 'look'), false);
});

test('the arguments: --project is a slug, the merge wait a positive number', () => {
  assert.deepEqual(parseOnboardArgs(['--project', 'pressplay']).opts, { project: 'pressplay', allowReplace: false, mergeWaitMinutes: 60, noPrompt: false, askedFile: null });
  assert.equal(parseOnboardArgs(['--project', 'pressplay', '--no-prompt']).opts.noPrompt, true);
  assert.equal(parseOnboardArgs(['--project', 'pressplay', '--allow-replace', '--merge-wait-minutes', '5']).opts.mergeWaitMinutes, 5);
  assert.match(parseOnboardArgs([]).error, /--project/);
  // --product is the option's old name (SP-156): a command saved before the rename still runs.
  assert.deepEqual(parseOnboardArgs(['--product', 'pressplay']).opts, parseOnboardArgs(['--project', 'pressplay']).opts);
  assert.match(parseOnboardArgs(['--project', 'Press Play']).error, /not a slug/);
  assert.match(parseOnboardArgs(['--project', 'x', '--merge-wait-minutes', '0']).error, /greater than 0/);
  assert.match(parseOnboardArgs(['--project', 'x', '--nope']).error, /unknown/);
});

test('worktreesOnBranch finds the worktrees holding a branch, never the checkout itself', () => {
  const porcelain = [
    'worktree /p/pressplay\nHEAD aaa\nbranch refs/heads/main',
    'worktree /logs/onboard/pressplay-setup\nHEAD bbb\nbranch refs/heads/spirality-setup',
    'worktree /tmp/other\nHEAD ccc\ndetached',
  ].join('\n\n') + '\n';
  assert.deepEqual(worktreesOnBranch(porcelain, 'spirality-setup'), ['/logs/onboard/pressplay-setup']);
  assert.deepEqual(worktreesOnBranch(porcelain, 'spirality-setup-2'), []);
  assert.deepEqual(worktreesOnBranch('worktree /p/pressplay\nHEAD a\nbranch refs/heads/spirality-setup\n', 'spirality-setup'), [], 'the checkout already on it is not in the way');
  assert.deepEqual(worktreesOnBranch('', 'x'), []);
});

test('cloneAddress takes only the kind of address from the home\'s origin, never its sign-in', () => {
  assert.equal(cloneAddress('https://x-access-token:SECRET@github.com/mentor24-maker/spirality.git', 'mentor24-maker/PressPlay'), 'https://github.com/mentor24-maker/pressplay.git');
  assert.equal(cloneAddress('git@github.com:mentor24-maker/spirality.git', 'mentor24-maker/pressplay'), 'git@github.com:mentor24-maker/pressplay.git');
  assert.equal(cloneAddress('ssh://git@github.com/mentor24-maker/spirality', 'mentor24-maker/pressplay'), 'git@github.com:mentor24-maker/pressplay.git');
  assert.equal(cloneAddress(null, 'mentor24-maker/pressplay'), 'https://github.com/mentor24-maker/pressplay.git');
});

test('rerunCommand keeps every flag the run was started with', () => {
  assert.equal(rerunCommand({ project: 'pressplay', allowReplace: false, mergeWaitMinutes: 60 }), 'npm run onboard -- --project pressplay');
  assert.equal(rerunCommand({ project: 'pressplay', allowReplace: true, mergeWaitMinutes: 240 }), 'npm run onboard -- --project pressplay --allow-replace --merge-wait-minutes 240');
  assert.equal(rerunCommand({ project: 'pressplay', allowReplace: false, mergeWaitMinutes: 60, noPrompt: true }), 'npm run onboard -- --project pressplay --no-prompt');
  assert.equal(rerunCommand({ project: 'pressplay', allowReplace: false, mergeWaitMinutes: 60, askedFile: '/tmp/his words.txt' }), "npm run onboard -- --project pressplay --asked-file '/tmp/his words.txt'");
  assert.deepEqual(parseOnboardArgs(['--project', 'pressplay', '--asked-file', '/tmp/w.txt']).opts.askedFile, '/tmp/w.txt');
  assert.match(parseOnboardArgs(['--project', 'pressplay', '--asked-file']).error, /--asked-file needs/);
});

test('protectionDropped names the stricter settings the PUT switches off', () => {
  assert.deepEqual(protectionDropped(GOOD_PROTECTION), []);
  assert.deepEqual(protectionDropped(null), []);
  assert.deepEqual(protectionDropped({ ...GOOD_PROTECTION, required_linear_history: { enabled: true }, restrictions: { users: [] } }), ['linear history required', 'only some people may push']);
});

// --- The wizard, against a fake world ------------------------------------

const PR = 'https://github.com/mentor24-maker/pressplay/pull/1';
// SP-384: origin/main's commit, the setup branch's commit, and local main's before the pull.
const ORIGIN_SHA = 'abc1234def';
const SETUP_TIP = 'def5678abc';
const MAIN_BEFORE = '0123456aaa';
const DANE_ANSWERS = {
  'Project name': 'PressPlay',
  'GitHub repository': 'mentor24-maker/pressplay',
  'Ticket prefix': 'PP',
  'Merge phrases': '',
  'Lanes that may merge': 'none',
  'Extra protected files': '',
  'What the project is': 'PressPlay plays things.',
};

function makeWorld(t) {
  const dir = mkdtempSync(join(tmpdir(), 'onboard-wizard-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const homeConfig = validateProjectConfig({
    manifestVersion: 2, workspaceId: '0', spaceId: '0', loopQueueListId: '0', operatorUserId: '1', machineUserId: '2',
    githubRepo: 'mentor24-maker/spirality', dopplerProject: 'spirality', dopplerConfig: 'dev', launchdPrefix: 'com.spirality',
    logDir: join(dir, 'logs'), mergePhrases: ['merge', 'ship it'], governancePaths: ['CLAUDE.md'], autoMergeLanes: [],
    operatorName: 'Dane', projectSlug: 'spirality', legacyMachinePrefixes: [], projectScripts: {}, trackerPrefix: 'SP',
    trackerPort: 4180, trackerHost: '0.0.0.0', trackerDataDir: join(dir, 'tracker'), tracker: 'api',
    trackerUrl: 'http://mac-mini.local:4180', trackerApiUrl: 'http://127.0.0.1:4180',
  });
  const homeRoot = join(dir, 'WebApps', 'spirality');
  // The project is not on this Mac yet: the clone step makes its checkout.
  const checkout = join(dir, 'WebApps', 'pressplay');
  const makeCheckout = () => {
    mkdirSync(join(checkout, '.git'), { recursive: true });
    writeFileSync(join(checkout, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  };

  // What the world is like; a test sets `fail` to the step that breaks.
  const w = {
    dir, homeConfig, homeRoot, checkout, fail: null, laneTokenPath: join(dir, 'config', 'pressplay-lanes.token'),
    signinsMade: false, laneTokenMade: false, prOpen: false, ticket: null, lanesLoaded: false, merged: false,
    protection: null, mergeAfterPolls: 1, polls: 0, dopplerProject: false,
    // SP-382: 'read' or 'put' answers GitHub's plan 403 there; readFails and
    // putFails are any other answer; protectAs is what the PUT leaves on main.
    plan: null, readFails: null, putFails: null, protectAs: null,
    repoExists: true, repoVisibility: 'private', created: [], calls: [], asked: [], printed: [], signinsEnv: [],
    // SP-204: the bus project on the tracker, and each tracker:bus run.
    busMade: false, busFails: false, busRuns: [],
    // "Run these now?" at the sign-ins: what Dane answers, how often it was asked,
    // and the environment each command it ran was given.
    runAnswer: 'y', runAsked: 0, envs: {}, signinsHollow: false, createFails: null,
    // onboard:copy's worktree, on the setup branch; true once copy has run (as the real one keeps it).
    setupWorktree: false, worktreeRemoveRefused: false,
    // The tracker home's origin, with a sign-in token in it as a real one can carry.
    homeOrigin: 'https://x-access-token:SECRET-TOKEN@github.com/mentor24-maker/spirality.git',
    clonedFrom: null, cloneOrigin: 'https://github.com/mentor24-maker/pressplay.git', cloneBranch: 'main', cloneDirty: '',
    // SP-384: the lanes step leaves the checkout on the setup branch, a local
    // branch at SETUP_TIP; `head` is the checkout's commit, origin/main ORIGIN_SHA.
    // `remoteSetup` origin still has the setup branch; `switchRefused` git's refusal.
    localSetup: false, remoteSetup: true, head: ORIGIN_SHA, switchRefused: null, pullFails: null, mergedFrom: SETUP_TIP,
    // SP-154: GitHub's repository, a real bare one here. Not empty unless a
    // test says so; `pushFails` refuses the start step's push, `readBack`
    // makes GitHub answer something else after it.
    repoEmpty: false, bare: join(dir, 'github', 'pressplay.git'), pushedTo: null, pushFails: false, readBack: null, viewFails: false,
    // SP-387: the release named for pressplay (null: none), the releases cut
    // (newest first), and each `release name` run; `nameSticks` false makes
    // the tracker answer but keep the old record.
    release: null, cut: ['release-2', 'release-1'], namedRuns: [], nameSticks: true,
  };
  const startDir = join(homeConfig.logDir, 'onboard', 'pressplay-start');
  const realGit = (args, cwd) => {
    const r = spawnSync('git', args, {
      cwd, encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });
    return { code: r.status ?? 1, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
  };
  w.makeEmptyRepo = () => {
    w.repoEmpty = true;
    mkdirSync(w.bare, { recursive: true });
    realGit(['init', '--quiet', '--bare', '--initial-branch=main', w.bare], dir);
  };
  const setupWorktreePath = join(homeConfig.logDir, 'onboard', 'pressplay-setup');
  const settingsFile = join(homeConfig.logDir, 'onboard', 'pressplay-settings', 'spirality.project.json');
  const answersPath = join(homeConfig.logDir, 'onboard', 'pressplay.answers.json');
  const settings = (machineUserId) => {
    const answers = resolveAnswers(JSON.parse(readFileSync(answersPath, 'utf8')), { homeConfig, homeRoot });
    return { ...settingsDraft(answers, homeConfig), dopplerLaneTokenFile: laneTokenPath, operatorUserId: '1', machineUserId };
  };
  // SP-611: the lanes' token file, in the fake home, never the real one.
  const laneTokenPath = join(dir, 'config', 'pressplay-lanes.token');
  const ok = (out = '') => ({ code: 0, out, err: '' });
  const no = (err = 'no', code = 1) => ({ code, out: '', err });
  const breaks = (step) => w.fail === step;

  const run = (cmd, args, o = {}) => {
    const line = [cmd, ...args].join(' ');
    w.calls.push(line);
    if (o.env) w.envs[line] = o.env;
    if (cmd === 'git' && o.cwd === startDir) {
      if (args[0] === 'push') {
        w.pushedTo = args.at(-2);
        if (w.pushFails) return no('! [rejected]        main -> main (fetch first)\nerror: failed to push some refs', 1);
        const r = realGit([...args.slice(0, -2), w.bare, args.at(-1)], o.cwd);
        if (r.code === 0) w.repoEmpty = false;
        return r;
      }
      return realGit(args, o.cwd);
    }
    if (cmd === 'git') {
      if (args[0] === 'remote' && o.cwd === homeRoot) return w.homeOrigin == null ? no('error: No such remote', 2) : ok(w.homeOrigin);
      if (args[0] === 'remote' && o.cwd === checkout) return ok(w.cloneOrigin);
      if (args[0] === 'clone') {
        if (breaks('clone')) return no('remote: Repository not found.\nfatal: repository not found', 128);
        w.clonedFrom = args.at(-2);
        makeCheckout();
        return ok();
      }
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return ok(w.cloneBranch);
      if (args[0] === 'status') return ok(w.cloneDirty);
      if (args[0] === 'fetch') return ok();
      if (args[0] === 'show') return w.merged ? ok(JSON.stringify(settings('9'))) : no('fatal: path does not exist', 128);
      if (args[0] === 'merge-base') return w.merged ? ok() : no();
      if (args[0] === 'rev-parse' && args[1] === '--verify') return w.localSetup ? ok(SETUP_TIP) : no('', 1);
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return ok(w.head);
      if (args[0] === 'rev-parse') return ok(ORIGIN_SHA);
      if (args[0] === 'checkout' && args.at(-1) === 'main') {
        if (w.switchRefused) return no(w.switchRefused, 1);
        w.cloneBranch = 'main';
        w.head = MAIN_BEFORE;
        return ok();
      }
      if (args[0] === 'pull') {
        if (w.pullFails) return no(w.pullFails, 128);
        w.head = ORIGIN_SHA;
        return ok();
      }
      if (args[0] === 'ls-remote' && args[1] === '--tags') {
        return ok(w.cut.map((name, i) => `${String(i + 1).repeat(40)}\trefs/tags/${name}`).join('\n'));
      }
      if (args[0] === 'ls-remote') {
        if (w.readBackFails && w.deleted) return no('fatal: unable to access origin: could not resolve host', 128);
        return w.remoteSetup ? ok(`${w.deleted && w.movedTo ? w.movedTo : SETUP_TIP}\trefs/heads/spirality-setup`) : no('', 2);
      }
      if (args[0] === 'push' && args.join(' ') === `push --force-with-lease=refs/heads/spirality-setup:${SETUP_TIP} origin :refs/heads/spirality-setup`) {
        w.deleted = true;
        if (w.deleteRefused) return no(w.deleteRefused, 1);
        if (w.movedTo) return no('! [rejected] spirality-setup (stale info)', 1);
        if (!w.deleteSticks) w.remoteSetup = false;
        return ok(' - [deleted] spirality-setup');
      }
      if (args[0] === 'branch' && args[1] === '-D' && args[2] === 'spirality-setup') { w.localSetup = false; return ok(); }
      if (args[0] === 'worktree' && args[1] === 'list') {
        const blocks = [`worktree ${checkout}\nHEAD abc\nbranch refs/heads/main`];
        if (w.setupWorktree) blocks.push(`worktree ${setupWorktreePath}\nHEAD def\nbranch refs/heads/spirality-setup`);
        return ok(blocks.join('\n\n'));
      }
      if (args[0] === 'worktree' && args[1] === 'remove' && args[2] === setupWorktreePath) {
        if (w.worktreeRemoveRefused) return no(`fatal: '${setupWorktreePath}' contains modified or untracked files, use --force to delete it`, 128);
        w.setupWorktree = false;
        return ok();
      }
    }
    if (cmd === 'npm') {
      const [, script, , ...rest] = args.filter((a) => a !== '--silent');
      if (script === 'onboard:look') return breaks('look') ? no('BLOCKED', 3) : ok();
      if (script === 'clickup' && rest[0] === 'release' && rest[1] === 'list') {
        return ok(`spirality\tmain (always the newest)\npressplay\t${w.release ?? 'none named'}`);
      }
      if (script === 'clickup' && rest[0] === 'release' && rest[1] === 'name') {
        w.namedRuns.push(rest.slice(2).join(' '));
        if (w.nameSticks) w.release = rest[rest.indexOf('--to') + 1];
        return ok(`pressplay\t${w.release}`);
      }
      if (script === 'onboard:settings' && rest[0] === 'write') {
        if (breaks('settings')) return no();
        mkdirSync(dirname(settingsFile), { recursive: true });
        writeFileSync(settingsFile, JSON.stringify(settings('0')));
        return ok();
      }
      if (script === 'onboard:settings' && rest[0] === 'fill-machine-user') {
        writeFileSync(settingsFile, JSON.stringify(settings('9')));
        return ok();
      }
      if (script === 'tracker:signins') {
        // As the real one does: a guest project's settings name no
        // trackerDataDir, so without TRACKER_DB there is no database to use.
        w.signinsEnv.push(o.env?.TRACKER_DB ?? null);
        if (o.env?.TRACKER_DB !== join(homeConfig.trackerDataDir, 'tracker.db')) return no('The project config names no trackerDataDir, and TRACKER_DB is not set: there is no tracker database to use.');
        if (rest[0] === 'create') {
          if (w.createFails === 'tracker') return no('could not make the project', 4);
          if (!w.signinsHollow) w.signinsMade = true;
          return ok();
        }
        return w.signinsMade ? ok('all answer as themselves') : no('Could not find requested project');
      }
      if (script === 'tracker:bus') {
        // As the real one does (tracker/busProject.mjs): made once, then left alone.
        w.busRuns.push({ args: rest, db: o.env?.TRACKER_DB ?? null });
        if (w.busFails) return no('bus "pressplay": the noticeboard tag was NOT saved: a tag named noticeboard already exists.\nbus: SOMETHING ABOVE FAILED.');
        if (w.busMade) return ok('bus "pressplay": the project\'s own queue, no second project; the noticeboard tag is already on its tag list, left alone.\nbus: in order.');
        w.busMade = true;
        return ok('bus "pressplay": the project\'s own queue, no second project; noticeboard tag saved on its tag list (read back).\nbus: in order.');
      }
      if (script === 'onboard:copy') {
        if (breaks('copy')) return no();
        w.prOpen = true;
        w.setupWorktree = true;
        return ok();
      }
      if (script === 'onboard:lanes') {
        if (breaks('lanes')) return no();
        // w.lanesLoadThenFail: it loads the new lanes, then fails (SP-253).
        if (w.lanesLoadThenFail) { w.lanesLoaded = true; return no(); }
        // As git does: the branch cannot be checked out here while a worktree holds it.
        if (w.setupWorktree) return no(`fatal: 'spirality-setup' is already used by worktree at '${setupWorktreePath}'`, 128);
        w.ticket = 'PP-1';
        w.lanesLoaded = true;
        // As the real one does: the checkout is left on the setup branch.
        w.cloneBranch = 'spirality-setup';
        w.localSetup = true;
        w.head = SETUP_TIP;
        if (w.dirtyAfterLanes) w.cloneDirty = w.dirtyAfterLanes;
        return ok();
      }
    }
    if (cmd === 'bash' && args[0] === 'scripts/scope_project_lanes.sh') {
      if (w.createFails === 'lanetoken') return no('NOT SCOPED: the service token was refused', 1);
      if (!w.tokenStepLeavesNothing) w.laneTokenMade = true;
      return ok('scoped: pressplay/dev');
    }
    if (cmd === 'doppler' && args[1] === 'create') {
      if (w.createFails === 'doppler') return no('Doppler Error: unauthorized', 2);
      if (args[0] === 'projects') w.dopplerProject = true;
      return ok();
    }
    if (cmd === 'doppler') return w.dopplerProject ? ok('{}') : no();
    if (cmd === 'bash') {
      return ok(w.lanesLoaded ? ['relay', 'loop-build', 'loop-review', 'loop-intake'].map((l) => `── ${l}\nschedule: INSTALLED\nloaded:   yes`).join('\n') : '');
    }
    if (cmd === 'gh') {
      // The repo step: is it there (nameWithOwner), and make it (repo create).
      if (args[0] === 'repo' && args[1] === 'view' && args.includes('nameWithOwner,visibility')) {
        if (w.repoViewFails) return no('HTTP 502: Bad Gateway', 1);
        if (!w.repoExists) return no("GraphQL: Could not resolve to a Repository with the name 'mentor24-maker/pressplay'. (repository)", 1);
        return ok(JSON.stringify(w.repoReadBack ?? { nameWithOwner: 'mentor24-maker/pressplay', visibility: (w.repoVisibility ?? 'private').toUpperCase() }));
      }
      if (args[0] === 'repo' && args[1] === 'create') {
        w.created.push(args.slice(2).join(' '));
        if (w.createRefused) return no('GraphQL: mentor24-maker cannot create a repository (createRepository)', 1);
        w.repoExists = true;
        w.repoVisibility = args.includes('--public') ? 'public' : 'private';
        return ok();
      }
      if (args[0] === 'repo' && args[1] === 'view' && args[2] === 'mentor24-maker/pressplay') {
        if (w.viewFails) return no('HTTP 502: Bad Gateway', 1);
        // `readBack` is what GitHub answers once the push has landed.
        const seen = w.readBack && !w.repoEmpty ? w.readBack : { isEmpty: w.repoEmpty, defaultBranchRef: w.repoEmpty ? null : { name: 'main' } };
        return ok(JSON.stringify(seen));
      }
      if (args[0] === 'api' && args[1] === 'repos/mentor24-maker/pressplay/commits/main') {
        const sha = realGit(['rev-parse', 'main'], w.bare);
        if (sha.code !== 0) return no('gh: Git Repository is empty. (HTTP 409)');
        const parents = realGit(['rev-list', '--parents', '-n', '1', 'main'], w.bare).out.split(' ').slice(1);
        return ok(JSON.stringify({ sha: sha.out, parents: parents.map((p) => ({ sha: p })) }));
      }
      if (args[0] === 'pr' && args[1] === 'list' && args.includes('merged')) {
        return ok(JSON.stringify(w.merged ? [{ url: PR, headRefOid: w.mergedFrom, mergeCommit: { oid: 'abc1234def' } }] : []));
      }
      if (args[0] === 'pr' && args[1] === 'list') return ok(JSON.stringify(w.prOpen && !w.merged ? [{ url: PR }] : []));
      if (args[0] === 'pr' && args[1] === 'checks') return ok(JSON.stringify([{ name: 'verify', bucket: 'pass', state: 'SUCCESS' }]));
      if (args[0] === 'pr' && args[1] === 'view' && args.includes('body')) {
        return ok(JSON.stringify({ body: w.ticket ? `Setup.\n\nTicket: http://mac-mini.local:4180/t/${w.ticket}\n` : 'Setup.' }));
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        w.polls += 1;
        if (!breaks('merge') && w.polls >= w.mergeAfterPolls) { w.merged = true; if (!w.keepRemote) w.remoteSetup = false; }
        return ok(JSON.stringify({ state: w.merged ? 'MERGED' : 'OPEN', mergeCommit: w.merged ? { oid: 'abc1234def' } : null }));
      }
      if (args[0] === 'api' && args[1] === '-X') {
        if (breaks('protect')) return no('HTTP 403');
        if (w.plan === 'put' || w.plan === 'read') return PLAN_403;
        if (w.putFails) return w.putFails;
        w.protection = w.protectAs ?? GOOD_PROTECTION;
        return ok('{}');
      }
      if (args[0] === 'api' && args[1].endsWith('/protection') && w.plan === 'read') return PLAN_403;
      if (args[0] === 'api' && args[1].endsWith('/protection') && w.readFails) return w.readFails;
      if (args[0] === 'api' && args[1].endsWith('/protection')) return w.protection ? ok(JSON.stringify(w.protection)) : no('gh: Branch not protected (HTTP 404)');
      if (args[0] === 'api' && args[1].endsWith('/check-runs')) return ok(JSON.stringify({ check_runs: [{ name: 'verify', status: 'completed', conclusion: 'success' }] }));
    }
    throw new Error(`the fake world does not know: ${line}`);
  };

  let clock = Date.parse('2026-11-04T12:00:00Z');
  const deps = (over = {}) => ({
    homeConfig, homeRoot, spiralityDir: homeRoot, run,
    ask: async (q) => {
      if (q.startsWith('Run these now')) { w.runAsked += 1; return w.runAnswer; }
      w.asked.push(q);
      const key = Object.keys(DANE_ANSWERS).find((k) => q.startsWith(k));
      return key ? DANE_ANSWERS[key] : '';
    },
    print: (line) => w.printed.push(line),
    exists: (p) => existsSync(p),
    readText: (p) => {
      if (p === laneTokenPath) return w.laneTokenMade ? 'a-token-value' : null;
      try { return readFileSync(p, 'utf8'); } catch { return null; }
    },
    writeText: (p, text) => writeFileSync(p, text),
    appendText: (p, text) => { mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, text); },
    mkdir: (d) => mkdirSync(d, { recursive: true }),
    rename: (from, to) => renameSync(from, to),
    remove: (p) => rmSync(p, { force: true }),
    removeTree: (p) => rmSync(p, { recursive: true, force: true }),
    nodeVersion: 'v22.23.3',
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    ...over,
  });
  const opts = { project: 'pressplay', allowReplace: false, mergeWaitMinutes: 60 };
  const go = (over) => onboard(opts, deps(over));
  const homeOpts = (more, over) => onboard({ ...opts, ...more }, deps(over));
  const reset = () => { w.calls = []; w.asked = []; w.runAsked = 0; w.envs = {}; w.printed = []; w.polls = 0; };
  const answersFile = answersPath;
  // The answers in place, written as the wizard would, with a checkout path in this scratch folder.
  const seedAnswers = () => {
    mkdirSync(dirname(answersPath), { recursive: true });
    writeFileSync(answersPath, JSON.stringify({ projectSlug: 'pressplay', projectName: 'PressPlay', githubRepo: 'mentor24-maker/pressplay', trackerPrefix: 'PP', mergePhrases: null, autoMergeLanes: [], extraGovernancePaths: null, description: 'PressPlay plays things.', checkoutDir: checkout }));
  };
  const statePath = join(homeConfig.logDir, 'onboard', 'pressplay.state.json');
  return { startDir, realGit, w, go, homeOpts, run, reset, checkout, makeCheckout, setupWorktreePath, answersFile, settingsFile, seedAnswers, statePath, logFile: join(homeConfig.logDir, 'pressplay-onboard.log') };
}

const out = (w) => w.printed.join('\n');

test('a first run asks Dane only his answers, stops for the paste block and the merge phrase, and ends set up', async (t) => {
  const { w, go, answersFile, logFile } = makeWorld(t);
  // The checkout folder is not asked: it defaults beside the home's, in this scratch folder.
  const code = await go();
  assert.equal(code, 0, out(w));
  assert.equal(w.asked.length, DANE_FIELDS.length, 'one question per Dane field');
  assert.equal(w.runAsked, 1, 'one question, Run these now?, for the sign-ins');
  assert.match(out(w), /Your move, Dane \(real secret values\)/);
  assert.match(out(w), /doppler projects create pressplay/);
  // On his y the commands ran, in order, then the sign-ins were read back.
  const made = w.calls.indexOf('doppler projects create pressplay');
  const create = w.calls.findIndex((c) => c.startsWith('npm run tracker:signins -- create --name PressPlay --prefix PP'));
  assert.ok(made >= 0 && create > made, 'the Doppler project, then the sign-ins');
  assert.ok(w.calls.slice(create + 1).some((c) => c.includes('tracker:signins -- check')), 'read back after');
  assert.equal(w.envs[w.calls[create]].TRACKER_DB, join(w.homeConfig.trackerDataDir, 'tracker.db'));
  assert.ok(!/type done/i.test(out(w)), 'never asks him to type done');
  assert.match(out(w), /Your move, Dane \(a decision\).*"merge", "ship it".*PP-1: http:\/\/mac-mini\.local:4180\/t\/PP-1/);
  assert.equal((out(w).match(/Your move, Dane/g) || []).length, 2, 'exactly two stops beyond the questions');
  assert.match(out(w), /Done: pressplay is set up\. Its tickets: http:\/\/mac-mini\.local:4180\/list\/pressplay/);
  const answers = JSON.parse(readFileSync(answersFile, 'utf8'));
  assert.equal(answers.projectSlug, 'pressplay');
  assert.equal(answers.trackerPrefix, 'PP');
  assert.equal(answers.mergePhrases, null, 'a blank answer takes the default');
  assert.deepEqual(answers.autoMergeLanes, []);
  const log = readFileSync(logFile, 'utf8');
  // The repository already has history, so the start step (SP-154) is skipped; every other step is done.
  for (const step of STEPS.filter((x) => x !== 'start' && x !== 'repo' && x !== 'bus' && x !== 'database' && x !== 'hosting' && x !== 'domain')) assert.match(log, new RegExp(`\\| ${step} \\| done \\|`), step);
  assert.match(log, /\| start \| skip \| mentor24-maker\/pressplay already has a main branch \(main\)/);
  // The bus question was answered with Enter: no bus, so the step is skipped (SP-204).
  assert.match(log, /\| bus \| skip \| pressplay has no bus/);
  assert.match(log, /MT \|/);
  // Every write read back: the protection was read again after the PUT.
  const put = w.calls.findIndex((c) => c.includes('-X PUT'));
  assert.ok(w.calls.slice(put + 1).some((c) => c.endsWith('/branches/main/protection')));
});

test('a rerun once everything is done says each step is already done and asks nothing', async (t) => {
  const { w, go, reset } = makeWorld(t);
  assert.equal(await go(), 0, out(w));
  reset();
  assert.equal(await go(), 0, out(w));
  assert.equal(w.asked.length, 0);
  assert.equal(w.runAsked, 0);
  for (const step of STEPS) assert.match(out(w), new RegExp(`^${step}\\s+already done`, 'm'), step);
  assert.ok(!w.calls.some((c) => c.startsWith('npm') || c.includes('-X PUT')), 'no step script ran and nothing was written');
});

test('a project already set up (its settings on main, main protected) with an answers file: every step already done, nothing asked', async (t) => {
  const { w, go, seedAnswers, makeCheckout } = makeWorld(t);
  seedAnswers();
  makeCheckout();
  w.merged = true;
  w.remoteSetup = false;
  w.protection = GOOD_PROTECTION;
  assert.equal(await go(), 0, out(w));
  assert.equal(w.asked.length, 0);
  for (const step of STEPS) assert.match(out(w), new RegExp(`^${step}\\s+already done`, 'm'), step);
});

// A failure at each step, then a rerun that resumes there.
const LATER = { look: 'onboard:look', clone: 'git clone', settings: 'onboard:settings -- write', copy: 'onboard:copy', lanes: 'onboard:lanes', protect: '-X PUT', checkout: 'git checkout --quiet main' };
for (const failing of ['look', 'clone', 'settings', 'copy', 'lanes', 'protect']) {
  test(`a failure at ${failing}: FAILED, nothing after it runs, and the rerun resumes there asking nothing again`, async (t) => {
    const { w, go, reset } = makeWorld(t);
    w.fail = failing;
    assert.equal(await go(), 1, out(w));
    assert.match(out(w), new RegExp(`^FAILED: ${failing}: `, 'm'));
    assert.match(out(w), /npm run onboard -- --project pressplay/);
    const after = STEPS.slice(STEPS.indexOf(failing) + 1);
    for (const step of after) {
      if (LATER[step]) assert.ok(!w.calls.some((c) => c.includes(LATER[step])), `${step} did not run`);
    }
    assert.ok(!out(w).includes('Done:'), 'no success line over a failed step');

    w.fail = null;
    reset();
    assert.equal(await go(), 0, out(w));
    assert.equal(w.asked.length, 0, 'no answer asked twice');
    for (const step of STEPS.slice(0, STEPS.indexOf(failing))) assert.match(out(w), new RegExp(`^${step}\\s+already done`, 'm'), step);
    assert.ok(!new RegExp(`^${failing}\\s+already done`, 'm').test(out(w)), `${failing} runs again`);
  });
}

// --- SP-384: the checkout back on main before Done --------------------

const checkoutLine = (w) => w.printed.find((l) => /^checkout\s/.test(l)) ?? '';

test('after the merge, the checkout is put back on a clean main at origin\'s commit and read back before Done', async (t) => {
  const { w, go, logFile, statePath } = makeWorld(t);
  assert.equal(await go(), 0, out(w));
  const protect = w.calls.findIndex((c) => c.includes('-X PUT'));
  const sw = w.calls.indexOf('git checkout --quiet main');
  const pull = w.calls.indexOf('git pull --quiet --ff-only origin main');
  assert.ok(protect >= 0 && sw > protect && pull > sw, 'switched, then pulled, after protect');
  for (const readBack of ['git rev-parse --abbrev-ref HEAD', 'git status --porcelain', 'git rev-parse HEAD', 'git rev-parse origin/main']) {
    assert.ok(w.calls.slice(pull + 1).includes(readBack), `read back with ${readBack}`);
  }
  assert.equal(w.cloneBranch, 'main');
  assert.equal(w.head, ORIGIN_SHA);
  assert.match(checkoutLine(w), /put back on main from spirality-setup, read back clean at origin's abc1234/);
  // The squashed setup branch goes, on proof: no remote branch, and a merged pull request from its commit.
  assert.ok(w.calls.includes('git branch -D spirality-setup'));
  assert.equal(w.localSetup, false);
  assert.match(checkoutLine(w), /local spirality-setup branch deleted/);
  const done = w.printed.findIndex((l) => l.startsWith('Done:'));
  assert.ok(done > w.printed.indexOf(checkoutLine(w)), 'Done only after the checkout reads back on main');
  assert.match(readFileSync(logFile, 'utf8'), /\| checkout \| done \| .*put back on main/);
  assert.equal(readState(statePath).steps.find((s) => s.step === 'checkout').outcome, 'done');
});

test('a dirty checkout stops the setup with FAILED naming why, nothing switched, and the state file records it', async (t) => {
  const { w, go, reset, statePath } = makeWorld(t);
  w.dirtyAfterLanes = ' M notes.txt';
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: checkout: .* is on spirality-setup with unsaved changes \(M notes\.txt\), so it was not switched to main/m);
  assert.ok(!out(w).includes('Done:'), 'no success line over a failed step');
  assert.ok(!w.calls.some((c) => c.startsWith('git checkout') || c.startsWith('git pull') || c.startsWith('git branch -D')), 'nothing switched, pulled or deleted');
  const state = readState(statePath);
  const entry = state.steps.find((s) => s.step === 'checkout');
  assert.equal(entry.outcome, 'failed');
  assert.match(entry.why, /unsaved changes/);
  assert.equal(state.stop.step, 'checkout');
  assert.equal(state.finished, false);
  // Once the changes are put aside, the rerun finishes the step.
  w.cloneDirty = '';
  reset();
  assert.equal(await go(), 0, out(w));
  assert.match(checkoutLine(w), /put back on main/);
});

test('a switch git refuses, or a pull that will not fast-forward, fails the step with git\'s reason', async (t) => {
  for (const [what, set, seen] of [
    ['switch', (w) => { w.switchRefused = 'error: Your local changes to the following files would be overwritten by checkout'; }, /git would not switch .* from spirality-setup to main: error: Your local changes/],
    ['pull', (w) => { w.pullFails = 'fatal: Not possible to fast-forward, aborting.'; }, /git pull --ff-only in .* failed: fatal: Not possible to fast-forward/],
  ]) {
    const { w, go } = makeWorld(t);
    set(w);
    assert.equal(await go(), 1, `${what}: ${out(w)}`);
    assert.match(out(w), new RegExp(`^FAILED: checkout: ${seen.source}`, 'm'), what);
    assert.ok(!out(w).includes('Done:'), what);
  }
});

test('a checkout that does not read back at origin\'s commit after the pull fails, never Done', async (t) => {
  const { w, go, run } = makeWorld(t);
  // A pull that says it worked but leaves main behind origin.
  const behind = (cmd, args, o) => {
    const r = run(cmd, args, o);
    if (cmd === 'git' && args[0] === 'pull') w.head = MAIN_BEFORE;
    return r;
  };
  assert.equal(await go({ run: behind }), 1, out(w));
  assert.match(out(w), /^FAILED: checkout: .* reads back on main at 0123456, not a clean main at origin's abc1234/m);
  assert.ok(!out(w).includes('Done:'));
});

test('a checkout on a branch the setup did not leave there is not switched: FAILED, left as it is', async (t) => {
  const { w, go, reset } = makeWorld(t);
  assert.equal(await go(), 0, out(w));
  w.cloneBranch = 'my-work';
  w.head = MAIN_BEFORE;
  reset();
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: checkout: .* is on my-work, not main or spirality-setup, so it was left as it is/m);
  assert.ok(!w.calls.some((c) => c.startsWith('git checkout') || c.startsWith('git pull')));
  assert.equal(w.cloneBranch, 'my-work');
});

test('a rerun on a clean, current main skips the step: nothing switched, pulled or deleted', async (t) => {
  const { w, go, reset } = makeWorld(t);
  assert.equal(await go(), 0, out(w));
  reset();
  assert.equal(await go(), 0, out(w));
  assert.match(checkoutLine(w), /^checkout\s+already done \(.* is on a clean main at origin's abc1234\)/);
  assert.ok(!w.calls.some((c) => c.startsWith('git checkout') || c.startsWith('git pull') || c.startsWith('git branch -D')));
});

test('the local setup branch stays, with a note saying why, without the proof it was merged', async (t) => {
  for (const [what, set, why] of [
    ['no merged pull request from its commit', (w) => { w.mergedFrom = 'fff0000aaa'; }, /no merged pull request from spirality-setup was made from its commit def5678/],
  ]) {
    const { w, go, logFile } = makeWorld(t);
    set(w);
    assert.equal(await go(), 0, `${what}: ${out(w)}`);
    assert.ok(!w.calls.includes('git branch -D spirality-setup'), what);
    assert.equal(w.localSetup, true, what);
    assert.equal(w.cloneBranch, 'main', `${what}: the checkout is still put back on main`);
    assert.ok(w.printed.some((l) => /^checkout\s/.test(l) && why.test(l) && /was left in/.test(l)), what);
    assert.match(readFileSync(logFile, 'utf8'), /\| checkout \| note \| the local spirality-setup branch was left/, what);
  }
});

test('GitHub keeps the setup branch (a hand merge) and both copies go on proof, GitHub first, each read back', async (t) => {
  const { w, go, logFile } = makeWorld(t);
  w.keepRemote = true;
  assert.equal(await go(), 0, out(w));
  const push = w.calls.findIndex((c) => c.startsWith('git push --force-with-lease=refs/heads/spirality-setup:'));
  const local = w.calls.indexOf('git branch -D spirality-setup');
  assert.ok(push >= 0 && local > push, 'GitHub first, then the local copy');
  assert.equal(w.remoteSetup, false);
  assert.equal(w.localSetup, false);
  assert.ok(w.calls.slice(push + 1).some((c) => c.startsWith('git ls-remote --exit-code --heads origin refs/heads/spirality-setup')), 'read back from GitHub');
  assert.match(checkoutLine(w), /GitHub's spirality-setup branch deleted .* read back gone; the local spirality-setup branch deleted/);
});

test('both copies of the setup branch stay, each with its reason, when no merged pull request came from the commit', async (t) => {
  const { w, go, logFile } = makeWorld(t);
  w.keepRemote = true;
  w.mergedFrom = 'fff0000aaa';
  assert.equal(await go(), 0, out(w));
  assert.ok(!w.calls.some((c) => c.startsWith('git push --force-with-lease')));
  assert.ok(!w.calls.includes('git branch -D spirality-setup'));
  assert.equal(w.remoteSetup, true);
  assert.equal(w.localSetup, true);
  assert.ok(w.printed.some((l) => /GitHub's spirality-setup branch was left: no merged pull request from spirality-setup was made from GitHub's commit def5678/.test(l)));
  assert.match(readFileSync(logFile, 'utf8'), /\| checkout \| note \| the local spirality-setup branch was left .* origin still has spirality-setup/);
});

test('a GitHub deletion that did not happen is a failure, never done', async (t) => {
  for (const set of [(w) => { w.deleteRefused = 'remote: Permission denied'; }, (w) => { w.deleteSticks = true; }]) {
    const { w, go } = makeWorld(t);
    w.keepRemote = true;
    set(w);
    assert.equal(await go(), 1, out(w));
    assert.match(out(w), /^FAILED: checkout: git push origin --delete spirality-setup .* did not remove it from GitHub/m);
    assert.ok(!out(w).includes('Done:'));
    assert.equal(w.localSetup, true, 'the local copy is left');
  }
});

test('a setup branch that moved after the proof is refused by the lease and left, with a note', async (t) => {
  const { w, go } = makeWorld(t);
  w.keepRemote = true;
  w.movedTo = '9'.repeat(40);
  assert.equal(await go(), 0, out(w));
  assert.equal(w.remoteSetup, true, 'GitHub keeps it');
  assert.equal(w.localSetup, true);
  assert.ok(!w.calls.includes('git branch -D spirality-setup'));
  assert.ok(w.printed.some((l) => /GitHub's spirality-setup branch was left: it moved from def5678 \(proven merged\) to 9999999/.test(l)), out(w));
});

test('a read-back that cannot reach GitHub says so, not that the delete failed', async (t) => {
  const { w, go } = makeWorld(t);
  w.keepRemote = true;
  w.readBackFails = true;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: checkout: .* GitHub could not be read back .*could not resolve host/m);
  assert.ok(!out(w).includes('[deleted]'));
});

test('the removal is leased on the proven commit and asks for the exact ref', async (t) => {
  const { w, go } = makeWorld(t);
  w.keepRemote = true;
  assert.equal(await go(), 0, out(w));
  assert.ok(w.calls.some((c) => c.startsWith('git push --force-with-lease=refs/heads/spirality-setup:') && c.endsWith(' origin :refs/heads/spirality-setup')));
  assert.ok(w.calls.filter((c) => c.startsWith('git ls-remote --exit-code')).every((c) => c.endsWith('refs/heads/spirality-setup')));
});

test('the lanes step is handed --asked-file on a first run, a rerun with it, and a rerun without it (the setup page resumes with no flag)', async (t) => {
  const { w, go, homeOpts, reset } = makeWorld(t);
  const dir = w.dir;
  const lanesCall = () => w.calls.find((c) => c.includes('onboard:lanes'));
  const words = join(dir, 'his-words.txt');
  writeFileSync(words, 'go ahead, and keep it small\n');
  w.fail = 'lanes';
  assert.equal(await homeOpts({ askedFile: words }), 1, out(w));
  assert.ok(lanesCall().includes(`--asked-file ${words}`), lanesCall());
  assert.match(out(w), /npm run onboard -- --project pressplay --asked-file '?.*his-words\.txt'?/, 'the rerun line carries it');
  w.fail = null;
  reset();
  assert.equal(await homeOpts({ askedFile: words }), 0, out(w));
  assert.ok(lanesCall().includes(`--asked-file ${words}`));
  // A rerun with NO flag still has the words: the first run kept a copy.
  const again = makeWorld(t);
  const words2 = join(again.w.dir, 'w.txt');
  writeFileSync(words2, 'his exact words\n');
  again.w.fail = 'lanes';
  assert.equal(await again.homeOpts({ askedFile: words2 }), 1, out(again.w));
  rmSync(words2);
  again.w.fail = null;
  again.reset();
  assert.equal(await again.go(), 0, out(again.w));
  const call = again.w.calls.find((c) => c.includes('onboard:lanes'));
  const saved = call.split('--asked-file ')[1].split(' ')[0];
  assert.equal(readFileSync(saved, 'utf8'), 'his exact words\n', 'byte for byte');
  // With none ever given, no flag: the ticket says the words were not recorded.
  const other = makeWorld(t);
  assert.equal(await other.go(), 0, out(other.w));
  assert.ok(!other.w.calls.find((c) => c.includes('onboard:lanes')).includes('--asked-file'));
});

test('--asked-file is checked at the start: a missing or empty file stops the setup before anything is made', async (t) => {
  for (const [what, make] of [['missing', () => null], ['empty', (p) => writeFileSync(p, '  \n')]]) {
    const { w, homeOpts } = makeWorld(t);
    const file = join(w.dir, 'nope.txt');
    make(file);
    assert.equal(await homeOpts({ askedFile: file }), 1, what);
    assert.match(out(w), /^FAILED: answers: --asked-file .*(does not exist|is empty)/m, what);
    assert.ok(!w.calls.some((c) => c.startsWith('npm') || c.startsWith('gh')), `${what}: nothing ran`);
  }
  assert.match(parseOnboardArgs(['--project', 'pressplay', '--asked-file', '--no-prompt']).error, /--asked-file needs/);
});

test('a failure at answers: an answer that does not check out is taken back out, and the rerun asks only that one', async (t) => {
  const { w, go, reset, answersFile } = makeWorld(t);
  const bad = async (q) => { w.asked.push(q); return q.startsWith('GitHub repository') ? 'not a repo' : (Object.entries(DANE_ANSWERS).find(([k]) => q.startsWith(k))?.[1] ?? ''); };
  assert.equal(await go({ ask: bad }), 1, out(w));
  assert.match(out(w), /^FAILED: answers: .*githubRepo.*asks "githubRepo" again/m);
  assert.ok(!Object.hasOwn(JSON.parse(readFileSync(answersFile, 'utf8')), 'githubRepo'));
  assert.ok(!w.calls.some((c) => c.startsWith('npm')), 'nothing after the answers ran');
  reset();
  assert.equal(await go(), 0, out(w));
  assert.deepEqual(w.asked.map((q) => q.split(',')[0]), ['GitHub repository']);
});

test('the visibility answer is read without regard to case, and a typo is asked again, never defaulted to private', async (t) => {
  const { w, go, answersFile } = makeWorld(t);
  w.repoExists = false;
  const typed = ['pubic', 'Public'];
  const ask = async (q) => {
    w.asked.push(q);
    if (q.startsWith('Visibility')) return typed.shift();
    return Object.entries(DANE_ANSWERS).find(([k]) => q.startsWith(k))?.[1] ?? '';
  };
  await go({ ask });
  assert.match(out(w), /repo\s+mentor24-maker\/pressplay made, read back: empty and public/);
  assert.equal(w.asked.filter((q) => q.startsWith('Visibility')).length, 2, 'the typo was asked again');
  assert.equal(JSON.parse(readFileSync(answersFile, 'utf8')).repoVisibility, 'public');
  assert.equal(w.repoVisibility, 'public', 'the repository was made public');
});

test('no Terminal to ask in: STOPPED at answers, naming what is still to answer', async (t) => {
  const { w, go } = makeWorld(t);
  assert.equal(await go({ ask: async () => null }), 3);
  assert.match(out(w), /^STOPPED: answers: no Terminal to ask in; still to answer: projectName, githubRepo/m);
});

test('a failure at signins: the block ran but the sign-ins still do not answer — FAILED, and the rerun asks and runs it again', async (t) => {
  const { w, go, reset } = makeWorld(t);
  w.signinsHollow = true;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: signins: tracker:signins check does not pass yet/m);
  assert.ok(!w.calls.some((c) => c.includes('onboard:copy')), 'copy did not run');
  w.signinsHollow = false;
  reset();
  assert.equal(await go(), 0, out(w));
  assert.equal(w.runAsked, 1, 'Run these now? is asked again');
  assert.ok(!w.calls.includes('doppler projects create pressplay'), 'the Doppler project made last time is not made again');
  assert.equal(w.asked.length, 0);
  assert.match(out(w), /^settings\s+already done/m);
});

test('the sign-ins check is given the tracker home\'s database, so a run whose sign-ins exist passes without TRACKER_DB in the shell', async (t) => {
  const { w, go } = makeWorld(t);
  w.signinsMade = true; w.laneTokenMade = true;
  assert.equal(await go(), 0, out(w));
  assert.match(out(w), /^signins\s+already done/m);
  assert.equal(w.runAsked, 0, 'no Run these now?: the sign-ins were already there');
  assert.ok(w.signinsEnv.length > 0, 'the check ran');
  for (const db of w.signinsEnv) assert.equal(db, join(w.homeConfig.trackerDataDir, 'tracker.db'));
});

const signinsRan = (w) => w.calls.some((c) => / create/.test(c) && (c.startsWith('doppler') || c.includes('tracker:signins')));

for (const [why, answer] of [['no Terminal to ask in', null], ['n', 'n'], ['a bare Enter', ''], ['anything but y', 'done']]) {
  test(`at the sign-ins, ${why}: nothing is run, the block is printed, STOPPED, and a rerun after he ran it resumes`, async (t) => {
    const { w, go, reset } = makeWorld(t);
    w.runAnswer = answer;
    assert.equal(await go(), 3, out(w));
    assert.equal(w.runAsked, 1);
    assert.ok(!signinsRan(w), 'nothing was run without his y');
    assert.match(out(w), /^ {2}doppler projects create pressplay$/m);
    assert.match(out(w), /tracker:signins -- create --name PressPlay --prefix PP --config /);
    assert.match(out(w), /^STOPPED: signins: the block above is not run/m);
    assert.ok(!w.calls.some((c) => c.includes('onboard:copy')), 'copy did not run');
    // He ran it himself; the rerun reads it back and goes on without asking.
    w.signinsMade = true; w.laneTokenMade = true;
    w.dopplerProject = true;
    reset();
    assert.equal(await go(), 0, out(w));
    assert.equal(w.runAsked, 0);
    assert.match(out(w), /^signins\s+already done/m);
  });
}

for (const failing of ['doppler', 'tracker']) {
  test(`at the sign-ins, a ${failing} command that fails: FAILED with its exit code, nothing after it runs`, async (t) => {
    const { w, go } = makeWorld(t);
    w.createFails = failing;
    assert.equal(await go(), 1, out(w));
    const code = failing === 'doppler' ? 2 : 4;
    assert.match(out(w), new RegExp(`^FAILED: signins: ${failing === 'doppler' ? 'doppler projects create pressplay' : 'TRACKER_DB=\\S+ npm run tracker:signins -- create'}.* ended with exit ${code}`, 'm'));
    if (failing === 'doppler') assert.ok(!w.calls.some((c) => c.includes('tracker:signins -- create')), 'the sign-ins were not made after it');
    const failed = w.calls.findIndex((c) => (failing === 'doppler' ? c.startsWith('doppler projects create') : c.includes('tracker:signins -- create')));
    assert.ok(failed >= 0 && !w.calls.slice(failed + 1).some((c) => c.includes('tracker:signins -- check')), 'no read back over a failed command');
    assert.ok(!w.calls.some((c) => c.includes('onboard:copy')), 'copy did not run');
  });
}

test('at the sign-ins, a Doppler project that is already there is not made again', async (t) => {
  const { w, go } = makeWorld(t);
  w.dopplerProject = true;
  assert.equal(await go(), 0, out(w));
  assert.ok(!w.calls.some((c) => c.startsWith('doppler projects create')));
  assert.ok(w.calls.some((c) => c.includes('tracker:signins -- create')));
});

test("at the sign-ins, the lanes' Doppler token is made, the manifest names its file, and no value is printed (SP-611)", async (t) => {
  const { w, go, settingsFile } = makeWorld(t);
  assert.equal(await go(), 0, out(w));
  assert.equal(JSON.parse(readFileSync(settingsFile, 'utf8')).dopplerLaneTokenFile, w.laneTokenPath, 'the manifest the wizard writes names the token file');
  const made = w.calls.findIndex((c) => c.startsWith('bash scripts/scope_project_lanes.sh '));
  assert.ok(made > w.calls.findIndex((c) => c.includes('tracker:signins -- create')), 'the token is made after the sign-ins');
  assert.match(out(w), /make the lanes' own Doppler token for pressplay\/dev/);
  assert.ok(!out(w).includes('a-token-value'), 'no value is printed');
});

test("at the sign-ins, a rerun with the lanes' token file already there does not make it again (SP-611)", async (t) => {
  const { w, go } = makeWorld(t);
  w.signinsMade = true;
  w.laneTokenMade = true;
  assert.equal(await go(), 0, out(w));
  assert.ok(!w.calls.some((c) => c.startsWith('bash scripts/scope_project_lanes.sh')), 'not made again');
  assert.match(out(w), /signins\s+already done \(every pressplay sign-in answers as itself.*lanes' Doppler token is in/);
});

test("at the sign-ins, sign-ins that answer but no token file: only the token is made (SP-611)", async (t) => {
  const { w, go } = makeWorld(t);
  w.signinsMade = true;
  assert.equal(await go({ readText: (p) => (p === w.laneTokenPath ? (w.laneTokenMade ? 'a-token-value' : null) : (() => { try { return readFileSync(p, 'utf8'); } catch { return null; } })()) }), 0, out(w));
  assert.ok(w.calls.some((c) => c.startsWith('bash scripts/scope_project_lanes.sh')));
  assert.ok(!w.calls.some((c) => c.includes('tracker:signins -- create')), 'the sign-ins are not made again');
});

test("at the sign-ins, a token step that fails: FAILED naming it, nothing after it ran (SP-611)", async (t) => {
  const { w, go } = makeWorld(t);
  w.createFails = 'lanetoken';
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: signins: bash scripts\/scope_project_lanes\.sh .* ended with exit 1/m);
  assert.ok(!w.calls.some((c) => c.includes('tracker:bus')));
});

test("at the sign-ins, a token step that exits 0 but leaves no file: FAILED naming the file (SP-611)", async (t) => {
  const { w, go } = makeWorld(t);
  w.tokenStepLeavesNothing = true;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: signins: the lanes' Doppler token is still not in /m);
});

test("at the sign-ins, the wizard passes --setting-up, so an old runner does not leave the token out (SP-611)", async (t) => {
  const { w, go } = makeWorld(t);
  assert.equal(await go(), 0, out(w));
  assert.ok(w.calls.some((c) => c.startsWith('bash scripts/scope_project_lanes.sh --setting-up ')), 'the wizard passes the flag');
});

test("scope_project_lanes.sh --setting-up makes the token although the old runner ignores the field; without it the project is left out (SP-611)", (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'scope-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home'); const proj = join(dir, 'proj'); const bin = join(dir, 'bin');
  mkdirSync(join(home, 'Library/LaunchAgents'), { recursive: true }); mkdirSync(proj); mkdirSync(bin);
  const tokenFile = join(home, 'oldie.token');
  writeFileSync(join(proj, 'spirality.project.json'), JSON.stringify({
    manifestVersion: 2, workspaceId: '0', spaceId: '0', loopQueueListId: '0', operatorUserId: '1', machineUserId: '2',
    githubRepo: 'x/oldie', dopplerProject: 'oldie', dopplerConfig: 'dev', launchdPrefix: 'com.oldie',
    logDir: join(dir, 'logs'), mergePhrases: ['merge'], governancePaths: ['CLAUDE.md'], autoMergeLanes: [],
    operatorName: 'Dane', projectSlug: 'oldie', legacyMachinePrefixes: [], projectScripts: {}, trackerPrefix: 'OL',
    trackerPort: 4181, trackerHost: '0.0.0.0', trackerDataDir: join(dir, 'tracker'), tracker: 'api',
    trackerUrl: 'http://localhost:4181', trackerApiUrl: 'http://127.0.0.1:4181', dopplerLaneTokenFile: tokenFile,
  }));
  writeFileSync(join(dir, 'loop_runner.sh'), '#!/bin/bash\n');
  writeFileSync(join(home, 'Library/LaunchAgents/com.oldie.loop-build.plist'), `<plist><string>${join(dir, 'loop_runner.sh')}</string></plist>`);
  // A stand-in for the secret store's command: it makes a token, and a token reads only the "oldie" project.
  writeFileSync(join(bin, 'stand-in'), '#!/bin/bash\nif [ "$1" = configs ]; then echo tok123; exit 0; fi\nif [ "$1" = secrets ]; then for a in "$@"; do [ "$a" = oldie ] && exit 0; done; exit 1; fi\nexit 0\n', { mode: 0o755 });
  const env = { ...process.env, HOME: home, DOPPLER_BIN: join(bin, 'stand-in') };
  const without = spawnSync('bash', ['scripts/scope_project_lanes.sh', proj], { env, encoding: 'utf8' });
  assert.match(without.stdout, /LEFT OUT/);
  assert.ok(!existsSync(tokenFile));
  const withFlag = spawnSync('bash', ['scripts/scope_project_lanes.sh', '--setting-up', proj], { env, encoding: 'utf8' });
  assert.equal(withFlag.status, 0, withFlag.stdout + withFlag.stderr);
  assert.match(withFlag.stdout, /scoped: oldie\/dev/);
  assert.equal(readFileSync(tokenFile, 'utf8').trim(), 'tok123');
});

test('a merge not made in time: STOPPED at merge; the rerun waits again and finishes once it is merged', async (t) => {
  const { w, go, reset } = makeWorld(t);
  w.fail = 'merge';
  assert.equal(await go(), 3, out(w));
  assert.match(out(w), /^STOPPED: merge: .*not merged yet; it waits on your merge phrase on PP-1/m);
  assert.ok(!w.calls.some((c) => c.includes('-X PUT')), 'main not protected before the merge');
  w.fail = null;
  reset();
  assert.equal(await go(), 0, out(w));
  assert.match(out(w), /^lanes\s+already done/m);
  assert.match(out(w), /^merge\s+.*merged as abc1234/m);
});

test('a setup pull request closed without merging: FAILED at merge, main left unprotected', async (t) => {
  const { w, go, run } = makeWorld(t);
  const closed = (cmd, args, o) => (cmd === 'gh' && args[1] === 'view' && args.includes('state,mergeCommit')
    ? { code: 0, out: JSON.stringify({ state: 'CLOSED', mergeCommit: null }), err: '' }
    : run(cmd, args, o));
  assert.equal(await go({ run: closed }), 1, out(w));
  assert.match(out(w), /^FAILED: merge: .*is CLOSED, not merged/m);
  assert.ok(!w.calls.some((c) => c.includes('-X PUT')));
});

test('lanes runs only once copy\'s worktree no longer holds the setup branch, removed and read back', async (t) => {
  const { w, go, setupWorktreePath } = makeWorld(t);
  assert.equal(await go(), 0, out(w));
  const removed = w.calls.findIndex((c) => c === `git worktree remove ${setupWorktreePath}`);
  const lanes = w.calls.findIndex((c) => c.includes('onboard:lanes'));
  assert.ok(removed >= 0, 'the worktree was removed');
  assert.ok(removed < lanes, 'before lanes ran');
  assert.ok(w.calls.slice(removed + 1, lanes).some((c) => c === 'git worktree list --porcelain'), 'read back before lanes');
  assert.match(out(w), /^lanes\s+removed onboard:copy's worktree/m);
});

test('a setup worktree git will not remove: FAILED at lanes naming it, lanes not run, and the rerun resumes once it is gone', async (t) => {
  const { w, go, reset, setupWorktreePath } = makeWorld(t);
  w.worktreeRemoveRefused = true;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), new RegExp(`^FAILED: lanes: the setup worktree ${setupWorktreePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} holds spirality-setup.*modified or untracked`, 'm'));
  assert.ok(!w.calls.some((c) => c.includes('onboard:lanes')), 'lanes did not run');
  w.worktreeRemoveRefused = false;
  reset();
  assert.equal(await go(), 0, out(w));
  assert.match(out(w), /^copy\s+already done/m);
  assert.equal(w.asked.length, 0);
});

// --- The release (SP-387) ---------------------------------------------------

test('a new project with no release named: the lanes step names the newest, reads it back and logs it, before onboard:lanes', async (t) => {
  const { w, go, logFile } = makeWorld(t);
  assert.equal(await go(), 0, out(w));
  assert.deepEqual(w.namedRuns, ['--project pressplay --to release-2'], 'the newest release, once');
  assert.equal(w.release, 'release-2');
  const named = w.calls.findIndex((c) => c.includes('clickup -- release name'));
  const lanes = w.calls.findIndex((c) => c.includes('onboard:lanes'));
  assert.ok(named >= 0 && named < lanes, 'named before onboard:lanes judges the relay');
  assert.ok(w.calls.slice(named + 1, lanes).some((c) => c.includes('clickup -- release list')), 'read back with release list');
  assert.match(out(w), /^lanes\s+named Spirality's newest release, release-2, for pressplay \(it had none\), read back with release list$/m);
  assert.match(readFileSync(logFile, 'utf8'), /\| lanes \| release \| named Spirality's newest release, release-2, for pressplay/);
});

test('a project that already has a release named is left as it is', async (t) => {
  const { w, go } = makeWorld(t);
  w.release = 'release-1';
  assert.equal(await go(), 0, out(w));
  assert.deepEqual(w.namedRuns, [], 'nothing named');
  assert.equal(w.release, 'release-1');
  assert.match(out(w), /^lanes\s+pressplay runs Spirality's release-1; left as it is$/m);
});

test('no release ever cut: the setup stops at lanes with one plain line naming npm run release -- cut, before onboard:lanes, and the rerun goes on once one is cut', async (t) => {
  const { w, go, reset } = makeWorld(t);
  w.cut = [];
  assert.equal(await go(), 1, out(w));
  const failed = out(w).split('\n').filter((l) => l.startsWith('FAILED'));
  assert.deepEqual(failed, ['FAILED: lanes: no Spirality release has been cut yet, so pressplay\'s lanes would have nothing to run on. Cut one with npm run release -- cut, then rerun']);
  assert.ok(!w.calls.some((c) => c.includes('onboard:lanes')), 'the lanes were never installed or judged');
  assert.doesNotMatch(out(w), /relay: FAILED/);
  assert.deepEqual(w.namedRuns, []);
  w.cut = ['release-1'];
  reset();
  assert.equal(await go(), 0, out(w));
  assert.equal(w.release, 'release-1');
});

test('a release name that does not read back fails the lanes step, never a success line', async (t) => {
  const { w, go } = makeWorld(t);
  w.nameSticks = false;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: lanes: pressplay's release read back as none named, not release-2, after naming it$/m);
  assert.ok(!w.calls.some((c) => c.includes('onboard:lanes')));
});

test('a rerun with the lanes loaded but no release named then: it names one and runs onboard:lanes again, so a fresh relay pass is judged', async (t) => {
  const { w, go, reset } = makeWorld(t);
  // Cassidy's day: the lanes were installed and the ticket filed, then the relay's first pass found no release.
  w.lanesLoadThenFail = true;
  assert.equal(await go(), 1, out(w));
  w.lanesLoadThenFail = false;
  w.release = null;
  w.ticket = 'PP-1';
  w.setupWorktree = false;
  reset();
  assert.equal(await go(), 0, out(w));
  assert.equal(w.release, 'release-2');
  assert.ok(w.calls.some((c) => c.includes('onboard:lanes')), 'not skipped as already done');
  assert.doesNotMatch(out(w), /^lanes\s+already done/m);
});

test('a stop after a run started with a longer merge wait: the rerun line keeps it', async (t) => {
  const { w, homeOpts } = makeWorld(t);
  w.fail = 'merge';
  assert.equal(await homeOpts({ mergeWaitMinutes: 240 }), 3, out(w));
  assert.match(out(w), /^  npm run onboard -- --project pressplay --merge-wait-minutes 240$/m);
});

test('an answer taken back out but the answers file cannot be written: FAILED says so, not that the rerun asks again', async (t) => {
  const { w, go, answersFile } = makeWorld(t);
  let writes = 0;
  const bad = async (q) => { w.asked.push(q); return q.startsWith('GitHub repository') ? 'not a repo' : (Object.entries(DANE_ANSWERS).find(([k]) => q.startsWith(k))?.[1] ?? ''); };
  const writeText = (p, text) => { if (p === answersFile) writes += 1; if (writes > 1 && p === answersFile) { const e = new Error('read-only'); e.code = 'EROFS'; throw e; } writeFileSync(p, text); };
  assert.equal(await go({ ask: bad, writeText }), 1, out(w));
  assert.match(out(w), /^FAILED: answers: .*Taking "githubRepo" out of .* failed too \(EROFS\): fix it there by hand/m);
  assert.ok(!/asks "githubRepo" again/.test(out(w)));
});

test('main\'s stricter protection is named before the PUT switches it off', async (t) => {
  const { w, go } = makeWorld(t);
  w.protection = { required_linear_history: { enabled: true } };
  assert.equal(await go(), 0, out(w));
  const said = w.printed.findIndex((l) => /switches it off: linear history required/.test(l));
  assert.ok(said >= 0, out(w));
});

// --- The clone step (SP-119) ---------------------------------------------

test('a project with no checkout: cloned from main over the home\'s kind of address, read back, and the run carries on', async (t) => {
  const { w, go, checkout, logFile } = makeWorld(t);
  assert.equal(await go(), 0, out(w));
  assert.equal(w.clonedFrom, 'https://github.com/mentor24-maker/pressplay.git');
  const clone = w.calls.findIndex((c) => c.startsWith('git clone'));
  assert.equal(w.calls[clone], `git clone --quiet --branch main https://github.com/mentor24-maker/pressplay.git ${checkout}`);
  assert.ok(clone > w.calls.findIndex((c) => c.includes('onboard:look')), 'after the look');
  assert.ok(clone < w.calls.findIndex((c) => c.includes('onboard:settings -- write')), 'before the settings file');
  const after = w.calls.slice(clone + 1);
  for (const readBack of ['git remote get-url origin', 'git rev-parse --abbrev-ref HEAD', 'git status --porcelain']) assert.ok(after.includes(readBack), readBack);
  assert.match(out(w), /^clone\s+.*cloned into .*read back: origin mentor24-maker\/pressplay, a clean main/m);
  assert.match(readFileSync(logFile, 'utf8'), /\| clone \| done \|/);
  assert.ok(!out(w).includes('SECRET-TOKEN') && !readFileSync(logFile, 'utf8').includes('SECRET-TOKEN'), 'the home origin\'s token is never printed or logged');
});

test('a clone that brings an old loop\'s installer: STOPPED at clone before the sign-ins, and the rerun asks the ClickUp question', async (t) => {
  const { w, go, checkout, run } = makeWorld(t);
  const withInstaller = (cmd, args, o) => {
    const r = run(cmd, args, o);
    if (cmd === 'git' && args[0] === 'clone' && r.code === 0) {
      mkdirSync(join(checkout, 'scripts'), { recursive: true });
      writeFileSync(join(checkout, 'scripts', 'install_loop_runner.sh'), '#!/bin/bash\n');
    }
    return r;
  };
  assert.notEqual(await go({ run: withInstaller }), 0, out(w));
  assert.match(out(w), /^STOPPED: clone: the clone at .* already runs a loop of its own .*needs the ClickUp answers/m);
  assert.ok(!w.calls.some((x) => x.includes('onboard:settings -- write')), 'nothing after the clone ran');
  w.printed.length = 0;
  w.asked.length = 0;
  await go({ run: withInstaller });
  assert.ok(w.asked.some((q) => q.startsWith('Does this project already run a loop on ClickUp')), 'the rerun asks it');
});

test('the home\'s origin over ssh: the clone is over ssh too', async (t) => {
  const { w, go } = makeWorld(t);
  w.homeOrigin = 'git@github.com:mentor24-maker/spirality.git';
  assert.equal(await go(), 0, out(w));
  assert.equal(w.clonedFrom, 'git@github.com:mentor24-maker/pressplay.git');
});

test('a checkout that is there: the clone step is skipped and nothing is cloned', async (t) => {
  const { w, go, makeCheckout } = makeWorld(t);
  makeCheckout();
  assert.equal(await go(), 0, out(w));
  assert.match(out(w), /^clone\s+already done \(.* is there\)/m);
  assert.ok(!w.calls.some((c) => c.startsWith('git clone')));
});

for (const [what, set, seen] of [
  ['an origin that is not the repository', (w) => { w.cloneOrigin = 'https://github.com/someone/else.git'; }, /does not read back with origin mentor24-maker\/pressplay/],
  ['a branch that is not main', (w) => { w.cloneBranch = 'trunk'; }, /reads back on trunk, not main/],
  ['changes in it', (w) => { w.cloneDirty = ' M x.js'; }, /does not read back as a clean main/],
]) {
  test(`a clone that reads back with ${what}: FAILED at clone, nothing after it runs`, async (t) => {
    const { w, go } = makeWorld(t);
    set(w);
    assert.equal(await go(), 1, out(w));
    assert.match(out(w), new RegExp(`^FAILED: clone: .*${seen.source}`, 'm'));
    assert.ok(!w.calls.some((c) => c.includes('onboard:settings')), 'settings did not run');
    assert.ok(!out(w).includes('Done:'));
  });
}

test('a clone that fails: FAILED at clone saying what git said', async (t) => {
  const { w, go } = makeWorld(t);
  w.fail = 'clone';
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: clone: git clone of mentor24-maker\/pressplay into .* failed: .*repository not found/m);
});

// --- --no-prompt and the state file (SP-125) -----------------------------

const readState = (path) => JSON.parse(readFileSync(path, 'utf8'));
const outcomes = (state) => Object.fromEntries(state.steps.map((s) => [s.step, s.outcome]));
// Under --no-prompt the Terminal is never read: either read fails the test.
const NO_TERMINAL = {
  ask: async (q) => { throw new Error(`asked in the Terminal: ${q}`); },
};
const noPromptRun = (homeOpts, over = {}) => homeOpts({ noPrompt: true }, { ...NO_TERMINAL, ...over });

test('the state file has the shape the setup page reads, every step in STEPS order', async (t) => {
  const { w, go, statePath } = makeWorld(t);
  assert.equal(await go(), 0, out(w));
  const state = readState(statePath);
  assert.deepEqual(Object.keys(state), ['project', 'updatedAt', 'steps', 'stop', 'finished', 'yourSteps']);
  assert.equal(state.project, 'pressplay');
  assert.match(state.updatedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.deepEqual(state.steps.map((s) => s.step), STEPS);
  for (const s of state.steps) {
    assert.deepEqual(Object.keys(s), ['step', 'outcome', 'at', 'why']);
    assert.ok(['done', 'skip'].includes(s.outcome), `${s.step} is ${s.outcome}`);
    assert.match(s.at, /Z$/);
    assert.equal(typeof s.why, 'string');
  }
  assert.equal(state.stop, null);
  assert.equal(state.finished, true);
  assert.deepEqual(readdirSync(dirname(statePath)).filter((f) => f.endsWith('.tmp')), [], 'no half-written file left beside it');
});

test('the state file follows every step: running when it starts, its outcome when it ends, each write read back', async (t) => {
  const { w, go, statePath } = makeWorld(t);
  const seen = [];
  const readText = (p) => {
    let text = null;
    if (p === w.laneTokenPath) return w.laneTokenMade ? 'a-token-value' : null;
    try { text = readFileSync(p, 'utf8'); } catch { return null; }
    if (p === statePath) seen.push(outcomes(JSON.parse(text)));
    return text;
  };
  assert.equal(await go({ readText }), 0, out(w));
  for (const step of STEPS) {
    assert.ok(seen.some((o) => o[step] === 'running'), `${step} was shown running`);
    const at = seen.findIndex((o) => o[step] === 'running');
    assert.ok(seen.slice(at).some((o) => ['done', 'skip'].includes(o[step])), `${step} then shown done`);
    assert.ok(seen.slice(0, at).every((o) => o[step] === 'pending'), `${step} pending before it ran`);
  }
});

test('a project with a bus: the bus step readies its own queue once, the settings name the project itself, and a rerun changes nothing (SP-204, SP-356)', async (t) => {
  const { w, go, reset, seedAnswers, answersFile, settingsFile, logFile } = makeWorld(t);
  seedAnswers();
  const raw = JSON.parse(readFileSync(answersFile, 'utf8'));
  writeFileSync(answersFile, JSON.stringify({ ...raw, hasBus: true }));
  w.mergeAfterPolls = Infinity;
  w.fail = 'copy';
  assert.equal(await go(), 1, out(w));
  // The settings file the copy step puts in the project's repository names the bus.
  assert.equal(JSON.parse(readFileSync(settingsFile, 'utf8')).busProject, 'pressplay');
  assert.equal(w.busRuns.length, 1);
  assert.deepEqual(w.busRuns[0].args, ['--config', settingsFile, '--name', 'PressPlay']);
  assert.equal(w.busRuns[0].db, join(w.homeConfig.trackerDataDir, 'tracker.db'), 'the tracker home\'s own database');
  assert.match(out(w), /^bus\s+bus "pressplay": the project's own queue, no second project; noticeboard tag saved/m);
  assert.match(readFileSync(logFile, 'utf8'), /\| bus \| done \| bus "pressplay" \(the project's own queue\): its noticeboard tag saved and read back/);
  // The bus is made after the sign-ins (its loops must exist to be checked) and before the copy.
  const at = (re) => w.calls.findIndex((c) => re.test(c));
  assert.ok(at(/tracker:signins -- check/) < at(/tracker:bus/));
  assert.ok(at(/tracker:bus/) < at(/onboard:copy/));

  // A second run: the bus is there, so nothing new is made.
  reset();
  w.fail = null;
  w.mergeAfterPolls = 1;
  assert.equal(await go(), 0, out(w));
  assert.equal(w.busRuns.length, 2);
  assert.match(out(w), /^bus\s+already done \(bus "pressplay" \(the project's own queue\) is on the tracker/m);
});

test('a bus the tracker refuses fails the bus step, and nothing after it runs (SP-204)', async (t) => {
  const { w, go, seedAnswers, answersFile } = makeWorld(t);
  seedAnswers();
  writeFileSync(answersFile, JSON.stringify({ ...JSON.parse(readFileSync(answersFile, 'utf8')), hasBus: true }));
  w.busFails = true;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: bus: tracker:bus exit 1: .*already exists/m);
  assert.ok(!w.calls.some((c) => c.includes('onboard:copy')), 'the copy never ran');
});

test('a bus answer typed yes or no is kept as true or false; anything else is refused by name', () => {
  const field = DANE_FIELDS.find((f) => f.key === 'hasBus');
  assert.equal(answerValue(field, 'Yes'), true);
  assert.equal(answerValue(field, ' n '), false);
  assert.equal(answerValue(field, ''), null, 'blank: the default, no bus');
  assert.equal(answerValue(field, 'maybe'), 'maybe', 'kept, so the answers check names it');
});

test('--no-prompt with answers missing: STOPPED at answers, exit 3, the stop says fill the form, nothing asked', async (t) => {
  const { w, homeOpts, statePath } = makeWorld(t);
  assert.equal(await noPromptRun(homeOpts), 3, out(w));
  assert.match(out(w), /^STOPPED: answers: still to answer: projectName, githubRepo/m);
  assert.match(out(w), /^  npm run onboard -- --project pressplay --no-prompt$/m);
  assert.ok(!w.calls.some((c) => c.startsWith('npm')), 'nothing after the answers ran');
  const state = readState(statePath);
  assert.deepEqual(state.stop, { step: 'answers', kind: 'answers', why: state.steps[0].why, commands: [], link: null });
  assert.match(state.stop.why, /still to answer: projectName/);
  assert.equal(outcomes(state).answers, 'stopped');
  assert.equal(outcomes(state).look, 'pending');
  assert.equal(state.finished, false);
});

test('--no-prompt: answers filled in, the rerun stops for the paste block, then for the merge, then finishes', async (t) => {
  const { w, homeOpts, reset, seedAnswers, statePath, logFile } = makeWorld(t);
  assert.equal(await noPromptRun(homeOpts), 3, out(w));
  seedAnswers();

  // Stop 1: the sign-ins block, its lines in the stop.
  reset();
  assert.equal(await noPromptRun(homeOpts), 3, out(w));
  assert.match(out(w), /^STOPPED: signins: waiting on you to run the block above/m);
  assert.ok(!w.calls.some((c) => c.includes('onboard:copy')), 'copy did not run');
  let state = readState(statePath);
  assert.equal(state.stop.step, 'signins');
  assert.equal(state.stop.kind, 'paste');
  assert.equal(state.stop.link, null);
  assert.equal(state.stop.commands.length, 4);
  assert.match(state.stop.commands[0], /^cd /);
  assert.equal(state.stop.commands[1], 'doppler projects create pressplay');
  assert.match(state.stop.commands[2], /^TRACKER_DB=.* npm run tracker:signins -- create --name PressPlay --prefix PP --config /);
  for (const line of state.stop.commands) assert.ok(out(w).includes(`  ${line}`), 'the same block is printed');
  assert.deepEqual(outcomes(state), { answers: 'skip', look: 'done', repo: 'skip', start: 'skip', clone: 'done', settings: 'done', signins: 'stopped', database: 'pending', hosting: 'pending', domain: 'pending', bus: 'pending', copy: 'pending', lanes: 'pending', merge: 'pending', protect: 'pending', checkout: 'pending' });

  // Dane pastes the block. Stop 2: the merge, the setup ticket's link in the stop.
  w.signinsMade = true; w.laneTokenMade = true;
  w.dopplerProject = true;
  w.mergeAfterPolls = Infinity;
  reset();
  assert.equal(await noPromptRun(homeOpts), 3, out(w));
  assert.match(out(w), /^signins\s+already done/m);
  assert.match(out(w), /^STOPPED: merge: .*not merged yet; it waits on your merge phrase on PP-1/m);
  assert.equal(w.polls, 1, 'one look at the pull request, no waiting');
  assert.ok(!w.calls.some((c) => c.includes('-X PUT')), 'main not protected before the merge');
  state = readState(statePath);
  assert.deepEqual(state.stop, { step: 'merge', kind: 'merge', why: state.steps.find((s) => s.step === 'merge').why, commands: [], link: 'http://mac-mini.local:4180/t/PP-1' });
  assert.equal(outcomes(state).lanes, 'done');
  assert.equal(outcomes(state).protect, 'pending');

  // Dane merges. The rerun goes on to protect, and finishes.
  w.merged = true;
  reset();
  assert.equal(await noPromptRun(homeOpts), 0, out(w));
  assert.match(out(w), /Done: pressplay is set up/);
  state = readState(statePath);
  assert.equal(state.stop, null);
  assert.equal(state.finished, true);
  assert.equal(outcomes(state).protect, 'done');
  for (const s of state.steps) assert.ok(['done', 'skip'].includes(s.outcome), `${s.step} is ${s.outcome}`);

  // Nothing secret anywhere in it, nor in the step log.
  const text = readFileSync(statePath, 'utf8');
  assert.ok(!text.includes('SECRET-TOKEN') && !readFileSync(logFile, 'utf8').includes('SECRET-TOKEN'));
  assert.ok(!/dp\.(st|sa|ct|pt)\./.test(text), 'no Doppler token');
});

test('SP-714: yourSteps lists what is his in order, leaving out the database, Vercel and domain a project does not need', () => {
  const ids = (a) => yourSteps({ slug: 'pp', trackerUrl: 'http://tracker.test:4180/', answers: a }).map((r) => r.id);
  assert.deepEqual(ids(null), ['answers', 'signins', 'merge']);
  assert.deepEqual(ids({ needsDatabase: false, needsVercel: false, domain: null }), ['answers', 'signins', 'merge']);
  assert.deepEqual(ids({ needsDatabase: true, needsVercel: false, domain: 'x.com' }), ['answers', 'signins', 'database-answers', 'database-token', 'database-cost', 'database-keys', 'merge']);
  assert.deepEqual(ids({ needsDatabase: true, needsVercel: true, domain: null }), ['answers', 'signins', 'database-answers', 'database-token', 'database-cost', 'database-keys', 'hosting-answers', 'hosting-token', 'hosting-github', 'hosting-cost', 'hosting-env', 'merge']);
  assert.deepEqual(ids({ needsDatabase: true, needsVercel: true, domain: 'x.com' }), ['answers', 'signins', 'database-answers', 'database-token', 'database-cost', 'database-keys', 'hosting-answers', 'hosting-token', 'hosting-github', 'hosting-cost', 'hosting-env', 'domain-cost', 'domain-records', 'merge']);
  const rows = yourSteps({ slug: 'pp', trackerUrl: 'http://tracker.test:4180/', answers: { needsDatabase: true, needsVercel: true, domain: 'x.com' } });
  for (const r of rows) {
    assert.ok(HANDOFFS.includes(r.handoff), `${r.id} names one of his four hand-offs`);
    assert.match(r.title, /^([A-Z][A-Za-z']*|of|the|a|to|in|and)( |$)/, 'Title Case');
  }
  assert.equal(rows[0].link, 'http://tracker.test:4180/setup/pp/answers');
  // Every link is the exact page, never a front page.
  for (const r of rows.filter((x) => x.link)) assert.ok(new URL(r.link).pathname.length > 1, `${r.id}: ${r.link}`);
});

test('SP-714: a stop belongs to one row, and fills in the link and commands only the stop knows', () => {
  const rows = yourSteps({ slug: 'pp', trackerUrl: 'http://t', answers: { needsDatabase: true, needsVercel: true, domain: 'x.com' } });
  const at = (stop) => rows.findIndex((r) => stopIsFor(r, stop));
  assert.equal(rows[at({ step: 'merge', kind: 'merge', link: 'http://t/t/PP-1' })].id, 'merge');
  assert.equal(rows[at({ step: 'signins', kind: 'paste', link: null })].id, 'signins');
  assert.equal(rows[at({ step: 'hosting', kind: 'paste', link: 'https://github.com/apps/vercel' })].id, 'hosting-github');
  assert.equal(rows[waitingIndex(rows, { step: 'clone', kind: 'answers', link: null })].id, 'answers', 'an answers stop at a step with no answers row falls to the first row');
  assert.equal(at({ step: 'look', kind: 'failed' }), -1);
  const filled = withStopDetails(rows, { step: 'merge', kind: 'merge', link: 'http://t/t/PP-1', commands: [] });
  assert.equal(filled.find((r) => r.id === 'merge').link, 'http://t/t/PP-1');
  const dom = withStopDetails(rows, { step: 'domain', kind: 'domain', link: null, commands: ['x.com A 1.2.3.4'] });
  assert.deepEqual(dom.find((r) => r.id === 'domain-records').commands, ['x.com A 1.2.3.4']);
});

test('SP-714: every stop the wizard raises for him has exactly one row waiting', () => {
  const rows = yourSteps({ slug: 'pp', trackerUrl: 'http://t', answers: { needsDatabase: true, needsVercel: true, domain: 'x.com' } });
  const src = readFileSync(new URL('./onboard.mjs', import.meta.url), 'utf8');
  // Every stop( call's kind and the step it is raised at, read from the wizard's own source.
  const raised = new Set();
  let step = 'answers';
  for (const line of src.split('\n')) {
    const m = line.match(/^\s*step = '([a-z-]+)';/);
    if (m) step = m[1];
    const k = line.match(/\bstop\(.*\{ kind: '(answers|paste|merge|cost|domain)'/) ?? line.match(/const paste = \{ kind: '(paste)'/);
    if (k) raised.add(`${step}|${k[1]}`);
  }
  assert.ok(raised.size >= 8, `found the stops: ${[...raised]}`);
  const owned = new Set(rows.map((r) => `${r.step}|${r.stop}`));
  for (const key of raised) {
    const [st, kind] = key.split('|');
    // A cost stop is raised at the step it prices; every other stop at a step with no row falls to the answers row only if it is an answers stop.
    if (!owned.has(key) && kind !== 'answers') continue;
    const hits = rows.map((r, i) => i).filter((i) => i === waitingIndex(rows, { step: st, kind, link: null }));
    assert.equal(hits.length, 1, key);
  }
  // The stops that matched no row before: the keys rerun, the live site's settings, answers stops at a later step.
  const rowId = (stop) => rows[waitingIndex(rows, stop)]?.id;
  assert.equal(rowId({ step: 'database', kind: 'paste', link: null }), 'database-keys');
  assert.equal(rowId({ step: 'database', kind: 'paste', link: 'https://supabase.com/dashboard/account/tokens' }) !== 'database-keys', true);
  assert.equal(rowId({ step: 'hosting', kind: 'paste', link: 'https://vercel.com/t/site/settings/environment-variables' }), 'hosting-env');
  assert.equal(rowId({ step: 'database', kind: 'answers' }), 'database-answers');
  assert.equal(rowId({ step: 'hosting', kind: 'answers' }), 'hosting-answers');
  assert.equal(rowId({ step: 'settings', kind: 'answers' }), 'answers');
  assert.equal(rowId({ step: 'domain', kind: 'domain', link: null }), 'domain-records');
});

test('SP-714: the state file carries the list: the base rows at an answers stop, the merge row with its ticket link at the merge stop', async (t) => {
  const { w, homeOpts, reset, seedAnswers, statePath } = makeWorld(t);
  assert.equal(await noPromptRun(homeOpts), 3, out(w));
  let state = readState(statePath);
  assert.deepEqual(state.yourSteps.map((r) => r.id), ['answers', 'signins', 'merge']);
  seedAnswers();
  w.signinsMade = true; w.laneTokenMade = true; w.dopplerProject = true;
  w.mergeAfterPolls = Infinity;
  reset();
  assert.equal(await noPromptRun(homeOpts), 3, out(w));
  state = readState(statePath);
  assert.equal(state.yourSteps.find((r) => r.id === 'merge').link, 'http://mac-mini.local:4180/t/PP-1');
  assert.ok(!JSON.stringify(state.yourSteps).includes('SECRET-TOKEN'));
});

test('--no-prompt: a merge made before the run goes straight on, with no stop', async (t) => {
  const { w, homeOpts, seedAnswers, statePath } = makeWorld(t);
  seedAnswers();
  w.signinsMade = true; w.laneTokenMade = true;
  w.dopplerProject = true;
  assert.equal(await noPromptRun(homeOpts), 0, out(w));
  assert.equal(readState(statePath).finished, true);
});

test('--no-prompt: a failed step is a stop of kind failed, its FAILED text the why, exit 1; the rerun resumes', async (t) => {
  const { w, homeOpts, reset, seedAnswers, statePath } = makeWorld(t);
  seedAnswers();
  w.signinsMade = true; w.laneTokenMade = true;
  w.fail = 'copy';
  assert.equal(await noPromptRun(homeOpts), 1, out(w));
  const failed = /^FAILED: copy: (.*)$/m.exec(out(w));
  assert.ok(failed, out(w));
  let state = readState(statePath);
  assert.deepEqual(state.stop, { step: 'copy', kind: 'failed', why: failed[1], commands: [], link: null });
  assert.equal(outcomes(state).copy, 'failed');
  assert.equal(outcomes(state).lanes, 'pending');
  w.fail = null;
  reset();
  assert.equal(await noPromptRun(homeOpts), 0, out(w));
  state = readState(statePath);
  assert.equal(state.stop, null);
  assert.equal(state.finished, true);
});

test('--no-prompt: a state file that cannot be written fails the run, and no step after it runs', async (t) => {
  const { w, homeOpts, seedAnswers, statePath } = makeWorld(t);
  seedAnswers();
  const writeText = (p, text) => {
    if (p.startsWith(`${statePath}.`)) { const e = new Error('no space'); e.code = 'ENOSPC'; throw e; }
    writeFileSync(p, text);
  };
  assert.equal(await noPromptRun(homeOpts, { writeText }), 1, out(w));
  assert.match(out(w), /^FAILED: state: could not write the state file .*pressplay\.state\.json: ENOSPC/m);
  assert.ok(!w.calls.some((c) => c.startsWith('npm')), 'no step ran');
  assert.ok(!out(w).includes('Done:'));
});

test('--no-prompt: a state file that does not read back as written fails the run', async (t) => {
  const { w, homeOpts, seedAnswers, statePath } = makeWorld(t);
  seedAnswers();
  const readText = (p) => (p === statePath ? '{}' : (() => { try { return readFileSync(p, 'utf8'); } catch { return null; } })());
  assert.equal(await noPromptRun(homeOpts, { readText }), 1, out(w));
  assert.match(out(w), /^FAILED: state: .*did not read back as written/m);
});

test('in a Terminal, a state file that cannot be written is a warning and the run goes on as before', async (t) => {
  const { w, go, statePath } = makeWorld(t);
  const writeText = (p, text) => {
    if (p.startsWith(`${statePath}.`)) { const e = new Error('no space'); e.code = 'ENOSPC'; throw e; }
    writeFileSync(p, text);
  };
  assert.equal(await go({ writeText }), 0, out(w));
  assert.match(out(w), /\(could not write the state file .*ENOSPC; the setup page will not see this run\)/);
  assert.equal(w.printed.filter((l) => l.includes('could not write the state file')).length, 1, 'warned once, not on every step');
  assert.match(out(w), /Done: pressplay is set up/);
});

test('in a Terminal with no one to answer, the stops still say what is next in the state file', async (t) => {
  const { w, go, statePath } = makeWorld(t);
  w.runAnswer = null; // no one at the Terminal to answer Run these now?
  assert.equal(await go(), 3, out(w));
  const state = readState(statePath);
  assert.equal(state.stop.kind, 'paste');
  assert.equal(state.stop.commands.length, 4);
});

test('--no-prompt: an error that is not a step\'s own stop marks the running step failed in the state file, exit 1', async (t) => {
  const { w, homeOpts, seedAnswers, statePath, run: fakeRun } = makeWorld(t);
  seedAnswers();
  w.signinsMade = true; w.laneTokenMade = true;
  w.dopplerProject = true;
  const run = (cmd, args, o) => {
    if (args.some((a) => String(a).includes('onboard:copy'))) throw new Error('spawn npm EACCES');
    return fakeRun(cmd, args, o);
  };
  assert.equal(await noPromptRun(homeOpts, { run }), 1, out(w));
  assert.match(out(w), /^FAILED: copy: unexpected error — spawn npm EACCES$/m);
  const state = readState(statePath);
  assert.equal(outcomes(state).copy, 'failed');
  assert.equal(outcomes(state).lanes, 'pending');
  assert.deepEqual(state.stop, { step: 'copy', kind: 'failed', why: 'unexpected error — spawn npm EACCES', commands: [], link: null });
  assert.equal(state.finished, false);
  assert.ok(!state.steps.some((s) => s.outcome === 'running'), 'no step left running over a run that died');
});

test('an answers file the wizard cannot read: FAILED at answers in the state file, not "running"', async (t) => {
  const { w, homeOpts, answersFile, statePath } = makeWorld(t);
  const readText = (p) => {
    if (p === answersFile) { const e = new Error('EACCES: permission denied'); e.code = 'EACCES'; throw e; }
    try { return readFileSync(p, 'utf8'); } catch { return null; }
  };
  assert.equal(await noPromptRun(homeOpts, { readText }), 1, out(w));
  assert.match(out(w), /^FAILED: answers: unexpected error — EACCES: permission denied$/m);
  const state = readState(statePath);
  assert.equal(outcomes(state).answers, 'failed');
  assert.equal(state.stop.kind, 'failed');
});

test('a state file whose rename fails leaves no half-written file beside it', async (t) => {
  const { w, homeOpts, seedAnswers, statePath } = makeWorld(t);
  seedAnswers();
  const rename = (from, to) => {
    if (to === statePath) { const e = new Error('cross-device'); e.code = 'EXDEV'; throw e; }
    renameSync(from, to);
  };
  assert.equal(await noPromptRun(homeOpts, { rename }), 1, out(w));
  assert.match(out(w), /^FAILED: state: .*EXDEV/m);
  assert.deepEqual(readdirSync(dirname(statePath)).filter((f) => f.endsWith('.tmp')), []);
});

// --- start: the first commit of an empty repository (SP-154) ---------------

test('an empty repository: start pushes one first commit to main, read back, between the look and the clone; a fresh clone of it installs and passes verify', async (t) => {
  const { w, go, realGit, logFile } = makeWorld(t);
  w.makeEmptyRepo();
  assert.equal(await go(), 0, out(w));
  assert.match(out(w), /^start\s+mentor24-maker\/pressplay is empty; making its first commit on main/m);
  assert.match(out(w), /^start\s+mentor24-maker\/pressplay's first commit [0-9a-f]{7} pushed to main, read back: not empty, default branch main/m);
  assert.match(readFileSync(logFile, 'utf8'), /\| start \| done \|/);
  const push = w.calls.findIndex((c) => c.startsWith('git push'));
  assert.ok(push > w.calls.findIndex((c) => c.includes('onboard:look')), 'after the look');
  assert.ok(push < w.calls.findIndex((c) => c.startsWith('git clone')), 'before the clone');
  assert.ok(!w.calls[push].includes('--force') && !w.calls[push].includes(' -f '), 'never a forced push');
  assert.equal(w.pushedTo, 'https://github.com/mentor24-maker/pressplay.git', 'over the home origin\'s kind of address, its token left out');
  assert.ok(!out(w).includes('SECRET-TOKEN') && !readFileSync(logFile, 'utf8').includes('SECRET-TOKEN'));
  // Read back after the push: GitHub's view of the repository and of main.
  const after = w.calls.slice(push + 1);
  assert.ok(after.includes('gh repo view mentor24-maker/pressplay --json isEmpty,defaultBranchRef'));
  assert.ok(after.includes('gh api repos/mentor24-maker/pressplay/commits/main'));
  // Exactly one commit on main, holding the starter and nothing else.
  assert.equal(realGit(['rev-list', '--count', 'main'], w.bare).out, '1');
  assert.deepEqual(realGit(['ls-tree', '-r', '--name-only', 'main'], w.bare).out.split('\n').sort(),
    ['.gitignore', '.nvmrc', 'README.md', 'package-lock.json', 'package.json', 'test/smoke.test.mjs']);
  const pkg = JSON.parse(realGit(['show', 'main:package.json'], w.bare).out);
  assert.equal(pkg.name, 'pressplay');
  assert.equal(pkg.engines.node, '>=22', 'this Mac\'s major Node, as the answers name none');
  assert.equal(realGit(['show', 'main:.nvmrc'], w.bare).out, '22');
  assert.match(realGit(['show', 'main:README.md'], w.bare).out, /^# PressPlay\n[\s\S]*mentor24-maker\/pressplay/);
  assert.match(realGit(['show', 'main:.gitignore'], w.bare).out, /^node_modules\/$[\s\S]*^\.env$[\s\S]*^\.env\.\*$/m);
  // The scratch folder is gone once it is pushed.
  assert.ok(!existsSync(join(w.homeConfig.logDir, 'onboard', 'pressplay-start')));

  // What CI and the look will do with it: a fresh clone, npm ci, npm run verify.
  const fresh = join(w.dir, 'fresh');
  assert.equal(realGit(['clone', '--quiet', '--branch', 'main', w.bare, fresh], w.dir).code, 0);
  const npm = (...args) => spawnSync('npm', args, { cwd: fresh, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, CI: 'true' } });
  for (const args of [['ci', '--no-audit', '--no-fund', '--offline'], ['run', 'verify']]) {
    const r = npm(...args);
    assert.equal(r.status, 0, `npm ${args.join(' ')}:\n${r.stdout}\n${r.stderr}`);
  }
  assert.match(npm('run', 'verify').stdout, /# pass 1/);
  rmSync(join(fresh, 'node_modules'), { recursive: true, force: true });
  const install = npm('install', '--no-audit', '--no-fund', '--offline');
  assert.equal(install.status, 0, install.stderr);
});

test('start takes the Node version from the answers when they name one', async (t) => {
  const { w, go, realGit, seedAnswers, answersFile } = makeWorld(t);
  w.makeEmptyRepo();
  seedAnswers();
  writeFileSync(answersFile, JSON.stringify({ ...JSON.parse(readFileSync(answersFile, 'utf8')), nodeVersion: '>=22.12' }));
  assert.equal(await go(), 0, out(w));
  assert.equal(JSON.parse(realGit(['show', 'main:package.json'], w.bare).out).engines.node, '>=22.12');
  assert.equal(realGit(['show', 'main:.nvmrc'], w.bare).out, '22');
});

test('a repository with any commit: start is skipped and nothing is written to it', async (t) => {
  const { w, go, startDir } = makeWorld(t);
  assert.equal(await go(), 0, out(w));
  assert.match(out(w), /^start\s+already done \(mentor24-maker\/pressplay already has a main branch \(main\)/m);
  assert.ok(!w.calls.some((c) => c.startsWith('git push') || c.startsWith('git init') || c.startsWith('git commit')), 'no commit made, nothing pushed');
  assert.ok(!existsSync(startDir));
});

test('a push GitHub refuses: FAILED at start saying so, nothing after it runs; the rerun makes the commit again and goes on', async (t) => {
  const { w, go, reset, realGit } = makeWorld(t);
  w.makeEmptyRepo();
  w.pushFails = true;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: start: git push to mentor24-maker\/pressplay in .* failed: .*\[rejected\]/m);
  assert.ok(!w.calls.some((c) => c.startsWith('git clone')), 'clone did not run');
  assert.ok(!out(w).includes('Done:'));
  w.pushFails = false;
  reset();
  assert.equal(await go(), 0, out(w));
  assert.match(out(w), /^start\s+mentor24-maker\/pressplay's first commit/m);
  assert.equal(realGit(['rev-list', '--count', 'main'], w.bare).out, '1');
});

for (const [what, readBack, seen] of [
  ['still empty', { isEmpty: true, defaultBranchRef: null }, /GitHub reads mentor24-maker\/pressplay back as still empty, not main/],
  ['on another default branch', { isEmpty: false, defaultBranchRef: { name: 'master' } }, /GitHub reads mentor24-maker\/pressplay back as on default branch master, not main/],
]) {
  test(`a push GitHub reads back ${what}: FAILED at start, nothing after it runs; the rerun finds history and skips start`, async (t) => {
    const { w, go, reset } = makeWorld(t);
    w.makeEmptyRepo();
    w.readBack = readBack;
    assert.equal(await go(), 1, out(w));
    assert.match(out(w), new RegExp(`^FAILED: start: pushed, but ${seen.source}`, 'm'));
    assert.ok(!w.calls.some((c) => c.startsWith('git clone')), 'clone did not run');
    // GitHub catches up; the rerun does not push again.
    w.readBack = null;
    reset();
    assert.equal(await go(), 0, out(w));
    assert.match(out(w), /^start\s+already done \(mentor24-maker\/pressplay already has a main branch \(main\)/m);
    assert.ok(!w.calls.some((c) => c.startsWith('git push')));
  });
}

test('repo: no repository of that name on GitHub: it is made with the answered visibility, read back, and the start step goes on', async (t) => {
  const { w, go } = makeWorld(t);
  w.repoExists = false;
  w.makeEmptyRepo();
  w.repoExists = false;
  assert.equal(await go(), 0, out(w));
  assert.deepEqual(w.created, ['mentor24-maker/pressplay --private']);
  assert.match(out(w), /^repo\s+mentor24-maker\/pressplay made, read back: empty and private/m);
  const made = w.calls.findIndex((c) => c.startsWith('gh repo create'));
  assert.ok(made > w.calls.findIndex((c) => c.includes('onboard:look')), 'after the look');
  assert.ok(made < w.calls.findIndex((c) => c.startsWith('git push')), 'before the first commit');
});

test('repo: a repository that is already there is never written to', async (t) => {
  const { w, go } = makeWorld(t);
  assert.equal(await go(), 0, out(w));
  assert.match(out(w), /^repo\s+already done \(mentor24-maker\/pressplay is there\)/m);
  assert.deepEqual(w.created, []);
});

test('repo: a refused gh repo create is FAILED at repo with the rerun command, and nothing after it runs', async (t) => {
  const { w, go, startDir } = makeWorld(t);
  w.makeEmptyRepo();
  w.repoExists = false;
  w.createRefused = true;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: repo: gh repo create mentor24-maker\/pressplay --private was refused: GraphQL: mentor24-maker cannot create/m);
  assert.match(out(w), /npm run onboard -- --project pressplay/);
  assert.ok(!w.calls.some((c) => c.startsWith('git push') || c.startsWith('git clone')));
  assert.ok(!existsSync(startDir));
});

test('repo: a read-back that does not show the repository as made is FAILED at repo', async (t) => {
  for (const [why, back, said] of [
    ['another name', { nameWithOwner: 'mentor24-maker/other', visibility: 'PRIVATE' }, /back mentor24-maker\/other, not mentor24-maker\/pressplay/],
    ['another visibility', { nameWithOwner: 'mentor24-maker/pressplay', visibility: 'PUBLIC' }, /back as public, not private/],
  ]) {
    const { w, go } = makeWorld(t);
    w.makeEmptyRepo();
    w.repoExists = false;
    w.repoReadBack = back;
    assert.equal(await go(), 1, `${why}: ${out(w)}`);
    assert.match(out(w), new RegExp(`^FAILED: repo: made it, but .*${said.source}`, 'm'), why);
    assert.ok(!w.calls.some((c) => c.startsWith('git push')), why);
  }
});

test('repo: a GitHub that cannot be asked whether the repository is there is FAILED at repo, nothing made', async (t) => {
  const { w, go } = makeWorld(t);
  w.repoViewFails = true;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: repo: gh repo view mentor24-maker\/pressplay failed: HTTP 502/m);
  assert.deepEqual(w.created, []);
});

test('GitHub cannot be asked whether the repository is empty: FAILED at start, nothing written, clone not run', async (t) => {
  const { w, go, startDir } = makeWorld(t);
  w.makeEmptyRepo();
  w.viewFails = true;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: start: gh repo view mentor24-maker\/pressplay failed: HTTP 502/m);
  assert.ok(!w.calls.some((c) => c.startsWith('git push') || c.startsWith('git clone')));
  assert.ok(!existsSync(startDir));
});

// --- SP-159: a project already running a loop on ClickUp ------------------

const WC_STATUS = (loaded, logDir, lock = null) => ['loop-build', 'loop-review', 'merge-on-comment'].map((l) => [
  `── ${l}`,
  'schedule: INSTALLED at /Users/d/Library/LaunchAgents/com.pressplay.' + l + '.plist — every 15 minutes',
  loaded ? `loaded:   yes — 2168${l.length} 0 com.pressplay.${l}` : 'loaded:   no',
  '          (columns: PID, last exit code, label. A PID here means the runner is alive right now.)',
  lock ?? (loaded ? `lock:     held by live pid 2168${l.length} — a runner is working` : 'lock:     none'),
  `log:      ${join(logDir, `pressplay-${l}.log`)} (last modified 2026-11-08 23:26)`,
].join('\n')).join('\n');

const CLICKUP_ANSWERS = {
  'Does this project already run a loop on ClickUp': '901422159126',
  'Your own ClickUp user id': '48012725',
  'The old loop\'s ClickUp machine user id': '48099999',
  'Other ClickUp lists to keep': '901400000001',
};

/**
 * The fake world with the project's old loop in its checkout: its own
 * installer, its lanes loaded, and the tracker scripts as doubles. `c.code`
 * sets what a tracker script ends with ({ 'import.mjs --dry-run': 3 }).
 */
function clickupWorld(t) {
  const world = makeWorld(t);
  const { w, checkout, makeCheckout, run } = world;
  makeCheckout();
  mkdirSync(join(checkout, 'scripts'), { recursive: true });
  const installer = join(checkout, 'scripts', 'install_loop_runner.sh');
  writeFileSync(installer, '#!/bin/bash\n# the old loop\'s installer\n');
  const logDir = join(w.dir, 'logs');
  mkdirSync(logDir, { recursive: true });
  const c = { oldLoaded: true, code: {}, uninstallLeaves: false, switchOut: 'switch-check: every check passed. Safe to switch.', calls: [] };
  const fakeRun = (cmd, args, o = {}) => {
    // SP-252: the setup branch's own verify, before the stop. c.code['check-only'] sets its exit.
    if (cmd === 'npm' && args.includes('onboard:copy') && args.includes('--check-only')) {
      w.calls.push([cmd, ...args].join(' '));
      return { code: c.code['check-only'] ?? 0, out: '', err: '' };
    }
    if (cmd === 'bash' && args[0] === installer && !w.lanesLoaded) {
      const line = [cmd, ...args].join(' ');
      w.calls.push(line);
      if (args[1] === '--uninstall') { if (!c.uninstallLeaves) c.oldLoaded = false; return { code: c.code.uninstall ?? 0, out: '', err: '' }; }
      // c.edit: rewrite the --status text (one lane's own wording).
      const status = (c.edit ?? ((x) => x))(WC_STATUS(c.oldLoaded, logDir, c.lock));
      // c.noLogFor: a lane whose --status names no log.
      return { code: 0, out: c.noLogFor ? status.replace(new RegExp(`^log: .*pressplay-${c.noLogFor}\\.log.*$\\n?`, 'm'), '') : status, err: '' };
    }
    if (cmd === 'node' && args[0].endsWith('/scripts/with_doppler.mjs')) {
      const script = args[3].split('/').pop();
      const key = [script, ...args.slice(4)].join(' ');
      w.calls.push(`tracker ${key}`);
      c.calls.push({ key, cwd: o.cwd, env: o.env, show: o.show });
      // c.duringDryRun: what happens in the world while the snapshot's dry run reads ClickUp.
      if (key.startsWith('clickupSnapshot.mjs --dry-run')) c.duringDryRun?.();
      const code = c.code[key] ?? c.code[script] ?? 0;
      return { code, out: script === 'switchCheck.mjs' ? c.switchOut : '', err: '' };
    }
    return run(cmd, args, o);
  };
  const ask = async (q) => {
    if (q.startsWith('Run these now')) { w.runAsked += 1; return w.runAnswer; }
    w.asked.push(q);
    const key = [...Object.keys(DANE_ANSWERS), ...Object.keys(CLICKUP_ANSWERS)].find((k) => q.startsWith(k));
    return key ? (DANE_ANSWERS[key] ?? CLICKUP_ANSWERS[key]) : '';
  };
  const go = (over) => world.go({ run: fakeRun, ask, ...over });
  const homeOpts = (more, over) => world.homeOpts(more, { run: fakeRun, ask, ...over });
  return { ...world, c, go, homeOpts, installer, logDir };
}

const callIndex = (w, text) => w.calls.findIndex((x) => x.includes(text));
const checkOnly = (x) => x.includes('onboard:copy') && x.includes('--check-only');
const realCopy = (x) => x.includes('onboard:copy') && !x.includes('--check-only');

test('fromClickup: the installer\'s own --status gives each lane, its label and its log', () => {
  const jobs = readInstallerStatus(WC_STATUS(true, '/l'));
  assert.deepEqual(jobs.map((j) => [j.name, j.loaded, j.label, j.log]), [
    ['loop-build', true, 'com.pressplay.loop-build', '/l/pressplay-loop-build.log'],
    ['loop-review', true, 'com.pressplay.loop-review', '/l/pressplay-loop-review.log'],
    ['merge-on-comment', true, 'com.pressplay.merge-on-comment', '/l/pressplay-merge-on-comment.log'],
  ]);
  assert.ok(readInstallerStatus(WC_STATUS(false, '/l')).every((j) => !j.loaded && j.label === null));
  // Spirality's own wording, where a lane between passes shows no PID.
  const relay = readInstallerStatus('── relay\nloaded:   yes — -\t0\tcom.spirality.relay\nlog:      /x/relay.log (last modified 2026-11-08 23:27)');
  assert.deepEqual([relay[0].label, relay[0].log], ['com.spirality.relay', '/x/relay.log']);
  assert.deepEqual(readInstallerStatus(''), []);
  // A log path with a space in it, and a log not written yet.
  const spaced = readInstallerStatus('── loop-build\nloaded:   yes — 1 0 com.x.loop-build\nlog:      /Users/d/loop logs/x-loop-build.log (last modified 2026-11-08 23:27)\n── loop-review\nloaded:   yes — 2 0 com.x.loop-review\nlog:      /Users/d/loop logs/x-loop-review.log (nothing written yet)');
  assert.deepEqual(spaced.map((j) => j.log), ['/Users/d/loop logs/x-loop-build.log', '/Users/d/loop logs/x-loop-review.log']);
  // The lock line, in every installer's words; none at all leaves it unknown.
  assert.deepEqual(jobs.map((j) => j.lock), ['held', 'held', 'held']);
  assert.deepEqual(readInstallerStatus(WC_STATUS(false, '/l')).map((j) => j.lock), ['none', 'none', 'none']);
  assert.equal(readInstallerStatus(WC_STATUS(true, '/l', 'lock:     STALE (pid 7 is gone) — the next start clears it; if nothing starts, that is the fault to chase'))[0].lock, 'stale');
  assert.equal(spaced[0].lock, null);
});

test('fromClickup: a START with no END after it is a pass in flight', () => {
  const ended = '===== 2026-11-08 23:26:17 START /loop-build (time limit 7200s) =====\nwork\n===== 2026-11-08 23:26:32 END /loop-build (exit 0) =====\n';
  assert.deepEqual(passInFlight(ended), { running: false, started: '2026-11-08 23:26:17' });
  assert.deepEqual(passInFlight(`${ended}===== 2026-11-08 23:40:00 START /loop-build =====\nworking\n`), { running: true, started: '2026-11-08 23:40:00' });
  assert.equal(passInFlight('no passes here'), null);
  assert.equal(passInFlight(null), null);
  // A runner killed mid-pass leaves a START with no END: its lock says it is gone.
  const killed = `${ended}===== 2026-11-08 23:40:00 START /loop-build =====\nworking\n`;
  assert.equal(passInFlight(killed, { lock: 'stale' }).running, false);
  assert.equal(passInFlight(killed, { lock: 'stale', pid: 4242 }).running, false);
  assert.equal(passInFlight(killed, { lock: 'none', pid: 'none' }).running, false, 'no lock and no launchd process: the runner is gone');
  assert.equal(passInFlight(killed, { lock: 'none', pid: 21690 }).running, true, 'no lock but a live launchd process: a lockless job mid-pass');
  assert.equal(passInFlight(killed, { lock: 'none' }).running, true, 'no lock and launchd not known: the log\'s word stands');
  assert.equal(passInFlight(killed, { lock: 'held', pid: 'none' }).running, true);
  assert.equal(passInFlight(killed, {}).running, true, 'no lock line: the log\'s word stands');
  assert.equal(passInFlight(killed).running, true);
});

// WaveCenter's own --status for its lockless merge job, mid-merge and between
// passes (the wording of 2026-11-09): its lock always says none.
const WC_MERGE = (pid) => [
  '── merge-on-comment',
  'schedule: INSTALLED at /Users/d/Library/LaunchAgents/com.wavecenter.merge-on-comment.plist — every 10 minutes',
  `loaded:   yes — ${pid}\t0\tcom.wavecenter.merge-on-comment`,
  '          (columns: PID, last exit code, label. A PID here means the runner is alive right now.)',
  'lock:     none',
  'log:      /Users/d/loop-logs/wavecenter-merge-on-comment.log (last modified 2026-11-09 08:44)',
  'last pass: 2026-11-09 08:43:31 START /merge-on-comment',
].join('\n');

test('fromClickup: a lockless job (lock none) is in flight while launchd shows its process, idle when it shows none', () => {
  const mid = readInstallerStatus(WC_MERGE('31337'))[0];
  assert.deepEqual([mid.lock, mid.pid, mid.label], ['none', 31337, 'com.wavecenter.merge-on-comment']);
  const between = readInstallerStatus(WC_MERGE('-'))[0];
  assert.deepEqual([between.lock, between.pid], ['none', 'none']);
  const log = '===== 2026-11-09 08:43:31 START /merge-on-comment =====\nmerging PR #412\n';
  assert.equal(passInFlight(log, mid).running, true, 'mid-merge: never taken for idle');
  assert.equal(passInFlight(log, between).running, false, 'launchd has no process: that START was cut off');
  assert.equal(readInstallerStatus('── x\nloaded:   yes').at(0).pid, null, 'no columns: not known');
});

test('fromClickup: the ClickUp steps go before copy; only a checkout with its own installer and no settings file is an old loop', (t) => {
  assert.deepEqual(withClickupSteps(STEPS), ['answers', 'look', 'repo', 'start', 'clone', 'settings', 'signins', 'database', 'hosting', 'domain', 'bus', 'setup-check', 'stop', 'snapshot', 'import', 'switch-check', 'copy', 'lanes', 'merge', 'protect', 'checkout']);
  assert.deepEqual(CLICKUP_RUN_STEPS, withClickupSteps(STEPS));
  const have = new Set(['/p/scripts/install_loop_runner.sh']);
  assert.equal(runsOldLoop('/p', (p) => have.has(p)), true);
  have.add('/p/spirality.project.json');
  assert.equal(runsOldLoop('/p', (p) => have.has(p)), false, 'already on Spirality');
  assert.equal(runsOldLoop('/q', (p) => have.has(p)), false, 'no checkout, or no installer');
  assert.deepEqual(snapshotArgs({ clickupExtraLists: ['7', '8'] }, { dryRun: true }), ['--dry-run', '--list', '7', '--list', '8']);
  assert.deepEqual(snapshotArgs({ clickupExtraLists: [] }, { dryRun: false }), []);
  assert.equal(safeToSwitch({ code: 0, out: 'x\nswitch-check: every check passed. Safe to switch.' }), true);
  assert.equal(safeToSwitch({ code: 0, out: 'switch-check: NOT SAFE TO SWITCH yet' }), false);
  assert.equal(safeToSwitch({ code: 1, out: 'Safe to switch.' }), false);
});

test('a project already on ClickUp: one more question, then setup-check, stop, snapshot, import and switch-check before the copy, and the copy replaces the old one', async (t) => {
  const { w, c, go, answersFile, logFile, statePath, installer } = clickupWorld(t);
  const code = await go();
  // The run as Dane sees it, for the pull request.
  if (process.env.SHOW_WIZARD_RUN) console.log(out(w));
  assert.equal(code, 0, out(w));
  assert.equal(w.asked.length, DANE_FIELDS.length + 4, 'his answers, then the four ClickUp ones');
  const answers = JSON.parse(readFileSync(answersFile, 'utf8'));
  assert.equal(answers.clickupListId, '901422159126');
  assert.equal(answers.clickupOperatorId, '48012725');
  assert.equal(answers.clickupMachineUserId, '48099999');
  assert.deepEqual(answers.clickupExtraLists, ['901400000001']);
  // The order the runbook needs, all before the copy's pull request exists.
  const order = [
    w.calls.findIndex(checkOnly),
    ...[`${installer} --status`, 'tracker clickupSnapshot.mjs --dry-run --list 901400000001', `${installer} --uninstall`,
      'tracker clickupSnapshot.mjs --list 901400000001',
      'tracker import.mjs --db', 'tracker switchCheck.mjs'].map((x) => callIndex(w, x)),
    w.calls.findIndex(realCopy), callIndex(w, 'onboard:lanes'),
  ];
  assert.ok(order.every((i) => i >= 0), `every step ran: ${order}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in order');
  const db = join(w.homeConfig.trackerDataDir, 'tracker.db');
  assert.equal(w.calls.filter((x) => x.startsWith('tracker clickupSnapshot.mjs --dry-run')).length, 1, 'the snapshot\'s dry run once, before the stop');
  const imports = w.calls.filter((x) => x.startsWith('tracker import.mjs'));
  assert.deepEqual(imports, [`tracker import.mjs --db ${db} --dry-run`, `tracker import.mjs --db ${db}`], 'a dry run, then the real one');
  assert.match(w.calls.find(realCopy), /--allow-replace/);
  assert.match(w.calls.find(checkOnly), /--answers \S+ --config \S+ --allow-replace --check-only$/);
  assert.match(out(w), /^setup-check pressplay's own verify passes on spirality-setup, before anything is stopped$/m);
  // The tracker scripts read the switch settings file, in its own folder.
  const switchFolder = join(w.homeConfig.logDir, 'onboard', 'pressplay-switch');
  assert.ok(c.calls.every((x) => x.cwd === switchFolder));
  const sw = JSON.parse(readFileSync(join(switchFolder, 'spirality.project.json'), 'utf8'));
  assert.equal(sw.loopQueueListId, '901422159126');
  assert.equal(sw.operatorUserId, '48012725');
  assert.equal(sw.machineUserId, '48099999', 'the old loop\'s ClickUp seat, which the importer files its comments under');
  assert.equal(sw.trackerDataDir, w.homeConfig.trackerDataDir);
  assert.equal(sw.projectSlug, 'pressplay');
  assert.equal(c.calls.find((x) => x.key.startsWith('switchCheck')).env.TRACKER_DB, db);
  assert.match(out(w), /^stop\s+stopped com\.pressplay\.loop-build, com\.pressplay\.loop-review, com\.pressplay\.merge-on-comment/m);
  assert.match(out(w), /^switch-check tracker:switch-check: Safe to switch\./m);
  const log = readFileSync(logFile, 'utf8');
  for (const step of ['setup-check', 'stop', 'snapshot', 'import', 'switch-check']) assert.match(log, new RegExp(`\\| ${step} \\| done \\|`), step);
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.deepEqual(state.steps.map((s) => s.step), CLICKUP_RUN_STEPS);
  assert.equal(state.finished, true);
});

test('a project on ClickUp, rerun once done: every step already done, nothing stopped, saved or imported again', async (t) => {
  const { w, go, reset } = clickupWorld(t);
  assert.equal(await go(), 0, out(w));
  reset();
  assert.equal(await go(), 0, out(w));
  assert.equal(w.asked.length, 0);
  for (const step of CLICKUP_RUN_STEPS) assert.match(out(w), new RegExp(`^${step}\\s+already done`, 'm'), step);
  assert.ok(!w.calls.some((x) => x.startsWith('tracker ') || x.includes('--uninstall') || checkOnly(x)));
});

// A failure at each ClickUp step, then a rerun that resumes there.
const CLICKUP_FAILS = {
  'setup-check': (c) => { c.code['check-only'] = 1; },
  stop: (c) => { c.code.uninstall = 1; },
  snapshot: (c) => { c.code['clickupSnapshot.mjs --list 901400000001'] = 3; },
  import: (c) => { c.code['import.mjs'] = 1; },
  'switch-check': (c) => { c.switchOut = 'queues match: NOT OK\nswitch-check: NOT SAFE TO SWITCH yet (see NOT OK above).'; c.code['switchCheck.mjs'] = 1; },
};
const CLICKUP_LATER = { stop: '--uninstall', snapshot: 'tracker clickupSnapshot.mjs --list', // the real one; its dry run goes before the stop
  import: 'tracker import.mjs', 'switch-check': 'tracker switchCheck.mjs', copy: realCopy, lanes: 'onboard:lanes' };
for (const failing of Object.keys(CLICKUP_FAILS)) {
  test(`a project on ClickUp, failure at ${failing}: FAILED, nothing after it runs, and the rerun resumes there`, async (t) => {
    const { w, c, go, reset } = clickupWorld(t);
    CLICKUP_FAILS[failing](c);
    assert.equal(await go(), 1, out(w));
    assert.match(out(w), new RegExp(`^FAILED: ${failing}: `, 'm'));
    assert.match(out(w), /^ {2}npm run onboard -- --project pressplay$/m);
    for (const step of CLICKUP_RUN_STEPS.slice(CLICKUP_RUN_STEPS.indexOf(failing) + 1)) {
      const later = CLICKUP_LATER[step];
      if (later) assert.ok(!w.calls.some(typeof later === 'function' ? later : (x) => x.includes(later)), `${step} did not run`);
    }
    assert.ok(!out(w).includes('Done:'));
    c.code = {};
    c.switchOut = 'switch-check: every check passed. Safe to switch.';
    reset();
    assert.equal(await go(), 0, out(w));
    assert.equal(w.asked.length, 0, 'nothing asked twice');
    // The import, once done, still runs again until switch-check has said
    // Safe to switch (its NOT OK lines mean "import again").
    const again = failing === 'switch-check' ? ['import', failing] : [failing];
    for (const step of CLICKUP_RUN_STEPS.slice(0, CLICKUP_RUN_STEPS.indexOf(failing))) {
      if (!again.includes(step)) assert.match(out(w), new RegExp(`^${step}\\s+already done`, 'm'), step);
    }
    for (const step of again) assert.ok(!new RegExp(`^${step}\\s+already done`, 'm').test(out(w)), `${step} runs again`);
  });
}

test('a project on ClickUp, switch-check says NOT YET IMPORTED once: the rerun imports again, then it is Safe to switch', async (t) => {
  const { w, c, go, reset, logFile } = clickupWorld(t);
  c.switchOut = 'NOT YET IMPORTED: 901422159126 abc123 changed after the import. Run the real import again.\nswitch-check: NOT SAFE TO SWITCH yet (see NOT OK above).';
  c.code['switchCheck.mjs'] = 1;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: switch-check: /m);
  assert.match(readFileSync(logFile, 'utf8'), /\| import \| done \|/, 'the import was logged done');
  c.code = {};
  c.switchOut = 'switch-check: every check passed. Safe to switch.';
  reset();
  assert.equal(await go(), 0, out(w));
  assert.match(out(w), /^import\s+imported before, but switch-check has not said Safe to switch yet, so the import runs again/m);
  const db = join(w.homeConfig.trackerDataDir, 'tracker.db');
  const order = [`tracker import.mjs --db ${db} --dry-run`, `tracker import.mjs --db ${db}`, 'tracker switchCheck.mjs', 'onboard:copy'].map((x) => w.calls.indexOf(w.calls.find((y) => y === x || (x.endsWith('.mjs') || x.startsWith('onboard')) && y.includes(x))));
  assert.ok(order.every((i) => i >= 0), `each ran on the rerun: ${order}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'import, then switch-check, then the copy');
  assert.match(out(w), /^snapshot\s+already done/m, 'the snapshot is not taken again');
  // Once Safe to switch, a third run skips the import too.
  reset();
  assert.equal(await go(), 0, out(w));
  assert.match(out(w), /^import\s+already done/m);
  assert.ok(!w.calls.some((x) => x.startsWith('tracker ')));
});

test('a project on ClickUp whose verify fails on the setup branch: FAILED at setup-check, nothing stopped, saved or pushed, the old lanes keep running (SP-252)', async (t) => {
  const { w, c, go, statePath } = clickupWorld(t);
  c.code['check-only'] = 1;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: setup-check: onboard:copy --check-only exit 1 .*old lanes were left running\. Nothing was stopped$/m);
  assert.equal(c.oldLoaded, true, 'the old lanes are still loaded');
  assert.ok(!w.calls.some((x) => x.includes('--uninstall') || x.startsWith('tracker ') || realCopy(x)), 'nothing stopped, saved, imported or pushed');
  const state = readState(statePath);
  assert.equal(outcomes(state)['setup-check'], 'failed');
  assert.equal(outcomes(state).stop, 'pending');
});

test('a project on ClickUp whose snapshot dry run fails: FAILED at stop before anything is stopped, the old lanes keep running', async (t) => {
  const { w, c, go } = clickupWorld(t);
  c.code['clickupSnapshot.mjs --dry-run --list 901400000001'] = 1;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: stop: the snapshot's dry run ended with exit 1 .*so the old lanes were left running/m);
  assert.ok(!w.calls.some((x) => x.includes('--uninstall')), 'nothing was stopped');
  assert.equal(c.oldLoaded, true);
});

test('a project on ClickUp with a pass in flight: FAILED at stop, nothing is stopped', async (t) => {
  const { w, go, logDir } = clickupWorld(t);
  writeFileSync(join(logDir, 'pressplay-loop-review.log'), '===== 2026-11-08 23:40:00 START /loop-review =====\nworking\n');
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: stop: a loop-review pass is in flight \(started 2026-11-08 23:40:00/m);
  assert.ok(!w.calls.some((x) => x.includes('--uninstall')), 'nothing was stopped');
  assert.deepEqual(w.calls.filter((x) => x.startsWith('tracker ')).map((x) => x.split(' --list')[0]), ['tracker clickupSnapshot.mjs --dry-run'], 'only the read-only dry run, before the check');
});

test('a pass that starts during the snapshot\'s dry run: FAILED at stop, nothing is stopped', async (t) => {
  const { w, c, go, logDir } = clickupWorld(t);
  // Idle when the step begins; a loop-build pass starts while the dry run reads ClickUp.
  writeFileSync(join(logDir, 'pressplay-loop-build.log'), '===== 2026-11-08 23:26:17 START /loop-build =====\n===== 2026-11-08 23:26:32 END /loop-build (exit 0) =====\n');
  c.duringDryRun = () => appendFileSync(join(logDir, 'pressplay-loop-build.log'), '===== 2026-11-08 23:41:00 START /loop-build =====\nworking\n');
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: stop: a loop-build pass is in flight \(started 2026-11-08 23:41:00/m);
  assert.ok(!w.calls.some((x) => x.includes('--uninstall')), 'nothing was stopped');
  assert.equal(c.oldLoaded, true);
  const dry = w.calls.findIndex((x) => x.startsWith('tracker clickupSnapshot.mjs --dry-run'));
  assert.ok(w.calls.slice(dry + 1).some((x) => x.endsWith('--status')), 'the lanes are read again after the dry run');
});

test('a START with no END but the lane\'s lock is STALE: the runner is gone, so the lanes are stopped', async (t) => {
  const { w, c, go, logDir } = clickupWorld(t);
  writeFileSync(join(logDir, 'pressplay-loop-review.log'), '===== 2026-11-08 23:40:00 START /loop-review =====\nkilled mid-way\n');
  c.lock = 'lock:     STALE (pid 4242 is gone) — the next start clears it';
  assert.equal(await go(), 0, out(w));
  assert.ok(w.calls.some((x) => x.includes('--uninstall')));
  assert.match(out(w), /^stop\s+.*no pass is in flight; stopping com\.pressplay\.loop-build/m);
});

test('a lockless job mid-pass (lock none, launchd shows its process): FAILED at stop, nothing is stopped', async (t) => {
  const { w, c, go, logDir } = clickupWorld(t);
  // merge-on-comment takes no lock, so its lock says none even mid-merge.
  c.edit = (x) => x.replace(/(── merge-on-comment[\s\S]*?)lock: .*/, '$1lock:     none');
  writeFileSync(join(logDir, 'pressplay-merge-on-comment.log'), '===== 2026-11-09 08:43:31 START /merge-on-comment =====\nmerging\n');
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: stop: a merge-on-comment pass is in flight \(started 2026-11-09 08:43:31/m);
  assert.ok(!w.calls.some((x) => x.includes('--uninstall')), 'nothing was stopped');
  assert.equal(c.oldLoaded, true);
});

test('a START with no END, no lock and no launchd process: the runner is gone, so the lanes are stopped', async (t) => {
  const { w, c, go, logDir } = clickupWorld(t);
  c.edit = (x) => x.replace(/(── merge-on-comment[\s\S]*?loaded:   yes — )\d+/, '$1-').replace(/(── merge-on-comment[\s\S]*?)lock: .*/, '$1lock:     none');
  writeFileSync(join(logDir, 'pressplay-merge-on-comment.log'), '===== 2026-11-09 08:43:31 START /merge-on-comment =====\nkilled mid-way\n');
  assert.equal(await go(), 0, out(w));
  assert.ok(w.calls.some((x) => x.includes('--uninstall')));
  assert.match(out(w), /^stop\s+.*no pass is in flight; stopping .*com\.pressplay\.merge-on-comment/m);
});

test('a loaded lane whose --status names no log: FAILED at stop, it cannot be checked, nothing is stopped', async (t) => {
  const { w, c, go } = clickupWorld(t);
  c.noLogFor = 'loop-review';
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: stop: loop-review is loaded, but .* --status names no log for it, so whether a pass is in flight cannot be checked\. Nothing was stopped/m);
  assert.ok(!/no pass is in flight/.test(out(w)));
  assert.ok(!w.calls.some((x) => x.includes('--uninstall')), 'nothing was stopped');
});

test('uninstall that leaves a lane loaded: FAILED at stop, naming it', async (t) => {
  const { w, c, go } = clickupWorld(t);
  c.uninstallLeaves = true;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: stop: after .* --uninstall these are still loaded: com\.pressplay\.loop-build/m);
});

test('an old loop that is not on ClickUp: "no" is kept, asked once, and the run is a new project\'s', async (t) => {
  const { w, go, reset, answersFile, statePath } = clickupWorld(t);
  const no = async (q) => { w.asked.push(q); if (q.startsWith('Run these now')) return 'y'; if (q.startsWith('Does this project')) return ''; const k = Object.keys(DANE_ANSWERS).find((x) => q.startsWith(x)); return k ? DANE_ANSWERS[k] : ''; };
  assert.equal(await go({ ask: no }), 0, out(w));
  assert.equal(JSON.parse(readFileSync(answersFile, 'utf8')).clickupListId, null);
  assert.equal(w.asked.filter((q) => q.startsWith('Your own ClickUp')).length, 0, 'no seat asked without a list');
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).steps.map((s) => s.step), STEPS);
  assert.ok(!w.calls.some((x) => x.includes('--uninstall') || x.startsWith('tracker ')));
  assert.ok(!/--allow-replace/.test(w.calls[callIndex(w, 'onboard:copy')]));
  reset();
  assert.equal(await go({ ask: no }), 0, out(w));
  assert.equal(w.asked.length, 0, 'not asked again');
});

test('an old loop under --no-prompt with no ClickUp answer: STOPPED at answers, naming the field', async (t) => {
  const { w, homeOpts, seedAnswers } = clickupWorld(t);
  seedAnswers();
  assert.equal(await homeOpts({ noPrompt: true }), 3, out(w));
  assert.match(out(w), /^STOPPED: answers: .*already runs a loop of its own.*Fill them in on its setup page's answers form/m);
  assert.doesNotMatch(out(w), /Write "clickupListId"/, 'nobody is told to edit a JSON file');
});

test('the ClickUp answers: digits, the seat required with a list, and none without one', () => {
  const homeConfig = validateProjectConfig({
    manifestVersion: 2, workspaceId: '0', spaceId: '0', loopQueueListId: '0', operatorUserId: '1', machineUserId: '2',
    githubRepo: 'mentor24-maker/spirality', dopplerProject: 'spirality', dopplerConfig: 'dev', launchdPrefix: 'com.spirality',
    logDir: '/tmp/logs', mergePhrases: ['merge'], governancePaths: ['CLAUDE.md'], autoMergeLanes: [],
    operatorName: 'Dane', projectSlug: 'spirality', legacyMachinePrefixes: [], projectScripts: {}, trackerPrefix: 'SP',
    trackerPort: 4180, trackerHost: '0.0.0.0', trackerDataDir: '/tmp/tracker', tracker: 'api', trackerUrl: 'http://mac-mini.local:4180',
  });
  const base = { projectName: 'WaveCenter', githubRepo: 'mentor24-maker/wavecenter', description: 'x.' };
  const r = (more) => resolveAnswers({ ...base, ...more }, { homeConfig, homeRoot: '/w/spirality' });
  assert.deepEqual([r({}).clickupListId, r({}).clickupOperatorId, r({}).clickupExtraLists], [null, null, []]);
  const on = r({ clickupListId: '901422159126', clickupOperatorId: '48012725', clickupMachineUserId: '48099999', clickupExtraLists: ['901400000001'] });
  assert.deepEqual([on.clickupListId, on.clickupOperatorId, on.clickupMachineUserId, [...on.clickupExtraLists]], ['901422159126', '48012725', '48099999', ['901400000001']]);
  assert.equal(r({}).clickupMachineUserId, null);
  assert.throws(() => r({ clickupListId: '901422159126', clickupMachineUserId: '9' }), /"clickupOperatorId" is missing/);
  assert.throws(() => r({ clickupListId: '901422159126', clickupOperatorId: '1' }), /"clickupMachineUserId" is missing/);
  assert.throws(() => r({ clickupListId: '7', clickupOperatorId: '1', clickupMachineUserId: '1' }), /"clickupMachineUserId" is the same as "clickupOperatorId"/);
  assert.throws(() => r({ clickupListId: '7', clickupOperatorId: '1', clickupMachineUserId: 'x' }), /"clickupMachineUserId" must be a ClickUp id/);
  assert.throws(() => r({ clickupListId: 'abc', clickupOperatorId: '1', clickupMachineUserId: '9' }), /"clickupListId" must be a ClickUp id/);
  assert.throws(() => r({ clickupListId: '0', clickupOperatorId: '1', clickupMachineUserId: '9' }), /not all zeros/);
  assert.throws(() => r({ clickupOperatorId: '1' }), /"clickupListId" is missing/);
  assert.throws(() => r({ clickupMachineUserId: '9' }), /"clickupListId" is missing/);
  assert.throws(() => r({ clickupListId: '5', clickupOperatorId: '1', clickupMachineUserId: '9', clickupExtraLists: ['5'] }), /names the Loop Queue list 5 itself/);
});

test('the setup page reads a ClickUp project\'s state file, its five extra steps included', async (t) => {
  const { readState } = await import('../../tracker/setup.mjs');
  const { w, go } = clickupWorld(t);
  assert.equal(await go(), 0, out(w));
  const { state, error } = readState(w.homeConfig, 'pressplay');
  assert.equal(error, null);
  assert.deepEqual(state.steps.map((s) => s.step), CLICKUP_RUN_STEPS);
});

// SP-253: Dane switched a project back to its old loop mid-setup (StarCaster,
// 2026-11-11: stopped at copy, then its old installer's --install).
test('fromClickup: the old lanes are back only when the stop was done, the lanes step has not begun, and one is loaded', () => {
  const loaded = readInstallerStatus(WC_STATUS(true, '/l'));
  const stopped = readInstallerStatus(WC_STATUS(false, '/l'));
  assert.equal(oldLanesBack({ stopDone: true, lanesBegun: false, jobs: loaded }), true);
  assert.equal(oldLanesBack({ stopDone: true, lanesBegun: false, jobs: stopped }), false, 'still stopped');
  assert.equal(oldLanesBack({ stopDone: false, lanesBegun: false, jobs: loaded }), false, 'the stop step has not run yet');
  assert.equal(oldLanesBack({ stopDone: true, lanesBegun: true, jobs: loaded }), false, 'once the lanes step began a loaded lane may be the new one');
  // Any lanes line counts as begun, a failed one too; another step's never.
  assert.equal(lanesStepBegun('a | stop | done | x\nb | lanes | FAILED | onboard:lanes exit 1\n'), true);
  assert.equal(lanesStepBegun('a | lanes | done | x'), true);
  assert.equal(lanesStepBegun('a | stop | done | lanes\nb | copy | done | x'), false);
  assert.equal(lanesStepBegun(null), false);
  const log = 'a | stop | done | x\nb | snapshot | done | x\nc | stop | again | back\nd | stop | done | y\n';
  assert.equal(logSinceOldLanesBack(log), 'd | stop | done | y\n');
  assert.equal(loggedDone(logSinceOldLanesBack(log), 'snapshot'), false, 'a snapshot from before the lanes came back is not done');
  assert.equal(logSinceOldLanesBack('a | stop | done | x'), 'a | stop | done | x');
  assert.equal(logSinceOldLanesBack(null), '');
});

test('a project on ClickUp whose old lanes are loaded again after a stop at copy: the rerun runs setup-check, stop, snapshot, import and switch-check again', async (t) => {
  const { w, c, go, reset, logFile, installer } = clickupWorld(t);
  w.fail = 'copy';
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: copy: /m);
  // Dane puts the old lanes back.
  c.oldLoaded = true;
  w.fail = null;
  reset();
  assert.equal(await go(), 0, out(w));
  assert.match(out(w), /^setup-check pressplay's old lanes are loaded again \(com\.pressplay\.loop-build, .*: setup-check, stop, snapshot, import and switch-check run again/m);
  for (const step of CLICKUP_STEPS) assert.ok(!new RegExp(`^${step}\\s+already done`, 'm').test(out(w)), `${step} runs again`);
  // The setup-check's verify first, while the old lanes still run: the
  // project's main may have moved under the setup branch since.
  const order = [
    w.calls.findIndex(checkOnly),
    ...['tracker clickupSnapshot.mjs --dry-run', `${installer} --uninstall`, 'tracker clickupSnapshot.mjs --list',
      'tracker import.mjs --db', 'tracker switchCheck.mjs'].map((x) => callIndex(w, x)),
    w.calls.findIndex(realCopy),
  ];
  assert.ok(order.every((i) => i >= 0), `each ran on the rerun: ${order}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in order, before the copy');
  assert.equal(c.oldLoaded, false, 'the old lanes are stopped again');
  const log = readFileSync(logFile, 'utf8');
  assert.match(log, /\| stop \| again \| pressplay's old lanes are loaded again/, 'the step log says why');
  assert.ok(log.indexOf('| stop | again |') < log.lastIndexOf('| setup-check | done |'), 'the setup-check is done again after it');
  assert.equal(log.match(/\| setup-check \| done \|/g).length, 2);
  assert.equal(log.match(/\| import \| done \|/g).length, 2);
});

test('a project on ClickUp whose old lanes stay stopped after a stop at copy: the rerun skips the five, as before', async (t) => {
  const { w, c, go, reset, logFile } = clickupWorld(t);
  w.fail = 'copy';
  assert.equal(await go(), 1, out(w));
  assert.equal(c.oldLoaded, false);
  w.fail = null;
  reset();
  assert.equal(await go(), 0, out(w));
  for (const step of CLICKUP_STEPS) assert.match(out(w), new RegExp(`^${step}\\s+already done`, 'm'), step);
  assert.ok(!w.calls.some((x) => x.startsWith('tracker ') || x.includes('--uninstall')));
  assert.ok(!/\| again \|/.test(readFileSync(logFile, 'utf8')));
});

test('old lanes back, then the rerun fails at the snapshot: the next rerun takes the snapshot again, not the one from before', async (t) => {
  const { w, c, go, reset } = clickupWorld(t);
  w.fail = 'copy';
  assert.equal(await go(), 1, out(w));
  c.oldLoaded = true;
  w.fail = null;
  c.code['clickupSnapshot.mjs --list 901400000001'] = 1;
  reset();
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: snapshot: /m);
  c.code = {};
  reset();
  assert.equal(await go(), 0, out(w));
  assert.match(out(w), /^stop\s+already done/m, 'the stop made on the last rerun counts');
  for (const step of ['snapshot', 'import', 'switch-check']) assert.ok(!new RegExp(`^${step}\\s+already done`, 'm').test(out(w)), `${step} runs again`);
});

test('old lanes back, then the setup branch\'s verify fails: FAILED at setup-check, the old lanes keep running, and the next rerun checks again (SP-253)', async (t) => {
  const { w, c, go, reset } = clickupWorld(t);
  w.fail = 'copy';
  assert.equal(await go(), 1, out(w));
  c.oldLoaded = true;
  w.fail = null;
  c.code['check-only'] = 1;
  reset();
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^setup-check pressplay's old lanes are loaded again /m);
  assert.match(out(w), /^FAILED: setup-check: onboard:copy --check-only exit 1 .*Nothing was stopped$/m);
  assert.equal(c.oldLoaded, true, 'the old lanes are still loaded');
  assert.ok(!w.calls.some((x) => x.includes('--uninstall') || x.startsWith('tracker ') || realCopy(x)), 'nothing stopped, saved, imported or pushed');
  c.code = {};
  reset();
  assert.equal(await go(), 0, out(w));
  assert.ok(w.calls.some(checkOnly), 'the setup-check runs again');
  for (const step of CLICKUP_STEPS) assert.ok(!new RegExp(`^${step}\\s+already done`, 'm').test(out(w)), `${step} runs again`);
  assert.equal(c.oldLoaded, false, 'then the old lanes are stopped');
});

test('the lanes step loads the new lanes, then fails: the rerun does not read them as the old lanes back, and stops nothing (SP-253)', async (t) => {
  const { w, go, reset, logFile, installer } = clickupWorld(t);
  w.lanesLoadThenFail = true;
  assert.equal(await go(), 1, out(w));
  assert.match(out(w), /^FAILED: lanes: /m);
  assert.ok(!readFileSync(logFile, 'utf8').includes('| lanes | done |'), 'no lanes done line');
  assert.ok(w.lanesLoaded, 'the new lanes are loaded, under the installer the old ones used');
  w.lanesLoadThenFail = false;
  reset();
  await go();
  assert.ok(!/old lanes are loaded again/.test(out(w)), out(w));
  for (const step of CLICKUP_STEPS) assert.match(out(w), new RegExp(`^${step}\\s+already done`, 'm'), step);
  assert.ok(!w.calls.some((x) => x.includes(`${installer} --uninstall`)), 'the new lanes are not uninstalled');
  assert.ok(!/\| again \|/.test(readFileSync(logFile, 'utf8')));
});

// --- A private repository on GitHub Free (SP-382) ------------------------

for (const where of ['read', 'put']) {
  test(`GitHub's plan 403 on the protect step's ${where}: the setup finishes, saying main is NOT locked, never "main protected"`, async (t) => {
    const { w, go, statePath, logFile } = makeWorld(t);
    w.plan = where;
    assert.equal(await go(), 0, out(w));
    assert.match(out(w), /^protect\s+main NOT locked: GitHub will not lock main on this repository's plan, a private repository on GitHub Free \("Upgrade to GitHub Pro/m);
    assert.match(out(w), /merge gate still merges only a pull request whose verify is green; only a direct push to main goes unchecked/);
    assert.ok(!/main protected/.test(out(w)), out(w));
    assert.match(out(w), /Done: pressplay is set up/);
    assert.match(out(w), /^Note: pressplay's main is not locked on GitHub/m);
    const state = readState(statePath);
    assert.equal(state.finished, true);
    assert.equal(state.stop, null);
    const protect = state.steps.find((s) => s.step === 'protect');
    assert.equal(protect.outcome, 'done');
    assert.match(protect.why, /^main NOT locked: /);
    assert.ok(!/main protected/.test(protect.why));
    const log = readFileSync(logFile, 'utf8');
    assert.match(log, /\| protect \| note \| main NOT locked: /);
    assert.ok(!/main protected/.test(log));
    // Read refused: nothing was written. PUT refused: it was tried once.
    assert.equal(w.calls.filter((c) => c.includes('-X PUT')).length, where === 'read' ? 0 : 1);
  });
}

test('a setup finished with main not locked tries the protect step again on a rerun, and locks main once GitHub allows', async (t) => {
  const { w, go, reset, statePath } = makeWorld(t);
  w.plan = 'read';
  assert.equal(await go(), 0, out(w));
  // A rerun on the same plan: still not locked, and still not "already done".
  reset();
  assert.equal(await go(), 0, out(w));
  assert.ok(!/^protect\s+already done/m.test(out(w)), 'the note is never counted as done');
  assert.match(out(w), /^protect\s+main NOT locked/m);
  // The repository goes public (or the account to Pro): the rerun protects main and reads it back.
  w.plan = null;
  reset();
  assert.equal(await go(), 0, out(w));
  assert.match(out(w), /^protect\s+main protected \(was: no protection\), read back/m);
  assert.ok(!/main NOT locked|^Note:/m.test(out(w)), out(w));
  const put = w.calls.findIndex((c) => c.includes('-X PUT'));
  assert.ok(put >= 0 && w.calls.slice(put + 1).some((c) => c.endsWith('/branches/main/protection')), 'read back after the PUT');
  const protect = readState(statePath).steps.find((s) => s.step === 'protect');
  assert.equal(protect.outcome, 'done');
  assert.match(protect.why, /^main protected/);
});

const OTHER_FAILURES = {
  'another 403 on the read': (w) => { w.readFails = { code: 1, out: '{"message":"Must have admin rights to Repository.","status":"403"}', err: 'gh: Must have admin rights to Repository. (HTTP 403)' }; },
  'another 404 on the read': (w) => { w.readFails = { code: 1, out: '{"message":"Not Found","status":"404"}', err: 'gh: Not Found (HTTP 404)' }; },
  'a failed PUT': (w) => { w.putFails = { code: 1, out: '{"message":"Validation Failed","status":"422"}', err: 'gh: Validation Failed (HTTP 422)' }; },
  'a read-back missing a rule': (w) => { w.protectAs = { ...GOOD_PROTECTION, enforce_admins: { enabled: false } }; },
};
for (const [name, set] of Object.entries(OTHER_FAILURES)) {
  test(`${name} still fails the protect step, never noted as the plan (SP-382)`, async (t) => {
    const { w, go, statePath } = makeWorld(t);
    set(w);
    assert.equal(await go(), 1, out(w));
    assert.match(out(w), /^FAILED: protect: /m);
    assert.ok(!/NOT locked|Done:/.test(out(w)), out(w));
    const state = readState(statePath);
    assert.equal(state.finished, false);
    assert.equal(state.steps.find((s) => s.step === 'protect').outcome, 'failed');
  });
}

// --- The cost check (SP-710): a stand-in step, since no real step charges yet ---

const COST_CHARGE = { amount: 25, per: 'month', chargedBy: 'Stand-In Cloud', how: 'its Pro plan list price' };
const costWorld = (t) => {
  const world = makeWorld(t);
  world.seedAnswers();
  const costFile = join(world.w.homeConfig.logDir, 'onboard', 'pressplay.cost-approvals.json');
  const asker = (answer) => {
    const seen = [];
    return { seen, ask: async (q) => { if (q.startsWith('Approve this charge')) { seen.push(q); return answer; } if (q.startsWith('Run these now')) return 'y'; return ''; } };
  };
  return { ...world, costFile, asker };
};
const costRun = (world, check, more = {}, over = {}) => world.homeOpts(more, { costChecks: { look: async () => (typeof check === 'function' ? check() : check) }, ...over });

test('a step whose check says free prints "no charge" and carries on, asking nothing', async (t) => {
  const c = costWorld(t);
  const a = c.asker('n');
  assert.equal(await costRun(c, { free: true, why: 'Stand-In Cloud has a free tier for this' }, {}, { ask: a.ask }), 0, out(c.w));
  assert.match(out(c.w), /cost: no charge: Stand-In Cloud has a free tier for this/);
  assert.equal(a.seen.length, 0);
  assert.match(readFileSync(c.logFile, 'utf8'), /\| look \| cost \| no charge: Stand-In Cloud/);
});

test('a charge does nothing until Dane says yes; his yes is kept and a rerun does not ask again', async (t) => {
  const c = costWorld(t);
  const yes = c.asker('y');
  assert.equal(await costRun(c, COST_CHARGE, {}, { ask: yes.ask }), 0, out(c.w));
  assert.equal(yes.seen.length, 1);
  assert.match(out(c.w), /cost: \$25\.00 per month, charged by Stand-In Cloud \(its Pro plan list price\)/);
  const kept = JSON.parse(readFileSync(c.costFile, 'utf8'));
  assert.deepEqual({ ...kept.approvals[0], at: 'x' }, { step: 'look', amount: 25, per: 'month', chargedBy: 'Stand-In Cloud', at: 'x' });
  assert.match(kept.approvals[0].at, / MT$/);
  assert.match(readFileSync(c.logFile, 'utf8'), /\| look \| cost \| you approved: \$25\.00 per month/);
  const again = c.asker('n');
  c.w.printed = [];
  assert.equal(await costRun(c, COST_CHARGE, {}, { ask: again.ask }), 0, out(c.w));
  assert.equal(again.seen.length, 0, 'asked nothing the second time');
  assert.match(out(c.w), /approved exactly this charge earlier/);
});

test('a charge Dane refuses stops the run with a cost stop and nothing done', async (t) => {
  const c = costWorld(t);
  const no = c.asker('n');
  assert.equal(await costRun(c, COST_CHARGE, {}, { ask: no.ask }), 3, out(c.w));
  assert.match(out(c.w), /STOPPED: look: \$25\.00 per month, charged by Stand-In Cloud/);
  const state = JSON.parse(readFileSync(c.statePath, 'utf8'));
  assert.equal(state.stop.kind, 'cost');
  assert.deepEqual(state.stop.cost, { amount: 25, per: 'month', chargedBy: 'Stand-In Cloud' });
  assert.equal(state.steps.find((s) => s.step === 'repo').outcome, 'pending', 'no later step ran');
  assert.equal(existsSync(c.costFile), false, 'a refusal is not kept');
});

test('a cost that could not be worked out stops, is never free, and is never kept as a yes', async (t) => {
  for (const check of [{ unknown: true, why: 'the price page did not answer' }, () => null, () => { throw new Error('boom'); }]) {
    const c = costWorld(t);
    const yes = c.asker('y');
    assert.equal(await costRun(c, check, {}, { ask: yes.ask }), 3, out(c.w));
    assert.match(out(c.w), /STOPPED: look: cost unknown, so it is not treated as free/);
    assert.equal(yes.seen.length, 0, 'there is no amount to say yes to');
    const state = JSON.parse(readFileSync(c.statePath, 'utf8'));
    assert.equal(state.stop.kind, 'cost');
    assert.deepEqual(state.stop.cost, { amount: null, per: null, chargedBy: null });
  }
});

test('--no-prompt never waits: exit 3, STOPPED with the cost line, a cost stop in the state file', async (t) => {
  const c = costWorld(t);
  const code = await costRun(c, COST_CHARGE, { noPrompt: true }, { ask: async () => { throw new Error('asked under --no-prompt'); } });
  assert.equal(code, 3, out(c.w));
  assert.match(out(c.w), /STOPPED: look: \$25\.00 per month, charged by Stand-In Cloud \(its Pro plan list price\)/);
  assert.equal(JSON.parse(readFileSync(c.statePath, 'utf8')).stop.kind, 'cost');
});

test('no Terminal to ask in: the charge stops and nothing is kept', async (t) => {
  const c = costWorld(t);
  assert.equal(await costRun(c, COST_CHARGE, {}, { ask: async (q) => (q.startsWith('Approve') ? null : '') }), 3, out(c.w));
  assert.match(out(c.w), /no Terminal to ask in/);
  assert.equal(existsSync(c.costFile), false);
});

test('after his yes, a changed amount asks again', async (t) => {
  const c = costWorld(t);
  assert.equal(await costRun(c, COST_CHARGE, {}, { ask: c.asker('y').ask }), 0, out(c.w));
  const again = c.asker('n');
  assert.equal(await costRun(c, { ...COST_CHARGE, amount: 40 }, {}, { ask: again.ask }), 3, out(c.w));
  assert.equal(again.seen.length, 1, 'asked again for the new amount');
  assert.match(out(c.w), /\$40\.00 per month/);
  assert.equal(JSON.parse(readFileSync(c.costFile, 'utf8')).approvals.length, 1, 'only the first yes is kept');
});

test('a step with no cost check behaves as before, and the files hold no key', async (t) => {
  const c = costWorld(t);
  assert.equal(await c.go(), 0, out(c.w));
  assert.equal(existsSync(c.costFile), false);
  assert.doesNotMatch(out(c.w), /cost:/);
});

test('a finished step whose check answers "already there" carries on, nothing asked, even though the price moved', async (t) => {
  const c = costWorld(t);
  assert.equal(await costRun(c, COST_CHARGE, {}, { ask: c.asker('y').ask }), 0, out(c.w));
  const quiet = c.asker('n');
  c.w.printed = [];
  assert.equal(await costRun(c, { free: true, why: 'already there: the thing exists' }, {}, { ask: quiet.ask }), 0, out(c.w));
  assert.equal(quiet.seen.length, 0);
  assert.match(out(c.w), /cost: no charge: already there/);
});

test('a step whose saved outcome is skip is still gated when its check reports a new charge', async (t) => {
  const c = costWorld(t);
  const repoRun = (check, ask) => c.homeOpts({}, { costChecks: { repo: async () => check }, ask });
  assert.equal(await repoRun({ free: true, why: 'already there: the repository exists' }, c.asker('n').ask), 0, out(c.w));
  assert.equal(JSON.parse(readFileSync(c.statePath, 'utf8')).steps.find((x) => x.step === 'repo').outcome, 'skip');
  c.w.repoExists = false;
  c.w.calls = [];
  const no = c.asker('n');
  assert.equal(await repoRun({ ...COST_CHARGE, amount: 99 }, no.ask), 3, out(c.w));
  assert.equal(no.seen.length, 1);
  assert.equal(c.w.calls.some((x) => x.startsWith('gh repo create')), false, 'nothing was created');
  assert.equal(JSON.parse(readFileSync(c.statePath, 'utf8')).stop.kind, 'cost');
});

test('an approvals file that does not parse is a FAILED naming it, and is not overwritten', async (t) => {
  const c = costWorld(t);
  mkdirSync(dirname(c.costFile), { recursive: true });
  writeFileSync(c.costFile, '{ not json');
  assert.equal(await costRun(c, COST_CHARGE, {}, { ask: c.asker('y').ask }), 1, out(c.w));
  assert.match(out(c.w), /FAILED: cost: .*cost-approvals\.json is there but does not parse/);
  assert.equal(readFileSync(c.costFile, 'utf8'), '{ not json');
});

test('an unfinished step whose check throws null stops as an unknown cost, not a crash', async (t) => {
  const c = costWorld(t);
  assert.equal(await costRun(c, () => { throw null; }, {}, { ask: c.asker('y').ask }), 3, out(c.w));
  assert.equal(JSON.parse(readFileSync(c.statePath, 'utf8')).stop.kind, 'cost');
});

test('normalizeCost: unknown or a positive amount wins over free', () => {
  assert.equal(normalizeCost({ free: true, unknown: true }).kind, 'unknown');
  assert.notEqual(normalizeCost({ free: true, amount: 25, per: 'month', chargedBy: 'X' }).kind, 'free');
  assert.equal(normalizeCost({ free: true, why: 'ok' }).kind, 'free');
});

// --- The database step (SP-711) ---------------------------------------------
//
// Stand-ins for Supabase (a fetch) and for Doppler (the secrets get and upload
// commands). No real call is made. The keys, the password and the token are
// long and odd on purpose, so a test can look for each in everything the run
// wrote or said.

const DB_ANON = 'ANON-KEY-stand-in-0123456789';
const DB_SERVICE = 'SERVICE-KEY-stand-in-9876543210';
const DB_PUB = 'sb_publishable_stand-in-0123456789';
const DB_SECRET = 'sb_secret' + '_stand-in-9876543210';
const DB_TOKEN = 'sbp_STAND_IN_ACCESS_TOKEN_42';
const DB_REF = 'abcdefghijklmnop';

function dbWorld(t, { answers = {}, db = {} } = {}) {
  const world = makeWorld(t);
  world.seedAnswers();
  const raw = JSON.parse(readFileSync(world.answersFile, 'utf8'));
  writeFileSync(world.answersFile, JSON.stringify({ ...raw, needsDatabase: true, supabaseOrg: 'alphire', supabaseRegion: 'us-west-1', supabaseFreeLimit: 2, ...answers }));
  world.w.signinsMade = true; world.w.laneTokenMade = true; world.w.dopplerProject = true;
  const state = {
    tokenInDoppler: DB_TOKEN,
    orgs: [{ id: 'org-1', slug: 'alphire', name: 'Alphire' }, { id: 'org-2', slug: 'side', name: 'Side Projects' }],
    plans: { alphire: 'free', side: 'free' },
    projects: [],
    statuses: ['COMING_UP', 'ACTIVE_HEALTHY'],
    refuse: null, madeButFailed: false, uploadFails: false, approve: 'n', runAnswer: 'y',
    requests: [], keyCalls: [], keyStyle: 'new', keysForbidden: false, posts: [], secrets: new Map(), uploads: 0, envFileSeen: null,
    ...db,
  };
  const reply = (status, body) => ({ status, text: async () => JSON.stringify(body) });
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    const method = init.method ?? 'GET';
    state.requests.push(`${method} ${path}`);
    if (init.headers?.Authorization !== `Bearer ${DB_TOKEN}`) return reply(401, { message: 'bad token' });
    if (method === 'GET' && path === '/v1/organizations') return reply(200, state.orgs);
    const org = /^\/v1\/organizations\/([^/]+)$/.exec(path);
    if (method === 'GET' && org) return reply(200, { id: 'x', name: org[1], plan: state.plans[org[1]] });
    if (method === 'GET' && path === '/v1/projects') return reply(200, state.projects);
    if (method === 'POST' && path === '/v1/projects') {
      const body = JSON.parse(init.body);
      state.posts.push(body);
      // A real refusal can echo what it was sent: the password must not survive that.
      if (state.refuse) return reply(400, { message: `${state.refuse} (db_pass ${body.db_pass} was refused)` });
      const made = { ref: DB_REF, id: 'retired-id', name: body.name, organization_slug: body.organization_slug, region: body.region, status: 'COMING_UP' };
      state.projects.push(made);
      if (state.madeButFailed) return reply(500, { message: 'gateway timeout' });
      return reply(201, made);
    }
    const one = /^\/v1\/projects\/([^/]+)$/.exec(path);
    if (method === 'GET' && one) {
      const status = state.statuses.length > 1 ? state.statuses.shift() : state.statuses[0];
      const p = state.projects.find((x) => (x.ref ?? x.id) === one[1]);
      return p ? reply(200, { ...p, status }) : reply(404, { message: 'not found' });
    }
    if (method === 'GET' && /\/api-keys$/.test(path)) {
      state.keyCalls.push(new URL(url).search);
      if (state.keysForbidden) return reply(403, { message: 'forbidden' });
      const reveal = new URL(url).searchParams.get('reveal') === 'true';
      const v = (x) => (reveal ? x : '');
      if (state.keyStyle === 'legacy') return reply(200, [{ name: 'anon', type: 'legacy', api_key: v(DB_ANON) }, { name: 'service_role', type: 'legacy', api_key: v(DB_SERVICE) }]);
      if (state.keyStyle === 'none') return reply(200, [{ name: 'default', type: 'publishable', api_key: '' }]);
      return reply(200, [{ name: 'default', type: 'publishable', api_key: v(DB_PUB) }, { name: 'default', type: 'secret', api_key: v(DB_SECRET) }, { name: 'anon', type: 'legacy', api_key: v(DB_ANON) }, { name: 'service_role', type: 'legacy', api_key: v(DB_SERVICE) }]);
    }
    return reply(404, { message: `the stand-in does not know ${method} ${path}` });
  };
  const keyOf = (args) => `${args[args.indexOf('--project') + 1]}/${args[args.indexOf('--config') + 1]}`;
  const run = (cmd, args, o = {}) => {
    if (cmd === 'doppler' && args[0] === 'secrets' && args[1] === 'get') {
      if (args[2] === 'SUPABASE_ACCESS_TOKEN' && state.tokenReadError) return { code: 1, out: '', err: state.tokenReadError };
      if (args[2] === 'SUPABASE_ACCESS_TOKEN') return state.tokenInDoppler ? { code: 0, out: state.tokenInDoppler, err: '' } : { code: 1, out: '', err: 'Could not find requested secret' };
      const v = state.secrets.get(keyOf(args))?.get(args[2]);
      return v == null ? { code: 1, out: '', err: 'Could not find requested secret' } : { code: 0, out: v, err: '' };
    }
    if (cmd === 'doppler' && args[0] === 'secrets' && args[1] === 'upload') {
      world.w.calls.push([cmd, ...args].join(' '));
      state.uploads += 1;
      const text = readFileSync(args[2], 'utf8');
      state.envFileSeen = text;
      if (state.uploadFails) return { code: 1, out: '', err: `Doppler Error: refused ${text}` };
      const map = state.secrets.get(keyOf(args)) ?? new Map();
      for (const line of text.split('\n').filter(Boolean)) { const i = line.indexOf('='); map.set(line.slice(0, i), JSON.parse(line.slice(i + 1))); }
      state.secrets.set(keyOf(args), map);
      return { code: 0, out: '', err: '' };
    }
    return world.run(cmd, args, o);
  };
  const ask = async (q) => {
    if (q.startsWith('Approve this charge')) return state.approve;
    if (q.startsWith('Run these now')) return state.runAnswer;
    if (q.startsWith('Which Supabase organization')) return 'alphire';
    if (q.startsWith('Which Supabase region')) return 'us-west-1';
    if (q.startsWith('How many running projects')) return '2';
    return '';
  };
  const go = (more = {}, over = {}) => world.homeOpts(more, { run, fetch, ask, ...over });
  const files = () => {
    const found = [];
    const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) walk(p); else found.push(p); } };
    walk(world.w.dir);
    return found;
  };
  return { ...world, db: state, go, files, stored: () => state.secrets.get('pressplay/dev') };
}

test('a database asked for, with a free slot: the project is made, ready, its keys stored in Doppler and read back; a rerun makes nothing', async (t) => {
  const c = dbWorld(t);
  // The copy step is made to fail, so the setup is not merged and a rerun comes back to the database step.
  c.w.fail = 'copy';
  assert.equal(await c.go(), 1, out(c.w));
  assert.match(out(c.w), /FAILED: copy/);
  assert.equal(c.db.posts.length, 1);
  assert.deepEqual({ ...c.db.posts[0], db_pass: 'x' }, { name: 'pressplay', organization_slug: 'alphire', db_pass: 'x', region: 'us-west-1' });
  assert.match(out(c.w), /cost: no charge: Supabase's free plan: 0 of 2 free projects in use/);
  assert.match(out(c.w), /^database\s+pressplay made in Alphire, ready; SUPABASE_URL, SUPABASE_DB_PASSWORD, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY stored in Doppler pressplay\/dev and read back \(the publishable and secret keys\)/m);
  const kept = c.stored();
  assert.equal(kept.get('SUPABASE_URL'), `https://${DB_REF}.supabase.co`);
  assert.equal(kept.get('SUPABASE_PUBLISHABLE_KEY'), DB_PUB);
  assert.equal(kept.get('SUPABASE_SECRET_KEY'), DB_SECRET);
  assert.equal(kept.has('SUPABASE_ANON_KEY'), false, 'the retiring keys are not stored when the new ones are there');
  assert.deepEqual(c.db.keyCalls, ['?reveal=true'], 'the keys are read with reveal=true');
  assert.ok(c.db.requests.includes(`GET /v1/projects/${DB_REF}`), 'the project is read by its ref, not the retired id');
  assert.equal(kept.get('SUPABASE_DB_PASSWORD'), c.db.posts[0].db_pass);
  assert.match(kept.get('SUPABASE_DB_PASSWORD'), /^[0-9a-f]{64}$/);
  assert.ok(c.db.requests.filter((r) => r === `GET /v1/projects/${DB_REF}`).length >= 2, 'waited until Supabase said ready');
  assert.equal(JSON.parse(readFileSync(c.statePath, 'utf8')).steps.find((s) => s.step === 'database').outcome, 'done');

  assert.equal(c.db.uploads, 2, 'the address and password first, the keys after');
  // A rerun: it finds the project and its keys, says so and makes nothing.
  c.reset();
  assert.equal(await c.go(), 1, out(c.w));
  assert.equal(c.db.posts.length, 1, 'no second project');
  assert.equal(c.db.uploads, 2, 'nothing stored again');
  assert.match(out(c.w), /^database\s+already done \(pressplay is in Alphire and its address and keys are in Doppler pressplay\/dev\)/m);
  assert.match(out(c.w), /cost: no charge: already there/);
});

test('no key, password or token reaches the log, the output, the state file, the command lines or any file left behind', async (t) => {
  const c = dbWorld(t);
  assert.equal(await c.go(), 0, out(c.w));
  const secrets = [DB_PUB, DB_SECRET, DB_ANON, DB_SERVICE, DB_TOKEN, c.db.posts[0].db_pass];
  const everything = [out(c.w), c.w.calls.join('\n'), ...c.files().map((f) => readFileSync(f, 'utf8'))].join('\n');
  for (const s of secrets) assert.ok(!everything.includes(s), `${s.slice(0, 8)}... leaked`);
  assert.ok(c.db.envFileSeen.includes(DB_SECRET), 'the upload did carry them');
  assert.equal(c.files().some((f) => f.endsWith('database.env')), false, 'the upload file is removed');
});

test('no free slot or a paid plan: nothing is made without his yes to the amount, and with no price written it always stops', async (t) => {
  for (const db of [{ plans: { alphire: 'pro', side: 'free' } }, { projects: [{ id: 'a1', name: 'one', organization_slug: 'alphire', status: 'ACTIVE_HEALTHY' }, { id: 'b1', name: 'two', organization_slug: 'side', status: 'ACTIVE_HEALTHY' }] }]) {
    const c = dbWorld(t, { db });
    assert.equal(await c.go(), 3, out(c.w));
    assert.match(out(c.w), /STOPPED: database: cost unknown, so it is not treated as free: .*supabaseMonthlyCost/);
    assert.equal(c.db.posts.length, 0);
    assert.equal(JSON.parse(readFileSync(c.statePath, 'utf8')).stop.kind, 'cost');
  }
  const priced = dbWorld(t, { answers: { supabaseMonthlyCost: 10 }, db: { plans: { alphire: 'pro', side: 'free' } } });
  assert.equal(await priced.go(), 3, out(priced.w));
  assert.match(out(priced.w), /STOPPED: database: \$10\.00 per month, charged by Supabase/);
  assert.equal(priced.db.posts.length, 0, 'he said no, nothing made');
  priced.db.approve = 'y';
  priced.reset();
  assert.equal(await priced.go(), 0, out(priced.w));
  assert.equal(priced.db.posts.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(priced.w.homeConfig.logDir, 'onboard', 'pressplay.cost-approvals.json'), 'utf8')).approvals.map((a) => [a.step, a.amount, a.chargedBy]), [['database', 10, 'Supabase']]);
});

test('a paused project does not use a slot, and a project in an organization on a paid plan does not use a free one', async (t) => {
  const c = dbWorld(t, { db: { plans: { alphire: 'free', side: 'pro' }, projects: [
    { id: 'a1', name: 'old', organization_slug: 'alphire', status: 'INACTIVE' },
    { id: 'a2', name: 'old2', organization_slug: 'alphire', status: 'INACTIVE' },
    { id: 'b1', name: 'paid-one', organization_slug: 'side', status: 'ACTIVE_HEALTHY' },
    { id: 'b2', name: 'paid-two', organization_id: 'org-2', status: 'ACTIVE_HEALTHY' },
  ] } });
  assert.equal(await c.go(), 0, out(c.w));
  assert.match(out(c.w), /0 of 2 free projects in use/);
});

test('a missing access token stops with the page to open and the Doppler name, and makes nothing', async (t) => {
  const c = dbWorld(t, { db: { tokenInDoppler: null } });
  assert.equal(await c.go(), 3, out(c.w));
  assert.match(out(c.w), /STOPPED: database: there is no Supabase access token yet\. .*https:\/\/supabase\.com\/dashboard\/account\/tokens .*SUPABASE_ACCESS_TOKEN in spirality\/dev/);
  assert.equal(c.db.requests.length, 0, 'Supabase was never called');
  const stop = JSON.parse(readFileSync(c.statePath, 'utf8')).stop;
  assert.equal(stop.step, 'database');
  assert.equal(stop.kind, 'paste');
  assert.equal(stop.link, 'https://supabase.com/dashboard/account/tokens');
});

test('a refusal prints FAILED: database with what Supabase said, never the password; a project made but unanswered is found on the rerun, not made twice', async (t) => {
  const c = dbWorld(t, { db: { refuse: 'You have reached the maximum limit of free projects' } });
  assert.equal(await c.go(), 1, out(c.w));
  assert.match(out(c.w), /FAILED: database: Supabase refused or did not finish making the project; a rerun finds it if it was made: POST \/v1\/projects answered 400: You have reached the maximum limit of free projects \(db_pass \[hidden\] was refused\)/);
  assert.ok(!out(c.w).includes(c.db.posts[0].db_pass));
  assert.equal(c.stored(), undefined, 'nothing stored');

  const half = dbWorld(t, { db: { madeButFailed: true } });
  assert.equal(await half.go(), 1, out(half.w));
  assert.match(out(half.w), /FAILED: database: .*answered 500/);
  assert.equal(half.db.projects.length, 1, 'Supabase did make it');
  half.db.madeButFailed = false;
  half.reset();
  assert.equal(await half.go(), 0, out(half.w));
  assert.equal(half.db.posts.length, 1, 'the rerun found it and made no second one');
  assert.match(out(half.w), /^database\s+pressplay found in Alphire, ready; SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY stored in Doppler pressplay\/dev and read back \(the publishable and secret keys\) \(SUPABASE_DB_PASSWORD is only known when the project is made/m);
  assert.equal(half.stored().has('SUPABASE_DB_PASSWORD'), false);
});

test('Doppler refusing the keys is a FAILED that names the lost password and leaves no key anywhere', async (t) => {
  const c = dbWorld(t, { db: { uploadFails: true } });
  assert.equal(await c.go(), 1, out(c.w));
  assert.match(out(c.w), /FAILED: database: storing the new project's address and database password in Doppler pressplay\/dev failed \(exit 1: Doppler Error: refused .*\); pressplay was made, and its database password is lost/);
  const everything = [out(c.w), ...c.files().map((f) => readFileSync(f, 'utf8'))].join('\n');
  for (const s of [DB_PUB, DB_SECRET, DB_ANON, DB_SERVICE, DB_TOKEN, c.db.posts[0].db_pass]) assert.ok(!everything.includes(s), `${s.slice(0, 8)}... leaked`);
  assert.equal(c.files().some((f) => f.endsWith('database.env')), false);
});

test('a project with only the legacy keys stores them and says so', async (t) => {
  const c = dbWorld(t, { db: { keyStyle: 'legacy' } });
  assert.equal(await c.go(), 0, out(c.w));
  assert.match(out(c.w), /SUPABASE_URL, SUPABASE_DB_PASSWORD, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY stored .*\(the legacy anon and service_role keys: Supabase retires them in early 2027\)/);
  assert.equal(c.stored().get('SUPABASE_ANON_KEY'), DB_ANON);
  assert.equal(c.stored().get('SUPABASE_SERVICE_ROLE_KEY'), DB_SERVICE);
  assert.equal(c.stored().has('SUPABASE_SECRET_KEY'), false);
});

test('keys whose values come back empty fail after the password is already stored, and the rerun carries on without a second project', async (t) => {
  const c = dbWorld(t, { db: { keyStyle: 'none' } });
  assert.equal(await c.go(), 1, out(c.w));
  assert.match(out(c.w), /FAILED: database: pressplay is ready, but Supabase gave neither a publishable and secret key nor an anon and service_role key with a value for it; its address and SUPABASE_DB_PASSWORD are already stored/);
  assert.equal(c.stored().get('SUPABASE_DB_PASSWORD'), c.db.posts[0].db_pass, 'the password survives the failure');
  c.db.keyStyle = 'new';
  c.reset();
  assert.equal(await c.go(), 0, out(c.w));
  assert.equal(c.db.posts.length, 1);
  assert.equal(c.stored().get('SUPABASE_SECRET_KEY'), DB_SECRET);
  assert.equal(c.stored().get('SUPABASE_DB_PASSWORD'), c.db.posts[0].db_pass, 'the rerun does not replace the password');
});

test('a slow start (over 5 minutes) leaves the password stored; a 403 on the keys names the permissions the token needs', async (t) => {
  const slow = dbWorld(t, { db: { statuses: ['COMING_UP'] } });
  assert.equal(await slow.go({}, { sleep: async () => {} }), 1, out(slow.w));
  assert.match(out(slow.w), /pressplay was made but Supabase still says COMING_UP after 5 minutes; rerun carries on with it \(its address and SUPABASE_DB_PASSWORD are already stored\)/);
  assert.equal(slow.stored().get('SUPABASE_DB_PASSWORD'), slow.db.posts[0].db_pass);
  const denied = dbWorld(t, { db: { keysForbidden: true } });
  assert.equal(await denied.go(), 1, out(denied.w));
  assert.match(out(denied.w), /answered 403: forbidden; the access token needs the permissions "API Keys: Read and API Key Secrets: Read"/);
  assert.equal(denied.stored().get('SUPABASE_DB_PASSWORD'), denied.db.posts[0].db_pass);
});

test('a project found paused says it is paused, and a plan that cannot be read makes the cost unknown', async (t) => {
  const paused = dbWorld(t, { db: { projects: [{ ref: DB_REF, name: 'pressplay', organization_slug: 'alphire', status: 'INACTIVE' }] } });
  assert.equal(await paused.go(), 1, out(paused.w));
  assert.match(out(paused.w), /FAILED: database: pressplay is in Alphire but Supabase says it is paused \(INACTIVE\); unpause it in Supabase's dashboard/);
  const blind = dbWorld(t, { db: { plans: { alphire: 'free' } } });
  assert.equal(await blind.go(), 3, out(blind.w));
  assert.match(out(blind.w), /STOPPED: database: cost unknown, so it is not treated as free: Supabase did not say which plan Side Projects is on/);
  assert.equal(blind.db.posts.length, 0);
});

test('without his y nothing is made: --no-prompt, no Terminal and an answer of n all stop with the rerun command', async (t) => {
  const a = dbWorld(t);
  assert.equal(await a.go({ noPrompt: true }, { ask: async () => { throw new Error('asked under --no-prompt'); } }), 3, out(a.w));
  const stop = JSON.parse(readFileSync(a.statePath, 'utf8')).stop;
  assert.equal(stop.kind, 'paste');
  assert.deepEqual(stop.commands, [`cd ${a.w.homeRoot}`, 'npm run onboard -- --project pressplay']);
  assert.equal(a.db.posts.length, 0);
  const b = dbWorld(t);
  b.db.runAnswer = 'n';
  assert.equal(await b.go(), 3, out(b.w));
  assert.match(out(b.w), /STOPPED: database: not run \(you did not answer y\); nothing was made/);
  assert.equal(b.db.posts.length, 0);
  const n = dbWorld(t);
  assert.equal(await n.go({}, { ask: async (q) => (q.startsWith('Run these now') ? null : '') }), 3, out(n.w));
  assert.match(out(n.w), /no Terminal here to ask in/);
  assert.equal(n.db.posts.length, 0);
});

test('the organization, region and free limit come from his answers: stopped for under --no-prompt, asked in a Terminal and kept', async (t) => {
  const p = dbWorld(t);
  writeFileSync(p.answersFile, JSON.stringify({ ...JSON.parse(readFileSync(p.answersFile, 'utf8')), supabaseOrg: null, supabaseRegion: null, supabaseFreeLimit: null }));
  assert.equal(await p.go({ noPrompt: true }), 3, out(p.w));
  assert.match(out(p.w), /STOPPED: database: still to answer: supabaseOrg, supabaseRegion, supabaseFreeLimit\. Write them in /);
  assert.equal(JSON.parse(readFileSync(p.statePath, 'utf8')).stop.kind, 'answers');
  p.reset();
  assert.equal(await p.go(), 0, out(p.w));
  const kept = JSON.parse(readFileSync(p.answersFile, 'utf8'));
  assert.deepEqual([kept.supabaseOrg, kept.supabaseRegion, kept.supabaseFreeLimit], ['alphire', 'us-west-1', 2]);
  assert.deepEqual({ ...p.db.posts[0], db_pass: 'x' }, { name: 'pressplay', organization_slug: 'alphire', db_pass: 'x', region: 'us-west-1' });
});

test('an organization the token does not see is a FAILED that names the ones it does; a project name comes from the answers', async (t) => {
  const c = dbWorld(t, { answers: { supabaseOrg: 'nowhere' } });
  assert.equal(await c.go(), 1, out(c.w));
  assert.match(out(c.w), /FAILED: database: no Supabase organization named "nowhere" .*your token sees: alphire, side/);
  const named = dbWorld(t, { answers: { supabaseProjectName: 'press-play-db', supabaseOrg: 'Side Projects' } });
  assert.equal(await named.go(), 0, out(named.w));
  assert.equal(named.db.posts[0].name, 'press-play-db');
  assert.equal(named.db.posts[0].organization_slug, 'side');
});

test('a project that asks for no database skips the step', async (t) => {
  const c = makeWorld(t);
  c.seedAnswers();
  c.w.signinsMade = true; c.w.laneTokenMade = true; c.w.dopplerProject = true;
  assert.equal(await c.go(), 0, out(c.w));
  assert.match(out(c.w), /^database\s+already done \(pressplay asks for no database/m);
});

test('a read of the access token that fails for another reason is not reported as a missing token', async (t) => {
  const c = dbWorld(t, { db: { tokenReadError: 'Error: you must be signed in' } });
  assert.equal(await c.go(), 1, out(c.w));
  assert.match(out(c.w), /FAILED: database: could not read SUPABASE_ACCESS_TOKEN .*exit 1: Error: you must be signed in\); nothing was made/);
  assert.doesNotMatch(out(c.w), /no Supabase access token yet/);
  assert.equal(c.db.requests.length, 0);
});

test('a project found with another address stored is stored again; a failed start stops at once; a removed project is not there', async (t) => {
  const there = { ref: DB_REF, name: 'pressplay', organization_slug: 'alphire', status: 'ACTIVE_HEALTHY' };
  const moved = dbWorld(t, { db: { projects: [{ ...there }], statuses: ['ACTIVE_HEALTHY'] } });
  moved.db.secrets.set('pressplay/dev', new Map([['SUPABASE_URL', 'https://old-address.supabase.co'], ['SUPABASE_PUBLISHABLE_KEY', DB_PUB], ['SUPABASE_SECRET_KEY', DB_SECRET]]));
  assert.equal(await moved.go(), 0, out(moved.w));
  assert.equal(moved.stored().get('SUPABASE_URL'), `https://${DB_REF}.supabase.co`);
  assert.equal(moved.db.posts.length, 0);
  const failed = dbWorld(t, { db: { projects: [{ ...there, status: 'INIT_FAILED' }] } });
  assert.equal(await failed.go(), 1, out(failed.w));
  assert.match(out(failed.w), /FAILED: database: pressplay is in Alphire but Supabase says it is INIT_FAILED, so it will not come up/);
  assert.equal(failed.db.posts.length, 0);
  const removed = dbWorld(t, { db: { projects: [{ ...there, status: 'REMOVED' }] } });
  assert.equal(await removed.go(), 0, out(removed.w));
  assert.equal(removed.db.posts.length, 1, 'a removed project is not there, so a new one is made');
});

// --- The hosting step (SP-712) ----------------------------------------------
//
// Stand-ins for Vercel (a fetch) and Doppler. No real call is made.

const V_TOKEN = 'VERCEL-TOKEN-stand-in-31337';
const V_VALUES = { SITE_KEY: 'SITE-KEY-stand-in-24680', SITE_URL: 'https://stand-in-value.example.com' };

function hostWorld(t, { answers = {}, v = {} } = {}) {
  const world = makeWorld(t);
  world.seedAnswers();
  const raw = JSON.parse(readFileSync(world.answersFile, 'utf8'));
  const repo = raw.githubRepo;
  const [owner, repoName] = repo.split('/');
  writeFileSync(world.answersFile, JSON.stringify({ ...raw, needsVercel: true, vercelTeam: 'crew', vercelSettings: Object.keys(V_VALUES), ...answers }));
  world.w.signinsMade = true; world.w.laneTokenMade = true; world.w.dopplerProject = true;
  const state = {
    token: V_TOKEN, plan: 'hobby', projects: [], envs: {}, owners: [{ id: 7, slug: owner }],
    repos: [{ slug: repoName, namespace: owner, private: true, ownerType: 'user' }],
    secrets: { ...V_VALUES }, refuse: null, madeButFailed: false, dropEnv: false, dropLink: false,
    approve: 'n', team: 'crew', requests: [], posts: [],
    domains: {}, domainPosts: [], verifyCalls: 0, domainTaken: null, domainVerified: true, verifyOk: false, dns: { a: [], cname: [] }, lookups: [],
    ...v,
  };
  const reply = (status, body) => ({ status, text: async () => JSON.stringify(body) });
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    state.requests.push(`${method} ${u.pathname}`);
    if (init.headers?.Authorization !== `Bearer ${V_TOKEN}`) return reply(403, { error: { message: 'bad token' } });
    if (u.pathname === '/v2/teams') return reply(200, { teams: [{ id: 'team_1', slug: 'crew', name: 'Crew', billing: { plan: state.plan } }], pagination: { next: null } });
    if (u.pathname === '/v1/integrations/git-namespaces') return reply(200, state.owners);
    assert.equal(u.searchParams.get('teamId'), 'team_1', `${u.pathname} names the team`);
    if (u.pathname === '/v1/integrations/search-repo') return reply(200, { repos: state.repos });
    if (method === 'GET' && u.pathname === '/v10/projects') return reply(200, { projects: state.projects, pagination: { next: null } });
    const domainsOf = /^\/v9\/projects\/([^/]+)\/domains$/.exec(u.pathname);
    if (method === 'GET' && domainsOf) return reply(200, { domains: [...(state.domains[domainsOf[1]] ?? []), { name: 'pressplay.vercel.app', apexName: 'vercel.app', projectId: domainsOf[1], verified: true }], pagination: { next: null } }); // the project's own row is always there, last, and no row has an id
    const addTo = /^\/v10\/projects\/([^/]+)\/domains$/.exec(u.pathname);
    if (method === 'POST' && addTo) {
      const { name } = JSON.parse(init.body);
      state.domainPosts.push(name);
      if (state.domainHere) { state.domains[addTo[1]] = [...(state.domains[addTo[1]] ?? []), { name, apexName: name, verified: true }]; return reply(409, { error: { code: 'domain_already_in_use', message: 'already on this project', projectId: addTo[1] } }); }
      if (state.domainOdd) return reply(409, { error: { code: 'forbidden_domain', message: 'This domain may not be used.' } });
      if (state.domainTaken) return reply(409, { error: { code: 'domain_already_in_use', message: 'Cannot add it since it is already assigned to another project.', projectId: state.domainTaken } });
      const apexName = name.split('.').slice(-2).join('.');
      const row = { name, apexName, verified: state.domainVerified, verification: state.domainVerified ? [] : [{ type: 'TXT', domain: `_vercel.${apexName}`, value: `vc-domain-verify=${name},stand-in`, reason: 'pending' }] };
      state.domains[addTo[1]] = [...(state.domains[addTo[1]] ?? []), row];
      return reply(200, row);
    }
    if (method === 'POST' && /^\/v9\/projects\/[^/]+\/domains\/[^/]+\/verify$/.test(u.pathname)) {
      state.verifyCalls += 1;
      return reply(200, { verified: state.verifyOk });
    }
    if (method === 'GET' && /^\/v6\/domains\/[^/]+\/config$/.test(u.pathname)) {
      return reply(200, { misconfigured: true, recommendedIPv4: [{ rank: 1, value: ['76.76.21.21'] }], recommendedCNAME: [{ rank: 1, value: 'abc123.vercel-dns-017.com.' }] });
    }
    if (method === 'POST' && u.pathname === '/v11/projects') {
      const body = JSON.parse(init.body);
      state.posts.push(body);
      if (state.refuse) return reply(400, { error: { message: `${state.refuse}: ${init.body}` } });
      const made = { id: `prj_${state.posts.length}`, name: body.name, ...(state.dropLink ? {} : { link: { type: 'github', org: owner, repo: repoName } }) };
      state.projects.push(made);
      state.envs[made.id] = state.dropEnv ? [] : (body.environmentVariables ?? []).map(({ key, target, type }) => ({ key, target, type }));
      return state.madeButFailed ? reply(502, { error: { message: 'gateway timeout' } }) : reply(200, made);
    }
    const one = /^\/v9\/projects\/([^/]+)$/.exec(u.pathname);
    if (method === 'GET' && one) return reply(200, state.projects.find((p) => p.id === one[1]));
    const env = /^\/v10\/projects\/([^/]+)\/env$/.exec(u.pathname);
    if (method === 'GET' && env) return reply(200, { envs: state.envs[env[1]] ?? [] });
    return reply(404, { error: { message: `the stand-in does not know ${method} ${u.pathname}` } });
  };
  const run = (cmd, args, o = {}) => {
    if (cmd === 'doppler' && args[0] === 'secrets' && args[1] === 'get') {
      if (args[2] === 'SUPABASE_ACCESS_TOKEN') return { code: 0, out: 'supabase-stand-in', err: '' };
      if (args[2] === state.dopplerDown) return { code: 1, out: '', err: 'Doppler Error: you are not signed in' };
      const project = args[args.indexOf('--project') + 1];
      const v0 = args[2] === 'VERCEL_TOKEN' ? (project === 'pressplay' ? null : state.token) : project === 'pressplay' ? state.secrets[args[2]] : null;
      return v0 == null ? { code: 1, out: '', err: 'Could not find requested secret' } : { code: 0, out: v0, err: '' };
    }
    return world.run(cmd, args, o);
  };
  const ask = async (q) => {
    if (q.startsWith('Approve this charge')) return state.approve;
    if (q.startsWith('Which Vercel team')) return state.team;
    return q.startsWith('Run these now') ? 'y' : '';
  };
  const resolveDns = async (name) => { state.lookups.push(name); return state.dns; };
  const go = (more = {}, over = {}) => world.homeOpts(more, { run, fetch, ask, resolveDns, ...over });
  const saved = () => JSON.parse(readFileSync(world.statePath, 'utf8'));
  return { ...world, v: state, repo, link: { type: 'github', org: owner, repo: repoName }, fetch, go, saved };
}

test('hosting asked for, nothing to pay: the project is made with its repository and settings, all read back; a rerun makes nothing', async (t) => {
  const c = hostWorld(t);
  c.w.fail = 'copy'; // the setup is not merged, so a rerun comes back to the hosting step
  assert.equal(await c.go(), 1, out(c.w));
  assert.match(out(c.w), /FAILED: copy/);
  assert.equal(c.v.posts.length, 1);
  assert.deepEqual(c.v.posts[0], {
    name: 'pressplay', gitRepository: { type: 'github', repo: c.repo },
    environmentVariables: Object.entries(V_VALUES).map(([key, value]) => ({ key, value, type: 'sensitive', target: ['production'] })),
  });
  assert.match(out(c.w), /^hosting\s+cost: no charge: Crew is on Vercel's free Hobby plan/m);
  assert.match(out(c.w), /^hosting\s+made pressplay in Crew, connected to .*; SITE_KEY, SITE_URL set for the live site, all read back/m);
  assert.equal(c.saved().steps.find((s) => s.step === 'hosting').outcome, 'done');
  c.reset();
  assert.equal(await c.go(), 1, out(c.w));
  assert.equal(c.v.posts.length, 1, 'no second project');
  assert.match(out(c.w), /^hosting\s+already done \(pressplay in Crew, connected to /m);
});

test('no token or setting value reaches the output, the command lines or any file, even when Vercel echoes them in a refusal', async (t) => {
  for (const v of [{}, { refuse: 'invalid request' }]) {
    const c = hostWorld(t, { v });
    assert.equal(await c.go(), v.refuse ? 1 : 0, out(c.w));
    const files = [];
    const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) files.push(p); } };
    walk(c.w.dir);
    const everything = [out(c.w), c.w.calls.join('\n'), ...files.map((f) => readFileSync(f, 'utf8'))].join('\n');
    for (const s of [V_TOKEN, ...Object.values(V_VALUES)]) assert.ok(!everything.includes(s), `${s.slice(0, 10)}... leaked`);
    assert.equal(c.v.posts[0].environmentVariables[0].value, V_VALUES.SITE_KEY, 'the call did carry them');
    if (v.refuse) assert.match(out(c.w), /FAILED: hosting: Vercel refused .*answered 400: \(its words are left out/);
  }
});

test('a paid plan makes nothing until Dane approves the amount; with none written it always stops', async (t) => {
  const none = hostWorld(t, { v: { plan: 'pro', approve: 'y' } });
  assert.equal(await none.go(), 3, out(none.w));
  assert.match(out(none.w), /STOPPED: hosting: cost unknown, so it is not treated as free: .*vercelMonthlyCost/);
  assert.equal(none.saved().stop.kind, 'cost');
  const refused = hostWorld(t, { answers: { vercelMonthlyCost: 5 }, v: { plan: 'pro' } });
  assert.equal(await refused.go(), 3, out(refused.w));
  assert.equal(none.v.posts.length + refused.v.posts.length, 0);
  refused.v.approve = 'y';
  refused.reset();
  assert.equal(await refused.go(), 0, out(refused.w));
  assert.match(out(refused.w), /cost: \$5\.00 per month, charged by Vercel \(an estimate/);
  assert.equal(refused.v.posts.length, 1);
});

test('a missing token, and a repository Vercel cannot see, each stop with the page to open and make nothing', async (t) => {
  const noToken = hostWorld(t, { v: { token: null } });
  assert.equal(await noToken.go(), 3, out(noToken.w));
  assert.match(out(noToken.w), /STOPPED: hosting: there is no Vercel access token yet\. .*VERCEL_TOKEN in /);
  assert.equal(noToken.saved().stop.link, 'https://vercel.com/account/settings/tokens');
  assert.equal(noToken.v.requests.length, 0);
  for (const v of [{ repos: [] }, { owners: [] }]) {
    const c = hostWorld(t, { v });
    assert.equal(await c.go(), 3, out(c.w));
    assert.match(out(c.w), /STOPPED: hosting: Vercel cannot see the GitHub repository/);
    assert.deepEqual([c.saved().stop.kind, c.saved().stop.link, c.v.posts.length], ['paste', 'https://github.com/apps/vercel', 0]);
  }
});

test('a refusal that repeats no setting keeps Vercel\'s own words', async (t) => {
  const c = hostWorld(t);
  const refusing = async (url, init) => (init.method === 'POST' ? { status: 402, text: async () => JSON.stringify({ error: { message: 'a payment method is needed' } }) } : c.fetch(url, init));
  assert.equal(await c.go({}, { fetch: refusing }), 1, out(c.w));
  assert.match(out(c.w), /FAILED: hosting: Vercel refused .*answered 402: a payment method is needed/);
});

test('Doppler failing for another reason is said as itself, never as a missing token or setting', async (t) => {
  for (const name of ['VERCEL_TOKEN', 'SITE_URL']) {
    const c = hostWorld(t, { v: { dopplerDown: name } });
    assert.equal(await c.go(), 1, out(c.w));
    assert.match(out(c.w), new RegExp(`FAILED: hosting: reading ${name} from Doppler .* failed \\(exit 1: .*not signed in`));
    assert.equal(c.v.posts.length, 0);
  }
});

test('made but unanswered: FAILED, and the rerun finds it by its repository instead of making a second', async (t) => {
  const c = hostWorld(t, { v: { madeButFailed: true } });
  assert.equal(await c.go(), 1, out(c.w));
  assert.match(out(c.w), /FAILED: hosting: Vercel refused or did not finish .*502: gateway timeout/);
  c.v.madeButFailed = false;
  c.reset();
  assert.equal(await c.go(), 0, out(c.w));
  assert.equal(c.v.posts.length, 1);
  assert.match(out(c.w), /^hosting\s+already done/m);
});

test('a project that does not read back connected, or without its settings, is a FAILED, never a success line', async (t) => {
  for (const [v, said] of [[{ dropLink: true }, /does not read back as connected/], [{ dropEnv: true }, /SITE_KEY, SITE_URL did not read back/]]) {
    const c = hostWorld(t, { v });
    assert.equal(await c.go(), 1, out(c.w));
    assert.match(out(c.w), /FAILED: hosting: /);
    assert.match(out(c.w), said);
  }
});

test('a Vercel project already there is never changed: its missing settings are named, and a name another project holds is refused', async (t) => {
  const c = hostWorld(t);
  c.v.projects.push({ id: 'prj_own', name: 'made-by-hand', link: c.link });
  c.v.envs.prj_own = [{ key: 'SITE_KEY', target: ['production'] }];
  assert.equal(await c.go(), 3, out(c.w));
  assert.match(out(c.w), /STOPPED: hosting: made-by-hand in Crew is connected to .*its live site has no SITE_URL\. This setup never changes/);
  assert.equal(c.saved().stop.link, 'https://vercel.com/crew/made-by-hand/settings/environment-variables');
  const taken = hostWorld(t, { v: { projects: [{ id: 'prj_x', name: 'pressplay', link: { type: 'github', org: 'someone', repo: 'else' } }] } });
  assert.equal(await taken.go(), 1, out(taken.w));
  assert.match(out(taken.w), /FAILED: hosting: Vercel already has a project named pressplay in Crew, and it is not connected to/);
  for (const w of [c, taken]) assert.ok(w.v.requests.every((r) => r.startsWith('GET ')), 'read only');
});

test('Hobby with an organization\'s private repository, a setting Doppler lacks and an unknown team each fail before anything is made', async (t) => {
  const org = hostWorld(t);
  org.v.repos[0].ownerType = 'team';
  const lacks = hostWorld(t, { v: { secrets: { SITE_KEY: 'only-this-one' } } });
  const team = hostWorld(t, { answers: { vercelTeam: 'nowhere' } });
  for (const [c, said] of [[org, /Hobby plan, which does not deploy a private repository/], [lacks, /SITE_URL not in Doppler pressplay\/dev/], [team, /no Vercel team named "nowhere".*your token sees: crew/]]) {
    assert.equal(await c.go(), 1, out(c.w));
    assert.match(out(c.w), said);
    assert.equal(c.v.posts.length, 0);
  }
});

test('the team is his answer: stopped for under --no-prompt, asked in a Terminal and kept', async (t) => {
  const c = hostWorld(t, { answers: { vercelTeam: null } });
  assert.equal(await c.go({ noPrompt: true }, { ask: async () => null }), 3, out(c.w));
  assert.match(out(c.w), /STOPPED: hosting: still to answer: vercelTeam\. Write it in /);
  assert.equal(c.saved().stop.kind, 'answers');
  c.reset();
  assert.equal(await c.go(), 0, out(c.w));
  assert.equal(JSON.parse(readFileSync(c.answersFile, 'utf8')).vercelTeam, 'crew');
});

test('with no names listed, what the database step stored is copied, but never the database password', async (t) => {
  const db = { SUPABASE_URL: 'https://ref1.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'pub-stand-in', SUPABASE_SECRET_KEY: 'secret-stand-in', SUPABASE_DB_PASSWORD: 'password-stand-in' };
  // The database is already made and its keys stored, so its step has nothing to do but say so.
  const c = hostWorld(t, { answers: { vercelSettings: null, needsDatabase: true, supabaseOrg: 'org', supabaseRegion: 'us-west-1', supabaseFreeLimit: 2 }, v: { secrets: db } });
  const reply = (body) => ({ status: 200, text: async () => JSON.stringify(body) });
  const both = async (url, init) => {
    const u = new URL(url);
    if (u.host !== 'api.supabase.com') return c.fetch(url, init);
    assert.equal(init.method ?? 'GET', 'GET', 'the database is only read');
    if (u.pathname === '/v1/organizations') return reply([{ id: 'org', slug: 'org', name: 'Org' }]);
    if (u.pathname === '/v1/projects') return reply([{ id: 'ref1', ref: 'ref1', name: 'pressplay', organization_slug: 'org', status: 'ACTIVE_HEALTHY' }]);
    return reply({ slug: 'org', plan: 'free' });
  };
  assert.equal(await c.go({}, { fetch: both }), 0, out(c.w));
  assert.deepEqual(c.v.posts[0].environmentVariables.map((e) => e.key), ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY']);
  assert.ok(!JSON.stringify(c.v.posts).includes('password-stand-in'));
});

test('a project that asks for no Vercel project skips the step', async (t) => {
  const c = hostWorld(t, { answers: { needsVercel: false } });
  assert.equal(await c.go(), 0, out(c.w));
  assert.match(out(c.w), /^hosting\s+already done \(pressplay asks for no Vercel project/m);
  assert.equal(c.v.requests.length, 0);
});

// --- The domain step (SP-713) -----------------------------------------------

test('a domain asked for is attached and read back; records not set stop the run with them listed, and a rerun once they are set says done', async (t) => {
  const c = hostWorld(t, { answers: { domain: 'example.com' } });
  assert.equal(await c.go({ noPrompt: true }), 3, out(c.w));
  assert.deepEqual(c.v.domainPosts, ['example.com']);
  assert.match(out(c.w), /^domain\s+cost: no charge: attaching example\.com, a domain you already own/m);
  assert.match(out(c.w), /^domain\s+attaching example\.com to pressplay in Crew/m);
  assert.match(out(c.w), /^domain\s+  A record: name example\.com, value 76\.76\.21\.21$/m);
  assert.match(out(c.w), /STOPPED: domain: example\.com is attached, but the records are not set yet\. Your move, Dane \(a browser login at your registrar/);
  assert.deepEqual(c.saved().stop, { step: 'domain', kind: 'domain', why: c.saved().stop.why, commands: ['A record: name example.com, value 76.76.21.21'], link: null });
  c.v.dns = { a: ['76.76.21.21'], cname: [] };
  c.reset();
  assert.equal(await c.go({ noPrompt: true }), 0, out(c.w));
  assert.deepEqual(c.v.domainPosts, ['example.com'], 'not attached twice');
  assert.match(out(c.w), /^domain\s+already done \(example\.com is on pressplay in Crew and resolves to Vercel\)/m);
  assert.equal(c.saved().steps.find((s) => s.step === 'domain').outcome, 'skip');
});

test('a Terminal run prints the records and the rerun command; one already pointing at Vercel is attached and done in the same run', async (t) => {
  const c = hostWorld(t, { answers: { domain: 'photos.example.com' } });
  assert.equal(await c.go(), 3, out(c.w));
  assert.match(out(c.w), /CNAME record: name photos\.example\.com, value abc123\.vercel-dns-017\.com/);
  assert.match(out(c.w), /Rerun when it is done/);
  assert.match(out(c.w), /npm run onboard -- --project pressplay/);
  const ready = hostWorld(t, { answers: { domain: 'photos.example.com' }, v: { dns: { a: [], cname: ['ABC123.vercel-dns-017.com.'] } } });
  assert.equal(await ready.go(), 0, out(ready.w));
  assert.match(out(ready.w), /^domain\s+attached photos\.example\.com is on pressplay in Crew and resolves to Vercel, read back/m);
  assert.deepEqual(ready.v.lookups, ['photos.example.com']);
});

test('a domain Vercel has not verified lists its TXT proof and stops even when DNS already points at Vercel', async (t) => {
  const c = hostWorld(t, { answers: { domain: 'example.com' }, v: { domainVerified: false, dns: { a: ['76.76.21.21'], cname: [] } } });
  assert.equal(await c.go({ noPrompt: true }), 3, out(c.w));
  assert.match(out(c.w), /Vercel has not verified it yet/);
  assert.match(out(c.w), /TXT record: name _vercel\.example\.com, value vc-domain-verify=example\.com,stand-in/);
  assert.equal(c.v.verifyCalls, 1, 'Vercel was asked to check again');
  c.v.domains.prj_1[0].verified = true;
  c.v.domains.prj_1[0].verification = [];
  c.reset();
  assert.equal(await c.go({ noPrompt: true }), 0, out(c.w));
});

test('a domain on another Vercel project is refused by name, and nothing is moved', async (t) => {
  const other = { id: 'prj_other', name: 'other-site', link: { type: 'github', org: 'someone', repo: 'else' } };
  const c = hostWorld(t, { answers: { domain: 'example.com' }, v: { domainTaken: 'prj_other', projects: [other] } });
  assert.equal(await c.go({ noPrompt: true }), 1, out(c.w));
  assert.match(out(c.w), /FAILED: domain: example\.com is already on the Vercel project other-site; nothing was moved or changed/);
  assert.deepEqual(c.v.domains, {}, 'no domain was attached anywhere');
  assert.ok(c.v.requests.every((r) => r.startsWith('GET ') || r === 'POST /v11/projects' || r.endsWith('/domains')), c.v.requests.join(', '));
  assert.equal(c.v.requests.filter((r) => /DELETE|PATCH|PUT/.test(r)).length, 0);
});

test('a 409 for a reason other than another project passes Vercel\'s own words on', async (t) => {
  const c = hostWorld(t, { answers: { domain: 'example.com' }, v: { domainOdd: true } });
  assert.equal(await c.go({ noPrompt: true }), 1, out(c.w));
  assert.match(out(c.w), /Vercel refused to attach example\.com: .*This domain may not be used/);
  assert.doesNotMatch(out(c.w), /already on/);
});

test('a 409 naming this very project means it is attached: the step carries on', async (t) => {
  const c = hostWorld(t, { answers: { domain: 'example.com' }, v: { domainHere: true } });
  await c.go({ noPrompt: true });
  assert.doesNotMatch(out(c.w), /FAILED: domain/);
  assert.doesNotMatch(out(c.w), /does not read back/);
});

test('no domain answered, or no Vercel project to attach it to: the step is skipped and Vercel is not asked about domains', async (t) => {
  const none = hostWorld(t);
  assert.equal(await none.go(), 0, out(none.w));
  assert.match(out(none.w), /^domain\s+already done \(pressplay names no domain/m);
  const noVercel = hostWorld(t, { answers: { domain: 'example.com', needsVercel: false } });
  assert.equal(await noVercel.go(), 0, out(noVercel.w));
  assert.match(out(noVercel.w), /^domain\s+already done \(pressplay has no Vercel project to attach example\.com to/m);
  for (const c of [none, noVercel]) assert.ok(!c.v.requests.some((r) => /domains/.test(r)));
});

test('a text that is not a domain name fails the answers step, naming it', async (t) => {
  const c = hostWorld(t, { answers: { domain: 'https://example.com/shop' } });
  assert.equal(await c.go({ noPrompt: true }), 1, out(c.w));
  assert.match(out(c.w), /"domain" must be a plain domain name such as example\.com/);
  assert.equal(c.v.requests.length, 0);
});

test('SP-714: the database and hosting rows come in the order the wizard raises their stops', () => {
  const rows = yourSteps({ slug: 'pp', trackerUrl: 'http://t', answers: { needsDatabase: true, needsVercel: true, domain: 'x.com' } });
  const src = readFileSync(new URL('./onboard.mjs', import.meta.url), 'utf8');
  const lines = src.split('\n');
  const at = (re, from = 0) => { const i = lines.findIndex((l, n) => n >= from && re.test(l)); assert.ok(i >= 0, String(re)); return i; };
  const ids = rows.map((r) => r.id);
  const before = (a, b) => assert.ok(ids.indexOf(a) < ids.indexOf(b), `${a} before ${b}`);
  const db = at(/^\s*step = 'database';/);
  const dbCost = at(/gate\(step, async \(\) => databaseCost/, db);
  const dbKeys = at(/commands: block/, dbCost);
  assert.ok(dbCost < dbKeys);
  before('database-cost', 'database-keys');
  const host = at(/^\s*step = 'hosting';/);
  const hostCost = at(/gate\(step, async \(\) => hostingCost/, host);
  const hostEnv = at(/environment-variables/, hostCost);
  assert.ok(hostCost < hostEnv);
  before('hosting-cost', 'hosting-env');
});
