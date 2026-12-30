// The monthly audit card step (scripts/audit_cards.mjs, SP-851), run against a
// stand-in GitHub, door and audit command: no network, no tracker, no audit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { check } from './audit_cards.mjs';
import { parseCard, validateCard, buildCard } from './lib/operatorCard.mjs';

const require = createRequire(import.meta.url);
const C = require('../lib/auditCards.js');
const A = require('../lib/auditReport.js');

// Place 2 -> day 3. 2027-02-03 12:00 MST = 19:00Z.
const DUE = new Date('2027-02-03T20:00:00Z');
const BEFORE = new Date('2027-02-03T18:00:00Z');
const SETTINGS = { slug: 'demo', repo: 'o/r', trackerUrl: 'http://t.test', changesOnly: false, folder: '/p/demo' };
const SCOPE = (date, level = 'standard') => `Scope: level ${level}; project Demo; read abc1234..def5678; ${date}; took 3 hours.`;
const REPORT_BODY = (date) => `${SCOPE(date)}\n\n${A.HAND_RUN_LINE}\n${A.FILED_BY_LINE}\nFindings: 0\n`;

/** A world: projects, tickets and comments in the tracker; merged pull requests on GitHub. Records every write. */
function world({ place = 2, tickets = [], merged = 20, failGh = false, failDoor = null, auditExit = 0, auditOut = 'Filed DM-50: "Read the report"\n', auditErr = '' } = {}) {
  const w = { writes: [], said: [], complained: [], tickets: tickets.map((t) => ({ comments: [], ...t })), nextId: 100, audits: [], ghCalls: [] };
  w.gh = (args) => {
    w.ghCalls.push(args);
    if (failGh) return { ok: false, stdout: '', stderr: 'gh: could not reach api.github.com' };
    return { ok: true, stdout: JSON.stringify(Array.from({ length: merged }, (_, i) => ({ number: i + 1 }))), stderr: '' };
  };
  const find = (id) => w.tickets.find((t) => t.id === id);
  w.door = (args, { input } = {}) => {
    const [cmd] = args;
    const out = (stdout = '', status = 0, stderr = '') => ({ status, stdout, stderr });
    const flag = (name) => args[args.indexOf(`--${name}`) + 1];
    if (failDoor === cmd) return out('', 1, `${cmd} broke`);
    if (cmd === 'release') return out(JSON.stringify([{ slug: 'spirality', name: 'Spirality', place: 1, own: true }, { slug: 'demo', name: 'Demo', place, own: false }]));
    if (cmd === 'tickets') return out(JSON.stringify(w.tickets.map((t) => ({ id: t.id, name: t.name || 'n', status: t.status, outcome: t.outcome ?? null, created: t.created, tags: t.tags || [] }))));
    if (cmd === 'get') {
      const t = find(args[2]);
      return out(`Task ${t.id}: "n"\nstatus: ${t.status}\ntags: ${(t.tags || []).join(', ')}\n---\n${t.body || ''}`);
    }
    if (cmd === 'comments') return out(JSON.stringify(find(args[2]).comments));
    if (cmd === 'task') {
      const id = `DM-${w.nextId++}`;
      w.writes.push(['task', flag('name'), flag('status'), flag('tags'), flag('type'), flag('started-by'), input]);
      w.tickets.push({ id, status: flag('status').toLowerCase(), tags: [flag('tags')], created: DUE.toISOString(), body: input, comments: [] });
      return out(`\nCreated task ${id}\n`);
    }
    if (cmd === 'ask') {
      const t = find(flag('task'));
      w.writes.push(['ask', t.id, input]);
      t.status = 'needs your input';
      t.comments.push({ id: 900 + t.comments.length, author: { kind: 'machine' }, text: buildCard(input, 'Needs your input').rendered, at: DUE.toISOString() });
      return out();
    }
    if (cmd === 'comment') { const t = find(flag('task')); t.comments.push({ id: 800 + t.comments.length, author: { kind: 'machine' }, text: input, at: DUE.toISOString() }); w.writes.push(['comment', t.id, input]); return out(); }
    if (cmd === 'classify') { find(flag('task')).outcome = flag('outcome'); w.writes.push(['classify', flag('task'), flag('outcome')]); return out(); }
    if (cmd === 'status') { find(flag('task')).status = flag('status').toLowerCase(); w.writes.push(['status', flag('task'), flag('status')]); return out(); }
    return out('', 1, `unexpected ${cmd}`);
  };
  w.startAudit = (o) => { w.audits.push(o); return { status: auditExit, stdout: auditOut, stderr: auditErr }; };
  return w;
}

