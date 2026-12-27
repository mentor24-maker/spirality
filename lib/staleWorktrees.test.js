'use strict';

// SP-421: `npm run clickup -- stale-worktrees` lists every worktree under
// .claude/worktrees/ with what it belongs to and a flag. lib/staleWorktrees.js
// decides; these tests pass it a fake porcelain listing and fake pull request
// and ticket readings.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sw = require('./staleWorktrees.js');

const MAIN = '/Users/x/WebApps/proj';
const LISTING = [
  `worktree ${MAIN}\nHEAD aaa\nbranch refs/heads/main\n`,
  `worktree ${MAIN}/.claude/worktrees/merged-one\nHEAD bbb\nbranch refs/heads/merged-one\n`,
  `worktree ${MAIN}/.claude/worktrees/closed-one\nHEAD ccc\nbranch refs/heads/closed-one\n`,
  `worktree ${MAIN}/.claude/worktrees/live-one\nHEAD ddd\nbranch refs/heads/live-one\n`,
  `worktree ${MAIN}/.claude/worktrees/review-one\nHEAD eee\nbranch refs/heads/review-one\n`,
  `worktree ${MAIN}/.claude/worktrees/dead-pass\nHEAD fff\nbranch refs/heads/dead-pass\n`,
  `worktree ${MAIN}/.claude/worktrees/loose-head\nHEAD 999\ndetached\n`,
  `worktree /Users/x/loop-logs/releases/release-2\nHEAD 111\ndetached\n`,
  `worktree ${MAIN}/.claude/worktrees/nested/deeper\nHEAD 222\nbranch refs/heads/deeper\n`,
].join('\n');

const body = (id) => `Summary\n\nTicket: http://mac-mini.local:4180/t/${id}\n`;
const PRS = [
  { number: 10, state: 'MERGED', headRefName: 'merged-one', body: body('SP-10') },
  { number: 11, state: 'CLOSED', headRefName: 'closed-one', body: body('SP-11') },
  { number: 12, state: 'OPEN', headRefName: 'live-one', body: body('SP-12') },
  { number: 13, state: 'OPEN', headRefName: 'review-one', body: body('SP-13') },
];
const worktree = (branch, more = {}) => ({ path: `${MAIN}/.claude/worktrees/${branch || 'x'}`, branch, detached: !branch, pushed: true, dirty: false, ...more });
const ticket = (id, status) => ({ id, status: { status } });

test('the porcelain listing parses to path, branch and detached, main checkout first', () => {
  const entries = sw.parseWorktreeList(LISTING);
  assert.equal(entries.length, 9);
  assert.deepEqual(entries[0], { path: MAIN, head: 'aaa', branch: 'main', detached: false });
  assert.deepEqual(entries[6], { path: `${MAIN}/.claude/worktrees/loose-head`, head: '999', branch: '', detached: true });
  assert.deepEqual(sw.parseWorktreeList(''), []);
});

test('only worktrees directly under .claude/worktrees/ are listed: not the main checkout, not a release', () => {
  const names = sw.passWorktrees(sw.parseWorktreeList(LISTING)).map((e) => path.basename(e.path));
  assert.deepEqual(names, ['merged-one', 'closed-one', 'live-one', 'review-one', 'dead-pass', 'loose-head']);
});

