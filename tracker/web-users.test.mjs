/**
 * Tests for the Users page. One file per page (SP-352),
 * so two tickets changing two pages no longer edit one test file; what they
 * share is tracker/webTestKit.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageScript } from './pageScripts.mjs';
import { WEB, fixture } from './webTestKit.mjs';

// ── Users ────────────────────────────────────────────────────────────────────

test('Users is in the header before Docs, served at /users to a browser, and its data needs a sign-in', async () => {
  const html = readFileSync(WEB('index.html'), 'utf8');
  assert.match(html, /<a href="\/users" data-nav="users">Users<\/a>\s*<a href="\/docs" data-nav="docs">Docs<\/a>/);
  assert.doesNotMatch(html, />People</);
  const f = await fixture();
  try {
    const page = await fetch(`${f.url}/users`, { headers: { accept: 'text/html' } });
    assert.equal(page.status, 200);
    assert.equal(await page.text(), html);
    assert.equal((await f.call('GET', '/people', { token: null })).status, 401);
  } finally { await f.cleanup(); }
  const app = pageScript();
  assert.match(app, /usersPage \? 'users' :/);
  assert.match(app, /\} else if \(usersPage\) \{\s*await drawUsers\(\);/);
});

test('a browser opening /people (an old bookmark) is sent on to /users, never cached; the data call to /people still answers the data', async () => {
  const f = await fixture();
  try {
    const old = await fetch(`${f.url}/people?x=1`, { headers: { accept: 'text/html' }, redirect: 'manual' });
    assert.equal(old.status, 302);
    assert.equal(old.headers.get('location'), '/users?x=1');
    assert.equal(old.headers.get('cache-control'), 'no-store');
    assert.match(old.headers.get('vary') ?? '', /accept/i);
    const followed = await fetch(`${f.url}/people`, { headers: { accept: 'text/html' } });
    assert.equal(followed.status, 200);
    assert.equal(new URL(followed.url).pathname, '/users');
    // The page's own call (and the onboarding scripts') asks for anything, not HTML: it gets the data.
    const data = await f.call('GET', '/people');
    assert.equal(data.status, 200);
    assert.ok(Array.isArray(data.body.people));
    // /users is a page only: it holds no data of its own.
    const users = await fetch(`${f.url}/users`);
    assert.match(users.headers.get('content-type'), /text\/html/);
  } finally { await f.cleanup(); }
});

test('the Users page escapes every name and email, offers the form and Cancel to a person only, and reads back before saying it worked', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawUsers'), app.length);
  assert.ok(draw.length > 100);
  for (const field of ['p.name', 'p.email', 'i.email', 'i.invitedBy.name', 'x.id', 'x.name']) assert.match(draw, new RegExp(`escapeHtml\\(${field.replace('.', '\\.')}\\)`), field);
  assert.match(draw, /\$\{person \? `<form class="invite fields">/);
  assert.match(draw, /\$\{person \? `<button type="button" class="btn btn-sm" data-cancel=/);
  // "Send the link to": only when the tracker knows an outside site, the tracker page first and chosen by default.
  assert.match(draw, /\$\{sites\.length \? `<div class="beside"><label for="invite-site">Send the Link To<\/label>/);
  assert.match(draw, /<select id="invite-site"><option value="">the tracker page<\/option>\$\{sites\.map/);
  assert.match(draw, /api\('POST', '\/invites', site \? \{ email, site: Number\(site\) \} : \{ email \}\)/);
  assert.match(draw, /api\('DELETE', `\/invites\/\$\{encodeURIComponent\(id\)\}`\)/);
  // Each write (invite, cancel, role change) is read back with GET /people before the page says it worked.
  assert.equal(draw.match(/await api\('GET', '\/people'\)\.catch/g).length, 3);
  assert.match(draw, /putTrail\(\[\{ label: 'Users' \}\]\)/);
  assert.match(draw, /setTitle\('Users · Tracker'\)/);
  assert.match(draw, /<h1>Users<\/h1>/);
  assert.match(draw, /<h2>Users with an Account<\/h2>/);
});

test('the Users page has eight columns, Project Roles after Role, with the Owner and Operator tags out of Projects, and sorts the new ones (SP-790)', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawUsers'), app.length);
  const keys = [...app.slice(app.indexOf('const USER_COLUMNS'), app.indexOf('const USERS_SEARCH_KEY')).matchAll(/key: '([a-z-]+)'/g)].map((m) => m[1]);
  assert.deepEqual(keys, ['name', 'email', 'role', 'project-roles', 'projects', 'open-tasks', 'last-active', 'joined']);
  assert.match(app, /\{ key: 'project-roles', cls: 'project-roles', label: 'Project Roles' \}/);
  assert.match(app, /key: 'open-tasks'[^\n]*type: 'number'/);
  assert.match(app, /key: 'last-active'[^\n]*type: 'time'[^\n]*Reading pages does not count/);
  assert.match(app, /key: 'joined'[^\n]*type: 'time'/);
  assert.doesNotMatch(draw, /<span class="tag">/, 'no Owner or Operator tag is left in the Projects cell');
  assert.match(draw, /\$\{escapeHtml\(x\.role\)\}: \$\{escapeHtml\(x\.projects\.join\(', '\)\)\}/);
  assert.match(draw, /<span class="quiet">never<\/span>/);
  assert.match(draw, /<span class="quiet">not recorded<\/span>/);
  // A delegate: none in Project Roles and Open Tasks, blank dates.
  assert.match(draw, /<td class="open-tasks"><span class="quiet">none<\/span><\/td><td class="last-active"><\/td><td class="joined"><\/td>/);
  // The search finds "owner" and "operator"; an owner or operator still gets no Remove button.
  assert.match(app, /\.\.\.\(r\.who\.projectRoles \?\? \[\]\)\.flatMap\(\(x\) => \[x\.role, \.\.\.x\.projects\]\)/);
  assert.match(draw, /fixedAs\(p, x\)\.length\s*\? ''/);
});

test('the People and Invites tables are no longer capped at 48rem', () => {
  const css = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /table\.people, table\.invites \{ max-width/);
});

test('the Users page shows each role, gives an admin a picker that reads back, shows a refusal\'s reason, and lists which role has which permission', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawUsers'), app.length);
  assert.match(app, /key: 'role', label: 'Role'/);
  // The picker is an admin's only; everyone else sees the role as text.
  assert.match(draw, /const picker = person && canEditRoles;/);
  assert.match(draw, /: escapeHtml\(p\.role \?\? ''\)\)/);
  for (const field of ['p.id', 'p.name', 'r.name', 'r.description', 'x.description']) assert.match(draw, new RegExp(`escapeHtml\\(${field.replace('.', '\\.')}\\)`), field);
  // A change is sent, then read back with GET /people before the page says it worked.
  assert.match(draw, /api\('PUT', `\/people\/\$\{encodeURIComponent\(id\)\}\/role`, \{ role \}\)/);
  assert.match(draw, /const now = back\?\.people\?\.find\(\(p\) => String\(p\.id\) === id\)\?\.role;/);
  assert.match(draw, /again\(now === role \? `\$\{name\} is now \$\{role\}\.` :/);
  // A refusal puts the picker back and shows the server's own reason.
  assert.match(draw, /select\.value = was;[\s\S]*?showMessage\(\{ kind: 'error', text: `Not changed: \$\{err\.message\}` \}, \{ inPlace: true \}\);/);
  assert.match(draw, /<h2>Roles and Permissions<\/h2>/);
  assert.match(draw, /recorded, not yet enforced/);
});

test('the Users page lists each delegate with "acts for <person>" beside its name (SP-522)', () => {
  const src = readFileSync(WEB('page-users.mjs'), 'utf8');
  assert.match(src, /\$\{escapeHtml\(d\.name\)\} <span class="quiet">acts for \$\{escapeHtml\(d\.actsFor\.name\)\}<\/span>/);
  assert.match(src, /delegates\.map\(\(who\) => \(\{ who, delegate: true \}\)\)/);
  assert.match(src, /r\.delegate \? delegateRow\(r\.who\) : personRow\(r\.who\)/);
});

test('Project Roles lines wrap, while the Projects column keeps its nowrap (SP-790 rework)', () => {
  const css = readFileSync(new URL('./web/app.css', import.meta.url), 'utf8');
  const app = pageScript();
  assert.match(css, /table\.people td \.role-line \{ display: block; white-space: normal; \}/);
  assert.match(css, /table\.projects td \.member \{ display: block; white-space: nowrap; \}/);
  assert.match(app, /<span class="role-line">\$\{escapeHtml\(x\.role\)\}/);
  assert.doesNotMatch(app.slice(app.indexOf('const projectRolesCell'), app.indexOf('const projectsCell')), /class="member"/);
});