const run = (w, opts = {}) => check({ settings: SETTINGS, now: DUE, gh: w.gh, door: w.door, startAudit: w.startAudit, paused: () => null, say: (l) => w.said.push(l), complain: (l) => w.complained.push(l), ...opts });
const writes = (w, kind) => w.writes.filter((x) => x[0] === kind);

/** A card already sent and answered: the ticket is back in Queued with his reply. */
function answered(reply, { rec = C.recommend({ merged: 20 }), changesOnly = false, extra = [] } = {}) {
  const text = C.card({ project: 'Demo', lastAudit: { date: '2026-12-01', level: 'standard' }, merged: 20, rec, changesOnly, link: 'http://t.test/t/DM-9' });
  return {
    id: 'DM-9', status: 'queued', tags: [C.CARD_TAG], created: '2027-02-03T19:05:00Z', body: `${A.HAND_RUN_LINE}\n`,
    comments: [
      { id: 1, author: { kind: 'machine' }, text: buildCard(text, 'Needs your input').rendered, at: '2027-02-03T19:06:00Z' },
      { id: 2, author: { kind: 'human' }, text: reply, at: '2027-02-04T15:00:00Z' },
      ...extra,
    ],
  };
}

test('on the project\'s day after noon it files one card in Queued, hands it over with the card, and says so', () => {
  const w = run_(world({ tickets: [{ id: 'DM-1', status: 'live', tags: [A.REPORT_TAG], created: '2026-12-01T20:00:00Z', body: REPORT_BODY('2026-12-01') }] }));
  assert.equal(w.code, 0, w.complained.join('\n'));
  const [task] = writes(w.w, 'task');
  assert.equal(task[1], 'Decide on the February 2027 audit of Demo');
  assert.deepEqual(task.slice(2, 6), ['Queued', 'audit-card', 'operational', 'agent']);
  assert.ok(task[6].includes(A.HAND_RUN_LINE));
  const [ask] = writes(w.w, 'ask');
  assert.deepEqual(validateCard(parseCard(ask[2])), []);
  assert.match(ask[2], /2026-12-01 at standard level; 20 pull requests have merged/);
  assert.equal(w.w.tickets.find((t) => t.id === 'DM-100').status, 'needs your input');
});
function run_(w, opts) { const r = run(w, opts); return { ...r, w, complained: w.complained }; }

test('before its day nothing is filed, and a card filed this month is not filed again', () => {
  const early = run_(world(), { now: BEFORE });
  assert.equal(early.code, 0);
  assert.equal(writes(early.w, 'task').length, 0);
  assert.match(early.w.said.join('\n'), /no card is due: it is not yet its day/);
  const w = world({ tickets: [{ id: 'DM-3', status: 'live', tags: [C.CARD_TAG], created: '2027-02-03T19:05:00Z', outcome: 'done', body: '' }] });
  assert.equal(writes(run_(w).w, 'task').length, 0);
});

test('none while an earlier card is open, whatever its status', () => {
  for (const status of ['needs your input', 'ready to launch', 'in review', 'building']) {
    const w = world({ tickets: [{ id: 'DM-3', status, tags: [C.CARD_TAG], created: '2027-01-03T19:05:00Z', body: '' }] });
    const r = run_(w);
    assert.equal(writes(w, 'task').length, 0, status);
    assert.match(r.w.said.join('\n'), /DM-3, is still open/);
  }
});

test('a pass after missed days files the card once; a whole month missed is not made up', () => {
  const w = world({ tickets: [{ id: 'DM-3', status: 'live', tags: [C.CARD_TAG], created: '2026-10-03T19:05:00Z', outcome: 'done', body: '' }] });
  const r = run_(w, { now: new Date('2027-02-12T20:00:00Z') });
  assert.equal(writes(r.w, 'task').length, 1);
  assert.equal(writes(r.w, 'task')[0][1], 'Decide on the February 2027 audit of Demo');
});

