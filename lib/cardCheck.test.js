'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cc = require('./cardCheck.js');

const needed = (check, move = 'Your move: Reply "saved" once the keys are in Doppler.') => `Save the key.\n${check}\n${move}`;
const card = (check, id = 'c1') => ({ id, text: needed(check) });
const none = { state: 'none' };

test('readCheck reads a secret line, several names, and none with a reason', () => {
  assert.deepEqual(cc.readCheck(needed('Check: secret FOO_KEY')), { found: true, kind: 'secret', names: ['FOO_KEY'] });
  assert.deepEqual(cc.readCheck(needed('**Check: secret A, B  C**')).names, ['A', 'B', 'C']);
  assert.equal(cc.readCheck(needed('Check: none the key is being replaced')).kind, 'none');
  assert.equal(cc.readCheck('no check here\nYour move: Close').found, false);
});

test('readCheck refuses what it cannot read', () => {
  assert.equal(cc.readCheck(needed('Check: none')).kind, 'error');
  assert.equal(cc.readCheck(needed('Check: run rm -rf /')).kind, 'error');
  assert.equal(cc.readCheck(needed('Check: secret')).kind, 'error');
  assert.equal(cc.readCheck(needed('Check: secret a/b')).kind, 'error');
  assert.equal(cc.readCheck(needed('Check: secret A\nCheck: secret B')).kind, 'error');
});

test('a Check line inside a fence is not read', () => {
  assert.equal(cc.readCheck('```\nCheck: secret A\n```\nYour move: Close').found, false);
});

test('two names: one present is not enough; Doppler failing is neither passed nor not-yet', () => {
  assert.equal(cc.evaluateSecretCheck({ names: ['A', 'B'], listed: ['A'] }).state, 'not-yet');
  assert.deepEqual(cc.evaluateSecretCheck({ names: ['A', 'B'], listed: ['A'] }).missing, ['B']);
  assert.equal(cc.evaluateSecretCheck({ names: ['A', 'B'], listed: new Set(['A', 'B', 'C']) }).state, 'passed');
  assert.equal(cc.evaluateSecretCheck({ names: ['A'], listed: null, why: 'down' }).state, 'unreadable');
});

test('ask refuses a check that already passes or cannot be read, and nothing else', () => {
  const check = cc.readCheck(needed('Check: secret A'));
  assert.equal(cc.checkResultProblems(check, cc.evaluateSecretCheck({ names: ['A'], listed: ['A'] })).length, 1);
  assert.match(cc.checkResultProblems(check, cc.evaluateSecretCheck({ names: ['A'], listed: null, why: 'down' }))[0], /could not be run \(down\)/);
  assert.deepEqual(cc.checkResultProblems(check, cc.evaluateSecretCheck({ names: ['A'], listed: [] })), []);
});

test('a card that links the Doppler dashboard is recognised', () => {
  assert.equal(cc.linksDopplerDashboard('x https://dashboard.doppler.com/workplace/w/projects/p'), true);
  assert.equal(cc.linksDopplerDashboard('nothing'), false);
});

test('the CHECK PASSED note names its card and reads back', () => {
  const text = cc.checkPassedText({ cardId: 77, names: ['A', 'B'], target: 'Queued', at: 'now' });
  assert.ok(text.startsWith('CHECK PASSED:'));
  assert.equal(cc.checkPassedCard(text), '77');
  assert.equal(cc.checkPassedCard('PR opened: x'), null);
});

test('plan: a card with a check and no answer runs, to Queued or Rework', () => {
  const p = cc.checkPlan({ verdict: none, card: card('Check: secret A'), comments: [], pr: null });
  assert.equal(p.act, 'run');
  assert.equal(p.target, 'Queued');
  assert.equal(cc.checkPlan({ verdict: none, card: card('Check: secret A'), comments: [], pr: { number: 5, state: 'OPEN' } }).target, 'Rework');
});

test('plan: his answer, a hand-held ticket and a handled answer stop the check', () => {
  for (const state of ['answered', 'hand-held', 'handled']) {
    assert.equal(cc.checkPlan({ verdict: { state }, card: card('Check: secret A'), comments: [], pr: null }).act, 'skip', state);
  }
});

test('plan: a card without a check, or "none", or no card is left to the answer path', () => {
  assert.equal(cc.checkPlan({ verdict: none, card: { id: 1, text: 'plain\nYour move: Reply "done"' }, comments: [], pr: null }).act, 'none');
  assert.equal(cc.checkPlan({ verdict: none, card: card('Check: none replacing'), comments: [], pr: null }).act, 'none');
  assert.equal(cc.checkPlan({ verdict: none, card: null, comments: [], pr: null }).act, 'none');
});

