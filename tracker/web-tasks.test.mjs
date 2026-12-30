/**
 * Tests for the Tasks page: the board, the list, Search and the Pipeline Status pod. One file per page (SP-352),
 * so two tickets changing two pages no longer edit one test file; what they
 * share is tracker/webTestKit.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from './store.mjs';
import { seedDemo, tickingClock } from './demoData.mjs';
import { searchTickets, PRIORITIES } from './pageData.mjs';
import { renderProjectPicker, renderTopicPicker, renderClassFilters, validPicks, canDelete, renderEditPanel, stageLook, stageLooks, contrast, boldMatches, searchPattern, renderSearchResults, renderSearchFilters, renderTicketLookup, renderLanes, laneFit, LANE_TILE_SIZES, lookupTicket, activeFilters, redrawHold, drawnChoice, renderPipelinePod, PIPELINE_UNAVAILABLE, renderPipelineDetails, renderStageOverlay, stageLiveLine, LOOP_QUEUE_STAGES, pipelinePodLabel, PRIORITY_ORDER, SORT_COLUMNS, sortTickets, nextSort, renderSortHeadings, renderListPriority, renderListHangup, renderListAssignee, renderListTags, renderListTopics, projectTags, PIPELINE_SOON_MS, lowerMeridiem, renderTick, renderBulkOptions, bulkChoices, keptDraft, checkAllState, bulkBody, bulkResult, BULK_NOBODY } from './web/render.mjs';
import loopStatuses from '../lib/loopStatuses.js';
import mergeOnComment from '../lib/mergeOnComment.js';
import { pageScript } from './pageScripts.mjs';
import { WEB, drawnCss, fixture, boardTickets, addTaskBox, tasksHeaderSource } from './webTestKit.mjs';

// ── The list's status icons (SP-201) ─────────────────────────────────────────

test('the board\'s `waiting` flag is exactly the Waiting on You list, for whoever is signed in (SP-201)', async () => {
  const f = await fixture();
  try {
    const listed = async (token) => new Set((await f.call('GET', '/waiting', { token })).body.waiting.map((t) => t.id));
    const flagged = async (token) => {
      const ids = new Set();
      for (const slug of ['alpha', 'beta']) {
        const board = (await f.call('GET', `/projects/${slug}/board`, { token })).body;
        for (const t of board.columns.flatMap((c) => c.tickets)) {
          assert.equal(typeof t.waiting, 'boolean', t.id);
          assert.ok(!(t.waiting && t.answerIn), `${t.id}: a clock and a check together`);
          if (t.waiting) ids.add(t.id);
        }
      }
      return ids;
    };
    const dane = await listed(f.token);
    assert.ok(dane.size >= 1, 'the demo data holds a ticket waiting on Dane');
    assert.deepEqual([...await flagged(f.token)].sort(), [...dane].sort());

    // Someone else signed in: their own Waiting on You, never Dane's.
    const other = f.store.createActor({ kind: 'human', name: 'Someone Else' });
    for (const project of ['alpha', 'beta']) f.store.addMember({ project, actor: other.id, by: f.operator.id });
    const otherToken = f.store.issueToken(other.id);
    const theirs = await listed(otherToken);
    assert.deepEqual([...await flagged(otherToken)].sort(), [...theirs].sort());
    for (const id of dane) assert.ok(!theirs.has(id), `${id} waits on Dane, not on them`);

    // His reply takes the clock away: the ticket's answer is in instead.
    const [id] = dane;
    assert.equal((await f.call('POST', `/tickets/${id}/comments`, { body: { body: 'looks good' } })).status, 201);
    const after = new Map((await Promise.all(['alpha', 'beta'].map((s) => boardTickets(f, s)))).flatMap((m) => [...m]));
    assert.equal(after.get(id).waiting, false);
    assert.equal(after.get(id).answerIn, true);
  } finally { await f.cleanup(); }
});

test('the list row starts its Actions cell with a check, a clock or an empty slot, drawn as line icons with the colour in the stylesheet (SP-201)', () => {
  const app = pageScript();
  const icon = /\nfunction statusIcon\(t\) \{[\s\S]*?\n\}\n/.exec(app)?.[0] ?? '';
  assert.ok(icon, 'statusIcon found');
  assert.match(icon, /if \(t\.answerIn \|\| t\.mergeStands\)[\s\S]*'Your Merge Word Stands' : 'Your Answer Is In'[\s\S]*title="\$\{said\}" aria-label="\$\{said\}"[\s\S]*ICONS\.answerIn/);
  assert.match(icon, /if \(t\.waiting\) return action\(at, 'Waiting on Your Response', ICONS\.waiting\);/);
  assert.match(icon, /<span class="action status-icon empty" aria-hidden="true"><\/span>/);
  assert.doesNotMatch(icon, /style=/, 'no inline style');
  const actions = /const actions = \(t, status\) => \{[\s\S]*?\n {2}\};/.exec(app)?.[0] ?? '';
  assert.match(actions, /return \[\s*statusIcon\(t\),\s*action\(at, 'Open Ticket'/, 'the status icon comes first');
  for (const key of ['answerIn', 'waiting']) assert.match(app, new RegExp(`\\n  ${key}: '<(path|circle) `), `ICONS.${key} is a line drawing`);
  const css = drawnCss();
  const green = /\nspan\.action\.answer-in-icon \{ color: (#[0-9a-fA-F]{6}); \}/.exec(css)?.[1];
  assert.ok(green, 'the check has its own colour');
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(green.slice(i, i + 2), 16));
  assert.ok(g > r * 1.5 && g > b * 1.5, `${green} is a green`);
  assert.match(css, /\nspan\.action\.status-icon\.empty \{ width: 18px; height: 18px; \}/, 'the empty slot is an icon wide');
  const box = (sel) => new RegExp(`\\n${sel} \\{ display: inline-flex; padding: 0\\.2rem; margin-right: 0\\.15rem;`);
  assert.match(css, box('a\\.action, button\\.action'));
  assert.match(css, box('span\\.action\\.status-icon'), 'the status slot has the same padding and gap as the icons after it');
});

// ── The board ────────────────────────────────────────────────────────────────

test('the board\'s columns are the eight statuses in STAGE_ORDER, each ticket in its own status\'s column', async () => {
  const f = await fixture();
  try {
    const r = await f.call('GET', '/projects/alpha/board');
    assert.equal(r.status, 200);
    assert.equal(r.body.projectName, 'Alpha');
    assert.deepEqual(r.body.columns.map((c) => c.status), [...loopStatuses.STAGE_ORDER]);
    const all = f.store.listTickets('alpha');
    for (const column of r.body.columns) {
      const want = all.filter((t) => t.status === column.status.toLowerCase()).map((t) => t.id).sort();
      assert.deepEqual(column.tickets.map((t) => t.id).sort(), want, column.status);
      assert.ok(want.length > 0, `the test data has a ${column.status} ticket`);
    }
    const urgent = r.body.columns.find((c) => c.status === 'Queued').tickets.find((t) => t.name === 'An urgent fix filed after it');
    assert.deepEqual({ priority: urgent.priority, tags: urgent.tags }, { priority: 'urgent', tags: ['tracker', 'fix'] });
  } finally { await f.cleanup(); }
});

test('within each column the board\'s order is exactly what `queue --status` prints', async () => {
  const f = await fixture();
  try {
    const { columns } = (await f.call('GET', '/projects/alpha/board')).body;
    // `queue` lists open tickets only, so Live is not in it.
    for (const column of columns.filter((c) => c.status !== 'Live')) {
      const r = await f.door('alpha', 'queue', '--status', column.status);
      assert.equal(r.code, 0, r.err);
      const printed = r.out.trim().split('\n').filter(Boolean).map((line) => line.split('\t')[0]);
      assert.deepEqual(column.tickets.map((t) => t.id), printed, column.status);
    }
    // And the test data makes that order matter: filed low first, urgent shows first.
    const queued = columns.find((c) => c.status === 'Queued').tickets.map((t) => t.name);
    assert.ok(queued.indexOf('An urgent fix filed after it') < queued.indexOf('A low-priority chore filed first'));
  } finally { await f.cleanup(); }
});

test('every stage on the list folds, Live starts folded and the rest open, and every row opens its ticket page (SP-196)', () => {
  const app = pageScript();
  const draw = /async function drawProject\(([^)]*)\) \{([\s\S]*?)\n\}/.exec(app)[2];
  // One block for every stage: a folding section whose summary is its heading. No stage is drawn unfoldable.
  // SP-405: a stage that starts open is drawn whole; one that starts folded is drawn as its heading only, its rows kept to be built when it opens.
  assert.match(draw, /if \(startsOpen\(c\)\) return `<details class="\$\{cls\}" data-stage="\$\{escapeHtml\(c\.status\)\}" open><summary>\$\{head\(c\)\}<\/summary>\$\{body\}<\/details>`;/);
  assert.match(draw, /folded\.set\(c\.status, body\);\s*return `<details class="\$\{cls\}" data-stage="\$\{escapeHtml\(c\.status\)\}"><summary>\$\{head\(c\)\}<\/summary><\/details>`;/);
  assert.match(draw, /const startsOpen = \(c\) => c\.status !== 'Live' \|\| show === 'completed';/, 'every stage but Live starts open, and Live too when Show is Completed (SP-804)');
  assert.doesNotMatch(draw, /<section class="\$\{cls\}"/, 'no stage is a plain section any more');
  assert.match(draw, /block\(c, 'group',/);
  assert.match(app, /<td class="name"><a href="\/t\/\$\{encodeURIComponent\(t\.id\)\}">/);
  // Only a stage's block may be drawn open: no other folding section starts open.
  assert.deepEqual(app.match(/<details[^>]*\bopen\b[^>]*>/g), ['<details class="${cls}" data-stage="${escapeHtml(c.status)}" open>']);
});

test('a stage heading reads its name, then the count right-aligned, then one arrow that shows open or folded (SP-196)', () => {
  const app = pageScript();
  const draw = /async function drawProject\(([^)]*)\) \{([\s\S]*?)\n\}/.exec(app)[2];
  // SP-429: in All Projects, Live's count is the server's count; it sends no Live tickets there.
  assert.match(draw, /const head = \(c\) => `<h2><span class="stage-name">\$\{escapeHtml\(c\.status\)\}<\/span><span class="count quiet">\$\{liveOnlyCounted\(c\) \? c\.count : c\.tickets\.length\}<\/span><\/h2><span class="fold" aria-hidden="true"><\/span>`;/,
    'name, then count, then the arrow, in that order');
  const css = readFileSync(WEB('app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = css.split('}').map((r) => r.split('{')).filter((r) => r.length === 2)
    .map(([sel, body]) => ({ sel: sel.split(',').map((x) => x.trim()), body }));
  const ruleFor = (sel, body) => rules.some((r) => r.sel.includes(sel) && body.test(r.body));
  for (const stage of ['.group']) {
    assert.ok(ruleFor(`${stage} > summary`, /display: flex;/) && ruleFor(`${stage} > summary`, /list-style: none;/), `${stage}: one row, no list marker`);
    assert.ok(ruleFor(`${stage} > summary::-webkit-details-marker`, /display: none;/), `${stage}: the browser's own arrow is hidden`);
    assert.ok(ruleFor(`${stage} > summary h2`, /flex: 1;/), `${stage}: the heading fills the row, so the arrow sits at its right`);
    assert.ok(ruleFor(`${stage} > summary .count`, /margin-left: auto;/), `${stage}: the count is right-aligned`);
    assert.ok(ruleFor(`${stage} > summary .fold::before`, /content: '▸';/), `${stage}: folded points right`);
    assert.ok(ruleFor(`${stage}[open] > summary .fold::before`, /content: '▾';/), `${stage}: open points down`);
    assert.ok(ruleFor(`${stage} > summary`, /cursor: pointer;/), `${stage}: the heading is clickable`);
  }
  // A stage's colour tints its whole heading bar, the arrow included, open or folded.
  assert.ok(ruleFor('.coloured > summary', /background: var\(--stage-tint\);/));
  assert.ok(ruleFor('.coloured > summary .fold', /color: var\(--stage-text\);/));
});

test('a stage folded or opened by hand stays that way through the page\'s own redraw, even if its colour changed (SP-196)', () => {
  const app = pageScript();
  const place = /function keepPlace\(\) \{[\s\S]*?\n\}/.exec(app)[0];
  assert.match(place, /const key = \(d\) => \(d\.dataset\.stage \? `stage\|\$\{d\.dataset\.stage\}` : d\.dataset\.project \? `project\|\$\{d\.dataset\.project\}` : d\.className\);/, 'a stage is known by its name, not its classes (and a Settings project box by its project, SP-289)');
  assert.match(place, /const open = new Map\(\[\.\.\.main\.querySelectorAll\('details'\)\]\.map\(\(d\) => \[key\(d\), d\.open\]\)\);/, 'every stage is a details, so every stage is kept');
  assert.match(place, /for \(const d of main\.querySelectorAll\('details'\)\) if \(open\.has\(key\(d\)\)\) \{ d\.open = open\.get\(key\(d\)\); if \(d\.open\) fillStage\(d\); \}/, 'a folded stage he had opened is built again before its sort goes back (SP-405)');
});

test('a folded stage builds no rows until it opens; opening it, or the redraw putting it back open, builds and wires them (SP-405)', () => {
  const app = pageScript();
  const draw = /async function drawProject\(([^)]*)\) \{([\s\S]*?)\n\}/.exec(app)[2];
  // Folded: the heading only. StarCaster's 914 Live rows were 118,931 elements nobody could see.
  const block = /const block = \(c, cls, body\) => \{([\s\S]*?)\n  \};/.exec(draw)?.[1];
  assert.ok(block, 'one block for every stage');
  assert.match(block, /if \(startsOpen\(c\)\) return [^\n]*\$\{body\}<\/details>`;/, 'an open stage carries its rows');
  const foldedReturn = /folded\.set\(c\.status, body\);\s*return (`[^\n]*`);/.exec(block)?.[1];
  assert.ok(foldedReturn, 'a folded stage keeps its rows aside');
  assert.doesNotMatch(foldedReturn, /body|tickets|<tr/, 'and draws none of them');
  // Opening builds them once, then wires them like the rest of the page, in that stage only.
  const fill = /const fill = \(\) => \{([\s\S]*?)\n    \};/.exec(draw)?.[1];
  assert.ok(fill, 'each folded stage has a builder');
  assert.match(fill, /if \(body === null\) return;\s*el\.insertAdjacentHTML\('beforeend', body\);\s*body = null;/, 'built once');
  assert.match(fill, /wireSortHeadings\(columns\.filter\(\(c\) => c\.status === el\.dataset\.stage\), el\);/);
  assert.match(fill, /wireRows\(el\);/);
  assert.match(fill, /wireDeletes\(el\);/);
  assert.match(draw, /el\.addEventListener\('toggle', \(\) => \{ if \(el\.open\) fill\(\); \}\);/, 'a click on its heading builds it');
  assert.match(draw, /fillers\.set\(el, fill\);/);
  assert.match(app, /\nfunction fillStage\(el\) \{\s*fillers\.get\(el\)\?\.\(\);\s*\}/);
  // The redraw builds an opened stage before it puts the sorts back, so Live keeps its sort.
  const place = /function keepPlace\(\) \{[\s\S]*?\n\}/.exec(app)[0];
  const restore = /restore\(\) \{([\s\S]*?)\n    \},/.exec(place)[1];
  assert.ok(restore.indexOf('fillStage(d)') > -1 && restore.indexOf('fillStage(d)') < restore.indexOf('sortableTables()'), 'built before the sorts are applied');
  // A save holds every control drawn when it starts, a Live one opened since included.
  const wire = /function wireListPickers\(board, said, again\) \{([\s\S]*?)\n\}/.exec(app)[1];
  assert.match(wire, /const held = controls\(\)\.filter/);
  assert.match(wire, /wire\(main\);\s*return wire;/);
});

test('no view draws the Board any more: the List draws every stage as rows, Live included, and nothing of the Board\'s cards or columns is left (SP-729)', () => {
  const app = pageScript();
  const draw = /async function drawProject\(([^)]*)\) \{([\s\S]*?)\n\}/.exec(app)[2];
  // SP-345: the columns as the class filters leave them; with none chosen, the board's own.
  // Drawn into another page (the Overview, SP-440), none apply: that page shows no filters.
  assert.match(draw, /const columns = filterByShow\(filterByClass\(board\.columns, into \? \{\} : pickedClass\), show\);/);
  assert.match(draw, /const working = columns\.filter\(\(c\) => c\.status !== 'Live'\);/);
  assert.match(draw, /<div class="list">\$\{columns\.map\(group\)\.join\(''\)\}<\/div>/, 'the List draws every stage');
  assert.doesNotMatch(app, /'board'|\bBoard</, 'no Board view, tab or link');
  assert.doesNotMatch(app, /class="(?:board|card|column)\b|block\(c, 'column'/, 'no card or column markup');
  assert.doesNotMatch(readFileSync(WEB('app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''), /\.(?:board|board-live|column|card)(?![\w-])/, 'and no style for one');
});

test('an old Board address opens the List of the same project, or of All Projects, and a browser that last used the Board opens the List (SP-729)', () => {
  const app = pageScript();
  // The router's own lines, run against each address: what the address bar ends at, and what is drawn.
  const lines = /(const retired = [\s\S]*?const project = [^\n]*\n)/.exec(app)[1];
  const open = (pathname) => new Function('location', 'history', `${lines}\nreturn { at: location.pathname, view: project?.[1] ?? null, slug: project?.[2] ?? null };`)(
    ...((location) => [location, { replaceState: (_state, _title, to) => { location.pathname = to; } }])({ pathname }));
  assert.deepEqual(open('/board'), { at: '/list', view: 'list', slug: null });
  assert.deepEqual(open('/board/alpha'), { at: '/list/alpha', view: 'list', slug: 'alpha' });
  assert.deepEqual(open('/list/alpha'), { at: '/list/alpha', view: 'list', slug: 'alpha' }, 'the other views are left alone');
  assert.deepEqual(open('/lanes'), { at: '/lanes', view: 'lanes', slug: null });
  assert.deepEqual(open('/boards'), { at: '/boards', view: null, slug: null });
  const saved = /function savedView\(\) \{[\s\S]*?\n\}/.exec(app)[0];
  const view = (kept) => new Function('localStorage', 'VIEW_KEY', `${saved}\nreturn savedView();`)({ getItem: () => kept }, 'tracker-view');
  assert.deepEqual(['board', 'list', 'lanes', 'console', null].map(view), ['list', 'list', 'lanes', 'list', 'list']);
});

test('a ticket\'s pull request on the list is the one the merge step would act on, and null without one', async () => {
  const f = await fixture();
  try {
    const tickets = (await f.call('GET', '/projects/alpha/board')).body.columns.flatMap((c) => c.tickets);
    for (const t of tickets) {
      const comments = f.store.listComments(t.id).map((c) => ({ id: c.id, comment_text: c.body, date: String(Date.parse(c.createdAt)), user: { id: c.author, kind: f.store.getActor(c.author)?.kind } }));
      assert.equal(t.pullRequest, mergeOnComment.findPullRequest(comments)?.url ?? null, t.id);
    }
    assert.equal(tickets.find((t) => t.id === 'AL-2').pullRequest, 'https://github.com/example/repo/pull/7');
    assert.ok(tickets.some((t) => t.pullRequest === null), 'the test data has a ticket with no PR');
  } finally { await f.cleanup(); }
});

test('the list\'s actions only go where the page already goes: the ticket and its pull request', () => {
  const app = pageScript();
  assert.match(app, /action\(at, 'Open Ticket', ICONS\.open\)/);
  assert.doesNotMatch(app, /'Reply', ICONS\.reply|#reply/, 'no Reply icon (SP-613)');
  // The PR icon shows only when there is one, and opens GitHub in its own tab.
  assert.match(app, /t\.pullRequest \? action\(t\.pullRequest, '[^']+', ICONS\.pullRequest, true\) : ''/);
  assert.match(app, /target="_blank" rel="noopener noreferrer"/);
  // The address is kept when the page moves to it.
  assert.match(app, /history\.pushState\(null, '', a\.pathname \+ a\.search \+ a\.hash\)/);
});

test('the List and the Lanes draw one object: the toggle keeps the project and only the view changes', () => {
  const app = pageScript();
  // One fetch serves both views, so they cannot disagree about what is where.
  assert.equal(app.match(/\/board`\)[;,]/g)?.length, 1);
  assert.match(app, /api\('GET', slug == null \? '\/all-projects\/board' : `\/projects\/\$\{encodeURIComponent\(slug\)\}\/board`\),/, 'one read: All Projects or the project, never both');
  assert.match(app, /tabs: viewSwitch\(board\.project, view\),/);
  const views = /function viewSwitch\(slug, current\) \{([\s\S]*?)\n\}/.exec(app)[1];
  assert.match(views, /const at = \(v\) => \(slug == null \? `\/\$\{v\}` : `\/\$\{v\}\/\$\{encodeURIComponent\(slug\)\}`\);/);
  assert.match(views, /const views = \[\['console', 'Console', '\/console'\], \['list', 'List', at\('list'\)\], \['lanes', 'Lanes', at\('lanes'\)\]\];/, 'the tabs read Console, List, Lanes');
});

// ── The Lanes view ───────────────────────────────────────────────────────────

const laneHead = (c) => `<h2>${c.status}<span class="count">${c.tickets.length}</span></h2>`;
const laneTicket = (id, project, extra = {}) => ({ id, name: `Ticket ${id} <b>`, project, tags: [], waiting: false, ...extra });
const laneProjects = [
  { slug: 'alpha', name: 'Alpha', prefix: 'AL', logo: 'https://alpha.example/logo.png' },
  { slug: 'beta', name: 'Beta <i>', prefix: 'BE', logo: null },
  { slug: 'gamma', name: 'Gamma', prefix: 'GA', logo: null },
];

test('Lanes draws one lane per project with a task in a working stage, in the picker\'s order, and none for a project without', () => {
  const columns = [
    { status: 'Queued', tickets: [laneTicket('BE-1', 'beta'), laneTicket('AL-1', 'alpha')] },
    { status: 'Building', tickets: [laneTicket('AL-2', 'alpha')] },
  ];
  const html = renderLanes(columns, laneProjects, laneHead);
  assert.deepEqual([...html.matchAll(/<div class="lane" data-project="([^"]+)"/g)].map((m) => m[1]), ['alpha', 'beta'], 'gamma has no task: no lane');
  assert.match(html, /Beta &lt;i&gt;/, 'project text is escaped');
  assert.equal(renderLanes(columns.map((c) => ({ ...c, tickets: [] })), laneProjects, laneHead).includes('class="lane"'), false);
});

test('a Lanes task is one icon tile in its project\'s lane under its stage, with no text but the popup', () => {
  const columns = [
    { status: 'Queued', tickets: [laneTicket('AL-1', 'alpha', { tags: ['Feature X'], waiting: true })] },
    { status: 'Building', tickets: [laneTicket('BE-1', 'beta')] },
  ];
  const html = renderLanes(columns, laneProjects, laneHead);
  assert.equal([...html.matchAll(/<a class="tile lane-tile/g)].length, 2, 'each task is drawn once');
  const alpha = /<div class="lane" data-project="alpha">([\s\S]*?)<\/div><\/div>(?=<div class="lane"|<\/div>$)/.exec(html)?.[0] ?? '';
  assert.match(alpha, /class="tile lane-tile feature feature-\d+ waiting" href="\/t\/AL-1"/, 'the ring and the feature colour, as on the Console');
  assert.match(alpha, /<img class="tile-logo" src="https:\/\/alpha.example\/logo.png"/, 'the project\'s logo');
  assert.match(html, /<span class="tile-prefix" aria-hidden="true">BE<\/span>/, 'prefix letters when there is no logo');
  const visible = html.replace(/<span class="tile-popup-text"[\s\S]*?<\/span><\/span>(?=<span class="tile-picture")/g, '').replace(/(aria-label|href)="[^"]*"/g, '');
  assert.doesNotMatch(visible, /AL-1|Ticket AL-1/, 'no id or title is drawn outside the popup and the spoken label');
  assert.match(html, /aria-label="AL-1: Ticket AL-1 &lt;b&gt;\. Queued; feature Feature X; waiting on you\."/, 'the spoken label, escaped');
  assert.match(html, /<strong class="pop-title">AL-1: Ticket AL-1 &lt;b&gt;<\/strong>/, 'the Console\'s popup text rides in the tile');
});

test('Lanes: every heading count equals its column\'s tiles, and every cell has a +N slot', () => {
  const columns = [{ status: 'Queued', tickets: [laneTicket('AL-1', 'alpha'), laneTicket('BE-1', 'beta'), laneTicket('AL-2', 'alpha')] }];
  const html = renderLanes(columns, laneProjects, laneHead);
  assert.match(html, /Queued<span class="count">3<\/span>/);
  assert.equal([...html.matchAll(/<a class="tile lane-tile/g)].length, 3);
  assert.equal([...html.matchAll(/<span class="lane-more" hidden><\/span>/g)].length, 2, 'one +N slot per cell, hidden until needed');
});

test('laneFit: one tile is the largest size; thirty are smaller and all fit; past the smallest size the rest become +N', () => {
  const [biggest] = LANE_TILE_SIZES;
  const smallest = LANE_TILE_SIZES[LANE_TILE_SIZES.length - 1];
  assert.deepEqual(laneFit(1, 120, 90, 2), { size: biggest, shown: 1 });
  const thirty = laneFit(30, 120, 90, 2);
  assert.ok(thirty.size < biggest && thirty.shown === 30);
  const fits = (r, w, h, gap) => Math.floor((w + gap) / (r.size + gap)) * Math.floor((h + gap) / (r.size + gap)) >= r.shown;
  assert.ok(fits(thirty, 120, 90, 2), 'the 30 fit inside the cell');
  const many = laneFit(500, 120, 90, 2);
  assert.equal(many.size, smallest);
  assert.ok(many.shown < 500 && many.shown > 0 && fits({ size: smallest, shown: many.shown + 1 }, 120, 90, 2), 'the shown tiles and the +N fit');
  assert.deepEqual(laneFit(3, 0, 0, 2), { size: smallest, shown: 0 }, 'a cell with no room shows none, only its count');
});

test('Lanes is a Tasks view: routed, remembered, drawn by drawProject, with no inline style written', () => {
  const app = pageScript();
  assert.match(app, /\^\\\/\(list\|lanes\)\(\?:\\\/\(\[\^\/\]\+\)\)\?\$/, 'the route pattern names lanes');
  assert.match(app, /localStorage\.getItem\(VIEW_KEY\) === 'lanes' \? 'lanes' : 'list'/, 'Lanes is remembered as the last Tasks view');
  assert.match(app, /view === 'lanes'\s*\? `\$\{renderHangupStale\(board\.hangupsCheckedAt\)\}\$\{renderLanes\(laneColumns, projects, laneHead\)\}`/, 'drawProject draws the lanes');
  assert.doesNotMatch(readFileSync(WEB('render-tasks.mjs'), 'utf8').split('export const LANE_TILE_SIZES')[1], /style="/, 'no inline style="" in the lanes markup');
});

test('each ticket on the board carries its assignee\'s name and its last change, for the list', async () => {
  const f = await fixture();
  try {
    const { columns } = (await f.call('GET', '/projects/alpha/board')).body;
    const tickets = columns.flatMap((c) => c.tickets);
    for (const t of tickets) {
      const stored = f.store.getTicket(t.id);
      assert.equal(t.updatedAt, stored.updatedAt, t.id);
      assert.equal(t.assignee, stored.assignee == null ? null : f.store.getActor(stored.assignee).name, t.id);
    }
    assert.ok(tickets.some((t) => t.assignee === 'Dane'), 'the test data assigns a ticket to Dane');
    assert.ok(tickets.some((t) => t.assignee === null), 'and leaves one unassigned');
  } finally { await f.cleanup(); }
});

// ── Stage colours on the Tasks page ──────────────────────────────────────────

test('a stage with a colour gets that border, a light tint behind its heading, and heading text in the colour', () => {
  const look = stageLook('#CC0000');
  assert.equal(look.border, '#cc0000');
  assert.equal(look.text, '#cc0000', 'a colour that reads on its own tint is used as it is');
  assert.notEqual(look.tint, look.text, 'the bar is never the same solid colour as the text');
  assert.ok(contrast(look.tint, '#000000') > 15, 'the tint is light: dark text reads on it');
});

test('the heading text reads on its bar for any colour picked, darkening only one too pale to read', () => {
  for (let r = 0; r < 256; r += 51) for (let g = 0; g < 256; g += 51) for (let b = 0; b < 256; b += 51) {
    const colour = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    const look = stageLook(colour);
    assert.ok(contrast(look.text, look.tint) >= 3, colour);
    assert.notEqual(look.text, look.tint, colour);
  }
  const yellow = stageLook('#ffff00');
  assert.notEqual(yellow.text, '#ffff00', 'yellow on pale yellow would not read');
  assert.equal(yellow.border, '#ffff00', 'the border keeps the colour as picked');
});

test('a stage with no colour, or a bad saved value, draws as it always did', () => {
  for (const bad of [null, undefined, '', 'red', '#abc', '#zzzzzz', '#2b9cf2;background:url(x)', '"><script>', 42, {}]) {
    assert.equal(stageLook(bad), null, String(bad));
  }
  assert.deepEqual(stageLooks({ stages: [
    { status: 'Queued', colour: '#2b9cf2' },
    { status: 'Building', colour: null },
    { status: 'Live', colour: 'javascript:alert(1)' },
  ] }), { Queued: stageLook('#2b9cf2') });
  for (const answer of [null, undefined, {}, { stages: 'x' }]) assert.deepEqual(stageLooks(answer), {});
});

test('the Tasks page reads the stage colours with the board, puts them on as properties, and still draws when they cannot be read', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawProject'), app.indexOf('async function copyText'));
  assert.match(draw, /api\('GET', '\/stage-colours'\)\.then\(stageLooks, \(err\) => \{ keepHeld\(err\); return \{\}; \}\)/, 'an unreadable answer is no colours, not a broken page; a question opening is not swallowed');
  assert.match(draw, /data-stage="\$\{escapeHtml\(c\.status\)\}"/);
  assert.match(draw, /el\.style\.setProperty\('--stage-border', look\.border\);/);
  assert.doesNotMatch(draw, /'Queued'|'Requested'|'Building'/, 'the stages come from the board, never typed out');
  const css = readFileSync(WEB('app.css'), 'utf8');
  for (const prop of ['--stage-border', '--stage-tint', '--stage-text']) assert.match(css, new RegExp(`var\\(${prop}\\)`), prop);
});

// ── Changing a ticket's priority from the List view (SP-208) ───────────────

test('a List row\'s priority is a dropdown of Urgent, High, Normal, Low with the ticket\'s own selected; "None" only while it has none', () => {
  const set = renderListPriority({ id: 'SP-12', priority: 'normal' });
  assert.match(set, /^<select class="list-priority" data-priority-of="SP-12" aria-label="Priority of SP-12">/);
  const options = [...set.matchAll(/<option value="([^"]*)"( selected)?>([^<]*)<\/option>/g)].map((m) => [m[1], m[3], Boolean(m[2])]);
  assert.deepEqual(options, [['urgent', 'Urgent', false], ['high', 'High', false], ['normal', 'Normal', true], ['low', 'Low', false]]);
  assert.doesNotMatch(set, /class="note"/, 'no note beside it: Saving…, Saved and a refusal go to the message strip');
  const none = renderListPriority({ id: 'SP-13', priority: null });
  assert.match(none, /<select[^>]*><option value="" selected>None<\/option><option value="urgent">Urgent<\/option>/);
  assert.equal((none.match(/selected/g) || []).length, 1);
  assert.deepEqual(PRIORITY_ORDER, [...PRIORITIES], 'the same choices the Change panel offers');
  assert.match(renderListPriority({ id: '<b>', priority: 'low' }), /data-priority-of="&lt;b&gt;"/);
});

test('the List view draws the priority dropdown in every row', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawProject('), app.indexOf('async function copyText'));
  assert.match(draw, /<td class="priority">\$\{renderListPriority\(t\)\}<\/td>/);
  assert.match(draw, /wireListPickers\(board, said, again\);/);
});

test('picking a priority or assignee sends only that field with the board\'s version, holds every dropdown, and says Saved, moved or the server\'s words', () => {
  const app = pageScript();
  const wire = /function wireListPickers\(board, said, again\) \{([\s\S]*?)\n\}/.exec(app)?.[1];
  assert.ok(wire, 'the dropdowns are wired');
  assert.match(app, /priority: \{ value: \(select\) => select\.value, before: \(t\) => t\.priority \?\? '' \}/, 'priority goes as picked');
  assert.match(app, /assignee: \{ value: \(select\) => \(select\.value \? Number\(select\.value\) : null\), before: \(t\) => String\(t\.assigneeId \?\? ''\) \}/, 'assignee goes as an id, or null for Nobody, as the Change panel sends it');
  assert.match(wire, /api\('PATCH', `\/tickets\/\$\{encodeURIComponent\(id\)\}`, \{ \[field\]: value, ifVersion: t\.version \}\)/);
  assert.match(wire, /save\(t\.id, field, picker\.value\(select\), \(\) => \{ select\.value = before; \}\);/, 'a dropdown sends its value and puts the old one back on a refusal');
  assert.match(wire, /const selectsIn = \(root\) => \[\.\.\.root\.querySelectorAll\(fields\.map/, 'one save at a time across both kinds of dropdown');
  assert.match(wire, /const controls = \(\) => \[\.\.\.selectsIn\(main\), \.\.\.main\.querySelectorAll\('select\[data-tags-of\], button\[data-untag-of\], input\[data-new-tag-of\], select\[data-topics-of\], button\[data-untopic-of\], \[data-bulk\]'\)\];/, 'the tag and topic controls are held with the dropdowns');
  assert.match(wire, /const held = controls\(\)\.filter/);
  assert.match(wire, /for \(const c of held\) c\.disabled = true;\s*const progress = `Saving \$\{calls\(field, id\)\}…`;\s*showMessage\(\{ kind: 'info', text: progress \}, \{ inPlace: true \}\);/);
  assert.match(wire, /after = \{ id, field, text: 'Saved' \};/);
  assert.match(wire, /err instanceof Refused && err\.status === 409\) \{\s*after = \{ id, field, text: MOVED_MESSAGE, error: true \};/, 'a 409 redraws as stored, with the moved message');
  assert.match(wire, /showMessage\(\{ kind: 'error', text: `Not saved: \$\{calls\(field, id\)\}: \$\{err\.message\}` \}, \{ inPlace: true \}\);\s*undo\(\);\s*for \(const c of held\) c\.disabled = false;/, 'any other refusal puts the old value back');
  assert.match(wire, /await drawAgain\(\(\) => again\(\{ said: after \}\)\);\s*\/\/[^\n]*\n\s*if \(messageIs\(progress\)\) showResult\(after\);/, 'a page that drew without the result still gets it from save(), so "Saving…" never stays');
  // `again` is the Tasks page itself, unless the list was drawn into another page (SP-440).
  assert.match(app, /const again = redraw \?\? \(\(opts\) => drawProject\(slug, view, opts\)\);/);
});

test('a priority picked through the page\'s save shows on the board and on the ticket; an old version is refused and changes nothing', async () => {
  const f = await fixture();
  try {
    const rows = () => f.call('GET', '/projects/alpha/board').then((r) => r.body.columns.flatMap((c) => c.tickets));
    const t = (await rows()).find((r) => r.priority !== 'high');
    assert.ok(t, 'the test data has a ticket that is not High');
    const saved = await f.call('PATCH', `/tickets/${t.id}`, { body: { priority: 'high', ifVersion: t.version } });
    assert.equal(saved.status, 200);
    const after = (await rows()).find((r) => r.id === t.id);
    assert.equal(after.priority, 'high');
    assert.ok(after.version > t.version, 'the redrawn row carries the new version');
    assert.equal(f.store.getTicket(t.id).priority, 'high', 'the ticket page reads the same priority');
    const stale = await f.call('PATCH', `/tickets/${t.id}`, { body: { priority: 'low', ifVersion: t.version } });
    assert.equal(stale.status, 409);
    assert.equal(f.store.getTicket(t.id).priority, 'high');
  } finally { await f.cleanup(); }
});

// ── Changing a ticket's assignee from the List view (SP-244) ───────────────

const optionsOf = (html) => [...html.matchAll(/<option value="([^"]*)"( selected)?>([^<]*)<\/option>/g)].map((m) => [m[1], m[3], Boolean(m[2])]);

test('a List row\'s Assigned To is a dropdown with the Change panel\'s choices: the operator, the current assignee "(now)" when someone else, and Nobody', () => {
  const operator = { id: 1, name: 'Dane' };
  const nobody = renderListAssignee({ id: 'SP-12', assignee: null, assigneeId: null }, operator);
  assert.match(nobody, /^<select class="list-assignee" data-assignee-of="SP-12" aria-label="Assignee of SP-12">/);
  assert.deepEqual(optionsOf(nobody), [['1', 'Dane', false], ['', 'Nobody', true]]);
  assert.doesNotMatch(nobody, /class="note"/, 'no note beside it: Saving…, Saved and a refusal go to the message strip');
  assert.deepEqual(optionsOf(renderListAssignee({ id: 'SP-12', assignee: 'Dane', assigneeId: 1 }, operator)), [['1', 'Dane', true], ['', 'Nobody', false]]);
  assert.deepEqual(optionsOf(renderListAssignee({ id: 'SP-12', assignee: 'Tess', assigneeId: 7 }, operator)), [['1', 'Dane', false], ['7', 'Tess (now)', true], ['', 'Nobody', false]]);
  assert.deepEqual(optionsOf(renderListAssignee({ id: 'SP-12', assignee: null, assigneeId: null }, null)), [['', 'Nobody', true]], 'a project with no operator offers only Nobody');
  assert.match(renderListAssignee({ id: '<b>', assignee: null, assigneeId: null }, operator), /data-assignee-of="&lt;b&gt;"/);
  // The same choices, in the same order, as the ticket page's Change panel.
  for (const [assignee, assigneeId] of [[null, null], ['Dane', 1], ['Tess', 7]]) {
    const panel = renderEditPanel({ name: 'x', status: 'queued', operator, assignee: assigneeId == null ? null : { id: assigneeId, name: assignee } });
    const who = /<select id="edit-assignee"[^>]*>([\s\S]*?)<\/select>/.exec(panel)[1];
    assert.deepEqual(optionsOf(renderListAssignee({ id: 'SP-1', assignee, assigneeId }, operator)), optionsOf(who), String(assignee));
  }
});

test('the List view draws the assignee dropdown in every row', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawProject('), app.indexOf('async function copyText'));
  assert.match(draw, /<td class="assignee">\$\{renderListAssignee\(t, choicesOf\(t\)\.operator\)\}<\/td>/);
});

test('an assignee picked through the page\'s save shows on the board and on the ticket; Nobody undoes it; an old version is refused and changes nothing', async () => {
  const f = await fixture();
  try {
    const board = () => f.call('GET', '/projects/alpha/board').then((r) => r.body);
    const first = await board();
    assert.ok(first.operator, 'the board names the operator');
    const t = first.columns.flatMap((c) => c.tickets).find((r) => r.assigneeId == null);
    assert.ok(t, 'the test data has an unassigned ticket');
    assert.equal(t.assignee, null);
    const saved = await f.call('PATCH', `/tickets/${t.id}`, { body: { assignee: first.operator.id, ifVersion: t.version } });
    assert.equal(saved.status, 200);
    const after = (await board()).columns.flatMap((c) => c.tickets).find((r) => r.id === t.id);
    assert.deepEqual([after.assigneeId, after.assignee], [first.operator.id, first.operator.name]);
    assert.equal((await f.call('GET', `/tickets/${t.id}/thread`)).body.assignee.id, first.operator.id, 'the ticket page reads the same assignee');
    const stale = await f.call('PATCH', `/tickets/${t.id}`, { body: { assignee: null, ifVersion: t.version } });
    assert.equal(stale.status, 409);
    assert.equal(f.store.getTicket(t.id).assignee, first.operator.id, 'nothing overwritten');
    const undone = await f.call('PATCH', `/tickets/${t.id}`, { body: { assignee: null, ifVersion: after.version } });
    assert.equal(undone.status, 200);
    assert.equal(f.store.getTicket(t.id).assignee, null);
  } finally { await f.cleanup(); }
});

// ── Changing a ticket's tags from the List view (SP-246) ───────────────────

test('the project\'s tags are every tag on its board once, alphabetical, skipping anything unreadable', () => {
  const board = { columns: [
    { status: 'Queued', tickets: [{ tags: ['tracker', 'Beta'] }, { tags: ['alpha', 'tracker'] }] },
    { status: 'Live', tickets: [{ tags: ['zeta', 7, ''] }, { tags: null }, {}] },
  ] };
  assert.deepEqual(projectTags(board), ['alpha', 'Beta', 'tracker', 'zeta']);
  for (const bad of [null, undefined, {}, { columns: 'x' }, { columns: [null] }]) assert.deepEqual(projectTags(bad), []);
});

test('a List row\'s tags are chips with a × each, then Add Tag offering the project\'s other tags and New Tag… last, a hidden box and no note', () => {
  const html = renderListTags({ id: 'SP-12', tags: ['tracker', 'b"ad'] }, ['alpha', 'b"ad', 'tracker', 'zeta']);
  const chips = [...html.matchAll(/<span class="tag">([^<]*)<button type="button" class="remove-tag" data-untag-of="SP-12" data-tag="([^"]*)"[^>]*aria-label="Remove tag [^"]* from SP-12">×<\/button><\/span>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(chips, [['tracker', 'tracker'], ['b&quot;ad', 'b&quot;ad']]);
  const select = /<select class="list-tags" data-tags-of="SP-12" aria-label="Add a tag to SP-12">([\s\S]*?)<\/select>/.exec(html)?.[1];
  assert.ok(select, 'an Add Tag dropdown');
  const options = [...select.matchAll(/<option value="([^"]*)"( selected)?( data-new-tag)?>([^<]*)<\/option>/g)].map((m) => [m[1], m[4], Boolean(m[2]), Boolean(m[3])]);
  assert.deepEqual(options, [['', 'Add Tag', true, false], ['alpha', 'alpha', false, false], ['zeta', 'zeta', false, false], ['', 'New Tag…', false, true]], 'never a tag the ticket has; New Tag… last');
  assert.match(html, /<input type="text" class="new-tag" data-new-tag-of="SP-12" aria-label="New tag for SP-12: type it and press Enter" placeholder="docs" hidden>/);
  assert.doesNotMatch(html, /class="note"/, 'no note beside the tags: the message strip says what happened');
  const none = renderListTags({ id: 'SP-13', tags: [] }, []);
  assert.doesNotMatch(none, /class="tag"/);
  assert.match(none, /<option value="" selected>Add Tag<\/option><option value="" data-new-tag>New Tag…<\/option>/);
  assert.match(renderListTags({ id: '<b>', tags: ['x'] }, []), /data-tags-of="&lt;b&gt;"[\s\S]*data-new-tag-of="&lt;b&gt;"/);
});

test('the List view draws the tag controls in every row from the project\'s tags', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawProject('), app.indexOf('async function copyText'));
  assert.match(draw, /const known = projectTags\(board\);/);
  assert.match(draw, /<td class="tags">\$\{renderListTags\(t, choicesOf\(t\)\.tags\)\}<\/td>/);
  assert.match(app, /wireListTags\(root, tickets, save\);/);
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.group td\.tags input\.new-tag\[hidden\] \{ display: none; \}/, 'the box stays hidden until New Tag… opens it');
});

test('a tag picked, typed or removed sends the whole new list through the shared save; a blank entry or a tag already there sends nothing', () => {
  const app = pageScript();
  const wire = /function wireListTags\(root, tickets, save\) \{([\s\S]*?)\n\}/.exec(app)?.[1];
  assert.ok(wire, 'the tag controls are wired');
  assert.match(wire, /save\(t\.id, 'tags', \[\.\.\.t\.tags, tag\], undo\);/, 'adding sends the old tags plus the new one');
  assert.match(wire, /if \(t\.tags\.includes\(tag\)\) \{[\s\S]*?is already a tag\.` \}, \{ inPlace: true \}\);\s*undo\(\);\s*return;/, 'a tag already there is said, not sent');
  assert.match(wire, /if \(select\.selectedOptions\[0\]\?\.hasAttribute\('data-new-tag'\)\) \{\s*reset\(\);\s*const box = boxOf\(t\.id\);\s*box\.hidden = false;\s*box\.focus\(\);/, 'New Tag… opens the box');
  assert.match(wire, /const tag = box\.value\.trim\(\);\s*if \(!tag\) return close\(\);/, 'a blank entry adds nothing');
  assert.match(wire, /if \(e\.key === 'Escape'\) \{\s*e\.preventDefault\(\);\s*close\(\);/, 'Escape cancels');
  assert.match(wire, /save\(t\.id, 'tags', t\.tags\.filter\(\(tag\) => tag !== button\.dataset\.tag\), \(\) => \{\}\);/, '× sends the tags without that one');
});

test('tags changed through the page\'s save show on the board and on the ticket; removing one works the same; an old version is refused and changes nothing', async () => {
  const f = await fixture();
  try {
    const rows = () => f.call('GET', '/projects/alpha/board').then((r) => r.body.columns.flatMap((c) => c.tickets));
    const t = (await rows())[0];
    assert.ok(t, 'the test data has a ticket');
    const added = await f.call('PATCH', `/tickets/${t.id}`, { body: { tags: [...t.tags, 'urgent-fix'], ifVersion: t.version } });
    assert.equal(added.status, 200);
    const after = (await rows()).find((r) => r.id === t.id);
    assert.deepEqual(after.tags, [...t.tags, 'urgent-fix']);
    assert.deepEqual(f.store.getTicket(t.id).tags, [...t.tags, 'urgent-fix'], 'the ticket page reads the same tags');
    assert.ok(projectTags({ columns: [{ tickets: await rows() }] }).includes('urgent-fix'), 'and every row\'s Add Tag now offers it');
    const stale = await f.call('PATCH', `/tickets/${t.id}`, { body: { tags: [], ifVersion: t.version } });
    assert.equal(stale.status, 409);
    assert.deepEqual(f.store.getTicket(t.id).tags, [...t.tags, 'urgent-fix'], 'nothing overwritten');
    const removed = await f.call('PATCH', `/tickets/${t.id}`, { body: { tags: after.tags.filter((x) => x !== 'urgent-fix'), ifVersion: after.version } });
    assert.equal(removed.status, 200);
    assert.deepEqual(f.store.getTicket(t.id).tags, t.tags);
  } finally { await f.cleanup(); }
});

// ── Changing a ticket's topics from the List view (SP-247) ─────────────────

test('a List row\'s topics are chips with a × each (a quiet dash when none), then Add Topic offering the project\'s other topics, and no note', () => {
  const known = [{ id: 3, name: 'Billing' }, { id: 1, name: 'Lo"gin' }, { id: 2, name: 'Search' }];
  const html = renderListTopics({ id: 'SP-12', topics: [{ id: 1, name: 'Lo"gin' }] }, known);
  const chips = [...html.matchAll(/<span class="tag topic">([^<]*)<button type="button" class="remove-tag" data-untopic-of="SP-12" data-topic="(\d+)"[^>]*aria-label="Remove topic [^"]* from SP-12">×<\/button><\/span>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(chips, [['Lo&quot;gin', '1']]);
  assert.doesNotMatch(html, /class="quiet">–/, 'no dash beside a chip');
  const select = /<select class="list-topics" data-topics-of="SP-12" aria-label="Add a topic to SP-12">([\s\S]*?)<\/select>/.exec(html)?.[1];
  assert.ok(select, 'an Add Topic dropdown');
  const options = [...select.matchAll(/<option value="([^"]*)"( selected)?>([^<]*)<\/option>/g)].map((m) => [m[1], m[3], Boolean(m[2])]);
  assert.deepEqual(options, [['', 'Add Topic', true], ['3', 'Billing', false], ['2', 'Search', false]], 'never a topic the ticket has');
  assert.doesNotMatch(html, /class="note"/, 'no note beside the topics: the message strip says what happened');

  const none = renderListTopics({ id: 'SP-13', topics: [] }, known);
  assert.match(none, /^<span class="quiet">–<\/span><select/, 'a ticket with none shows a quiet dash and the dropdown');
  const empty = renderListTopics({ id: 'SP-14' }, []);
  assert.match(empty, /<option value="" selected>Add Topic<\/option><option value="" disabled>No topics yet: make one on the Topics page<\/option>/);
  assert.match(renderListTopics({ id: '<b>', topics: [] }, []), /data-topics-of="&lt;b&gt;"/);
});

test('the List view draws a Topics cell after Tags from the board\'s topics; picking or × sends the whole new id list through the shared save', () => {
  const app = pageScript();
  const row = /const row = \(status\) => \(t\) => `[\s\S]*?<\/tr>`;/.exec(app)[0];
  assert.match(row, /<td class="tags">[^\n]*<\/td>\s*<td class="topics">\$\{renderListTopics\(t, choicesOf\(t\)\.topics\)\}<\/td>/);
  assert.match(app, /wireListTopics\(root, tickets, save\);/);
  assert.match(app, /select\[data-topics-of\], button\[data-untopic-of\], \[data-bulk\]'\)\]/, 'held while a save is in flight');
  const wire = /function wireListTopics\(root, tickets, save\) \{([\s\S]*?)\n\}/.exec(app)?.[1];
  assert.ok(wire, 'the topic controls are wired');
  assert.match(wire, /save\(t\.id, 'topics', \[\.\.\.idsOf\(t\), topic\], \(\) => \{ select\.value = ''; \}\);/);
  assert.match(wire, /save\(t\.id, 'topics', idsOf\(t\)\.filter\(\(id\) => id !== topic\), \(\) => \{\}\);/);
});

test('sorting by Topics goes by each ticket\'s first topic, tickets with none last', () => {
  const tickets = [{ id: 'A', topics: [] }, { id: 'B', topics: [{ id: 1, name: 'zeta' }] }, { id: 'C', topics: [{ id: 2, name: 'Alpha' }] }];
  assert.deepEqual(sortTickets(tickets, { column: 'topics', direction: 'ascending' }).map((t) => t.id), ['C', 'B', 'A']);
});

test('topics added through the page\'s save show on the board after a reload; one topic sits on two tickets; × removes it; a moved ticket is refused', async () => {
  const f = await fixture();
  try {
    const login = f.store.addTopic({ project: 'alpha', name: 'Login', actor: f.operator.id });
    const rows = () => f.call('GET', '/projects/alpha/board').then((r) => r.body.columns.flatMap((c) => c.tickets));
    const [one, two] = await rows();
    assert.ok(one && two, 'the test data has two tickets');
    assert.deepEqual((await f.call('GET', '/projects/alpha/board')).body.topics, [{ id: login.id, name: 'Login' }]);
    assert.equal((await f.call('PATCH', `/tickets/${one.id}`, { body: { topics: [login.id], ifVersion: one.version } })).status, 200);
    assert.equal((await f.call('PATCH', `/tickets/${two.id}`, { body: { topics: [login.id], ifVersion: two.version } })).status, 200);
    let now = await rows();
    for (const id of [one.id, two.id]) assert.deepEqual(now.find((r) => r.id === id).topics, [{ id: login.id, name: 'Login' }], id);
    const stale = await f.call('PATCH', `/tickets/${one.id}`, { body: { topics: [], ifVersion: one.version } });
    assert.equal(stale.status, 409);
    const after = now.find((r) => r.id === one.id);
    assert.equal((await f.call('PATCH', `/tickets/${one.id}`, { body: { topics: [], ifVersion: after.version } })).status, 200);
    now = await rows();
    assert.deepEqual(now.find((r) => r.id === one.id).topics, []);
    assert.deepEqual(now.find((r) => r.id === two.id).topics, [{ id: login.id, name: 'Login' }]);
  } finally { await f.cleanup(); }
});

test('the list draws the bin on exactly the board\'s Requested and Queued rows, and the page\'s delete call removes one', async () => {
  const f = await fixture();
  try {
    const { columns } = (await f.call('GET', '/projects/alpha/board')).body;
    const deletable = columns.filter((c) => canDelete(c.status)).flatMap((c) => c.tickets);
    assert.ok(deletable.length >= 1, 'the test data has an unstarted ticket');
    assert.ok(columns.some((c) => !canDelete(c.status) && c.tickets.length), 'and a started one');
    const target = deletable[0];
    const r = await f.call('DELETE', `/tickets/${target.id}`);
    assert.equal(r.status, 200);
    const after = (await f.call('GET', '/projects/alpha/board')).body.columns.flatMap((c) => c.tickets);
    assert.ok(!after.some((t) => t.id === target.id), 'redrawn from the server, the row is gone');
    // A started ticket is refused, and stays.
    const started = columns.find((c) => c.status === 'Building').tickets[0];
    const refused = await f.call('DELETE', `/tickets/${started.id}`);
    assert.equal(refused.status, 409);
    assert.ok(f.store.getTicket(started.id));
  } finally { await f.cleanup(); }
  const app = pageScript();
  assert.match(app, /canDelete\(status\) \? actionButton\('Delete Ticket', ICONS\.delete, \{ delete: t\.id \}\) : ''/);
  assert.match(app, /c\.tickets\.map\(row\(c\.status\)\)/);
});

test('the Tasks toolbar picks a project from a dropdown, "Project: ", the one in view selected', () => {
  const projects = [{ slug: 'alpha', name: 'Alpha' }, { slug: 'beta', name: 'Beta' }];
  assert.equal(renderProjectPicker(projects, 'beta'),
    '<label class="project-picker">Project: <select name="project">'
    + '<option value="alpha">Alpha</option><option value="beta" selected>Beta</option></select></label>');
  // One project: still shown, selected.
  assert.equal(renderProjectPicker([projects[0]], 'alpha'),
    '<label class="project-picker">Project: <select name="project"><option value="alpha" selected>Alpha</option></select></label>');
  // Names and slugs are typed by people: escaped.
  const odd = renderProjectPicker([{ slug: 'a"b', name: 'R&D <b>' }], 'a"b');
  assert.doesNotMatch(odd, /<b>|a"b/);
  assert.match(odd, /<option value="a&quot;b" selected>R&amp;D &lt;b&gt;<\/option>/);
  // The board and list draw it from GET /projects, in place of the old link, and a pick opens that project in the same view.
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawProject'), app.indexOf('async function copyText'));
  assert.match(draw, /api\('GET', '\/projects'\),\n  \]\);/);
  assert.match(draw, /tabs: viewSwitch\(board\.project, view\),\s*projects,\s*project: board\.project,\s*projectName: board\.projectName,\s*filters: renderFilterBar\(\{\s*project: renderProjectPicker\(projects, board\.project, \{ all: true \}\),\s*pickers: \[renderTopicPicker\(board\.topics \?\? \[\], heldTopic\(\)\), renderShowFilter\(show, \{ completedOffered \}\), renderClassFilters\(board\.classes, pickedClass\), \.\.\.\(ticks \? \[renderBulkFields\(\)\] : \[\]\)\],\s*search: searchForm\(''\),\s*lead: ticks \? renderCheckAll\(\) : '',\s*after: ticks \? renderBulkButtons\(\) : '',\s*\}\),/, 'the one filter bar: Project, Topic and the class filters, search (SP-362, SP-403, SP-650)');
  assert.doesNotMatch(app, /Change project/);
  assert.match(draw, /querySelector\('\.project-picker select'\)\.addEventListener\('change', \(e\) => \{\s*history\.pushState\(null, '', at\(view, e\.target\.value\)\);\s*route\(\);/);
  assert.match(readFileSync(WEB('app.css'), 'utf8'), /\.project-picker, \.topic-picker, \.type-picker, \.class-filters label(, form\.search label)? \{[^}]*display: flex;/);
});

test('search bolds every occurrence of the term, any case, after escaping the ticket\'s own text', () => {
  assert.equal(boldMatches('Widget and widget and WIDGET', 'widget'), '<b>Widget</b> and <b>widget</b> and <b>WIDGET</b>');
  assert.equal(boldMatches('a <b>bold</b> claim', 'bold'), 'a &lt;b&gt;<b>bold</b>&lt;/b&gt; claim');
  assert.equal(boldMatches('<script>alert(1)</script>', 'alert'), '&lt;script&gt;<b>alert</b>(1)&lt;/script&gt;');
  // A term that spells part of an escape never breaks one; one that is markup is matched as text.
  assert.equal(boldMatches('Tom & Jerry', 'amp'), 'Tom &amp; Jerry');
  assert.equal(boldMatches('a <b> tag', '<b>'), 'a <b>&lt;b&gt;</b> tag');
  assert.equal(boldMatches('cost (1+1)?', '(1+1)?'), 'cost <b>(1+1)?</b>');
  assert.equal(boldMatches('nothing here', ''), 'nothing here');
  assert.equal(searchPattern('  '), null);
  assert.ok(searchPattern('Sign-In').test('the sign-in page'));
});

test('the search results show each ticket\'s id, a link to its page, its project and status, and the excerpt\'s place', () => {
  const html = renderSearchResults({
    query: 'widget',
    results: [
      { id: 'AL-1', name: '<script>Widget</script> <b>x</b>', projectName: 'Alpha & Co', status: 'In review', place: null, excerpt: null },
      { id: 'BE-2', name: 'Other', projectName: 'Beta', status: 'Live', place: 'description', excerpt: '…the widget <img src=x> breaks…' },
    ],
  });
  assert.match(html, /<a href="\/t\/AL-1">&lt;script&gt;<b>Widget<\/b>&lt;\/script&gt; &lt;b&gt;x&lt;\/b&gt;<\/a>/);
  assert.match(html, /<a class="result-id" href="\/t\/AL-1">AL-1<\/a>/);
  assert.match(html, /<a class="result-id" href="\/t\/BE-2">BE-2<\/a>/);
  assert.match(renderSearchResults({ query: 'x', results: [{ id: 'A<1>', name: 'n', projectName: 'p', status: 's', place: null, excerpt: null }] }), /<a class="result-id" href="\/t\/A%3C1%3E">A&lt;1&gt;<\/a>/);
  assert.ok(!/<script>|<img/.test(html), 'no ticket text reaches the page as markup');
  assert.match(html, /Alpha &amp; Co · In review/);
  assert.match(html, /Beta · Live/);
  assert.match(html, /…the <b>widget<\/b> &lt;img src=x&gt; breaks… <span class="quiet">in the description<\/span>/);
  assert.ok(html.indexOf('AL-1') < html.indexOf('BE-2'), 'drawn in the server\'s order');
  assert.match(renderSearchResults({ query: 'zzqqxx', results: [] }), /<p class="quiet search-note">No tickets match zzqqxx<\/p>/);
  assert.match(renderSearchResults({ query: '  ', results: [] }), /<p class="quiet search-note">Type a word to search every task\.<\/p>/);
  assert.match(renderSearchResults({ query: '<i>', results: [] }), /No tickets match &lt;i&gt;/);
});

test('the search finds the demo\'s tickets in every project and names its statuses from the contract', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-search-'));
  const store = openStore(join(dir, 'tracker.db'), { now: tickingClock() });
  try {
    seedDemo(store, { operatorName: 'Dane', clock: tickingClock() });
    const all = store.listProjects().flatMap((p) => store.listTickets(p.slug));
    const word = all[0].name.split(/\s+/).find((w) => w.length > 3);
    const { results } = searchTickets(store, word);
    assert.ok(results.length >= 1);
    for (const r of results) {
      assert.ok(Object.values(loopStatuses.DISPLAY).includes(r.status), r.status);
      assert.ok(store.getProject(r.project));
    }
    for (let i = 1; i < results.length; i += 1) assert.ok(results[i - 1].score >= results[i].score);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('the Tasks page\'s toolbar holds the Search field, and Enter opens the results page', () => {
  const app = pageScript();
  assert.match(app, /pickers: \[renderTopicPicker\(board\.topics \?\? \[\], heldTopic\(\)\), renderShowFilter\(show, \{ completedOffered \}\), renderClassFilters\(board\.classes, pickedClass\), \.\.\.\(ticks \? \[renderBulkFields\(\)\] : \[\]\)\],\s*search: searchForm\(''\),/);
  assert.match(app, /history\.pushState\(null, '', searchAddress\(form\.elements\.q\.value\.trim\(\)\)\)/);
  assert.match(app, /renderSearchResults\(answer\)/);
});

/** The filters as the server answers them, Status set to Queued and Assigned to to Nobody. */
const FILTERS = [
  { key: 'status', label: 'Status', value: 'Queued', options: [{ value: 'Rework', label: 'Rework' }, { value: 'Queued', label: 'Queued' }] },
  { key: 'priority', label: 'Priority', value: null, options: [{ value: 'urgent', label: 'Urgent' }, { value: 'none', label: 'None' }] },
  { key: 'createdBy', label: 'Created By', value: null, options: [{ value: '3', label: 'Tom & <Jerry>' }] },
  { key: 'assignee', label: 'Assigned To', value: 'nobody', options: [{ value: 'nobody', label: 'Nobody' }, { value: '3', label: 'Tom & <Jerry>' }] },
];

