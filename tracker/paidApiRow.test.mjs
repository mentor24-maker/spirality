// The paid API key's row on the AI Account table: its figures, the operator's switch and the refusals around it, the way a plan account takes it away, and the automatic return.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from './store.mjs';
import { startServer } from './server.mjs';
import { createAccountSwitch, SwitchError } from './claudeAccountSwitch.mjs';
import { createAiAccounts } from './aiAccounts.mjs';
import { fakeDoppler, seedDemo, tickingClock } from './demoData.mjs';
import { renderAiAccount, paidSwitchQuestion } from './web/render.mjs';

const KEY = 'sk-ant-api03-NEVERSHOWN';
const later = () => new Date(Date.now() + 3600_000).toISOString();
const refused = (status, code) => (e) => e instanceof SwitchError && e.status === status && e.code === code && !e.message.includes(KEY);
const spendOf = (verdict = 'open') => () => ({ verdict, today: verdict === 'open' ? '4.20' : '50.00', month: '61.35', limit: 50, secondsToMidnight: 3600, unknownModels: [], pricesReadOn: '2026-12-30' });

function setup({ out = {}, keys = {}, spend = spendOf(), usage = async () => ({ windows: [] }), stopPct = () => 95 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'paid-api-'));
  const store = openStore(join(dir, 'tracker.db'));
  const doppler = fakeDoppler({ CLAUDE_ACCOUNT: 'alpha', CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'tok-alpha', CLAUDE_CODE_OAUTH_TOKEN_BETA: 'tok-beta', CLAUDE_PAID_API_KEY: KEY, ...keys });
  const lines = [];
  const woken = [];
  const record = { out, switchSeen: 'alpha' };
  const accountSwitch = createAccountSwitch({ project: 'p', config: 'dev', read: doppler.run, write: { run: doppler.run }, wake: async (l) => { woken.push(l); return { code: 0, line: '' }; }, log: (l) => lines.push(l), recordFile: 'r', readRecord: () => JSON.stringify(record) });
  const ai = createAiAccounts({ accountSwitch, store, log: (l) => lines.push(l), readUsage: usage, paidSpend: spend, stopPct });
  return { store, doppler, lines, woken, record, accountSwitch, ai, view: () => ai.view({ weekStart: '2026-01-01T00:00:00.000Z' }), done: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const bothOut = () => ({ alpha: later(), beta: later() });

test('the row shows once the key is stored, with spend and no key value; with none stored there is no row', async () => {
  const f = setup();
  try {
    const v = await f.view();
    const row = v.rows.find((r) => r.paid);
    assert.deepEqual([row.name, row.label, row.paid.today, row.paid.month, row.paid.limit, row.paid.on, row.inUse], ['paid_api', 'Paid API Key', '4.20', '61.35', 50, false, false]);
    assert.ok(!JSON.stringify(v).includes(KEY));
  } finally { f.done(); }
  const none = setup({ keys: { CLAUDE_PAID_API_KEY: undefined } });
  delete none.doppler.state.keys.CLAUDE_PAID_API_KEY;
  try {
    const v = await none.view();
    assert.ok(!v.rows.some((r) => r.paid));
    assert.equal(v.paid.stored, false);
    assert.match(renderAiAccount({ ...v, isOperator: true, canSwitch: true }, { timeOf: String, picked: 'alpha', icons: () => '' }), /paid-key-missing[^>]*>.*platform\.claude\.com\/settings\/keys.*project p, config dev, as CLAUDE_PAID_API_KEY/);
    await assert.rejects(none.ai.switchToPaid(), refused(409, 'no-paid-key'));
  } finally { none.done(); }
});

test('the switch is refused, changing nothing, while a plan account has quota; the message names it', async () => {
  const f = setup({ out: { alpha: later() } });
  try {
    await assert.rejects(f.ai.switchToPaid(), (e) => refused(409, 'plan-has-quota')(e) && /beta still has quota/.test(e.message));
    assert.ok(!('CLAUDE_PAID_API' in f.doppler.state.keys));
    assert.ok(!f.doppler.state.calls.some((c) => c.includes('secrets set')));
  } finally { f.done(); }
});

test('the switch is refused, changing nothing, at the daily limit', async () => {
  const f = setup({ out: bothOut(), spend: spendOf('closed') });
  try {
    await assert.rejects(f.ai.switchToPaid(), (e) => refused(409, 'limit-reached')(e) && /\$50\.00 has reached the \$50 daily limit/.test(e.message));
    assert.ok(!('CLAUDE_PAID_API' in f.doppler.state.keys));
  } finally { f.done(); }
});

test('with every plan account out and room under the limit the switch is set, read back, and the lanes woken', async () => {
  const f = setup({ out: bothOut() });
  try {
    const done = await f.ai.switchToPaid();
    assert.equal(done.on, true);
    assert.equal(f.doppler.state.keys.CLAUDE_PAID_API, 'on');
    assert.equal(f.doppler.state.keys.CLAUDE_ACCOUNT, 'alpha', 'the plan account switch is left as it was');
    assert.deepEqual(f.woken.sort(), ['loop-build', 'loop-intake', 'loop-review']);
    const v = await f.view();
    const row = v.rows.find((r) => r.paid);
    assert.deepEqual([row.inUse, row.chosen, v.rows.filter((r) => r.inUse).length, v.inUse.account], [true, true, 1, 'paid_api']);
    assert.ok(!v.rows.some((r) => !r.paid && r.chosen), 'no plan account is chosen while the key is on');
    assert.ok(![...f.doppler.state.calls, ...f.lines].some((l) => l.includes(KEY)));
  } finally { f.done(); }
});

test('a write Doppler refuses, or a read-back that differs, is said and never reported as done', async () => {
  const f = setup({ out: bothOut() });
  try {
    f.doppler.state.refuse = true;
    await assert.rejects(f.ai.switchToPaid(), refused(502, 'write-refused'));
    assert.ok(!('CLAUDE_PAID_API' in f.doppler.state.keys));
  } finally { f.done(); }
  const g = setup({ out: bothOut() });
  try {
    const run = g.doppler.run;
    g.accountSwitch.setPaid = (await import('./claudeAccountSwitch.mjs')).createAccountSwitch({ project: 'p', config: 'dev', read: async (c, a) => (a[1] === 'get' && a[2] === 'CLAUDE_PAID_API' ? { stdout: 'off\n' } : run(c, a)), write: { run } }).setPaid;
    await assert.rejects(g.ai.switchToPaid(), refused(502, 'read-back-mismatch'));
  } finally { g.done(); }
});

test('choosing a plan account takes the paid switch away, read back; choosing the paid key never touches the plan switch', async () => {
  const f = setup({ out: bothOut() });
  try {
    await f.ai.switchToPaid();
    const done = await f.accountSwitch.switchTo('beta');
    assert.equal(done.paidCleared, true);
    assert.ok(!('CLAUDE_PAID_API' in f.doppler.state.keys));
    assert.equal(f.doppler.state.keys.CLAUDE_ACCOUNT, 'beta');
    assert.equal((await f.view()).rows.find((r) => r.paid).paid.on, false);
    await assert.rejects(f.accountSwitch.switchTo('paid_api'), refused(400, 'reserved-account'));
  } finally { f.done(); }
});

test('a plan switch that cannot take the paid switch away says the key is still on', async () => {
  const f = setup({ out: bothOut() });
  try {
    await f.ai.switchToPaid();
    const write = f.doppler.run;
    const sw = createAccountSwitch({ project: 'p', config: 'dev', read: f.doppler.run, write: { run: async (c, a) => (a.includes('delete') ? Promise.reject(Object.assign(new Error('no'), { code: 1 })) : write(c, a)) } });
    await assert.rejects(sw.switchTo('beta'), (e) => refused(502, 'paid-not-cleared')(e) && /still switched on/.test(e.message));
  } finally { f.done(); }
});

test('the name paid_api is refused for a plan account', async () => {
  const f = setup();
  try {
    await assert.rejects(f.ai.startSignIn({ account: 'Paid_API' }), refused(400, 'reserved-account'));
    await assert.rejects(f.ai.readUsage('paid_api'), refused(400, 'reserved-account'));
  } finally { f.done(); }
});

test('the automatic return: off once a plan account reads under the cutoff; on while it reads over, cannot be read, or every account is still out', async () => {
  const windows = (five, week) => ({ windows: [{ window: 'five_hour', utilization: five, resetsAt: later() }, { window: 'seven_day', utilization: week, resetsAt: later() }] });
  const cases = [
    ['under the cutoff', { out: { alpha: later() }, usage: async () => windows(0.2, 0.3), expect: 'off-now', on: false }],
    ['over the cutoff', { out: { alpha: later() }, usage: async () => windows(0.2, 0.97), expect: 'kept', on: true }],
    ['cannot be read', { out: { alpha: later() }, usage: async () => ({ problem: 'no answer' }), expect: 'kept', on: true }],
    ['reads nothing', { out: { alpha: later() }, usage: async () => ({ windows: [] }), expect: 'kept', on: true }],
    ['every account still out', { out: bothOut(), usage: async () => assert.fail('no account to read'), expect: 'all-out', on: true }],
  ];
  for (const [name, c] of cases) {
    // The key is switched on while every plan account is out, then one account's out time ends.
    const f = setup({ out: bothOut(), usage: c.usage });
    try {
      await f.ai.switchToPaid();
      f.record.out = c.out;
      const got = await f.ai.returnFromPaid();
      assert.equal(got.kind, c.expect, name);
      assert.equal('CLAUDE_PAID_API' in f.doppler.state.keys, c.on, name);
    } finally { f.done(); }
  }
  const idle = setup({ out: { alpha: later() } });
  try { assert.equal((await idle.ai.returnFromPaid()).kind, 'off', 'nothing to do while the key is off'); assert.ok(!('CLAUDE_PAID_API' in idle.doppler.state.keys)); } finally { idle.done(); }
});

test('the only caller that turns the key on is the operator\'s press', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('.', import.meta.url).pathname;
  const callers = [];
  for (const file of readdirSync(dir, { recursive: true })) {
    if (!/\.mjs$/.test(file) || /\.test\.mjs$/.test(file) || /^node_modules/.test(file)) continue;
    readFileSync(join(dir, file), 'utf8').split('\n').forEach((l, i) => { if (/setPaid\(true\)/.test(l)) callers.push(`${file}:${i + 1}`); });
  }
  assert.equal(callers.length, 1);
  assert.match(callers[0], /^aiAccounts\.mjs:/);
});