test('a project audited 2026-12-28 gets no card before 2027-01-25, then one', () => {
  const tickets = [{ id: 'DM-1', status: 'live', tags: [A.REPORT_TAG], created: '2026-12-28T20:00:00Z', body: REPORT_BODY('2026-12-28') }];
  const a = run_(world({ tickets }), { now: new Date('2027-01-20T20:00:00Z') });
  assert.equal(writes(a.w, 'task').length, 0);
  assert.match(a.w.said.join('\n'), /January 25, 2027/);
  const b = run_(world({ tickets }), { now: new Date('2027-01-25T20:00:00Z') });
  assert.equal(writes(b.w, 'task').length, 1);
});

test('a failed or unfinished audit run is not counted as the last audit', () => {
  const tickets = [
    { id: 'DM-1', status: 'live', tags: [A.REPORT_TAG], created: '2027-01-30T20:00:00Z', body: `AUDIT FAILED: the standard audit did not finish: x. It ran for 3 hours.\n\n${A.HAND_RUN_LINE}\n${A.FILED_BY_LINE}\n` },
    { id: 'DM-2', status: 'queued', tags: [A.REPORT_TAG], created: '2027-01-31T20:00:00Z', body: `AUDIT RUNNING: a standard audit started 2027-01-31 at 1:00 PM MST. The report will replace this text.\n` },
    { id: 'DM-0', status: 'live', tags: [A.REPORT_TAG], created: '2026-11-01T20:00:00Z', body: REPORT_BODY('2026-11-01') },
  ];
  const r = run_(world({ tickets }));
  assert.equal(writes(r.w, 'task').length, 1);
  assert.match(writes(r.w, 'ask')[0][2], /2026-11-01 at standard level/);
});

test('a paused project or pipeline files no card', () => {
  const r = run_(world(), { paused: () => 'the pipeline is paused' });
  assert.equal(writes(r.w, 'task').length, 0);
  assert.match(r.w.said.join('\n'), /paused/);
});

test('a project never audited is recommended standard, and the card says the first audit reads the whole project', () => {
  const r = run_(world({ merged: 3 }));
  assert.equal(writes(r.w, 'task').length, 1);
  const text = writes(r.w, 'ask')[0][2];
  assert.match(text, /never been audited/);
  assert.match(text, /^A\) \*\*Run a standard audit\.\*\*.*\(Recommended\)/m);
  assert.deepEqual(validateCard(parseCard(text)), []);
  assert.deepEqual(r.w.ghCalls[0].includes('--search'), false);
});

test('with changesOnly on, 300 merged pull requests recommend standard, never deep', () => {
  const r = run_(world({ merged: 300 }), { settings: { ...SETTINGS, changesOnly: true } });
  assert.match(writes(r.w, 'ask')[0][2], /^A\) \*\*Run a standard audit\.\*\*.*\(Recommended\)/m);
});

test('a card filed but never handed over is handed over, never filed twice', () => {
  const w = world({ tickets: [{ id: 'DM-8', status: 'queued', tags: [C.CARD_TAG], created: '2027-02-03T19:05:00Z', body: `${A.HAND_RUN_LINE}\n` }] });
  const r = run_(w);
  assert.equal(r.code, 0, r.complained.join('\n'));
  assert.equal(writes(w, 'task').length, 0);
  assert.equal(writes(w, 'ask').length, 1);
  assert.equal(writes(w, 'ask')[0][1], 'DM-8');
});

test('--dry-run prints the facts and what it would file, and writes nothing', () => {
  const w = world({ tickets: [{ id: 'DM-1', status: 'live', tags: [A.REPORT_TAG], created: '2026-12-01T20:00:00Z', body: REPORT_BODY('2026-12-01') }] });
  const r = run_(w, { dryRun: true });
  assert.equal(r.code, 0);
  assert.deepEqual(w.writes, []);
  const said = w.said.join('\n');
  assert.match(said, /Demo: day 3 of the month \(place 2\); last audit 2026-12-01 \(standard\); 20 pull requests merged since; recommended: standard/);
  assert.match(said, /would file "Decide on the February 2027 audit of Demo"/);
});

test('--dry-run for a project inside its gap says when the first card comes, and writes nothing', () => {
  const w = world({ tickets: [{ id: 'DM-1', status: 'live', tags: [A.REPORT_TAG], created: '2026-12-28T20:00:00Z', body: REPORT_BODY('2026-12-28') }] });
  const r = run_(w, { dryRun: true, now: new Date('2027-01-10T20:00:00Z') });
  assert.deepEqual(w.writes, []);
  assert.match(w.said.join('\n'), /no card is due: .*January 25, 2027/);
});

