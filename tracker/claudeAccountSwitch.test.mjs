// The Claude account switch (tracker/claudeAccountSwitch.mjs, SP-642): reads the account in use and the stored accounts, and switches with a read-back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAccountSwitch, SwitchError, SWITCH_WAKES } from './claudeAccountSwitch.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SECRET = 'sk-ant-oat01-NEVER-SHOWN';

/** A fake Doppler: `keys`, the switch `value`, and whether writes work / stick. */
function fakeDoppler({ keys = ['CLAUDE_CODE_OAUTH_TOKEN_ALPHA', 'CLAUDE_CODE_OAUTH_TOKEN_BETA', 'OTHER'], value = 'alpha', writeFails = false, sticks = true } = {}) {
  const state = { value, calls: [] };
  const read = async (cmd, args) => {
    state.calls.push(args.join(' '));
    if (args.includes('--only-names')) return { stdout: JSON.stringify(Object.fromEntries(keys.map((k) => [k, {}]))) };
    if (args[0] === 'secrets' && args[1] === 'get') return { stdout: `${state.value}\n` };
    throw new Error('unexpected read');
  };
  const run = async (cmd, args) => {
    state.calls.push(`WRITE ${args.join(' ')}`);
    if (writeFails) { const e = new Error('no'); e.code = 1; e.stderr = `forbidden ${SECRET}`; throw e; }
    if (sticks) state.value = args.find((a) => a.startsWith('CLAUDE_ACCOUNT=')).slice('CLAUDE_ACCOUNT='.length);
    return { stdout: '' };
  };
  return { state, read, write: { run } };
}

test('state names the account the lanes use and the stored accounts, never a token', async () => {
  const d = fakeDoppler();
  const s = await createAccountSwitch({ project: 'p', config: 'dev', read: d.read, write: d.write }).state();
  assert.deepEqual(s.accounts, ['alpha', 'beta']);
  assert.equal(s.inUse.account, 'alpha');
  assert.equal(s.canSwitch, true);
  assert.ok(!JSON.stringify(s).includes(SECRET));
  const none = await createAccountSwitch({ project: 'p', config: 'dev', read: fakeDoppler({ value: 'gone' }).read }).state();
  assert.equal(none.inUse.account, null, 'a switch naming an account with no token says so');
  assert.match(none.inUse.text, /gone/);
  assert.equal(none.canSwitch, false, 'no write access: the control is off');
});

test('a switch writes, reads back, wakes the lanes and answers the new account', async () => {
  const d = fakeDoppler();
  const woken = [];
  const lines = [];
  const sw = createAccountSwitch({ project: 'p', config: 'dev', read: d.read, write: d.write, wake: async (l) => { woken.push(l); return { code: 0, line: `${l}: woken` }; }, log: (l) => lines.push(l) });
  const done = await sw.switchTo('beta');
  assert.equal(done.state.inUse.account, 'beta');
  assert.deepEqual(woken, [...SWITCH_WAKES]);
  assert.ok(d.state.calls.some((c) => c.startsWith('WRITE secrets set CLAUDE_ACCOUNT=beta')));
  assert.ok(lines.some((l) => /now use beta/.test(l)));
});

test('refusals change nothing: a bad name, no stored token, no write access, a refused write, a read-back that differs', async () => {
  const expectErr = async (p, status, code) => assert.rejects(p, (e) => e instanceof SwitchError && e.status === status && e.code === code && !e.message.includes(SECRET));
  const mk = (d, write = d.write) => createAccountSwitch({ project: 'p', config: 'dev', read: d.read, write, log: () => {} });
  let d = fakeDoppler();
  await expectErr(mk(d).switchTo('bad name'), 400, 'bad-account');
  await expectErr(mk(d).switchTo('gamma'), 409, 'no-token');
  await expectErr(mk(d, { run: null, why: 'no file' }).switchTo('beta'), 409, 'no-write-access');
  assert.ok(!d.state.calls.some((c) => c.startsWith('WRITE')), 'nothing was written');
  d = fakeDoppler({ writeFails: true });
  await expectErr(mk(d).switchTo('beta'), 502, 'write-refused');
  assert.equal(d.state.value, 'alpha');
  d = fakeDoppler({ sticks: false });
  await expectErr(mk(d).switchTo('beta'), 502, 'read-back-mismatch');
});

