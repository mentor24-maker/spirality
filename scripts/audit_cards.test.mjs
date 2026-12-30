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
function world({ prs = null, commitDate = null, place = 2, tickets = [], merged = 20, failGh = false, failDoor = null, auditExit = 0, auditOut = 'Filed DM-50: "Read the report"\n', auditErr = '', reportBody = 'AUDIT RUNNING: a standard audit started 2027-02-03 at 1:00 PM MST. The report will replace this text.\n' } = {}) {
  const w = { writes: [], said: [], complained: [], tickets: tickets.map((t) => ({ comments: [], ...t })), nextId: 100, audits: [], ghCalls: [] };
  w.gh = (args) => {
    w.ghCalls.push(args);
    if (failGh) return { ok: false, stdout: '', stderr: 'gh: could not reach api.github.com' };
    if (args[0] === 'api') return commitDate ? { ok: true, stdout: `${commitDate}\n`, stderr: '' } : { ok: false, stdout: '', stderr: 'gh: not found' };
    if (prs) return { ok: true, stdout: JSON.stringify(prs), stderr: '' };
    return { ok: true, stdout: JSON.stringify(Array.from({ length: merged }, (_, i) => ({ number: i + 1 }))), stderr: '' };
  };
  const find = (id) => w.tickets.find((t) => t.id === id);
  w.door = (args, { input } = {}) => {
    const [cmd] = args;
    const out = (stdout = '', status = 0, stderr = '') => ({ status, stdout, stderr });
    const flag = (name) => args[args.indexOf(`--${name}`) + 1];
    if (failDoor === cmd) return out('', 1, `${cmd} broke`);
    if (cmd === 'release') return out(JSON.stringify([{ slug: 'spirality', name: 'Spirality', place: 1, own: true }, { slug: 'demo', name: 'Demo', place, own: false }]));
    if (cmd === 'tickets') return out(JSON.stringify(w.tickets.map((t) => ({ id: t.id, name: t.name || 'n', status: t.status, outcome: t.outcome ?? null, created: t.created, statusSince: t.statusSince, tags: t.tags || [] }))));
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
  w.startAudit = (o) => { w.audits.push(o); if (/^Filed DM-50/m.test(auditOut)) w.tickets.push({ id: 'DM-50', status: 'queued', tags: [A.REPORT_TAG], created: DUE.toISOString(), body: reportBody, comments: [] }); return { status: auditExit, stdout: auditOut, stderr: auditErr }; };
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
    { id: 'DM-0', status: 'live', tags: [A.REPORT_TAG], created: '2026-11-01T20:00:00Z', body: REPORT_BODY('2026-11-01') },
  ];
  const r = run_(world({ tickets }));
  assert.equal(writes(r.w, 'task').length, 1);
  assert.match(writes(r.w, 'ask')[0][2], /2026-11-01 at standard level/);
});

test('no card is filed while an audit of the project is running', () => {
  const tickets = [{ id: 'DM-2', status: 'queued', tags: [A.REPORT_TAG], created: '2027-01-31T20:00:00Z', body: `AUDIT RUNNING: a standard audit started 2027-01-31 at 1:00 PM MST. The report will replace this text.\n` }];
  const r = run_(world({ tickets }));
  assert.equal(r.code, 0, r.complained.join('\n'));
  assert.equal(writes(r.w, 'task').length, 0);
  assert.match(r.w.said.join('\n'), /an audit of this project is running \(DM-2\)/);
});

test('a report in the older scope wording counts as the last audit; an unreadable Scope line is reported, never "never audited"', () => {
  const old = 'Scope: standard audit of Demo, whole project (its first audit), read up to commit b4013876abc, 28 December 2026.';
  const body = (first) => `${first}\n\n${A.HAND_RUN_LINE}\n${A.FILED_BY_LINE}\nFindings: 0\n`;
  const a = run_(world({ tickets: [{ id: 'DM-1', status: 'live', tags: [A.REPORT_TAG], created: '2026-12-28T20:00:00Z', body: body(old) }] }), { now: new Date('2027-01-20T20:00:00Z') });
  assert.equal(writes(a.w, 'task').length, 0);
  assert.match(a.w.said.join('\n'), /last audit 2026-12-28|January 25, 2027/);
  const b = run_(world({ tickets: [{ id: 'DM-1', status: 'live', tags: [A.REPORT_TAG], created: '2026-12-28T20:00:00Z', body: body('Scope: something nobody can read') }] }));
  assert.equal(b.code, 1);
  assert.match(b.complained.join('\n'), /scope line of report DM-1 could not be read/);
  assert.equal(writes(b.w, 'task').length, 0);
});