test('the routes: only the project\'s operator, signed in as a person, presses the paid switch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'paid-api-'));
  const clock = tickingClock();
  const store = openStore(join(dir, 'tracker.db'), { now: clock });
  const seed = seedDemo(store, { clock });
  const loop = store.issueToken(seed.loop.id);
  const f = setup({ out: bothOut() });
  const ai = createAiAccounts({ accountSwitch: f.accountSwitch, store, readUsage: async () => ({ problem: 'no answer' }), paidSpend: spendOf() });
  const server = await startServer({ store, port: 0, accountSwitch: f.accountSwitch, aiAccounts: ai, ownProject: 'alpha' });
  const call = async (method, path, body, token = seed.token) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/projects/${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  try {
    assert.equal((await call('POST', 'alpha/paid-api', {}, loop)).status, 403);
    assert.equal((await call('POST', 'beta/paid-api', {})).status, 409, 'the home project only');
    assert.ok(!('CLAUDE_PAID_API' in f.doppler.state.keys));
    const seen = await call('GET', 'alpha/ai-accounts', undefined, loop);
    assert.deepEqual(seen.body.paid, { stored: true, on: false }, 'a viewer is not told Doppler\'s project');
    const done = await call('POST', 'alpha/paid-api', {});
    assert.deepEqual([done.status, done.body.on], [200, true]);
    assert.equal(f.doppler.state.keys.CLAUDE_PAID_API, 'on');
    // The account route keeps Doppler's project from a loop sign-in, and says the same as Settings about who is in use.
    const acct = await call('GET', 'alpha/claude-account', undefined, loop);
    assert.deepEqual(acct.body.paid, { stored: true, on: true });
    assert.equal(acct.body.inUse.account, 'paid_api');
    assert.equal((await call('GET', 'alpha/claude-account')).body.paid.project, 'p');
  } finally {
    await new Promise((r) => server.close(r));
    store.close();
    f.done();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('what is drawn: spend in place of the bars, no row actions, an ask that names the spend and the limit', async () => {
  const f = setup({ out: bothOut() });
  try {
    await f.ai.switchToPaid();
    const v = { ...(await f.view()), isOperator: true, canSwitch: true, stopAt: 95 };
    const html = renderAiAccount(v, { timeOf: String, picked: 'paid_api', icons: () => 'ICONS' });
    assert.match(html, /Currently Running On: Anthropic \| Paid API Key/);
    assert.match(html, /\$4\.20 today.*\$61\.35 this month\. Daily limit \$50\..*Estimated at list prices/s);
    assert.equal((html.match(/ICONS/g) ?? []).length, 2, 'the two plan accounts have actions; the paid key has none');
    assert.match(paidSwitchQuestion(v.rows.find((r) => r.paid)), /\$4\.20 of the \$50 daily limit/);
    assert.ok(!html.includes(KEY));
  } finally { f.done(); }
});

test('review round: a write that errors but landed is reported as on, and an unreadable one as not known', async () => {
  const f = setup({ out: bothOut() });
  try {
    const inner = f.doppler.run;
    // The write lands in Doppler, then the command reports an error (a timeout).
    const flaky = async (cmd, args, o) => { const r = await inner(cmd, args, o); if (args.includes('set') && args.some((a) => a.startsWith('CLAUDE_PAID_API='))) throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); return r; };
    const sw = createAccountSwitch({ project: 'p', config: 'dev', read: inner, write: { run: flaky }, log: () => {} });
    await assert.rejects(sw.setPaid(true), (e) => refused(502, 'write-landed')(e) && /IS switched on/.test(e.message) && !/Nothing changed/.test(e.message));
    assert.equal(f.doppler.state.keys.CLAUDE_PAID_API, 'on');
    const unread = createAccountSwitch({ project: 'p', config: 'dev', read: async (c, a, o) => { if (a.includes('get')) throw Object.assign(new Error('x'), { code: 1 }); return inner(c, a, o); }, write: { run: flaky }, log: () => {} });
    await assert.rejects(unread.setPaid(true), refused(502, 'write-unknown'));
  } finally { f.done(); }
});

test('review round: with the key stored and every plan account out the page still says the lanes wait, and the moves line needs two plan accounts', async () => {
  const f = setup({ out: bothOut() });
  const draw = (v) => renderAiAccount({ ...v, isOperator: true, canSwitch: true, stopAt: 95 }, { timeOf: String, picked: 'alpha', icons: () => '' });
  try {
    const html = draw(await f.view());
    assert.match(html, /account-now/);
    assert.match(html, /move to the next account by themselves/);
  } finally { f.done(); }
  const one = setup({ out: {} });
  delete one.doppler.state.keys.CLAUDE_CODE_OAUTH_TOKEN_BETA;
  try { assert.doesNotMatch(draw(await one.view()), /move to the next account by themselves/); } finally { one.done(); }
});

test('review round: the switch is refused when the lanes could not reach the key, and the row is not in use then', async () => {
  const none = setup({ out: bothOut() });
  delete none.doppler.state.keys.CLAUDE_CODE_OAUTH_TOKEN_ALPHA;
  delete none.doppler.state.keys.CLAUDE_CODE_OAUTH_TOKEN_BETA;
  try { await assert.rejects(none.ai.switchToPaid(), refused(409, 'no-plan-account')); } finally { none.done(); }
  const unset = setup({ out: bothOut() });
  delete unset.doppler.state.keys.CLAUDE_ACCOUNT;
  try {
    await assert.rejects(unset.ai.switchToPaid(), refused(409, 'no-account-chosen'));
    assert.ok(!('CLAUDE_PAID_API' in unset.doppler.state.keys));
    unset.doppler.state.keys.CLAUDE_PAID_API = 'on';
    assert.equal((await unset.view()).rows.find((r) => r.paid).inUse, false);
  } finally { unset.done(); }
});

test('review round: the automatic return keeps the key on for an account still full, even with the cutoff at 100', async () => {
  const full = async () => ({ windows: [{ window: 'five_hour', utilization: 0.2, resetsAt: later() }, { window: 'seven_day', utilization: 1, resetsAt: later() }] });
  const f = setup({ out: bothOut(), usage: full, stopPct: () => 100 });
  try {
    await f.ai.switchToPaid();
    f.record.out = { alpha: later() };
    assert.equal((await f.ai.returnFromPaid()).kind, 'kept');
    assert.equal(f.doppler.state.keys.CLAUDE_PAID_API, 'on');
  } finally { f.done(); }
});

test('review round 2: a switch-off whose delete errors is read back: gone is success, still there is still on, unreadable is not known', async () => {
  const f = setup({ out: bothOut() });
  try {
    await f.ai.switchToPaid();
    const inner = f.doppler.run;
    const woken = [];
    // The delete lands, then the command reports an error (a timeout).
    const flaky = async (cmd, args, o) => { const r = await inner(cmd, args, o); if (args.includes('delete')) throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); return r; };
    const sw = createAccountSwitch({ project: 'p', config: 'dev', read: inner, write: { run: flaky }, wake: async (l) => { woken.push(l); return { code: 0, line: '' }; }, log: () => {} });
    const done = await sw.setPaid(false);
    assert.equal(done.on, false);
    assert.ok(!('CLAUDE_PAID_API' in f.doppler.state.keys));
    assert.equal(woken.length, 3, 'the lanes are woken: the account did change');
    f.doppler.state.keys.CLAUDE_PAID_API = 'on';
    const stuck = createAccountSwitch({ project: 'p', config: 'dev', read: inner, write: { run: async () => { throw Object.assign(new Error('no'), { code: 1 }); } }, log: () => {} });
    await assert.rejects(stuck.setPaid(false), (e) => refused(502, 'paid-not-cleared')(e) && /still switched on/.test(e.message));
    let deleted = false;
    const unread = createAccountSwitch({ project: 'p', config: 'dev', read: async (c, a, o) => { if (a.includes('--only-names') && deleted) throw Object.assign(new Error('x'), { code: 1 }); return inner(c, a, o); }, write: { run: async () => { deleted = true; throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); } }, log: () => {} });
    await assert.rejects(unread.setPaid(false), (e) => refused(502, 'paid-unknown')(e) && /not known/.test(e.message));
  } finally { f.done(); }
});