test('each answer starts the right level once and closes the card as done, linking the report', () => {
  for (const [reply, level] of [['A', 'standard'], ['b', 'deep'], ['go', 'standard'], ['Light', 'light'], ['STANDARD', 'standard'], ['deep', 'deep']]) {
    const w = world({ tickets: [answered(reply)] });
    const r = run_(w);
    assert.equal(r.code, 0, `${reply}: ${r.complained.join('\n')}`);
    assert.equal(w.audits.length, 1, reply);
    assert.equal(w.audits[0].level, level, reply);
    assert.equal(w.audits[0].changesOnly, false);
    assert.match(writes(w, 'comment')[0][2], /Audit started: a .* audit is running; its report ticket is DM-50 at http:\/\/t\.test\/t\/DM-50/);
    assert.deepEqual(writes(w, 'status')[0].slice(1), ['DM-9', 'Live']);
    assert.deepEqual(writes(w, 'classify')[0].slice(1), ['DM-9', 'done']);
  }
});

test('with changesOnly on, light and standard get --changes-only and deep does not', () => {
  for (const [reply, level, changes] of [['A', 'standard', true], ['light', 'light', true], ['deep', 'deep', false]]) {
    const w = world({ tickets: [answered(reply, { changesOnly: true })] });
    run_(w, { settings: { ...SETTINGS, changesOnly: true } });
    assert.equal(w.audits[0].level, level);
    assert.equal(w.audits[0].changesOnly, changes, reply);
  }
});

test('skip, C and a close phrase close the card as won\'t do with a note saying when the next card is due', () => {
  for (const reply of ['skip', 'C', 'Close']) {
    const w = world({ tickets: [answered(reply)] });
    const r = run_(w);
    assert.equal(r.code, 0, r.complained.join('\n'));
    assert.equal(w.audits.length, 0);
    assert.match(writes(w, 'comment')[0][2], /You skipped the audit this month .* The next card is due no earlier than March 3, 2027/);
    assert.deepEqual(writes(w, 'status')[0].slice(1), ['DM-9', 'Live']);
    assert.deepEqual(writes(w, 'classify')[0].slice(1), ['DM-9', 'wont-do']);
  }
});

test('an answer it cannot read starts nothing and asks once more, naming what it could not read; not again', () => {
  const w = world({ tickets: [answered('maybe do the deep one on security only')] });
  const r = run_(w);
  assert.equal(w.audits.length, 0);
  assert.equal(writes(w, 'status').length, 0);
  const [ask] = writes(w, 'ask');
  assert.match(ask[2], /could not read your last answer: "maybe do the deep one on security only"/);
  assert.deepEqual(validateCard(parseCard(ask[2])), []);
  // The ticket sits in Queued again with the ask-again card already after his answer: no third card.
  const again = world({ tickets: [{ ...answered('maybe'), comments: [...answered('maybe').comments, { id: 5, author: { kind: 'machine' }, text: ask[2], at: '2027-02-04T16:00:00Z' }] }] });
  run_(again);
  assert.equal(writes(again, 'ask').length, 0);
});

test('a refused start keeps the card open, says why once, and each pass tries again', () => {
  const w = world({ tickets: [answered('A')], auditExit: 3, auditErr: 'audit: not starting: the pipeline or its build lane is paused. Nothing was filed.\n' });
  const r1 = run_(w);
  assert.equal(r1.code, 0);
  assert.equal(writes(w, 'status').length, 0);
  assert.equal(writes(w, 'comment').length, 1);
  assert.match(writes(w, 'comment')[0][2], /The audit has not started yet: not starting: the pipeline or its build lane is paused/);
  run_(w);
  assert.equal(w.audits.length, 2, 'it tried again');
  assert.equal(writes(w, 'comment').length, 1, 'and did not repeat the note');
  // Then it clears and the audit starts.
  w.startAudit = (o) => { w.audits.push(o); return { status: 0, stdout: 'Filed DM-60: "r"\n', stderr: '' }; };
  run_(w);
  assert.deepEqual(writes(w, 'classify')[0].slice(1), ['DM-9', 'done']);
});

