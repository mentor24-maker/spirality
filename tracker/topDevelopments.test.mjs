/**
 * Tests for the Top Five Developments of a weekly report
 * (tracker/topDevelopments.mjs, SP-623): what Claude is given, how its
 * answer is read, the store keeping one per report, the writer's retry and
 * one-at-a-time rules, and what the report's page route answers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from './store.mjs';
import { addDays, dueWeek } from './progressReport.mjs';
import {
  claudeArgs, createTopFive, NOTHING_LIVE, readDevelopments, SKILL_FILE, sectionOf, ticketText, topInput, TICKET_TEXT_LIMIT, MAX_DEVELOPMENTS,
} from './topDevelopments.mjs';
import { renderTopFive } from './web/render.mjs';
import { parseSkill } from './commands.mjs';
import { skillPrompt } from './titleSuggest.mjs';
import { fixture } from './webTestKit.mjs';

const ANSWER = [
  { headline: 'A New Weekly Report', paragraph: 'The report now tells a story.', tickets: ['P-1', 'P-2', 'P-99'] },
  { headline: 'Faster Page', paragraph: 'The page loads sooner.', tickets: ['P-3'] },
];

/** A stand-in `claude` that saves its arguments and input, then runs `body` (plain Node; `input` holds what it read). */
function stubClaude(body) {
  const dir = mkdtempSync(join(tmpdir(), 'stub-claude-'));
  const command = join(dir, 'claude');
  writeFileSync(command, `#!/usr/bin/env node
const { writeFileSync, appendFileSync } = require('node:fs');
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify({ args: process.argv.slice(2), input }));
  appendFileSync(${JSON.stringify(join(dir, 'runs'))}, 'x');
  ${body}
});
`);
  chmodSync(command, 0o755);
  return {
    command,
    seen: () => JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')),
    runs: () => { try { return readFileSync(join(dir, 'runs'), 'utf8').length; } catch { return 0; } },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** A store with a project and the newest report covering this week's moves; `live` tickets are moved to Live now. */
function storeWith(live) {
  const dir = mkdtempSync(join(tmpdir(), 'top-five-'));
  const store = openStore(join(dir, 'tracker.db'));
  const me = store.createActor({ kind: 'human', name: 'Dane' });
  store.createProject({ slug: 'p', name: 'Proj', prefix: 'P', operator: me.id, actor: me.id });
  const ids = [];
  for (const [name, description] of live) {
    const t = store.fileTicket({ project: 'p', actor: me.id, name, description, status: 'queued', type: 'Feature' });
    store.changeTicket(t.id, { actor: me.id, status: 'live' });
    ids.push(t.id);
  }
  const week = addDays(dueWeek(new Date()).week, 7);
  const report = store.saveProgressReport({ project: 'p', week, title: 'This week', body: '# R' });
  return { store, report, ids, cleanup: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('ticketText gives the Brief and Goal, else the start of the description, cut to a limit', () => {
  const d = '## Brief\nShort.\n\n## Type\nFeature\n\n## Goal\nWhy it matters.\n\n## Scope\nlots';
  assert.equal(sectionOf(d, 'Brief'), 'Short.');
  assert.equal(ticketText({ description: d }), 'Short.\n\nWhy it matters.');
  assert.equal(ticketText({ description: 'Just words.' }), 'Just words.');
  assert.ok(ticketText({ description: 'x'.repeat(5000) }).length <= TICKET_TEXT_LIMIT);
  const input = topInput({ projectName: 'Proj', from: '2026-12-07', to: '2026-12-13', tickets: [{ id: 'P-1', name: 'Do  it', type: 'Fix', description: d }, { id: 'P-2', name: 'Other', description: '' }] });
  assert.ok(input.startsWith('Project: Proj\nWeek: 2026-12-07 to 2026-12-13\n'));
  assert.ok(input.includes('\nTicket: P-1\nName: Do it\nType: Fix\nShort.\n\nWhy it matters.\n'));
  assert.ok(input.includes('\nTicket: P-2\nName: Other\nType: none\n'));
});

test('readDevelopments reads a JSON list, drops unknown ids, and refuses anything else', () => {
  const got = readDevelopments(`Here you go:\n\`\`\`json\n${JSON.stringify(ANSWER)}\n\`\`\``, ['P-1', 'P-2', 'P-3']);
  assert.deepEqual(got[0].tickets, ['P-1', 'P-2'], 'an id that was not given is dropped');
  assert.equal(got.length, 2);
  const bad = (text, why) => assert.throws(() => readDevelopments(text, ['P-1']), (e) => e.code === 'bad-answer' && why.test(e.message));
  bad('no list here', /not a list/);
  bad('[]', /no developments/);
  bad('[{"headline":"A"}]', /no headline or no paragraph/);
  bad(JSON.stringify(Array.from({ length: MAX_DEVELOPMENTS + 1 }, () => ANSWER[0])), /at most 5/);
  bad(JSON.stringify([{ headline: 'x'.repeat(200), paragraph: 'p', tickets: [] }]), /headline is over/);
  bad(JSON.stringify([{ headline: 'A', paragraph: 'p', tickets: ['P-99'] }]), /named no ticket/);
  bad(JSON.stringify([{ headline: 'A', paragraph: 'p', tickets: ['P-1'] }, { headline: 'B', paragraph: 'p', tickets: ['P-1'] }]), /more than one development/);
});

test('the run is confined with no tools, and the skill asks for the JSON list', () => {
  const args = claudeArgs('P');
  assert.ok(args.includes('--restricted'));
  assert.deepEqual(args.slice(0, 2), ['-p', 'P']);
  assert.ok(args.join(' ').includes('--tools  --') || args[args.indexOf('--tools') + 1] === '', 'no tools');
  const skill = parseSkill(readFileSync(SKILL_FILE, 'utf8'));
  assert.equal(skill.name, 'top-developments');
  assert.ok(skill.summary && skill.about && skill.description);
  assert.match(skillPrompt(SKILL_FILE), /at most five/i);
});

test('the store keeps one Top Five per report, read back and never written over', () => {
  const f = storeWith([['One', 'd']]);
  try {
    const kept = f.store.saveTopDevelopments({ project: 'p', report: f.report.id, developments: ANSWER, summary: 'Two.' });
    assert.deepEqual(kept.developments, ANSWER);
    assert.deepEqual(f.store.topDevelopmentsFor('p', f.report.id).developments, ANSWER);
    assert.throws(() => f.store.saveTopDevelopments({ project: 'p', report: f.report.id, developments: [], summary: 'x' }), { code: 'top-five-exists' });
    assert.throws(() => f.store.saveTopDevelopments({ project: 'p', report: 999, developments: [], summary: 'x' }), { code: 'unknown-report' });
    assert.equal(f.store.topDevelopmentsFor('p', 999), null);
  } finally { f.cleanup(); }
});

test('a report whose week has Live tickets gets a Top Five saved, from a run that reads them on standard input only', async () => {
  const f = storeWith([['Build the report', '## Brief\nA report.\n\n## Goal\nTell the week.'], ['Speed the page', 'Faster.']]);
  const stub = stubClaude(`process.stdout.write(JSON.stringify(${JSON.stringify([
    { headline: 'A New Report', paragraph: 'It tells the week.', tickets: ['P-1', 'P-2', 'P-77'] }])}));`);
  try {
    const logs = [];
    const top = createTopFive({ store: f.store, log: (l) => logs.push(l), claude: () => ({ command: stub.command, token: null }) });
    const done = await top.writeMissing();
    assert.deepEqual(done.written, [{ project: 'p', week: f.report.week, developments: 1 }]);
    const kept = f.store.topDevelopmentsFor('p', f.report.id);
    assert.deepEqual(kept.developments, [{ headline: 'A New Report', paragraph: 'It tells the week.', tickets: ['P-1', 'P-2'] }]);
    const seen = stub.seen();
    assert.ok(seen.args.includes('--restricted'));
    assert.ok(!seen.args.some((a) => /Build the report|Tell the week/.test(a)), 'ticket text is never on the command line');
    assert.match(seen.input, /Ticket: P-1\nName: Build the report\nType: Feature\nA report\.\n\nTell the week\./);
    assert.match(seen.input, /Ticket: P-2\nName: Speed the page/);
    assert.ok(logs.some((l) => /wrote the Top Five Developments for p/.test(l)));
    await top.writeMissing();
    assert.equal(stub.runs(), 1, 'a report that has its Top Five is not written again');
  } finally { stub.cleanup(); f.cleanup(); }
});

test('a week with nothing Live gets the one-line Top Five and never runs Claude', async () => {
  const f = storeWith([]);
  const stub = stubClaude('process.stdout.write("[]");');
  try {
    const top = createTopFive({ store: f.store, claude: () => ({ command: stub.command }) });
    await top.writeMissing();
    assert.deepEqual(f.store.topDevelopmentsFor('p', f.report.id).developments, []);
    assert.equal(f.store.topDevelopmentsFor('p', f.report.id).summary, NOTHING_LIVE);
    assert.equal(stub.runs(), 0);
  } finally { stub.cleanup(); f.cleanup(); }
});

test('a failing or unreadable run saves nothing, is logged, and is tried again on the next check', async () => {
  const f = storeWith([['One', 'd']]);
  const stub = stubClaude('process.stdout.write("not json");');
  const failing = stubClaude('console.error("sign-in expired"); process.exit(3);');
  try {
    const logs = [];
    let which = failing;
    const top = createTopFive({ store: f.store, log: (l) => logs.push(l), claude: () => ({ command: which.command }) });
    let r = await top.writeMissing();
    assert.match(r.failed[0].message, /exit 3 \(sign-in expired\)/);
    assert.match(top.problemFor('p', f.report.id), /exit 3/);
    assert.equal(top.problemFor('p', 12345), null);
    assert.equal(f.store.topDevelopmentsFor('p', f.report.id), null, 'nothing saved');
    assert.ok(logs.some((l) => /not written, to be tried again within the hour/.test(l)));
    which = stub;
    r = await top.writeMissing();
    assert.match(r.failed[0].message, /not a list/);
    assert.equal(f.store.topDevelopmentsFor('p', f.report.id), null, 'an unreadable answer saves nothing');
    which = stubClaude(`process.stdout.write(JSON.stringify(${JSON.stringify([ANSWER[0]])}));`);
    r = await top.writeMissing();
    assert.equal(r.written.length, 1, 'the next check writes it');
    assert.equal(top.problemFor('p', f.report.id), null, 'and the problem is gone');
    which.cleanup();
  } finally { stub.cleanup(); failing.cleanup(); f.cleanup(); }
});

test('a project has at most one run at a time, and a missing command is said', async () => {
  const f = storeWith([['One', 'd']]);
  const slow = stubClaude(`setTimeout(() => process.stdout.write(JSON.stringify(${JSON.stringify([ANSWER[0]])})), 300);`);
  try {
    const top = createTopFive({ store: f.store, claude: () => ({ command: slow.command }) });
    const [a, b] = await Promise.all([top.writeMissing(), top.writeMissing()]);
    assert.equal(a.written.length + b.written.length, 1, 'the second check found the first still running');
    assert.equal(slow.runs(), 1);
  } finally { slow.cleanup(); f.cleanup(); }
  const g = storeWith([['One', 'd']]);
  try {
    const top = createTopFive({ store: g.store, claude: () => ({ command: '/no/such/claude' }) });
    assert.match((await top.writeMissing()).failed[0].message, /no "\/no\/such\/claude" command/);
  } finally { g.cleanup(); }
});

test('the report page shows the Top Five above the report, with ticket links, and says when it is pending', () => {
  const html = renderTopFive({ state: 'written', summary: 'x', developments: [{ headline: 'A <b>', paragraph: 'Why & how.', tickets: ['P-1', 'P-2'] }] });
  assert.match(html, /<h2>Top Five Developments<\/h2>/);
  assert.match(html, /<h3>1\. A &lt;b&gt;<\/h3><p>Why &amp; how\.<\/p>/);
  assert.match(html, /<a href="\/tickets\/P-1">P-1<\/a>, <a href="\/tickets\/P-2">P-2<\/a>/);
  assert.match(renderTopFive({ state: 'none' }), /written before the Top Five Developments section existed/);
  assert.doesNotMatch(renderTopFive({ state: 'none' }), /Being written/);
  assert.match(renderTopFive({ state: 'pending' }), /Being written; check back within the hour\./);
  assert.match(renderTopFive({ state: 'failed', problem: 'it <broke>' }), /It could not be written yet: it &lt;broke&gt;\./);
  assert.match(renderTopFive({ state: 'written', developments: [], summary: NOTHING_LIVE }), /Nothing went Live this week/);
});

test('the progress report route carries the Top Five: pending, then written', async () => {
  const f = await fixture();
  try {
    const [project] = f.store.listProjects();
    const list = await f.call('GET', `/projects/${project.slug}/progress-reports`);
    const id = list.body.reports[0].id;
    const before = await f.call('GET', `/projects/${project.slug}/progress-reports/${id}`);
    assert.equal(before.body.topFive.state, 'pending');
    f.store.saveTopDevelopments({ project: project.slug, report: id, developments: ANSWER, summary: 'Two.' });
    const after = await f.call('GET', `/projects/${project.slug}/progress-reports/${id}`);
    assert.equal(after.body.topFive.state, 'written');
    assert.deepEqual(after.body.topFive.developments, ANSWER);
  } finally { await f.cleanup(); }
});

test('an older report with no Top Five says none, never that it is being written', async () => {
  const f = await fixture();
  try {
    const [project] = f.store.listProjects();
    const list = await f.call('GET', `/projects/${project.slug}/progress-reports`);
    const newest = list.body.reports[0];
    const older = f.store.saveProgressReport({ project: project.slug, week: addDays(newest.week, -7), title: 'Older', body: '# R' });
    const old = await f.call('GET', `/projects/${project.slug}/progress-reports/${older.id}`);
    assert.equal(old.body.topFive.state, 'none');
    const now = await f.call('GET', `/projects/${project.slug}/progress-reports/${newest.id}`);
    assert.equal(now.body.topFive.state, 'pending');
  } finally { await f.cleanup(); }
});

test('the Top Five asks the local model first, runs Claude only when it fails, and logs who answered', async () => {
  const good = JSON.stringify([{ headline: 'Local Story', paragraph: 'Told locally.', tickets: ['P-1'] }]);
  const asked = [];
  const answerWith = (content, status = 200) => async (url, init) => {
    asked.push({ url, body: JSON.parse(init.body) });
    return { status, json: async () => ({ message: { content } }) };
  };
  const stub = stubClaude(`process.stdout.write(JSON.stringify(${JSON.stringify([{ headline: 'Claude Story', paragraph: 'Told by Claude.', tickets: ['P-1'] }])}));`);
  const local = { url: 'http://mbp:11434', model: 'qm', timeoutMs: 1000 };
  try {
    const a = storeWith([['Build the report', 'A report.']]);
    const logsA = [];
    await createTopFive({ store: a.store, log: (l) => logsA.push(l), local, fetchImpl: answerWith(good), claude: () => ({ command: stub.command }) }).writeMissing();
    assert.equal(stub.runs(), 0, 'Claude never started');
    assert.equal(a.store.topDevelopmentsFor('p', a.report.id).developments[0].headline, 'Local Story');
    assert.ok(logsA.includes('top-developments p: answered by local qm'));
    assert.match(asked[0].body.messages[1].content, /Ticket: P-1/);
    a.cleanup();

    const b = storeWith([['Build the report', 'A report.']]);
    const logsB = [];
    await createTopFive({ store: b.store, log: (l) => logsB.push(l), local, fetchImpl: answerWith('not a list'), claude: () => ({ command: stub.command }) }).writeMissing();
    assert.equal(stub.runs(), 1);
    assert.equal(b.store.topDevelopmentsFor('p', b.report.id).developments[0].headline, 'Claude Story');
    assert.ok(logsB.includes('top-developments p: answered by claude (local: bad-answer)'));
    b.cleanup();
  } finally { stub.cleanup(); }
});