const NOW = Date.parse('2026-12-19T12:00:00Z');
const record = (out, switchSeen = 'alpha') => JSON.stringify({ out, inUse: '', switchSeen });
const withRecord = (text) => ({ recordFile: '/x/record', readRecord: () => text, now: () => NOW });

test('state names the next stored account when the switch\'s account is out of quota, and says until when', async () => {
  const d = fakeDoppler();
  const s = await createAccountSwitch({ project: 'p', config: 'dev', read: d.read, ...withRecord(record({ alpha: '2026-12-21T07:00:00Z' })) }).state();
  assert.equal(s.inUse.account, 'beta');
  assert.match(s.inUse.text, /alpha, which is out until/);
  assert.match(s.inUse.text, /Account beta/);
});

test('state says every account is out, and when the first resets', async () => {
  const d = fakeDoppler();
  const s = await createAccountSwitch({ project: 'p', config: 'dev', read: d.read, ...withRecord(record({ alpha: '2026-12-21T07:00:00Z', beta: '2026-12-20T07:00:00Z' })) }).state();
  assert.match(s.inUse.text, /Every stored account is out/);
  assert.match(s.inUse.text, /beta is out until/);
  assert.equal(s.inUse.account, 'alpha');
});

test('state ignores an out mark in the past, a missing record and an unreadable one', async () => {
  for (const text of [record({ alpha: '2026-12-18T07:00:00Z' }), null, 'not json']) {
    const s = await createAccountSwitch({ project: 'p', config: 'dev', read: fakeDoppler().read, ...withRecord(text) }).state();
    assert.equal(s.inUse.account, 'alpha');
    assert.equal(s.inUse.text, 'Account alpha');
  }
});

test('state carries the switch\'s own value, apart from the account in use, and says "which is out until" in a full sentence', async () => {
  const out = await createAccountSwitch({ project: 'p', config: 'dev', read: fakeDoppler().read, ...withRecord(record({ alpha: '2026-12-21T07:00:00Z' })) }).state();
  assert.equal(out.switchAccount, 'alpha');
  assert.equal(out.inUse.account, 'beta');
  assert.match(out.inUse.text, /the switch names alpha, which is out until/);
  const all = await createAccountSwitch({ project: 'p', config: 'dev', read: fakeDoppler().read, ...withRecord(record({ alpha: '2026-12-21T07:00:00Z', beta: '2026-12-20T07:00:00Z' })) }).state();
  assert.match(all.inUse.text, /\.$/, 'the all-out sentence ends with a full stop');
  const none = await createAccountSwitch({ project: 'p', config: 'dev', read: fakeDoppler({ value: '' }).read }).state();
  assert.equal(none.switchAccount, null);
});

test('a switch to an account the record marks out still reads back as the switch\'s value, while the lanes use another', async () => {
  const d = fakeDoppler({ value: 'beta' });
  const sw = createAccountSwitch({ project: 'p', config: 'dev', read: d.read, write: d.write, ...withRecord(record({ alpha: '2026-12-21T07:00:00Z' }, '')) });
  const done = await sw.switchTo('alpha');
  assert.equal(done.state.switchAccount, 'alpha');
  assert.equal(done.state.inUse.account, 'beta');
});

test('a wake that fails is reported in the answer, not hidden', async () => {
  const d = fakeDoppler();
  const sw = createAccountSwitch({ project: 'p', config: 'dev', read: d.read, write: d.write, wake: async (l) => (l === 'loop-review' ? { code: 1, line: 'no' } : { code: 0, line: 'ok' }) });
  const done = await sw.switchTo('beta');
  assert.deepEqual(done.woke.filter((w) => !w.ok).map((w) => w.lane), ['loop-review']);
});

