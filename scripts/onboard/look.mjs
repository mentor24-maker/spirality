#!/usr/bin/env node
/**
 * Step 0 of setting up a project on Spirality: look before touching
 * anything (docs/onboarding/SETUP_REVIEW.md, part 3). Read only.
 *
 *   npm run onboard:look -- --answers <path to answers file> [--no-check]
 *   npm run onboard:look -- --project <slug> [--no-check]
 *
 * `--project <slug>` (`--product`, its old name, still works) reads
 * `<logDir>/onboard/<slug>.answers.json`, the
 * tracker home's log folder (lib/onboardAnswers.mjs). Run it from the
 * tracker home's own folder (the project whose settings file sets
 * `trackerPort`, today Spirality), on the Mini; the npm script runs it
 * under that project's Doppler project, for its hand-run tracker sign-in.
 *
 * It prints one row per thing it checked, each naming what it checked and
 * ending `ready`, `will do` (the setup does it later), `noted: <why>` (a
 * known limit, said plainly, that stops nothing), `BLOCKED: <why>` or
 * `could not tell: <why>`. A check that could not run is never `ready`.
 *
 *   GitHub   the repository exists; this Mac's gh can push to it; whether
 *            GitHub will protect its main branch (`not protected` is fine).
 *            GitHub's "403 Upgrade to GitHub Pro or make this repository
 *            public" (a private repository on the Free plan) is `noted`, not
 *            BLOCKED: main is not locked, the loop's merge gate still needs a
 *            green verify, and a later run locks it once GitHub allows.
 *            An empty repository (no commit, no branch) is `will do`: the
 *            setup's start step makes its first commit (SP-154), and the
 *            Node and check rows say they wait for it; its protect row asks
 *            GitHub's rulesets, which answer with no branch, so the plan's
 *            refusal shows up front, not at the last step.
 *   The Mini the checkout folder (absent, or on a clean main of the right
 *            repository); this Mac's Node against what the project needs;
 *            `claude` and `doppler` signed in (`claude` by the lanes' long-lived
            token from Doppler when this run carries it, SP-389).
 *   Tracker  reachable at the tracker home's trackerApiUrl; whether the
 *            project, its prefix and its `<slug> …` loop sign-ins exist;
 *            that the prefix is not another project's; the operator found
 *            by name.
 *   Doppler  whether the project's Doppler project and config exist.
 *   Release  the Spirality release the project's lanes will run (SP-387):
 *            `ready` when one is named for it, `will do` when none is but one
 *            has been cut (the setup's lanes step names the newest), BLOCKED
 *            when none has ever been cut (`npm run release -- cut`).
 *   Bus      where the pipeline watchdogs will post: the project's bus, or,
 *            with none, a plain line that they have nowhere to post.
 *   Check    the project's own check, run on a clean scratch clone of its
 *            main branch (pass or fail, last lines shown). `--no-check`
 *            skips it, and says so as "could not tell".
 *
 * Writes nothing anywhere: every tracker call is a GET, every gh, git,
 * doppler and claude command only reads, and the scratch clone lives in a
 * temporary folder that is removed afterwards. The project's check runs
 * there with a short list of plain environment variables, never this
 * process's Doppler keys. No token or email is ever printed.
 *
 * Before the rows, one `look: warning:` line per old field name the tracker
 * home's settings file still uses (`productSlug` for `projectSlug`, SP-130;
 * `loadHome`). A warning is never a row: it never makes one BLOCKED and
 * never changes the exit code.
 *
 * Exit 0 when nothing is BLOCKED and nothing is unknown, 3 when something
 * is BLOCKED, 1 when it could not tell (or the answers file is not usable).
 */
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findConfigFile, loadProjectConfig, oldNameWarning, ProjectConfigError } from '../../lib/projectConfig.mjs';
import { AnswersError, answersFile, expandHome, loadAnswers, nodeMeets, parseNodeNeed } from '../../lib/onboardAnswers.mjs';
import { compareRepo, normalRepo, projectEditUrl } from '../lib/repoCheck.mjs';
import { CLAUDE_ACCOUNT_SWITCH_KEY, claudeAccountKey } from '../lib/claudeAccount.mjs';
import { trackerTokenEnv } from '../tracker/apiTracker.mjs';
import { seatsForConfig } from '../../tracker/signins.mjs';
import { STARTER_CHECK, starterNode } from '../../lib/onboardStarter.mjs';
import { CUT_A_RELEASE } from '../../lib/onboardLanes.mjs';
import { readReleaseTags, releaseRemote } from '../../lib/releases.mjs';

export const READY = 'ready';
export const WILL_DO = 'will do';
export const BLOCKED = 'blocked';
export const UNKNOWN = 'unknown';
/** A known limit, said in plain words, that stops nothing (a private repository GitHub will not protect). */
export const NOTED = 'noted';

const row = (item, verdict, why, detail = []) => ({ item, verdict, why, detail });

/** One row as printed: what was checked, then its verdict. */
export function formatRow(r) {
  const head = {
    [READY]: `ready (${r.why})`,
    [WILL_DO]: `will do (${r.why})`,
    [NOTED]: `noted: ${r.why}`,
    [BLOCKED]: `BLOCKED: ${r.why}`,
    [UNKNOWN]: `could not tell: ${r.why}`,
  }[r.verdict];
  if (!head) throw new Error(`a look row has an unknown verdict "${r.verdict}"`);
  return [`${r.item}: ${head}`, ...r.detail.map((line) => `      | ${line}`)].join('\n');
}

/** 3 when anything is BLOCKED, else 1 when anything could not be told, else 0. */
export function exitCodeFor(rows) {
  if (rows.some((r) => r.verdict === BLOCKED)) return 3;
  if (rows.some((r) => r.verdict === UNKNOWN)) return 1;
  return 0;
}

/** The closing line, matching exitCodeFor. */
export function summaryLine(rows) {
  const count = (v) => rows.filter((r) => r.verdict === v).length;
  const code = exitCodeFor(rows);
  if (code === 3) return `look: ${count(BLOCKED)} BLOCKED (above). Nothing should be set up until they are cleared.`;
  if (code === 1) return `look: nothing BLOCKED, but ${count(UNKNOWN)} could not be told (above), so this is not a clean bill.`;
  const noted = count(NOTED);
  return `look: nothing is BLOCKED. ${count(WILL_DO)} item(s) the setup will do, ${count(READY)} already ready${noted ? `, ${noted} noted (above)` : ''}.`;
}

/** Terminal colour and cursor codes, which a test runner prints and a log should not keep. */
const ANSI = /\u001b\[[0-9;?]*[ -\/]*[@-~]/g;

/** The last `n` non-empty lines of a command's output, colour codes removed. */
export function lastLines(text, n) {
  return String(text ?? '').replace(ANSI, '').split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).slice(-n);
}

/** A failed `gh api` call's HTTP status and message, from its JSON body or its "(HTTP 404)" line. */
export function ghApiFailure(r) {
  let body = null;
  try { body = JSON.parse(r.stdout); } catch { body = null; }
  const fromLine = /\(HTTP (\d{3})\)/.exec(r.stderr ?? '');
  const status = Number(body?.status) || (fromLine ? Number(fromLine[1]) : null);
  const message = body?.message || lastLines(r.stderr, 1)[0] || `gh exited ${r.status}`;
  return { status, message };
}

