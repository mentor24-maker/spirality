/**
 * Tests for the Tasks page's Add Task box and Suggest Next Tasks. One file per page (SP-352),
 * so two tickets changing two pages no longer edit one test file; what they
 * share is tracker/webTestKit.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from './store.mjs';
import { DEMO_SUGGESTIONS, DEMO_TOPICS, demoSuggest, seedDemo } from './demoData.mjs';
import { LAUNCH_ORDER, boardTasks, closestToLaunching, renderClosest, renderRelated, NEAREST_LINE, escapeHtml, redrawHold, drawnChoice, renderTitleChoices, titleModeOf, TITLE_MODES, SUGGEST_POLL_MS, moveSuggestion, suggestState, filingPlan, orderPlan, andList, suggestRunLine, renderSuggestRows, renderSuggestionInfo, suggestionFileHref, SUGGEST_TYPES, renderSuggestTypeOptions, SUGGEST_GUIDANCE_LIMIT, suggestGuidanceOver, renderSuggestShapeOptions, suggestGuidancePlaceholder, renderSuggestMap, mapTicket, suggestGuidedLine, ownRows, checklistTicket, renderEditPanel } from './web/render.mjs';
import { TYPE_LABELS } from '../lib/ticketClass.js';
import { startServer } from './server.mjs';
import { GUIDANCE_LIMIT } from './nextSuggest.mjs';
import { pageScript } from './pageScripts.mjs';
import { setBoxPick, clearBoxPick, boxPickFor, forgetBoxPick } from './web/render.mjs';
import { WEB, fixture, addTaskBox, tasksHeaderSource } from './webTestKit.mjs';

// ── A new request ────────────────────────────────────────────────────────────

test('a request filed from the page lands in Requested, unassigned, under Dane, exactly as typed, first on the board', async () => {
  const f = await fixture();
  try {
    const typed = '  Please add a thing.\n\n**not bold**\n> kept\n';
    const filed = await f.call('POST', '/projects/beta/tickets', {
      body: { name: 'Test request, please close', description: typed, status: 'Requested' },
    });
    assert.equal(filed.status, 201, filed.text);
    const back = await f.call('GET', `/tickets/${filed.body.id}`);
    assert.equal(back.status, 200);
    assert.deepEqual(
      [back.body.project, back.body.name, back.body.status, back.body.assignee, back.body.description],
      ['beta', 'Test request, please close', 'requested', null, typed],
    );
    const [created] = f.store.listEvents(filed.body.id);
    assert.deepEqual([created.field, created.to, created.actor], ['created', 'requested', f.operator.id]);
    const [first] = (await f.call('GET', '/projects/beta/board')).body.columns;
    assert.equal(first.status, 'Requested');
    assert.deepEqual(first.tickets.map((t) => t.id), [filed.body.id]);
  } finally { await f.cleanup(); }
});

test('the Add Task box on the Tasks page files into the project shown, in Requested as typed, keeps the text when refused or signed out, and is gone from the header', () => {
  const app = pageScript();
  const wire = app.slice(app.indexOf('function wireAddTask'), app.indexOf('/**', app.indexOf('function wireAddTask')));
  assert.match(wire, /api\('POST', `\/projects\/\$\{encodeURIComponent\(into\)\}\/tickets`, \{\s*name: picked, description: description\.value, status: 'Requested', \.\.\.\(priority\.value \? \{ priority: priority\.value \} : \{\}\),\s*\}\)/);
  assert.ok(!/assignee/.test(wire), 'a request is filed unassigned');
  assert.match(wire, /say\(`Not filed: \$\{err\.message\}`, 'error'\);/);
  assert.match(wire, /localStorage\.setItem\(DRAFT_KEY,/);
  assert.match(wire, /title\.value = draft\.title;\s*description\.value = draft\.description;/);
  assert.match(wire, /if \(adding\) openAddTask\(\);/, 'only the old /new address opens the box on load (SP-701)');
  assert.doesNotMatch(wire, /draft\.title \|\| draft\.description\) &&/, 'a kept draft stays in the fields but never opens the box (SP-701)');
  assert.match(wire, /drawSignIn\('You were signed out; your request was not filed\. What you typed is kept/);
  // Filed: the draft is forgotten and the page redraws, box closed, naming the new id.
  assert.match(wire, /localStorage\.removeItem\(DRAFT_KEY\);[\s\S]*await drawAgain\(\(\) => drawView\(shown == null \? null : into, view, \{ filed: ticket\.id, unchecked, uploaded, notUploaded \}\), \{ moved \}\);/);
  const draw = app.slice(app.indexOf('async function drawProject'), app.indexOf('async function copyText')) + addTaskBox(app);
  assert.match(draw, /<section class="add-task" id="add-task-pane" aria-labelledby="add-task-title" hidden>[\s\S]*?<form class="request fields"\$\{suggesting \? ' hidden' : ''\}>/, 'drawn closed, on the board and the list alike');
  assert.match(draw, /<button type="submit" class="btn btn-save submit-task">Suggest Titles<\/button>/, 'the first submit asks for titles (SP-248), and is green at every stage (SP-748)');
  assert.match(wire, /button\.textContent = asking \? 'Suggest Titles' : 'Submit Task';/, 'once a title is up for picking (or his own is typed), the button says Submit Task, in his words');
  assert.doesNotMatch(app, /File request/i, 'the old button words are gone');
  assert.match(app, /Filed <a href="\/t\/\$\{encodeURIComponent\(filed\)\}">\$\{escapeHtml\(filed\)\}<\/a>/);
  assert.match(draw, /wireAddTask\(board\.project, view, adding, boardTasks\(board\)\);/);
  assert.doesNotMatch(app, /drawNew/, 'the separate New request page is gone');
  // The old address opens the Tasks page with the box open.
  assert.match(/async function route\(\{ place = null \} = \{\}\) \{[\s\S]*?\n\}/.exec(app)[0], /\} else if \(isNew\) \{[\s\S]*?await drawTasks\(savedView\(\), \{ adding: true \}\);/);
  assert.doesNotMatch(readFileSync(WEB('index.html'), 'utf8'), /New request|href="\/new"/);
  const css = readFileSync(WEB('app.css'), 'utf8');
  const box = /section\.add-task \{([^}]*)\}/.exec(css);
  assert.ok(box, 'the Add Task box has its own rule');
  assert.match(box[1], /background: var\(--brand-blue\);/, 'the box is the logo blue, closed and open');
  assert.match(box[1], /color: var\(--ink-primary\);/, 'dark text on the blue, not white');
  assert.match(css, /section\.add-task form\.request :is\(input, textarea\) \{[^}]*background: var\(--bg-surface\);/, 'the fields stay white');
  // The status line (Filing…, Not filed: …) keeps its quiet grey and red, so it sits on white, readable on the blue.
  assert.match(css, /section\.add-task \.note:not\(:empty\) \{[^}]*background: var\(--bg-surface\);/, 'the note sits on a white pill inside the blue box');
});

test('the Add Task box takes files: the ticket is filed first, then each file goes up as itself, and the note names any that did not (SP-140)', () => {
  const app = pageScript();
  const wire = app.slice(app.indexOf('function wireAddTask'), app.indexOf('/**', app.indexOf('function wireAddTask')));
  const draw = app.slice(app.indexOf('async function drawProject'), app.indexOf('async function copyText')) + addTaskBox(app);
  assert.match(draw, /<label for="files">Files<\/label><button type="button" class="section-info files-info-open" aria-haspopup="dialog" aria-label="About Files" title="About Files">\$\{INFO_ICON\}<\/button><\/div>\s*<input id="files" type="file" multiple aria-describedby="files-info-text"><\/div>/, 'several at once; the "i" beside the label, no standing instructions (SP-719)');
  assert.match(draw, /<dialog class="[^"]*files-info"[^>]*>.*<h2 id="files-info-title">Files<\/h2>.*<p id="files-info-text">Screenshots, PDFs or notes, up to 10 MB each\. Files are not kept in the saved draft: after a reload, pick them again\.<\/p>/, 'the words, exactly, in the popup');
  const form = draw.slice(draw.indexOf('<form class="request fields"'), draw.indexOf('</form>'));
  assert.doesNotMatch(form, /class="hint"|<dialog/, 'the form shows no instructions, and the popup sits outside it, so it never submits it');
  assert.match(wire, /addEventListener\('click', \(\) => filesInfo\.showModal\(\)\);/);
  assert.match(wire, /if \(clickedOutside\(e, filesInfo\) \|\| e\.target\.closest\('button'\)\) filesInfo\.close\(\);/);
  // Filed first, then the files, one at a time; a failure is kept by name and the ticket stands.
  const filed = wire.indexOf("api('POST', `/projects/${encodeURIComponent(into)}/tickets`");
  const sent = wire.indexOf('await uploadFile(ticket.id, file);');
  assert.ok(filed > 0 && sent > filed, 'the ticket is filed before any file is sent');
  assert.match(wire, /notUploaded\.push\(\{ name: file\.name, why: err\.message \}\);/);
  assert.match(wire, /notUploaded\.push\(\{ name: file\.name, why: 'over 10 MB' \}\);/);
  assert.match(wire, /You were signed out; \$\{ticket\.id\} was filed, but \$\{file\.name\} and any files after it were not uploaded\./);
  assert.doesNotMatch(/function savedDraft[\s\S]*?\n\}/.exec(app)[0], /files/, 'the draft keeps only the text');
  // The upload is the file itself, with a type and headers only the page's own script can send.
  const up = /async function uploadFile[\s\S]*?\n\}/.exec(app)[0];
  assert.match(up, /'content-type': 'application\/octet-stream'/);
  assert.match(up, /'x-file-name': encodeURIComponent\(file\.name\)/);
  assert.match(up, /body: file,/);
  // Uploaded names ride in the filed pod; the ones that were not stay in the lasting line, each with why, escaped (SP-223).
  const pod = /function filedPod[\s\S]*?\n\}/.exec(app)[0];
  assert.match(pod, /Uploaded \$\{names\}/);
  assert.match(pod, /escapeHtml\(n\)/);
  const note = /function notUploadedNote[\s\S]*?\n\}/.exec(app)[0];
  assert.match(note, /Not uploaded: /);
  assert.match(note, /The ticket is filed without/);
  assert.match(note, /escapeHtml\(f\.name\)/);
  assert.match(app, /\$\{notUploadedNote\(notUploaded\)\}<\/p>/);
});

test('a filed task shows a larger pod centred on the Tasks heading row, above the page and out of its flow, for 3 seconds then a 1-second fade, then gone; warnings stay as a lasting line (SP-223)', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawProject'), app.indexOf('async function copyText')) + addTaskBox(app);
  // The pod sits in the heading's own row, drawn only after a filing.
  assert.match(tasksHeaderSource(app), /<div class="tasks-head title-row"><h1>\$\{escapeHtml\(title\)\}<\/h1><button type="button" class="pipeline-pod" aria-haspopup="dialog" title="Open Pipeline Status"><\/button>\$\{filed \? filedPod\(filed, uploaded\) : ''\}\$\{tabs\}<\/div>/);
  assert.match(draw, /tasksHeader\(\{[\s\S]*?\n    filed,\n    uploaded,\n    unchecked,\n    notUploaded,\n  \}\)\}/, 'what was just filed goes to the shared header');
  const pod = /function filedPod[\s\S]*?\n\}/.exec(app)[0];
  assert.match(pod, /<output class="filed-pod">Filed <a href="\/t\/\$\{encodeURIComponent\(filed\)\}">\$\{escapeHtml\(filed\)\}<\/a>/, 'the id is still a link');
  // The old line under the toolbar is drawn only for a warning, and never says Filed.
  assert.match(app, /return filed && \(unchecked \|\| notUploaded\.length\) \? `<p class="filed-note">/);
  assert.doesNotMatch(draw, /<p class="filed-note">Filed/, 'a plain success is the pod alone');
  // Off the page once faded, so it catches no clicks.
  assert.match(app, /const FILED_POD_MS = 4000;/);
  assert.match(/function wireFiledPod[\s\S]*?\n\}/.exec(app)[0], /setTimeout\(\(\) => pod\.remove\(\), FILED_POD_MS\);/);
  assert.match(draw, /wireFiledPod\(\);/);
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /\.tasks-head \{ position: relative; \}/, 'the row the pod is centred on; adds no height of its own');
  const rule = /\.filed-pod \{([^}]*)\}/.exec(css)[1];
  assert.match(rule, /position: absolute;/, 'out of the page flow: nothing moves');
  assert.match(rule, /top: 50%; left: 50%; transform: translate\(-50%, -50%\);/, 'centred on the heading row');
  assert.match(rule, /z-index: 10;/, 'drawn above the heading, toolbar and tables');
  assert.match(rule, /font-size: var\(--text-xl\);/, 'larger than the body text');
  assert.match(rule, /animation: filed-pod-fade 4s linear forwards;/);
  assert.match(css, /@keyframes filed-pod-fade \{ 0%, 75% \{ opacity: 1; \} 100% \{ opacity: 0; \} \}/, '3 seconds full, then 1 second to nothing');
});

test('the ticket page lists its attachments by name and size, each a download, a plain picture also previewed, never an SVG (SP-140)', () => {
  const app = pageScript();
  const list = /function renderAttachments[\s\S]*?\n\}/.exec(app)[0];
  assert.match(list, /href="\$\{href\}" download="\$\{escapeHtml\(a\.name\)\}">\$\{escapeHtml\(a\.name\)\}<\/a> <span class="quiet">\$\{escapeHtml\(sizeOf\(a\.size\)\)\}<\/span>/);
  assert.match(list, /PREVIEW_TYPES\.includes\(a\.type\) \? `<a class="preview"[^`]*<img src="\$\{href\}"/);
  assert.match(list, /<h2>Attachments<\/h2>/);
  assert.match(app, /const PREVIEW_TYPES = Object\.freeze\(\['image\/png', 'image\/jpeg', 'image\/gif', 'image\/webp'\]\);/);
  const ticket = app.slice(app.indexOf('async function drawTicket'), app.indexOf('wireCopyButtons();', app.indexOf('async function drawTicket')));
  assert.match(ticket, /\$\{description\}` : `\$\{description\}\s*<\/div>`\}\s*\$\{renderAttachments\(t\)\}/, 'right under the description');
});

test('the Add Task box checks the project before filing: asks "Did you mean ...?" when another fits, files where he says, never blocks on a failed check', () => {
  const app = pageScript();
  const wire = app.slice(app.indexOf('function wireAddTask'), app.indexOf('/**', app.indexOf('function wireAddTask')));
  // The check comes first, with the words as typed, and writes nothing (its server test reads the store).
  const check = wire.indexOf("api('POST', `/projects/${encodeURIComponent(slug)}/tickets/check`, {");
  const file = wire.indexOf("api('POST', `/projects/${encodeURIComponent(into)}/tickets`, {");
  assert.ok(check > 0 && file > check, 'the check is asked before the ticket is filed');
  assert.match(wire.slice(check), /^api\('POST', [^,]+, \{\s*name: picked, description: description\.value,\s*\}\)/);
  // No suggestion: files into the project shown, as before.
  assert.match(wire, /let into = slug;\s*if \(suggest\) \{/);
  // A suggestion: File in X files there; Keep in files here; closing files nothing and keeps the text.
  assert.match(wire, /const choice = await askProject\(question, suggest, pickProject\.selectedOptions\[0\]\?\.textContent\);\s*if \(choice === 'move'\) into = suggest\.slug;\s*else if \(choice !== 'keep'\) \{[^}]*busy\(false\);[^}]*return;\s*\}/);
  assert.doesNotMatch(wire.slice(wire.indexOf("else if (choice !== 'keep')"), wire.indexOf('return;', wire.indexOf("else if (choice !== 'keep')"))), /removeItem|title\.value =|description\.value =/, 'closing leaves the form and the draft as they were');
  // A failed check (anything but a sign-out) files into the project shown, and the note says so.
  assert.match(wire, /\} catch \(err\) \{\s*if \(err instanceof SignedOut\) return drawSignIn\([^)]*\);\s*unchecked = true;\s*\}/);
  assert.match(app, /const UNCHECKED_NOTE = 'The project check could not run, so it went into the project picked\.';/);
  const draw = app.slice(app.indexOf('async function drawProject'), app.indexOf('async function copyText')) + addTaskBox(app);
  assert.match(app, /\$\{unchecked \? UNCHECKED_NOTE : ''\}/);
  // Filed elsewhere: X's board opens, naming X's new ticket id.
  assert.match(wire, /const moved = openProject\(shown, into, view\);/);
  assert.match(app, /function openProject\(shown, into, view\) \{\s*if \(shown == null \|\| into === shown \|\| typeof view !== 'string'\) return false;\s*if \(view === 'console'\) \{ try \{ localStorage\.setItem\(PROJECT_KEY, into\); \}/, 'the Console remembers the project it was filed in');
  assert.match(app, /history\.pushState\(null, '', `\/\$\{view\}\/\$\{encodeURIComponent\(into\)\}`\);/);
  // The question box: the words of the ticket, File in X, Keep in the project shown, and a close.
  assert.match(draw, /<dialog class="project-check"[^>]*>\s*<form method="dialog">/);
  assert.match(draw, /Did you mean for that to be associated with project <strong class="project-name"><\/strong>\?/);
  assert.match(draw, /<button type="submit" class="btn btn-primary" value="move">File in<\/button>/);
  assert.match(draw, /<button type="submit" class="btn" value="keep">Keep in \$\{escapeHtml\(projectName\)\}<\/button>/);
  assert.match(draw, /<button type="submit" class="close" value="" aria-label="Close: file nothing">/);
  const ask = app.slice(app.indexOf('function askProject'), app.indexOf('/**', app.indexOf('function askProject')));
  assert.match(ask, /\.project-name'\)\.textContent = suggest\.name;/, 'the name goes in as text, never markup');
  assert.match(ask, /button\[value="move"\]'\)\.textContent = `File in \$\{suggest\.name\}`;/);
  assert.match(ask, /question\.returnValue = '';[\s\S]*resolve\(question\.returnValue\)[\s\S]*question\.showModal\(\);/, 'Esc or the close button answers empty: file nothing');
  assert.match(readFileSync(WEB('app.css'), 'utf8'), /dialog\.project-check \{/);
});

// ── Suggested titles in the Add Task box (SP-248) ────────────────────────────

test('the Add Task box has a Suggest a Title / Write My Own Title toggle: Suggest shows only the Description, Write My Own shows the Title too', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawProject'), app.indexOf('async function copyText')) + addTaskBox(app);
  const wire = app.slice(app.indexOf('function wireAddTask'), app.indexOf('/**', app.indexOf('function wireAddTask')));
  // The toggle, first in the form, in Title Case (docs/UI_DOCTRINE.md).
  assert.match(draw, /<div class="pane-switch">\s*<div class="title-mode" role="radiogroup" aria-label="How the Title Is Chosen">\s*<label><input type="radio" name="title-mode" value="suggest"> Suggest a Title<\/label>\s*<label><input type="radio" name="title-mode" value="own"> Write My Own Title<\/label>\s*<\/div>\s*<button type="button" class="btn btn-save suggest-switch"/);
  // The Title field sits in its own wrapper, required only while it shows.
  assert.match(draw, /<div class="own-title">\s*<label for="title">Title<\/label>\s*<input id="title" type="text" class="field-long">\s*<\/div>/);
  assert.doesNotMatch(draw, /<input id="title" type="text" required>/, 'never required while hidden: the browser would refuse the submit');
  assert.match(wire, /const typing = mode === 'own' \|\| stage === 'type';\s*ownTitle\.hidden = !typing;\s*title\.required = typing;\s*description\.required = mode === 'suggest';/);
  // The choice list and Suggest Again, both hidden until titles come back.
  assert.match(draw, /<fieldset class="title-choices" hidden>\s*<legend>Pick a Title<\/legend>\s*<div class="choices"><\/div>\s*<\/fieldset>/);
  assert.match(draw, /<button type="button" class="btn btn-save suggest-again" hidden>Suggest Again<\/button>/);
  assert.match(wire, /choices\.hidden = stage !== 'pick';/);
  assert.match(wire, /const asking = stage === 'ask' && mode === 'suggest';\s*again\.hidden = asking;\s*again\.textContent = stage === 'ask' \? 'Suggest Titles' : 'Suggest Again';/, 'Write My Own Title offers Suggest Titles beside Submit Task');
  // Opening the box puts the cursor in the first field the mode shows.
  assert.match(wire, /const firstField = \(\) => \(mode === 'own' \? title : description\);/);
  // Only the button's click, and not when the form is hidden behind the Suggest side (SP-722).
  assert.match(wire, /querySelector\('\.add-task-open'\)\.addEventListener\('click', \(\) => \{\s*openAddTask\(box\.hidden\);\s*if \(!box\.hidden && !form\.hidden\) firstField\(\)\.focus\(\);/);
  assert.doesNotMatch(wire, /contains\(document\.activeElement\)/, 'the bar focusing itself is no reason to skip the form');
  // The old New request address opens on the form even when the box was left on Suggest.
  assert.match(wire, /if \(adding\) showSuggestSide\(box, false\);/);
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /section\.add-task \[hidden\] \{ display: none; \}/, 'a hidden part stays hidden whatever else styles it');
  assert.match(css, /section\.add-task \.title-mode label:has\(input:checked\) \{/, 'the picked side of the toggle stands out');
  assert.match(css, /section\.add-task fieldset\.title-choices \{[^}]*background: var\(--bg-surface\);/, 'the choices sit on white inside the blue box');
});

test('SP-303, SP-730: the open Add Task box has a green Suggest button after the Project picker; pressed shows Suggest Next Tasks in the same box, pressed again the form; switching keeps both, and the side is kept in this browser', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawProject'), app.indexOf('async function copyText')) + addTaskBox(app);
  // One box: the button sits in its head row, after the picker when there is one.
  assert.equal((draw.match(/<section class="add-task"/g) || []).length, 1, 'one Add Task box');
  assert.match(draw, /<div class="pane-head">\s*<div class="pane-project fields">[\s\S]*?<\/div><\/div>\s*<div class="pane-priority fields"><div class="beside"><label for="add-priority">Priority<\/label>[\s\S]*?<\/div><\/div>\s*<\/div>\s*<div class="pane-switch">[\s\S]*?<button type="button" class="btn btn-save suggest-switch" aria-pressed="\$\{suggesting\}">\$\{suggestSwitchWord\(suggesting\)\}<\/button>\s*<\/div>/, 'the picker is on every page, a project\'s too (SP-723, SP-748)');
  assert.doesNotMatch(addTaskBox(app), /\$\{all \?/, 'no page is drawn without the picker');
  assert.doesNotMatch(draw, /suggest-switch[^>]*><input|<label class="suggest-switch"/, 'no checkbox left');

  assert.match(draw, /const suggesting = savedSuggestSwitch\(\);/);
  // Drawn on the side he left: the other side hidden from the first paint.
  assert.match(draw, /<form class="request fields"\$\{suggesting \? ' hidden' : ''\}>/);
  assert.match(draw, /<div class="suggest-side"\$\{suggesting \? '' : ' hidden'\}>/);
  assert.match(app, /function wireSuggestSide\(shown, view\) \{\s*wireSuggestSwitch\(\);/);
  // Kept in this browser, as the title toggle is.
  assert.match(app, /const SUGGEST_SWITCH_KEY = 'tracker-add-task-suggest';/);
  assert.match(/function savedSuggestSwitch[\s\S]*?\n\}/.exec(app)[0], /return localStorage\.getItem\(SUGGEST_SWITCH_KEY\) === '1';/);
  // Run it: each press shows the other side, says so, and keeps it.
  const kept = new Map();
  const part = () => ({ hidden: null, attributes: {}, setAttribute(k, v) { this.attributes[k] = v; }, getAttribute(k) { return this.attributes[k]; }, addEventListener(_, f) { this.press = f; } });
  const parts = { '.suggest-switch': part(), 'form.request': part(), '.suggest-side': part() };
  const box = { querySelector: (q) => parts[q] };
  const show = /function showSuggestSide\([\s\S]*?\n\}/.exec(app)[0];
  const wire = /function wireSuggestSwitch\(\) \{[\s\S]*?\n\}/.exec(app)[0];
  const word = /function suggestSwitchWord\([\s\S]*?\n\}/.exec(app)[0];
  parts['.suggest-switch'].attributes['aria-pressed'] = 'false';
  new Function('main', 'localStorage', 'SUGGEST_SWITCH_KEY', `${word}\n${show}\n${wire}\nwireSuggestSwitch();`)({ querySelector: () => box }, { setItem: (k, v) => kept.set(k, v) }, 'side');
  const state = () => [parts['.suggest-switch'].attributes['aria-pressed'], parts['form.request'].hidden, parts['.suggest-side'].hidden, kept.get('side')];
  parts['.suggest-switch'].press();
  assert.deepEqual(state(), ['true', true, false, '1']);
  // SP-748: the button names the side a press shows.
  assert.equal(parts['.suggest-switch'].textContent, 'Add Single Task', 'while Suggest Next Tasks shows, the button says how to get the form back (SP-822)');
  parts['.suggest-switch'].press();
  assert.deepEqual(state(), ['false', false, true, '0']);
  assert.equal(parts['.suggest-switch'].textContent, 'Suggest Tasks', 'while the form shows, it says Suggest Tasks');
  assert.doesNotMatch(show + wire, /innerHTML|\.value = /, 'switching wipes nothing');
});

test('SP-802: the Add Task box has a Priority dropdown beside Project, kept with the draft and filed with the task; Suggest sits right-aligned on the toggle row', () => {
  const app = pageScript();
  const wire = app.slice(app.indexOf('function wireAddTask'), app.indexOf('/**', app.indexOf('function wireAddTask')));
  assert.match(app, /<select id="add-priority"><option value="">None<\/option>\$\{PRIORITY_ORDER\.map/, 'None first, then the shared order');
  assert.match(app, /priority: PRIORITY_ORDER\.includes\(d\.priority\) \? d\.priority : ''/, 'a kept draft reads back only a known priority');
  assert.match(wire, /priority\.value = draft\.priority;/);
  assert.match(wire, /JSON\.stringify\(\{ title: title\.value, description: description\.value, priority: priority\.value \}\)/);
  assert.match(wire, /priority\.addEventListener\('change', keep\);/);
  assert.match(wire, /status: 'Requested', \.\.\.\(priority\.value \? \{ priority: priority\.value \} : \{\}\),/, 'None sends no priority');
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /section\.add-task \.pane-switch \.suggest-switch \{ margin-left: auto; \}/, 'right aligned');
  assert.match(css, /section\.add-task:has\(\.suggest-switch\[aria-pressed="true"\]\) :is\(\.title-mode, \.pane-priority\) \{ display: none; \}/, 'Priority and the toggle hide on the Suggest Next Tasks side, the button stays');
});

test('the title toggle is kept in this browser beside the draft and outlives a filing; anything but "own" reads as Suggest a Title', () => {
  const app = pageScript();
  const wire = app.slice(app.indexOf('function wireAddTask'), app.indexOf('/**', app.indexOf('function wireAddTask')));
  assert.match(app, /const TITLE_MODE_KEY = 'tracker-request-title-mode';/);
  assert.match(/function savedTitleMode[\s\S]*?\n\}/.exec(app)[0], /return titleModeOf\(localStorage\.getItem\(TITLE_MODE_KEY\)\);/);
  assert.match(wire, /let mode = savedTitleMode\(\);/);
  assert.match(wire, /mode = titleModeOf\(m\.value\);\s*try \{ localStorage\.setItem\(TITLE_MODE_KEY, mode\); \}/, 'a change of mode is kept at once');
  assert.match(wire, /for \(const m of modes\) m\.checked = m\.value === mode;/, 'the box opens on the mode it was left in');
  assert.doesNotMatch(app, /removeItem\(TITLE_MODE_KEY\)/, 'filing forgets the words, never the mode');
  assert.deepEqual(TITLE_MODES, ['suggest', 'own']);
  assert.equal(titleModeOf('own'), 'own');
  for (const kept of ['suggest', null, undefined, '', 'OWN', 'nonsense']) assert.equal(titleModeOf(kept), 'suggest', String(kept));
});

test('Suggest a Title: the first submit asks the title suggester; Write My Own Title shows Submit Task at once and files his title, with Suggest Titles beside it (his own first)', () => {
  const app = pageScript();
  const wire = app.slice(app.indexOf('function wireAddTask'), app.indexOf('/**', app.indexOf('function wireAddTask')));
  assert.match(wire, /if \(stage === 'ask' && mode === 'suggest'\) return askTitles\(\);/, 'in Suggest a Title the first submit asks, it does not file');
  assert.match(wire, /button\.textContent = asking \? 'Suggest Titles' : 'Submit Task';/, 'in Write My Own Title the button is Submit Task from the start');
  assert.match(wire, /api\('POST', `\/projects\/\$\{encodeURIComponent\(slug\)\}\/tickets\/suggest-titles`,\s*mode === 'own' \? \{ description: description\.value, title: title\.value \} : \{ description: description\.value \}\)/);
  assert.match(wire, /choiceList\.innerHTML = renderTitleChoices\(\{ own: mode === 'own' \? title\.value : null, titles \}\);\s*stage = 'pick';/);
  assert.match(wire, /again\.addEventListener\('click', \(\) => \{ keep\(\); askTitles\(\); \}\);/, 'Suggest Again asks for a fresh five; the words are not touched');
  // New words after the list is up make it stale: the button goes back to Suggest Titles.
  assert.match(wire, /if \(stage === 'pick' && \(e\.target === title \|\| e\.target === description\)\) \{\s*stage = 'ask';\s*show\(\);/);
  // Filing takes the title exactly as shown: the picked choice, or what he typed after a failure.
  assert.match(wire, /const picked = stage === 'pick' \? choiceList\.querySelector\('input\[name="title-choice"\]:checked'\)\?\.value : title\.value;/);
  // The project check still runs before filing, with the picked title.
  const check = wire.indexOf('/tickets/check`');
  assert.ok(wire.indexOf('const picked =') < check && check < wire.indexOf("status: 'Requested'"), 'picked, then checked, then filed');
});

test('a failed suggestion says why in one line and shows the Title field, and the ticket can still be filed with what he types', () => {
  const app = pageScript();
  const wire = app.slice(app.indexOf('function wireAddTask'), app.indexOf('/**', app.indexOf('function wireAddTask')));
  const failed = wire.slice(wire.indexOf('const askTitles'), wire.indexOf('choiceList.innerHTML = renderTitleChoices'));
  assert.match(failed, /if \(err instanceof SignedOut\) return drawSignIn\('You were signed out; your request was not filed\. What you typed is kept/);
  assert.match(failed, /stage = 'type';\s*show\(\);\s*say\(err instanceof Refused \? err\.message : SUGGEST_UNANSWERED, 'error'\);\s*busy\(false\);\s*title\.focus\(\);/);
  assert.doesNotMatch(failed, /title\.value =|description\.value =|removeItem/, 'nothing typed is lost');
  assert.match(app, /const SUGGEST_UNANSWERED = 'No titles could be suggested: the tracker did not answer\. Write your own title\.';/);
  // In the 'type' stage the Title field shows and is required, the button files.
  assert.match(wire, /const asking = stage === 'ask' && mode === 'suggest';[\s\S]*button\.textContent = asking \? 'Suggest Titles' : 'Submit Task';/);
});

test('renderTitleChoices: his own title first as "Keep my title", then the suggestions, the first picked, every title escaped and filed as shown', () => {
  const five = ['Add a title suggester', 'Suggest titles <b>now</b>', 'Offer five titles', 'Let the tracker name tasks', 'Show title choices'];
  const box = (html) => [...html.matchAll(/<input type="radio" name="title-choice" value="([^"]*)"( checked)?> <span>([^<]*)<\/span>/g)].map((m) => ({ value: m[1], checked: Boolean(m[2]), label: m[3] }));
  const suggestOnly = box(renderTitleChoices({ titles: five }));
  assert.deepEqual(suggestOnly.map((c) => c.value), five.map(escapeHtml));
  assert.deepEqual(suggestOnly.map((c) => c.checked), [true, false, false, false, false]);
  assert.ok(!renderTitleChoices({ titles: five }).includes('<b>'), 'a title is text, never markup');
  const own = box(renderTitleChoices({ own: '  My own "title" ', titles: five }));
  assert.equal(own.length, 6);
  assert.deepEqual(own[0], { value: escapeHtml('  My own "title" '), checked: true, label: escapeHtml('Keep my title:   My own "title" ') }, 'his title as typed, untrimmed');
  assert.equal(box(renderTitleChoices({ own: 'Offer five titles', titles: five })).length, 5, 'a suggestion that is his own title is offered once');
  assert.equal(box(renderTitleChoices({ own: '   ', titles: five })).length, 5, 'a blank title is no choice');
  assert.equal(renderTitleChoices({}), '');
});

/** A stand-in `claude` for the title suggester: plain Node that answers `body`. */
function stubClaude(dir, name, body) {
  const command = join(dir, name);
  writeFileSync(command, `#!/usr/bin/env node\nlet input = '';\nprocess.stdin.on('data', (c) => { input += c; });\nprocess.stdin.on('end', () => {\n  require('node:fs').writeFileSync(${JSON.stringify(`${command}.seen`)}, input);\n  ${body}\n});\n`);
  chmodSync(command, 0o755);
  return { command, seen: () => readFileSync(`${command}.seen`, 'utf8') };
}