test('the text names the switch only when the switch\'s own account is out; other accounts that are out are listed apart', async () => {
  const keys = ['CLAUDE_CODE_OAUTH_TOKEN_ALPHA', 'CLAUDE_CODE_OAUTH_TOKEN_BETA', 'CLAUDE_CODE_OAUTH_TOKEN_GAMMA'];
  const at = async (value, out) => (await createAccountSwitch({ project: 'p', config: 'dev', read: fakeDoppler({ keys, value }).read, ...withRecord(record(out, value)) }).state()).inUse;
  const a = await at('alpha', { beta: '2026-12-21T07:00:00Z' });
  assert.equal(a.account, 'alpha');
  assert.doesNotMatch(a.text, /the switch names/);
  assert.match(a.text, /beta is out until/);
  const b = await at('alpha', { alpha: '2026-12-21T07:00:00Z', beta: '2026-12-20T07:00:00Z' });
  assert.equal(b.account, 'gamma');
  assert.match(b.text, /the switch names alpha, which is out until/);
  assert.doesNotMatch(b.text, /switch names[^;]*beta/);
  assert.match(b.text, /beta is also out until/);
  const c = await at('gamma', { alpha: '2026-12-21T07:00:00Z' });
  assert.equal(c.account, 'gamma');
  assert.doesNotMatch(c.text, /the switch names/);
});

test('a switch that read back still succeeds when the refreshed view cannot be read', async () => {
  const d = fakeDoppler();
  let reads = 0;
  const read = async (cmd, args) => { if (args.includes('--only-names') && ++reads > 1) throw new Error('timeout'); return d.read(cmd, args); };
  const done = await createAccountSwitch({ project: 'p', config: 'dev', read, write: d.write, log: () => {} }).switchTo('beta');
  assert.equal(done.account, 'beta');
  assert.equal(done.state.switchAccount, 'beta');
  assert.match(done.state.note, /could not be refreshed/);
});

test('a write token made after the server started turns the control on without a restart', async () => {
  const d = fakeDoppler();
  let access = { run: null, why: 'there is no file' };
  const sw = createAccountSwitch({ project: 'p', config: 'dev', read: d.read, write: () => access, log: () => {} });
  assert.equal((await sw.state()).canSwitch, false, 'no token yet: the control is off');
  await assert.rejects(sw.switchTo('beta'), (e) => e instanceof SwitchError && e.code === 'no-write-access');
  access = d.write;
  assert.equal((await sw.state()).canSwitch, true, 'the token appeared: the control is on');
  assert.equal((await sw.switchTo('beta')).account, 'beta');
});

/** A fake Doppler for Delete: keys, the switch, token values and a delete that sticks. */
function deleteDoppler({ value = 'alpha', token = 'tok-beta' } = {}) {
  const keys = new Set(['CLAUDE_CODE_OAUTH_TOKEN_ALPHA', 'CLAUDE_CODE_OAUTH_TOKEN_BETA']);
  const calls = [];
  const read = async (cmd, args) => {
    if (args.includes('--only-names')) return { stdout: JSON.stringify(Object.fromEntries([...keys].map((k) => [k, {}]))) };
    if (args[2] === 'CLAUDE_ACCOUNT') return { stdout: `${value}\n` };
    if (args[0] === 'secrets' && args[1] === 'get') return { stdout: `${token}\n` };
    throw new Error('unexpected read');
  };
  const run = async (cmd, args) => { calls.push(args.join(' ')); if (args[1] === 'delete') keys.delete(args[2]); return { stdout: '' }; };
  return { read, write: { run }, calls };
}

