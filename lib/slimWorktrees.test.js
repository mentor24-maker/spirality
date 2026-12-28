'use strict';

// SP-812: which idle worktrees lose their installed packages, and when slimming stops.
const test = require('node:test');
const assert = require('node:assert/strict');

const { slimmable, slimPlan, runSlim, slimCountLine, neverSlimmed } = require('./slimWorktrees.js');

const HOUR = 3600000;
const NOW = Date.UTC(2026, 11, 28, 18, 0, 0);
const rebuildable = (p) => /(^|\/)(node_modules|\.next)\/?$/.test(p);
const idle = (more = {}) => ({ self: false, unread: false, ignored: ['node_modules/', '.next/', '.env.local'], touchedMs: NOW - 7 * HOUR, newestEditMs: 0, program: '', hasPr: true, ticketId: 'SP-1', ticketProblem: false, ticketStatus: 'in review', ...more });
const plan = (w) => slimPlan(w, { nowMs: NOW, isRebuildable: rebuildable });

test('an idle worktree is slimmed: its packages and build output, never a file', () => {
  const p = plan(idle());
  assert.equal(p.slim, true);
  assert.deepEqual(p.folders, ['node_modules', '.next']);
});

test('one in use, recently changed, locked, running from, or in Building is not slimmed', () => {
  assert.match(plan(idle({ program: 'node (process 4)' })).why, /running program/);
  assert.match(plan(idle({ program: null })).why, /could not be checked/);
  assert.match(plan(idle({ touchedMs: NOW - 2 * HOUR })).why, /under 6 hours/);
  assert.match(plan(idle({ newestEditMs: NOW - HOUR })).why, /a file in it was written/);
  assert.match(plan(idle({ newestEditMs: NaN })).why, /could not be read/);
  assert.match(plan(idle({ touchedMs: NaN })).why, /could not be read/);
  assert.match(plan(idle({ locked: '' })).why, /locked/);
  assert.match(plan(idle({ self: true })).why, /running from it/);
  assert.match(plan(idle({ ticketStatus: 'Building' })).why, /Building/);
  assert.match(plan(idle({ unread: true })).why, /could not be read/);
  assert.match(plan(idle({ ignored: null })).why, /could not be read/);
});

test('a worktree with nothing rebuildable is kept, and .env and supabase never count', () => {
  assert.equal(plan(idle({ ignored: ['.env.local', 'data.log'] })).slim, false);
  assert.deepEqual(slimmable(['.env.d/node_modules/', 'supabase/node_modules/', 'node_modules/'], rebuildable), ['node_modules']);
  assert.equal(neverSlimmed('app/.env.production/x/'), true);
  // A folder inside another listed folder is not listed twice.
  assert.deepEqual(slimmable(['node_modules/', 'node_modules/.cache/', 'a/node_modules/'], () => true), ['node_modules']);
});

test('slimming goes oldest first and stops once space is back above the limit', async () => {
  const GB = 1024 * 1024 * 1024;
  const ok = (touchedMs) => ({ folder: `w${touchedMs}`, touchedMs, plan: { slim: true, folders: ['node_modules'] } });
  let free = 40 * GB;
  const cleared = [];
  const r = await runSlim({
    entries: [ok(30), ok(10), ok(20), ok(40)],
    freeBytes: () => free,
    stopAtBytes: 50 * GB,
    slim: (e) => { cleared.push(e.folder); free += 6 * GB; return { ok: true, kb: 6 * 1024 * 1024, error: '' }; },
  });
  assert.deepEqual(cleared, ['w10', 'w20']);
  assert.equal(r.cleared, 2);
  assert.equal(r.stopped, 'free space is back above the limit');
  assert.match(slimCountLine(r), /^packages cleared: 2 worktrees, 12\.0 GB recovered, 0 failed \(free space is back above the limit\)$/);
  assert.match(r.lines.join('\n'), /kept w30: not slimmed, free space is back above the limit/);
});

test('a free-space reading that fails stops it, a failed slim is counted, a dry run deletes nothing', async () => {
  const GB = 1024 * 1024 * 1024;
  const e = { folder: 'a', touchedMs: 1, plan: { slim: true, folders: ['node_modules'] } };
  assert.equal((await runSlim({ entries: [e], freeBytes: () => null, stopAtBytes: GB, slim: () => assert.fail('no') })).cleared, 0);
  const bad = await runSlim({ entries: [e], freeBytes: () => 0, stopAtBytes: GB, slim: () => ({ ok: false, kb: null, error: 'x' }) });
  assert.equal(bad.failed, 1);
  assert.match(bad.lines[0], /^FAILED a: packages not cleared: x$/);
  const dry = await runSlim({ entries: [e], freeBytes: () => 0, stopAtBytes: GB, dryRun: true, slim: () => assert.fail('no') });
  assert.match(dry.lines[0], /^would clear a:/);
  assert.match(slimCountLine(dry, true), /would be recovered/);
});

test('a ticket that could not be read, or no pull request at all, keeps the folder (SP-812 review)', () => {
  assert.match(plan(idle({ ticketProblem: true, ticketStatus: '' })).why, /ticket could not be read/);
  assert.match(plan(idle({ hasPr: false, ticketStatus: '' })).why, /no pull request/);
  assert.equal(plan(idle({ ticketStatus: '' })).slim, true, 'a finished pull request names its ticket without reading it, and may be slimmed');
});

test('a fresh install counts as use, an open pull request with no ticket is kept, a nested node_modules is left (SP-812 review)', () => {
  const fresh = slimPlan(idle(), { nowMs: NOW, isRebuildable: rebuildable, mtimeOf: () => NOW - 1000 });
  assert.match(fresh.why, /node_modules was written .* under 6 hours/);
  assert.match(slimPlan(idle(), { nowMs: NOW, isRebuildable: rebuildable, mtimeOf: () => NaN }).why, /could not be read/);
  assert.equal(slimPlan(idle(), { nowMs: NOW, isRebuildable: rebuildable, mtimeOf: () => NOW - 9 * HOUR }).slim, true);
  assert.match(plan(idle({ ticketId: '' })).why, /names no ticket/);
  assert.deepEqual(slimmable(['workers/a/node_modules/', 'node_modules/', 'workers/a/.next/'], () => true), ['node_modules', 'workers/a/.next']);
});

test('slimming stops at its own time limit, and a fresh reading that says keep is kept and not counted (SP-812 review)', async () => {
  const e = (n) => ({ folder: n, touchedMs: n.charCodeAt(0), plan: { slim: true, folders: ['node_modules'] } });
  let clock = 0;
  const done = [];
  const r = await runSlim({ entries: [e('a'), e('b'), e('c')], freeBytes: () => 0, stopAtBytes: 1, deadlineMs: 100, now: () => clock,
    slim: (x) => { done.push(x.folder); clock += 60; return { ok: true, kb: 1024, error: '' }; } });
  assert.deepEqual(done, ['a', 'b']);
  assert.equal(r.stopped, 'its own time limit was reached');
  assert.match(r.lines.join('\n'), /kept c: not slimmed, its own time limit/);
  const k = await runSlim({ entries: [e('a')], freeBytes: () => 0, stopAtBytes: 1, slim: () => ({ kept: 'its ticket is in Building' }) });
  assert.equal(k.cleared, 0);
  assert.match(k.lines[0], /^kept a: not slimmed, its ticket is in Building$/);
});