test('the search filters are one picker each, "Any" first, the server\'s choices in its order, the chosen one selected', () => {
  const html = renderSearchFilters(FILTERS);
  assert.match(html, /^<div class="search-filters">/);
  assert.equal((html.match(/<select /g) ?? []).length, 4);
  assert.match(html, /<label>Status\s*<select name="status"><option value="">Any<\/option><option value="Rework">Rework<\/option><option value="Queued" selected>Queued<\/option><\/select>/);
  assert.match(html, /<select name="priority"><option value="" selected>Any<\/option><option value="urgent">Urgent<\/option><option value="none">None<\/option>/);
  assert.match(html, /<select name="createdBy"><option value="" selected>Any<\/option><option value="3">Tom &amp; &lt;Jerry&gt;<\/option>/);
  assert.match(html, /<select name="assignee"><option value="">Any<\/option><option value="nobody" selected>Nobody<\/option>/);
  assert.deepEqual(activeFilters(FILTERS), ['Status: Queued', 'Assigned To: Nobody']);
  assert.match(renderSearchResults({ query: 'widget', filters: FILTERS, results: [] }),
    /<p class="quiet search-note">No tickets match widget with Status: Queued, Assigned To: Nobody<\/p>/);
  assert.match(renderSearchResults({ query: 'widget', filters: FILTERS.map((f) => ({ ...f, value: null })), results: [] }),
    /<p class="quiet search-note">No tickets match widget<\/p>/);
});

