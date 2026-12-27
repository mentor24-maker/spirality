/**
 * SP-403: every filter bar on the tracker reads the same way. One project
 * picker (renderProjectPicker) on every page that has one, labelled
 * "Project:" and offering "All Projects" spelled one way; one order for the
 * controls (renderFilterBar); one word, "Any", for "no filter" on every
 * picker but Project; and one CSS look.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderProjectPicker, renderFilterBar, renderTopicPicker, renderClassFilters, ALL_PROJECTS_CHOICE } from './web/render.mjs';
import { WEB } from './webTestKit.mjs';
import { filtersLabel, filterCount, wrapped, clearSelects } from './web/page-filter-fit.mjs';
import { PAGE_SCRIPTS, RENDER_SCRIPTS } from './pageScripts.mjs';

/** The pages with a project picker (SP-403's Scope), each by the file that draws its bar. */
const PICKER_PAGES = Object.freeze({
  'List and Lanes': 'page-tasks.mjs',
  Console: 'page-console.mjs',
  Topics: 'render-topics.mjs',
  'API Usage': 'render-usage.mjs',
  Reporting: 'page-reporting.mjs',
});

/** The pages that can show every project, so offer All Projects first. */
const ALL_PROJECT_PAGES = Object.freeze(['page-tasks.mjs', 'page-console.mjs', 'page-reporting.mjs']);

const PROJECTS = [{ slug: 'alpha', name: 'Alpha' }, { slug: 'beta', name: 'Beta' }];
const SEARCH = '<form class="search" role="search"><input type="search" name="q"></form>';

const source = (file) => readFileSync(WEB(file), 'utf8');

/** Every web source file, page code and drawing both, by name. */
const webSources = () => Object.fromEntries([...PAGE_SCRIPTS, ...RENDER_SCRIPTS].map((f) => [f, source(f)]));

