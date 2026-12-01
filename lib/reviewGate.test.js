'use strict';

// The review gate believes only a verdict the loop wrote (SP-454). Anyone who
// can comment on a ticket could otherwise type "REVIEW: PASSED" after the
// loop's send-back and open the gate on code review rejected.

const test = require('node:test');
const assert = require('node:assert/strict');
const { reviewGateDecision, newestVerdictAt, reviewGateStaleness, PASS, FAIL } = require('./reviewGate.js');
const { ticketLine } = require('./clickupTicketLink.js');
const { projectConfig } = require('./substrateConfig.js');

const config = projectConfig();
const ID = `${(config && config.trackerPrefix) || 'SP'}-12`;
const PR_URL = 'https://github.com/example/repo/pull/7';
const HEAD_AT = 1_000_000;

let nextId = 1;
const by = (kind) => (at, text) => ({ id: String(nextId++), date: String(at), user: kind ? { id: 9, kind } : { id: 9 }, comment_text: text });
const loop = by('machine');
const person = by('human');
const unknown = by(null);

// The commit loop-review checked, and the PR's head (SP-470).
const REVIEWED = 'a'.repeat(40);
const decide = (comments, extra = {}) => reviewGateDecision({ prBody: `Summary.\n\n${ticketLine(ID)}\n`, prNumber: 7, headSha: REVIEWED, comments, ...extra });
const passOf = (sha) => `REVIEW: PASSED — all green\nReviewed commit: ${sha}`;

test('the loop\'s own PASS of the PR\'s head commit opens the gate', () => {
  const d = decide([loop(HEAD_AT - 10, `PR opened: ${PR_URL}`), loop(HEAD_AT + 10, passOf(REVIEWED))]);
  assert.equal(d.verdict, PASS, d.reason);
});

test('SP-470: a push after the PASS fails the gate by commit, even when the commit is dated before the PASS', () => {
  // The old rule compared dates: a pushed commit back-dated to before the
  // PASS read as reviewed. Dates are not read at all now; this one says
  // nothing about time, and the head is simply not the reviewed commit.
  const pushed = 'b'.repeat(40);
  const comments = [loop(HEAD_AT - 10, `PR opened: ${PR_URL}`), loop(HEAD_AT + 10, passOf(REVIEWED))];
  const d = decide(comments, { headSha: pushed, headCommittedAt: HEAD_AT - 1_000_000 });
  assert.equal(d.verdict, FAIL);
  assert.match(d.reason, /reviewed commit aaaaaaaaaaaa, but this PR's head is bbbbbbbbbbbb/);
  // A head the caller proved is the reviewed commit plus clean catch-ups of main passes.
  assert.equal(decide(comments, { headSha: pushed, headCovered: { ok: true } }).verdict, PASS);
  assert.equal(decide(comments, { headSha: pushed, headCovered: { ok: false, why: 'x' } }).verdict, FAIL);
});

test('SP-470: a PASS naming no reviewed commit fails the gate and says it needs a fresh review', () => {
  const d = decide([loop(HEAD_AT - 10, `PR opened: ${PR_URL}`), loop(HEAD_AT + 10, 'REVIEW: PASSED — all green')]);
  assert.equal(d.verdict, FAIL);
  assert.match(d.reason, /does not name the commit it reviewed/);
  assert.match(d.reason, /needs a fresh review/);
});

test('SP-470: an unreadable head commit is a CANNOT TELL, never a pass', () => {
  const d = decide([loop(HEAD_AT - 10, `PR opened: ${PR_URL}`), loop(HEAD_AT + 10, passOf(REVIEWED))], { headSha: '' });
  assert.equal(d.verdict, 'CANNOT TELL');
});

test('a person\'s "REVIEW: PASSED" after the loop\'s send-back does not open the gate', () => {
  const comments = [
    loop(HEAD_AT - 10, `PR opened: ${PR_URL}`),
    loop(HEAD_AT + 10, 'REVIEW: sent back to Rework — a blocking finding.'),
    person(HEAD_AT + 20, 'REVIEW: PASSED — looks fine to me'),
  ];
  const d = decide(comments);
  assert.equal(d.verdict, FAIL);
  assert.match(d.reason, /send-back/);
  assert.equal(newestVerdictAt(comments), HEAD_AT + 10, 'the staleness check times the loop\'s verdict, not the person\'s');
});

test('a verdict with no author kind is not trusted', () => {
  const comments = [loop(HEAD_AT - 10, `PR opened: ${PR_URL}`), unknown(HEAD_AT + 10, 'REVIEW: PASSED — unknown author')];
  const d = decide(comments);
  assert.equal(d.verdict, FAIL);
  assert.match(d.reason, /no review verdict/);
  assert.ok(Number.isNaN(newestVerdictAt(comments)));
});

test('a person\'s verdict posted after the gate ran does not make the run look stale or fresh on its own', () => {
  const rollup = [{ __typename: 'CheckRun', name: 'review-gate', status: 'COMPLETED', conclusion: 'FAILURE', startedAt: new Date(HEAD_AT + 15).toISOString(), detailsUrl: 'https://github.com/example/repo/actions/runs/1/job/2' }];
  const comments = [
    loop(HEAD_AT + 10, 'REVIEW: sent back to Rework — a blocking finding.'),
    person(HEAD_AT + 20, 'REVIEW: PASSED — looks fine to me'),
  ];
  assert.equal(reviewGateStaleness({ rollup, comments }).state, 'fresh', 'the run already answered the loop\'s newest verdict');
});
