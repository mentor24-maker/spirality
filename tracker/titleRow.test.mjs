// The tracker page's title row, headings and tabs (docs/UI_DOCTRINE.md
// sections 4 and 5, SP-322): one 24px title per page with its buttons on the
// same row, at most three heading sizes under it, and every switch between
// views of the same thing a tab bar, never a segmented control. This reads
// the stylesheet and the page's own source and names what breaks it, so a
// toolbar drawn on a row of its own under the title fails `npm run verify`,
// on every page but Tasks (SP-362).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { declarationsOf, rootTokens } from './cssTokens.mjs';
import { PAGE_SCRIPTS, RENDER_SCRIPTS, pageScript } from './pageScripts.mjs';
import { tasksHeaderSource } from './webTestKit.mjs';
import { escapeHtml, renderTrail } from './web/render.mjs';

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const CSS = read('./web/app.css');
const SOURCES = { ...Object.fromEntries(PAGE_SCRIPTS.map((name) => [name, read(`./web/${name}`)])), ...Object.fromEntries(RENDER_SCRIPTS.map((name) => [name, read(`./web/${name}`)])) };
const declarations = declarationsOf(CSS);

/** The declarations of the rule whose selector is exactly `selector`, as { property: value }. */
function rule(selector) {
  const found = declarations.filter((d) => d.selector === selector);
  assert.ok(found.length, `app.css has no rule for ${selector}`);
  return Object.fromEntries(found.map((d) => [d.property, d.value]));
}

/**
 * The standard Tasks header (SP-732), the one place a toolbar has a row of
 * its own (SP-362), with what it must sit directly under: the title row,
 * then the Add Task box (SP-722).
 */