// --- GitHub -------------------------------------------------------------

/** The logins this Mac's gh may make a repository under: its own and its organisations'. Null when unreadable. */
export function makeOwners(run) {
  const me = run('gh', ['api', 'user', '--jq', '.login']);
  if (me.error || me.status !== 0 || !String(me.stdout).trim()) return null;
  const orgs = run('gh', ['api', 'user/orgs', '--jq', '.[].login']);
  if (orgs.error || orgs.status !== 0) return null;
  const names = String(orgs.stdout).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return [String(me.stdout).trim(), ...names];
}

/**
 * `gh repo view` -> the repository row, the push row, and what later checks need.
 *
 * `make` (the setup's own `repo` step makes a missing repository) is
 * `{ visibility, owners }`: `owners` is the logins this Mac's gh may make a
 * repository under (its own sign-in and its organisations), or null when
 * they could not be read. Without `make`, a missing repository is BLOCKED.
 */
export function readRepo(r, repo, { make = null } = {}) {
  const item = `GitHub: repository ${repo}`;
  const pushItem = "GitHub: this Mac's gh can push to it";
  if (r.error) {
    const why = `could not run gh (${r.error.code || r.error.message}); is the GitHub command line installed?`;
    return { rows: [row(item, UNKNOWN, why), row(pushItem, UNKNOWN, why)], info: null };
  }
  if (r.status !== 0) {
    const said = lastLines(r.stderr, 1)[0] || `gh exited ${r.status}`;
    if (/could not resolve to a repository/i.test(said) && make) {
      const owner = String(repo).split('/')[0];
      const visibility = make.visibility ?? 'private';
      if (!make.owners) {
        return { rows: [row(item, UNKNOWN, `GitHub has no such repository, and which owners this Mac's gh may make one under could not be read`), row(pushItem, UNKNOWN, 'no repository to push to')], info: null };
      }
      if (!make.owners.some((o) => o.toLowerCase() === owner.toLowerCase())) {
        return {
          rows: [row(item, BLOCKED, `GitHub has no such repository, and "${owner}" is not an owner this Mac's gh can make one under (it can use: ${make.owners.join(', ') || 'none'})`), row(pushItem, UNKNOWN, 'no repository to push to')],
          info: null,
        };
      }
      return {
        rows: [row(item, WILL_DO, `GitHub has no such repository; the setup's repo step makes it, empty and ${visibility}, under ${owner}`), row(pushItem, WILL_DO, 'the owner of the repository it makes can push to it')],
        info: { branch: null, visibility, permission: 'ADMIN', willMake: true },
      };
    }
    if (/could not resolve to a repository/i.test(said)) {
      return {
        rows: [row(item, BLOCKED, `GitHub has no such repository, or this Mac's gh cannot see it (${said})`), row(pushItem, UNKNOWN, 'no repository to push to')],
        info: null,
      };
    }
    return { rows: [row(item, UNKNOWN, said), row(pushItem, UNKNOWN, said)], info: null };
  }
  let info;
  try { info = JSON.parse(r.stdout); } catch { info = null; }
  if (!info || typeof info !== 'object') {
    const why = 'gh answered, but not with the repository\'s details';
    return { rows: [row(item, UNKNOWN, why), row(pushItem, UNKNOWN, why)], info: null };
  }
  const branch = info.defaultBranchRef?.name || null;
  const visibility = String(info.visibility || 'unknown').toLowerCase();
  const permission = String(info.viewerPermission || 'NONE').toUpperCase();
  const rows = [row(item, READY, `exists, ${visibility}, main branch ${branch ?? '(none: the repository is empty)'}`)];
  rows.push(['ADMIN', 'MAINTAIN', 'WRITE'].includes(permission)
    ? row(pushItem, READY, `its permission is ${permission.toLowerCase()}`)
    : row(pushItem, BLOCKED, `its permission is ${permission.toLowerCase()}; pushing needs write, and protecting main needs admin`));
  return { rows, info: { branch, visibility, permission } };
}

/**
 * GitHub refusing to protect a branch because of the repository's plan: a
 * private repository on GitHub Free ("Upgrade to GitHub Pro or make this
 * repository public to enable this feature."). Held to the 403 and that
 * message, so no other refusal is taken for it (DOCTRINE: a step that fails
 * says so).
 */
export function planRefusesProtection({ status, message } = {}) {
  return status === 403 && /upgrade to github pro|make this repository public/i.test(String(message ?? ''));
}

/** What the look and the protect step say when GitHub's plan will not protect `branch`. */
export function planNote(branch, message) {
  return `GitHub will not lock ${branch} on this repository's plan, a private repository on GitHub Free ("${message}"). `
    + `The loop's merge gate still merges only a pull request whose verify is green; only a direct push to ${branch} goes unchecked. `
    + `Making the repository public, or GitHub Pro (a billing screen), lets a later run of the setup lock it`;
}

/** `gh api repos/<repo>/branches/<branch>/protection` -> the protection row. */
export function readProtection(r, branch) {
  const item = `GitHub: protecting ${branch}`;
  if (r.error) return row(item, UNKNOWN, `could not run gh (${r.error.code || r.error.message})`);
  if (r.status === 0) {
    let body;
    try { body = JSON.parse(r.stdout); } catch { body = null; }
    if (!body) return row(item, UNKNOWN, 'GitHub answered, but not with the protection settings');
    const checks = [
      ...(body.required_status_checks?.contexts ?? []),
      ...(body.required_status_checks?.checks ?? []).map((c) => c.context),
    ];
    const named = [...new Set(checks)];
    return named.includes('verify')
      ? row(item, READY, `already protected; required checks: ${named.join(', ')}`)
      : row(item, WILL_DO, `protected, but "verify" is not a required check${named.length ? ` (it requires ${named.join(', ')})` : ''}; the setup makes it one once verify passes on ${branch}`);
  }
  const { status, message } = ghApiFailure(r);
  if (status === 404 && /not protected/i.test(message)) {
    return row(item, WILL_DO, `not protected yet, which is fine; the setup protects it once verify passes on ${branch}`);
  }
  if (status === 404 && /branch not found/i.test(message)) return row(item, BLOCKED, `GitHub has no branch ${branch}`);
  if (planRefusesProtection({ status, message })) return row(item, NOTED, planNote(branch, message));
  return row(item, UNKNOWN, `GitHub answered ${status ?? 'with an error'}: ${message}`);
}

/**
 * `gh api repos/<repo>/rulesets` on an empty repository -> the protection
 * row. With no branch there is no branch protection to read, but the
 * rulesets answer anyway, and give the same plan 403 (SP-382), so a private
 * repository on GitHub Free is told now, not at the setup's last step.
 */
