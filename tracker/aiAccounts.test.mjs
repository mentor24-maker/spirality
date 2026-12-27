// The AI Account table on Settings (SP-798): the rows, adding and renewing a sign-in, deleting, the routes, and what is drawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { openStore } from './store.mjs';
import { startServer } from './server.mjs';
import { createAccountSwitch, SwitchError } from './claudeAccountSwitch.mjs';
import { createAiAccounts, sameReading } from './aiAccounts.mjs';
import { startSetupToken, linkIn, tokenIn, plainText, codeValid, setupEnv, SetupTokenError } from './claudeSetupToken.mjs';
import { readAccountUsage } from './accountUsage.mjs';
import { fakeDoppler, seedDemo, tickingClock } from './demoData.mjs';
import { renderAiAccount, renderAddAccount, renderSignInStep, renderEditAccount, usageCell } from './web/render.mjs';

const TOKEN = `sk-ant-oat01-${'NEVERSHOWN'.repeat(4)}`;
const CODE = 'one-time-code#state-1';
const LINK = 'https://claude.ai/oauth/authorize?code=true&client_id=x';
const refused = (status, code) => (e) => e instanceof SwitchError && e.status === status && e.code === code && !e.message.includes(TOKEN);

function setup({ out = null, submit = async () => TOKEN, usage = async () => ({ windows: [] }) } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-accounts-'));
  const store = openStore(join(dir, 'tracker.db'));
  const doppler = fakeDoppler({ CLAUDE_ACCOUNT: 'alpha', CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'tok-alpha', CLAUDE_CODE_OAUTH_TOKEN_BETA: 'tok-beta', OTHER: 'x' });
  const lines = [];
  const runs = [];
  const log = (l) => lines.push(l);
  const accountSwitch = createAccountSwitch({ project: 'p', config: 'dev', read: doppler.run, write: { run: doppler.run }, log, recordFile: out ? 'r' : null, readRecord: () => JSON.stringify({ out, switchSeen: 'alpha' }) });
  const ai = createAiAccounts({ accountSwitch, store, log, readUsage: usage, startSetup: () => { const run = { link: Promise.resolve(LINK), submit, cancelled: false, cancel() { this.cancelled = true; } }; runs.push(run); return run; } });
  return { store, doppler, lines, runs, accountSwitch, ai, view: () => ai.view({ weekStart: '2026-01-01T00:00:00.000Z' }), done: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('the table has a row per stored account, also one the tracker never saw added, and marks the one in use and the one that is out', async () => {
  const f = setup({ out: { alpha: new Date(Date.now() + 3600_000).toISOString() } });
  try {
    const v = await f.view();
    assert.deepEqual(v.rows.map((r) => [r.name, r.label, r.chosen, r.inUse, Boolean(r.outUntil), r.signedInAt]), [['alpha', 'alpha', true, false, true, null], ['beta', 'beta', false, true, false, null]]);
    assert.ok(!JSON.stringify(v).includes('tok-'), 'no token in the answer');
  } finally { f.done(); }
});

test('adding an account: link, code, the token to Doppler on standard input and read back, never on a command line or in a log', async () => {
  const f = setup();
  try {
    const s = await f.ai.startSignIn({ account: 'Gamma_1', note: 'spare' });
    assert.equal(s.link, LINK);
    await assert.rejects(f.ai.finishSignIn(s.id, 'x y'), refused(400, 'bad-code'), 'a mistyped code leaves the link working');
    await f.ai.finishSignIn(s.id, ` ${CODE}\n`);
    assert.equal(f.doppler.state.keys.CLAUDE_CODE_OAUTH_TOKEN_GAMMA_1, TOKEN);
    assert.equal(f.doppler.state.keys.CLAUDE_ACCOUNT, 'alpha', 'adding never switches');
    const row = (await f.view()).rows.find((r) => r.name === 'gamma_1');
    assert.deepEqual([row.label, row.note, Boolean(row.expiresAt)], ['Gamma_1', 'spare', true]);
    assert.ok(![...f.doppler.state.calls, ...f.lines].some((l) => l.includes(TOKEN) || l.includes(CODE)));
    assert.ok(f.runs[0].cancelled, 'the run is ended');
    await assert.rejects(f.ai.finishSignIn(s.id, CODE), refused(410, 'sign-in-gone'), 'a used link is gone');
  } finally { f.done(); }
});

test('refusals: a bad name, a name already stored, renewing one that is not, and a newer link replacing an older one', async () => {
  const f = setup();
  try {
    await assert.rejects(f.ai.startSignIn({ account: 'a@b.c' }), refused(400, 'bad-account'));
    await assert.rejects(f.ai.startSignIn({ account: 'BETA' }), refused(409, 'account-exists'));
    await assert.rejects(f.ai.startSignIn({ account: 'gamma', renew: true }), refused(404, 'unknown-account'));
    await assert.rejects(f.ai.startSignIn({ account: 'gamma', provider: 'other' }), refused(400, 'bad-provider'));
    assert.equal(f.runs.length, 0, 'claude never ran');
    const first = await f.ai.startSignIn({ account: 'gamma' });
    await f.ai.startSignIn({ account: 'beta', renew: true });
    assert.ok(f.runs[0].cancelled);
    await assert.rejects(f.ai.finishSignIn(first.id, CODE), refused(410, 'sign-in-gone'));
  } finally { f.done(); }
});

test('Doppler refusing the write can be tried again without a new sign-in, and nothing is recorded meanwhile', async () => {
  let asked = 0;
  const f = setup({ submit: async () => { asked += 1; return TOKEN; } });
  try {
    const s = await f.ai.startSignIn({ account: 'gamma' });
    f.doppler.state.refuse = true;
    await assert.rejects(f.ai.finishSignIn(s.id, CODE), refused(502, 'write-refused'));
    assert.deepEqual(f.store.listAiAccounts(), []);
    f.doppler.state.refuse = false;
    await f.ai.finishSignIn(s.id, CODE);
    assert.equal(asked, 1, 'the one-time code is used once');
  } finally { f.done(); }
});

test('delete refuses the account the switch names and the one in use, and takes any other out of Doppler', async () => {
  const f = setup({ out: { alpha: new Date(Date.now() + 3600_000).toISOString() } });
  try {
    await assert.rejects(f.ai.remove('alpha'), refused(409, 'account-in-use'));
    await assert.rejects(f.ai.remove('beta'), refused(409, 'account-in-use'), 'the loops moved to it');
    assert.ok('CLAUDE_CODE_OAUTH_TOKEN_BETA' in f.doppler.state.keys);
  } finally { f.done(); }
  const g = setup();
  try {
    await g.ai.edit('beta', { label: 'Second', note: 'n' });
    assert.equal((await g.view()).rows[1].label, 'Second');
    await assert.rejects(g.ai.edit('beta', { label: ' ' }), refused(400, 'bad-label'));
    await g.ai.remove('beta');
    assert.ok(!('CLAUDE_CODE_OAUTH_TOKEN_BETA' in g.doppler.state.keys));
    assert.deepEqual(g.store.listAiAccounts(), []);
  } finally { g.done(); }
});

test('usage: read signed in as that account, kept, a failed read keeps the last one, and one account stored twice is named', async () => {
  const at = (h) => new Date(Date.now() + h * 3600_000).toISOString();
  const windows = [{ window: 'five_hour', utilization: 0.4, resetsAt: at(1) }, { window: 'seven_day', utilization: 0.1, resetsAt: at(50) }];
  const seen = [];
  let fail = false;
  const f = setup({ usage: async ({ token }) => { seen.push(token); return fail ? { problem: 'no answer' } : { windows }; } });
  try {
    await f.ai.readUsage('alpha');
    await f.ai.readUsage('beta');
    assert.deepEqual(seen, ['tok-alpha', 'tok-beta']);
    assert.deepEqual((await f.view()).rows.map((r) => r.sameAs), ['beta', 'alpha']);
    fail = true;
    assert.equal((await f.ai.readUsage('alpha')).problem, 'no answer');
    assert.equal((await f.view()).rows[0].usage.windows.length, 2);
    assert.equal(sameReading({ windows }, { windows: [windows[0]] }, Date.now()), false);
    assert.equal(sameReading({ windows }, { windows }, Date.parse(at(60))), false, 'windows that have ended say nothing');
  } finally { f.done(); }
});

test('what the terminal draws: the link and the token are read whole, on Claude\'s addresses only', () => {
  assert.equal(linkIn(`\x1b]8;;${LINK}`), null, 'not all here yet');
  assert.equal(linkIn(`\x1b]8;;${LINK}\x07${LINK}\x1b]8;;\x07`), LINK);
  assert.equal(linkIn('https://claude.ai.evil.example/oauth/authorize?x=1 '), null);
  assert.equal(tokenIn(`Your token:\r\n ${TOKEN}`), null);
  assert.equal(tokenIn(`Your token:\r\n\x1b[33m${TOKEN}\x1b[39m\r\n`), TOKEN);
  assert.equal(plainText('\x1b[2Ka\x1b[4Gb'), 'a b');
  assert.ok(codeValid(CODE) && !codeValid('short') && !codeValid('abcdefgh\x03') && !codeValid('two words here'));
  const env = setupEnv({ PATH: '/x', CLAUDE_CODE_OAUTH_TOKEN: 't', DOPPLER_TOKEN: 'd' });
  assert.deepEqual([env.PATH, env.CLAUDE_CODE_OAUTH_TOKEN, env.DOPPLER_TOKEN, env.BROWSER], ['/x', undefined, undefined, '/usr/bin/true']);
});

/** A stand-in for the expect run: `type` answers what each typed line draws. */
function fakeRun(type) {
  return () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => child.emit('close');
    child.stdin.on('data', (d) => child.stdout.write(type(String(d))));
    setImmediate(() => child.stdout.write(`Use the URL below\r\n${LINK}\r\n`));
    return child;
  };
}

test('a sign-in run answers the token, and a refused code says why without repeating it', async () => {
  const good = startSetupToken({ run: fakeRun(() => `\r\n${TOKEN}\r\n`) });
  assert.equal(await good.link, LINK);
  assert.equal(await good.submit(CODE), TOKEN);
  const bad = startSetupToken({ run: fakeRun((l) => `OAuth error: ${l.trim()} wasn't accepted.\r\n`) });
  await bad.link;
  await assert.rejects(bad.submit(CODE), (e) => e instanceof SetupTokenError && e.code === 'refused' && !e.message.includes(CODE) && /accept/.test(e.message));
  const slow = startSetupToken({ run: fakeRun(() => ''), tokenLimitMs: 20 });
  await slow.link;
  await assert.rejects(slow.submit(CODE), (e) => e.code === 'too-slow');
});

test('the real terminal run (setup_token.exp) passes text both ways', { skip: !existsSync('/usr/bin/expect') && 'no expect on this machine' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'setup-token-'));
  try {
    const stub = join(dir, 'claude');
    writeFileSync(stub, `#!/bin/bash\n[ "$1" = setup-token ] && [ -t 0 ] || exit 3\nprintf '${LINK}\\r\\n > '\nIFS= read -r code\n[ "$code" = '${CODE}' ] && printf '\\r\\n${TOKEN}\\r\\n' || printf 'OAuth error: no.\\r\\n'\nsleep 5\n`);
    chmodSync(stub, 0o755);
    const run = startSetupToken({ command: stub, linkLimitMs: 15000, tokenLimitMs: 15000 });
    assert.equal(await run.link, LINK);
    assert.equal(await run.submit(CODE), TOKEN);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the usage run answers the windows, or says plainly why not, never the token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'usage-stub-'));
  const stub = (name, body) => { const p = join(dir, name); writeFileSync(p, `#!/bin/bash\n${body}\n`); chmodSync(p, 0o755); return p; };
  try {
    const event = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.25, resetsAt: 1900000000 } } } });
    const ok = await readAccountUsage({ command: stub('ok', `[ "$CLAUDE_CODE_OAUTH_TOKEN" = '${TOKEN}' ] && echo '${event}'`), token: TOKEN });
    assert.deepEqual(ok, { windows: [{ window: 'five_hour', utilization: 0.25, resetsAt: new Date(1900000000000).toISOString() }] });
    const bad = await readAccountUsage({ command: stub('bad', `echo '{"type":"result","is_error":true,"result":"Invalid ${TOKEN}"}'; exit 1`), token: TOKEN });
    assert.equal(bad.problem, 'Claude said: Invalid [token]');
    assert.match((await readAccountUsage({ command: join(dir, 'none'), token: TOKEN })).problem, /could not be run \(ENOENT\)/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the routes: everyone on the project reads the table, only the operator changes anything, and no token is in an answer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-routes-'));
  const clock = tickingClock();
  const store = openStore(join(dir, 'tracker.db'), { now: clock });
  const seed = seedDemo(store, { clock });
  const loop = store.issueToken(seed.loop.id);
  const f = setup();
  const ai = createAiAccounts({ accountSwitch: f.accountSwitch, store, readUsage: async () => ({ problem: 'no answer' }), startSetup: () => ({ link: Promise.resolve(LINK), submit: async () => TOKEN, cancel() {} }) });
  const server = await startServer({ store, port: 0, accountSwitch: f.accountSwitch, aiAccounts: ai, ownProject: 'alpha' });
  const texts = [];
  const call = async (method, path, body, token = seed.token) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/projects/${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const text = await res.text();
    texts.push(text);
    return { status: res.status, body: JSON.parse(text) };
  };
  try {
    const seen = await call('GET', 'alpha/ai-accounts');
    assert.deepEqual([seen.status, seen.body.rows.length, seen.body.isOperator, seen.body.stopAt], [200, 2, true, 95]);
    const asLoop = await call('GET', 'alpha/ai-accounts', undefined, loop);
    assert.deepEqual([asLoop.body.isOperator, asLoop.body.canSwitch, 'note' in asLoop.body.rows[0], 'why' in asLoop.body], [false, false, false, false]);
    for (const [m, p, b] of [['POST', 'ai-sign-in', { account: 'gamma' }], ['POST', 'ai-sign-in/x', { code: CODE }], ['DELETE', 'ai-sign-in/x'], ['PATCH', 'ai-accounts/beta', { note: 'x' }], ['DELETE', 'ai-accounts/beta'], ['POST', 'ai-accounts/beta/usage', {}]]) {
      assert.equal((await call(m, `alpha/${p}`, b, loop)).status, 403, `${m} ${p}`);
    }
    assert.equal((await call('GET', 'beta/ai-accounts')).body.available, false, 'the home project only');
    assert.equal((await call('POST', 'beta/ai-sign-in', { account: 'gamma' })).status, 409);
    const started = await call('POST', 'alpha/ai-sign-in', { provider: 'anthropic', account: 'gamma', note: '' });
    assert.deepEqual([started.status, started.body.link], [201, LINK]);
    assert.deepEqual((await call('POST', `alpha/ai-sign-in/${started.body.id}`, { code: CODE })).body, { account: 'gamma' });
    assert.equal((await call('PATCH', 'alpha/ai-accounts/gamma', { label: 'Third' })).body.label, 'Third');
    assert.equal((await call('POST', 'alpha/ai-accounts/gamma/usage', {})).body.problem, 'no answer');
    assert.equal((await call('DELETE', 'alpha/ai-accounts/alpha')).status, 409);
    assert.equal((await call('DELETE', 'alpha/ai-accounts/gamma')).status, 200);
    assert.equal((await call('GET', 'alpha/ai-accounts')).body.rows.length, 2);
    assert.ok(!texts.join('').includes(TOKEN));
  } finally {
    await new Promise((r) => server.close(r));
    store.close();
    f.done();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('what is drawn: the headings, a radio per account with the one in use on, Switch to off for the chosen one, and nothing to press for anyone else', () => {
  const now = Date.parse('2026-12-27T18:00:00Z');
  const timeOf = (iso) => `at ${iso}`;
  const row = (name, more = {}) => ({ provider: 'anthropic', providerLabel: 'Anthropic', name, label: name, note: '', inUse: false, chosen: false, outUntil: null, usage: null, week: { actions: 0, tokens: 0 }, signedInAt: null, expiresAt: null, sameAs: null, ...more });
  const usage = { at: '2026-12-27T17:00:00Z', windows: [{ window: 'five_hour', utilization: 0.37, resetsAt: '2026-12-27T19:00:00Z' }, { window: 'seven_day', utilization: 0.9, resetsAt: '2026-12-27T17:30:00Z' }] };
  const view = { available: true, isOperator: true, canSwitch: true, stopAt: 97, providers: [{ id: 'anthropic', label: 'Anthropic' }], inUse: { account: 'alpha', text: 'Account alpha' }, rows: [row('alpha', { inUse: true, chosen: true, usage }), row('beta', { note: '<b>x</b>' })] };
  const draw = (v, picked) => renderAiAccount(v, { timeOf, picked, icons: () => 'ICONS', now });
  const html = draw(view, 'alpha');
  assert.match(html, /<h2>AI Account<\/h2>\s*<h3 class="running-on">Currently Running On: Anthropic \| alpha<\/h3>/);
  assert.match(html, /value="alpha"[^>]* checked>/);
  assert.match(html, /switch-account" disabled><span>Switch to: <span class="switch-target">Anthropic \| alpha/);
  assert.match(draw(view, 'beta'), /switch-account"><span>Switch to: <span class="switch-target">Anthropic \| beta/);
  assert.match(html, /37% used/);
  assert.match(usageCell(view.rows[0], 'seven_day', { timeOf, now }), /^<span class="reading">Reset/, 'a window that has ended does not show its old figure');
  assert.ok(!html.includes('<b>x</b>'), 'a note is escaped');
  const viewer = draw({ ...view, isOperator: false, canSwitch: false }, 'alpha');
  assert.ok(!/<button|type="radio"|ICONS/.test(viewer));
  const off = draw({ ...view, canSwitch: false, why: 'there is no file at ~/x' }, 'alpha');
  assert.match(off, /is off: there is no file at ~\/x\./);
  assert.ok(!/switch-account"|add-account/.test(off));
  const clone = renderAddAccount(view, view.rows[1]);
  assert.match(clone, /Clone Account/);
  assert.match(clone, /&lt;b&gt;x/);
  assert.match(renderSignInStep({ label: 'gamma', link: LINK }), /href="https:\/\/claude\.ai\/oauth\/authorize\?code=true&amp;client_id=x"/);
  assert.match(renderEditAccount(view.rows[1]), /Sign In Again/);
});

test('Cancel while Claude is checking the code stores nothing; the old token stays', async () => {
  let release;
  const f = setup({ submit: () => new Promise((r) => { release = () => r(TOKEN); }) });
  try {
    const s = await f.ai.startSignIn({ account: 'beta', renew: true });
    const finishing = f.ai.finishSignIn(s.id, CODE);
    await new Promise((r) => setImmediate(r));
    f.ai.cancelSignIn(s.id);
    release();
    await assert.rejects(finishing, refused(410, 'sign-in-gone'));
    assert.equal(f.doppler.state.keys.CLAUDE_CODE_OAUTH_TOKEN_BETA, 'tok-beta', 'the good token was not replaced');
  } finally { f.done(); }
});

test('Cancel once the write to Doppler has started is refused, and the sign-in finishes', async () => {
  const f = setup();
  try {
    const s = await f.ai.startSignIn({ account: 'gamma' });
    const realStore = f.accountSwitch.storeToken;
    let cancelled;
    f.accountSwitch.storeToken = async (...a) => {
      try { f.ai.cancelSignIn(s.id); } catch (err) { cancelled = err; }
      return realStore(...a);
    };
    await f.ai.finishSignIn(s.id, CODE);
    assert.ok(cancelled instanceof SwitchError && cancelled.code === 'sign-in-saving');
    assert.equal(f.doppler.state.keys.CLAUDE_CODE_OAUTH_TOKEN_GAMMA, TOKEN);
  } finally { f.done(); }
});

test('a usage reading begun before a new sign-in is neither joined nor kept as the new one\'s', async () => {
  const releases = [];
  const f = setup({ usage: () => new Promise((r) => releases.push(r)) });
  try {
    const old = f.ai.readUsage('beta');
    for (let i = 0; i < 50 && releases.length < 1; i += 1) await new Promise((r) => setTimeout(r, 5));
    const s = await f.ai.startSignIn({ account: 'beta', renew: true });
    await f.ai.finishSignIn(s.id, CODE);
    const fresh = f.ai.readUsage('beta');
    for (let i = 0; i < 50 && releases.length < 2; i += 1) await new Promise((r) => setTimeout(r, 5));
    assert.equal(releases.length, 2, 'the new sign-in got its own reading');
    releases[0]({ windows: [{ window: 'five_hour', resetsAt: null }] });
    assert.ok((await old).problem, 'the old reading is reported dropped');
    assert.equal(f.store.listAiAccounts().find((r) => r.name === 'beta')?.usage ?? null, null, 'nothing kept from it');
    releases[1]({ windows: [{ window: 'five_hour', resetsAt: null }] });
    assert.equal((await fresh).problem, null);
    assert.ok(f.store.listAiAccounts().find((r) => r.name === 'beta').usage);
  } finally { f.done(); }
});