test('every page with a project picker draws it through the one shared renderProjectPicker; no page builds its own project <select> (SP-403)', () => {
  for (const [page, file] of Object.entries(PICKER_PAGES)) {
    assert.match(source(file), /renderProjectPicker\(/, `${page} (${file}) draws the shared picker`);
  }
  // A <select> whose options are a list of projects, built by hand. The one
  // allowed is the Add Task box's "which project does this go into" field
  // (id add-project), which is a form field, not a filter.
  const handBuilt = /<select\b([^>]*)>(?:<option[^>]*>[^<]*<\/option>)*\$\{[\w.]*projects\.map\(/g;
  for (const [file, text] of Object.entries(webSources())) {
    for (const m of text.matchAll(handBuilt)) {
      assert.match(m[1], /id="add-project"/, `${file} builds its own project picker: ${m[0].slice(0, 80)}`);
    }
  }
  assert.doesNotMatch(source('page-reporting.mjs'), /report-project/, 'Reporting\'s own picker is gone');
});

test('the project picker shows each project\'s open count and an All Projects total, and draws as before without counts (SP-689)', () => {
  const counted = [{ slug: 'alpha', name: 'Alpha <b>', open: 14 }, { slug: 'beta', name: 'Beta', open: 0 }];
  const html = renderProjectPicker(counted, 'beta', { all: true });
  assert.match(html, /<option value="">All Projects \(14\)<\/option>/);
  assert.match(html, /<option value="alpha">Alpha &lt;b&gt; \(14\)<\/option>/, 'name escaped, slug unchanged');
  assert.match(html, /<option value="beta" selected>Beta \(0\)<\/option>/);
  const partial = renderProjectPicker([{ slug: 'alpha', name: 'Alpha', open: 3 }, { slug: 'beta', name: 'Beta' }], '', { all: true });
  assert.match(partial, />All Projects<\/option>/, 'no total unless every project has a count');
  assert.match(partial, /<option value="alpha">Alpha \(3\)<\/option><option value="beta">Beta<\/option>/);
  assert.equal(renderProjectPicker(PROJECTS, '', { all: true }), renderProjectPicker(PROJECTS.map((p) => ({ ...p })), '', { all: true }));
});

test('every project picker reads "Project:" and offers "All Projects", spelled the same, where the page can show every project (SP-403)', () => {
  assert.equal(ALL_PROJECTS_CHOICE, 'All Projects', 'Title Case (UI_DOCTRINE)');
  const every = renderProjectPicker(PROJECTS, '', { all: true });
  assert.equal(every, '<label class="project-picker">Project: <select name="project"><option value="" selected>All Projects</option><option value="alpha">Alpha</option><option value="beta">Beta</option></select></label>');
  assert.match(renderProjectPicker(PROJECTS, 'beta', { all: true }), /<option value="">All Projects<\/option><option value="alpha">Alpha<\/option><option value="beta" selected>Beta<\/option>/);
  assert.doesNotMatch(renderProjectPicker(PROJECTS, 'alpha'), /All Projects|value=""/, 'a one-project page has no All Projects');
  for (const file of ALL_PROJECT_PAGES) {
    assert.match(source(file), /renderProjectPicker\([^)]*\{ all: true \}\)/, `${file} offers All Projects through the shared words`);
  }
  // Nobody spells it another way: no option, anywhere, reads "All projects" or "All Projects" by hand.
  for (const [file, text] of Object.entries(webSources())) {
    assert.doesNotMatch(text, /<option[^>]*>All [Pp]rojects/, `${file} types its own All Projects choice`);
    assert.doesNotMatch(text, /all: '/, `${file} passes its own words for All Projects`);
  }
});

test('the filter bar comes in one order: Project, the other pickers, search, then what follows (SP-403, SP-650)', () => {
  const classes = [{ key: 'type', label: 'Type', options: [{ value: 'feature', label: 'Feature' }] }];
  // The parts handed over in a scrambled order still draw in the one order.
  const html = renderFilterBar({
    after: '<div class="feature-key"></div>',
    search: SEARCH,
    pickers: [renderTopicPicker([{ id: 1, name: 'Board' }]), renderClassFilters(classes, {})],
    project: renderProjectPicker(PROJECTS, 'alpha', { all: true }),
  });
  const at = ['class="project-picker"', 'class="topic-picker"', 'class="class-filters"', 'class="search"', 'class="feature-key"'].map((c) => html.indexOf(c));
  assert.ok(at.every((i) => i !== -1), 'every part is drawn');
  assert.deepEqual(at.slice().sort((a, b) => a - b), at, 'Project first, then Topic and the class filters, search, the key');
  assert.ok(html.startsWith('<label class="project-picker">Project: '), 'the bar starts with "Project:"');
  // The Console's bar: Project, the Features key; nothing missing leaves a gap.
  assert.equal(renderFilterBar({ project: 'P', after: 'K' }), 'PK');
  assert.equal(renderFilterBar({ project: 'P', pickers: ['', 'T'], search: '' }), 'PT');
  // List, Lanes and Console all draw their bar through it.
  for (const file of ['page-tasks.mjs', 'page-console.mjs', 'page-reporting.mjs']) {
    assert.match(source(file), /renderFilterBar\(\{\s*project: renderProjectPicker\(/, `${file} draws its bar through renderFilterBar, Project first`);
  }
  // SP-650: the pod is in the title row on List, Lanes and Console, never in the bar; all three draw that row through tasksHeader (SP-732).
  assert.match(source('app.mjs'), /<h1>\$\{escapeHtml\(title\)\}<\/h1><button type="button" class="pipeline-pod"/, 'the pod in the title row');
  for (const file of ['page-tasks.mjs', 'page-console.mjs']) {
    assert.match(source(file), /main\.innerHTML = `\$\{tasksHeader\(\{/, `${file}: the shared header`);
    assert.doesNotMatch(source(file), /pod: '/, `${file}: no pod slot in the bar`);
  }
});

test('pickers that mean "no filter" all say "Any": Topic, Type, Started By, How It Ended, and Reporting\'s Type (SP-403)', () => {
  assert.match(renderTopicPicker([]), /<option value="" selected>Any<\/option>/);
  const classes = [{ key: 'type', label: 'Type', options: [] }];
  assert.match(renderClassFilters(classes, {}), /<label>Type: <select name="type"><option value="" selected>Any<\/option>/);
  const reporting = source('page-reporting.mjs');
  assert.match(reporting, /<label class="type-picker">Type: <select id="report-type"><option value="">Any<\/option>/, 'Reporting\'s Type: "Type:" and "Any", as on Tasks');
  assert.doesNotMatch(reporting, /All Types/);
});

test('every filter bar shares one look: the same label style and the same wrapping on a narrow window (SP-403)', () => {
  const css = source('app.css');
  assert.match(css, /\.project-picker, \.topic-picker, \.type-picker, \.class-filters label, form\.search label \{ font-weight: 600; display: flex; align-items: center; gap: var\(--space-3\); \}/);
  assert.match(css, /\.tasks-bar, form\.report-scope \{ flex-wrap: wrap; justify-content: flex-start; gap: var\(--space-5\) var\(--space-7\); \}/);
  assert.match(css, /\.tasks-bar \{ gap: var\(--space-3\) var\(--space-5\); font-size: var\(--text-sm\); \}/, 'the Tasks bar is tightened so Search shares the row (SP-690)');
  assert.match(css, /\.tasks-bar :is\(select, input\) \{ font-size: var\(--text-sm\); padding: var\(--space-1\) var\(--space-2\); \}/);
  assert.match(css, /\.tasks-bar form\.search input \{ width: calc\(16ch \+ 1rem\); \}/);
  assert.doesNotMatch(css, /\.toolbar \.project-picker/, 'the label look is not tied to one kind of bar');
  assert.match(source('page-tasks.mjs'), /<label for="search-q">Search:<\/label>/, 'Search reads like the pickers: "Search:"');
});

test('every filter bar sits on the filter colour with navy text, from the tokens, never a written colour (SP-691)', () => {
  const css = source('app.css');
  for (const sel of ['.tasks-bar', 'form.report-scope', 'form.usage-filter', '.waiting-filters', '.search-filters', '.doc-filters']) {
    const rule = css.split('\n').find((l) => l.startsWith('.tasks-bar, form.report-scope, form.usage-filter') && l.includes(`${sel}`) && l.includes('--table-filter-bg'));
    assert.ok(rule, `${sel} is in the rule that sets --table-filter-bg`);
    assert.match(rule, /color: var\(--table-filter-ink\)/, `${sel} text is --table-filter-ink`);
    assert.doesNotMatch(rule, /#[0-9a-f]{3,8}\b/i, 'no written-out colour');
  }
  assert.doesNotMatch(css, /\.report-head \{[^}]*--table-filter-bg/, 'Reporting\'s title row is not coloured, only its bar');
});

test('the List, Lanes, Waiting on You, Reporting and API Usage bars fit on one row at 1024 pixels by sizing alone (SP-769, Alphire UX 8.10)', () => {
  const css = source('app.css');
  // Steps 3 to 5: the smallest text, smaller gaps, and a set width for every picker, cut with an ellipsis so a long name never widens the bar.
  assert.match(css, /\.tasks-bar, form\.report-scope, \.report-head form\.report-scope, form\.usage-filter, \.waiting-filters \{ font-size: var\(--text-xs\); gap: var\(--space-2\); \}/);
  assert.match(css, /select \{ width: var\(--field-w-pick\); text-overflow: ellipsis; \}/);
  assert.match(css, /--field-w-pick: 5rem;/);
  // The default choices show whole: Project and Timeframe get a wider set width, the labels keep the small text, and Reporting's boxes take the smaller padding.
  assert.match(css, /select\[name="project"\], select\[aria-label="Project"\]\), form\.report-scope #report-timeframe \{ width: calc\(var\(--field-w-pick\) \+ 3\.5rem\); \}/);
  assert.match(css, /form\.report-scope :is\(select, input\), \.waiting-filters :is\(select, input\) \{ padding: var\(--space-1\); \}/);
  assert.match(css, /form\.usage-filter, \.waiting-filters\) label \{ font-size: var\(--text-xs\); \}/);
  // Fixed choices show whole: Status on Waiting on You at every width, Type and Started once the window is 1280 wide. At 1024 a smaller gap and box padding keep List and Lanes on one row even with a 15px page scroll bar.
  assert.match(css, /\.waiting-filters select\[name="status"\] \{ width: calc\(var\(--field-w-pick\) \+ 5rem\); \}/);
  assert.match(css, /@media \(min-width: 1280px\) \{\n  :is\(\.tasks-bar, form\.report-scope\) :is\(select\[name="type"\], #report-type, select\[name="startedBy"\]\) \{ width: calc\(var\(--field-w-pick\) \+ 4\.5rem\); \}/);
  // The rule must match something: Reporting's Type picker is found by its id, so that id has to be in the page's source.
  assert.ok(readFileSync(new URL('./web/page-reporting.mjs', import.meta.url), 'utf8').includes('id="report-type"'), 'Reporting draws the picker the widening rule names');
  assert.match(css, /\.tasks-bar \.search-filters select \{ width: auto; \}/);
  // Step 1: Search keeps room for 16 characters.
  assert.match(css, /\.tasks-bar form\.search input \{ width: calc\(16ch \+ 1rem\); \}/);
  // Step 2: the shortened labels keep their full words on hover and for a screen reader.
  const classes = [{ key: 'startedBy', label: 'Started By', options: [] }, { key: 'outcome', label: 'How It Ended', options: [] }];
  const html = renderClassFilters(classes, {});
  assert.match(html, /<label title="Started By">Started: <select name="startedBy" aria-label="Started By">/);
  assert.match(html, /<label title="How It Ended">Ended: <select name="outcome" aria-label="How It Ended">/);
  // A cut-short choice shows in full on hover.
  assert.match(source('app.mjs'), /pick\.title = pick\.selectedOptions\[0\]\?\.textContent/);
  assert.doesNotMatch(source('app.css'), /\bstyle="/);
});

test('the Filters button counts the filters in use, Clear puts every picker back to Any, and a wrapped bar is told from a centred one (SP-771, Alphire UX 8.10)', () => {
  assert.equal(filtersLabel(0), 'Filters');
  assert.equal(filtersLabel(2), 'Filters (2)');
  const pickers = [{ value: 'alpha' }, { value: '' }, { value: 'feature' }, { value: 'x', disabled: true }];
  assert.equal(filterCount(pickers), 2, 'Any and a greyed-out picker are not in use');
  clearSelects(pickers);
  assert.deepEqual(pickers.map((p) => p.value), ['', '', '', ''], 'every picker is back to Any');
  assert.equal(filterCount(pickers), 0);
  // A short label and a tall box on one row start at different heights but overlap: one row. A second row starts below the first.
  assert.equal(wrapped([{ top: 4, bottom: 28 }, { top: 0, bottom: 32 }]), false);
  assert.equal(wrapped([{ top: 0, bottom: 28 }, { top: 36, bottom: 64 }]), true);
  assert.equal(wrapped([]), false);
});

test('the Console and Search fold their pickers into the one shared Filters panel, and the panel is keyboard-reachable (SP-771)', () => {
  const fit = source('page-filter-fit.mjs');
  assert.ok(PAGE_SCRIPTS.includes('page-filter-fit.mjs'), 'the server serves the shared file');
  assert.doesNotMatch(fit, /^import /m, 'no imports, so no import cycle');
  assert.match(fit, /aria-expanded/);
  assert.match(fit, /aria-controls/);
  assert.match(fit, /e\.key !== 'Escape'/);
  assert.match(fit, /button\.focus\(\)/, 'Escape returns focus to the button');
  assert.match(fit, /document\.addEventListener\('click', outside\)/, 'a click outside closes it');
  assert.match(fit, /new ResizeObserver\(fit\)/, 'the fit is worked out again when the window changes size');
  assert.doesNotMatch(fit, /\.style\b|style=/, 'no inline style');
  // The Console folds the Project, Topic and class pickers and the Features key; Search folds all its filters (Ticket Number is inside them).
  assert.match(source('page-console.mjs'), /wireFilterFit\(\{\s*key: 'console',\s*fold: \['\.project-picker', '\.topic-picker', '\.class-filters', '\.feature-key'\]/);
  assert.match(source('page-tasks.mjs'), /wireFilterFit\(\{\s*key: 'search',\s*fold: \['\.search-filters'\]/);
  const css = source('app.css');
  assert.match(css, /\.filters-panel\[hidden\] \{ display: none; \}/);
  assert.match(css, /\.tasks-bar \.search-filters select\[name\] \{ width: auto; \}/, 'Search\'s Project picker keeps the width of its choices');
  // An id inside the Project rule's :is() made it stronger than the rule above (SP-771 rework): none may come back.
  const projectRule = css.split('\n').find((l) => l.includes('select[name="project"]') && l.includes('select[aria-label="Project"]'));
  assert.ok(projectRule, 'the Project width rule is there');
  assert.doesNotMatch(projectRule.split('{')[0].replace(/form\.report-scope #report-timeframe/, ''), /#/, 'no id in the Project width selector');
  // Escape works wherever focus is, and a redraw or a resize puts focus back.
  assert.match(fit, /document\.addEventListener\('keydown', escape\)/);
  assert.match(fit, /refocus\(focused\)/);
  // After a pick the redraw puts focus on the Filters button, which does not hold the Console's refresh; a moved focus is forgotten.
  assert.doesNotMatch(fit, /focusName/);
  assert.match(fit, /focusInPanel = panel\.contains\(e\.target\)/);
  assert.match(fit, /focusInPanel && folded\(\) && !panel\.hidden[^\n]*\n?[^\n]*button\.focus\(\)|button\.focus\(\);\n  \/\/ The window/);
  const tasks = source('page-tasks.mjs');
  assert.match(tasks, /filters-button\[aria-expanded="true"\]/, 'a ticket-lookup note closes the open panel');
  assert.match(tasks, /\.filters-panel'\)\?\.hidden !== false\) main\.querySelector\('form\.search input'\)\.focus\(\)/, 'the Search box is not focused over an open panel');
});
