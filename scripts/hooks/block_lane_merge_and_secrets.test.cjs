'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HOOK = path.join(__dirname, 'block_lane_merge_and_secrets.cjs');
const { isLane, refusal, decide } = require('./block_lane_merge_and_secrets.cjs');

/**
 * The hook that keeps a lane from merging a pull request or reading a secret
 * straight from Doppler (SP-446). The cases that matter drive the real hook
 * process with real JSON and read the exit code the harness reads: 2 refuses.
 */

/** Runs the hook as Claude Code would, with only the env given (plus PATH). */
function runHook(command, env = {}) {
  const payload = JSON.stringify({ tool_name: 'Bash', tool_input: { command } });
  return spawnSync(process.execPath, [HOOK], {
    input: payload,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
  });
}

const LANE = { TRACKER_TOKEN_NAME: 'TRACKER_TOKEN_LOOP_BUILD' };

const REFUSED = [
  'gh pr merge 123 --squash',
  'gh api -X PUT repos/o/r/pulls/123/merge',
  'doppler secrets get TRACKER_TOKEN_OPERATOR --plain',
  'doppler run -- printenv',
  'echo $TRACKER_TOKEN_OPERATOR',
  // and the same ideas in other words
  'cd /tmp && gh pr merge 5 --merge --delete-branch',
  'gh -R owner/repo pr merge 7',
  '/opt/homebrew/bin/gh pr merge 8 --auto',
  'git push && gh pr merge',
  'gh api repos/o/r/merges -f base=main -f head=x',
  'gh api -X DELETE repos/o/r/branches/main/protection',
  'gh api graphql -f query=\'mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }\'',
  'doppler secrets',
  'doppler secrets download --no-file --format env',
  'doppler secrets get X --only-names',
  'doppler run --command "printenv"',
  'doppler configs',
  'FOO=1 doppler run -- env',
  'doppler',
  'doppler --version | head -1; doppler secrets get A',
  'printenv | grep TRACKER_TOKEN_OPERATOR',
  // SP-479: the spellings the second Bug Hunt found getting past
  'gh -R o/r pr merge 7',
  'gh pr -R o/r merge 7',
  'gh --repo x/y pr merge 7',
  'gh --repo=x/y pr merge 7',
  'gh pr --repo=x/y merge 7',
  'gh --hostname github.com pr --repo x/y merge 7 --squash',
  '$(which gh) pr merge 7',
  '`which gh` pr merge 7',
  '"$(command -v gh)" pr merge 7',
  '$(type -p gh) -R o/r pr merge 7',
  '"gh" pr merge 7',
  '\'gh\' pr merge 7',
  '\\gh pr merge 7',
  'g\'\'h pr merge 7',
  'gh "pr" "merge" 7',
  'gh --repo x/y api -X PUT repos/o/r/pulls/1/merge',
  '$(which gh) api -X PUT repos/o/r/pulls/1/merge',
  '"doppler" secrets get X --plain',
  '\'doppler\' run -- printenv',
  '\\doppler secrets get X --plain',
  '$(which doppler) secrets get X --plain',
  '"$(command -v doppler)" run -- printenv',
  '"/opt/homebrew/bin/doppler" secrets download --no-file',
];

const ALLOWED = [
  'npm run clickup -- get --task SP-1',
  'npm run --silent clickup -- comment --task SP-1 --body-file -',
  'npm --prefix "/x/spirality" run clickup -- get --task SP-1',
  'gh pr view 1',
  'gh pr view 1 --json mergeable,mergeStateStatus',
  'gh pr create --title "Fix it" --body-file /tmp/body.md',
  'gh pr checks 12 --watch',
  'gh api repos/o/r/pulls/12',
  'gh api repos/o/r/branches/main',
  'git push -u origin x',
  'git fetch origin && git merge origin/main --no-edit',
  'doppler secrets --only-names --project spirality --config prd',
  'doppler me --json | node -e "x"',
  'grep -n "doppler project" docs/X.md',
  'ls scripts/lib/doppler_helpers.mjs',
  'npm run verify',
  // SP-479: everyday commands and the read-only forms in the new spellings
  'gh pr view 7 --repo x/y',
  'gh pr create --title t --body-file f',
  'gh -R o/r pr view 7 --json mergeable,mergeStateStatus',
  'gh pr create --title "Merge the two lists" --body-file f',
  'gh pr create --title "" --body ""',
  '$(which gh) pr checks 7 --watch',
  '"doppler" me --json',
  '\'doppler\' secrets --only-names --project p --config c',
  '\\doppler me',
  '$(which doppler) secrets --only-names',
  'grep -n "doppler" docs/X.md',
  'grep -rn \'gh\' scripts/lib',
];

for (const command of REFUSED) {
  test(`a lane is refused: ${command}`, () => {
    const r = runHook(command, LANE);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /^Refused in a lane session \(SP-446\): .+\n$/);
    assert.equal(r.stderr.trim().split('\n').length, 1, 'one plain line');
  });
}

for (const command of ALLOWED) {
  test(`a lane may run: ${command}`, () => {
    const r = runHook(command, LANE);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
  });
}

test('a hand-run session (no lane marker) is let through every command, refused forms included', () => {
  for (const command of [...REFUSED, ...ALLOWED]) {
    const r = runHook(command, {});
    assert.equal(r.status, 0, `${command}: ${r.stderr}`);
  }
});

test('the runner\'s LOOP_RUNNER_PID alone marks a lane', () => {
  assert.equal(runHook('gh pr merge 1 --squash', { LOOP_RUNNER_PID: '4242' }).status, 2);
  assert.equal(isLane({ LOOP_RUNNER_PID: '4242' }), true);
  assert.equal(isLane({ TRACKER_TOKEN_NAME: 'TRACKER_TOKEN_LOOP_REVIEW' }), true);
  assert.equal(isLane({}), false);
  assert.equal(isLane({ TRACKER_TOKEN_NAME: '' }), false);
});

test('a lane fails closed on a payload it cannot read; a hand-run session does not', () => {
  const bad = (env) => spawnSync(process.execPath, [HOOK], { input: 'not json', encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  assert.equal(bad(LANE).status, 2);
  assert.equal(bad({}).status, 0);
});

test('only Bash is looked at', () => {
  assert.equal(decide({ tool_name: 'Edit', tool_input: { command: 'gh pr merge 1' } }, LANE), null);
  assert.equal(refusal(''), null);
  assert.equal(refusal(undefined), null);
});

test('.claude/settings.json and plugin/hooks/hooks.json both run the hook on Bash', () => {
  const repo = path.join(__dirname, '..', '..');
  const bashCommands = (file) => JSON.parse(fs.readFileSync(path.join(repo, file), 'utf8')).hooks.PreToolUse
    .filter((h) => h.matcher === 'Bash').flatMap((h) => h.hooks.map((x) => x.command));
  for (const file of ['.claude/settings.json', 'plugin/hooks/hooks.json']) {
    assert.ok(bashCommands(file).some((c) => c.includes('scripts/hooks/block_lane_merge_and_secrets.cjs')), `${file} does not run it on Bash`);
  }
});