export function readEmptyProtection(r) {
  const item = 'GitHub: protecting main';
  if (r.error) return row(item, UNKNOWN, `could not run gh (${r.error.code || r.error.message})`);
  if (r.status === 0) return row(item, WILL_DO, `the repository is empty, so there is no main yet; it waits for the first commit the setup's start step makes, then the protect step protects main once verify passes on it`);
  const { status, message } = ghApiFailure(r);
  if (planRefusesProtection({ status, message })) return row(item, NOTED, planNote('main', message));
  return row(item, UNKNOWN, `GitHub answered ${status ?? 'with an error'} asking for the repository's rulesets: ${message}`);
}

// --- The Mini -------------------------------------------------------------

/** Two folder paths, written alike once trailing slashes go. */
function sameSpelling(a, b) {
  const trim = (p) => String(p).replace(/\/+$/, '') || '/';
  return trim(a) === trim(b);
}

/**
 * Two folder paths that are the same folder on this disk: symlinks such as
 * /tmp -> /private/tmp resolved, and the capitals the disk keeps rather than
 * the ones typed (macOS's disk ignores case; git prints the disk's spelling,
 * so `~/WebApps/Normie` and git's `.../normie` are one folder).
 * `realpathSync.native` is the one that returns the disk's capitals.
 */
export function samePathOnDisk(a, b) {
  const real = (p) => { try { return realpathSync.native(p); } catch { return p; } };
  return sameSpelling(real(a), real(b));
}

/** An address with any `user:token@` sign-in part taken out, whatever the host. */
export function withoutSignIn(address) {
  return String(address ?? '').replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, '$1');
}

/** What git says when HEAD names no commit yet (an empty clone). */
const UNBORN_HEAD = /ambiguous argument 'HEAD'|unknown revision|bad revision 'HEAD'/i;

/**
 * The checkout folder: absent (will do), or a clean `branch` of `repo`
 * whose top folder is the folder itself, so a folder inside some other
 * checkout cannot pass on that checkout's answers.
 */
export function readCheckout({ dir, present, head, top, origin, porcelain }, { repo, branch, samePath = sameSpelling }) {
  const item = `Mini: checkout ${dir}`;
  if (!present) return row(item, WILL_DO, 'absent; the setup clones it');
  const broke = [head, top, origin, porcelain].find((r) => r.error);
  if (broke) return row(item, UNKNOWN, `could not run git (${broke.error.code})`);
  // The top folder first: it answers in an empty clone too, where HEAD names
  // no commit yet and `rev-parse --abbrev-ref HEAD` fails.
  if (top.status !== 0) {
    if (/not a git repository/i.test(top.stderr ?? '')) return row(item, BLOCKED, 'the folder is there but is not a git checkout; move it aside or name another folder in checkoutDir');
    return row(item, UNKNOWN, lastLines(top.stderr, 1)[0] || `git rev-parse --show-toplevel exited ${top.status}`);
  }
  const topDir = top.stdout.trim();
  if (!samePath(topDir, dir)) return row(item, BLOCKED, `the folder is inside the checkout at ${topDir}, not a checkout of its own; name a folder of its own in checkoutDir`);
  if (origin.status !== 0) return row(item, BLOCKED, 'the checkout has no "origin" remote, so it is not known to be this repository');
  const remote = origin.stdout.trim();
  // The repository name only, never the raw address: an origin can carry a
  // sign-in token (https://x-access-token:<token>@github.com/...), and a
  // secret never reaches a log (CLAUDE.md rule 4).
  if (normalRepo(remote) !== normalRepo(repo)) {
    const shown = normalRepo(withoutSignIn(remote));
    return row(item, BLOCKED, `it is a checkout of ${shown || 'a repository whose address could not be read'}, not ${repo}`);
  }
  if (porcelain.status !== 0) return row(item, UNKNOWN, lastLines(porcelain.stderr, 1)[0] || `git status exited ${porcelain.status}`);
  if (head.status !== 0) {
    // Only git's unborn-HEAD message means an empty clone; anything else is
    // a git failure this look cannot read past.
    if (!UNBORN_HEAD.test(head.stderr ?? '')) return row(item, UNKNOWN, lastLines(head.stderr, 1)[0] || `git rev-parse --abbrev-ref HEAD exited ${head.status}`);
    return row(item, BLOCKED, `it is a checkout of ${repo} with no commit on it yet (an empty clone), not a clean ${branch ?? 'main branch'}; move it aside and the setup clones it again`);
  }
  const onBranch = head.stdout.trim();
  if (!branch) {
    return row(item, UNKNOWN, `which branch is main is not known, because the GitHub row could not read it; the checkout is on ${onBranch}`);
  }
  if (onBranch !== branch) return row(item, BLOCKED, `it is on branch ${onBranch}, not ${branch}`);
  const changes = lastLines(porcelain.stdout, Infinity).length;
  if (changes) return row(item, BLOCKED, `it has ${changes} uncommitted change(s); a loop's checkout must be a clean ${onBranch}`);
  return row(item, READY, `a clean ${onBranch} of ${repo}`);
}

/**
 * What the project says it needs of Node: the answers' nodeVersion, else
 * its `.nvmrc`, else its package.json's `engines.node`, read from `root`
 * (the scratch clone, or the checkout). `{ need, source }`, need null when
 * none is written or it cannot be read.
 */
export function nodeNeedOf(answers, readText, root) {
  if (answers.nodeVersion) return { need: parseNodeNeed(answers.nodeVersion), source: 'the answers file', text: answers.nodeVersion };
  if (!root) return { need: null, source: null, text: null };
  const nvmrc = readText(join(root, '.nvmrc'));
  if (nvmrc != null && nvmrc.trim()) return { need: parseNodeNeed(nvmrc.trim()), source: 'its .nvmrc', text: nvmrc.trim() };
  const pkg = readText(join(root, 'package.json'));
  if (pkg != null) {
    let engines = null;
    try { engines = JSON.parse(pkg)?.engines?.node ?? null; } catch { engines = null; }
    if (typeof engines === 'string' && engines.trim()) return { need: parseNodeNeed(engines), source: 'its package.json engines.node', text: engines.trim() };
  }
  return { need: null, source: null, text: null };
}

export function readNode(version, found, { looked }) {
  const item = "Mini: Node";
  if (!found.text) {
    return row(item, UNKNOWN, looked
      ? `the project names no Node version (no .nvmrc, no engines.node); write one in the answers' "nodeVersion" (this Mac runs ${version})`
      : `nothing to read the project's Node version from (no checkout, no clone); write one in the answers' "nodeVersion" (this Mac runs ${version})`);
  }
  if (!found.need) return row(item, UNKNOWN, `${found.source} says "${found.text}", which this cannot read as a version`);
  const meets = nodeMeets(version, found.need);
  if (meets == null) return row(item, UNKNOWN, `this Mac's Node version "${version}" cannot be read as a version, so whether it meets ${found.text} (from ${found.source}) is not known`);
  return meets
    ? row(item, READY, `this Mac runs ${version}; the project needs ${found.text}, from ${found.source}`)
    : row(item, BLOCKED, `this Mac runs ${version}, but the project needs ${found.text}, from ${found.source}`);
}

/**
 * The Node row for an empty repository whose answers name no nodeVersion:
 * the start step writes this Mac's major version into the first commit
 * (lib/onboardStarter.mjs), which this Mac meets by its making.
 */
