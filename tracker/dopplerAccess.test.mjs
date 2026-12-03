// dopplerAccess (tracker/dopplerAccess.mjs): the server reads Doppler with the
// lanes' scoped token file, so a tracker started at boot with nobody logged
// in still has its keys, and every other case says why in one line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dopplerAccess, expandHome } from './dopplerAccess.mjs';

const TOKEN = 'dp.st.lanes.fakefakefake';
const config = (over = {}) => () => ({ dopplerProject: 'proj', dopplerConfig: 'dev', dopplerLaneTokenFile: '~/.config/x/lanes.doppler-token', ...over });

/** A stand-in execFile that records the options each command got. */
function recorder() {
  const calls = [];
  const exec = async (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { stdout: '' }; };
  return { calls, exec };
}

test('expandHome turns a leading ~ into the home folder and leaves anything else alone', () => {
  assert.equal(expandHome('~/a/b', '/Users/me'), '/Users/me/a/b');
  assert.equal(expandHome('~', '/Users/me'), '/Users/me');
  assert.equal(expandHome('/abs/~/x', '/Users/me'), '/abs/~/x');
});

test('a token file holding one word: every doppler command gets it as DOPPLER_TOKEN, and the line names the file, never the value', async () => {
  const { calls, exec } = recorder();
  const read = (file) => { assert.equal(file, '/Users/me/.config/x/lanes.doppler-token'); return `${TOKEN}\n`; };
  const d = dopplerAccess({ env: { HOME: '/Users/me', PATH: '/bin' }, loadConfig: config(), read, home: '/Users/me', exec });
  await d.run('doppler', ['secrets', 'get', 'X'], { timeout: 5 });
  assert.equal(calls[0].opts.env.DOPPLER_TOKEN, TOKEN);
  assert.equal(calls[0].opts.env.PATH, '/bin', 'the rest of the environment passes through');
  assert.equal(calls[0].opts.timeout, 5, 'the caller\'s options are kept');
  assert.match(d.line, /lanes' service token from \/Users\/me\/\.config\/x\/lanes\.doppler-token, which reads proj\/dev only and needs no login/);
  assert.ok(!d.line.includes(TOKEN));
});

test('every way there is no usable token leaves the machine\'s own login, says why, and never stops', async () => {
  const cases = [
    [{ loadConfig: () => { throw new Error('broken'); } }, /the project config is not usable \(broken\)/],
    [{ loadConfig: config({ dopplerLaneTokenFile: null }) }, /names no dopplerLaneTokenFile/],
    [{ read: () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); } }, /there is no file at \/h\/\.config\/x\/lanes\.doppler-token/],
    [{ read: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } }, /could not be read \(EACCES\)/],
    [{ read: () => '\n' }, /is empty/],
    [{ read: () => 'two words\n' }, /does not hold a single word/],
  ];
  for (const [over, why] of cases) {
    const { calls, exec } = recorder();
    const d = dopplerAccess({ env: {}, loadConfig: config(), read: () => TOKEN, home: '/h', exec, ...over });
    assert.match(d.line, why);
    assert.match(d.line, /^Doppler: through this machine's own login, because .* locked after a restart with nobody logged in/);
    await d.run('doppler', ['x'], {});
    assert.equal(calls[0].opts.env, undefined, 'no DOPPLER_TOKEN is added');
  }
});

test('a DOPPLER_TOKEN already in the server\'s environment is used as it is', () => {
  const d = dopplerAccess({ env: { DOPPLER_TOKEN: TOKEN }, loadConfig: () => { throw new Error('not asked'); } });
  assert.match(d.line, /DOPPLER_TOKEN in the server's own environment/);
  assert.ok(!d.line.includes(TOKEN));
});