test('the Ticket number field sits beside the Project filter and offers each ticket as "SP-12 · <title>", escaped', () => {
  const project = { key: 'project', label: 'Project', value: null, options: [{ value: 'spirality', label: 'Spirality' }] };
  const html = renderSearchFilters([project, ...FILTERS], { tickets: [{ id: 'SP-12', name: 'Fix <b>it</b> & more' }, { id: 'SP-13', name: 'Next' }] });
  assert.ok(html.indexOf('name="project"') < html.indexOf('Ticket Number') && html.indexOf('Ticket Number') < html.indexOf('name="status"'), 'right after Project');
  assert.match(html, /<form class="ticket-lookup">\s*<label>Ticket Number\s*<input type="text" name="ticket" list="ticket-numbers"/);
  assert.match(html, /<option value="SP-12">SP-12 · Fix &lt;b&gt;it&lt;\/b&gt; &amp; more<\/option><option value="SP-13">SP-13 · Next<\/option>/);
  assert.ok(!renderSearchFilters([project, ...FILTERS]).includes('Ticket Number'), 'only where the page asks for it');
  assert.match(html, /placeholder="SP-13"/, 'an example from the tickets offered, never a typed-out prefix');
  assert.match(renderTicketLookup([]), /<datalist id="ticket-numbers"><\/datalist>/);
  assert.ok(!renderTicketLookup([]).includes('placeholder'));
});