test('plan: a card whose check line cannot be read moves nothing', () => {
  assert.equal(cc.checkPlan({ verdict: none, card: card('Check: bogus'), comments: [], pr: null }).act, 'skip');
});

test('plan: a ticket the check already released once is not released again by the same card', () => {
  const comments = [{ id: 9, comment_text: cc.checkPassedText({ cardId: 'c1', names: ['A'], target: 'Queued', at: 'x' }) }];
  assert.equal(cc.checkPlan({ verdict: none, card: card('Check: secret A', 'c1'), comments, pr: null }).act, 'skip');
  // A newer card is a new question: its check runs.
  assert.equal(cc.checkPlan({ verdict: none, card: card('Check: secret A', 'c2'), comments, pr: null }).act, 'run');
});

test('plan: a merged, closed or unreadable pull request means the check moves nothing', () => {
  for (const pr of [{ number: 1, state: 'MERGED' }, { number: 1, state: 'CLOSED' }, { number: 1, state: '', why: 'gh failed' }]) {
    assert.equal(cc.checkPlan({ verdict: none, card: card('Check: secret A'), comments: [], pr }).act, 'skip', pr.state || 'unreadable');
  }
});

// ── Check: project NAME (SP-629) ────────────────────────────────────────────

test('readCheck reads a project check by name only; a command or argument is refused', () => {
  assert.deepEqual(cc.readCheck(needed('Check: project db-file-run')), { found: true, kind: 'project', name: 'db-file-run' });
  assert.equal(cc.readCheck(needed('**Check: project db-file-run**')).name, 'db-file-run');
  for (const line of ['Check: project', 'Check: project db-file-run --force', 'Check: project rm -rf /', 'Check: project node x.mjs',
    'Check: project ../x', 'Check: project $(id)', 'Check: project Db_File', 'Check: project a;b']) {
    assert.equal(cc.readCheck(needed(line)).kind, 'error', line);
  }
  assert.equal(cc.readCheck(needed('Check: project a\nCheck: secret B')).kind, 'error');
});

test('evaluateProjectCheck: only exit 0 passes; 3 is not yet; everything else cannot tell', () => {
  const ev = (run) => cc.evaluateProjectCheck({ name: 'x', run, timeoutSeconds: 20 });
  assert.equal(ev({ code: 0 }).state, 'passed');
  assert.equal(ev({ code: 3 }).state, 'not-yet');
  for (const run of [{ code: 1 }, { code: 2, line: 'boom' }, { code: null, signal: 'SIGKILL' }, { code: null }, { timedOut: true }, { error: 'ENOENT', line: 'ENOENT' }]) {
    assert.equal(ev(run).state, 'unreadable', JSON.stringify(run));
  }
  assert.match(ev({ timedOut: true }).why, /20 seconds/);
  assert.equal(ev(null).state, 'unlisted');
});

test('ask refuses a project check that already passes, is unlisted or cannot be read, and nothing else', () => {
  const check = cc.readCheck(needed('Check: project x'));
  const ev = (run) => cc.evaluateProjectCheck({ name: 'x', run, timeoutSeconds: 20 });
  assert.match(cc.checkResultProblems(check, ev({ code: 0 }))[0], /already passes/);
  assert.match(cc.checkResultProblems(check, ev(null))[0], /no "cardChecks" entry named "x"/);
  assert.match(cc.checkResultProblems(check, ev({ code: 9 }))[0], /could not be run/);
  assert.deepEqual(cc.checkResultProblems(check, ev({ code: 3 })), []);
});

test('the CHECK PASSED note for a project check names the check and is read back as the card', () => {
  const text = cc.checkPassedText({ cardId: 'c9', project: 'db-file-run', target: 'Queued', at: 'now' });
  assert.match(text, /project check "db-file-run"/);
  assert.equal(cc.checkPassedCard(text), 'c9');
});

test('checkPlan runs a project check like a secret one, and never when he answered', () => {
  const c = card('Check: project db-file-run');
  assert.equal(cc.checkPlan({ verdict: none, card: c, comments: [], pr: null }).act, 'run');
  assert.equal(cc.checkPlan({ verdict: { state: 'answered' }, card: c, comments: [], pr: null }).act, 'skip');
  assert.equal(cc.checkPlan({ verdict: none, card: c, comments: [], pr: { number: 3, state: 'MERGED' } }).act, 'skip');
});
