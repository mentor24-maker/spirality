/**
 * The by-ticket model rule and its look-ahead (SP-493): one test per type in
 * the table, the unknown and missing cases, and each way the read can fail.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseModel, firstClaimable, HAIKU, modelForType, OPUS, SONNET, stepUp, typeFromGet } from './ticketModel.mjs';
import { MODELS } from './laneModels.mjs';

test('every model the table names is on the Settings page\'s list', () => {
  for (const id of [HAIKU, SONNET, OPUS]) assert.ok(MODELS.some((m) => m.id === id), id);
});

test('documentation and operational → Haiku', () => {
  assert.equal(modelForType('documentation'), HAIKU);
  assert.equal(modelForType('operational'), HAIKU);
});
test('fix → Sonnet, and so is a ticket with no type', () => {
  assert.equal(modelForType('fix'), SONNET);
  assert.equal(modelForType('(none)'), SONNET);
  assert.equal(modelForType(''), SONNET);
  assert.equal(modelForType(null), SONNET);
});
test('feature → Opus, and so is a type the table does not know', () => {
  assert.equal(modelForType('feature'), OPUS);
  assert.equal(modelForType('Feature'), OPUS);
  assert.equal(modelForType('mystery'), OPUS);
});

const QUEUE = `> spirality@0.0.1 clickup

skipped SP-494: waits on sp-493 (still open)
SP-493\tqueued\tnone\t2026-12-02\tA name
SP-497\tqueued\tnone\t2026-12-02\tAnother
2 task(s) claimable by loop-build
  claim it: npm run clickup -- claim --task SP-493`;

test('firstClaimable takes the first task line, not a skipped or claim-it line', () => {
  assert.equal(firstClaimable(QUEUE), 'SP-493');
  assert.equal(firstClaimable('0 task(s) claimable'), null);
  assert.equal(firstClaimable(''), null);
});

test('typeFromGet reads the header only', () => {
  assert.equal(typeFromGet('id: SP-1\ntype:     fix\n---\ntype: feature'), 'fix');
  assert.equal(typeFromGet('id: SP-1\ntype:     (none)\n---'), '(none)');
  assert.equal(typeFromGet('id: SP-1\n---\ntype: feature'), undefined);
});

const runner = (queue, get, calls = []) => (args) => { calls.push(args[0]); return args[0] === 'queue' ? queue : args[0] === 'pass-reconcile' ? { status: 0, stdout: '', stderr: '', error: null } : get; };
const ok = (stdout) => ({ status: 0, stdout, stderr: '', error: null });

test('chooseModel answers model, ticket and type', () => {
  assert.deepEqual(chooseModel({ run: runner(ok(QUEUE), ok('id: SP-493\ntype:     documentation\nrounds:   0 send-back(s) so far\n---')) }), { code: 0, line: `${HAIKU} SP-493 documentation` });
  assert.deepEqual(chooseModel({ run: runner(ok(QUEUE), ok('id: SP-493\ntype:     (none)\nrounds:   0 send-back(s) so far\n---')) }), { code: 0, line: `${SONNET} SP-493 no type` });
});

test('chooseModel says why in one line when it cannot choose', () => {
  assert.match(chooseModel({ run: runner({ status: 1, stdout: '', stderr: 'fetch failed\n', error: null }, ok('')) }).line, /^the queue read failed \(exit 1: fetch failed\)$/);
  assert.match(chooseModel({ run: runner(ok('0 task(s) claimable'), ok('')) }).line, /nothing to claim/);
  assert.match(chooseModel({ run: runner(ok(QUEUE), { status: 1, stdout: '', stderr: 'nope', error: null }) }).line, /^reading SP-493 failed/);
  assert.match(chooseModel({ run: runner(ok(QUEUE), ok('id: SP-493\n---')) }).line, /printed no type line/);
  assert.match(chooseModel({ run: runner({ status: null, stdout: '', stderr: '', error: Object.assign(new Error('x'), { code: 'ETIMEDOUT' }) }, ok('')) }).line, /took longer than/);
  for (const r of [chooseModel({ run: runner({ status: 1, stdout: '', stderr: '', error: null }, ok('')) })]) assert.equal(r.code, 1);
});

test('chooseModel runs pass-reconcile before it reads the queue, and takes exit 3 as normal', () => {
  const calls = [];
  chooseModel({ run: runner(ok(QUEUE), ok('id: SP-493\ntype:     fix\n---'), calls) });
  assert.deepEqual(calls, ['pass-reconcile', 'queue', 'get', 'comments']);
  const run3 = (args) => (args[0] === 'pass-reconcile' ? { status: 3, stdout: '', stderr: '', error: null } : args[0] === 'queue' ? ok(QUEUE) : ok('type: fix\n---'));
  assert.equal(chooseModel({ run: run3 }).code, 0);
  const bad = (args) => (args[0] === 'pass-reconcile' ? { status: 1, stdout: '', stderr: 'no\n', error: null } : ok(QUEUE));
  assert.match(chooseModel({ run: bad }).line, /^pass-reconcile failed \(exit 1: no\)$/);
});

// SP-494: one step up after a send-back or a time-limit stop.
const hist = (type, rounds, comments) => (args) =>
  args[0] === 'pass-reconcile' ? ok('') : args[0] === 'queue' ? ok(QUEUE) : args[0] === 'comments' ? comments : ok(`id: SP-493\ntype:     ${type}\nrounds:   ${rounds} send-back(s) so far\n---`);
const NOTE = ok('1 comment\n⏱ Time limit: a /loop-build pass was stopped');
const QUIET = ok('nothing here');

test('stepUp moves one step and stops at Opus', () => {
  assert.equal(stepUp(HAIKU), SONNET);
  assert.equal(stepUp(SONNET), OPUS);
  assert.equal(stepUp(OPUS), OPUS);
});
test('no history: the table\'s choice', () => {
  assert.deepEqual(chooseModel({ run: hist('documentation', 0, QUIET) }), { code: 0, line: `${HAIKU} SP-493 documentation` });
});
test('sent back once: up one model', () => {
  assert.equal(chooseModel({ run: hist('documentation', 1, QUIET) }).line, `${SONNET} SP-493 documentation, up one after a send-back`);
});
test('time-limit stop: up one model', () => {
  assert.equal(chooseModel({ run: hist('fix', 0, NOTE) }).line, `${OPUS} SP-493 fix, up one after a time-limit stop`);
});
test('both, and many send-backs: still one step', () => {
  assert.equal(chooseModel({ run: hist('documentation', 3, NOTE) }).line, `${SONNET} SP-493 documentation, up one after a send-back and a time-limit stop`);
});
test('already on Opus: unchanged, no reason given', () => {
  assert.equal(chooseModel({ run: hist('feature', 2, NOTE) }).line, `${OPUS} SP-493 feature`);
});
test('history that cannot be read keeps the table\'s choice and says so on a second line', () => {
  const bad = { status: 1, stdout: '', stderr: 'down', error: null };
  const r = chooseModel({ run: hist('documentation', 1, bad) });
  assert.equal(r.code, 0);
  const [first, second] = r.line.split('\n');
  assert.equal(first, `${HAIKU} SP-493 documentation`);
  assert.match(second, /^history not read \(reading SP-493's comments failed.*so the type's choice stands$/);
  const none = chooseModel({ run: (a) => (a[0] === 'get' ? ok('type: fix\n---') : hist('fix', 0, QUIET)(a)) });
  assert.match(none.line, /^claude-sonnet-5-5 SP-493 fix\nhistory not read \(SP-493 printed no rounds line\)/);
});
test('a review or intake pass note, or a quoted one, does not step up a build', () => {
  const review = ok('1 comment\n⏱ Time limit: a /loop-review pass was stopped');
  assert.equal(chooseModel({ run: hist('documentation', 0, review) }).line, `${HAIKU} SP-493 documentation`);
  const quoted = ok('1 comment\nSee > ⏱ Time limit: a /loop-build pass was stopped earlier');
  assert.equal(chooseModel({ run: hist('documentation', 0, quoted) }).line, `${HAIKU} SP-493 documentation`);
});