export function readStarterNode(version) {
  const item = 'Mini: Node';
  const node = starterNode(null, version);
  if (!node) return row(item, UNKNOWN, `the repository is empty and the answers name no "nodeVersion", and this Mac's Node version "${version}" cannot be read to write one; write one in the answers' "nodeVersion"`);
  return row(item, WILL_DO, `the repository is empty; the start step's first commit names Node ${node.engine} (.nvmrc ${node.major}), from this Mac's ${version}`);
}

/**
 * Whether the lanes' Claude is signed in. The lanes sign in with the
 * long-lived token `claude setup-token` makes, kept in Doppler as
 * CLAUDE_CODE_OAUTH_TOKEN (scripts/loop_runner.sh): when this run's
 * environment carries it (the npm script runs under Doppler), that is the
 * lanes' sign-in, and no keychain is needed. Without it, `claude auth
 * status` answers; over ssh it reads `loggedIn: false` even when the Mini's
 * own session is signed in, because an ssh session cannot read the Mini's
 * keychain, so that answer names the cause and the fix. Never prints the
 * token or the account's email.
 */
export function readClaude(r, { token = null, ssh = false, key = CLAUDE_TOKEN_KEY, account = null, note = null } = {}) {
  const item = 'Mini: claude signed in';
  if (typeof token === 'string' && token.trim()) {
    return row(item, READY, account
      ? `signed in by the lanes' long-lived token from Doppler for account ${account}, ${key}`
      : `signed in by the lanes' long-lived token from Doppler, ${key}${note ? ` (${note})` : ''}`);
  }
  if (!r) return row(item, UNKNOWN, 'claude auth status was not asked');
  if (r.error) return row(item, UNKNOWN, `could not run claude (${r.error.code || r.error.message})`);
  let s;
  try { s = JSON.parse(r.stdout); } catch { s = null; }
  if (!s || typeof s.loggedIn !== 'boolean') return row(item, UNKNOWN, `claude auth status answered ${r.status}, not with a sign-in state`);
  if (s.loggedIn) return row(item, READY, `signed in${s.authMethod ? `, by ${s.authMethod}` : ''}`);
  return ssh
    ? row(item, BLOCKED, `not signed in, as this ssh session sees it: the sign-in may be in the Mini's keychain, which an ssh session cannot read. The fix is the lanes' long-lived token: \`claude setup-token\` on the Mini (a browser login), stored as ${CLAUDE_TOKEN_KEY} in Doppler with scripts/claude_token_to_doppler.sh`)
    : row(item, BLOCKED, `not signed in: \`claude auth login\` on the Mini (a browser login), or the lanes' long-lived token: \`claude setup-token\`, stored as ${CLAUDE_TOKEN_KEY} in Doppler`);
}

/** The Doppler key the lanes' long-lived Claude sign-in lives under (scripts/loop_runner.sh). */
export const CLAUDE_TOKEN_KEY = 'CLAUDE_CODE_OAUTH_TOKEN';

/**
 * Which token this run's environment carries (SP-583), the way the runner
 * picks one (scripts/loop_runner.sh): the account the switch names, else the
 * plain key. Returns `{ token, key, account, note }`; `note` says a switch
 * that could not be followed. Never prints a value.
 */
export function pickClaudeToken(env) {
  const plain = env[CLAUDE_TOKEN_KEY] || null;
  const sw = (env[CLAUDE_ACCOUNT_SWITCH_KEY] || '').trim();
  if (!sw) return { token: plain, key: CLAUDE_TOKEN_KEY, account: null, note: null };
  const key = claudeAccountKey(sw);
  if (!key) return { token: plain, key: CLAUDE_TOKEN_KEY, account: null, note: `${CLAUDE_ACCOUNT_SWITCH_KEY} is not a plain account name` };
  if (env[key]) return { token: env[key], key, account: sw, note: null };
  return { token: plain, key: CLAUDE_TOKEN_KEY, account: null, note: `${CLAUDE_ACCOUNT_SWITCH_KEY} names account ${sw} but ${key} is not stored` };
}

/** Whether this process runs in an ssh session (sshd sets these). */
export function inSsh(env) {
  return Boolean(env && (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY));
}

/** `doppler me --json` -> signed in or not. Prints only the workplace name. */
export function readDopplerMe(r) {
  const item = 'Mini: doppler signed in';
  if (r.error) return row(item, UNKNOWN, `could not run doppler (${r.error.code || r.error.message})`);
  let me;
  try { me = JSON.parse(r.stdout); } catch { me = null; }
  if (r.status === 0 && me && typeof me === 'object' && !me.error) {
    return row(item, READY, `signed in${me.workplace?.name ? ` to ${me.workplace.name}` : ''}`);
  }
  const said = (me && me.error) || lastLines(r.stderr, 1)[0] || `doppler exited ${r.status}`;
  return /log ?in|unauthori[sz]ed|invalid token/i.test(said)
    ? row(item, BLOCKED, `not signed in: \`doppler login\` on the Mini (a browser login) (${said})`)
    : row(item, UNKNOWN, said);
}

// --- Doppler -------------------------------------------------------------

/** The setting (kept in Doppler, never in this repository) that says how many projects the workplace may hold. */
export const DOPPLER_LIMIT_KEY = 'DOPPLER_PROJECT_LIMIT';

