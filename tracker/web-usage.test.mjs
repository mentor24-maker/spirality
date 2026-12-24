/**
 * Tests for the API Usage report (/reporting/usage, SP-398). One file per
 * page (SP-352); what pages share is tracker/webTestKit.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  renderUsage, renderUsageEditRow, usageDeleteQuestion, usageCountLine, filterUsage, validUsageChoices, sortUsage, readUsageForm, tokens, localInputValue, renderAccountInUse,
} from './web/render.mjs';
import { pageScript } from './pageScripts.mjs';

const timeOf = (iso) => `at ${iso}`;
const row = (over) => ({
  id: 1, project: 'alpha', at: '2026-11-19T18:00:00.000Z', action: '/loop-build', model: 'claude-opus-5-5', ticket: 'SP-12',
  input: 5, output: 1500, cacheWrite: 20000, cacheRead: 1000000, total: 1021505, session: 's', ...over,
});
const projects = [{ slug: 'alpha', name: 'Alpha <One>' }, { slug: 'beta', name: 'Beta' }];

test('/reporting/usage draws the API Usage report, marked under Reporting, and the Reporting page links to it', () => {
  const app = pageScript();
  assert.match(app, /const usagePage = location\.pathname === '\/reporting\/usage';/);
  assert.match(app, /const reporting = location\.pathname === '\/reporting' \|\| usagePage;/, 'Reporting stays marked in the top menu');
  assert.match(app, /\} else if \(usagePage\) \{\s*await drawUsage\(\);\s*\} else if \(reporting\) \{/, 'drawn before Reporting, which it is part of');
  assert.match(app, /<a href="\/reporting\/usage">API Usage<\/a>/);
});

test('the report has one title row with the Project picker and Add Usage, totals per model with an All Models row, and every action with its ticket linked, counts marked and Edit and Delete', () => {
  const usage = {
    rows: [row({ id: 2, model: 'claude-haiku-5-5', ticket: null, input: 1, output: 0, cacheWrite: 0, cacheRead: 0, total: 1 }), row({ action: '<b>x</b>' })],
    byModel: [
      { model: 'claude-opus-5-5', actions: 1, input: 5, output: 1500, cacheWrite: 20000, cacheRead: 1000000, total: 1021505 },
      { model: 'claude-haiku-5-5', actions: 1, input: 1, output: 0, cacheWrite: 0, cacheRead: 0, total: 1 },
    ],
  };
  const html = renderUsage({ projects, project: projects[0], usage }, { timeOf, now: '2026-11-19T18:00:00Z' });
  assert.match(html, /^<div class="title-row"><h1>API Usage<\/h1>/);
  assert.equal((html.match(/btn-primary/g) ?? []).length, 1, 'one main action');
  assert.match(html, /aria-expanded="false" aria-controls="add-usage">Add Usage<\/button>/);
  assert.match(html, /<section id="add-usage" class="add-usage" hidden/);
  assert.match(html, /Alpha &lt;One&gt;/);
  assert.doesNotMatch(html, /<b>x<\/b>/, 'every word escaped');
  assert.match(html, /<td class="name">All Models<\/td><td class="count">2<\/td>.*<td class="count total">1,021,506<\/td>/s);
  assert.match(html, /<td class="ticket"><a href="\/t\/SP-12">SP-12<\/a><\/td>/);
  assert.match(html, /<td class="ticket"><span class="quiet">none<\/span><\/td>/);
  assert.match(html, /<td class="count">1,000,000<\/td>/);
  for (const label of ['When', 'Action', 'Ticket', 'Model', 'Input', 'Output', 'Cache Write', 'Cache Read', 'Total Tokens']) {
    assert.match(html, new RegExp(`data-sort="[a-zA-Z]+">${label}</button>`), label);
  }
  assert.match(html, /data-edit-usage="2"[^>]*>Edit<\/button>/);
  assert.match(html, /class="btn btn-danger btn-sm" data-delete-usage="2"[^>]*>Delete<\/button>/);
  assert.match(html, /<p class="quiet usage-count">2 actions<\/p>/);
});

test('with nothing recorded the report says why and how rows arrive', () => {
  const html = renderUsage({ projects, project: projects[1], usage: { rows: [], byModel: [] } }, { timeOf });
  assert.match(html, /Nothing recorded for Beta yet\. Each loop pass adds its rows when it ends; Add Usage records one by hand\./);
  assert.match(html, /No tokens recorded yet\./);
});

test('the Model picker and Find box narrow the rows, and each column sorts both ways, ties kept in order', () => {
  const rows = [row({ id: 1, action: '/loop-build', ticket: 'SP-9', total: 30, at: '2026-11-19T10:00:00Z' }),
    row({ id: 2, action: '/loop-review', model: 'claude-haiku-5-5', ticket: 'SP-10', total: 10, at: '2026-11-19T12:00:00Z' }),
    row({ id: 3, action: 'Hand-run session', ticket: null, total: 20, at: '2026-11-19T11:00:00Z' })];
  assert.deepEqual(filterUsage(rows, { model: 'claude-haiku-5-5' }).map((r) => r.id), [2]);
  assert.deepEqual(filterUsage(rows, { text: 'REVIEW' }).map((r) => r.id), [2]);
  assert.deepEqual(filterUsage(rows, { text: 'sp-9' }).map((r) => r.id), [1]);
  assert.deepEqual(sortUsage(rows, { column: 'total', direction: 'descending' }).map((r) => r.id), [1, 3, 2]);
  assert.deepEqual(sortUsage(rows, { column: 'at', direction: 'ascending' }).map((r) => r.id), [1, 3, 2]);
  assert.deepEqual(sortUsage(rows, { column: 'ticket', direction: 'ascending' }).map((r) => r.id), [1, 2, 3], 'numbers in order, none last');
  assert.deepEqual(sortUsage(rows, null).map((r) => r.id), [1, 2, 3]);
  assert.equal(usageCountLine(1, 3), '1 of 3 actions');
  assert.equal(usageCountLine(1, 1), '1 action');
});

test('a form is refused on the page, before anything is sent, without an action, a model, a time or with a bad count; a blank ticket is none', () => {
  const form = (over) => (name) => ({ at: '2026-11-19T11:05', action: 'Hand-run session', model: 'claude-opus-5-5', ticket: ' ', input: '', output: '12', cacheWrite: '0', cacheRead: '3', ...over })[name];
  const ok = readUsageForm(form({}));
  assert.deepEqual({ ...ok.body, at: undefined }, { at: undefined, action: 'Hand-run session', model: 'claude-opus-5-5', ticket: null, account: null, input: 0, output: 12, cacheWrite: 0, cacheRead: 3 });
  assert.equal(ok.body.at, new Date('2026-11-19T11:05').toISOString(), 'the box is read in this computer\'s own time zone');
  assert.match(readUsageForm(form({ action: '  ' })).problem, /say what the action was/);
  assert.match(readUsageForm(form({ model: '' })).problem, /which model/);
  assert.match(readUsageForm(form({ at: '' })).problem, /date and time/);
  assert.match(readUsageForm(form({ output: '1.5' })).problem, /Output Tokens is a whole number/);
  assert.match(readUsageForm(form({ cacheRead: '-2' })).problem, /Cache Read Tokens/);
});

test('a row being edited holds its own values with Save and Cancel, and Delete asks first naming what it spent', () => {
  const html = renderUsageEditRow(row({ id: 7 }));
  assert.match(html, /<form class="edit-usage fields" data-usage="7">/);
  assert.match(html, new RegExp(`id="usage-at-7" name="at" type="datetime-local" value="${localInputValue('2026-11-19T18:00:00.000Z')}"`));
  assert.match(html, /id="usage-ticket-7" name="ticket"[^>]*value="SP-12"/);
  assert.match(html, /id="usage-cacheRead-7" name="cacheRead"[^>]*value="1000000"/);
  assert.match(html, /class="btn btn-save btn-sm">Save<\/button><button type="button" class="btn btn-sm cancel-edit">Cancel<\/button>/);
  assert.equal(usageDeleteQuestion(row({})), 'Delete this row? /loop-build on SP-12, claude-opus-5-5: 1,021,505 tokens. It comes off the report for good.');
  assert.equal(tokens(0), '0');
  assert.equal(localInputValue('not a time'), '');
});

test('the report totals this week by account with an Unknown Account line, a loop-runs-only note, and an Account field that is read back', () => {
  const usage = { rows: [row({ account: 'acct_one' })], byModel: [], byAccount: [
    { account: 'acct_one', actions: 2, total: 300 }, { account: null, actions: 1, total: 5 }] };
  const html = renderUsage({ projects, project: projects[0], usage }, { timeOf, now: '2026-11-19T18:00:00Z' });
  assert.match(html, /<h2>This Week by Account<\/h2>/);
  assert.match(html, /<td class="name">acct_one<\/td><td class="count">2<\/td><td class="count total">300<\/td>/);
  assert.match(html, /<td class="name">Unknown Account<\/td><td class="count">1<\/td>/);
  assert.match(html, /Loop runs only/);
  assert.match(html, /<td class="account">acct_one<\/td>/);
  assert.match(html, /id="usage-account" name="account"/);
  assert.equal(readUsageForm((n) => ({ action: 'a', model: 'm', at: '2026-11-19T11:05', account: ' acct_one ' })[n]).body.account, 'acct_one');
});

test('Account in Use (SP-642, SP-665): API Usage draws it read-only with a line to Settings, and nothing else leaks', () => {
  const view = (account) => renderUsage({ projects, project: projects[0], usage: { rows: [], byModel: [], byAccount: [] }, account }, { timeOf });
  const base = { available: true, switchAccount: 'alpha', inUse: { account: 'alpha', text: 'Account alpha' }, accounts: ['alpha', 'beta'], isOperator: true, canSwitch: true };
  const op = view(base);
  assert.match(op, /<h2>Account in Use<\/h2>/);
  assert.match(op, /Account alpha/);
  assert.match(op, /Stored accounts: alpha, beta\./);
  assert.doesNotMatch(op, /Switch Account<\/button>|<select id="switch-account-to|<form class="switch-account/, 'no picker on API Usage, even for the operator');
  assert.match(op, /Switch it on <a href="\/settings#pipeline-controls">Settings &gt; Pipeline Controls<\/a>\./);
  assert.ok(!/Account in Use/.test(view({ available: false })), 'another project draws no account');
  assert.ok(!/Account in Use/.test(view(null)));
});

test('Claude Account on Settings (SP-665): the Switch Account picker for the operator only, the switch\'s own account left out, off with a setup link when the server cannot write', () => {
  const base = { available: true, switchAccount: 'alpha', inUse: { account: 'alpha', text: 'Account alpha' }, accounts: ['alpha', 'beta'], isOperator: true, canSwitch: true };
  const op = renderAccountInUse(base, { heading: 'Claude Account' });
  assert.match(op, /<h2>Claude Account<\/h2>/);
  assert.match(op, /<button type="submit" class="btn btn-primary">Switch Account<\/button>/);
  assert.match(op, /<option value="beta">beta<\/option>/);
  assert.ok(!/<option value="alpha">/.test(op), 'the account the switch names is not offered');
  const moved = renderAccountInUse({ ...base, inUse: { account: 'beta', text: 'Account beta' } });
  assert.ok(/<option value="beta">/.test(moved) && !/<option value="alpha">/.test(moved), 'while a limit has moved the lanes, the picker still leaves out the switch\'s own account');
  assert.match(op, /claude setup-token/);
  const viewer = renderAccountInUse({ ...base, isOperator: false, canSwitch: false });
  assert.ok(!/Switch Account/.test(viewer) && !/<select/.test(viewer), 'not shown to anyone but the operator');
  assert.match(viewer, /Account alpha/);
  const off = renderAccountInUse({ ...base, canSwitch: false, why: 'there is no file at ~/x' }, { setupHref: 'https://github.com/o/r/blob/main/docs/LOOP_ENGINEERING.md' });
  assert.match(off, /Switch Account is off: there is no file at ~\/x\./);
  assert.match(off, /<a href="https:\/\/github\.com\/o\/r\/blob\/main\/docs\/LOOP_ENGINEERING\.md"[^>]*>How to set it up<\/a>/);
  assert.match(renderAccountInUse({ ...base, canSwitch: false }), /LOOP_ENGINEERING\.md, under dopplerWriteTokenFile/);
  assert.ok(!/token/i.test(op.replace(/setup-token|claude_token_to_doppler/g, '')), 'no token value or name on the page');
});

test('API Usage draws its table already narrowed by the Model and search text kept in the browser, a model no longer offered being Any (SP-738)', () => {
  const rows = [row({ id: 1, model: 'claude-opus-5-5' }), row({ id: 2, model: 'claude-haiku-5-5', ticket: 'SP-99' })];
  const models = ['claude-haiku-5-5', 'claude-opus-5-5'];
  const kept = validUsageChoices({ model: 'claude-haiku-5-5', text: 'SP-99' }, models);
  assert.deepEqual(kept, { model: 'claude-haiku-5-5', text: 'SP-99' });
  assert.deepEqual(filterUsage(rows, kept).map((r) => r.id), [2]);
  assert.deepEqual(validUsageChoices({ model: 'claude-gone-1', text: 5 }, models), { model: '', text: '' });
  assert.deepEqual(validUsageChoices(null, models), { model: '', text: '' });
  const wire = /function wireRows\([\s\S]*?\n\}/.exec(pageScript())[0];
  assert.match(wire, /validUsageChoices\(usageChosen \?\? keptFilters\(USAGE_FILTERS_KEY\)[\s\S]*?model\.value = kept\.model;\s*search\.value = kept\.text;/, 'the pickers start from the kept choices');
  assert.match(wire, /keepFilters\(USAGE_FILTERS_KEY, usageChosen\);[\s\S]*?\n  show\(\);\n/, 'every change is kept, and the first draw is already narrowed');
});
