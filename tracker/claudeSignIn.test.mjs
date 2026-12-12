import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClaudeSignIn, SIGN_IN_CACHE_MS } from './claudeSignIn.mjs';

const setup = (answers) => {
  let at = 1_000;
  const lines = [];
  let reads = 0;
  const signIn = createClaudeSignIn({
    load: async () => { const a = answers[Math.min(reads, answers.length - 1)]; reads += 1; if (a instanceof Error) throw a; return a; },
    log: (l) => lines.push(l),
    now: () => at,
  });
  return { signIn, lines, reads: () => reads, tick: (ms) => { at += ms; } };
};
const settle = () => new Promise((r) => setImmediate(r));

test('a changed account switch reaches the next run after the cache time, with no restart, and the log names it once', async () => {
  const t = setup([
    { token: 'tok-a', line: 'signed in with KEY_A (account a)' },
    { token: 'tok-b', line: 'signed in with KEY_B (account b)' },
  ]);
  await t.signIn.refresh();
  assert.equal(t.signIn.token(), 'tok-a');
  t.tick(SIGN_IN_CACHE_MS - 1);
  assert.equal(t.signIn.token(), 'tok-a');
  assert.equal(t.reads(), 1, 'inside the cache time Doppler is not asked');
  t.tick(1);
  t.signIn.token(); // starts the read in the background
  t.signIn.token(); // joins it, no second read
  await settle();
  assert.equal(t.reads(), 2);
  assert.equal(t.signIn.token(), 'tok-b');
  assert.deepEqual(t.lines, ['signed in with KEY_A (account a)', 'signed in with KEY_B (account b)']);
});

test('an unchanged read writes no new log line', async () => {
  const t = setup([{ token: 'tok', line: 'same line' }]);
  await t.signIn.refresh();
  t.tick(SIGN_IN_CACHE_MS);
  await t.signIn.refresh();
  assert.equal(t.reads(), 2);
  assert.deepEqual(t.lines, ['same line']);
});

test('a failed read after a good one keeps the good token and says so once', async () => {
  const bad = { token: null, unreadable: true, retry: true, line: 'could not be read' };
  const t = setup([{ token: 'tok', line: 'good' }, bad, bad, { token: 'tok2', line: 'good again' }]);
  await t.signIn.refresh();
  for (let i = 0; i < 2; i += 1) { t.tick(SIGN_IN_CACHE_MS); await t.signIn.refresh(); assert.equal(t.signIn.token(), 'tok'); }
  assert.equal(t.lines.filter((l) => /last good sign-in is kept/.test(l)).length, 1);
  t.tick(SIGN_IN_CACHE_MS); await t.signIn.refresh();
  assert.equal(t.signIn.token(), 'tok2');
  assert.ok(!/tok\b|tok2/.test(t.lines.join('\n')), 'no token value in the log');
});

test('a switch that stops naming a token drops to no token (the machine\'s own sign-in), and a throwing load never rejects', async () => {
  const t = setup([{ token: 'tok', line: 'good' }, { token: null, line: 'no account switch; they use this machine\'s own Claude sign-in.' }, new Error('boom')]);
  await t.signIn.refresh();
  t.tick(SIGN_IN_CACHE_MS); await t.signIn.refresh();
  assert.equal(t.signIn.token(), null);
  t.tick(SIGN_IN_CACHE_MS); await t.signIn.refresh();
  assert.equal(t.signIn.token(), null, 'the throw came with nothing good to keep');
});