test('review round 2: a write that errors but landed wakes the lanes, like a normal press', async () => {
  const f = setup({ out: bothOut() });
  try {
    const inner = f.doppler.run;
    const woken = [];
    const flaky = async (cmd, args, o) => { const r = await inner(cmd, args, o); if (args.some((a) => a.startsWith('CLAUDE_PAID_API='))) throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); return r; };
    const sw = createAccountSwitch({ project: 'p', config: 'dev', read: inner, write: { run: flaky }, wake: async (l) => { woken.push(l); return { code: 0, line: '' }; }, log: () => {} });
    await assert.rejects(sw.setPaid(true), refused(502, 'write-landed'));
    assert.deepEqual(woken.sort(), ['loop-build', 'loop-intake', 'loop-review']);
  } finally { f.done(); }
});

test('review round 2: with the key on and the lanes unable to reach it, the page does not say the limit is reached', async () => {
  const draw = (v) => renderAiAccount({ ...v, isOperator: true, canSwitch: true, stopAt: 95 }, { timeOf: String, picked: 'alpha', icons: () => '' });
  const unset = setup({ out: bothOut(), keys: { CLAUDE_PAID_API: 'on' }, spend: spendOf('closed') });
  delete unset.doppler.state.keys.CLAUDE_ACCOUNT;
  try {
    const v = await unset.view();
    assert.match(v.inUse.text, /no stored plan account is chosen/);
    assert.doesNotMatch(v.inUse.text, /daily limit/);
    const html = draw(v);
    assert.match(html, /No stored plan account is chosen, so the lanes cannot reach it/);
    assert.doesNotMatch(html, /The daily limit is reached/);
  } finally { unset.done(); }
  const broken = setup({ out: bothOut(), keys: { CLAUDE_PAID_API: 'on' }, spend: () => { throw new Error('no prices'); } });
  try {
    const v = await broken.view();
    assert.doesNotMatch(v.inUse.text, /has reached the/);
    assert.match(v.inUse.text, /could not be worked out/);
    const html = draw(v);
    assert.doesNotMatch(html, /The daily limit is reached/);
    assert.match(html, /Spend could not be worked out/);
  } finally { broken.done(); }
});