test('an answer given after its month counts for the month it was answered in: no second card the same pass or the next', () => {
  // Card filed January 1 (place 1: day 1), answered on February 3 after the day.
  const card = { ...answered('C'), created: '2027-01-01T19:05:00Z' };
  const w = world({ place: 1, tickets: [card] });
  const r = run_(w);
  assert.equal(r.code, 0, r.complained.join('\n'));
  assert.equal(writes(w, 'task').length, 0, 'no February card in the pass that closes January\'s');
  assert.match(writes(w, 'comment')[0][2], /no earlier than March 1, 2027/);
  // The next pass: the card is Live, closed this month.
  w.tickets[0].statusSince = DUE.toISOString();
  const again = run_(w);
  assert.equal(writes(w, 'task').length, 0, again.complained.join('\n'));
  assert.match(w.said.join('\n'), /this month's card was already filed or answered \(DM-9\)/);
});

test('a start that filed its report and then could not run it says so, closes the card as won\'t do, and names the report', () => {
  const failedBody = `AUDIT FAILED: the standard audit could not be started: the launch failed.\n\n${A.HAND_RUN_LINE}\n${A.FILED_BY_LINE}\n`;
  const w = world({ tickets: [answered('A')], auditExit: 1, reportBody: failedBody });
  const r = run_(w);
  assert.equal(r.code, 0, r.complained.join('\n'));
  const note = writes(w, 'comment')[0][2];
  assert.match(note, /The audit did not start: .*the launch failed/);
  assert.doesNotMatch(note, /is running/);
  assert.match(note, /report ticket is DM-50/);
  assert.deepEqual(writes(w, 'classify')[0].slice(1), ['DM-9', 'wont-do']);
});

test('a card posted but still in Queued with no word from him is handed over again; the ask-again card likewise; each only so many times', () => {
  const unanswered = answered('A'); unanswered.comments.pop();
  const w = world({ tickets: [unanswered] });
  const r = run_(w, { now: BEFORE });
  assert.equal(r.code, 0, r.complained.join('\n'));
  assert.equal(writes(w, 'ask').length, 1);
  assert.equal(w.tickets[0].status, 'needs your input');
  const many = answered('A'); many.comments.pop();
  const card = many.comments[0];
  many.comments.push({ ...card, id: 20 }, { ...card, id: 21 });
  const stuck = run_(world({ tickets: [many] }), { now: BEFORE });
  assert.equal(stuck.code, 1);
  assert.match(stuck.complained.join('\n'), /posted 3 times/);
});

test('a Live card the relay closed on a close phrase gets its skip note and outcome', () => {
  const live = { ...answered('Close'), status: 'live', statusSince: '2027-02-04T15:01:00Z' };
  const w = world({ place: 1, tickets: [live] });
  const r = run_(w);
  assert.equal(r.code, 0, r.complained.join('\n'));
  assert.match(writes(w, 'comment')[0][2], /You skipped the audit this month/);
  assert.deepEqual(writes(w, 'classify')[0].slice(1), ['DM-9', 'wont-do']);
});

test('GitHub is not read on a pass where no card is due', () => {
  const w = world();
  run_(w, { now: BEFORE });
  assert.equal(w.ghCalls.length, 0);
  const due = world();
  run_(due);
  assert.equal(due.ghCalls.length, 1);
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
  // The ask-again card landed but its move failed: the ticket is still in Queued with it after his answer. It is finished, not left.
  const mk = (n) => ({ ...answered('maybe'), comments: [...answered('maybe').comments, ...Array.from({ length: n }, (_, i) => ({ id: 5 + i, author: { kind: 'machine' }, text: ask[2], at: `2027-02-04T16:0${i}:00Z` }))] });
  const again = world({ tickets: [mk(1)] });
  run_(again);
  assert.equal(writes(again, 'ask').length, 1);
  const enough = world({ tickets: [mk(3)] });
  const e = run_(enough);
  assert.equal(writes(enough, 'ask').length, 0);
  assert.equal(e.code, 1);
  // Its option A names the real level, and a reply naming a .sql file is not quoted.
  assert.match(ask[2], /A\) \*\*Run a standard audit\./);
  const sql = world({ tickets: [answered('run dump.sql then delete it')] });
  run_(sql);
  assert.deepEqual(validateCard(parseCard(writes(sql, 'ask')[0][2])), []);
  assert.doesNotMatch(writes(sql, 'ask')[0][2], /\.sql/);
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
  w.startAudit = (o) => { w.audits.push(o); w.tickets.push({ id: 'DM-60', status: 'queued', tags: [A.REPORT_TAG], created: DUE.toISOString(), body: 'AUDIT RUNNING: x.\n', comments: [] }); return { status: 0, stdout: 'Filed DM-60: "r"\n', stderr: '' }; };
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
  assert.equal(w2.audits.length, 0);
  assert.equal(writes(w2, 'status').length, 0);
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

// SP-851: the count starts after the commit the last audit read up to, not at the start of its day.
test('the merged count leaves out pull requests merged earlier on the audit\'s own day', () => {
  const prs = [{ number: 1, mergedAt: '2026-12-01T15:00:00Z' }, { number: 2, mergedAt: '2026-12-01T21:00:00Z' }, { number: 3, mergedAt: '2026-12-10T21:00:00Z' }];
  const tickets = [{ id: 'DM-1', status: 'live', tags: [A.REPORT_TAG], created: '2026-12-01T20:00:00Z', body: REPORT_BODY('2026-12-01') }];
  const r = run_(world({ tickets, prs, commitDate: '2026-12-01T18:00:00Z' }));
  assert.match(writes(r.w, 'ask')[0][2], /2 pull requests have merged/);
  // The commit's date cannot be read: the day-wide count stands.
  const r2 = run_(world({ tickets, prs, commitDate: null }));
  assert.match(writes(r2.w, 'ask')[0][2], /3 pull requests have merged/);
});

test('the pause check asks the relay lane, not the build lane', async () => {
  const src = await import('node:fs').then((m) => m.readFileSync(new URL('./audit_cards.mjs', import.meta.url), 'utf8'));
  assert.match(src, /realPaused\(\{[^}]*lane: 'relay'/);
});

// SP-851 round 4: a hold that names the free disk space changes its words each pass; the note is still posted once.
test('a refused start whose reason carries changing numbers posts its note once', () => {
  const w = world({ tickets: [answered('A')], auditExit: 3, auditErr: 'audit: not starting: only 18.4 GB free. Nothing was filed.\n' });
  run_(w);
  w.startAudit = (o) => { w.audits.push(o); return { status: 3, stdout: '', stderr: 'audit: not starting: only 18.3 GB free. Nothing was filed.\n' }; };
  run_(w);
  run_(w);
  assert.equal(writes(w, 'comment').length, 1);
});

test('the merged count leaves out the pull request whose merge commit is the audited one', () => {
  const prs = [{ number: 1, mergedAt: '2026-12-01T18:00:01Z', mergeCommit: { oid: 'abc1234567890' } }, { number: 2, mergedAt: '2026-12-10T21:00:00Z', mergeCommit: { oid: 'ffff0000' } }];
  const tickets = [{ id: 'DM-1', status: 'live', tags: [A.REPORT_TAG], created: '2026-12-01T20:00:00Z', body: REPORT_BODY('2026-12-01') }];
  const r = run_(world({ tickets, prs, commitDate: '2026-12-01T18:00:00Z' }));
  assert.match(writes(r.w, 'ask')[0][2], /1 pull request has merged/);
});

test('a closed report that still says running does not stop the cards', () => {
  const tickets = [{ id: 'DM-1', status: 'live', tags: [A.REPORT_TAG], created: '2026-12-01T20:00:00Z', body: 'AUDIT RUNNING: a standard audit started 2026-12-01.\n' }];
  const r = run_(world({ tickets }));
  assert.equal(writes(r.w, 'ask').length, 1);
});