const TASKS_ROWS = {
  'app.mjs': /^<div class="tasks-head title-row"><h1>\$\{escapeHtml\(title\)\}<\/h1><button type="button" class="pipeline-pod"[^>]*><\/button>\$\{filed \? filedPod\(filed, uploaded\) : ''\}\$\{tabs\}<\/div>\s*\$\{renderAddTask\(\{ projects, project, projectName \}\)\}\s*\$\{filedNote\(warned, unchecked, notUploaded\)\}\s*\$\{filters \? `$/,
};

/**
 * Every toolbar in `sources` ({ file: text }) not inside an open title row,
 * as "file:line", and how many Tasks second rows were seen. A toolbar is in a
 * title row when the nearest <h1> before it (within 300 characters) is in a
 * div classed title-row and that div is still open at the toolbar: counting
 * from the row's opening tag, more <div than </div>. A row closed after its
 * h1 with the toolbar drawn under it is loose (SP-362's send-back).
 */
function looseToolbars(sources) {
  const loose = [];
  let tasksBars = 0;
  for (const [file, source] of Object.entries(sources)) {
    for (const m of source.matchAll(/<div class="toolbar(?: [\w -]*)?">/g)) {
      if (m[0] === '<div class="toolbar tasks-bar">' && Object.hasOwn(TASKS_ROWS, file)) {
        const row = source.lastIndexOf('<div class="tasks-head title-row"><h1>${escapeHtml(title)}</h1>', m.index);
        const between = source.slice(row, m.index);
        assert.ok(row !== -1 && TASKS_ROWS[file].test(between),
          `the Tasks toolbar in ${file} sits under a title row holding only the title, the Pipeline Stages pod, the Filed pod and the tabs, with only the Add Task box between`);
        tasksBars += 1;
        continue;
      }
      const h1 = source.lastIndexOf('<h1', m.index);
      const rows = h1 === -1 ? [] : [...source.slice(Math.max(0, h1 - 40), h1).matchAll(/<div class="(?:[\w-]+ )*title-row"/g)];
      const rowStart = rows.length ? Math.max(0, h1 - 40) + rows.at(-1).index : -1;
      const inside = rowStart === -1 ? '' : source.slice(rowStart, m.index);
      const open = (inside.match(/<div\b/g) || []).length - (inside.match(/<\/div>/g) || []).length;
      if (h1 === -1 || m.index - h1 > 300 || rowStart === -1 || open < 1) {
        loose.push(`${file}:${source.slice(0, m.index).split('\n').length}`);
      }
    }
  }
  return { loose, tasksBars };
}

test('the page title is 24px, weight 800, tight line height (UI_DOCTRINE 4)', () => {
  const h1 = rule('h1');
  assert.equal(h1['font-size'], 'var(--page-title-size)');
  assert.equal(h1['font-weight'], '800');
  assert.equal(h1['line-height'], 'var(--leading-tight)');
  assert.equal(rootTokens(CSS).get('--page-title-size'), 'var(--text-2xl)');
});

test('the Tasks title row draws its title at 28px, one step above every other page (UI_DOCTRINE 4, SP-727)', () => {
  assert.equal(rootTokens(CSS).get('--tasks-title-size'), '1.75rem');
  assert.equal(rule('.tasks-head:has(> .pipeline-pod) > h1')['font-size'], 'var(--tasks-title-size)');
  // Still the one title: the Pipeline Stages heading (24px) stays under it.
  assert.equal(rule('.title-row .pipeline-pod .heading')['font-size'], 'var(--text-2xl)');
  assert.equal(rootTokens(CSS).get('--page-title-size'), 'var(--text-2xl)', 'every other page keeps 24px');
});

test('the title and the toolbar share one row, buttons at the right (UI_DOCTRINE 4)', () => {
  const row = rule('.title-row');
  assert.equal(row.display, 'flex');
  assert.equal(row['justify-content'], 'space-between');
  assert.equal(row['align-items'], 'center');
  assert.equal(rule('.title-row > h1').margin, '0');
  // Every toolbar sits in the title row of the page it is on: its page's
  // <h1> is the row's first child, the toolbar its last. One exception, at
  // Dane's word (SP-362): the Tasks page's toolbar is a row under
  // its title row and the Add Task box (SP-722); the title row holds only the title and the List / Lanes / Console
  // tabs. Any other toolbar, however it is classed, still counts.
  const { loose, tasksBars } = looseToolbars(SOURCES);
  assert.deepEqual(loose, [], 'a toolbar outside a title row');
  assert.equal(tasksBars, 1, 'the filter bar row is written once, in tasksHeader (SP-732)');
});

/** tasksHeader itself, run with a mark in place of each part another function draws. */
function drawnHeader(options) {
  const source = tasksHeaderSource(pageScript());
  const parts = {
    renderTrail,
    escapeHtml,
    ADD_TASK_BUTTON: '<button class="add-task-open">Add Task</button>',
    renderAddTask: ({ project, projectName }) => `<section class="add-task" data-project="${project}" data-name="${projectName}"></section>`,
    filedPod: (filed, uploaded) => `<output class="filed-pod">${filed} ${uploaded.join()}</output>`,
    filedNote: (warned, unchecked, notUploaded) => (warned ? `<p class="filed-note">${unchecked} ${notUploaded.length}</p>` : ''),
  };
  return new Function(...Object.keys(parts), `${source}\nreturn tasksHeader;`)(...Object.values(parts))(options);
}

test('the standard Tasks header draws its rows in one order: trail and Add Task, title with pod and tabs, Add Task box, filter bar (SP-732)', () => {
  const html = drawnHeader({ step: 'List', tabs: '<nav class="tabs"></nav>', projects: [], project: 'alpha', projectName: 'Alpha', filters: '<b class="filters"></b>' });
  const order = ['<div class="trail-row"><nav class="trail"', 'class="add-task-open"', '<div class="tasks-head title-row"><h1>Tasks</h1>', 'class="pipeline-pod"', '<nav class="tabs">', '<section class="add-task" data-project="alpha" data-name="Alpha">', '<div class="toolbar tasks-bar"><b class="filters">'];
  const at = order.map((part) => html.indexOf(part));
  assert.ok(at.every((i) => i !== -1), `a part is missing: ${order.filter((_, i) => at[i] === -1)}`);
  assert.deepEqual(at.slice().sort((a, b) => a - b), at);
  // The trail starts at Tasks, a link; the page itself is its last step.
  assert.match(html, /<a href="\/tasks">Tasks<\/a><span class="sep"> &gt; <\/span><span aria-current="page">List<\/span><\/nav><button class="add-task-open">/);
  assert.doesNotMatch(html, /filed-pod|filed-note/, 'nothing filed, nothing said');
  // A filing: the pod is in the title row, before the tabs, and its warnings follow.
  const filed = drawnHeader({ step: 'Lanes', tabs: '<nav class="tabs"></nav>', projects: [], project: null, projectName: 'All Projects', filters: '', filed: 'AL-9', uploaded: ['a.png'], unchecked: true, notUploaded: [{}] });
  assert.match(filed, /<output class="filed-pod">AL-9 a\.png<\/output><nav class="tabs">/);
  assert.match(filed, /<p class="filed-note">true 1<\/p>/);
  // Nothing to filter (one ticket, SP-733): no row for it, not an empty bar.
  assert.doesNotMatch(filed, /tasks-bar/);
});

test('every Tasks page draws the standard header, and none writes a header of its own (SP-732, SP-733)', () => {
  const page = pageScript();
  const body = (name) => new RegExp(`async function ${name}\\([^\\n]*\\) \\{([\\s\\S]*?)\\n\\}\\n`).exec(page)[1];
  const steps = { drawProject: "step: view === 'lanes' ? 'Lanes' : 'List',", drawConsole: "step: 'Console',", drawTicket: "step: 'Task Details',", drawWaiting: "step: 'Waiting on You',", drawSearch: "step: 'Search'," };
  for (const [name, step] of Object.entries(steps)) {
    const draw = body(name);
    assert.equal(draw.split('tasksHeader({').length - 1, 1, `${name} draws the shared header`);
    assert.ok(draw.includes(step), `${name} names itself in the trail`);
    assert.doesNotMatch(draw, /tasks-head|tasks-bar|pipeline-status"|renderAddTask\(|filedNote\(|filedPod\(|putTrail\(/, `${name} writes part of the header itself`);
    // Drawn, then wired: the box, its Suggest side, the filed pod and the Pipeline Stages pod.
    for (const wired of ['wireAddTask(', 'wireSuggestSide(', 'wireFiledPod()', 'wirePipeline()', 'refreshPipeline()']) assert.ok(draw.includes(wired), `${name} calls ${wired}`);
  }
  // The button and the trail share a row, the button at the right.
  const row = rule('.trail-row');
  assert.equal(row.display, 'flex');
  assert.equal(row['justify-content'], 'space-between');
  assert.equal(rule('.trail-row > nav.trail').margin, '0');
});

test('a toolbar on its own row under a closed title row is loose (SP-362)', () => {
  const inRow = '<div class="title-row"><h1>Search</h1><div class="toolbar">${searchForm(q)}</div></div>';
  const under = '<div class="title-row"><h1>Search</h1></div>\n<div class="toolbar">${searchForm(q)}</div>';
  assert.deepEqual(looseToolbars({ 'page-search.mjs': inRow }).loose, []);
  assert.deepEqual(looseToolbars({ 'page-search.mjs': under }).loose, ['page-search.mjs:2']);
  // The Tasks page's second row is allowed only on the Tasks page.
  const tasksLike = '<div class="tasks-head title-row"><h1>Tasks</h1></div><div class="toolbar tasks-bar">x</div>';
  assert.deepEqual(looseToolbars({ 'page-search.mjs': tasksLike }).loose, ['page-search.mjs:1']);
});

test('headings under the title use only the three sizes, none bigger than it (UI_DOCTRINE 4)', () => {
  // The Reporting KPI pod's heading is the one h3 at the pod-heading size, as the Pipeline Stages pod's is.
  // The Console map's stage names are the other: Dane asked for them 2 points larger than the base size (SP-741).
  const allowed = new Set(['var(--text-xl)', 'var(--text-lg)', 'var(--text-base)', 'var(--text-pod-heading)', 'var(--text-map-heading)']);
  assert.equal(rule('h2')['font-size'], 'var(--text-lg)');
  assert.equal(rule('h3, h4, h5, h6')['font-size'], 'var(--text-base)');
  const wrong = declarations
    .filter((d) => d.property === 'font-size' && /(?:^|[\s>+~,])h[2-6](?:$|[\s.:,[])/.test(d.selector))
    .filter((d) => !allowed.has(d.value))
    .map((d) => `${d.selector} { font-size: ${d.value} }`);
  assert.deepEqual(wrong, []);
});

test('List / Lanes / Console and the Settings tabs are one tab bar (UI_DOCTRINE 5)', () => {
  const bar = rule('nav.tabs');
  assert.equal(bar['border-bottom'], '2px solid var(--border-strong)');
  assert.equal(bar.margin, '0 0 var(--space-5)');
  const tab = rule('nav.tabs a');
  assert.equal(tab.padding, 'var(--space-3) var(--space-5)');
  assert.equal(tab['font-size'], 'var(--text-base)');
  assert.equal(tab['font-weight'], '500');
  assert.equal(tab.color, 'var(--ink-secondary)');
  assert.equal(tab.background, 'transparent');
  const chosen = rule('nav.tabs a[aria-current]');
  assert.equal(chosen.color, 'var(--tab-selected)');
  assert.equal(chosen['font-weight'], '700');
  assert.equal(chosen['border-bottom-color'], 'var(--tab-selected)');
  assert.match(tab['border-bottom'], /^3px solid /, 'a 3px underline');
  assert.equal(rootTokens(CSS).get('--tab-selected'), '#0a74bd');
  // The segmented control is gone, and no page draws one again.
  assert.ok(!declarations.some((d) => /(?:^|[\s,])\.views\b/.test(d.selector)), 'no .views rule left in app.css');
  for (const [file, source] of Object.entries(SOURCES)) {
    assert.doesNotMatch(source, /class="views"/, `${file} draws the old segmented control`);
    for (const m of source.matchAll(/<nav class="tabs[^"]*"([^>]*)>/g)) assert.match(m[1], /aria-label="/, `${file}: a tab bar is named`);
  }
  assert.match(SOURCES['app.mjs'], /<nav class="tabs" aria-label="View">/);
  assert.match(SOURCES['page-settings.mjs'], /<nav class="tabs settings-tabs" aria-label="Settings">/);
  // SP-326: in a title row (the Tasks page's) the bar has no gap under it,
  // and as a flex item its line is only as wide as the tabs. Settings' tabs
  // stay a row of their own, outside any title row.
  assert.equal(rule('.title-row > nav.tabs').margin, '0');
  // SP-752: the Tasks tabs alone are one size up, bold and logo blue, the
  // darker tab blue on hover and focus; the shared rule is left as it is.
  const tasksTab = rule('.title-row > nav.tabs a');
  assert.equal(tasksTab['font-size'], 'var(--text-md)');
  assert.equal(tasksTab['font-weight'], '700');
  assert.equal(tasksTab.color, 'var(--brand-blue)');
  assert.equal(rule('.title-row > nav.tabs a:hover').color, 'var(--tab-selected)');
  assert.equal(rule('.title-row > nav.tabs a:focus-visible').color, 'var(--tab-selected)');
  assert.ok(CSS.indexOf('.title-row > nav.tabs a {') > CSS.indexOf('nav.tabs a[aria-current] {'), 'the Tasks tab rule comes after the chosen-tab rule so its colour wins');
  assert.equal(tab['font-size'], 'var(--text-base)', 'the shared tab rule is unchanged');
  const page = pageScript();
  const settings = page.indexOf('<nav class="tabs settings-tabs"');
  const rowOpen = page.lastIndexOf('class="title-row"', settings);
  assert.ok(page.indexOf('</div>', rowOpen) < settings, 'the Settings tabs sit under the title row, not in it');
});