test('review round 2: a pause the lanes wrote shows the key as paused with its reason until its time passes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'paid-api-'));
  const file = join(dir, 'p-paid-pause');
  const f = setup({ out: bothOut(), keys: { CLAUDE_PAID_API: 'on' } });
  try {
    const pauseSwitch = (nowMs) => createAccountSwitch({ project: 'p', config: 'dev', read: f.doppler.run, write: { run: f.doppler.run }, log: () => {}, recordFile: 'r', readRecord: (x) => (x === 'r' ? JSON.stringify(f.record) : readFileSync(x, 'utf8')), paidPauseFile: file, now: () => nowMs });
    const viewAt = (nowMs) => createAiAccounts({ accountSwitch: pauseSwitch(nowMs), store: f.store, readUsage: async () => ({ windows: [] }), paidSpend: spendOf(), now: () => nowMs }).view({ weekStart: '2026-01-01T00:00:00.000Z' });
    const nowMs = Date.now();
    writeFileSync(file, `${Math.floor(nowMs / 1000) + 1800}\nthe Console spend limit is reached\n`);
    const paused = await viewAt(nowMs);
    const row = paused.rows.find((r) => r.paid);
    assert.deepEqual([row.inUse, row.paid.pause.why], [false, 'the Console spend limit is reached']);
    assert.match(paused.inUse.text, /paused it until .*Mountain time: the Console spend limit is reached/);
    assert.match(renderAiAccount({ ...paused, isOperator: true, canSwitch: true }, { timeOf: String, picked: 'alpha', icons: () => '' }), /Paused<\/span><span class="hint">the Console spend limit is reached/);
    const over = await viewAt(nowMs + 2400_000);
    assert.equal(over.rows.find((r) => r.paid).inUse, true, 'the pause has passed');
    const missing = await createAiAccounts({ accountSwitch: createAccountSwitch({ project: 'p', config: 'dev', read: f.doppler.run, write: { run: f.doppler.run }, recordFile: 'r', readRecord: (x) => { if (x === 'r') return JSON.stringify(f.record); const e = new Error('none'); e.code = 'ENOENT'; throw e; }, paidPauseFile: file }), store: f.store, readUsage: async () => ({ windows: [] }), paidSpend: spendOf() }).view({ weekStart: '2026-01-01T00:00:00.000Z' });
    assert.equal(missing.rows.find((r) => r.paid).inUse, true, 'no file, no pause');
  } finally { f.done(); rmSync(dir, { recursive: true, force: true }); }
});