test('a pass that stopped halfway starts no second audit: a report filed since the answer is linked and the card closed', () => {
  const report = { id: 'DM-70', status: 'queued', tags: [A.REPORT_TAG], created: '2027-02-04T15:30:00Z', body: `AUDIT RUNNING: a standard audit started 2027-02-04 at 8:30 AM MST. The report will replace this text.\n` };
  const w = world({ tickets: [answered('A'), report] });
  const r = run_(w);
  assert.equal(r.code, 0, r.complained.join('\n'));
  assert.equal(w.audits.length, 0);
  assert.match(writes(w, 'comment')[0][2], /report ticket is DM-70/);
  assert.deepEqual(writes(w, 'classify')[0].slice(1), ['DM-9', 'done']);
  // A report older than his answer is not the one.
  const older = world({ tickets: [answered('A'), { ...report, created: '2027-02-04T14:00:00Z' }] });
  run_(older);
  assert.equal(older.audits.length, 1);
});

test('an audit that failed to start with nothing filed fails the step; one that filed a ticket and exited 1 still closes the card', () => {
  const none = world({ tickets: [answered('A')], auditExit: 1, auditOut: '', auditErr: 'audit: the door could not file the report ticket\n' });
  const r = run_(none);
  assert.equal(r.code, 1);
  assert.match(none.complained.join('\n'), /FAILED: card DM-9: the audit could not be started/);
  assert.equal(writes(none, 'status').length, 0);
  const filed = world({ tickets: [answered('A')], auditExit: 1 });
  const r2 = run_(filed);
  assert.equal(r2.code, 0);
  assert.deepEqual(writes(filed, 'classify')[0].slice(1), ['DM-9', 'done']);
});

test('a card still in Needs your input, or a Queued card nobody answered, is left alone', () => {
  const w = world({ tickets: [{ ...answered('A'), status: 'needs your input' }] });
  run_(w, { now: BEFORE });
  assert.deepEqual(w.writes, []);
  const unanswered = answered('A'); unanswered.comments.pop();
  const w2 = world({ tickets: [unanswered] });
  run_(w2, { now: BEFORE });
  assert.deepEqual(w2.writes, []);
  assert.equal(w2.audits.length, 0);
});

test('a failed read or write says FAILED, returns 1, and a dry run still writes nothing', () => {
  assert.equal(run_(world({ failGh: true })).code, 1);
  assert.match(run_(world({ failGh: true })).complained.join('\n'), /FAILED: GitHub's merged pull requests for o\/r could not be read/);
  for (const cmd of ['release', 'tickets']) {
    const r = run_(world({ failDoor: cmd }));
    assert.equal(r.code, 1, cmd);
    assert.match(r.complained.join('\n'), /FAILED/);
    assert.equal(writes(r.w, 'task').length, 0);
  }
  const w = world({ failDoor: 'task' });
  const r = run_(w);
  assert.equal(r.code, 1);
  assert.match(r.complained.join('\n'), /the card was not filed cleanly/);
  const ask = world({ failDoor: 'ask' });
  assert.equal(run_(ask).code, 1);
});

test('this project missing from the tracker\'s list fails with a clear line and files nothing', () => {
  const w = world();
  const r = run_(w, { settings: { ...SETTINGS, slug: 'ghost' } });
  assert.equal(r.code, 1);
  assert.match(r.complained.join('\n'), /no place in the tracker's project list/);
  assert.deepEqual(w.writes, []);
});

test('no project\'s name, id or path is written into the code', async () => {
  const { readFileSync } = await import('node:fs');
  for (const f of ['audit_cards.mjs', '../lib/auditCards.js']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(src, /pressplay|starcaster|wavecenter|spirality'|\bSP-\d|901\d{9}/i, f);
  }
});

test('a card moved to Live whose outcome did not land gets its outcome on the next pass', () => {
  for (const [mark, outcome] of [[C.STARTED_MARK, 'done'], [C.SKIP_MARK, 'wont-do']]) {
    const t = answered('A');
    t.status = 'live';
    t.comments.push({ id: 3, author: { kind: 'machine' }, text: `${mark} x.`, at: '2027-02-04T16:00:00Z' });
    const w = world({ tickets: [t] });
    const r = run_(w);
    assert.equal(r.code, 0, r.complained.join('\n'));
    assert.deepEqual(writes(w, 'classify'), [['classify', 'DM-9', outcome]]);
    assert.equal(writes(run_(w).w, 'classify').length, 1, 'once set, not set again');
  }
});