/** The limit from the setting: a whole number above 0, or null when it is absent or unreadable. */
export function dopplerLimitFrom(env) {
  const text = String((env && env[DOPPLER_LIMIT_KEY]) ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return n > 0 ? n : null;
}

export function readDoppler(projectsRun, configsRun, { project, config, limit = null }) {
  const pItem = `Doppler: project ${project}`;
  const cItem = `Doppler: config ${project}/${config}`;
  const fail = (r) => (r.error ? `could not run doppler (${r.error.code || r.error.message})` : lastLines(r.stderr, 1)[0] || `doppler exited ${r.status}`);
  const parse = (r) => { try { return JSON.parse(r.stdout); } catch { return null; } };
  const ran = !projectsRun.error && projectsRun.status === 0;
  const projects = ran ? parse(projectsRun) : null;
  if (!Array.isArray(projects)) {
    const why = ran ? 'doppler answered, but not with a list of projects' : fail(projectsRun);
    return [row(pItem, UNKNOWN, why), row(cItem, UNKNOWN, why)];
  }
  if (!projects.some((p) => p.slug === project || p.name === project)) {
    const made = 'made with its project';
    if (!Number.isInteger(limit) || limit <= 0) {
      return [row(pItem, WILL_DO, `absent; made at the setup's secret-store step (the look could not tell whether the workplace has a free place: ${DOPPLER_LIMIT_KEY} is not set and Doppler does not report its limit)`), row(cItem, WILL_DO, made)];
    }
    if (projects.length >= limit) {
      return [
        row(pItem, BLOCKED, `absent, and the workplace holds ${projects.length} of ${limit} projects, so there is no free place: remove an unused Doppler project, or raise the limit (a billing screen, Dane's call)`),
        row(cItem, WILL_DO, made),
      ];
    }
    return [row(pItem, WILL_DO, `absent; made at the setup's secret-store step (${projects.length} of ${limit} places used)`), row(cItem, WILL_DO, made)];
  }
  const configs = !configsRun || configsRun.error || configsRun.status !== 0 ? null : parse(configsRun);
  if (!Array.isArray(configs)) {
    return [row(pItem, READY, 'exists'), row(cItem, UNKNOWN, configsRun ? fail(configsRun) : 'its configs were not read')];
  }
  return [
    row(pItem, READY, 'exists'),
    configs.some((c) => c.name === config) ? row(cItem, READY, 'exists') : row(cItem, WILL_DO, `absent (it has ${configs.map((c) => c.name).join(', ') || 'none'}); made at the setup's secret-store step`),
  ];
}

// --- Tracker -------------------------------------------------------------

/**
 * The tracker rows, from four GETs (`/me`, `/projects`, `/search`,
 * `/people`). `get(path)` answers `{ status, json }` or throws when the
 * tracker does not answer. `seatNames` are the project's loop sign-ins.
 */
export async function trackerRows({ get, apiUrl, pageUrl, answers, operatorName, seatNames, hasToken }) {
  const reach = `Tracker: reachable at ${apiUrl}`;
  const projectItem = `Tracker: project ${answers.projectSlug}`;
  const prefixItem = `Tracker: prefix ${answers.trackerPrefix} not another project's`;
  const seatsItem = `Tracker: loop sign-ins (${seatNames.join(', ')})`;
  const operatorItem = `Tracker: the operator ${operatorName}`;
  const rest = (why) => [projectItem, prefixItem, seatsItem, operatorItem].map((i) => row(i, UNKNOWN, why));
  if (!hasToken) {
    const why = 'no tracker sign-in in this environment; run it as `npm run onboard:look`, which runs it under Doppler';
    return [row(reach, UNKNOWN, why), ...rest(why)];
  }
  const ask = async (path) => {
    try { return await get(path); } catch (err) { return { down: err.message || String(err) }; }
  };
  const me = await ask('/me');
  if (me.down) return [row(reach, BLOCKED, `it did not answer (${me.down})`), ...rest('the tracker did not answer')];
  if (me.status !== 200) {
    const why = `it answered ${me.status}${me.json?.message ? `: ${me.json.message}` : ''}`;
    return [row(reach, UNKNOWN, why), ...rest('the tracker refused this sign-in')];
  }
  const rows = [row(reach, READY, `signed in as "${me.json?.name}"`)];
  const failed = (r) => (r.down ? `it did not answer (${r.down})` : `it answered ${r.status}`);

  const projects = await ask('/projects');
  const list = !projects.down && projects.status === 200 && Array.isArray(projects.json?.projects) ? projects.json.projects : null;
  if (!list) {
    rows.push(row(projectItem, UNKNOWN, failed(projects)), row(prefixItem, UNKNOWN, failed(projects)));
  } else {
    const ours = list.find((p) => p.slug === answers.projectSlug);
    if (!ours) rows.push(row(projectItem, WILL_DO, 'absent; made at the setup\'s sign-ins step'));
    else if (String(ours.prefix).toUpperCase() !== answers.trackerPrefix) {
      rows.push(row(projectItem, BLOCKED, `it exists with prefix ${ours.prefix}, but the answers say ${answers.trackerPrefix}`));
    } else {
      const repo = compareRepo({ configRepo: answers.githubRepo, trackerRepo: ours.repo, slug: ours.slug, editUrl: projectEditUrl(pageUrl, ours.slug) });
      if (repo.verdict === 'different') rows.push(row(projectItem, BLOCKED, `it records the GitHub repository ${ours.repo}, but the answers say ${answers.githubRepo}; only a person decides which is wrong`));
      else rows.push(row(projectItem, READY, `already made, prefix ${ours.prefix}${repo.verdict === 'empty' ? ', its GitHub repository field still empty (the sign-ins step fills it)' : `, repository ${ours.repo}`}`));
    }
    const taken = list.find((p) => p.slug !== answers.projectSlug && String(p.prefix).toUpperCase() === answers.trackerPrefix);
    rows.push(taken
      ? row(prefixItem, BLOCKED, `${taken.prefix} is ${taken.name}'s (${taken.slug}); choose another trackerPrefix`)
      : row(prefixItem, READY, `the prefixes taken are ${list.filter((p) => p.slug !== answers.projectSlug).map((p) => p.prefix).join(', ') || 'none'}`));
  }

  const search = await ask('/search');
  const options = !search.down && search.status === 200
    ? search.json?.filters?.find((f) => f.key === 'createdBy')?.options
    : null;
  if (!Array.isArray(options)) {
    rows.push(row(seatsItem, UNKNOWN, search.down || search.status !== 200 ? failed(search) : 'the tracker answered, but not with its list of actors'));
  } else {
    const names = new Set(options.map((o) => o.label));
    const have = seatNames.filter((n) => names.has(n));
    if (have.length === seatNames.length) rows.push(row(seatsItem, READY, 'every one exists'));
    else if (!have.length) rows.push(row(seatsItem, WILL_DO, 'none exists yet; made at the setup\'s sign-ins step'));
    else rows.push(row(seatsItem, WILL_DO, `${have.length} of ${seatNames.length} exist (${have.join(', ')}); the sign-ins step makes the rest`));
  }

  const people = await ask('/people');
  const persons = !people.down && people.status === 200 && Array.isArray(people.json?.people) ? people.json.people : null;
  if (!persons) rows.push(row(operatorItem, UNKNOWN, failed(people)));
  else {
    const op = persons.filter((p) => p.name === operatorName);
    if (op.length === 1) rows.push(row(operatorItem, READY, `actor ${op[0].id}`));
    else if (!op.length) rows.push(row(operatorItem, BLOCKED, `the tracker has no person named "${operatorName}" to hand tickets to`));
    else rows.push(row(operatorItem, BLOCKED, `the tracker has ${op.length} people named "${operatorName}" (actors ${op.map((p) => p.id).join(', ')}); the setup cannot tell which is the operator`));
  }
  return rows;
}

// --- The release -----------------------------------------------------------

/**
 * The Spirality release the project's lanes will run (SP-387). A project
 * with no copy of the loop runs only the release named for it
 * (docs/INTEGRATION.md); with none, its relay's first pass does not run and
 * the setup failed at its lanes step (Cassidy, 2026-11-17). `releases` is
 * the tracker's GET /releases (`{ status, json }` or `{ down }`), `tags`
 * readReleaseTags() (`{ tags }`, newest first, or `{ problem }`), `hasToken`
 * whether this look has a tracker sign-in.
 */
export function releaseRow({ releases, tags, slug, hasToken = true }) {
  const item = `Release: the Spirality release ${slug}'s lanes run`;
  if (!hasToken) return row(item, UNKNOWN, 'no tracker sign-in in this environment to read the release record');
  if (!releases || releases.down || releases.status !== 200 || !Array.isArray(releases.json?.projects)) {
    return row(item, UNKNOWN, `the tracker's release record could not be read (${releases?.down ? `it did not answer: ${releases.down}` : `it answered ${releases?.status ?? 'nothing'}`})`);
  }
  const ours = releases.json.projects.find((p) => p.slug === slug);
  if (ours?.own) return row(item, READY, "it is Spirality's own project, whose lanes always run main");
  if (ours?.release) return row(item, READY, `${ours.release} is named for it; the setup leaves it as it is`);
  if (!tags || tags.problem) return row(item, UNKNOWN, `none is named for it, and the releases cut could not be read (${tags?.problem ?? 'no answer'})`);
  if (!tags.tags.length) {
    return row(item, BLOCKED, `none is named for it and no release has ever been cut, so its lanes would have nothing to run on: cut one with ${CUT_A_RELEASE}, then look again`);
  }
  return row(item, WILL_DO, `none is named for it yet; the setup's lanes step names the newest, ${tags.tags[0].name} today`);
}

// --- The bus ---------------------------------------------------------------

/**
 * Where the pipeline watchdogs the setup copies (heartbeat, stale ready,
 * stale answer, throughput, checkout currency, failed passes: SP-269) post.
 * They say what they find on the project's bus, so a project with no bus
 * (`hasBus` not true, so no `busProject`) is told plainly that they have
 * nowhere to post. Not BLOCKED: a project may run without a bus, it just
 * hears nothing from them.
 */
export function busRow(answers) {
  const item = 'Bus: where the pipeline watchdogs post';
  if (answers.busProject) return row(item, READY, `${answers.busProject}'s own queue, whose noticeboard tag the setup's bus step saves if it is missing`);
  return row(item, READY, 'none, since hasBus is not true, so the watchdogs have nowhere to post: '
    + 'a lane that stops or a ticket that sticks is said nowhere. Answer hasBus "yes" to give it one');
}

// --- The database ----------------------------------------------------------

/**
 * Whether the setup makes the project a Supabase database (SP-711). Read from
 * the answers only: the look is read-only and never calls Supabase, so the
 * free slot and the access token are the database step's own checks, made
 * with the cost check before anything is made. Not BLOCKED either way.
 */
export function databaseRow(answers) {
  const item = 'Database: the project\'s Supabase database';
  if (!answers.needsDatabase) return row(item, READY, 'none asked for (needsDatabase is not true), so the database step is skipped');
  const where = answers.supabaseOrg && answers.supabaseRegion ? `in ${answers.supabaseOrg}, region ${answers.supabaseRegion}` : 'in the organization and region the step asks you for';
  return row(item, WILL_DO, `the database step makes ${answers.supabaseProjectName ?? answers.projectSlug} ${where} if a free slot is there (anything that charges stops for your word), then stores its keys in Doppler on your y; it needs the Supabase access token in the tracker home's Doppler`);
}

// --- Hosting ---------------------------------------------------------------

/**
 * Whether the setup makes the project a Vercel project (SP-712). Read from the
 * answers only, as the database row is: the look never calls Vercel, so the
 * token, the cost and what Vercel can see are the hosting step's own checks.
 */
export function hostingRow(answers) {
  const item = 'Hosting: the project\'s Vercel project';
  if (!answers.needsVercel) return row(item, READY, `none asked for (needsVercel is not true), so the hosting step is skipped${answers.hosting ? `; the answers say it deploys on: ${answers.hosting}` : ''}`);
  return row(item, WILL_DO, `the hosting step makes ${answers.vercelProjectName ?? answers.projectSlug} ${answers.vercelTeam ? `in ${answers.vercelTeam}` : 'in the team the step asks you for'} and connects it to ${answers.githubRepo} (anything that may charge stops for your word); it needs the Vercel access token in the tracker home's Doppler`);
}

// --- Domain ----------------------------------------------------------------

/**
 * Whether the setup attaches a domain to the project's Vercel project
 * (SP-713). Read from the answers only: the look never calls Vercel or DNS, so
 * whether the domain is on the project and its records are set are the domain
 * step's own checks.
 */
export function domainRow(answers) {
  const item = 'Domain: the project\'s web address';
  if (!answers.domain) return row(item, READY, 'none named (domain is blank), so the domain step is skipped; it can be added later');
  if (!answers.needsVercel) return row(item, READY, `${answers.domain} is named, but there is no Vercel project to attach it to (needsVercel is not true), so the domain step is skipped`);
  return row(item, WILL_DO, `the domain step attaches ${answers.domain} to the project's Vercel project, prints the DNS records to set where you registered it, and checks they are set; it never buys or renews a domain or changes a record for you`);
}

// --- The project's own check ---------------------------------------------

/** The plain environment the project's check runs with: never this process's Doppler keys. */
export const CHECK_ENV_KEYS = Object.freeze(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'TERM']);

