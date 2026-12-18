import test from 'node:test';
import assert from 'node:assert/strict';
import { listSecretNames, runSecretCheck } from './cardCheckDoppler.mjs';

const config = { dopplerProject: 'p', dopplerConfig: 'dev' };
const ran = (out) => (cmd, args) => { ran.args = [cmd, ...args]; return out; };

test('lists names only, from the project and config the settings file names', () => {
  const r = listSecretNames(config, ran({ status: 0, stdout: '{"A":{},"B":{}}', stderr: '' }));
  assert.deepEqual([...r.names], ['A', 'B']);
  assert.deepEqual(ran.args.slice(0, 7), ['doppler', 'secrets', '--project', 'p', '--config', 'dev', '--only-names']);
});

test('a Doppler failure is an error, never an empty list', () => {
  assert.ok(listSecretNames(config, ran({ status: 1, stdout: '', stderr: 'nope' })).error);
  assert.ok(listSecretNames(config, ran({ status: 0, stdout: 'junk', stderr: '' })).error);
  assert.ok(listSecretNames(config, ran({ error: { code: 'ENOENT' } })).error);
  assert.ok(listSecretNames({}, ran({ status: 0, stdout: '{}' })).error);
});

test('runSecretCheck: present, missing, unreadable', () => {
  const check = { names: ['A', 'B'] };
  assert.equal(runSecretCheck(check, config, ran({ status: 0, stdout: '{"A":{},"B":{}}' })).state, 'passed');
  assert.equal(runSecretCheck(check, config, ran({ status: 0, stdout: '{"A":{}}' })).state, 'not-yet');
  assert.equal(runSecretCheck(check, config, ran({ status: 1, stdout: '', stderr: 'down' })).state, 'unreadable');
});
