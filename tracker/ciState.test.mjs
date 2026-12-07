/**
 * Tests for the read of the runs on main (tracker/ciState.mjs). None of them
 * calls GitHub.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CI_STATE_KEEP_MS, ghMainRuns, mainRunsCache } from './ciState.mjs';

test('ghMainRuns asks for the newest five runs on main, with a five-second limit', async () => {
  let call;
  const run = (cmd, args, options, done) => { call = { cmd, args, options }; done(null, '[{"status":"completed"}]'); };
  assert.deepEqual(await ghMainRuns({ run })({ repo: 'example/repo' }), [{ status: 'completed' }]);
  assert.equal(call.cmd, 'gh');
  assert.deepEqual(call.args, ['run', 'list', '--repo', 'example/repo', '--branch', 'main', '--limit', '5', '--json', 'status,conclusion,createdAt,url']);
  assert.equal(call.options.timeout, 5_000);
});

test('ghMainRuns answers null on any failure, and never rejects', async () => {
  const failing = [
    (cmd, args, options, done) => done(new Error('timed out'), ''),
    (cmd, args, options, done) => done(null, 'not json'),
    (cmd, args, options, done) => done(null, '{}'),
    () => { throw new Error('no gh'); },
  ];
  for (const run of failing) assert.equal(await ghMainRuns({ run })({ repo: 'example/repo' }), null);
  assert.equal(await ghMainRuns()({ repo: null }), null);
});

test('mainRunsCache keeps each answer for a minute, failures included', async () => {
  let at = 0;
  let calls = 0;
  const cache = mainRunsCache({ now: () => at, read: async () => { calls += 1; throw new Error('down'); } });
  assert.equal(await cache.runsOf('example/repo'), null);
  assert.equal(await cache.runsOf('Example/Repo'), null);
  assert.equal(calls, 1);
  at = CI_STATE_KEEP_MS;
  await cache.runsOf('example/repo');
  assert.equal(calls, 2);
});