export function checkEnv(env) {
  const out = { CI: 'true' };
  for (const key of CHECK_ENV_KEYS) if (env[key] != null) out[key] = env[key];
  return out;
}

/** The check row, from the install and check runs (either may be null: not run). */
export function readCheck({ command, branch, clone, install, check }) {
  const item = `Check: \`${command}\` on a clean copy of ${branch}`;
  const timedOut = (r) => r.error?.code === 'ETIMEDOUT' || r.signal === 'SIGTERM';
  const tail = (r) => lastLines(`${r.stdout ?? ''}\n${r.stderr ?? ''}`, 15);
  if (clone.error || clone.status !== 0) {
    return row(item, UNKNOWN, `the scratch clone failed (${clone.error ? clone.error.code || clone.error.message : lastLines(clone.stderr, 1)[0] || `exit ${clone.status}`})`);
  }
  if (install) {
    if (timedOut(install)) return row(item, UNKNOWN, `installing its packages timed out (${install.label})`);
    if (install.error) return row(item, UNKNOWN, `could not run ${install.label} (${install.error.code || install.error.message})`);
    if (install.status !== 0) return row(item, BLOCKED, `\`${install.label}\` fails on a clean copy (exit ${install.status}), so the check cannot even start`, tail(install));
  }
  if (timedOut(check)) return row(item, UNKNOWN, 'the check timed out');
  if (check.error) return row(item, UNKNOWN, `could not run it (${check.error.code || check.error.message})`);
  if (check.status !== 0) return row(item, BLOCKED, `it fails on a clean copy (exit ${check.status}); CI must pass before the setup opens its pull request`, tail(check));
  return row(item, READY, 'it passes', lastLines(`${check.stdout ?? ''}\n${check.stderr ?? ''}`, 3));
}

/**
 * The check row for an empty repository: nothing to copy yet, and the start
 * step's first commit answers to `npm run verify` and nothing else, so a
 * different checkCommand would fail on it.
 */
export function readEmptyCheck(command) {
  const item = `Check: \`${command}\` on a clean copy of main`;
  if (command !== STARTER_CHECK) {
    return row(item, BLOCKED, `the repository is empty, and the first commit the start step makes answers to \`${STARTER_CHECK}\` only, not \`${command}\`; take "checkCommand" out of the answers (it defaults to \`${STARTER_CHECK}\`)`);
  }
  return row(item, WILL_DO, `the repository is empty, so there is no main to copy yet; it waits for the first commit the start step makes, whose \`${STARTER_CHECK}\` runs one placeholder test`);
}

// --- The whole look --------------------------------------------------------