test('against a stubbed suggester, the page\'s calls file the picked title: suggest, check, file; a failure answers one plain line and filing still works', async () => {
  const f = await fixture();
  const five = ['Add a title suggester', 'Suggest titles from a description', 'Offer five titles on Add Task', 'Let the tracker name tasks', 'Show title choices when adding'];
  const stubs = mkdtempSync(join(tmpdir(), 'tracker-claude-'));
  const good = stubClaude(stubs, 'good', `process.stdout.write(${JSON.stringify(five.join('\n'))});`);
  const bad = stubClaude(stubs, 'bad', `process.stdout.write('only one\\n');`);
  const serve = (claudeCommand) => startServer({ store: f.store, port: 0, claudeCommand, suggestTimeoutMs: 5000 });
  const servers = [];
  try {
    const at = async (command) => { const s = await serve(command); servers.push(s); return `http://127.0.0.1:${s.address().port}`; };
    const post = async (base, path, body) => {
      const res = await fetch(`${base}${path}`, { method: 'POST', headers: { authorization: `Bearer ${f.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
    const base = await at(good.command);
    // Suggest a Title: the description alone.
    const description = 'On the Add Task form, suggest titles from what I write.  ';
    const s1 = await post(base, '/projects/alpha/tickets/suggest-titles', { description });
    assert.equal(s1.status, 200, JSON.stringify(s1.body));
    assert.deepEqual(s1.body.titles, five);
    assert.doesNotMatch(good.seen(), /^Title:/m, 'no title sent in Suggest a Title');
    // Write My Own Title: his title travels too, and leads the list the page draws.
    const s2 = await post(base, '/projects/alpha/tickets/suggest-titles', { description, title: 'My own title' });
    assert.equal(s2.status, 200);
    assert.match(good.seen(), /^Title: My own title$/m);
    const drawn = renderTitleChoices({ own: 'My own title', titles: s2.body.titles });
    assert.ok(drawn.indexOf('Keep my title: My own title') < drawn.indexOf(five[0]));
    // Picked: the project check runs, then the ticket is filed under the pick, exactly.
    const picked = five[2];
    assert.equal((await post(base, '/projects/alpha/tickets/check', { name: picked, description })).status, 200);
    const filed = await post(base, '/projects/alpha/tickets', { name: picked, description, status: 'Requested' });
    assert.equal(filed.status, 201, JSON.stringify(filed.body));
    const back = f.store.getTicket(filed.body.id);
    assert.equal(back.name, picked);
    assert.equal(back.description, description, 'the description as typed, untrimmed');
    // A failed suggestion: one plain line for the page to show, and a typed title still files.
    const failed = await post(await at(bad.command), '/projects/alpha/tickets/suggest-titles', { description });
    assert.equal(failed.status, 502);
    assert.equal(failed.body.error, 'bad-answer');
    assert.ok(failed.body.message && !failed.body.message.includes('\n'), `one line: ${failed.body.message}`);
    assert.doesNotMatch(failed.body.message, /only one/, 'never the run\'s own output');
    const none = await post(await at(join(stubs, 'no-such-claude')), '/projects/alpha/tickets/suggest-titles', { description });
    assert.equal(none.status, 503);
    assert.match(none.body.message, /Write your own title/);
    const typed = await post(base, '/projects/alpha/tickets', { name: 'Typed after a failure', description, status: 'Requested' });
    assert.equal(typed.status, 201);
    assert.equal(f.store.getTicket(typed.body.id).name, 'Typed after a failure');
  } finally {
    for (const s of servers) await new Promise((r) => s.close(r));
    rmSync(stubs, { recursive: true, force: true });
    await f.cleanup();
  }
});

// ── Suggest Next Tasks (SP-251) ──────────────────────────────────────────────

/** The page script's Suggest Next Tasks wiring, from its first line to the next comment block. */
function suggestWire() {
  const app = pageScript();
  const start = app.indexOf('function wireSuggestNext');
  return { app, wire: app.slice(start, app.indexOf('/**', start)) };
}

/** Ask GET /projects/<slug>/suggest-next until the run is not running, at most `ms`. */
async function settledRun(f, slug, ms = 5000) {
  const until = Date.now() + ms;
  for (;;) {
    const r = await f.call('GET', `/projects/${slug}/suggest-next`);
    if (r.body?.state !== 'running' || Date.now() > until) return r;
    await new Promise((res) => setTimeout(res, 20));
  }
}

test('moveSuggestion: moving a row by drag, keyboard or dropdown puts it there and the rest close up behind it, numbers 1, 2, 3 ... with no gaps or repeats', () => {
  const rows = [0, 1, 2, 3, 4];
  // The spec's own case: pick 2 for the row at 5; it becomes 2, the old 2 to 4 become 3 to 5.
  assert.deepEqual(moveSuggestion(rows, 4, 1), [0, 4, 1, 2, 3]);
  // Drag the last to the top; then pick 2 on the top row.
  const dragged = moveSuggestion(rows, 4, 0);
  assert.deepEqual(dragged, [4, 0, 1, 2, 3]);
  assert.deepEqual(moveSuggestion(dragged, 0, 1), [0, 4, 1, 2, 3]);
  // The arrow keys: one up, one down; past either end it stays put.
  assert.deepEqual(moveSuggestion(rows, 2, 1), [0, 2, 1, 3, 4]);
  assert.deepEqual(moveSuggestion(rows, 2, 3), [0, 1, 3, 2, 4]);
  assert.deepEqual(moveSuggestion(rows, 0, -1), rows);
  assert.deepEqual(moveSuggestion(rows, 4, 5), rows);
  assert.deepEqual(moveSuggestion(rows, 9, 0), rows, 'no row there: nothing moves');
  assert.notEqual(moveSuggestion(rows, 1, 2), rows, 'a new list, the old one untouched');
  // Any run of moves leaves every row exactly once.
  let order = rows;
  for (const [from, to] of [[3, 0], [0, 4], [2, 2], [1, 3], [4, 0]]) {
    order = moveSuggestion(order, from, to);
    assert.deepEqual([...order].sort(), rows);
  }
  // And the dropdowns drawn from it read 1 to n, each row its own place.
  const html = renderSuggestRows(DEMO_SUGGESTIONS, { order, dropped: [], filed: {} });
  const selected = [...html.matchAll(/<option value="(\d)" selected>/g)].map((m) => Number(m[1]));
  assert.deepEqual(selected, [1, 2, 3, 4, 5]);
  assert.equal((html.match(/<option /g) ?? []).length, 25, 'five places offered on each of five rows');
});

test('renderSuggestRows: a handle, a place dropdown, Keep, the title, and the why and description under More; a filed row names its ticket; every word escaped', () => {
  const suggestions = [
    { title: 'Fix <b>this</b>', description: 'Line one\nline <i>two</i>', why: 'Because "so"' },
    { title: 'Second', description: '', why: '' },
  ];
  const html = renderSuggestRows(suggestions, { order: [1, 0], dropped: [0], filed: { 1: { id: 'AL-9', project: 'alpha' } } });
  const rows = html.split('</li>').filter(Boolean);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /^<li class="suggestion" data-index="1" draggable="true">/, 'drawn in the order given');
  assert.match(rows[0], /<button type="button" class="drag-handle" aria-label="Move Second: arrow keys, or drag"/);
  assert.match(rows[0], /<label class="keep"><input type="checkbox" value="keep" checked> Keep<\/label>/);
  assert.match(rows[0], /<span class="filed">Filed <a href="\/t\/AL-9">AL-9<\/a><\/span>/);
  assert.doesNotMatch(rows[0], /class="why"|suggestion-description/, 'nothing empty under More');
  assert.match(rows[1], /<label class="keep"><input type="checkbox" value="keep"> Keep<\/label>/, 'unticked stays unticked');
  // Every Keep box carries its value: one with none reads "on" against a drawn "" and holds the page's redraw for good.
  assert.equal((html.match(/<input type="checkbox"/g) || []).length, (html.match(/<input type="checkbox" value="keep"/g) || []).length);
  assert.equal(redrawHold({ fields: [{ focused: false, value: 'keep', initial: 'keep' }] }), null, 'a Keep box as drawn does not hold the redraw');
  assert.equal(redrawHold({ fields: [{ focused: false, value: 'on', initial: '' }] }), 'typing', 'what a box with no value would read');
  assert.match(rows[1], /<details class="more"><summary>More<\/summary><p class="why"><strong>Why:<\/strong> Because &quot;so&quot;<\/p><p class="suggestion-description">Line one\nline &lt;i&gt;two&lt;\/i&gt;<\/p><\/details>/);
  assert.ok(!html.includes('<b>') && !html.includes('<i>'), 'a suggestion is text, never markup');
  assert.equal(renderSuggestRows([], { order: [], dropped: [], filed: {} }), '');
});

test('renderSuggestRows: a row says whose step it is as a guess, and says nothing without a known value', () => {
  const suggestions = [{ title: 'A', whose: 'operator' }, { title: 'B', whose: 'loop' }, { title: 'C' }, { title: 'D', whose: '<b>x</b>' }];
  const rows = renderSuggestRows(suggestions, { order: [0, 1, 2, 3], dropped: [], filed: {} }).split('</li>').filter(Boolean);
  const hover = 'title="The run&#39;s guess at who does this"';
  assert.ok(rows[0].includes(`<span class="whose" ${hover}>Your Step</span>`), rows[0]);
  assert.ok(rows[1].includes(`<span class="whose" ${hover}>Loop</span>`), rows[1]);
  assert.doesNotMatch(rows[2] + rows[3], /class="whose"|<b>/);
});

test('renderSuggestRows: each row has an i that names its own suggestion, wherever the row is moved (SP-304)', () => {
  const suggestions = [{ title: 'A <one>' }, { title: 'B' }, { title: 'C' }];
  const html = renderSuggestRows(suggestions, { order: [2, 0, 1], dropped: [], filed: {} });
  const rows = html.split('</li>').filter(Boolean);
  assert.equal(rows.length, 3);
  for (const [place, index] of [[0, 2], [1, 0], [2, 1]]) {
    const i = rows[place].match(/<button type="button" class="suggestion-info-open" data-index="(\d)" aria-label="About ([^"]*)" title="About This Task"><svg [^>]*aria-hidden="true">[\s\S]*?<\/svg><\/button>/);
    assert.ok(i, `row ${place + 1} has an i button`);
    assert.equal(Number(i[1]), index, 'the i carries the suggestion\'s own index, not its place');
    assert.equal(i[2], escapeHtml(suggestions[index].title));
  }
  // Moved again, each i still names the same suggestion.
  const moved = renderSuggestRows(suggestions, { order: moveSuggestion([2, 0, 1], 0, 2), dropped: [], filed: {} });
  assert.match(moved.split('</li>')[2], /class="suggestion-info-open" data-index="2" aria-label="About C"/);
  assert.match(html, /<span class="suggestion-title">A &lt;one&gt;<\/span><button type="button" class="suggestion-info-open"/, 'the i sits beside the title');
  assert.match(html, /<details class="more"><summary>More<\/summary>/, 'the More fold stays');
});

test('renderSuggestionInfo: the title as heading, Why It Matters and Description, every word escaped (SP-304)', () => {
  const html = renderSuggestionInfo({ title: 'Fix <b>this</b> & that', why: 'Because <script>x</script> & so', description: 'Line one\nline <i>two</i>' });
  assert.match(html, /^<h2 id="suggestion-info-title">Fix &lt;b&gt;this&lt;\/b&gt; &amp; that<\/h2>/);
  assert.match(html, /<h3>Why It Matters<\/h3><p>Because &lt;script&gt;x&lt;\/script&gt; &amp; so<\/p>/);
  assert.match(html, /<h3>Description<\/h3><p>Line one\nline &lt;i&gt;two&lt;\/i&gt;<\/p>/);
  assert.ok(!/<(b|i|script)>/.test(html), 'a suggestion is text, never markup');
  assert.ok(html.indexOf('Why It Matters') < html.indexOf('Description'));
  // A section the suggestion lacks is left out; one with neither says so.
  const bare = renderSuggestionInfo({ title: 'Bare', why: '', description: 'Only this' });
  assert.doesNotMatch(bare, /Why It Matters/);
  assert.match(bare, /<h3>Description<\/h3><p>Only this<\/p>/);
  assert.match(renderSuggestionInfo({ title: 'Empty' }), /<p class="quiet">This suggestion came with nothing more to say\.<\/p>/);
  assert.equal(renderSuggestionInfo(undefined), '<h2 id="suggestion-info-title"></h2><p class="quiet">This suggestion came with nothing more to say.</p>');
});

test('renderSuggestionInfo shows About This Task, Related Tickets, Topics, Tags and Links, each only when there, every word escaped (SP-305)', () => {
  const html = renderSuggestionInfo({
    title: 'T', why: 'W', description: 'D',
    about: 'About <b>it</b> & more',
    related: [{ id: 'AL-3', name: 'The <i>board</i>' }],
    topics: ['Board <x>'], tags: ['fix&go'],
    links: [{ label: 'The <plan>', path: 'docs/PLAN.md' }, { label: 'Odd name', path: 'docs/a b#c.md' }, { label: 'Board ticket', ticket: 'AL-3' }],
  }, { repo: 'owner/app' });
  assert.match(html, /<h3>About This Task<\/h3><p>About &lt;b&gt;it&lt;\/b&gt; &amp; more<\/p>/);
  assert.match(html, /<h3>Related Tickets<\/h3><ul class="related"><li><a href="\/t\/AL-3">AL-3<\/a> The &lt;i&gt;board&lt;\/i&gt;<\/li><\/ul>/, 'a related ticket links to its page, with its name');
  assert.match(html, /<h3>Topics<\/h3><p class="chips"><span class="tag topic">Board &lt;x&gt;<\/span><\/p>/);
  assert.match(html, /<h3>Tags<\/h3><p class="chips"><span class="tag">fix&amp;go<\/span><\/p>/);
  assert.match(html, /<li><a href="https:\/\/github\.com\/owner\/app\/blob\/main\/docs\/PLAN\.md" target="_blank" rel="noopener noreferrer">The &lt;plan&gt;<\/a> <code>docs\/PLAN\.md<\/code><\/li>/, 'a file opens on GitHub at main');
  assert.match(html, /href="https:\/\/github\.com\/owner\/app\/blob\/main\/docs\/a%20b%23c\.md"/, 'each part of the path is encoded');
  assert.match(html, /<li><a href="\/t\/AL-3">Board ticket<\/a><\/li><\/ul>$/, 'a ticket link opens its page');
  assert.ok(!/<(b|i|x|plan)>/.test(html), 'text, never markup');
  const order = ['Why It Matters', 'Description', 'About This Task', 'Related Tickets', 'Topics', 'Tags', 'Links'].map((h) => html.indexOf(`<h3>${h}</h3>`));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'under the Why and the description, in this order');
  assert.ok(order.every((i) => i > 0));

  // Empty sections are left out; an older suggestion draws exactly as before.
  const old = { title: 'Old', why: 'W', description: 'D' };
  assert.equal(renderSuggestionInfo({ ...old, related: [], topics: [], tags: [], links: [], about: '' }, { repo: 'owner/app' }), renderSuggestionInfo(old));
  assert.doesNotMatch(renderSuggestionInfo(old), /About This Task|Related Tickets|Topics|Tags|Links/);

  // With no repository, a file is named but not linked; a bad path is never linked.
  const unlinked = renderSuggestionInfo({ title: 'T', links: [{ label: 'Plan', path: 'docs/PLAN.md' }] });
  assert.match(unlinked, /<li>Plan <code>docs\/PLAN\.md<\/code><\/li>/);
  assert.doesNotMatch(unlinked, /<a /);
  for (const [repo, path] of [['owner/app', '../x'], ['owner/app', '/etc/passwd'], ['owner/app', 'javascript:alert(1)'], ['owner/app', 'a//b'], ['bad repo', 'x.md'], ['owner/app/extra', 'x.md'], [null, 'x.md']]) {
    assert.equal(suggestionFileHref(repo, path), null, `${repo} ${path}`);
  }
  assert.match(renderSuggestionInfo({ title: 'T', links: [{ label: 'Up', path: '../x' }] }, { repo: 'owner/app' }), /<li>Up <code>\.\.\/x<\/code><\/li>/, 'shown as text, never a link');
});

test('the info box\'s file links use the repository the latest run answers with (SP-305)', () => {
  const { wire } = suggestWire();
  assert.match(wire, /repo = typeof latest\.repo === 'string' \? latest\.repo : null;/);
  assert.match(wire, /renderSuggestionInfo\(suggestion, \{ repo \}\)/);
});

test('Suggest Next Tasks sends the open tickets\' tags and topics and the project\'s topic and tag names, checks the answer against them, and answers the repository (SP-305)', async () => {
  const runs = [];
  const f = await fixture({ suggest: { run: async (o) => { runs.push(o); return DEMO_SUGGESTIONS.map((s) => ({ ...s })); } } });
  try {
    const topic = f.store.addTopic({ project: 'alpha', name: 'Board', actor: f.operator.id });
    f.store.changeTicket('AL-3', { actor: f.operator.id, topics: [topic.id] });
    f.store.updateProject('alpha', { repo: 'owner/app' });
    await f.call('POST', '/projects/alpha/suggest-next', { body: {} });
    const latest = await settledRun(f, 'alpha');
    assert.equal(latest.body.repo, 'owner/app');
    const input = JSON.parse(runs[0].input);
    assert.deepEqual(input.projectTopics, ['Board']);
    assert.ok(input.projectTags.includes('tracker') && input.projectTags.includes('fix'), input.projectTags.join(', '));
    assert.deepEqual(input.openTickets.find((t) => t.id === 'AL-3').topics, ['Board']);
    assert.deepEqual(input.openTickets.find((t) => t.id === 'AL-5').tags, ['tracker', 'fix']);
    const { known } = runs[0];
    assert.deepEqual(known.tickets.get('AL-3'), { id: 'AL-3', name: 'The board is missing: draw the seven columns' });
    assert.equal(known.tickets.has('AL-9'), false, 'a Live ticket is not open, so never related');
    assert.equal(known.topics.get('board'), 'Board');
    assert.equal(known.tags.get('tracker'), 'tracker');
  } finally { await f.cleanup(); }
});

test('the demo\'s suggestions carry the info box\'s fields, naming only the demo\'s own tickets, topics and tags (SP-305)', () => {
  const full = DEMO_SUGGESTIONS.filter((s) => s.about && s.related?.length && s.topics?.length && s.tags?.length && s.links?.length);
  assert.ok(full.length >= 2);
  const dir = mkdtempSync(join(tmpdir(), 'tracker-demo-sp305-'));
  const store = openStore(join(dir, 'tracker.db'));
  try {
    seedDemo(store);
    const open = new Map(store.listTickets('alpha', { open: true }).map((t) => [t.id, t.name]));
    const tags = new Set(store.listTickets('alpha').flatMap((t) => t.tags));
    for (const s of full) {
      for (const r of s.related) assert.equal(open.get(r.id), r.name, r.id);
      for (const t of s.topics) assert.ok(DEMO_TOPICS.includes(t), t);
      for (const t of s.tags) assert.ok(tags.has(t), t);
      for (const l of s.links) assert.ok(l.ticket ? open.has(l.ticket) : suggestionFileHref('o/r', l.path), JSON.stringify(l));
    }
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('suggestState keeps the order, ticks and filed tickets for the same run only; filingPlan files the kept rows not yet filed, and orders every kept one', () => {
  const fresh = suggestState(null, 't1', 4);
  assert.deepEqual(fresh, { at: 't1', order: [0, 1, 2, 3], dropped: [], filed: {} });
  const kept = { at: 't1', order: [2, 0, 3, 1], dropped: [0], filed: { 2: { id: 'AL-7', project: 'alpha' } } };
  assert.deepEqual(suggestState(kept, 't1', 4), kept);
  assert.deepEqual(suggestState(kept, 't2', 4), { ...fresh, at: 't2' }, 'a new run starts over');
  assert.deepEqual(suggestState({ ...kept, order: [0, 0, 1, 2] }, 't1', 4), fresh, 'a broken order starts over');
  assert.deepEqual(suggestState({ ...kept, order: [0, 1] }, 't1', 4), fresh, 'a different count starts over');
  assert.deepEqual(suggestState('nonsense', 't1', 4), fresh);
  // Only the kept rows, in the order shown; the one already filed is not filed again.
  assert.deepEqual(filingPlan(kept), { kept: [2, 3, 1], file: [3, 1] });
  assert.deepEqual(filingPlan({ ...kept, filed: { 1: { id: 'a', project: 'x' }, 2: { id: 'b', project: 'x' }, 3: { id: 'c', project: 'x' } } }).file, [], 'a retry after everything filed files nothing');
  assert.deepEqual(filingPlan({ ...kept, dropped: [0, 1, 2, 3] }), { kept: [], file: [] });
});

test('orderPlan orders only the kept tickets still in Requested in the project they were filed into; a started one is left alone and a deleted or moved one is gone (SP-251 review)', () => {
  const filed = { 0: { id: 'AL-1', project: 'alpha' }, 1: { id: 'AL-2', project: 'alpha' }, 2: { id: 'AL-3', project: 'alpha' }, 3: { id: 'AL-4', project: 'alpha' }, 4: { id: 'BE-5', project: 'beta' } };
  const now = {
    0: { id: 'AL-1', project: 'alpha', status: 'needs-input' },
    1: null,
    2: { id: 'AL-3', project: 'beta', status: 'requested' },
    3: { id: 'AL-4', project: 'alpha', status: 'requested' },
  };
  // Row 4 is missing from `now`: filed by this press, so ordered without a read.
  const plan = orderPlan([4, 3, 2, 1, 0], filed, now);
  assert.deepEqual([...plan.byProject], [['beta', ['BE-5']], ['alpha', ['AL-4']]]);
  assert.deepEqual(plan.leftAlone, [{ index: 0, id: 'AL-1' }]);
  assert.deepEqual(plan.gone, [{ index: 2, id: 'AL-3' }, { index: 1, id: 'AL-2' }]);
  assert.deepEqual([...orderPlan([0, 3], filed).byProject], [['alpha', ['AL-1', 'AL-4']]], 'nothing read back: all filed by this press');
  assert.deepEqual(orderPlan([9], filed).byProject.size, 0, 'a row never filed is not ordered');
  assert.equal(andList([]), '');
  assert.equal(andList(['A']), 'A');
  assert.equal(andList(['A', 'B']), 'A and B');
  assert.equal(andList(['A', 'B', 'C']), 'A, B and C');
});

test('File in This Order again, a day later, against the server: a ticket already started keeps its version, a deleted one is dropped, and the order call still works', async () => {
  const f = await fixture();
  try {
    const filed = {};
    for (const i of [0, 1, 2, 3]) {
      const r = await f.call('POST', '/projects/alpha/tickets', { body: { name: `Suggestion ${i}`, description: '', status: 'Requested' } });
      assert.equal(r.status, 201, r.text);
      filed[i] = { id: r.body.id, project: 'alpha' };
    }
    assert.equal((await f.call('POST', '/projects/alpha/tickets/order', { body: { ids: [0, 1, 2, 3].map((i) => filed[i].id) } })).status, 200);
    // Since then: intake took the first on, and the second was deleted.
    f.store.changeTicket(filed[0].id, { actor: f.loop.id, status: 'Needs your input' });
    f.store.deleteTicket(filed[1].id, { actor: f.operator.id });
    const startedVersion = f.store.getTicket(filed[0].id).version;
    // He ticks a fifth and presses again: it is filed, then the earlier ones are read back the way the page does.
    const fifth = await f.call('POST', '/projects/alpha/tickets', { body: { name: 'Suggestion 4', description: '', status: 'Requested' } });
    filed[4] = { id: fifth.body.id, project: 'alpha' };
    const now = {};
    for (const i of [0, 1, 2, 3]) {
      const r = await f.call('GET', `/tickets/${filed[i].id}`);
      if (r.status === 404) now[i] = null;
      else { assert.equal(r.status, 200, r.text); now[i] = r.body; }
    }
    const plan = orderPlan([4, 0, 1, 2, 3], filed, now);
    assert.deepEqual(plan.leftAlone.map((t) => t.id), [filed[0].id]);
    assert.deepEqual(plan.gone.map((t) => t.id), [filed[1].id]);
    const ids = plan.byProject.get('alpha');
    assert.deepEqual(ids, [filed[4].id, filed[2].id, filed[3].id]);
    // Naming the deleted one would fail the whole call: the old way, shown once.
    assert.equal((await f.call('POST', '/projects/alpha/tickets/order', { body: { ids: [filed[1].id, ...ids] } })).status, 400);
    const r = await f.call('POST', '/projects/alpha/tickets/order', { body: { ids } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.tickets.map((t) => t.place), [1, 2, 3]);
    assert.equal(f.store.getTicket(filed[0].id).version, startedVersion, 'the started ticket was not touched: a lane\'s guarded write on it still works');
  } finally { await f.cleanup(); }
});

test('suggestRunLine says a run is going or why it failed, plainly', () => {
  assert.match(suggestRunLine({ state: 'running' }), /^Reading the project for its next tasks/);
  assert.equal(suggestRunLine({ state: 'failed', message: 'Claude is not set up on this machine.' }), 'No suggestions this time: Claude is not set up on this machine.');
  assert.equal(suggestRunLine({ state: 'failed' }), 'No suggestions this time: the run failed.');
  assert.equal(suggestRunLine({ state: 'done', suggestions: [] }), '');
  assert.equal(suggestRunLine(null), '');
  assert.equal(SUGGEST_POLL_MS, 10_000, 'it checks back about every 10 seconds');
});

test('Suggest Next Tasks, against a stubbed suggester: a run answers the list; filing the kept rows in Requested and setting their order puts them in that order on the Tasks page', async () => {
  const f = await fixture({ suggest: { run: demoSuggest({ ms: 50 }) } });
  try {
    assert.equal((await f.call('GET', '/projects/alpha/suggest-next')).status, 404, 'nothing asked for yet: the box shows no list');
    const started = await f.call('POST', '/projects/alpha/suggest-next', { body: {} });
    assert.equal(started.status, 202);
    assert.equal(started.body.run.state, 'running');
    const latest = await settledRun(f, 'alpha');
    assert.equal(latest.body.state, 'done');
    assert.deepEqual(latest.body.suggestions.map((s) => s.title), DEMO_SUGGESTIONS.map((s) => s.title));

    // What the page does: drag the last to the top, untick the third shown, file the rest in order.
    let state = suggestState(null, latest.body.at, latest.body.suggestions.length);
    state.order = moveSuggestion(state.order, 4, 0);
    state.dropped = [state.order[2]];
    const plan = filingPlan(state);
    assert.equal(plan.file.length, 4);
    for (const i of plan.file) {
      const s = latest.body.suggestions[i];
      const r = await f.call('POST', '/projects/alpha/tickets', { body: { name: s.title, description: s.description, status: 'Requested' } });
      assert.equal(r.status, 201, r.text);
      state.filed[i] = { id: r.body.id, project: 'alpha' };
    }
    const ids = plan.kept.map((i) => state.filed[i].id);
    assert.equal((await f.call('POST', '/projects/alpha/tickets/order', { body: { ids } })).status, 200);
    // A retry files nothing twice.
    assert.deepEqual(filingPlan(state).file, []);

    const board = (await f.call('GET', '/projects/alpha/board')).body;
    const requested = board.columns.find((c) => c.status === 'Requested').tickets;
    const titles = plan.kept.map((i) => latest.body.suggestions[i].title);
    assert.deepEqual(requested.filter((t) => ids.includes(t.id)).map((t) => t.name), titles, 'the Requested stage lists them in the order set');
    assert.ok(!requested.some((t) => t.name === latest.body.suggestions[state.dropped[0]].title), 'the unticked one was not filed');
  } finally { await f.cleanup(); }
});

test('a ticket filed from a suggestion is marked with its run, on the ticket page and in get; the kept runs name it; a bad place files nothing', async () => {
  const f = await fixture({ suggest: { run: demoSuggest({ ms: 10 }) } });
  try {
    await f.call('POST', '/projects/alpha/suggest-next', { body: {} });
    const latest = (await settledRun(f, 'alpha')).body;
    assert.ok(Number.isInteger(latest.id), 'the latest run says its id');
    const filed = await f.call('POST', '/projects/alpha/tickets', { body: { name: latest.suggestions[1].title, status: 'Requested', suggestion: { run: latest.id, places: [2] } } });
    assert.equal(filed.status, 201, filed.text);
    const bad = await f.call('POST', '/projects/alpha/tickets', { body: { name: 'Bad', status: 'Requested', suggestion: { run: latest.id, places: [99] } } });
    assert.equal(bad.status, 400);
    assert.match(bad.body.message, /there is no number 99\. Nothing was filed\./);

    const runs = (await f.call('GET', '/projects/alpha/suggest-next/runs')).body.runs;
    assert.deepEqual(runs[0].suggestions.map((s) => s.ticket), [null, filed.body.id, null, null, null]);
    const thread = (await f.call('GET', `/tickets/${filed.body.id}/thread`)).body;
    assert.match(renderEditPanel(thread), /Filed from a Suggest Next Tasks run, [A-Z][a-z]{2} \d+, \d{4}</);
    const got = await f.door('alpha', 'get', '--task', filed.body.id);
    assert.match(got.out, /^from:     a Suggest Next Tasks run, .* \(run \d+, suggestion 2\)$/m);
  } finally { await f.cleanup(); }
});

test('Suggest Next Tasks, against a stubbed suggester that fails: the run says why, and Try Again starts another', async () => {
  let calls = 0;
  const f = await fixture({ suggest: { run: async () => { calls += 1; if (calls === 1) throw new Error('the copy could not be made'); return DEMO_SUGGESTIONS.map((s) => ({ ...s })); } } });
  try {
    await f.call('POST', '/projects/alpha/suggest-next', { body: {} });
    const failed = await settledRun(f, 'alpha');
    assert.equal(failed.body.state, 'failed');
    assert.match(suggestRunLine(failed.body), /^No suggestions this time: the run failed \(the copy could not be made\)\.$/);
    await f.call('POST', '/projects/alpha/suggest-next', { body: {} });
    assert.equal((await settledRun(f, 'alpha')).body.state, 'done', 'Try Again is just another run');
  } finally { await f.cleanup(); }
});

test('the Suggest Next Tasks box sits beside Add Task, in Title Case, and its button runs the suggester and checks back while it runs', () => {
  const { app, wire } = suggestWire();
  const draw = app.slice(app.indexOf('async function drawProject'), app.indexOf('function wireListPickers')) + addTaskBox(app) + /function renderSuggestPart[\s\S]*?\n\}/.exec(app)[0];
  // SP-303: inside the Add Task box, after its form; no box of its own.
  assert.ok(draw.indexOf('</form>', draw.indexOf('<section class="add-task"')) < draw.indexOf('<div class="suggest-part"'), 'inside the Add Task box, after the form');
  assert.ok(draw.indexOf('<div class="suggest-part"') < draw.indexOf('</section>\n    <dialog', draw.indexOf('<section class="add-task"')), 'inside the Add Task box');
  assert.doesNotMatch(draw, /<details class="suggest-next">|<summary>Suggest Next Tasks<\/summary>/, 'no separate Suggest Next Tasks bar');
  assert.match(draw, /<div class="row run-row"><label class="suggest-shape">Answer <select>\$\{renderSuggestShapeOptions\(savedSuggestShape\(project\)\)\}<\/select><\/label><label class="suggest-type">Type <select\$\{[^}]+\}>\$\{renderSuggestTypeOptions\(savedSuggestType\(project\)\)\}<\/select><\/label><label class="suggest-leave-out">.*?<\/label><button type="button" class="btn btn-primary suggest-run">Suggest Next Tasks<\/button><span class="run-note note" role="status"><\/span><\/div>/, 'before any suggestions, the run button is at the top');
  assert.match(draw, /<div class="row file-row" hidden><button type="button" class="btn btn-primary file-order">File in This Order<\/button>/);
  assert.match(draw, /wireSuggestSide\(board\.project, view\);/);
  // SP-319: with suggestions showing, the one run button moves to the right of
  // the bottom row, across from File in This Order; with none, back to the top.
  const drawRows = wire.slice(wire.indexOf('const drawRows = '), wire.indexOf('const move = '));
  assert.match(drawRows, /fileRow\.hidden = !state;\s*[\s\S]*?if \(state\) \{ if \(run\.parentNode !== fileRow\) fileRow\.append\(run\); \}\s*else if \(run\.parentNode !== runRow\) runRow\.prepend\(run\);/, 'the run button follows the file row');
  assert.match(wire, /const runRow = box\.querySelector\('\.run-row'\);/);
  assert.match(wire, /run\.textContent = latest\?\.state === 'failed' \? 'Try Again' : latest\?\.state === 'done' \? 'Suggest Again' : 'Suggest Next Tasks';/);
  // POST starts it; GET reads it, unrecorded so a finished run never redraws the whole page under him.
  assert.match(wire, /api\('POST', path, \{ \.\.\.asked, \.\.\.\(guidance\.value\.trim\(\) \? \{ guidance: guidance\.value\.trim\(\) \} : \{\}\) \}\)/);
  assert.match(wire, /const asked = shapePick\.value === 'map' \? \{ shape: 'map' \} : typePick\.value \? \{ type: typePick\.value \} : \{\};/);
  assert.match(wire, /api\('GET', path, undefined, \{ unrecorded: true \}\)/);
  assert.match(wire, /const path = `\/projects\/\$\{encodeURIComponent\(slug\)\}\/suggest-next`;/);
  assert.match(wire, /setTimeout\(async \(\) => \{[\s\S]*?\}, SUGGEST_POLL_MS\);/, 'checks back about every 10 seconds');
  assert.match(wire, /if \(!box\.isConnected\) return;/, 'a page drawn over stops checking back');
  // The page opens on the last list, on its own.
  assert.match(wire, /\/\/ On opening the page: the last list, on its own\.\s*\(async \(\) => \{\s*const latest = await read\(\);/);
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /section\.add-task \[hidden\] \{ display: none; \}/, 'the hidden side stays hidden');
  assert.doesNotMatch(css, /details\.suggest-next/, 'no rule for the old separate box');
  // SP-319: the rows lay out as rows (never un-hiding the hidden file row), Suggest Again pushed right, wrapping on a narrow window.
  assert.match(css, /section\.add-task \.suggest-next \.row:not\(\[hidden\]\) \{ display: flex; flex-wrap: wrap; gap: var\(--space-4\); align-items: center; \}/);
  assert.match(css, /section\.add-task \.suggest-next \.file-row button\.suggest-run \{ margin-left: auto; \}/);
});

test('the Suggest Next Tasks rows move by dropdown, by the arrow keys on the handle, and by dragging, all through moveSuggestion, and the state is kept for a redraw', () => {
  const { wire } = suggestWire();
  assert.match(wire, /if \(e\.target\.matches\('select\.place'\)\) move\(placeOf\(li\), Number\(e\.target\.value\) - 1\);/);
  assert.match(wire, /const to = \{ ArrowUp: from - 1, ArrowDown: from \+ 1, Home: 0, End: state\.order\.length - 1 \}\[e\.key\];/);
  assert.match(wire, /move\(from, to, true\);/, 'the keyboard keeps focus on the moved handle');
  assert.match(wire, /list\.addEventListener\('drop', /);
  assert.match(wire, /move\(from, placeOf\(li\)\);/);
  assert.match(wire, /state\.order = moveSuggestion\(state\.order, from, to\);\s*save\(\);\s*drawRows\(/);
  assert.match(wire, /state = suggestState\(savedSuggestState\(slug\), latest\.at, suggestions\.length\);/);
});

test('a run that answers while File in This Order is filing waits until filing ends, File in This Order is off while a run goes, and a Suggest run never opens the box on load (SP-701)', () => {
  const { wire } = suggestWire();
  const show = wire.slice(wire.indexOf('const show = (latest) => {'), wire.indexOf('const read = async'));
  // A finished (or failed) run never swaps suggestions and state under the filing loop: it is held.
  assert.match(show, /if \(!box\.isConnected\) return;\s*if \(filing\) \{ held = latest; return; \}\s*say\(runNote/, 'held before anything is drawn or replaced');
  assert.ok(show.indexOf('held = latest') < show.indexOf('suggestions = latest.suggestions'), 'held before the rows are replaced');
  assert.ok(show.indexOf('held = latest') < show.indexOf('state = null'), 'held before a failed run clears the state');
  // While a run is going, nothing is filed from the rows it is about to replace.
  assert.match(show, /running = latest\?\.state === 'running';\s*run\.disabled = running;[\s\S]*?fileButton\.disabled = running;/);
  const file = wire.slice(wire.indexOf("fileButton.addEventListener('click'"));
  assert.match(file, /if \(!state \|\| filing \|\| running\) return;/);
  // When filing ends, the held answer is drawn, and File in This Order stays off if it is a run still going.
  assert.match(file, /setFiling\(false\);\s*fileButton\.disabled = running;\s*run\.disabled = running;\s*\/\/[^\n]*\n\s*if \(held !== undefined\) \{\s*const latest = held;\s*held = undefined;\s*show\(latest\);\s*\} else drawRows\(\);/);
  // A failed start while filing leaves Suggest off until filing ends.
  assert.match(wire, /run\.textContent = 'Try Again';\s*run\.disabled = filing;/);
  // SP-701: a run or unfiled rows are drawn but never open the box on load; a check-back never opens a box he closed.
  assert.doesNotMatch(show, /openAddTask/, 'a check-back never opens a box he closed');
  assert.doesNotMatch(wire, /mayOpen/, 'the page load opens nothing');
  const opening = wire.slice(wire.indexOf('// On opening the page'));
  assert.doesNotMatch(opening, /openAddTask/, 'a Suggest run or unfiled rows leave the box shut');
  assert.doesNotMatch(wire, /SUGGEST_SWITCH_KEY|\.checked = true/, 'never flips the checkbox');
});

test('File in This Order files only the kept rows not yet filed, in Requested, after the project check; keeps each at once; then sets the order; a failed step says which', () => {
  const { wire } = suggestWire();
  const file = wire.slice(wire.indexOf("fileButton.addEventListener('click'"));
  assert.match(file, /const plan = filingPlan\(state\);/);
  assert.match(file, /for \(const i of plan\.file\) \{/);
  const check = file.indexOf('/tickets/check`');
  const post = file.indexOf("status: 'Requested'");
  const order = file.indexOf('/tickets/order`');
  assert.ok(check > 0 && check < post && post < order, 'checked, then filed, then ordered');
  assert.match(file, /\{ name: s\.title, description: s\.description \?\? '', status: 'Requested', \.\.\.fromRun\(\[i\]\) \}/, 'title and description as shown');
  assert.match(file, /state\.filed\[i\] = \{ id: ticket\.id, project: into \};\s*save\(\);/, 'each filed ticket is kept at once: a retry never files it again');
  assert.match(file, /for \(const i of plan\.kept\) \{\s*if \(fresh\.has\(i\) \|\| !state\.filed\[i\]\) continue;/, 'each ticket an earlier press filed is read back first');
  assert.match(file, /const order = orderPlan\(plan\.kept, state\.filed, now\);/, 'only the ones still in Requested are ordered');
  assert.match(file, /for \(const \[project, ids\] of order\.byProject\)/);
  assert.match(file, /if \(err instanceof Refused && err\.status === 404\) \{ now\[i\] = null; continue; \}/, 'a deleted ticket is gone, not a failure');
  assert.match(file, /state\.dropped = \[\.\.\.new Set\(\[\.\.\.state\.dropped, \.\.\.order\.gone\.map/, 'a gone ticket is unticked, so a later press never names it');
  assert.match(file, /so \$\{order\.leftAlone\.length === 1 \? 'its' : 'their'\} place was left alone/);
  assert.match(file, /no longer in this project \(deleted or moved\)/);
  // The project check that cannot run says so, as Add Task does.
  assert.match(file, /unchecked\.push\(s\.title\);/);
  assert.match(file, /The project check could not run for /);
  assert.doesNotMatch(file, /'the tracker did not answer\.'/, 'the words live in SUGGEST_NEXT_UNANSWERED');
  // The smaller ones: Keep and the dropdown hold still while filing; the end of filing leaves a running run's button off.
  assert.match(wire, /if \(filing\) \{ e\.target\.checked = !e\.target\.checked; return; \}/);
  assert.match(wire, /if \(filing\) \{ drawRows\(\); return; \}/);
  assert.match(file, /run\.disabled = running;/);
  assert.match(file, /Not filed: "\$\{s\.title\}"/);
  assert.match(file, /Their order was not set \(/);
  assert.match(file, /Press File in This Order again: nothing is filed twice\./);
});

test('Suggest Next Tasks by type: the route takes only the five type names, the run is given it, and the kept run remembers it (SP-544)', async () => {
  const asked = [];
  const f = await fixture({ suggest: { run: async ({ input, type }) => { asked.push([JSON.parse(input).wantedType, type]); return [{ title: 'Mend it', type }]; } } });
  try {
    const bad = await f.call('POST', '/projects/alpha/suggest-next', { body: { type: 'Banana' } });
    assert.equal(bad.status, 400, bad.text);
    assert.match(bad.body.message, /type must be one of Feature, Fix, Operational, Documentation, UX, or left out/);
    assert.deepEqual(asked, [], 'nothing was run');
    // UX is a kind of run, not a ticket type: the run starts, and the Reporting split counts it.
    const ux = await f.call('POST', '/projects/alpha/suggest-next', { body: { type: 'UX' } });
    assert.equal(ux.status, 202, ux.text);
    await settledRun(f, 'alpha');
    assert.deepEqual(asked, [['UX', 'UX']]);
    asked.length = 0;
    const split = (await f.call('GET', '/reports?project=alpha&range=all')).body.custom.suggestions.byType;
    assert.deepEqual(split.map((x) => [x.label, x.runs]), [['UX', 1]]);
    const started = await f.call('POST', '/projects/alpha/suggest-next', { body: { type: 'Fix' } });
    assert.equal(started.body.run.type, 'Fix');
    const latest = await settledRun(f, 'alpha');
    assert.deepEqual(asked, [['Fix', 'Fix']]);
    assert.equal(latest.body.type, 'Fix');
    assert.equal(suggestRunLine(latest.body), 'Suggested Fixes');
  } finally { await f.cleanup(); }
});

test('the Type picker offers Any Type and the tracker\'s own five types, with the picked one selected (SP-544)', () => {
  assert.deepEqual(SUGGEST_TYPES.map((t) => t.name), Object.values(TYPE_LABELS));
  assert.match(renderSuggestTypeOptions('UX'), /<option value="UX" selected>UX<\/option>$/);
  assert.equal(suggestRunLine({ state: 'running', type: 'UX' }).split('…')[0], 'Reading the project for its next UX improvements');
  assert.equal(suggestRunLine({ state: 'done', type: 'UX' }), 'Suggested UX Improvements');
  assert.match(renderSuggestTypeOptions(''), /^<option value="" selected>Any Type<\/option>/);
  assert.match(renderSuggestTypeOptions('Fix'), /<option value="Fix" selected>Fix<\/option>/);
});

test('the demo suggester answers only the type asked for, and no type when none is (SP-544)', async () => {
  const run = demoSuggest({ ms: 0 });
  const fixes = await run({ type: 'Fix' });
  assert.ok(fixes.length && fixes.every((s) => s.type === 'Fix'));
  assert.ok((await run({})).every((s) => !('type' in s)));
});

test('Suggest Next Tasks with guidance: trimmed into the run\'s input, kept with the run; over 1,000 characters is refused (SP-545)', async () => {
  const asked = [];
  const f = await fixture({ suggest: { run: async ({ input }) => { asked.push(JSON.parse(input).guidance); return [{ title: 'Mend it' }]; } } });
  try {
    for (const guidance of ['x'.repeat(GUIDANCE_LIMIT + 1), 7]) {
      const bad = await f.call('POST', '/projects/alpha/suggest-next', { body: { guidance } });
      assert.equal(bad.status, 400, bad.text);
    }
    assert.deepEqual(asked, [], 'nothing was run');
    const started = await f.call('POST', '/projects/alpha/suggest-next', { body: { guidance: '  focus on <b>Reporting</b>  ' } });
    assert.equal(started.body.run.guidance, 'focus on <b>Reporting</b>');
    const latest = await settledRun(f, 'alpha');
    assert.deepEqual(asked, ['focus on <b>Reporting</b>']);
    assert.equal(suggestGuidedLine(latest.body), 'Guided by: focus on <b>Reporting</b>');
    await f.call('POST', '/projects/alpha/suggest-next', { body: { guidance: '   ' } });
    const plain = await settledRun(f, 'alpha');
    assert.equal(asked[1], undefined, 'empty guidance is none');
    assert.ok(!('guidance' in plain.body));
  } finally { await f.cleanup(); }
});

test('the Guidance field: Title Case, escaped when drawn, kept per project; the run\'s guidance is set as text, never markup; over the limit is said (SP-545)', () => {
  assert.equal(SUGGEST_GUIDANCE_LIMIT, GUIDANCE_LIMIT);
  assert.equal(suggestGuidanceOver('x'.repeat(1000)), '');
  assert.match(suggestGuidanceOver('x'.repeat(1001)), /at most 1,000 characters; this is 1,001/);
  const app = pageScript();
  assert.match(app, /<label class="suggest-guidance">Guidance <textarea rows="3" placeholder="[^"]+">\$\{escapeHtml\(savedSuggestGuidance\(project\)\)\}<\/textarea>/);
  assert.match(app, /guidedBy\.textContent = suggestGuidedLine\(latest\);/);
  assert.match(app, /keepSuggestGuidance\(slug, guidance\.value\);/);
});

test('the Answer picker offers Tasks and Map; Map turns the Type picker off and the Guidance box names the subject; the choice is kept per project', () => {
  assert.match(renderSuggestShapeOptions('tasks'), /^<option value="tasks" selected>Tasks<\/option><option value="map">Map<\/option>$/);
  assert.match(renderSuggestShapeOptions('map'), /<option value="map" selected>Map<\/option>/);
  assert.match(renderSuggestShapeOptions('list'), /<option value="tasks" selected>/, 'anything else is Tasks');
  assert.match(suggestGuidancePlaceholder('map'), /subject to map/);
  const { app, wire } = suggestWire();
  assert.match(app, /const SUGGEST_SHAPE_KEY = 'tracker-suggest-next-shape';/);
  assert.match(wire, /keepSuggestShape\(slug, shapePick\.value\);[\s\S]*?typePick\.disabled = shapePick\.value === 'map';\s*guidance\.placeholder = suggestGuidancePlaceholder\(shapePick\.value\);/);
  assert.match(wire, /typePick\.disabled = running \|\| shapePick\.value === 'map';/);
});

const SAMPLE_MAP = {
  title: 'Write the map of <accounts>',
  summary: 'Half is there.',
  have: [{ name: 'Mail <b>', note: 'set up', seen: { path: 'docs/PLAN.md' } }, { name: 'Queue', note: '', seen: { ticket: 'AL-1' } }],
  missing: [{ name: 'Backups', why: 'one disk', from: 'the plan' }],
  order: ['Backups'],
  planNote: 'No plan document.',
};

test('a finished map draws Have, Missing and Suggested Order with the plan note, every word escaped, and files as one ticket holding the map', () => {
  const html = renderSuggestMap(SAMPLE_MAP, { repo: 'me/app' });
  for (const part of ['<h3>Have</h3>', '<h3>Missing</h3>', '<h3>Suggested Order</h3>', 'No plan document.']) assert.ok(html.includes(part), part);
  assert.ok(html.includes('Mail &lt;b&gt;') && !html.includes('<b>'), 'text, never markup');
  assert.ok(html.includes('https://github.com/me/app/blob/main/docs/PLAN.md') && html.includes('href="/t/AL-1"'));
  const filed = mapTicket(SAMPLE_MAP);
  assert.equal(filed.name, SAMPLE_MAP.title);
  assert.match(filed.description, /Write the map below into a document in this project's `docs\/` folder/);
  assert.match(filed.description, /## Have\n\n- Mail <b>: set up \(seen in docs\/PLAN\.md\)\n- Queue \(seen in AL-1\)/);
  assert.match(filed.description, /## Missing\n\n- Backups: one disk \(from the plan\)\n\n## Suggested Order\n\n1\. Backups/);
});

test('File as One Ticket checks the project, files one Documentation ticket in Requested, keeps it at once, and does nothing once filed', () => {
  const { wire } = suggestWire();
  const file = wire.slice(wire.indexOf("mapButton.addEventListener('click'"), wire.indexOf("guidance.addEventListener('input'"));
  assert.match(file, /if \(!map \|\| filing \|\| running \|\| mapState\.mapFiled\) return;/);
  assert.ok(file.indexOf('/tickets/check`') < file.indexOf("status: 'Requested', type: 'documentation'"), 'checked, then filed');
  assert.match(file, /filingState\.mapFiled = \{ id: ticket\.id, project: into \};\s*keepSuggestState\(slug, filingState\);/);
});

// ── The operator's own steps (SP-563) ────────────────────────────────────────

const MIXED = [
  { title: 'Sign the Mini in to the calendar', description: 'Open the calendar account.\nApprove it.', whose: 'operator' },
  { title: 'Add a backup', whose: 'loop' },
  { title: 'Paste the mail key', description: '', whose: 'operator' },
  { title: 'Show who changed a ticket' },
  { title: 'Pick the domain', description: 'Choose one.', whose: 'operator' },
];

test('the checklist takes the kept, unfiled rows marked as the operator\'s, in the order shown, one line each with its description under it (SP-563)', () => {
  const state = suggestState(null, '2026-12-11T05:30:00.000Z', MIXED.length);
  state.order = [4, 1, 0, 3, 2];
  assert.deepEqual(ownRows(MIXED, state), [4, 0, 2]);
  assert.deepEqual(ownRows(MIXED, { ...state, dropped: [0], filed: { 4: { id: 'AL-1', project: 'alpha' } } }), [2], 'unticked and filed rows stay out');
  assert.deepEqual(checklistTicket(MIXED, ownRows(MIXED, state), state.at), {
    name: 'Do my own steps from the suggestions of December 10, 2026',
    description: '- [ ] Pick the domain\n  Choose one.\n- [ ] Sign the Mini in to the calendar\n  Open the calendar account.\n  Approve it.\n- [ ] Paste the mail key',
  });
});

test('after the checklist is filed, File in This Order files only the loop rows, and the checklist takes one place (SP-563)', () => {
  const state = suggestState(null, '2026-12-10T18:00:00.000Z', MIXED.length);
  const one = { id: 'AL-9', project: 'alpha' };
  state.filed = { 0: one, 2: one, 4: one };
  const plan = filingPlan(state);
  assert.deepEqual(plan.file, [1, 3]);
  state.filed[1] = { id: 'AL-10', project: 'alpha' };
  state.filed[3] = { id: 'AL-11', project: 'alpha' };
  const waiting = { project: 'alpha', status: 'requested' };
  assert.deepEqual([...orderPlan(plan.kept, state.filed, { 0: waiting, 2: waiting, 4: waiting }).byProject], [['alpha', ['AL-9', 'AL-10', 'AL-11']]]);
  assert.equal(orderPlan(plan.kept, state.filed, { 0: { ...waiting, status: 'queued' }, 2: { ...waiting, status: 'queued' }, 4: { ...waiting, status: 'queued' } }).leftAlone.length, 1, 'named once');
  assert.deepEqual(orderPlan(plan.kept, state.filed, { 0: null, 2: null, 4: null }).gone.map((g) => g.index), [0, 2, 4], 'every row is unticked');
});

test('File My Steps as One Checklist shows with two or more of his rows, files one Requested ticket, and marks each row with it (SP-563)', () => {
  const { app, wire } = suggestWire();
  assert.match(app, /<button type="button" class="btn file-mine" hidden>File My Steps as One Checklist<\/button>/);
  assert.match(wire, /mineButton\.hidden = !state \|\| ownRows\(suggestions, state\)\.length < 2;/, 'one or none: no button');
  const mine = wire.slice(wire.indexOf("mineButton.addEventListener('click'"), wire.indexOf("fileButton.addEventListener('click'"));
  assert.match(mine, /\{ \.\.\.ticketOf, status: 'Requested', \.\.\.fromRun\(rows\) \}/);
  assert.match(mine, /for \(const i of rows\) state\.filed\[i\] = \{ id: ticket\.id, project: slug \};\s*save\(\);/);
});

test('Leave Out My Own Steps is sent with the run, kept with it across a restart of the page, and said on the run line (SP-563)', async () => {
  const asked = [];
  const f = await fixture({ suggest: { run: async ({ input, leaveOutOperator }) => { asked.push([JSON.parse(input).leaveOutOperator, leaveOutOperator]); return [{ title: 'Mend it' }]; } } });
  try {
    const bad = await f.call('POST', '/projects/alpha/suggest-next', { body: { leaveOutOperator: 'yes' } });
    assert.equal(bad.status, 400, bad.text);
    assert.deepEqual(asked, [], 'nothing was run');
    const started = await f.call('POST', '/projects/alpha/suggest-next', { body: { leaveOutOperator: true } });
    assert.equal(started.body.run.leaveOutOperator, true);
    assert.equal(suggestRunLine(started.body.run), 'Reading the project for its next tasks… This takes a few minutes; the list shows here when it is done. Your own steps are left out.');
    const latest = await settledRun(f, 'alpha');
    assert.deepEqual(asked, [[true, true]]);
    assert.equal(suggestRunLine(latest.body), 'Your own steps were left out.');
    await f.call('POST', '/projects/alpha/suggest-next', { body: {} });
    const plain = await settledRun(f, 'alpha');
    assert.deepEqual(asked[1], [undefined, undefined], 'unticked: as before');
    assert.ok(!('leaveOutOperator' in plain.body));
  } finally { await f.cleanup(); }
  const { app, wire } = suggestWire();
  assert.match(app, /const SUGGEST_LEAVE_KEY = 'tracker-suggest-next-leave-out';/);
  assert.match(app, /<input type="checkbox" value="leave-out"\$\{savedSuggestLeaveOut\(project\) \? ' checked' : ''\}/, 'drawn ticked after a reload');
  assert.match(wire, /if \(shapePick\.value !== 'map' && leaveOut\.checked\) asked\.leaveOutOperator = true;/);
  assert.match(wire, /keepSuggestLeaveOut\(slug, leaveOut\.checked\);/);
});

test('every render.mjs helper that page-add-task.mjs calls is imported there (SP-669: a missing import blanked Board, List and the Console for one project)', async () => {
  const src = readFileSync(WEB('page-add-task.mjs'), 'utf8');
  const imported = src.match(/import \{([^}]*)\} from '\.\/render\.mjs';/)[1].split(',').map((n) => n.trim());
  const declared = new Set([...src.matchAll(/^(?:export )?(?:async )?function (\w+)/gm)].map((m) => m[1]));
  const exported = Object.keys(await import('./web/render.mjs'));
  for (const name of exported) {
    if (declared.has(name) || imported.includes(name)) continue;
    assert.doesNotMatch(src, new RegExp(`(?<![\\w.])${name}\\(`), `${name} is called in page-add-task.mjs but never imported from render.mjs`);
  }
});

test('a restored Add Task draft is what the fields were drawn with, so the Console beat does not read it as typing (SP-669)', () => {
  const wire = readFileSync(WEB('page-add-task.mjs'), 'utf8');
  assert.match(wire, /title\.defaultValue = draft\.title;\s*description\.defaultValue = draft\.description;/);
  // The beat compares value with defaultValue (fieldsOf); equal means not typing.
  assert.equal(redrawHold({ fields: [{ focused: false, value: 'a draft', initial: 'a draft' }] }), null);
});

test('a restored priority is what the dropdown was drawn with, so the beat does not read it as typing (SP-802)', () => {
  const wire = readFileSync(WEB('page-add-task.mjs'), 'utf8');
  assert.match(wire, /priority\.value = draft\.priority;\s*for \(const o of priority\.options\) o\.defaultSelected = o\.selected;/);
  // The beat's own reading of a dropdown whose restored option is marked as drawn.
  const options = [{ value: '', defaultSelected: false }, { value: 'urgent', defaultSelected: true }];
  assert.equal(redrawHold({ fields: [{ focused: false, value: 'urgent', initial: drawnChoice(options) }] }), null);
  assert.equal(redrawHold({ fields: [{ focused: false, value: 'urgent', initial: drawnChoice(options.map((o) => ({ ...o, defaultSelected: false }))) }] }), 'typing');
});

test('the Console keeps its filing warnings across the beat, opens the box for /new, and the beat waits while the Suggest side has focus (SP-669)', () => {
  const con = readFileSync(WEB('page-console.mjs'), 'utf8');
  assert.match(con, /else if \(!refreshing\) lastWarning = \{ unchecked: false, notUploaded: \[\] \};/);
  assert.match(con, /\n    warned,\n    unchecked: lastWarning\.unchecked,\n    notUploaded: lastWarning\.notUploaded,\n  \}\)\}/);
  assert.match(con, /wireAddTask\(pickedProject \|\| null, 'console', adding, /);
  assert.match(readFileSync(WEB('page-tasks.mjs'), 'utf8'), /return drawConsole\(\{ adding: opts\.adding \}\);/);
  assert.match(readFileSync(WEB('app.mjs'), 'utf8'), /busy: Boolean\(main\.querySelector\('\[data-holds-beat\]'\)\)/);
});

test('the beat waits only while the Add Task box is past its first step or a row is being moved, never for focus alone (SP-669)', () => {
  const wire = readFileSync(WEB('page-add-task.mjs'), 'utf8');
  assert.doesNotMatch(readFileSync(WEB('app.mjs'), 'utf8'), /focus-within/);
  assert.match(wire, /form\.toggleAttribute\('data-holds-beat', stage !== 'ask'\)/);
  assert.match(wire, /list\.setAttribute\('data-holds-beat', ''\)/);
  assert.equal(redrawHold({ busy: true }), 'busy');
  assert.equal(redrawHold({ dialog: true, busy: true }), 'dialog');
});

test('the green Add Task button opens and shuts the box and says which it is; the page opening it moves no focus, so the Console keeps ticking (SP-669, SP-722)', () => {
  const app = pageScript();
  const draw = addTaskBox(app);
  // SP-732: the button is on the trail's row in the shared header, the box it controls under the title row.
  assert.match(app, /const ADD_TASK_BUTTON = '<button type="button" class="btn btn-save add-task-open" aria-expanded="false" aria-controls="add-task-pane">Add Task<\/button>';/);
  assert.match(tasksHeaderSource(app), /<div class="trail-row">\$\{renderTrail\([^\n]*\)\}\$\{ADD_TASK_BUTTON\}<\/div>/);
  assert.match(draw, /<section class="add-task" id="add-task-pane"[^>]* hidden>/);
  const open = /function openAddTask[\s\S]*?\n\}/.exec(app)[0];
  assert.match(open, /box\.hidden = !open;\s*main\.querySelector\('\.add-task-open'\)\.setAttribute\('aria-expanded', String\(open\)\);/);
  assert.doesNotMatch(open, /focus/);
  const place = /function keepPlace\(\) \{[\s\S]*?\n\}/.exec(app)[0];
  assert.match(place, /const adding = main\.querySelector\('section\.add-task'\)\?\.hidden === false;[\s\S]*restore\(\) \{[\s\S]*openAddTask\(adding\);/, 'a redraw puts it back as he had it');
  assert.doesNotMatch(app, /<summary>Add Task/, 'no blue bar');
});

// ── The nearest-to-launch order (SP-721) ──

test('closestToLaunching: nearest to launch first, newest update first inside a status, at most seven, never Live, one project when picked (SP-721)', () => {
  const at = (n) => new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString();
  const task = (id, status, n, project = 'alpha') => ({ id, name: id, status, updatedAt: at(n), project });
  const one = [...LAUNCH_ORDER].reverse().map((s, i) => task(s, s, i));
  assert.deepEqual(LAUNCH_ORDER, ['Ready to launch', 'In review', 'Rework', 'Building', 'Queued', 'Needs your input', 'Requested']);
  assert.deepEqual(closestToLaunching([...one, task('L', 'Live', 99)], { most: 99 }).map((t) => t.id), [...LAUNCH_ORDER], 'every open status in order, no Live');
  assert.equal(closestToLaunching(one).length, 7);
  const mixed = [task('old', 'Queued', 1), task('new', 'Queued', 9), task('theirs', 'In review', 1, 'beta')];
  assert.deepEqual(closestToLaunching(mixed).map((t) => t.id), ['theirs', 'new', 'old']);
  assert.deepEqual(closestToLaunching(mixed, { project: 'alpha' }).map((t) => t.id), ['new', 'old']);
  assert.deepEqual(mixed.map((t) => t.id), ['old', 'new', 'theirs'], 'the page\'s own list is not reordered');
});

test('boardTasks reads both boards, and an All Projects Live column with only a count adds nothing (SP-721)', async () => {
  assert.deepEqual(boardTasks({ columns: [{ status: 'Queued', tickets: [{ id: 'A-1' }] }, { status: 'Live', count: 4, tickets: [] }] }), [{ id: 'A-1', status: 'Queued' }]);
  const f = await fixture();
  try {
    const every = closestToLaunching(boardTasks((await f.call('GET', '/all-projects/board')).body), { most: 99 });
    assert.ok(new Set(every.map((t) => t.project)).size > 1 && every.every((t) => t.projectName && t.updatedAt), 'the fields the list needs');
    const map = (await f.call('GET', '/in-flight')).body.tickets.filter((t) => t.status !== 'Live');
    assert.deepEqual(closestToLaunching(map, { most: 99 }).map((t) => t.id).sort(), every.map((t) => t.id).sort(), 'the Console\'s own answer holds the same open tasks');
  } finally { await f.cleanup(); }
});

test('renderClosest: the id links to the ticket, the project is named only in All Projects, every word is escaped, and none says so (SP-721)', () => {
  const rows = [{ id: 'AL-1', name: 'Use <b> & more', status: 'In review', project: 'alpha', projectName: 'A & B' }];
  const html = renderClosest(rows, { named: true });
  assert.match(html, /<a href="\/t\/AL-1">AL-1<\/a> <span class="name">Use &lt;b&gt; &amp; more<\/span> <span class="where">A &amp; B · In review<\/span>/);
  assert.doesNotMatch(renderClosest(rows), /A &amp; B/);
  assert.equal(renderClosest([]), '<p>No open tasks.</p>');
});

test('after a filing the project picker stays locked until the page is drawn again, and the shared About box is wired once however often the pick changes (SP-722)', () => {
  const { wire } = suggestWire();
  assert.match(wire, /const redrawFiled = async \(\) => \{\s*pick\.disabled = true;\s*try \{\s*clearBoxPick\(\);\s*const moved = openProject\(shown, slug, view\);\s*await drawAgain\(\(\) => drawView\(shown == null \? null : slug, view\), \{ moved \}\);\s*\} finally \{ pick\.disabled = false; \}\s*\};/);
  assert.equal(wire.match(/await redrawFiled\(\);/g).length, 3, 'the map, the checklist and File in This Order');
  assert.equal(wire.match(/drawAgain\(/g).length, 1, 'no filing redraws around the lock');
  assert.match(wire, /info\.onclick = /);
  assert.match(wire, /info\.onclose = /);
  assert.doesNotMatch(wire, /info\.addEventListener\(/, 'a listener added per pick would pile up');
});

test('a ticket and a search draw themselves again after a filing, so he stays where he was, and the list beside the form keeps to the ticket\'s project (SP-733)', () => {
  const app = pageScript();
  assert.match(/function drawView\([\s\S]*?\n\}/.exec(app)[0], /^function drawView\(slug, view, opts\) \{\s*if \(typeof view === 'function'\) return view\(opts\);/);
  // The ticket: its own project, and whatever is typed on the ticket carried over the redraw.
  const ticket = /async function drawTicket\([\s\S]*?\n\}\n/.exec(app)[0];
  assert.match(ticket, /const again = \(opts\) => drawTicket\(t\.id, null, panel\?\.typed\(\) \?\? null, opts\);\s*wireAddTask\(t\.project, again, false, null, t\.id\);\s*wireSuggestSide\(t\.project, again\);/);
  assert.ok(ticket.indexOf('wireEditPanel(t)') < ticket.indexOf('const again ='));
  assert.match(app, /return \{\s*typed,/);
  assert.match(ticket, /location\.hash === '#comments' && !refreshing && !filed/, 'a filing is not scrolled past');
  // Search: the Project filter's project, or the box asks.
  const search = /async function drawSearch\([\s\S]*?\n\}\n/.exec(app)[0];
  assert.match(search, /const again = \(opts\) => drawSearch\(params, opts\);\s*wireAddTask\(within\?\.slug \?\? null, again, false\);\s*wireSuggestSide\(within\?\.slug \?\? null, again\);/);
  // A page that read no board narrows the every-project list to its own project.
  assert.match(app, /closestToLaunching\(known, \{ project: pick\.value \|\| null \}\)/);
  // A one-project board's tickets carry no project: stamp them with the page's, and read every project's board on opening so another pick has tasks (SP-748).
  assert.match(app, /let known = tasks \? tasks\.map\(\(t\) => \(\{ \.\.\.t, project: t\.project \?\? shown \}\)\) : lastTasks;/);
  assert.match(app, /box\.addEventListener\('pane-open', async \(\) => \{\s*search\(\);\s*if \(tasks && shown == null\) return;/);
  const one = [{ id: 'A1', status: 'Queued', updatedAt: '2026-01-01' }, { id: 'A2', status: 'Building', updatedAt: '2026-01-01' }].map((t) => ({ ...t, project: t.project ?? 'alpha' }));
  assert.deepEqual(closestToLaunching(one, { project: 'alpha' }).map((t) => t.id), ['A2', 'A1']);
  assert.deepEqual(closestToLaunching(one, { project: 'beta' }), []);
});

test('the open box has a heading, an × and a Close that shut it as the Add Task button does, 16px labels, and a submit button green at every stage (SP-730, SP-748)', () => {
  const app = pageScript();
  const draw = addTaskBox(app);
  assert.match(draw, /<section class="add-task" id="add-task-pane" aria-labelledby="add-task-title" hidden>\s*<div class="task-columns">\s*<div class="task-main">\s*<div class="pane-title"><h2 id="add-task-title">Add Task\(s\)<\/h2><button type="button" class="close pane-close" aria-label="Close" title="Close">×<\/button><\/div>/);
  // At the foot of the box, after both sides, so it is there whichever shows.
  assert.match(draw, /<div class="suggest-side"[\s\S]*?<div class="pane-foot"><button type="button" class="btn btn-save pane-close">Close<\/button><\/div>\s*<\/section>/);
  const wire = app.slice(app.indexOf('function wireAddTask'), app.indexOf('/**', app.indexOf('function wireAddTask')));
  assert.match(wire, /for \(const shut of box\.querySelectorAll\('\.pane-close'\)\) \{\s*shut\.addEventListener\('click', \(\) => \{\s*openAddTask\(false\);\s*main\.querySelector\('\.add-task-open'\)\.focus\(\{ preventScroll: true \}\);/);
  assert.doesNotMatch(wire, /classList\.toggle\('btn-(save|primary)'/, 'the submit button is green at every stage (SP-748)');
  const css = readFileSync(WEB('app.css'), 'utf8');
  assert.match(css, /section\.add-task \.pane-title button\.close \{[^}]*font-size: var\(--text-2xl\); font-weight: 700;/, 'the box\'s own × is larger and bold (SP-748)');
  assert.match(css, /\.btn\.add-task-open \{ font-size: var\(--text-md\); \}/);
  assert.match(css, /section\.add-task :is\(label, legend\) \{ font-size: var\(--text-md\); \}/);
});

test('the Project dropdown wears a 3px green border exactly while it reads Pick a Project, and keeps its size (SP-735)', () => {
  const css = readFileSync(WEB('app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  // The stylesheet reads the dropdown's own choice, so nothing picked, a pick, a set-back and a remembered pick need no code to agree.
  const rule = /\nselect#add-project:has\(> option\[value=""\]:checked\) \{ ([^}]*) \}/.exec(css)?.[1];
  assert.ok(rule, 'only while the empty choice is the one chosen');
  assert.match(rule, /border: 3px solid var\(--btn-green\);/);
  assert.match(rule, /padding: calc\(var\(--field-pad-y\) - 2px\) calc\(var\(--field-pad-x\) - 2px\);/, 'the padding gives back what the border takes');
  assert.match(css, /border: 1px solid var\(--border-strong\); border-radius: var\(--radius-input\); background: var\(--bg-input\)/, 'the ordinary border is 1px, so 2px is the difference');
  assert.equal(css.match(/add-project/g).length, 1, 'no other rule draws this dropdown');
  // The one empty choice is Pick a Project, chosen when the box has no project and not when it has one.
  const draw = pageScript();
  assert.match(draw, /<select id="add-project"><option value=""\$\{suggestFor == null \? ' selected' : ''\}>Pick a Project<\/option>\$\{projects\.map\(\(p\) => `<option value="\$\{escapeHtml\(p\.slug\)\}"\$\{p\.slug === suggestFor \? ' selected' : ''\}>/);
});

test('a pick in the box lasts only across redraws of the address it was made on, and filing clears it; a move of address renews the page\'s refresh (SP-748)', () => {
  const add = readFileSync(WEB('page-add-task.mjs'), 'utf8');
  const app = readFileSync(WEB('app.mjs'), 'utf8');
  assert.match(add, /const picked = projects.find\(\(p\) => p\.slug === boxPickFor\(project\)\)/, 'another address starts on the page\'s project');
  assert.match(add, /setBoxPick\(pick\.value \|\| null, shown\);/, 'the address is kept with the pick');
  assert.match(add, /Choosing Pick a Project in the box on a project's page is not kept/, 'the fall-back to the page\'s project is the decision');
  const filed = /const redrawFiled = async \(\) => \{[\s\S]*?\n  \};/.exec(add)[0];
  assert.match(filed, /clearBoxPick\(\);/, 'the Suggest side\'s filing clears the pick');
  assert.match(filed, /const moved = openProject\(shown, slug, view\);\s*await drawAgain\(\(\) => drawView\(shown == null \? null : slug, view\), \{ moved \}\);/);
  assert.match(add, /await drawAgain\(\(\) => drawView\(shown == null \? null : into, view, \{ filed: ticket\.id, unchecked, uploaded, notUploaded \}\), \{ moved \}\);/);
  assert.match(add, /history\.pushState\(null, '', `\/\$\{view\}\/\$\{encodeURIComponent\(into\)\}`\);\s*return true;/);
  assert.match(app, /export async function drawAgain\(draw, \{ moved = false \} = \{\}\)/);
  assert.match(app, /if \(recording === reads && lastDrawn && \(moved \|\| lastDrawn\.address === here\(\)\)\) lastDrawn = \{ address: here\(\)/, 'the minute\'s refresh follows the page now showing');
});

test('Related Tasks names the project when unfiltered and says a failed read when another project is picked (SP-748)', () => {
  const add = readFileSync(WEB('page-add-task.mjs'), 'utf8');
  assert.match(add, /const named = \(\) => shown == null \|\| !pick\.value;/);
  assert.match(add, /if \(readFailed && pick\.value && pick\.value !== shown\) \{ area\.innerHTML = readFailed; return; \}/);
});

test('the Console\'s project picker drops a pick made in the box (SP-748)', () => {
  const consolePage = readFileSync(WEB('page-console.mjs'), 'utf8');
  assert.match(consolePage, /pickedProject = e\.target\.value;\s*\/\/[^\n]*\n\s*clearBoxPick\(\);/);
});

test('a pick in the box is dropped when the address changes, and kept across redraws of the same address (SP-748)', () => {
  const before = globalThis.location;
  try {
    globalThis.location = { pathname: '/list/alpha' };
    setBoxPick('beta', 'alpha');
    forgetBoxPick();
    assert.equal(boxPickFor('alpha'), 'beta', 'a redraw on the same address keeps the pick');
    globalThis.location = { pathname: '/docs' };
    forgetBoxPick();
    globalThis.location = { pathname: '/list/alpha' };
    forgetBoxPick();
    assert.equal(boxPickFor('alpha'), null, 'coming back starts on the page\'s own project');
    setBoxPick('beta', 'alpha');
    clearBoxPick();
    assert.equal(boxPickFor('alpha'), null, 'filing clears it');
    // The Console keeps one address while its own picker changes the project: its change handler clears the pick.
    globalThis.location = { pathname: '/console' };
    setBoxPick('beta', 'alpha');
    clearBoxPick();
    assert.equal(boxPickFor('alpha'), null, 'switching the Console\'s project drops the pick');
  } finally { globalThis.location = before; clearBoxPick(); }
});

test('Related Tasks: its heading is the size of the Add Task(s) heading, and it sits in the top of the box beside the form, the × in the corner (SP-749)', () => {
  const css = readFileSync(WEB('app.css'), 'utf8');
  const rule = (selector) => {
    const at = css.indexOf(`${selector} {`);
    assert.ok(at >= 0, `${selector} has a rule`);
    return css.slice(at, css.indexOf('}', at));
  };
  const mine = rule('section.add-task .pane-title h2');
  const closest = rule('section.add-task .closest h2');
  assert.match(mine, /font-size: var\(--text-xl\)/);
  assert.match(closest, /font-size: var\(--text-xl\)/, 'the same size token as the Add Task(s) heading');
  assert.doesNotMatch(mine, /font-weight/);
  assert.doesNotMatch(closest, /font-weight/, 'neither sets a weight, so both read the same');
  // Option A: Related Tasks is the second column of .task-columns, after .task-main closes; the Add Task(s) heading is inside .task-main.
  const draw = addTaskBox(pageScript());
  const columns = draw.indexOf('<div class="task-columns">');
  const main = draw.indexOf('<div class="task-main">');
  const heading = draw.indexOf('<h2 id="add-task-title">Add Task(s)</h2>');
  const panel = draw.search(/<section[^>]*class="closest"/);
  assert.ok(columns >= 0 && columns < main && main < heading && heading < panel, 'columns, then main with the heading, then the panel');
  assert.match(draw.slice(heading, panel + 40),/<\/div>\s*<section[^>]*class="closest"/, 'the panel follows .task-main directly, as the second column');
  // The style rules that make A work.
  assert.match(css, /section\.add-task \.task-columns:has\(\.task-main > form\[hidden\]\) > \.closest \{ display: none; \}/, 'hidden on the Suggest side');
  assert.match(rule('section.add-task .pane-title button.close'), /position: absolute/, 'the × sits in the box corner');
  assert.match(css, /section\.add-task \{[^}]*position: relative/, 'the box is the corner the × is placed in');
  assert.match(rule('section.add-task .closest'), /padding-right: var\(--space-8\)/, 'room kept beside the ×');
  assert.match(css, /@media \(max-width: 800px\) \{[^\n]*\.closest \{ padding-right: 0;/, 'taken away when stacked');
});

// ── Related Tasks (SP-778) ───────────────────────────────────────────────────

test('renderRelated: id links, reason on each row, project named only when asked, every word escaped, none says so (SP-778)', () => {
  const rows = [{ id: 'SP-1', name: 'A & B <i>', status: 'Live', project: 'sp', projectName: 'Spirality <x>', reason: 'Same series' }];
  const html = renderRelated(rows, { named: true });
  assert.match(html, /<a href="\/t\/SP-1">SP-1<\/a>/);
  assert.match(html, /A &amp; B &lt;i&gt;/);
  assert.match(html, /Spirality &lt;x&gt; · Live/);
  assert.match(html, /<span class="reason">Same series<\/span>/);
  assert.doesNotMatch(renderRelated(rows), /Spirality/);
  assert.equal(renderRelated([]), '<p>No related tasks.</p>');
  // The status reads as the board writes it, and a row outside the picked project names its project.
  const out = renderRelated([{ ...rows[0], status: 'in review', project: 'other', projectName: 'Other Project' }], { project: 'sp' });
  assert.match(out, /Other Project · In review/);
  assert.match(renderClosest([], { quiet: NEAREST_LINE }), /<p class="quiet">Nearest to launch, until you describe the task\.<\/p>/);
});

test('the Add Task box draws a "Related Tasks" heading and no page says Closest to Launching (SP-778)', () => {
  const add = readFileSync(WEB('page-add-task.mjs'), 'utf8');
  assert.match(add, /<h2 id="closest-title">Related Tasks<\/h2>/);
  for (const file of ['page-add-task.mjs', 'render-add-task.mjs', 'app.css', 'app.mjs']) assert.doesNotMatch(readFileSync(WEB(file), 'utf8'), /Closest to Launching/, file);
});

test('the column asks once after typing stops, drops a late answer to older words, and says a failed search (SP-778)', () => {
  const add = readFileSync(WEB('page-add-task.mjs'), 'utf8');
  const wire = /function wireClosest\([\s\S]*?\n\}\n/.exec(add)[0];
  assert.match(wire, /const later = \(\) => \{ asked\+\+; clearTimeout\(timer\); timer = setTimeout\(search, RELATED_PAUSE_MS\); \};/);
  assert.match(wire, /title\.addEventListener\('input', later\);\s*description\.addEventListener\('input', later\);/);
  // The counter rises when the words change, not only when a search is sent, so a search already out is stale.
  assert.match(wire, /const mine = \+\+asked;/);
  assert.equal((wire.match(/if \(mine !== asked\) return;/g) ?? []).length, 2, 'both the answer and the failure are dropped when stale');
  assert.match(wire, /The related tasks could not be read:/);
  assert.match(wire, /api\('POST', '\/related-tasks'/);
  assert.match(wire, /pane-open/);
  assert.match(wire, /pick\.addEventListener\('change'/);
  const pause = Number(/export const RELATED_PAUSE_MS = (\d+);/.exec(add)[1]);
  assert.ok(pause >= 300 && pause <= 800, 'about half a second');
});