test('a ticket number opens its page in any case, and one that is not offered says so in one plain line', () => {
  const tickets = [{ id: 'SP-12', name: 'A' }, { id: 'WC-3', name: 'B' }];
  assert.deepEqual(lookupTicket('sp-12', tickets, 'Spirality'), { href: '/t/SP-12' });
  assert.deepEqual(lookupTicket('  SP-12 ', tickets), { href: '/t/SP-12' });
  assert.deepEqual(lookupTicket('sp-999', tickets, 'Spirality'), { note: 'No ticket SP-999 in Spirality' });
  assert.deepEqual(lookupTicket('zz-999', tickets), { note: 'No ticket ZZ-999 in any project' });
  assert.equal(lookupTicket('  ', tickets), null);
  const app = pageScript();
  assert.match(app, /renderSearchFilters\(answer\.filters, \{ tickets: answer\.tickets \?\? \[\] \}\)/);
  assert.match(app, /wireTicketLookup\(/);
  assert.match(app, /main\.querySelector\('\.search-answer'\)\.innerHTML = `<p class="quiet search-note">\$\{escapeHtml\(found\.note\)\}<\/p>`/);
});

test('the search results page draws the filters from the server\'s answer, keeps them in the address, and shows a refusal', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('function searchAddress('), app.indexOf('/**\n * Put `text` on the clipboard'));
  assert.match(draw, /renderSearchFilters\(answer\.filters, /);
  assert.match(draw, /api\('GET', `\/search\?\$\{params\}`\)/);
  assert.match(draw, /for \(const select of main\.querySelectorAll\('\.search-filters select'\)\) \{\s*select\.addEventListener\('change', \(\) => \{/);
  assert.match(draw, /<p class="error">\$\{escapeHtml\(refusal\)\}<\/p>/);
  // No status, priority or person is typed out: every choice comes from the server.
  for (const word of [...loopStatuses.STAGE_ORDER, 'urgent', 'Urgent', 'Nobody', 'nobody']) {
    assert.ok(!draw.includes(`'${word}'`), word);
  }
  assert.match(app, /await drawSearch\(new URLSearchParams\(location\.search\)\)/);
});

test('the Tasks toolbar\'s Topic picker offers "Any" then the project\'s topics, and the Search page\'s Topic filter waits for a project', () => {
  assert.equal(renderTopicPicker([{ id: 4, name: 'Board' }, { id: 2, name: 'R&D <b>' }]),
    '<label class="topic-picker">Topic: <select name="topic"><option value="" selected>Any</option>'
    + '<option value="4">Board</option><option value="2">R&amp;D &lt;b&gt;</option></select></label>');
  assert.equal(renderTopicPicker([]), '<label class="topic-picker">Topic: <select name="topic"><option value="" selected>Any</option></select></label>', 'a project with no topics: "Any" only');
  const app = pageScript();
  assert.match(readFileSync(WEB('app.css'), 'utf8'), /\.project-picker, \.topic-picker, \.type-picker, \.class-filters label(, form\.search label)? \{[^}]*display: flex;/);
  // Changing Project on the Search page drops the topic before searching again.
  const wire = app.slice(app.indexOf('function wireSearch('), app.indexOf('function wireTicketLookup('));
  assert.match(wire, /if \(select\.name === 'project' && topic\) topic\.value = '';\s*go\(\);/);

  const topic = { key: 'topic', label: 'Topic', value: null, options: [{ value: '4', label: 'Board' }] };
  const project = { key: 'project', label: 'Project', value: null, options: [{ value: 'alpha', label: 'Alpha' }] };
  const idle = renderSearchFilters([project, topic]);
  assert.match(idle, /<label>Topic\s*<select name="topic" disabled title="Pick a project first"><option value="" selected>Any<\/option><\/select><span class="quiet hint">Pick a project first<\/span>/);
  const chosen = renderSearchFilters([{ ...project, value: 'alpha' }, { ...topic, value: '4' }]);
  assert.match(chosen, /<label>Topic\s*<select name="topic"><option value="">Any<\/option><option value="4" selected>Board<\/option><\/select>\s*<\/label>/);
  assert.ok(chosen.indexOf('name="project"') < chosen.indexOf('name="topic"'));
  assert.deepEqual(activeFilters([{ ...project, value: 'alpha' }, { ...topic, value: '4' }]), ['Project: Alpha', 'Topic: Board']);
});

test('searching from the Tasks page carries the project chosen in its picker into the address as the Project filter (SP-191)', () => {
  const app = pageScript();
  const address = app.slice(app.indexOf('function searchAddress('), app.indexOf('/** Enter in the Search field'));
  assert.match(address, /main\.querySelectorAll\('\.project-picker select, \.topic-picker select, \.search-filters select'\)/);
  assert.match(address, /params\.set\(select\.name, select\.value\)/);
  // The picker's field is named what the server's Project filter reads, and the results page's row draws it.
  assert.match(renderProjectPicker([{ slug: 'alpha', name: 'Alpha' }, { slug: 'beta', name: 'Beta' }], 'beta'),
    /<select name="project"><option value="alpha">Alpha<\/option><option value="beta" selected>Beta<\/option><\/select>/);
  assert.match(renderSearchFilters([{ key: 'project', label: 'Project', value: 'beta', options: [{ value: 'alpha', label: 'Alpha' }, { value: 'beta', label: 'Beta' }] }]),
    /<label>Project\s*<select name="project"><option value="">Any<\/option><option value="alpha">Alpha<\/option><option value="beta" selected>Beta<\/option><\/select>/);
  assert.deepEqual(activeFilters([{ key: 'project', label: 'Project', value: 'beta', options: [{ value: 'beta', label: 'Beta' }] }]), ['Project: Beta']);
});

test('the Pipeline Status pod: each stage\'s next time or "running", a dash for none yet, and "Pipeline Status unavailable" when the read failed (SP-168)', () => {
  const timeOf = (iso) => `[${iso.slice(11, 16)}]`;
  const html = renderPipelinePod({ stages: [
    { name: 'Relay', logged: true, running: false, nextDue: '2026-11-09T17:45:00.000Z' },
    { name: 'Build', logged: true, running: true, nextDue: null },
    { name: 'Review', logged: true, running: false, nextDue: null },
    { name: 'Intake', logged: false, running: false, nextDue: null },
  ] }, timeOf, Date.parse('2026-11-09T17:00:00.000Z'));
  // Cells joined with a bar, so the order and the name/time pairing both show.
  const cells = [...html.matchAll(/<span class="([^"]*)"[^>]*>([^<]*)<\/span>/g)].map((m) => m[2]);
  assert.equal(cells.join('|'), 'Pipeline Stages|Relay|[17:45]|Build|running|Review|–|Intake|–');
  assert.match(html, /title="Intake: no passes logged yet"/);
  assert.match(html, /title="Review: the next pass&#39;s time is not known yet"/);
  assert.match(html, /class="stage running"/);
  for (const failed of [null, undefined, {}, { stages: [] }, { error: 'no-pipeline' }]) {
    assert.equal(renderPipelinePod(failed, timeOf).replace(/<[^>]*>/g, ''), PIPELINE_UNAVAILABLE);
  }
  assert.equal(PIPELINE_UNAVAILABLE, 'Pipeline Status unavailable');
  // A stage's name is escaped like every other text the page draws.
  assert.doesNotMatch(renderPipelinePod({ stages: [{ name: '<b>x', logged: false }] }, timeOf), /<b>x/);
});

test('the pod reads as a small table (SP-194, SP-326): a "Pipeline Stages" heading, one column per stage with its name above its time, bold names, a running stage green, on light blue', () => {
  const timeOf = (iso) => `[${iso.slice(11, 16)}]`;
  const html = renderPipelinePod({ stages: [
    { name: 'Relay', logged: true, running: false, nextDue: '2026-11-09T17:45:00.000Z' },
    { name: 'Build', logged: true, running: true, nextDue: null },
    { name: 'Review', logged: true, running: false, nextDue: '2026-11-09T18:10:00.000Z' },
    { name: 'Intake', logged: true, running: false, nextDue: '2026-11-09T18:04:00.000Z' },
  ] }, timeOf, Date.parse('2026-11-09T17:00:00.000Z'));
  // The heading comes first, then the grid holding every cell.
  assert.match(html, /^<span class="heading">Pipeline Stages<\/span><span class="stages">/);
  // No table inside the button: HTML does not allow one there.
  assert.doesNotMatch(html, /<(table|tr|td|th|div|h[1-6]|p)\b/);
  // Two cells per stage, name then time, in Relay, Build, Review, Intake order; the grid turns them into columns.
  const grid = html.slice(html.indexOf('<span class="stages">') + '<span class="stages">'.length, -'</span>'.length);
  const cells = [...grid.matchAll(/<span class="([^"]*)"[^>]*>([^<]*)<\/span>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(cells, [
    ['stage', 'Relay'], ['time', '[17:45]'],
    ['stage running', 'Build'], ['time running', 'running'],
    ['stage', 'Review'], ['time', '[18:10]'],
    ['stage', 'Intake'], ['time', '[18:04]'],
  ]);
  // Only the running stage carries `running`.
  assert.equal((html.match(/ running"/g) || []).length, 2);
  const css = drawnCss();
  const rule = (selector) => {
    const at = css.indexOf(`${selector} {`);
    assert.notEqual(at, -1, `app.css has a ${selector} rule`);
    return css.slice(at, css.indexOf('}', at));
  };
  const pod = rule('.title-row .pipeline-pod');
  assert.match(pod, /background: #cceeff;/, 'Dane\'s light blue (SP-222)');
  assert.match(pod, /flex-direction: column;/, 'the heading sits above the stages');
  const stages = rule('.title-row .pipeline-pod .stages');
  assert.match(stages, /display: grid; grid-template-rows: auto auto; grid-auto-flow: column;/, 'one column per stage, name above time (SP-326)');
  assert.doesNotMatch(stages, /grid-template-columns/, 'no fixed column count: however many stages there are');
  assert.match(pod, /margin-inline: auto;/, 'the pod is centred between the title and the tabs (SP-650)');
  assert.match(stages, /column-gap: 24px;/, 'stages sit further apart (SP-653)');
  assert.match(stages, /justify-items: center;/, 'each name and time is centred in its column (SP-653)');
  assert.match(pod, /padding: 0\.5rem 1\.25rem;/, 'more room inside the border (SP-653)');
  assert.match(pod, /align-items: center;/, 'the heading is centred over the stages (SP-653)');
  assert.match(pod, /text-align: center;/, 'text is centred (SP-653)');
  assert.match(css, /\.tasks-bar, form\.report-scope \{ flex-wrap: wrap;/, 'the row under the title wraps on a narrow window (SP-362)');
  assert.match(rule('.title-row .pipeline-pod .stage'), /font-weight: 700;/, 'stage names are bold');
  const green = rule('.title-row .pipeline-pod .running').match(/color: (#[0-9a-fA-F]{6});/);
  assert.ok(green, 'a running stage has its own colour');
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(green[1].slice(i, i + 2), 16));
  assert.ok(g > r * 2 && g > b * 2, `${green[1]} is a green`);
  // SP-222: Dane chose #00AA00. It is fainter on #cceeff than the 4.5:1
  // small-text bar, so the test checks his colour, not its contrast.
  assert.equal(green[1], '#00AA00', 'the brighter green Dane chose (SP-222)');
  // The button is unchanged: same class, still opens the dialog.
  const app = pageScript();
  assert.match(app, /<button type="button" class="pipeline-pod" aria-haspopup="dialog" title="Open Pipeline Status"><\/button>/);
});

test('the pod restyled (SP-222): a larger heading, #cceeff with a #000077 border, 10px/20px margins, a stage due within 3 minutes gold, am/pm lowercase', () => {
  const timeOf = (iso) => `[${iso.slice(11, 16)}]`;
  const now = Date.parse('2026-11-09T18:00:00.000Z');
  const html = renderPipelinePod({ stages: [
    { name: 'Relay', logged: true, running: false, nextDue: '2026-11-09T18:02:59.000Z' }, // under 3 minutes
    { name: 'Build', logged: true, running: true, nextDue: '2026-11-09T18:01:00.000Z' }, // running wins
    { name: 'Review', logged: true, running: false, nextDue: '2026-11-09T18:03:00.000Z' }, // exactly 3 minutes: not soon
    { name: 'Intake', logged: true, running: false, nextDue: '2026-11-09T17:55:00.000Z' }, // already past: due
  ] }, timeOf, now);
  const grid = html.slice(html.indexOf('<span class="stages">') + '<span class="stages">'.length, -'</span>'.length);
  const cells = [...grid.matchAll(/<span class="([^"]*)"[^>]*>([^<]*)<\/span>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(cells, [
    ['stage soon', 'Relay'], ['time soon', '[18:02]'],
    ['stage running', 'Build'], ['time running', 'running'],
    ['stage', 'Review'], ['time', '[18:03]'],
    ['stage soon', 'Intake'], ['time soon', '[17:55]'],
  ]);
  assert.match(html, /title="Relay: next pass due \[18:02\] \(due within 3 minutes\)"/);
  assert.match(html, /title="Review: next pass due \[18:03\]"/);
  assert.match(html, /title="Intake: next pass due \[17:55\] \(due now\)"/);
  assert.equal(PIPELINE_SOON_MS, 3 * 60 * 1000);
  const css = drawnCss();
  const rule = (selector) => {
    const at = css.indexOf(`${selector} {`);
    assert.notEqual(at, -1, `app.css has a ${selector} rule`);
    return css.slice(at, css.indexOf('}', at));
  };
  const pod = rule('.title-row .pipeline-pod');
  assert.match(pod, /margin: 10px 20px;/, '10px top and bottom, 20px left and right');
  assert.match(pod, /border: 1px solid #000077;/);
  assert.match(pod, /background: #cceeff;/);
  assert.match(rule('.title-row .pipeline-pod:hover'), /background: #b8e4ff;/, 'hover still shows on the new blue');
  assert.match(rule('.title-row .pipeline-pod .heading'), /font-size: 1\.5rem; font-weight: 700; margin-bottom: 10px;/, 'the heading 24px, bold, 10px below, still under the 28px Tasks title (SP-727)');
  assert.match(rule('.title-row .pipeline-pod .stage'), /font-size: 1rem;/, 'stage names 16px (SP-727)');
  assert.match(rule('.title-row .pipeline-pod .time'), /font-size: 1rem;/, 'times 16px (SP-727)');
  assert.match(rule('.title-row .pipeline-pod .soon'), /color: #B8860B;/, 'gold that reads on light blue');
  // The Files Made box keeps its light blue (non-goal).
  assert.match(rule('.files-made'), /background: #eaf5fe;/);
  // Lowercase am/pm, for the pod's times only.
  assert.equal(lowerMeridiem('10:45 AM'), '10:45 am');
  assert.equal(lowerMeridiem('2:05\u202fPM'), '2:05\u202fpm');
  assert.equal(lowerMeridiem('14:05'), '14:05');
  const app = pageScript();
  assert.match(app, /const clockTime = \(iso\) => lowerMeridiem\(/);
  assert.match(app, /renderPipelinePod\(pipelineState, clockTime, Date\.now\(\)\)/);
  // The dialog keeps its own times.
  assert.match(app, /renderPipelineDetails\(pipelineState, when\)/);
});

test('the Tasks page puts the pod in the title row beside the view tabs, fills it on draw and once a minute, and a failed read touches only the pod (SP-168)', () => {
  const app = pageScript();
  const head = tasksHeaderSource(app);
  // SP-322: the view tabs left the toolbar for a tab bar; SP-326 put it at the right end of the title row; SP-362 moved the toolbar to the row under it, SP-650 the pod back up.
  assert.match(head, /<div class="tasks-head title-row"><h1>\$\{escapeHtml\(title\)\}<\/h1><button type="button" class="pipeline-pod" aria-haspopup="dialog" title="Open Pipeline Status"><\/button>\$\{filed \? filedPod\(filed, uploaded\) : ''\}\$\{tabs\}<\/div>/, 'the tabs are the title row\'s last item, and nothing else is on it (SP-362)');
  assert.ok(head.indexOf('${tabs}') < head.indexOf('${filters}'), 'the pod and the tabs on the title row, then the filter bar, search and all (SP-650)');
  const draw = app.slice(app.indexOf('async function drawProject('), app.indexOf('function wireListPickers('));
  assert.match(draw, /refreshPipeline\(\);/);
  assert.match(app, /const PIPELINE_REFRESH_EVERY_MS = 60_000;/);
  assert.match(app, /setInterval\(refreshPipeline, PIPELINE_REFRESH_EVERY_MS\);/);
  const refresh = app.slice(app.indexOf('async function refreshPipeline'), app.indexOf('/** Draw the pod from the last answer'));
  // A failure is caught inside: it empties the answer (so the pod says unavailable) and throws nothing to the page.
  assert.match(refresh, /catch \(err\) \{\n\s+if \(err instanceof SignedOut\) return;\n\s+pipelineState = null;\n\s+\}/);
  // The pod is not part of the page's own reads, so a new time never redraws the page under him.
  assert.match(refresh, /api\('GET', '\/pipeline', undefined, \{ unrecorded: true \}\)/);
  assert.match(app, /const reads = unrecorded \? null : recording;/);
  assert.doesNotMatch(draw.slice(0, draw.indexOf(']);')), /\/pipeline/);
});

test('the Pipeline Status dialog: one row per stage with next time or running, last start, last end and outcome, how often it wakes (SP-173)', () => {
  const timeOf = (iso) => `[${iso.slice(11, 16)}]`;
  const html = renderPipelineDetails({ stages: [
    { name: 'Relay', logged: true, running: false, lastStart: '2026-11-09T17:35:00.000Z', lastEnd: '2026-11-09T17:35:20.000Z', lastExit: 0, interval: 600, nextDue: '2026-11-09T17:45:00.000Z' },
    { name: 'Build', logged: true, running: true, lastStart: '2026-11-09T17:40:00.000Z', lastEnd: '2026-11-09T17:10:00.000Z', lastExit: 124, interval: 1800, nextDue: null },
    { name: 'Review', logged: true, running: false, lastStart: '2026-11-09T17:00:00.000Z', lastEnd: '2026-11-09T17:05:00.000Z', lastExit: 1, interval: 1800, nextDue: null },
    { name: 'Intake', logged: false, running: false, lastStart: null, lastEnd: null, lastExit: null, interval: 1800, nextDue: null },
  ] }, timeOf);
  const rows = [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map((m) => [...m[1].matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map((c) => c[1].replace(/<button[^>]*>(.*?)<\/button>/, '$1')));
  assert.deepEqual(rows, [
    ['Stage', 'Next Pass', 'Last Started', 'Last Ended', 'Wakes'],
    ['Relay', '[17:45]', '[17:35]', '[17:35]: Finished', 'Every 10 minutes'],
    ['Build', 'Running now, since [17:40]', '[17:40]', 'Previous pass: [17:10]: Hit its time limit and was stopped', 'Every 30 minutes'],
    ['Review', 'Not known yet', '[17:00]', '[17:05]: A step failed and said so', 'Every 30 minutes'],
    ['Intake', 'No passes logged yet', 'Every 30 minutes'],
  ]);
  assert.match(html, /<td class="failed">\[17:05\]: A step failed/);
  for (const failed of [null, undefined, {}, { stages: [] }]) {
    assert.match(renderPipelineDetails(failed, timeOf), new RegExp(PIPELINE_UNAVAILABLE));
  }
  assert.doesNotMatch(renderPipelineDetails({ stages: [{ name: '<b>x', logged: false }] }, timeOf), /<b>x/);
});

test('each stage name in the Pipeline Status table opens a solid panel for that stage, cross-linked to the other three, with Back and Escape (SP-688)', () => {
  const stages = ['Relay', 'Build', 'Review', 'Intake'].map((name) => ({ name, logged: false, interval: 1800 }));
  const table = renderPipelineDetails({ stages }, (iso) => iso);
  assert.deepEqual([...table.matchAll(/<th scope="row"><button type="button" class="link" aria-haspopup="true" data-stage-open="(\w+)">/g)].map((m) => m[1]), ['relay', 'build', 'review', 'intake'], 'four stage buttons');
  assert.equal(renderStageOverlay('nope'), '');
  for (const stage of LOOP_QUEUE_STAGES) {
    const html = renderStageOverlay(stage.id);
    assert.match(html, new RegExp(`<h3 id="stage-overlay-title">${stage.name}</h3>`));
    assert.ok(html.includes(stage.copy.replace(/'/g, '&#39;')) || html.includes(stage.copy), 'says what the stage is');
    const links = [...html.matchAll(/data-stage-open="(\w+)">(\w+)<\/button>: ([^<]+)<\/span><\/li>/g)];
    assert.deepEqual(links.map((m) => m[1]).sort(), LOOP_QUEUE_STAGES.map((o) => o.id).filter((id) => id !== stage.id).sort(), 'one cross-link per other stage');
    assert.ok(links.every((m) => m[3].length > 20), 'each with a line on how they relate');
    assert.match(html, /<button type="button" class="btn" data-stage-back>Back<\/button>/);
  }
  // From any one stage the other three are reachable, so all four are.
  const reach = new Set(['relay']);
  for (const id of reach) for (const m of renderStageOverlay(id).matchAll(/data-stage-open="(\w+)"/g)) reach.add(m[1]);
  assert.equal(reach.size, 4);
  const app = pageScript();
  const css = drawnCss();
  assert.match(app, /details\.innerHTML = renderPipelineDetails\(pipelineState, when\) \+ \(stageOverlay \? renderStageOverlay\(stageOverlay, stageLiveLine\(pipelineState, stageOverlay, when\)\) : ''\);/, 'the redraw keeps an open panel');
  assert.match(app, /event\.key !== 'Escape' \|\| !stageOverlay/, 'the first Escape closes the panel only');
  assert.ok(app.includes('.pipeline-details th [data-stage-open="${origin}"]`)?.focus()'), 'focus goes back to the stage button that opened it');
  assert.match(app, /dialog\.addEventListener\('close', \(\) => \{\n\s+settle\(\);\n\s+stageOverlay = null;/, 'closing the pop-up resets the panel');
  assert.match(css, /\.stage-overlay \{ background: #ffffff; opacity: 1;/, 'fully opaque');
  assert.doesNotMatch(renderStageOverlay('build'), /style="/);
});

test('a stage panel has a header band with its icon, name and live line, in the table\'s words (SP-785)', () => {
  const at = (iso) => `@${iso}`;
  const icons = new Set();
  for (const stage of LOOP_QUEUE_STAGES) {
    const html = renderStageOverlay(stage.id, 'Every 30 minutes');
    assert.match(html, /<div class="stage-head"><svg class="stage-icon"[^>]*stroke-width="1"[^>]*aria-hidden="true"/, 'icon in the band');
    assert.match(html, /<p class="stage-live">Every 30 minutes<\/p>/);
    assert.equal([...html.matchAll(/<svg class="stage-icon"/g)].length, 4, 'one icon for the band and one per other stage row');
    icons.add(html.match(/<div class="stage-head"><svg[^>]*>(.*?)<\/svg>/)[1]);
  }
  assert.equal(icons.size, 4, 'each stage has its own icon');
  assert.doesNotMatch(renderStageOverlay('build'), /stage-live/, 'no live line without facts');
  const stages = [
    { name: 'Build', logged: true, running: true, lastStart: 't1', interval: 1800 },
    { name: 'Review', logged: true, nextDue: 't2', interval: 3600 },
    { name: 'Relay', logged: true, paused: 'Relay', interval: 60 },
    { name: 'Intake', logged: false, interval: 1800 },
  ];
  const live = (id) => stageLiveLine({ stages }, id, at);
  assert.equal(live('build'), 'Running now, since @t1; wakes every 30 minutes');
  assert.equal(live('review'), '@t2; wakes every hour');
  assert.match(live('relay'), /^Paused \(Relay is paused\); wakes every minute$/);
  assert.equal(live('intake'), 'No passes logged yet; wakes every 30 minutes');
  for (const bad of [null, {}, { stages: [] }]) assert.equal(stageLiveLine(bad, 'build', at), 'Pipeline Status unavailable');
  const table = renderPipelineDetails({ stages }, at);
  assert.ok(table.includes('Running now, since @t1') && table.includes('<td>@t2</td>'), 'the table says the same');
  const css = drawnCss();
  assert.match(css, /\.pipeline-details\.stage-open > :not\(\.stage-overlay\) \{ display: none; \}/, 'the table takes no room behind a panel');
  assert.match(css, /\.stage-head \{[^}]*background: #cceeff/, 'the band is the Pipeline Stages box blue');
  const app = pageScript();
  assert.match(app, /if \(event\.pointerType !== 'touch' && !sizeChanged\) hoverClose\(\);/, 'a resize alone does not start the close timer');
});

test('the pod is a button that opens the Pipeline Status dialog; Escape or Close shut it and focus goes back to the pod (SP-173)', () => {
  const app = pageScript();
  const css = drawnCss();
  const draw = tasksHeaderSource(app) + app.slice(app.indexOf('async function drawProject('), app.indexOf('async function drawProject(') + 16000);
  assert.match(draw, /<button type="button" class="pipeline-pod" aria-haspopup="dialog"/);
  // A <dialog> with a form of method="dialog": Escape and both close buttons shut it natively.
  assert.match(draw, /<dialog class="pipeline-status" aria-labelledby="pipeline-status-title">\s*<form method="dialog">/);
  assert.match(draw, /<h2 id="pipeline-status-title">Pipeline Status<\/h2>/);
  assert.match(draw, /<button type="submit" class="btn">Close<\/button>/);
  assert.match(draw, /wirePipeline\(\);/);
  const wire = app.slice(app.indexOf('function wirePipeline'), app.indexOf('function wirePipeline') + 6200);
  assert.match(wire, /pod\.addEventListener\('click'/);
  assert.match(wire, /fillPipelineDialog\(dialog\);\n\s+dialog\.showModal\(\)/);
  assert.match(wire, /dialog\.showModal\(\)/);
  assert.match(wire, /dialog\.addEventListener\('close'/);
  assert.match(wire, /if \(!byHover\) pod\.focus\(\)/, 'Escape or Close still returns focus to the pod');
  // SP-687: resting the pointer on the pod opens it without the backdrop; it closes a moment after the pointer leaves both.
  assert.match(app, /const PIPELINE_HOVER_OPEN_MS = 250;\nconst PIPELINE_HOVER_CLOSE_MS = 500;/);
  assert.match(wire, /part\.addEventListener\('pointerenter'[^\n]*pointerType !== 'touch'\) hoverOpen\(\)/);
  assert.match(wire, /part\.addEventListener\('pointerleave'[^\n]*pointerType !== 'touch' && !sizeChanged\) hoverClose\(\)/);
  assert.match(wire, /for \(const part of \[pod, dialog\]\)/, 'the pod and the dialog both hold it open');
  assert.match(wire, /setTimeout\(\(\) => \{\n\s+if \(dialog\.open\) return;\n\s+fillPipelineDialog\(dialog\);[\s\S]*?dialog\.show\(\);[\s\S]*?\n\s+\}, PIPELINE_HOVER_OPEN_MS\)/);
  assert.match(wire, /setTimeout\(\(\) => dialog\.close\(\), PIPELINE_HOVER_CLOSE_MS\)/);
  assert.match(wire, /if \(dialog\.open && dialog\.classList\.contains\('hover'\)\) return;/, 'a click on a hover-opened pop-up keeps it open');
  assert.match(wire, /pod\.removeAttribute\('title'\)/, 'the tooltip never covers the pop-up');
  assert.doesNotMatch(wire, /setAttribute\('style'/, 'no inline style attribute: the page drops it');
  assert.match(css, /dialog\.pipeline-status\.hover \{ position: fixed;/);
  // Rework: the pop-up is wider than the pod, so its left edge is clamped to keep it inside the window.
  assert.match(wire, /dialog\.show\(\);\n\s+keepHoverInWindow\(\);/, 'left is clamped inside the window after it opens');
  assert.match(wire, /hoverLeft = Math\.max\(8, Math\.min\(hoverLeft \?\? pod\.getBoundingClientRect\(\)\.left, window\.innerWidth - dialog\.offsetWidth - 8\)\);\n\s+dialog\.style\.left = `\$\{hoverLeft\}px`;/, 'the left edge is set once at opening and kept, moving only to stay in the window');
  assert.match(wire, /pointerout[\s\S]*?event\.relatedTarget[\s\S]*?hoverClose\(\)/, 'leaving the window closes it even with no move after');
  assert.match(wire, /dialog\.style\.maxWidth = 'calc\(100vw - 16px\)';[\s\S]*?dialog\.show\(\)/, 'and capped to the window width (set from script: a dialog rule may not carry a max-width)');
  // Rework 2: show() puts no dialog in the top layer, so it is lifted above the page's stacked parts and below the banner (z-index 100), and put back on close.
  assert.match(wire, /dialog\.style\.zIndex = '60';\n\s+dialog\.show\(\)/, 'hover-opened pop-up sits above the List header and Console map');
  assert.match(wire, /dialog\.style\.zIndex = '';\n\s+if \(!byHover\)/, 'and the lift is cleared on close');
  // An open dialog redraws with each fresh read, from the same answer, and reads no log of its own.
  assert.match(app, /if \(dialog\?\.open\) fillPipelineDialog\(dialog\);/);
  assert.match(app, /function fillPipelineDialog\(dialog\) \{\n\s+const details = dialog\.querySelector\('\.pipeline-details'\);[\s\S]*?details\.innerHTML = renderPipelineDetails\(pipelineState, when\)/);
});

test('an open dialog holds the once-a-minute redraw, so a board change never drops the Pipeline Status dialog from under him (SP-173 rework)', () => {
  assert.equal(redrawHold({ dialog: true }), 'dialog', 'a dialog of buttons only still holds the redraw');
  assert.equal(redrawHold({ dialog: false }), null);
  assert.equal(redrawHold({ hidden: true, dialog: true }), 'hidden', 'hidden still wins: nothing is read');
  const app = pageScript();
  // The page's hold asks whether any dialog in main is open, and both refresh checks use it.
  assert.match(app, /const hold = \(\) => redrawHold\(\{[^}]*dialog: Boolean\(main\.querySelector\('dialog\[open\]'\)/);
  const refresh = app.slice(app.indexOf('async function refreshPage'), app.indexOf('/** What a read'));
  assert.equal(refresh.match(/hold\(\)/g).length, 2, 'checked before the read and again before the redraw');
});

test('the pod button is named for what it opens and still reads each stage (SP-173 rework)', () => {
  const timeOf = (iso) => `[${iso.slice(11, 16)}]`;
  assert.equal(pipelinePodLabel({ stages: [
    { name: 'Relay', logged: true, running: false, nextDue: '2026-11-09T17:45:00.000Z' },
    { name: 'Build', logged: true, running: true, nextDue: null },
    { name: 'Review', logged: true, running: false, nextDue: null },
    { name: 'Intake', logged: false, running: false, nextDue: null },
  ] }, timeOf), 'Pipeline Status: Relay [17:45], Build running, Review –, Intake –');
  for (const failed of [null, undefined, {}, { stages: [] }]) assert.equal(pipelinePodLabel(failed, timeOf), PIPELINE_UNAVAILABLE);
  const app = pageScript();
  const show = app.slice(app.indexOf('function showPipeline'), app.indexOf('function showPipeline') + 600);
  assert.match(show, /pod\.setAttribute\('aria-label', pipelinePodLabel\(pipelineState, clockTime\)\);/);
});

// SP-174: the Tasks tables' headings sort each stage's rows.
{
  const T = (id, name, priority, tags, assignee, updatedAt) => ({ id, name, priority, tags, assignee, updatedAt });
  const tickets = [
    T('A-1', 'banana', 'low', ['web'], 'Dane', '2026-11-03T10:00:00.000Z'),
    T('A-2', 'Apple', null, [], null, '2026-11-01T10:00:00.000Z'),
    T('A-3', 'cherry', 'urgent', ['api', 'web'], 'hand-run', '2026-11-09T10:00:00.000Z'),
    T('A-4', 'apple', 'high', ['Docs'], 'Dane', '2026-11-02T10:00:00.000Z'),
    T('A-5', 'date', 'normal', [], null, '2026-11-02T09:00:00.000Z'),
  ];
  const ids = (list) => list.map((t) => t.id);
  const sorted = (column, direction = 'ascending') => ids(sortTickets(tickets, { column, direction }));

  test('the page\'s priority order is the one lib/loopStatuses.js PRIORITY_RANK gives', () => {
    assert.deepEqual([...PRIORITY_ORDER], [...PRIORITIES]);
  });

  test('a stage sorts by each column, ties keeping the order the page had, and descending is the reverse', () => {
    assert.deepEqual(sorted('name'), ['A-2', 'A-4', 'A-1', 'A-3', 'A-5'], 'A to Z, case ignored, ties in page order');
    assert.deepEqual(sorted('priority'), ['A-3', 'A-4', 'A-5', 'A-1', 'A-2'], 'Urgent, High, Normal, Low, none');
    assert.deepEqual(sorted('priority', 'descending'), ['A-2', 'A-1', 'A-5', 'A-4', 'A-3']);
    assert.deepEqual(sorted('tags'), ['A-3', 'A-4', 'A-1', 'A-2', 'A-5'], 'by first tag, case ignored, no tags last');
    assert.deepEqual(sorted('assignee'), ['A-1', 'A-4', 'A-3', 'A-2', 'A-5'], 'A to Z, nobody last');
    assert.deepEqual(sorted('when'), ['A-2', 'A-5', 'A-4', 'A-1', 'A-3'], 'oldest first, by the real time');
    assert.deepEqual(sorted('when', 'descending'), ['A-3', 'A-1', 'A-4', 'A-5', 'A-2'], 'newest first');
  });

  test('Ticket # sorts by the ticket\'s number, not as text: SP-9 before SP-10 (SP-193)', () => {
    const list = [T('SP-10'), T('SP-9'), T('SP-193'), T('SP-2'), T('SP-9')];
    list[4].name = 'second SP-9';
    const by = (direction) => sortTickets(list, { column: 'id', direction });
    assert.deepEqual(ids(by('ascending')), ['SP-2', 'SP-9', 'SP-9', 'SP-10', 'SP-193']);
    assert.equal(by('ascending')[2].name, 'second SP-9', 'ties keep the page\'s order');
    assert.deepEqual(ids(by('descending')), ['SP-193', 'SP-10', 'SP-9', 'SP-9', 'SP-2']);
    assert.deepEqual(nextSort(nextSort(null, 'id'), 'id'), { column: 'id', direction: 'descending' });
    const up = renderSortHeadings({ column: 'id', direction: 'ascending' });
    assert.match(up, /<th class="id" aria-sort="ascending"><button[^>]*data-sort="id">Ticket # <span class="arrow" aria-hidden="true">▲/);
  });

  test('no sort, or a column it does not know, keeps the page\'s order, and the tickets are never changed', () => {
    const before = ids(tickets);
    assert.deepEqual(ids(sortTickets(tickets, null)), before);
    assert.deepEqual(ids(sortTickets(tickets, { column: 'actions', direction: 'ascending' })), before);
    sortTickets(tickets, { column: 'name', direction: 'descending' });
    assert.deepEqual(ids(tickets), before);
  });

  test('a first click sorts ascending, a second flips it, another heading starts ascending again', () => {
    const one = nextSort(null, 'priority');
    assert.deepEqual(one, { column: 'priority', direction: 'ascending' });
    const two = nextSort(one, 'priority');
    assert.deepEqual(two, { column: 'priority', direction: 'descending' });
    assert.deepEqual(nextSort(two, 'priority'), { column: 'priority', direction: 'ascending' });
    assert.deepEqual(nextSort(two, 'when'), { column: 'when', direction: 'ascending' });
  });

  test('the headings are buttons; only the sorted one has an arrow and aria-sort; Actions is plain', () => {
    const none = renderSortHeadings(null);
    assert.equal((none.match(/<button type="button" class="sort"/g) || []).length, SORT_COLUMNS.length);
    assert.deepEqual(SORT_COLUMNS.map((c) => c.label), ['Ticket #', 'Ticket', 'Priority', 'Tags', 'Topics', 'Assigned To', 'Last Change']);
    assert.match(none, /^<tr><th class="id"><button type="button" class="sort" data-sort="id">Ticket #<\/button><\/th><th class="name">/, 'Ticket # is the left-most heading (SP-193)');
    assert.doesNotMatch(none, /aria-sort|▲|▼/);
    assert.match(none, /<th class="actions">Actions<\/th>/);
    const up = renderSortHeadings({ column: 'priority', direction: 'ascending' });
    assert.match(up, /<th class="priority" aria-sort="ascending"><button[^>]*data-sort="priority">Priority <span class="arrow" aria-hidden="true">▲<\/span><\/button><\/th>/);
    assert.equal((up.match(/aria-sort/g) || []).length, 1);
    assert.equal((up.match(/[▲▼]/g) || []).length, 1);
    const down = renderSortHeadings({ column: 'when', direction: 'descending' });
    assert.match(down, /<th class="when" aria-sort="descending">.*Last Change <span class="arrow" aria-hidden="true">▼/);
  });

  test('the minute\'s redraw keeps each stage\'s sort; a reload does not', () => {
    const app = pageScript();
    const place = /function keepPlace\(\) \{[\s\S]*?\n\}/.exec(app)[0];
    // Read by stage before the redraw, put back on that stage's new table after it.
    assert.match(place, /const sorts = new Map\(sortableTables\(\)\.filter\(\(\{ table \}\) => sorted\.get\(table\)\?\.sort\)\.map\(\(\{ table, stage \}\) => \[stage, sorted\.get\(table\)\.sort\]\)\);/);
    assert.match(place, /restore\(\) \{[\s\S]*for \(const \{ table, stage \} of sortableTables\(\)\) if \(sorts\.has\(stage\)\) sorted\.get\(table\)\?\.apply\(sorts\.get\(stage\)\);[\s\S]*window\.scrollTo/);
    assert.match(app, /const sortableTables = \(root = main\) => \[\.\.\.root\.querySelectorAll\('\[data-stage\] table\.sortable'\)\]\s*\.map\(\(table\) => \(\{ table, stage: table\.closest\('\[data-stage\]'\)\.dataset\.stage \}\)\);/);
    const wire = /function wireSortHeadings\(stages, root = main\) \{[\s\S]*?\n\}/.exec(app)[0];
    // Every new table can take a sort back before he clicks it, and a click starts from what it shows.
    assert.match(wire, /sorted\.set\(table, \{ sort: null, apply \}\);/);
    assert.match(wire, /sorted\.set\(table, \{ sort, apply \}\);/);
    assert.match(wire, /nextSort\(sorted\.get\(table\)\?\.sort \?\? null, button\.dataset\.sort\)/);
    // Only a beat's redraw passes a place; a fresh visit or reload draws with none, so no sort.
    assert.match(app, /const sorted = new WeakMap\(\);/);
    assert.equal((app.match(/keepPlace\(\)/g) ?? []).length, 2, 'defined once, called only by refreshPage');
  });

  test('the List view\'s tables use the sortable headings, in a table wrap with every table\'s heading look', () => {
    const app = pageScript();
    assert.match(app, /<div class="table-wrap"><table class="sortable\$\{all \? ' with-project' : ''\}\$\{ticks \? ' with-ticks' : ''\}"><thead>\$\{renderSortHeadings\(null, \{ project: all, ticks \}\)\}<\/thead>/);
    assert.match(app, /<tr data-id="\$\{escapeHtml\(t\.id\)\}"\$\{hangupOf\(t\) \? ' class="hung"' : ''\}>/);
    // SP-193: the id is the first cell, a link to the ticket, and the name cell no longer repeats it.
    const row = /const row = \(status\) => \(t\) => `[\s\S]*?<\/tr>`;/.exec(app)[0];
    assert.match(row, /<tr data-id="[^\n]*>\s*\$\{tickCell\(t\)\}\s*<td class="id"><span class="id-stack"><a href="\/t\/\$\{encodeURIComponent\(t\.id\)\}">\$\{escapeHtml\(t\.id\)\}<\/a>\$\{renderListHangup\(t, [^)]*\)\}<\/span><\/td>\s*<td class="name">/);
    const nameCell = /<td class="name">.*<\/td>/.exec(row)[0];
    assert.doesNotMatch(nameCell, /escapeHtml\(t\.id\)/, 'the name cell shows only the name');
    assert.doesNotMatch(nameCell, /ANSWER_IN_NOTE|answer-in/, 'the answer-in words are gone from the name cell (SP-201)');
    // One cell per heading, plus Actions; the Project cell (projectCell) is drawn only in All Projects, as its heading is.
    assert.equal((row.match(/<td class="/g) || []).length, SORT_COLUMNS.length + 1, 'one cell per heading, plus Actions');
    assert.match(row, /<\/td>\s*\$\{projectCell\(t\)\}\s*<td class="priority">/, 'the Project cell sits after Ticket, as its heading does');
    assert.match(app, /const projectCell = \(t\) => \(all \? `<td class="project">\$\{escapeHtml\(t\.projectName \?\? t\.project \?\? ''\)\}<\/td>` : ''\);/);
    const css = readFileSync(WEB('app.css'), 'utf8');
    // SP-324: the black heading row is every table's now (UI_DOCTRINE 8), so the List view sets no heading colour of its own.
    assert.doesNotMatch(css, /\.group table\.sortable th \{/);
    // SP-193: Ticket # is narrow; the name keeps most of the width, and the set widths leave Last Change room.
    const width = (key) => Number(new RegExp(`\\.group th\\.${key} \\{ width: (\\d+)%; \\}`).exec(css)?.[1]);
    assert.ok(width('id') > 0 && width('id') < width('name'), 'Ticket # narrower than Ticket');
    const set = ['id', 'name', 'priority', 'tags', 'topics', 'assignee', 'actions'].reduce((sum, k) => sum + width(k), 0);
    assert.ok(set <= 76, `the set widths (${set}%) leave Last Change room for its date`);
    // SP-739: a time never wraps, so its column is a set size, not what the others leave (it ran under the Actions icons);
    // and the table scrolls sideways before any column is squeezed away.
    const rem = (rule) => Number(new RegExp(`\\n${rule}: ([\\d.]+)rem; \\}`).exec(css)?.[1]);
    assert.ok(rem('\\.group th\\.when \\{ width') >= 11, 'Last Change holds "Nov 28, 12:58 PM MST" (166px) with room to spare');
    assert.ok(rem('\\.group table \\{ table-layout: fixed; min-width') >= 63, 'three icons still fit the Actions column at the narrowest');
    assert.match(css, /\ntd\.when, td\.status, td\.project \{ white-space: nowrap; \}/);
  });
}

test('the Pipeline Status pod, its label and its dialog show a paused stage as Paused, never due, and a running one as finishing (SP-237)', () => {
  const timeOf = (iso) => iso.slice(11, 16);
  const now = Date.parse('2026-11-13T15:00:00Z');
  const answer = { stages: [
    { name: 'Relay', job: 'relay', logged: true, running: false, nextDue: '2026-11-13T14:00:00Z', paused: 'pipeline' },
    { name: 'Build', job: 'loop-build', logged: true, running: true, lastStart: '2026-11-13T14:50:00Z', nextDue: null, paused: 'lane' },
    { name: 'Review', job: 'loop-review', logged: true, running: false, nextDue: '2026-11-13T15:01:00Z', paused: null },
  ] };
  const pod = renderPipelinePod(answer, timeOf, now);
  assert.match(pod, /<span class="stage paused" title="Relay: the whole pipeline is paused on the Settings page">Relay<\/span><span class="time paused"[^>]*>Paused<\/span>/);
  assert.doesNotMatch(pod, /Relay: next pass due/, 'a paused stage is never due');
  assert.match(pod, /<span class="time running" title="Build: a pass is running now; Build is paused, so it finishes and no new one starts">running<\/span>/);
  assert.match(pod, /<span class="time soon"[^>]*>15:01<\/span>/, 'an unpaused stage is unchanged');
  assert.equal(pipelinePodLabel(answer, timeOf), 'Pipeline Status: Relay paused, Build running, Review 15:01');
  const details = renderPipelineDetails(answer, timeOf);
  assert.match(details, /<th scope="row"><button[^>]*>Relay<\/button><\/th><td>Paused \(the whole pipeline is paused\)<\/td>/);
  assert.match(details, /Running now, since 14:50 \(paused: this pass finishes, no new one starts\)/);
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.title-row \.pipeline-pod \.time\.paused \{/);
});

test('the List view\'s Add Tag dropdown also offers the project\'s saved tags, the board\'s `tags` (SP-309)', () => {
  const board = { tags: ['design', 'tracker', 7, ''], columns: [{ tickets: [{ tags: ['tracker', 'Beta'] }] }] };
  assert.deepEqual(projectTags(board), ['Beta', 'design', 'tracker']);
  assert.match(renderListTags({ id: 'SP-1', tags: [] }, projectTags(board)), /<option value="design">design<\/option>/);
});

// ── All Projects on List and Lanes (SP-402) ──────────────────────────────────

test('List and Lanes offer All Projects first in the Project picker, at /list and /lanes with no project, remembered for "Tasks" (SP-402)', () => {
  const projects = [{ slug: 'alpha', name: 'Alpha' }, { slug: 'beta', name: 'Beta' }];
  assert.equal(renderProjectPicker(projects, null, { all: true }),
    '<label class="project-picker">Project: <select name="project"><option value="" selected>All Projects</option>'
    + '<option value="alpha">Alpha</option><option value="beta">Beta</option></select></label>');
  assert.match(renderProjectPicker(projects, 'beta', { all: true }), /<option value="">All Projects<\/option><option value="alpha">Alpha<\/option><option value="beta" selected>Beta<\/option>/);
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawProject('), app.indexOf('function wireListPickers('));
  assert.match(draw, /renderProjectPicker\(projects, board\.project, \{ all: true \}\)/);
  // A pick of All Projects (value '') opens /list or /lanes; a project opens its own address.
  assert.match(draw, /const at = \(v, s\) => \(s \? `\/\$\{v\}\/\$\{encodeURIComponent\(s\)\}` : `\/\$\{v\}`\);/);
  // Remembered like a project, by a value no slug can be.
  assert.match(app, /const ALL_PROJECTS = '\*';/);
  assert.match(draw, /localStorage\.setItem\(PROJECT_KEY, board\.project \?\? ALL_PROJECTS\);/);
  const tasks = app.slice(app.indexOf('async function drawTasks('), app.indexOf('const sorted = new WeakMap'));
  assert.match(tasks, /if \(savedProject\(\) === ALL_PROJECTS\) \{\s*history\.replaceState\(null, '', `\/\$\{view\}`\);\s*return drawProject\(null, view, opts\);/);
  // The address: /list and /lanes with no project draw All Projects; "Tasks" goes through drawTasks.
  assert.match(app, /\} else if \(tasks\) \{[^}]*await drawTasks\(savedTasksView\(\)\);\s*\} else if \(project && project\[2\] == null\) \{[^}]*await drawProject\(null, project\[1\]\);/);
});

test('in All Projects each List row has a Project column, and offers its own project\'s operator, tags and topics (SP-402, SP-429)', () => {
  const app = pageScript();
  const row = /const row = \(status\) => \(t\) => `[\s\S]*?<\/tr>`;/.exec(app)[0];
  assert.match(row, /<td class="name"><a [^\n]*<\/a><\/td>\s*\$\{projectCell\(t\)\}/, 'the project has its own cell, not a line under the name');
  // The Project heading comes after Ticket only when asked for; one project's table has none.
  assert.doesNotMatch(renderSortHeadings(null), /data-sort="project"/);
  assert.match(renderSortHeadings(null, { project: true }), /<th class="name">.*?<\/th><th class="project"><button type="button" class="sort" data-sort="project">Project<\/button><\/th><th class="priority">/);
  assert.deepEqual(sortTickets([{ id: 'B-1', projectName: 'Beta' }, { id: 'A-1', projectName: 'Alpha' }], { column: 'project', direction: 'ascending' }).map((t) => t.id), ['A-1', 'B-1']);
  assert.match(app, /\? \{ tags: knownOf\.get\(t\.project\) \?\? \[\], topics: projectOf\.get\(t\.project\)\?\.topics \?\? \[\], operator: projectOf\.get\(t\.project\)\?\.operator \?\? null \}/);
});

test('in All Projects the Topic picker lists every project\'s topics with its project\'s name, and a search from one carries that project (SP-402)', () => {
  assert.equal(renderTopicPicker([{ id: 4, name: 'Docs', project: 'beta', projectName: 'B&B' }]),
    '<label class="topic-picker">Topic: <select name="topic"><option value="" selected>Any</option>'
    + '<option value="4" data-project="beta">Docs (B&amp;B)</option></select></label>');
  const app = pageScript();
  const address = app.slice(app.indexOf('function searchAddress('), app.indexOf('/** Enter in the Search field'));
  assert.match(address, /const owner = main\.querySelector\('\.topic-picker select'\)\?\.selectedOptions\[0\]\?\.dataset\.project;\s*if \(owner && !params\.has\('project'\)\) params\.set\('project', owner\);/);
});

test('in All Projects the Add Task box asks which project first and never guesses, one picker for the form and the Suggest side alike (SP-402, SP-723)', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawProject('), app.indexOf('function wireListPickers(')) + addTaskBox(app);
  assert.equal((draw.match(/<option value=""[^>]*>Pick a Project<\/option>/g) || []).length, 1, 'one picker in the box');
  assert.ok(draw.indexOf('id="add-project"') < draw.indexOf('<form class="request fields"'), 'above the form, so it stays when Suggest is ticked');
  assert.match(draw, /<div class="suggest-part">\$\{suggestFor == null \? '' : renderSuggestPart\(suggestFor\)\}<\/div>/, 'nothing to run until a project is picked');
  assert.match(draw, /wireSuggestSide\(board\.project, view\);/);
  const side = /function wireSuggestSide[\s\S]*?\n\}/.exec(app)[0];
  assert.match(side, /setBoxPick\(pick\.value \|\| null, shown\);\s*[^\n]*\n\s*for \(const o of pick\.options\) o\.defaultSelected = o\.selected;/, 'kept over a redraw, and no reason to hold one back');
  assert.match(side, /wireSuggestNext\(pick\.value, view, \{ shown, keepName:/, 'filing from it stays on the page shown, or follows the pick to its project (SP-748)');
  assert.doesNotMatch(side, /PROJECT_KEY/, 'the page\'s own project filter is left alone');
  const add = readFileSync(WEB('page-add-task.mjs'), 'utf8');
  const wire = add.slice(add.indexOf('export function wireAddTask('), add.indexOf('export function savedSuggestSwitch('));
  assert.match(wire, /const target = \(\) => pickProject\.value \|\| null;/);
  assert.match(wire, /if \(target\(\)\) return false;\s*say\('Pick the project this task is for first\.', 'error'\);/);
  // Both ways in check first: asking for titles, and filing.
  assert.match(wire, /const askTitles = async \(\) => \{\s*if \(noProject\(\)\) return;/);
  assert.match(wire, /if \(stage === 'ask' && mode === 'suggest'\) return askTitles\(\);\s*if \(noProject\(\)\) return;/);
  assert.match(wire, /drawView\(shown == null \? null : into, view,/);
  assert.match(wire, /clearBoxPick\(\);/, 'after a filing the next task asks again');
});

test('a List row\'s save in All Projects goes to that ticket in its own project and reads back on both boards (SP-402)', async () => {
  const f = await fixture();
  try {
    const docs = f.store.addTopic({ project: 'beta', name: 'Docs', actor: f.operator.id });
    const every = async () => (await f.call('GET', '/all-projects/board')).body;
    let board = await every();
    const theirs = board.columns.flatMap((c) => c.tickets).find((t) => t.project === 'beta');
    assert.ok(theirs, 'the demo data holds a beta ticket');
    assert.ok(board.columns.flatMap((c) => c.tickets).some((t) => t.project === 'alpha'), 'and an alpha one');
    const beta = board.projects.find((p) => p.slug === 'beta');
    assert.deepEqual(beta.topics, [{ id: docs.id, name: 'Docs' }], 'the row is offered its own project\'s topics');
    assert.equal(beta.operator.id, f.operator.id);
    const priority = theirs.priority === 'low' ? 'high' : 'low';
    const patch = async (field, value) => {
      const t = (await every()).columns.flatMap((c) => c.tickets).find((x) => x.id === theirs.id);
      const r = await f.call('PATCH', `/tickets/${theirs.id}`, { body: { [field]: value, ifVersion: t.version } });
      assert.equal(r.status, 200, r.text);
    };
    await patch('priority', priority);
    await patch('assignee', beta.operator.id);
    await patch('tags', [...theirs.tags, 'all-projects']);
    await patch('topics', [docs.id]);
    board = await every();
    const after = board.columns.flatMap((c) => c.tickets).find((t) => t.id === theirs.id);
    assert.equal(after.priority, priority);
    assert.equal(after.assigneeId, beta.operator.id);
    assert.ok(after.tags.includes('all-projects'));
    assert.deepEqual(after.topics, [{ id: docs.id, name: 'Docs' }]);
    const own = (await boardTickets(f, 'beta')).get(theirs.id);
    assert.deepEqual([own.priority, own.assigneeId, own.tags, own.topics], [after.priority, after.assigneeId, after.tags, after.topics]);
  } finally { await f.cleanup(); }
});

test('in All Projects the Live stage shows the server\'s count and, opened, says to pick a single project; no Live rows are drawn (SP-429)', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawProject('), app.indexOf('function wireListPickers('));
  assert.match(draw, /api\('GET', slug == null \? '\/all-projects\/board' : `\/projects\/\$\{encodeURIComponent\(slug\)\}\/board`\)/);
  assert.match(draw, /const liveOnlyCounted = \(c\) => all && c\.status === 'Live' && typeof c\.count === 'number';/);
  // Its body is one line, never a table of rows, and it says when the count is before the filters.
  assert.match(draw, /const group = \(c\) => block\(c, 'group', liveOnlyCounted\(c\)\s*\? `<p class="quiet live-pick">Pick a single project to see its Live tasks\.\$\{filtering \? ' The count is every Live task, before the Type, Started By and How It Ended filters\.' : ''\}<\/p>`/);
  assert.match(draw, /const filtering = !into && Object\.values\(pickedClass\)\.some\(Boolean\);/);
  // List and Lanes both offer All Projects first again.
  assert.match(draw, /renderProjectPicker\(projects, board\.project, \{ all: true \}\)/);
});

test('laneFit: a wide +N reserves several slots, and the page measures the cell inside its padding with border-box tiles', () => {
  const smallest = LANE_TILE_SIZES[LANE_TILE_SIZES.length - 1];
  const one = laneFit(500, 120, 90, 2, 1);
  const three = laneFit(500, 120, 90, 2, 3);
  assert.equal(three.shown, one.shown - 2, 'each extra reserved slot costs a tile');
  assert.equal(three.size, smallest);
  const script = pageScript();
  assert.match(script, /box\.width - edge\('paddingLeft', 'paddingRight'\) - edge\('borderLeftWidth'/, 'width is the inner box');
  assert.match(script, /box\.height - edge\('paddingTop', 'paddingBottom'\) - edge\('borderTopWidth'/, 'height is the inner box');
  assert.match(script, /laneFit\(tiles\.length, width, height, gap, reserve\)/, 'the +N room is passed in');
  assert.match(readFileSync(WEB('app.css'), 'utf8'), /\.lanes \.tile \{ box-sizing: border-box;/, 'a tile draws at the size it is counted at');
});

// ── Filters kept after a refresh (SP-737) ────────────────────────────────────

const KEPT_CLASSES = [
  { key: 'kind', label: 'Type', options: [{ value: 'Fix', label: 'Fix' }, { value: 'Feature', label: 'Feature' }] },
  { key: 'startedBy', label: 'Started By', options: [{ value: 'operator', label: 'Operator' }] },
];
const KEPT_TOPICS = [{ id: 4, name: 'Docs' }, { id: 9, name: 'Usage' }];

/** The page's own keeping functions, run against a fake browser storage and a fake picker. */
function keptPage(stored, { storageOn = true } = {}) {
  const src = pageScript();
  const pick = (name) => new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`).exec(src)[0];
  const store = new Map(stored ? [['tracker-task-filters', JSON.stringify(stored)]] : []);
  const localStorage = storageOn
    ? { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
    : { getItem() { throw new Error('off'); }, setItem() { throw new Error('off'); } };
  const select = { value: '', addEventListener() {} };
  const main = { querySelector: () => select };
  const code = `const FILTERS_KEY = 'tracker-task-filters'; const pickedClass = {}; let filtersRead = false; let pickedTopic = '';
${pick('keptFilters')}\n${pick('keepFilters')}\n${pick('applyKeptFilters')}\n${pick('heldTopic')}\n${pick('keepPickedFilters')}
return { pickedClass, applyKeptFilters, heldTopic, keepPickedFilters };`;
  const page = new Function('localStorage', 'main', 'validPicks', code)(localStorage, main, validPicks);
  return { ...page, select, store };
}

test('a kept Type, Started By and Topic come back on a fresh draw of the List, and a dropped one falls back to Any (SP-737)', () => {
  const page = keptPage({ kind: 'Fix', startedBy: 'gone', topic: '9' });
  page.applyKeptFilters(KEPT_CLASSES, KEPT_TOPICS);
  assert.deepEqual(page.pickedClass, { kind: 'Fix' }, 'a choice no longer on offer is dropped');
  const html = renderClassFilters(KEPT_CLASSES, page.pickedClass);
  assert.match(html, /<option value="Fix" selected>/);
  assert.doesNotMatch(html, /value="operator" selected/);
  assert.equal(page.heldTopic(), '9');
  assert.match(renderTopicPicker(KEPT_TOPICS, page.heldTopic()), /<option value="9" selected>Usage<\/option>/);
  assert.deepEqual(JSON.parse(page.store.get('tracker-task-filters')), { kind: 'Fix', topic: '9' }, 'what is left is kept');
});

test('a kept topic that is not on offer shows Any, and Any is kept as Any (SP-737)', () => {
  const page = keptPage({ kind: 'Fix', topic: '77' });
  page.applyKeptFilters(KEPT_CLASSES, KEPT_TOPICS);
  assert.equal(page.heldTopic(), '');
  page.pickedClass.kind = '';
  page.keepPickedFilters();
  const again = keptPage(JSON.parse(page.store.get('tracker-task-filters')));
  again.applyKeptFilters(KEPT_CLASSES, KEPT_TOPICS);
  assert.deepEqual(again.pickedClass, {});
});

test('with storage turned off a pick survives the redraw it starts (SP-737)', () => {
  const page = keptPage(null, { storageOn: false });
  page.applyKeptFilters(KEPT_CLASSES, KEPT_TOPICS);
  page.pickedClass.kind = 'Fix';
  page.select.value = '9';
  page.keepPickedFilters();
  page.applyKeptFilters(KEPT_CLASSES, KEPT_TOPICS);
  assert.deepEqual(page.pickedClass, { kind: 'Fix' });
  assert.equal(page.heldTopic(), '9');
});

test('a kept topic is drawn as the selected option, so the minute\'s redraw is not held as typing (SP-737)', () => {
  const html = renderTopicPicker([{ id: 4, name: 'Docs', project: 'beta', projectName: 'B' }, { id: 9, name: 'Usage', project: 'beta', projectName: 'B' }], '9');
  const options = [...html.matchAll(/<option value="([^"]*)"([^>]*)>/g)].map((m) => ({ value: m[1], defaultSelected: /selected/.test(m[2]) }));
  assert.equal(drawnChoice(options), '9');
  assert.equal(redrawHold({ fields: [{ focused: false, value: '9', initial: drawnChoice(options) }] }), null);
});

test('a redraw writes nothing to storage, and an answer with no filter list keeps every pick (SP-737)', () => {
  const page = keptPage({ kind: 'Fix', topic: '9' });
  page.applyKeptFilters(KEPT_CLASSES, KEPT_TOPICS);
  page.store.set('tracker-task-filters', JSON.stringify({ kind: 'Feature', topic: '4' }));
  page.applyKeptFilters(KEPT_CLASSES, KEPT_TOPICS);
  assert.deepEqual(JSON.parse(page.store.get('tracker-task-filters')), { kind: 'Feature', topic: '4' }, 'a redraw saved nothing');
  page.applyKeptFilters(undefined, KEPT_TOPICS);
  assert.deepEqual(page.pickedClass, { kind: 'Fix' }, 'no classes in the answer: the picks stay');
});

test('List, Lanes and Console all fill their filters from the kept choices before drawing, and save on each change (SP-737)', () => {
  const tasks = readFileSync(WEB('page-tasks.mjs'), 'utf8');
  const consolePage = readFileSync(WEB('page-console.mjs'), 'utf8');
  const app = readFileSync(WEB('app.mjs'), 'utf8');
  assert.match(tasks, /if \(!into\) applyKeptFilters\(board\.classes, board\.topics \?\? \[\]\);\n  \/\/ SP-345[^\n]*\n  const columns = filterByShow\(filterByClass/);
  assert.match(tasks, /pickedClass\[select\.name\] = select\.value;\s*keepPickedFilters\(\);/);
  assert.match(consolePage, /applyKeptFilters\(answer\.classes, topics\);/);
  assert.match(consolePage, /pickedClass\[select\.name\] = select\.value;\s*keepPickedFilters\(\);/);
  assert.match(consolePage, /renderTopicPicker\(topics, heldTopic\(\)\)/);
  assert.match(consolePage, /wireKeptTopic\(\);/);
  assert.doesNotMatch(app, /tracker-task-filters|pickedClass/, 'the shared helper holds no page\'s name or key');
});

test('a hung-up ticket\'s List row is pink with the red dot under its number, and says why by mouse, keyboard and speech (SP-817)', () => {
  const hangup = { reason: 'Nothing has changed <b>in</b> 5 hours.', move: 'The build loop', since: '2026-12-01T00:00:00Z', holdsUp: 2 };
  const mark = renderListHangup({ id: 'SP-1', name: 'Stuck', status: 'Queued', hangup });
  assert.match(mark, /^<span class="hangup-mark" tabindex="0" role="img" aria-label="Hung up: Nothing has changed &lt;b&gt;in&lt;\/b&gt; 5 hours">/);
  assert.match(mark, /<span class="hangup-dot" aria-hidden="true"><\/span>/);
  assert.match(mark, /Whose Move<\/span> The build loop/);
  assert.match(mark, /Holds Up<\/span> 2 tickets/);
  assert.equal(renderListHangup({ id: 'SP-2', name: 'Fine' }), '');
  assert.equal(renderListHangup({ id: 'SP-2', hangup: null }), '');
  const page = readFileSync(WEB('page-tasks.mjs'), 'utf8');
  assert.match(page, /<tr data-id="\$\{escapeHtml\(t\.id\)\}"\$\{hangupOf\(t\) \? ' class="hung"' : ''\}>/);
  assert.match(page, /<span class="id-stack"><a [^>]*>\$\{escapeHtml\(t\.id\)\}<\/a>\$\{renderListHangup\(t, [^)]*\)\}<\/span>/);
  assert.match(readFileSync(WEB('page-console.mjs'), 'utf8'), /\.group \.hangup-mark/);
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.group tbody tr\.hung, \.group tbody tr\.hung:hover \{ background: var\(--hangup-row-bg\); \}/);
});

test('on the List a green dot is a button that opens its dialog, by mouse and keyboard (SP-884)', () => {
  const hangup = { reason: 'Free 3 hours.', move: 'A hand-run session', since: '2026-12-01T00:00:00Z', holdsUp: 0 };
  const mark = renderListHangup({ id: 'SP-1', name: 'By hand', hangup }, 'Alpha');
  assert.match(mark, /^<button type="button" class="hangup-mark hangup-open" aria-haspopup="dialog" aria-label="Needs a hand-run session: Free 3 hours\. Show the prompt">/);
  assert.match(mark, /hangup-dot hand-run/);
  assert.match(mark, /Take ticket SP-1 \(Alpha\), /);
  assert.match(readFileSync(WEB('page-tasks.mjs'), 'utf8'), /renderListHangup\(t, t\.projectName \?\? board\.projectName\)/);
});

// ── The Show filter (SP-804) ─────────────────────────────────────────────────

test('Show: Open leaves out Live, Completed keeps only the finished Live tickets, Any changes nothing; Completed is offered on a project\'s List only (SP-804)', async () => {
  const { filterByShow, readShow, renderShowFilter } = await import('./web/render.mjs');
  const columns = [
    { status: 'Queued', tickets: [{ id: 'A-1' }] },
    { status: 'Live', tickets: [{ id: 'A-2', finished: true }, { id: 'A-3', finished: false }, { id: 'A-4' }] },
  ];
  assert.deepEqual(filterByShow(columns, 'open').map((c) => c.status), ['Queued']);
  const completed = filterByShow(columns, 'completed');
  assert.deepEqual(completed.map((c) => c.status), ['Live']);
  assert.deepEqual(completed[0].tickets.map((t) => t.id), ['A-2']);
  assert.equal(filterByShow(columns, ''), columns);
  assert.equal(readShow('open'), 'open');
  assert.equal(readShow('completed'), '', 'Lanes and All Projects read Completed as Any');
  assert.equal(readShow('completed', { completedOffered: true }), 'completed');
  assert.equal(readShow('nonsense', { completedOffered: true }), '', 'an unknown value reads as Any');
  assert.doesNotMatch(renderShowFilter('', {}), /Completed/);
  assert.match(renderShowFilter('completed', { completedOffered: true }), /<option value="completed" selected>Completed<\/option>/);
});

test('Show is read from the address, so a link, reload, Back and the minute\'s redraw keep it, and a change is a new history step (SP-804)', () => {
  const draw = /async function drawProject\(([^)]*)\) \{([\s\S]*?)\n\}/.exec(pageScript())[2];
  assert.match(draw, /readShow\(new URLSearchParams\(location\.search\)\.get\('show'\), \{ completedOffered \}\)/);
  assert.match(draw, /const completedOffered = !all && view === 'list';/);
  assert.match(draw, /history\.pushState\(null, '', `\$\{at\(view, board\.project\)\}\$\{e\.target\.value \?/);
});

// ── Ticking tickets on the List and changing them together (SP-854) ─────────

test('a List row\'s checkbox names its ticket, and the headings gain a plain first column only when asked (SP-854)', () => {
  assert.equal(renderTick({ id: 'SP-12' }), '<input type="checkbox" class="tick" data-bulk data-tick="SP-12" aria-label="Select SP-12">');
  assert.match(renderTick({ id: '<b>' }), /data-tick="&lt;b&gt;" aria-label="Select &lt;b&gt;"/);
  const heads = renderSortHeadings(null, { ticks: true });
  assert.match(heads, /^<tr><th class="tick"><span class="hidden">Select<\/span><\/th><th class="id">/, 'no sort button in it');
  assert.doesNotMatch(renderSortHeadings(null), /class="tick"/);
  const app = pageScript();
  assert.match(app, /const ticks = view === 'list' && !into;/, 'the Tasks page\'s List only: not Lanes, not a project\'s Overview');
});

test('Check All is full when every open-stage ticket is ticked, half when any is, and never full with nothing to tick (SP-854)', () => {
  assert.equal(checkAllState(['a', 'b'], new Set()), 'none');
  assert.equal(checkAllState(['a', 'b'], new Set(['a'])), 'some');
  assert.equal(checkAllState(['a', 'b'], new Set(['a', 'b'])), 'all');
  assert.equal(checkAllState(['a'], new Set(['a', 'folded'])), 'all', 'a ticked ticket in a folded stage does not matter');
  assert.equal(checkAllState([], new Set(['folded'])), 'some');
  assert.equal(checkAllState([], new Set()), 'none');
});

test('the edit fields offer the ticked tickets\' project; across projects Topic and Assigned To are off and let go of what was set (SP-854)', () => {
  const of = { alpha: { operator: { id: 1, name: 'Dane' }, topics: [{ id: 3, name: 'Docs' }] }, beta: { operator: null, topics: [] } };
  const ask = (...slugs) => bulkChoices(slugs.map((project) => ({ project })), { classes: [{ key: 'type', options: [{ value: 'fix', label: 'Fix' }] }], projectOf: (s) => of[s] });
  const one = ask('alpha', 'alpha');
  assert.deepEqual(one.topic, { options: [{ value: '3', label: 'Docs' }], why: '' });
  assert.deepEqual(one.assignee.options, [{ value: '1', label: 'Dane' }, { value: BULK_NOBODY, label: 'Nobody' }]);
  assert.deepEqual(one.priority.options.map((o) => o.value), PRIORITY_ORDER);
  assert.match(ask('beta').topic.why, /no topics yet/);
  assert.deepEqual(ask('beta').assignee.options.map((o) => o.label), ['Nobody']);
  const two = ask('alpha', 'beta');
  assert.match(two.topic.why, /more than one project/);
  assert.match(two.assignee.why, /more than one project/);
  assert.equal(two.type.why + two.priority.why, '');
  const draft = { topic: '3', type: 'fix', priority: 'low', assignee: '1' };
  assert.deepEqual(keptDraft(draft, one), draft);
  assert.deepEqual(keptDraft(draft, two), { type: 'fix', priority: 'low' });
  assert.equal(renderBulkOptions(one.topic, '3'), '<option value="">—</option><option value="3" selected>Docs</option>');
  assert.match(renderBulkOptions(one.type), /^<option value="" selected>—<\/option>/);
});

test('Edit All sends only the fields set, and adds a topic to the ones the ticket has (SP-854)', () => {
  const t = { id: 'SP-1', topics: [{ id: 5 }], priority: 'high', type: 'fix' };
  assert.deepEqual(bulkBody(t, { priority: 'low' }), { priority: 'low' });
  assert.deepEqual(bulkBody(t, { topic: '3' }), { topics: [5, 3] });
  assert.deepEqual(bulkBody(t, { topic: '5' }), { topics: [5] }, 'one it already has is not doubled');
  assert.deepEqual(bulkBody(t, { type: 'feature', assignee: '1' }), { type: 'feature', assignee: 1 });
  assert.deepEqual(bulkBody(t, { assignee: BULK_NOBODY }), { assignee: null });
  assert.deepEqual(bulkBody(t, {}), {});
});

test('the result counts what was changed and names every refusal with its reason; any refusal makes it an error (SP-854)', () => {
  assert.deepEqual(bulkResult(2), { kind: 'success', text: '2 tickets were changed.' });
  assert.deepEqual(bulkResult(1), { kind: 'success', text: '1 ticket was changed.' });
  assert.deepEqual(bulkResult(1, [{ id: 'SP-2', reason: 'it moved' }]), { kind: 'error', text: '1 ticket was changed. Not changed: SP-2: it moved.' });
  assert.deepEqual(bulkResult(0, [{ id: 'SP-2', reason: 'it moved' }, { id: 'SP-3', reason: 'No.' }, { id: 'SP-4', reason: 'it moved' }]),
    { kind: 'error', text: 'No tickets were changed. Not changed: SP-2 and SP-4: it moved. Not changed: SP-3: No.' });
});

test('Edit All saves one at a time with the version drawn, carries on past a refusal, keeps the refused ticked, and holds the redraw; a page opened anew has no ticks (SP-854)', () => {
  const app = pageScript();
  const wire = /function wireBulkEdit\(\{[^)]*\}\) \{([\s\S]*?)\n\}/.exec(app)?.[1];
  assert.ok(wire);
  assert.match(wire, /await api\('PATCH', `\/tickets\/\$\{encodeURIComponent\(t\.id\)\}`, \{ \.\.\.bulkBody\(t, draft\), ifVersion: t\.version \}\);/);
  assert.match(wire, /bar\.setAttribute\('data-holds-beat', ''\);/);
  assert.match(wire, /for \(const \{ id \} of refused\) tickedIds\.add\(id\);/);
  assert.match(wire, /if \(!bar\.isConnected\) return say\(\);/, 'a page opened meanwhile is left alone');
  assert.match(app, /if \(!timed\) clearTicks\(\);/);
  assert.match(app, /const fieldsOf = \(root\) => \[\.\.\.root\.querySelectorAll\('input:not\(\.tick\), textarea, select'\)\]/, 'a focused checkbox never stops the minute\'s redraw');
});

test('one version of a ticket changed underneath is refused and the others are saved, through the same address Edit All uses (SP-854)', async () => {
  const f = await fixture();
  try {
    const rows = async () => (await f.call('GET', '/projects/alpha/board')).body.columns.flatMap((c) => c.tickets);
    const [a, b] = await rows();
    await f.call('PATCH', `/tickets/${a.id}`, { body: { name: 'Moved underneath' } });
    const draft = { priority: 'low' };
    const answers = [];
    for (const t of [a, b]) answers.push((await f.call('PATCH', `/tickets/${t.id}`, { body: { ...bulkBody(t, draft), ifVersion: t.version } })).status);
    assert.deepEqual(answers, [409, 200]);
    const after = await rows();
    assert.equal(after.find((t) => t.id === a.id).priority, a.priority);
    assert.equal(after.find((t) => t.id === b.id).priority, 'low');
  } finally { await f.cleanup(); }
});
