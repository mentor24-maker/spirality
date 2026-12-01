import test from 'node:test';
import assert from 'node:assert/strict';
import { OPERATOR_SECRET, OperatorTokenError, operatorConfigName, readOperatorToken, secretConfigName, withOperatorToken } from './operatorToken.mjs';
import { TRACKER_SEATS } from './expectedSecrets.mjs';
import { dopplerSecretStore } from '../../tracker/signins.mjs';

const BASE = { dopplerProject: 'proj', dopplerConfig: 'dev' };
const MOVED = { ...BASE, dopplerOperatorConfig: 'dev_operator' };

/** A stand-in doppler: answers `secrets get` from `vault[config][name]`, records every call. */
function fakeDoppler(vault, { fail = null } = {}) {
  const calls = [];
  const run = (args) => {
    calls.push(args);
    const config = args[args.indexOf('--config') + 1];
    if (fail) return { status: 1, stdout: '', stderr: fail };
    const value = vault[config]?.[args[2]];
    if (value == null) return { status: 1, stdout: '', stderr: 'Doppler Error: Could not find requested secret' };
    return { status: 0, stdout: `${value}\n`, stderr: '' };
  };
  return { run, calls };
}

test('the operator\'s secret is the one human seat\'s', () => {
  assert.equal(OPERATOR_SECRET, TRACKER_SEATS.find((s) => s.kind === 'human').secret);
});

test('with no dopplerOperatorConfig, the operator\'s sign-in is dopplerConfig\'s, from the environment, and doppler is never asked', () => {
  const { run, calls } = fakeDoppler({});
  assert.equal(operatorConfigName(BASE), 'dev');
  assert.deepEqual(readOperatorToken({ config: BASE, env: { [OPERATOR_SECRET]: 'held' }, doppler: run }), { token: 'held', where: 'proj/dev', warning: null });
  assert.deepEqual(readOperatorToken({ config: BASE, env: {}, doppler: run }), { token: null, where: 'proj/dev', warning: null });
  const env = { [OPERATOR_SECRET]: 'held', OTHER: 'x' };
  assert.deepEqual(withOperatorToken({ config: BASE, env, doppler: run }), { env, warning: null });
  assert.equal(calls.length, 0);
});

test('with dopplerOperatorConfig set, the sign-in is read from that config only, never the copy in the environment (SP-465)', () => {
  const { run, calls } = fakeDoppler({ dev: { [OPERATOR_SECRET]: 'stale' }, dev_operator: { [OPERATOR_SECRET]: 'moved' } });
  assert.deepEqual(readOperatorToken({ config: MOVED, env: { [OPERATOR_SECRET]: 'stale' }, doppler: run }), { token: 'moved', where: 'proj/dev_operator', warning: null });
  assert.deepEqual(calls[0], ['secrets', 'get', OPERATOR_SECRET, '--project', 'proj', '--config', 'dev_operator', '--plain']);
  const { env } = withOperatorToken({ config: MOVED, env: { [OPERATOR_SECRET]: 'stale', OTHER: 'x' }, doppler: run });
  assert.deepEqual(env, { [OPERATOR_SECRET]: 'moved', OTHER: 'x' });
});

test('a moved config holding no sign-in reads as none, and the environment\'s copy is dropped', () => {
  const { run } = fakeDoppler({ dev_operator: {} });
  assert.equal(readOperatorToken({ config: MOVED, env: { [OPERATOR_SECRET]: 'stale' }, doppler: run }).token, null);
  assert.deepEqual(withOperatorToken({ config: MOVED, env: { [OPERATOR_SECRET]: 'stale', OTHER: 'x' }, doppler: run }), { env: { OTHER: 'x' }, warning: null });
});

test('before the move script has made the operator\'s config, the sign-in doppler run put in the environment is used, with a warning (SP-465 review)', () => {
  const { run } = fakeDoppler({}, { fail: 'Doppler Error: Could not find requested config \'dev_operator\'' });
  const got = readOperatorToken({ config: MOVED, env: { [OPERATOR_SECRET]: 'held' }, doppler: run });
  assert.equal(got.token, 'held');
  assert.equal(got.where, 'proj/dev');
  assert.match(got.warning, /^warning: Doppler proj\/dev_operator, .* does not exist yet, so the sign-in is read from proj\/dev, where the lanes can still read it too\. Run scripts\/move_operator_token\.sh/);
  assert.doesNotMatch(got.warning, /held/);
  assert.deepEqual(withOperatorToken({ config: MOVED, env: { [OPERATOR_SECRET]: 'held', OTHER: 'x' }, doppler: run }).env, { [OPERATOR_SECRET]: 'held', OTHER: 'x' });
  assert.equal(readOperatorToken({ config: MOVED, env: {}, doppler: run }).token, null);
});

test('a config that exists but cannot be read throws, naming the config, never a value', () => {
  const { run } = fakeDoppler({}, { fail: 'Doppler Error: This token does not have access to requested config' });
  assert.throws(() => readOperatorToken({ config: MOVED, env: { [OPERATOR_SECRET]: 'stale' }, doppler: run }), (err) => {
    assert.ok(err instanceof OperatorTokenError);
    assert.match(err.message, /Doppler proj\/dev_operator/);
    assert.doesNotMatch(err.message, /stale/);
    return true;
  });
  assert.throws(() => withOperatorToken({ config: MOVED, env: {}, doppler: () => ({ status: null, stdout: '', stderr: 'could not run doppler (ENOENT)' }) }), /did not run/);
});

test('each seat\'s secret goes to its own config: the operator\'s to dopplerOperatorConfig, every loop\'s to dopplerConfig', () => {
  for (const seat of TRACKER_SEATS) {
    assert.equal(secretConfigName(MOVED, seat.secret), seat.kind === 'human' ? 'dev_operator' : 'dev', seat.secret);
    assert.equal(secretConfigName(BASE, seat.secret), 'dev', seat.secret);
  }
});

test('tracker:signins create writes and reads back the operator\'s token in dopplerOperatorConfig, a loop\'s in dopplerConfig (SP-465)', () => {
  const calls = [];
  const vault = {};
  const run = (args, input) => {
    calls.push(args);
    const key = `${args[args.indexOf('--config') + 1]}/${args[2]}`;
    if (args[1] === 'set') { vault[key] = input; return ''; }
    return `${vault[key]}\n`;
  };
  const store = dopplerSecretStore(MOVED, run);
  store.setSecret(OPERATOR_SECRET, 'op-token');
  store.setSecret('TRACKER_TOKEN_LOOP_BUILD', 'build-token');
  assert.equal(store.getSecret(OPERATOR_SECRET), 'op-token');
  assert.equal(store.getSecret('TRACKER_TOKEN_LOOP_BUILD'), 'build-token');
  assert.deepEqual(vault, { [`dev_operator/${OPERATOR_SECRET}`]: 'op-token', 'dev/TRACKER_TOKEN_LOOP_BUILD': 'build-token' });
  for (const args of calls) assert.ok(!args.includes('op-token') && !args.includes('build-token'), 'a value never on the command line');
  // With no operator config, everything stays in dopplerConfig, as before.
  const before = {};
  dopplerSecretStore(BASE, (args, input) => { before[`${args[args.indexOf('--config') + 1]}/${args[2]}`] = input; return ''; }).setSecret(OPERATOR_SECRET, 'v');
  assert.deepEqual(Object.keys(before), [`dev/${OPERATOR_SECRET}`]);
});