test('Delete refuses an account any project\'s loops use, and one whose record cannot be read', async () => {
  const records = { '/l/spirality-claude-accounts': JSON.stringify({ out: {}, inUse: 'alpha', switchSeen: 'alpha' }), '/l/starcaster-claude-accounts': JSON.stringify({ out: {}, inUse: 'beta', switchSeen: 'alpha' }) };
  const files = () => Object.keys(records).map((file) => ({ project: file.split('/').pop().replace('-claude-accounts', ''), file }));
  const mk = (d, extra = {}) => createAccountSwitch({ project: 'p', config: 'dev', read: d.read, write: d.write, log: () => {}, recordFile: '/l/spirality-claude-accounts', recordFiles: files, readRecord: (f) => records[f] ?? null, now: () => NOW, ...extra });
  let d = deleteDoppler();
  await assert.rejects(mk(d).removeAccount('beta'), (e) => e instanceof SwitchError && e.code === 'account-in-use' && /starcaster/.test(e.message));
  assert.ok(!d.calls.length, 'nothing was deleted');
  records['/l/starcaster-claude-accounts'] = '{not json';
  await assert.rejects(mk(d).removeAccount('beta'), (e) => e.code === 'record-unreadable' && /starcaster/.test(e.message));
  await assert.rejects(mk(d, { recordFiles: () => { throw new Error('no folder'); } }).removeAccount('beta'), (e) => e.code === 'record-unreadable');
  assert.ok(!d.calls.length);
  records['/l/starcaster-claude-accounts'] = JSON.stringify({ out: {}, inUse: 'alpha', switchSeen: 'alpha' });
  await mk(d).removeAccount('beta');
  assert.ok(d.calls.some((c) => c.includes('delete CLAUDE_CODE_OAUTH_TOKEN_BETA')), 'with no project using it, the delete goes through');
});

test('Delete refuses when another project\'s record is a real file that cannot be read, and treats a missing one as no record', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acct-rec-'));
  const mine = join(dir, 'spirality-claude-accounts');
  const theirs = join(dir, 'starcaster-claude-accounts');
  writeFileSync(mine, JSON.stringify({ out: {}, inUse: 'alpha', switchSeen: 'alpha' }));
  mkdirSync(theirs); // reading a folder as a file fails with EISDIR, not ENOENT
  const files = () => [{ project: 'spirality', file: mine }, { project: 'starcaster', file: theirs }];
  const d = deleteDoppler();
  const mk = () => createAccountSwitch({ project: 'p', config: 'dev', read: d.read, write: d.write, log: () => {}, recordFile: mine, recordFiles: files, now: () => NOW });
  await assert.rejects(mk().removeAccount('beta'), (e) => e.code === 'record-unreadable' && /starcaster/.test(e.message));
  assert.ok(!d.calls.length, 'nothing was deleted');
  rmSync(theirs, { recursive: true });
  await mk().removeAccount('beta');
  assert.ok(d.calls.some((c) => c.includes('delete CLAUDE_CODE_OAUTH_TOKEN_BETA')), 'a missing record is no record');
  rmSync(dir, { recursive: true, force: true });
});

test('after a hand switch to an account the record marks out, the row is not "out" any more', async () => {
  const d = fakeDoppler({ value: 'beta' });
  const s = await createAccountSwitch({ project: 'p', config: 'dev', read: d.read, ...withRecord(record({ beta: '2026-12-21T07:00:00Z' }, 'alpha')) }).state();
  assert.equal(s.inUse.account, 'beta');
  assert.deepEqual(s.out, [], 'the old mark is ignored, as the lanes ignore it');
  const still = await createAccountSwitch({ project: 'p', config: 'dev', read: d.read, ...withRecord(record({ alpha: '2026-12-21T07:00:00Z' }, 'alpha')) }).state();
  assert.equal(still.out.length, 1, 'another account\'s mark still shows');
});

test('an empty or many-word stored token is a problem, never passed on', async () => {
  for (const bad of ['', '  ', 'two words']) {
    const d = deleteDoppler({ token: bad });
    await assert.rejects(createAccountSwitch({ project: 'p', config: 'dev', read: d.read, write: d.write }).tokenOf('beta'), (e) => e instanceof SwitchError && e.code === 'doppler-unreadable');
  }
  const d = deleteDoppler({ token: 'one-word' });
  assert.equal(await createAccountSwitch({ project: 'p', config: 'dev', read: d.read }).tokenOf('beta'), 'one-word');
});