test('a merged pull request is STALE, whatever its ticket says', () => {
  const v = sw.worktreeFlag(worktree('merged-one'), sw.prForBranch(PRS, 'merged-one'), { id: 'SP-10', unread: true });
  assert.equal(v.flag, 'STALE');
  assert.match(v.why, /#10 is merged/);
});

test('a closed pull request is STALE', () => {
  assert.equal(sw.worktreeFlag(worktree('closed-one'), sw.prForBranch(PRS, 'closed-one'), { id: 'SP-11', unread: true }).flag, 'STALE');
});

test('an open pull request whose ticket is Live or Done is STALE', () => {
  const pr = sw.prForBranch(PRS, 'live-one');
  assert.equal(sw.worktreeFlag(worktree('live-one'), pr, ticket('SP-12', 'Live')).flag, 'STALE');
  assert.equal(sw.worktreeFlag(worktree('live-one'), pr, ticket('SP-12', 'done')).flag, 'STALE');
  assert.equal(sw.worktreeFlag(worktree('live-one'), pr, ticket('SP-12', 'Closed')).flag, 'STALE');
});

test('a ticket moved where nothing builds on the branch (Queued) is STALE', () => {
  const v = sw.worktreeFlag(worktree('live-one'), sw.prForBranch(PRS, 'live-one'), ticket('SP-12', 'Queued'));
  assert.equal(v.flag, 'STALE');
  assert.match(v.why, /nothing builds on this branch/);
});

test('an open pull request whose ticket is In review is ACTIVE, and so is every other in-flight status', () => {
  const pr = sw.prForBranch(PRS, 'review-one');
  for (const status of ['In review', 'Building', 'Rework', 'Ready to launch', 'Needs your input']) {
    assert.equal(sw.worktreeFlag(worktree('review-one'), pr, ticket('SP-13', status)).flag, 'ACTIVE', status);
  }
});

test('an unpushed branch with no pull request is UNPUSHED', () => {
  const v = sw.worktreeFlag(worktree('dead-pass', { pushed: false, dirty: true }), sw.prForBranch(PRS, 'dead-pass'));
  assert.equal(v.flag, 'UNPUSHED');
  const line = sw.worktreeLine(worktree('dead-pass', { pushed: false, dirty: true }), null, { id: '' }, v);
  assert.deepEqual(line.split('\t').slice(0, 7), ['dead-pass', 'dead-pass', 'not pushed', 'uncommitted edits', 'no pull request', '(no ticket)', 'UNPUSHED']);
});

test('a detached worktree prints "(detached)" and reads as UNPUSHED, never STALE', () => {
  const w = { ...worktree(''), path: `${MAIN}/.claude/worktrees/loose-head`, pushed: false };
  assert.equal(sw.prForBranch(PRS, ''), null);
  const v = sw.worktreeFlag(w, null);
  assert.equal(v.flag, 'UNPUSHED');
  assert.match(sw.worktreeLine(w, null, { id: '' }, v), /^loose-head\t\(detached\)\tnot pushed/);
});

test("a review pass's clean local branch whose commit is on main is STALE; with uncommitted edits it is not", () => {
  const w = worktree('add-x-review', { pushed: false, onMain: true });
  const v = sw.worktreeFlag(w, sw.prForBranch(PRS, 'add-x-review'));
  assert.equal(v.flag, 'STALE');
  assert.match(v.why, /already on main/);
  assert.equal(sw.worktreeFlag({ ...w, dirty: true }, null).flag, 'UNPUSHED');
  assert.equal(sw.worktreeFlag({ ...w, branch: '', detached: true }, null).flag, 'STALE');
});

test('an unreadable ticket is UNKNOWN, never STALE, and the line says what', () => {
  const pr = sw.prForBranch(PRS, 'review-one');
  const t = { id: 'SP-13', problem: 'HTTP 503' };
  const v = sw.worktreeFlag(worktree('review-one'), pr, t);
  assert.equal(v.flag, 'UNKNOWN');
  assert.match(v.why, /SP-13 could not be read \(HTTP 503\)/);
  assert.match(sw.worktreeLine(worktree('review-one'), pr, t, v), /\tSP-13 \(unreadable\)\tUNKNOWN\t/);
});

test('an open pull request naming no ticket is ACTIVE, never STALE on a guess', () => {
  const pr = { number: 20, state: 'OPEN', headRefName: 'old', body: 'no link here' };
  assert.equal(sw.worktreeFlag(worktree('old'), pr, { id: '' }).flag, 'ACTIVE');
});

test("a review pass's -review checkout belongs to the pull request whose head commit it sits on", () => {
  const prs = [{ number: 108, state: 'MERGED', headRefName: 'add-task-blue', headRefOid: 'abc123', body: body('SP-108') }];
  const w = { ...worktree('add-task-blue-review', { pushed: false }), head: 'abc123' };
  const pr = sw.prForBranch(prs, w);
  assert.equal(pr.number, 108);
  assert.equal(sw.worktreeFlag(w, pr, { id: 'SP-108', unread: true }).flag, 'STALE');
  // A detached checkout of that commit too; a different commit belongs to none.
  assert.equal(sw.prForBranch(prs, { branch: '', head: 'abc123' }).number, 108);
  assert.equal(sw.prForBranch(prs, { branch: 'other-review', head: 'fff' }), null);
});

test("a review pass's -review checkout that merged main in still belongs to the branch it reviews", () => {
  const prs = [{ number: 200, state: 'MERGED', headRefName: 'go-button', headRefOid: 'aaa', body: body('SP-200') }];
  for (const branch of ['go-button-review', 'go-button-review2']) {
    const pr = sw.prForBranch(prs, { branch, head: 'moved-on' });
    assert.equal(pr && pr.number, 200, branch);
  }
  assert.equal(sw.reviewedBranch('answer-is-in-review'), 'answer-is-in');
  assert.equal(sw.reviewedBranch('plain-branch'), '');
  // A branch's own pull request comes before the one it would review.
  const own = [...prs, { number: 201, state: 'OPEN', headRefName: 'go-button-review', body: '' }];
  assert.equal(sw.prForBranch(own, 'go-button-review').number, 201);
});

test('a branch with several pull requests takes the open one, else the newest', () => {
  const prs = [
    { number: 5, state: 'CLOSED', headRefName: 'b' },
    { number: 9, state: 'OPEN', headRefName: 'b' },
    { number: 7, state: 'MERGED', headRefName: 'b' },
  ];
  assert.equal(sw.prForBranch(prs, 'b').number, 9);
  assert.equal(sw.prForBranch(prs.filter((p) => p.state !== 'OPEN'), 'b').number, 7);
});

test('the count line names every flag, zeros included', () => {
  assert.equal(sw.countLine(['STALE', 'STALE', 'ACTIVE']), '3 worktree(s): 2 STALE, 0 UNPUSHED, 1 ACTIVE, 0 UNKNOWN');
  assert.equal(sw.countLine([]), '0 worktree(s): 0 STALE, 0 UNPUSHED, 0 ACTIVE, 0 UNKNOWN');
});

// ── --remove: which go, and whether the branch goes with them (SP-434) ───────

// The time now, and a worktree last moved two days before it: old enough to go (SP-444).
const NOW = Date.parse('2026-12-01T19:00:00Z');
const OLD = NOW - 2 * 24 * 60 * 60 * 1000;
const plan = (w, pr, t = { id: '' }) => sw.removalPlan({ touchedMs: OLD, ...w }, pr, sw.worktreeFlag(w, pr, t), NOW);
// The door reads tipInPr with git: true when the branch holds nothing past its pull request's head and main.
// A merged pull request's folder also needs these read and clear (SP-662).
const done = (branch, more = {}) => worktree(branch, { tipInPr: true, missing: 0, ignored: [], program: '', ...more });

test('a merged pull request: removed, branch deleted', () => {
  const p = plan(done('merged-one'), sw.prForBranch(PRS, 'merged-one'), { id: 'SP-10', unread: true });
  assert.deepEqual([p.remove, p.deleteBranch, p.branch], [true, true, 'merged-one']);
  assert.equal(sw.removalLine('merged-one', p), 'removed merged-one (branch merged-one deleted)');
  assert.equal(sw.removalLine('merged-one', p, true), 'would remove merged-one (branch merged-one would be deleted)');
});

test('a closed pull request: removed, branch deleted', () => {
  const p = plan(done('closed-one'), sw.prForBranch(PRS, 'closed-one'), { id: 'SP-11', unread: true });
  assert.deepEqual([p.remove, p.deleteBranch], [true, true]);
});

test('a finished pull request whose branch has commits past it: removed, branch kept', () => {
  const p = plan(done('merged-one', { tipInPr: false }), sw.prForBranch(PRS, 'merged-one'), { id: 'SP-10', unread: true });
  assert.deepEqual([p.remove, p.deleteBranch], [true, false]);
  assert.equal(sw.removalLine('merged-one', p), 'removed merged-one (branch kept: has commits after pull request #10)');
});

test('a finished pull request whose branch could not be checked against it: removed, branch kept', () => {
  for (const tipInPr of [null, undefined]) {
    const p = plan(worktree('closed-one', { tipInPr }), sw.prForBranch(PRS, 'closed-one'), { id: 'SP-11', unread: true });
    assert.deepEqual([p.remove, p.deleteBranch], [true, false]);
    assert.equal(p.branchWhy, 'could not check it against pull request #11');
  }
});

test("a build pass's fresh worktree (no pull request, clean, on main) is kept, though STALE", () => {
  // `git worktree add .claude/worktrees/sp-437-new-ticket -b sp-437-new-ticket origin/main`, before its first edit.
  const w = worktree('sp-437-new-ticket', { pushed: false, onMain: true });
  assert.equal(sw.worktreeFlag(w, null).flag, 'STALE');
  const p = plan(w, null);
  assert.deepEqual([p.remove, p.deleteBranch], [false, false]);
  assert.equal(sw.removalLine('sp-437-new-ticket', p), 'kept sp-437-new-ticket: STALE but no pull request yet, may be a build pass that has not started writing');
});

test("no pull request, a review pass's -review checkout on main: removed, branch kept", () => {
  const p = plan(worktree('add-x-review', { pushed: false, onMain: true }), null);
  assert.deepEqual([p.remove, p.deleteBranch], [true, false]);
  assert.equal(sw.removalLine('add-x-review', p), 'removed add-x-review (branch kept: no pull request)');
});

test('a Live ticket whose pull request is still open: removed, branch kept', () => {
  const p = plan(worktree('live-one'), sw.prForBranch(PRS, 'live-one'), ticket('SP-12', 'Live'));
  assert.deepEqual([p.remove, p.deleteBranch], [true, false]);
  assert.equal(sw.removalLine('live-one', p), 'removed live-one (branch kept: pull request #12 is still open)');
});

test('a detached STALE worktree: removed, no branch to delete', () => {
  const w = { ...worktree(''), path: `${MAIN}/.claude/worktrees/loose-head`, pushed: false, onMain: true };
  const p = plan(w, null);
  assert.deepEqual([p.remove, p.deleteBranch, p.branch], [true, false, '']);
  assert.equal(sw.removalLine('loose-head', p), 'removed loose-head (detached, no branch)');
});

test('a STALE worktree with uncommitted edits is kept', () => {
  const w = done('merged-one', { dirty: true });
  const p = plan(w, sw.prForBranch(PRS, 'merged-one'), { id: 'SP-10', unread: true });
  assert.equal(p.remove, false);
  assert.equal(sw.removalLine('merged-one', p), 'kept merged-one: STALE but it holds uncommitted edits');
});

test('the worktree the command runs from is kept, even STALE and clean', () => {
  const p = plan(done('merged-one', { self: true }), sw.prForBranch(PRS, 'merged-one'), { id: 'SP-10', unread: true });
  assert.equal(p.remove, false);
  assert.match(p.why, /running from it/);
});

test('UNPUSHED, ACTIVE and UNKNOWN are kept, and the line names the flag', () => {
  const unpushed = plan(worktree('dead-pass', { pushed: false }), null);
  const active = plan(worktree('review-one'), sw.prForBranch(PRS, 'review-one'), ticket('SP-13', 'In review'));
  const unknown = plan(worktree('review-one'), sw.prForBranch(PRS, 'review-one'), { id: 'SP-13', problem: 'HTTP 503' });
  for (const [p, flagName] of [[unpushed, 'UNPUSHED'], [active, 'ACTIVE'], [unknown, 'UNKNOWN']]) {
    assert.equal(p.remove, false, flagName);
    assert.equal(p.deleteBranch, false, flagName);
    assert.match(sw.removalLine('x', p), new RegExp(`^kept x: ${flagName}: `), flagName);
  }
});

test('a refusal prints FAILED with git\'s first line, and the count line names all three', () => {
  assert.equal(sw.failedLine('a', "fatal: 'a' contains modified or untracked files, use --force to delete it\nmore"), "FAILED a: fatal: 'a' contains modified or untracked files, use --force to delete it");
  assert.equal(sw.failedLine('a', 'error: nope', 'removed, but branch a was not deleted'), 'FAILED a: removed, but branch a was not deleted: error: nope');
  assert.match(sw.failedLine('a', ''), /^FAILED a: /);
  assert.equal(sw.removalCountLine({ removed: 3, kept: 40, failed: 1 }), '3 removed, 40 kept, 1 failed');
  assert.equal(sw.removalCountLine({ removed: 3, kept: 40 }, true), '3 would be removed, 40 kept, 0 failed');
});

// ── The module runs nothing; the door deletes only under --remove ─────────────

const DESTRUCTIVE = [/worktree['",\s]+remove/, /worktree['",\s]+prune/, /branch['",\s]+-[dD]\b/, /push['",\s]+.*--delete/, /\brmSync\b|\bunlinkSync\b|\brmdirSync\b/];
// Quoted, so they match an argument handed to git, not a comment saying it is never handed.
const NEVER = [/'prune'|"prune"/, /'--delete'|"--delete"/, /'--force'|"--force"|'-f'|"-f"|'-ff'/, /\brmSync\b|\bunlinkSync\b|\brmdirSync\b/, /'push'|"push"/];

test('the module runs nothing: no child process, no file write, no delete', () => {
  const src = fs.readFileSync(path.join(__dirname, 'staleWorktrees.js'), 'utf8');
  assert.doesNotMatch(src, /require\(['"]node:(child_process|fs)['"]\)|require\(['"](child_process|fs)['"]\)/);
  for (const re of DESTRUCTIVE) assert.doesNotMatch(src, re);
  for (const [name, value] of Object.entries(sw)) {
    if (typeof value === 'function') assert.doesNotMatch(String(value), /spawn|execSync|execFile|child_process/, name);
  }
});

test("the door's stale-worktrees branch deletes only in its --remove part, never forces, and writes nothing to the tracker", () => {
  const door = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'clickup.mjs'), 'utf8');
  const start = door.indexOf("} else if (cmd === 'stale-worktrees') {");
  assert.ok(start > 0, 'the door has a stale-worktrees branch');
  const end = door.indexOf('} else if (cmd ===', start + 10);
  const branch = door.slice(start, end);
  const marker = branch.indexOf('// ── --remove from here on');
  assert.ok(marker > 0, 'the branch marks where its --remove part starts');
  const readOnly = branch.slice(0, marker);
  const removal = branch.slice(marker);
  // Everything before the marker only reads, and the plain listing exits before it.
  for (const re of DESTRUCTIVE) assert.doesNotMatch(readOnly, re);
  assert.match(readOnly, /const removing = flag\('remove'\)/);
  assert.match(readOnly, /if \(!removing\) \{[\s\S]*process\.exit\(0\);\s*\}\s*$/);
  // The --remove part removes worktrees and deletes local branches, and nothing more.
  assert.match(removal, /\['worktree', 'remove', /);
  assert.match(removal, /\['branch', '-D', /);
  assert.match(removal, /if \(dryRun\)[^\n]*continue;/);
  for (const re of NEVER) assert.doesNotMatch(branch, re);
  assert.doesNotMatch(branch, /tracker\.(update|post|create|delete|set|add|remove)\w*\(/);
  // One gh call, for every pull request at once.
  assert.equal((branch.match(/\bgh\(/g) || []).length, 1);
  assert.match(branch, /'pr', 'list'[^\n]*'--state', 'all'/);
  // Listed in the door's usage text.
  assert.match(door, /\n  stale-worktrees\s+read-only:/);
  assert.match(door, /\n  stale-worktrees --remove \[--dry-run\]\s+/);
});

// ── a worktree a pass may be working in is never removed (SP-444) ───────────

test('a STALE worktree made or last moved under six hours ago is kept, whatever made it STALE', () => {
  assert.equal(sw.RECENT_MS, 6 * 60 * 60 * 1000);
  const recent = NOW - 25 * 60 * 1000;
  const cases = [
    // A build pass whose branch name an old merged pull request used.
    [done('merged-one', { touchedMs: recent }), sw.prForBranch(PRS, 'merged-one'), { id: 'SP-10', unread: true }],
    // A review pass's fresh -review checkout.
    [worktree('add-x-review', { pushed: false, onMain: true, touchedMs: recent }), null, { id: '' }],
    // A detached checkout.
    [{ ...worktree(''), path: `${MAIN}/.claude/worktrees/loose-head`, pushed: false, onMain: true, touchedMs: recent }, null, { id: '' }],
    // A catch-up whose pull request's ticket went Live while it waited.
    [worktree('live-one', { touchedMs: recent }), sw.prForBranch(PRS, 'live-one'), ticket('SP-12', 'Live')],
  ];
  for (const [w, pr, t] of cases) {
    assert.equal(sw.worktreeFlag(w, pr, t).flag, 'STALE', w.branch);
    const p = sw.removalPlan(w, pr, sw.worktreeFlag(w, pr, t), NOW);
    assert.deepEqual([p.remove, p.deleteBranch], [false, false], w.branch);
    assert.equal(sw.removalLine('x', p), 'kept x: STALE but made or last used 25 minutes ago, under 6 hours: a pass may be working in it');
  }
});

test('the six hours are a hard edge, and hours read as hours', () => {
  const at = (ms) => sw.removalPlan(done('merged-one', { touchedMs: NOW - ms }), sw.prForBranch(PRS, 'merged-one'), { flag: 'STALE', why: 'pull request #10 is merged' }, NOW);
  assert.equal(at(sw.RECENT_MS).remove, true);
  assert.equal(at(sw.RECENT_MS - 1).remove, false);
  assert.match(at(5 * 60 * 60 * 1000).why, /made or last used 5 hours ago/);
  assert.match(at(60 * 1000).why, /made or last used 1 minute ago/);
});

test('a worktree dated in the future (a clock moved back) is kept', () => {
  const p = sw.removalPlan(done('merged-one', { touchedMs: NOW + 60 * 60 * 1000 }), sw.prForBranch(PRS, 'merged-one'), { flag: 'STALE', why: 'x' }, NOW);
  assert.equal(p.remove, false);
  assert.match(p.why, /made or last used 0 minutes ago/);
});

test('a worktree whose time could not be read is kept, never removed on a reading not taken', () => {
  for (const touchedMs of [NaN, undefined, null, 'soon']) {
    const w = { ...done('merged-one'), touchedMs };
    const p = sw.removalPlan(w, sw.prForBranch(PRS, 'merged-one'), sw.worktreeFlag(w, sw.prForBranch(PRS, 'merged-one'), { id: 'SP-10', unread: true }), NOW);
    assert.equal(p.remove, false, String(touchedMs));
    assert.equal(sw.removalLine('merged-one', p), 'kept merged-one: STALE but when it was made or last used could not be read');
  }
});

test('the door dates each worktree from its .git file and its own reflog, never its index', () => {
  const door = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'clickup.mjs'), 'utf8');
  const at = door.indexOf('const touchedAt = (p) =>');
  assert.ok(at > 0, 'the door reads the time');
  const body = door.slice(at, door.indexOf('\n  };', at));
  assert.match(body, /statSync\(joinPath\(p, '\.git'\)\)/);
  assert.match(body, /'logs', 'HEAD'/);
  assert.doesNotMatch(body, /'index'/);
  assert.match(door, /touchedMs: removing \? touchedAt\(e\.path\) : NaN/);
});

// ── a merged pull request's folder: every reason to keep it (SP-662) ─────────

test('a merged folder is kept for each thing that would be lost or was not read, and the line names it', () => {
  const pr = sw.prForBranch(PRS, 'merged-one');
  const cases = [
    [{ dirty: true, changed: 'AGENTS.md' }, /uncommitted edits, first: AGENTS\.md$/],
    [{ dirty: true, changed: 'data/blog_posts.json' }, /first: data\/blog_posts\.json$/],
    [{ unread: true, dirty: true }, /its files could not be read/],
    [{ missing: 2 }, /holds 2 commits missing from GitHub/],
    [{ missing: null }, /commits could not be checked against pull request #10/],
    [{ missing: undefined }, /commits could not be checked/],
    [{ locked: 'on a slow disk' }, /it is locked \(on a slow disk\)$/],
    [{ locked: '' }, /it is locked$/],
    [{ program: 'node (process 41)' }, /a running program is using it: node \(process 41\)/],
    [{ program: null }, /could not be checked/],
    [{ ignored: ['.env.local', 'data/'] }, /not on the rebuildable list, first: \.env\.local$/],
    [{ ignored: null }, /ignored files could not be read/],
  ];
  for (const [more, why] of cases) {
    const p = plan(done('merged-one', more), pr, { id: 'SP-10', unread: true });
    assert.deepEqual([p.remove, p.deleteBranch], [false, false], JSON.stringify(more));
    assert.match(p.why, why);
  }
});

test('a closed pull request and no pull request keep their old rules', () => {
  const closed = plan(worktree('closed-one', { tipInPr: false }), sw.prForBranch(PRS, 'closed-one'), { id: 'SP-11', unread: true });
  assert.equal(closed.remove, true);
  assert.equal(plan(worktree('add-x-review', { pushed: false, onMain: true }), null).remove, true);
});

test('a locked worktree is read from the listing', () => {
  const [a, b, c] = sw.parseWorktreeList('worktree /a\nHEAD 1\nbranch refs/heads/main\n\nworktree /b\nHEAD 2\ndetached\nlocked\n\nworktree /c\nHEAD 3\ndetached\nlocked keep me\n');
  assert.equal('locked' in a, false);
  assert.equal(b.locked, '');
  assert.equal(c.locked, 'keep me');
});

test('the count line gives the space recovered, or that would be', () => {
  assert.equal(sw.removalCountLine({ removed: 3, kept: 4, failed: 0, kb: 0 }), '3 removed, 4 kept, 0 failed, 0 KB recovered');
  assert.equal(sw.removalCountLine({ removed: 3, kept: 4, failed: 0, kb: 655360 }, true), '3 would be removed, 4 kept, 0 failed, 640 MB would be recovered');
  assert.equal(sw.removalCountLine({ removed: 3, kept: 4, failed: 1, kb: 12897485, unmeasured: 1 }), '3 removed, 4 kept, 1 failed, 12.3 GB recovered (1 not measured)');
});

test('removalPlan names the tool-written files it sets aside, in the log line too (SP-808)', () => {
  const w = done('merged-one', { toolFiles: [{ path: 'AGENTS.md', how: 'delete' }, { path: 'next-env.d.ts', how: 'restore' }] });
  const p = plan(w, sw.prForBranch(PRS, 'merged-one'), { id: 'SP-10', unread: true });
  assert.equal(p.remove, true, p.why);
  assert.deepEqual(p.toolFiles, ['AGENTS.md', 'next-env.d.ts']);
  assert.match(sw.removalLine('f', p), /set aside tool-written: AGENTS\.md, next-env\.d\.ts\)$/);
  assert.match(sw.removalLine('f', p, true), /would set aside tool-written/);
  assert.equal(sw.removalLine('f', { ...p, toolFiles: [] }).includes('aside'), false);
});

test('a folder with tool-written files and a running program is kept, merged or closed (SP-808 review 2)', () => {
  const tool = [{ path: 'AGENTS.md', how: 'delete' }];
  const w = done('merged-one', { toolFiles: tool });
  const pr = { number: 5, state: 'CLOSED' };
  const busy = plan({ ...w, program: 'node (process 9)' }, pr, { id: 'SP-10', unread: true });
  assert.equal(busy.remove, false);
  assert.match(busy.why, /running program/);
  assert.equal(plan({ ...w, program: null }, pr, { id: 'SP-10', unread: true }).remove, false);
  assert.equal(plan({ ...w, program: '' }, pr, { id: 'SP-10', unread: true }).remove, true);
});