/**
 * The row for a main that has a package.json but no package-lock.json
 * (SP-154). The setup's verify.yml runs `npm ci` with `cache: npm`, and both
 * refuse without a lock file, so the setup's own pull request would fail CI
 * (mentor24-maker/upwork-blaster#1 did). The look catches it first and names
 * the fix. The check below it still runs, with `npm install`, so its row
 * says whether verify itself would pass.
 */
export function readMissingLock(branch) {
  return row(`GitHub: package-lock.json on ${branch}`, BLOCKED,
    `${branch} has a package.json but no package-lock.json, and the setup's CI runs \`npm ci\`, which needs one. Fix: in a checkout of ${branch}, run \`npm install --package-lock-only\`, commit the package-lock.json it makes, push it to ${branch}, then run the setup again`);
}

/**
 * The folder the clean copy is cloned into, inside the scratch folder: the
 * repository's own name ("starcaster" for "mentor24-maker/starcaster"), as
 * `git clone` would name it (SP-229).
 */
export function cloneFolder(githubRepo) {
  const name = String(githubRepo).replace(/\.git$/, '').split('/').pop();
  return name && name !== '.' && name !== '..' ? name : 'repo';
}

/**
 * Every row, in the order they print. Everything outside this process is
 * reached through `deps`, so tests can see each call:
 *
 *   run(cmd, args, { cwd, env, timeoutMs }) -> { status, stdout, stderr, error, signal }
 *   fetch(url, init)                         the global fetch's shape
 *   token                                    the tracker sign-in, or null
 *   exists(path), readText(path)             reads (readText: null when absent)
 *   makeScratch() -> dir, removeScratch(dir) the temporary folder for the clone
 *   nodeVersion                              this Mac's Node ("v22.23.3")
 *   env                                      this process's environment
 *   progress(line)                           what it is doing, while it waits
 */
export async function look({ answers, homeConfig, runCheck = true, deps }) {
  const { run, exists, readText, progress = () => {} } = deps;
  const repo = answers.githubRepo;
  const rows = [];

  // GitHub.
  const viewed = run('gh', ['repo', 'view', repo, '--json', 'name,visibility,viewerPermission,defaultBranchRef']);
  const repoView = readRepo(viewed, repo, { make: viewed.status !== 0 && /could not resolve to a repository/i.test(lastLines(viewed.stderr, 1)[0] ?? '') ? { visibility: answers.repoVisibility ?? 'private', owners: makeOwners(run) } : null });
  rows.push(...repoView.rows);
  const branch = repoView.info?.branch ?? null;
  if (!repoView.info) rows.push(row('GitHub: protecting the main branch', UNKNOWN, 'the repository could not be read'));
  else if (!branch && repoView.info.permission !== 'ADMIN') rows.push(row('GitHub: protecting main', BLOCKED, 'protecting a branch needs an admin of the repository, and this Mac\'s gh is not one'));
  else if (repoView.info.willMake) rows.push(row('GitHub: protecting main', WILL_DO, 'the repository is made by the repo step, so there is no main yet; it waits for the first commit the start step makes, then the protect step protects main once verify passes on it'));
  else if (!branch) rows.push(readEmptyProtection(run('gh', ['api', `repos/${repo}/rulesets`])));
  else if (repoView.info.permission !== 'ADMIN') rows.push(row(`GitHub: protecting ${branch}`, BLOCKED, 'protecting a branch needs an admin of the repository, and this Mac\'s gh is not one'));
  else rows.push(readProtection(run('gh', ['api', `repos/${repo}/branches/${branch}/protection`]), branch));

  // The scratch clone, made now so the Node row can read the project's own files.
  let scratch = null;
  let cloneRoot = null;
  let checkRow = null;
  let lockRow = null;
  try {
    if (!runCheck) {
      checkRow = row(`Check: \`${answers.checkCommand}\` on a clean copy of ${branch ?? 'main'}`, UNKNOWN, 'skipped (--no-check)');
    } else if (!branch && repoView.info) {
      checkRow = readEmptyCheck(answers.checkCommand);
    } else if (!branch) {
      checkRow = row(`Check: \`${answers.checkCommand}\` on a clean copy of main`, UNKNOWN, 'there is no main branch to copy');
    } else {
      scratch = deps.makeScratch();
      // Named for the repository, as `git clone` and GitHub's own runner name
      // it: a project's tests may check their checkout's folder name
      // (StarCaster's taskRepo test does, SP-229).
      cloneRoot = join(scratch, cloneFolder(repo));
      progress(`cloning ${repo} (${branch}) into a scratch folder...`);
      const clone = run('gh', ['repo', 'clone', repo, cloneRoot, '--', '--depth', '1', '--branch', branch, '--quiet'], { timeoutMs: 10 * 60 * 1000 });
      if (clone.error || clone.status !== 0) {
        checkRow = readCheck({ command: answers.checkCommand, branch, clone });
        cloneRoot = null;
      } else {
        const env = checkEnv(deps.env ?? {});
        let install = null;
        if (exists(join(cloneRoot, 'package.json'))) {
          const ci = exists(join(cloneRoot, 'package-lock.json'));
          if (!ci) lockRow = readMissingLock(branch);
          const args = ci ? ['ci', '--no-audit', '--no-fund'] : ['install', '--no-audit', '--no-fund'];
          progress(`installing its packages (npm ${args[0]}); this can take minutes...`);
          install = { ...run('npm', args, { cwd: cloneRoot, env, timeoutMs: 20 * 60 * 1000 }), label: `npm ${args[0]}` };
        }
        if (install && (install.error || install.status !== 0)) {
          checkRow = readCheck({ command: answers.checkCommand, branch, clone, install });
        } else {
          progress(`running \`${answers.checkCommand}\`; this can take minutes...`);
          const check = run('sh', ['-c', answers.checkCommand], { cwd: cloneRoot, env, timeoutMs: 30 * 60 * 1000 });
          checkRow = readCheck({ command: answers.checkCommand, branch, clone, install, check });
        }
      }
    }

    // The Mini.
    const dir = expandHome(answers.checkoutDir, deps.home ?? homedir());
    const present = exists(dir);
    const git = (...args) => run('git', ['--no-optional-locks', '-C', dir, ...args]);
    rows.push(readCheckout(present
      ? { dir, present, head: git('rev-parse', '--abbrev-ref', 'HEAD'), top: git('rev-parse', '--show-toplevel'), origin: git('remote', 'get-url', 'origin'), porcelain: git('status', '--porcelain') }
      : { dir, present }, { repo, branch, samePath: deps.samePath }));
    const root = cloneRoot ?? (present ? dir : null);
    const emptyRepo = Boolean(repoView.info) && !branch;
    rows.push(emptyRepo && !answers.nodeVersion
      ? readStarterNode(deps.nodeVersion)
      : readNode(deps.nodeVersion, nodeNeedOf(answers, readText, root), { looked: root != null }));
    const lookEnv = deps.env ?? process.env;
    const pick = pickClaudeToken(lookEnv);
    rows.push(readClaude(pick.token ? null : run('claude', ['auth', 'status', '--json']), { ...pick, ssh: inSsh(lookEnv) }));
    rows.push(readDopplerMe(run('doppler', ['me', '--json', '--no-check-version'])));

    // The tracker.
    const apiUrl = homeConfig.trackerApiUrl;
    const get = async (path) => {
      const res = await deps.fetch(`${apiUrl}${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${deps.token}`, Connection: 'close' },
        signal: AbortSignal.timeout(30 * 1000),
      });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      return { status: res.status, json };
    };
    const seatNames = seatsForConfig({ trackerPort: null, projectSlug: answers.projectSlug, operatorName: homeConfig.operatorName }).seats.map((s) => s.name);
    rows.push(...await trackerRows({
      get, apiUrl, pageUrl: homeConfig.trackerUrl, answers, operatorName: homeConfig.operatorName, seatNames, hasToken: Boolean(deps.token),
    }));

    // Doppler.
    const projectsRun = run('doppler', ['projects', '--json', '--no-check-version']);
    let projectList = null;
    try { projectList = projectsRun.status === 0 ? JSON.parse(projectsRun.stdout) : null; } catch { projectList = null; }
    const known = Array.isArray(projectList) && projectList.some((p) => p.slug === answers.dopplerProject || p.name === answers.dopplerProject);
    const configsRun = known ? run('doppler', ['configs', '--project', answers.dopplerProject, '--json', '--no-check-version']) : null;
    rows.push(...readDoppler(projectsRun, configsRun, { project: answers.dopplerProject, config: answers.dopplerConfig, limit: dopplerLimitFrom(lookEnv) }));

    // The release (SP-387): the record from the tracker, the tags from the
    // remote of the tracker home's own checkout, never a local copy.
    let releases = null;
    if (deps.token) {
      try { releases = await get('/releases'); } catch (err) { releases = { down: err.message || String(err) }; }
    }
    const homeDir = deps.homeRoot ?? process.cwd();
    const tags = deps.token && releases?.status === 200
      ? readReleaseTags({ git: (args) => run('git', ['-C', homeDir, ...args]), remote: releaseRemote(deps.env ?? process.env) })
      : null;
    rows.push(releaseRow({ releases, tags, slug: answers.projectSlug, hasToken: Boolean(deps.token) }));
    rows.push(busRow(answers));
    rows.push(databaseRow(answers));
    rows.push(hostingRow(answers));
    rows.push(domainRow(answers));
  } finally {
    if (scratch) deps.removeScratch(scratch);
  }

  if (lockRow) rows.push(lockRow);
  rows.push(checkRow);
  return rows;
}

