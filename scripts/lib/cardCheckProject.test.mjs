import test from 'node:test';
import assert from 'node:assert/strict';
import { runProjectCheck } from './cardCheckProject.mjs';

const config = { cardChecks: [{ name: 'db-file-run', command: ['node', 'scripts/has_run.mjs'], timeoutSeconds: 7 }] };
const check = { found: true, kind: 'project', name: 'db-file-run' };
const ran = (result) => { const calls = []; const run = (...a) => { calls.push(a); return result; }; return { calls, run }; };

test('exit 0 passes, and the command comes from the settings, with no shell and a time limit', () => {
  const { calls, run } = ran({ status: 0, stdout: '', stderr: '' });
  assert.equal(runProjectCheck(check, config, { cwd: '/proj', env: { A: '1', TRACKER_TOKEN: 'secret-secret' }, run }).state, 'passed');
  const [cmd, args, opts] = calls[0];
  assert.deepEqual([cmd, args], ['node', ['scripts/has_run.mjs']]);
  assert.equal(opts.shell, false);
  assert.equal(opts.timeout, 7000);
  assert.equal(opts.cwd, '/proj');
  assert.deepEqual(opts.env, { A: '1' });
});

test('exit 3 leaves it with Dane; any other exit, a time-out and a command that cannot start cannot tell', () => {
  const state = (result) => runProjectCheck(check, config, { run: ran(result).run });
  assert.equal(state({ status: 3 }).state, 'not-yet');
  assert.equal(state({ status: 1, stdout: 'table missing\nmore' }).state, 'unreadable');
  assert.match(state({ status: 1, stdout: 'table missing\nmore' }).why, /exited 1: table missing$/);
  assert.equal(state({ status: null, signal: 'SIGTERM', error: Object.assign(new Error('x'), { code: 'ETIMEDOUT' }) }).state, 'unreadable');
  assert.match(state({ status: null, signal: 'SIGTERM', error: Object.assign(new Error('x'), { code: 'ETIMEDOUT' }) }).why, /7 seconds/);
  const gone = state({ status: null, error: Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' }) });
  assert.equal(gone.state, 'unreadable');
  assert.match(gone.why, /could not be started/);
});

test('a name the settings do not list is unlisted and runs nothing', () => {
  const { calls, run } = ran({ status: 0 });
  assert.equal(runProjectCheck({ ...check, name: 'other' }, config, { run }).state, 'unlisted');
  assert.equal(runProjectCheck(check, {}, { run }).state, 'unlisted');
  assert.equal(calls.length, 0);
});

test('only the first line is kept and a secret-looking value is hidden', () => {
  const key = 'sk_live_abcdefgh12345';
  const r = runProjectCheck(check, config, { env: { API_KEY: key }, run: ran({ status: 2, stdout: `bad ${key} here\nsecond` }).run });
  assert.ok(!r.why.includes(key));
  assert.ok(!r.why.includes('second'));
});