test('review round 2 and 3: after a failed press, paid or plan, the table is read again and the message shows without "Not switched" unless nothing changed', async () => {
  const { readFileSync: read } = await import('node:fs');
  const src = read(new URL('./web/page-account.mjs', import.meta.url), 'utf8');
  const helper = src.slice(src.indexOf('const pressSwitch'), src.indexOf('const rowOf'));
  assert.match(helper, /if \(!done && failure[\s\S]*await load\(\);[\s\S]*say\('error'/);
  assert.match(helper, /Nothing changed/);
  const click = src.slice(src.indexOf("top.addEventListener('click'"), src.indexOf("else if (button.matches('.refresh-usage'))"));
  assert.equal(click.match(/pressSwitch\(/g).length, 2, 'the paid press and the plan press share the helper');
  assert.doesNotMatch(click, /attempt\('Not switched'/);
});

test('review round 3: a plan switch whose paid switch could not be taken away wakes the lanes, for every error the removal can pass on', async () => {
  const cases = {
    'paid-not-cleared': (inner) => async (c, a, o) => { if (a.includes('delete')) throw Object.assign(new Error('no'), { code: 1 }); return inner(c, a, o); },
    'paid-unknown': (inner, state) => async (c, a, o) => { if (a.includes('delete')) { state.deleted = true; throw Object.assign(new Error('no'), { code: 1 }); } return inner(c, a, o); },
    'doppler-unreadable': null,
  };
  for (const [code, make] of Object.entries(cases)) {
    const f = setup({ out: bothOut(), keys: { CLAUDE_PAID_API: 'on' } });
    try {
      const inner = f.doppler.run;
      const woken = [];
      const state = { deleted: false };
      let write = inner;
      let readFn = inner;
      if (code === 'paid-unknown') {
        write = async (c, a, o) => { if (a.includes('delete')) { state.deleted = true; throw Object.assign(new Error('no'), { code: 1 }); } return inner(c, a, o); };
        readFn = async (c, a, o) => { if (a.includes('--only-names') && state.deleted) throw Object.assign(new Error('x'), { code: 1 }); return inner(c, a, o); };
      } else if (code === 'paid-not-cleared') {
        write = make(inner, state);
      } else {
        // The delete works, but the names read after it fail.
        write = async (c, a, o) => { const r = await inner(c, a, o); if (a.includes('delete')) state.deleted = true; return r; };
        readFn = async (c, a, o) => { if (a.includes('--only-names') && state.deleted) throw Object.assign(new Error('x'), { code: 1 }); return inner(c, a, o); };
      }
      const sw = createAccountSwitch({ project: 'p', config: 'dev', read: readFn, write: { run: write }, wake: async (l) => { woken.push(l); return { code: 0, line: '' }; }, log: () => {} });
      await assert.rejects(sw.switchTo('beta'), (e) => e instanceof SwitchError && e.status === 502 && (code === 'doppler-unreadable' ? true : e.code === code) && /^The switch now names beta, but/.test(e.message));
      assert.equal(f.doppler.state.keys.CLAUDE_ACCOUNT, 'beta', 'the account write read back');
      assert.deepEqual(woken.sort(), ['loop-build', 'loop-intake', 'loop-review'], `${code}: the lanes are woken`);
    } finally { f.done(); }
  }
});

test('review round 3: switching the key on while the lanes have paused it is refused, changing nothing, with the reason and the time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'paid-api-'));
  const file = join(dir, 'p-paid-pause');
  const f = setup({ out: bothOut() });
  try {
    writeFileSync(file, `${Math.floor(Date.now() / 1000) + 1800}\nthe key has no credit\n`);
    const sw = createAccountSwitch({ project: 'p', config: 'dev', read: f.doppler.run, write: { run: f.doppler.run }, log: () => {}, recordFile: 'r', paidPauseFile: file, readRecord: (x) => (x === 'r' ? JSON.stringify(f.record) : readFileSync(x, 'utf8')) });
    const ai = createAiAccounts({ accountSwitch: sw, store: f.store, readUsage: async () => ({ windows: [] }), paidSpend: spendOf() });
    await assert.rejects(ai.switchToPaid(), (e) => refused(409, 'lanes-paused-key')(e) && /the key has no credit/.test(e.message) && /until /.test(e.message) && /Nothing changed\.$/.test(e.message));
    assert.ok(!('CLAUDE_PAID_API' in f.doppler.state.keys));
    rmSync(file);
    await ai.switchToPaid();
    assert.equal(f.doppler.state.keys.CLAUDE_PAID_API, 'on', 'with no pause it switches on');
  } finally { f.done(); rmSync(dir, { recursive: true, force: true }); }
});

test('review round 3: a switch left on with no key stored is shown, and the return check also runs once soon after startup', async () => {
  const none = setup({ keys: { CLAUDE_PAID_API: 'on' } });
  delete none.doppler.state.keys.CLAUDE_PAID_API_KEY;
  try {
    const v = await none.view();
    assert.equal(v.paid.on, true);
    assert.match(renderAiAccount({ ...v, isOperator: true, canSwitch: true }, { timeOf: String, picked: 'alpha', icons: () => '' }), /paid-key-missing[^>]*>.*The paid switch is still on.*To add/);
  } finally { none.done(); }
  const { readFileSync: read } = await import('node:fs');
  const src = read(new URL('./server.mjs', import.meta.url), 'utf8');
  assert.match(src, /setInterval\(returnCheck, PAID_RETURN_EVERY_MS\)\.unref\(\);\s*[^\n]*\n\s*setTimeout\(returnCheck, PAID_RETURN_FIRST_MS\)\.unref\(\)/);
});