// --- The command -----------------------------------------------------------

function realRun(cmd, args, { cwd, env, timeoutMs } = {}) {
  const r = spawnSync(cmd, args, {
    cwd, env: env ?? process.env, encoding: 'utf8', timeout: timeoutMs ?? 2 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ?? null, signal: r.signal ?? null };
}

/**
 * The tracker home's main checkout, which the default checkout folder sits
 * beside: from a git worktree (`.claude/worktrees/<topic>`), the folder
 * that holds the shared `.git`, never the worktree itself. Not a git
 * checkout at all: the folder as given.
 */
export function mainCheckoutOf(dir, run = realRun) {
  const r = run('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir']);
  const common = r.status === 0 ? r.stdout.trim() : '';
  return /\/\.git$/.test(common) ? dirname(common) : dir;
}

/**
 * The tracker home's settings file, found from `cwd` up: its config, its main
 * checkout folder, and one warning line per old field name it still uses
 * (`oldNameWarning`, the file named relative to `cwd`). Throws
 * ProjectConfigError when the file is missing or not usable.
 */
export function loadHome({ cwd = process.cwd(), run = realRun } = {}) {
  const file = findConfigFile(cwd);
  const warnings = [];
  const homeConfig = loadProjectConfig({
    file: file ?? undefined,
    cwd,
    onOldName: (oldName, newName, path) => warnings.push(`look: warning: ${oldNameWarning({ oldName, newName }, relative(cwd, path) || path)}`),
  });
  return { homeConfig, homeRoot: mainCheckoutOf(dirname(file), run), warnings };
}

/** `--project <slug>` names a project; the file it finds must be that project's. Null when they agree (or no --project). */
export function projectMismatch(project, answers, path) {
  if (!project || answers.projectSlug === project) return null;
  return `${path} is for the project "${answers.projectSlug}", not "${project}"; rename the file or correct its projectSlug.`;
}

const USAGE = 'usage: npm run onboard:look -- (--answers <path> | --project <slug>) [--no-check]';

async function main(argv) {
  let args;
  try {
    args = parseArgs({ args: argv, options: { answers: { type: 'string' }, project: { type: 'string' }, product: { type: 'string' }, 'no-check': { type: 'boolean' } } }).values;
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    return 1;
  }
  let homeConfig;
  let homeRoot;
  try {
    let warnings;
    ({ homeConfig, homeRoot, warnings } = loadHome());
    for (const line of warnings) console.log(line);
  } catch (err) {
    if (!(err instanceof ProjectConfigError)) throw err;
    console.error(`look: the tracker home's settings file is not usable — ${err.message}`);
    return 1;
  }
  if (homeConfig.trackerPort == null) {
    console.error('look: run this from the folder of the project that runs the tracker (its settings file sets "trackerPort"), not a guest project\'s.');
    return 1;
  }
  // --product is the option's old name, kept so a saved command still runs (SP-156).
  if (args.project && args.product && args.project !== args.product) {
    console.error(`look: --project and its old name --product name different projects; give one.\n${USAGE}`);
    return 1;
  }
  args.project ??= args.product;
  if (Boolean(args.answers) === Boolean(args.project)) {
    console.error(`look: name the answers file with --answers, or the project with --project, not both and not neither.\n${USAGE}`);
    return 1;
  }
  const path = args.answers ? expandHome(args.answers) : answersFile(homeConfig, args.project);
  let answers;
  try {
    answers = loadAnswers(path, { homeConfig, homeRoot });
  } catch (err) {
    if (!(err instanceof AnswersError)) throw err;
    console.error(`look: the answers file is not usable — ${err.message}`);
    return 1;
  }
  const mismatch = projectMismatch(args.project, answers, path);
  if (mismatch) {
    console.error(`look: ${mismatch}`);
    return 1;
  }
  let token = null;
  try { token = process.env[trackerTokenEnv(process.env)] || null; } catch { token = null; }

  console.log(`Setting up ${answers.projectName} (${answers.githubRepo}): the read-only look. Nothing is written.\n`);
  const rows = await look({
    answers,
    homeConfig,
    runCheck: !args['no-check'],
    deps: {
      run: realRun,
      fetch: globalThis.fetch,
      token,
      exists: existsSync,
      readText: (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } },
      makeScratch: () => mkdtempSync(join(tmpdir(), `onboard-${answers.projectSlug}-`)),
      removeScratch: (dir) => rmSync(dir, { recursive: true, force: true }),
      nodeVersion: process.version,
      homeRoot,
      samePath: samePathOnDisk,
      env: process.env,
      progress: (line) => console.error(`  ... ${line}`),
    },
  });
  for (const r of rows) console.log(formatRow(r));
  console.log(`\n${summaryLine(rows)}`);
  return exitCodeFor(rows);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err) => {
    console.error(`look: stopped on an unexpected error — ${err.stack || err.message}`);
    process.exit(1);
  });
}
