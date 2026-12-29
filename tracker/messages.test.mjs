// The message strip (docs/UI_DOCTRINE.md section 7, SP-323): what a button
// reports appears once, in one strip between the header and the page. The
// Settings page's Stage Colours Save was its first user; the Tasks pages
// (List, Lanes, Console, Search), Waiting on You, Task Details and the Add
// Task box are on it, and so are Projects, Users, Docs, Topics, Settings and API Usage (SP-758).
// The last tests here stop a note being added beside a button, apart from named exceptions.
import { HeldByQuestion, LeftBehind } from './web/page-dialog.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderMessage, renderSavedCard, MESSAGE_CLOSES_MS, SAVED_CARD_MS, refusalMemory } from './web/render.mjs';
import { withTokensResolved } from './cssTokens.mjs';
import { PAGE_SCRIPTS, RENDER_SCRIPTS, pageScript } from './pageScripts.mjs';

const WEB = (name) => readFileSync(fileURLToPath(new URL(`./web/${name}`, import.meta.url)), 'utf8');

test('an error carries a × to close it and is an alert; success and information close by themselves', () => {
  const error = renderMessage({ kind: 'error', text: 'Not saved: <b>x</b>' });
  assert.match(error, /^<p class="message message-error" role="alert"><span class="message-text">Not saved: &lt;b&gt;x&lt;\/b&gt;<\/span><button type="button" class="message-close" aria-label="Close Message">×<\/button><\/p>$/);
  for (const kind of ['success', 'info']) {
    const html = renderMessage({ kind, text: 'Saved' });
    assert.match(html, new RegExp(`class="message message-${kind}" role="status"`));
    assert.doesNotMatch(html, /message-close/);
  }
  assert.equal(MESSAGE_CLOSES_MS, 4000);
  assert.equal(SAVED_CARD_MS, 3000);
});

test('the card after a Save says what saved, with a check drawn at stroke 1, and nothing to close', () => {
  const card = renderSavedCard('Saved <Alpha>');
  assert.match(card, /^<p class="saved-card" role="status"><svg [^>]*stroke-width="1"[^>]*aria-hidden="true">/);
  assert.match(card, /<span>Saved &lt;Alpha&gt;<\/span><\/p>$/);
  assert.doesNotMatch(card, /<button/);
});

test('the strip sits between the header and the page, in normal flow, and starts empty', () => {
  const html = WEB('index.html');
  assert.match(html, /<\/header>\s*<div id="pipeline-offline" class="pipeline-offline-banner" role="alert" hidden><\/div>\s*<div id="production-sql" class="production-sql-banner" role="alert" hidden><\/div>\s*<div id="messages" class="messages" hidden><\/div>\s*<main id="main">/);
  const css = withTokensResolved(WEB('app.css'));
  const rule = (sel) => new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  const message = rule('.message');
  assert.match(message, /padding: 8px 16px;/);
  assert.match(message, /font-size: 0\.82rem;/);
  assert.match(message, /font-weight: 500;/);
  assert.match(message, /color: #ffffff;/);
  assert.doesNotMatch(message, /position:/, 'never floating over the work');
  assert.match(rule('.message-success'), /background: #2f855a;/);
  assert.match(rule('.message-error'), /background: #c53030;/);
  assert.match(rule('.message-info'), /background: #1a73e8;/);
  assert.match(rule('.saved-card'), /animation: saved-card-fade 3s/);
  assert.doesNotMatch(rule('.saved-card'), /position:/);
});

test('showMessage shows one message at a time: an error until its ×, others for four seconds, a Save\'s success as the card', () => {
  const app = pageScript();
  const show = /function showMessage\(said, \{ afterSave = false, inPlace = false \} = \{\}\) \{([\s\S]*?)\n\}/.exec(app)?.[1] ?? '';
  assert.match(show, /if \(!inPlace\) window\.scrollTo\(\{ top: 0 \}\);\s*messageTimer = setTimeout\(clearMessage, SAVED_CARD_MS\);/, 'after a Save: the top, the card, three seconds');
  assert.match(app, /function messageStays\(said\) \{\s*return said\.kind === 'error' \|\| \(said\.kind === 'info' && said\.text\.endsWith\('…'\)\);/, 'a progress line is not put on the four-second timer');
  assert.match(show, /if \(!inPlace\) messages\.scrollIntoView\(\{ block: 'nearest' \}\);\s*if \(!messageStays\(said\)\) messageTimer = setTimeout\(clearMessage, MESSAGE_CLOSES_MS\);/, 'an error waits for its ×');
  assert.match(app, /if \(!e\.target\.closest\('\.message-close'\)\) return;\s*const closed = messageId;\s*clearMessage\(\);\s*for \(const fn of closedWatchers\) fn\(closed\);/);
  // SP-757: a row save keeps the reader's place; the strip sticks to the window top instead of scrolling the page.
  assert.match(show, /messages\.classList\.toggle\('in-place', inPlace\);/);
  const css = WEB('app.css');
  const headerHeight = /\nheader \{[^}]*?height: ([\d.]+rem);/.exec(css)?.[1];
  assert.ok(headerHeight, 'the site header has a fixed height');
  assert.ok(css.includes(`.messages.in-place { position: sticky; top: ${headerHeight};`), 'an in-place message sticks just under the header, never behind it');
  assert.match(app, /async function route\(\{ place = null \} = \{\}\) \{\s*const reads = new Map\(\);\s*drawing \+= 1;\s*\/\/[^\n]*\n\s*if \(!refreshing\) clearMessage\(\);/,
    'a page opened anew starts with nothing said; the half-minute re-read of the same page keeps an error showing');
  assert.doesNotMatch(app, /MutationObserver\([^)]*\)[\s\S]{0,400}messageOf/, 'notes are not copied into the strip behind the page\'s back: a button calls showMessage');
});

test('the Settings page\'s Stage Colours Save reports in the strip, not beside its button', () => {
  const app = pageScript();
  const draw = app.slice(app.indexOf('async function drawSettings'), app.indexOf('/** The Settings page\'s tabs'));
  assert.match(draw, /<div class="row"><button type="submit" class="btn btn-save">Save<\/button><\/div>/, 'no note beside the Save');
  assert.match(draw, /showMessage\(\{ kind: 'info', text: 'Saving…' \}\);/);
  assert.match(draw, /showMessage\(\{ kind: 'success', text: 'Saved: the colours are stored on the tracker\.' \}, \{ afterSave: true \}\);/);
  assert.match(draw, /showMessage\(\{ kind: 'error', text: `Not saved: \$\{err\.message\}` \}\);/);
  const save = draw.slice(draw.indexOf("form.addEventListener('submit'"));
  assert.doesNotMatch(save, /note\.(?:className|textContent)/);
});

test('nothing empty is a bare "None."', () => {
  const app = pageScript();
  assert.doesNotMatch(app, /None\.</);
});

/**
 * Every place the page's code gives an element the `note` or `list-note`
 * class: a note beside a button, which UI_DOCTRINE 7 retires in favour of the
 * strip. Counted as a whole class name inside a class-only string on a line
 * that sets a class (so `filed-note` and `.note` selectors, and prose that
 * says "note", do not count).
 */
function noteSites(source) {
  let n = 0;
  for (const line of source.split('\n')) {
    if (!/class/.test(line)) continue;
    n += [...line.matchAll(/["'`]([A-Za-z0-9 -]+)["'`]/g)].filter((m) => /(^|\s)(?:list-)?note(\s|$)/.test(m[1])).length;
  }
  return n;
}

/**
 * The only notes left beside their controls, each with the reason it stays
 * (SP-758). Every other file in tracker/web must have none: a button reports
 * through showMessage (the message strip), never a note beside itself. The
 * number is exact, so removing one lowers it and a new one fails.
 */
const NOTE_EXCEPTIONS = {
  'app.mjs': { count: 7, why: 'the sign-in, Forgot Password and Set Your Password pages (invite link) keep their message beside the form: there is no signed-in page to carry a strip' },
  'render-shell.mjs': { count: 2, why: 'the empty note elements of the Set Your Password and Forgot Password forms that app.mjs fills' },
  'render-projects.mjs': { count: 1, why: 'a setup field\'s own note stays beside its box (UI_DOCTRINE 7: a field\'s own note may stay)' },
  'page-projects.mjs': { count: 2, why: 'the same setup field notes, cleared and filled when the answers are refused' },
  'page-add-task.mjs': { count: 1, why: 'the Suggest Next Tasks line is a live status of a background run, polled and redrawn, not the result of a click' },
};

test('no note sits beside a button: every page reports in the message strip, apart from the named exceptions', () => {
  assert.equal(noteSites('<span class="note"></span> note.className = \'note error\'; <p class="filed-note"> querySelector(\'.note\') class="quiet">a note names it'), 2, 'the counter counts the class, not the word');
  const dir = fileURLToPath(new URL('./web/', import.meta.url));
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.mjs'))) {
    const found = noteSites(WEB(file));
    const allowed = NOTE_EXCEPTIONS[file]?.count ?? 0;
    assert.equal(found, allowed, `tracker/web/${file} gives ${found} elements the note class, not the ${allowed} named in NOTE_EXCEPTIONS: report through showMessage (the message strip, UI_DOCTRINE 7), or name the exception with its reason`);
  }
  for (const [file, { why }] of Object.entries(NOTE_EXCEPTIONS)) assert.ok(why.length > 20, `${file}: an exception says why`);
});

test('SP-758: the remaining pages report through the strip', () => {
  for (const file of ['page-projects.mjs', 'page-users.mjs', 'page-docs.mjs', 'page-topics.mjs', 'page-settings.mjs', 'page-usage.mjs']) {
    const source = WEB(file);
    assert.match(source, /showMessage\(|report\(/, `${file}: reports through the strip`);
    assert.doesNotMatch(source, /note\.textContent|note\.className|\.querySelector\('p\.note'\)/, `${file}: no note beside a button`);
  }
  assert.doesNotMatch(WEB('render-settings.mjs'), /<span class="note/, 'no Save has a note beside it');
});

test('SP-758: a failed Save on Settings and on Projects says so and keeps what was typed', () => {
  const settings = WEB('page-settings.mjs');
  const save = settings.slice(settings.indexOf('const save = async'), settings.indexOf('  draw();\n  // While a pause is draining'));
  // The page is redrawn only after a success; a failure frees the button and leaves every box as typed.
  assert.match(save, /views = views\.map\(\(v\) => \(v\.project\.slug === slug \? answer : v\)\);\s*memory\.succeed\(id\);\s*draw\(\);/);
  assert.match(save, /catch \(err\) \{[^]*?live\.disabled = false;[^]*?memory\.refuse\(id, typed, `Not saved: \$\{err\.message\}`\);\s*markRefused\([^\n]*\);\s*showMessage\(\{ kind: 'error', text: `Not saved: \$\{err\.message\}`, id \}, \{ inPlace: true \}\);\s*\}/);
  assert.doesNotMatch(save.slice(save.indexOf('catch (err)')), /draw\(\)/, 'a failed Save never redraws over what was typed');
  const move = settings.slice(settings.indexOf('const moveRelease'), settings.indexOf('const save = async'));
  assert.doesNotMatch(move.slice(move.indexOf('catch (err)')), /draw\(\)/, 'a failed release move never redraws');
  assert.match(move, /showMessage\(\{ kind: 'error', text: `Not saved: \$\{err\.message\}`, id \}, \{ inPlace: true \}\);/);
  const projects = WEB('page-projects.mjs');
  const edit = projects.slice(projects.indexOf("const saved = await api('PATCH'"));
  assert.match(edit, /showMessage\(\{ kind: 'error', text: `Not saved: \$\{err\.message\}` \}, \{ inPlace: true \}\);\s*button\.disabled = false;/);
  assert.doesNotMatch(edit.slice(edit.indexOf('catch (err)'), edit.indexOf('form.querySelector(\'#name\').focus()')), /route\(\)|main\.innerHTML/, 'a failed Project Save redraws nothing');
  const answers = projects.slice(projects.indexOf("await api('PUT', `/setup/"));
  assert.match(answers, /showMessage\(\{ kind: 'error', text: beside \? 'Not saved: see the note beside the field\.' : `Not saved: \$\{err\.message\}` \}, \{ inPlace: true \}\);\s*button\.disabled = false;\s*return;/);
});

test('SP-758: on Settings the refusal is written beside its row at once, and again after any redraw, from what the page remembers', () => {
  const settings = WEB('page-settings.mjs');
  assert.match(settings, /memory\.refuse\(id, typed[^\n]*\);\s*markRefused\(/, 'a refused Save is written beside its row as soon as it is refused');
  assert.match(settings, /memory\.remember\(\(id\) => /, 'the boxes are read before a redraw');
  assert.match(settings, /for \(const refusal of memory\.refusals\(\)\) markRefused\(refusal\);/, 'every refused row is put back after it');
  assert.match(settings, /refusal\.className = 'error row-error';\s*refusal\.setAttribute\('role', 'alert'\);\s*refusal\.textContent = text;/, 'the refusal, in red, as an alert');
  assert.match(settings, /onMessageClosed\(\(id\) => closeRefusals\(id\)\)/, 'the × on a message drops only the refusal of the row it was shown for');
  assert.equal((settings.match(/text: `Not saved: \$\{err\.message\}`, id \}/g) ?? []).length, 2, 'a refused row Save and a refused release move tag their message with the row');
});

test('SP-758: Settings remembers refusals: two in a row both stay, a correction survives another row\'s Save, a slow refusal overtaken by another Save still finds its row', () => {
  const box = { a: '1800', b: '900' }; // what each row's box holds right now
  const read = (id) => box[id];
  // Refused, then refused: both are still there to write again.
  const m = refusalMemory();
  m.begin('a', '1'); m.refuse('a', '1', 'Not saved: too small.');
  m.begin('b', '-5'); m.refuse('b', '-5', 'Not saved: negative.');
  assert.deepEqual(m.refusals().map((r) => r.id), ['a', 'b']);
  // Refused, corrected without saving, then another row saves: the box's value is what comes back, not the refused one.
  const n = refusalMemory();
  n.begin('a', '1'); n.refuse('a', '1', 'Not saved: too small.');
  n.begin('c', '5');
  box.a = '900';
  n.remember(read);
  n.succeed('c');
  assert.equal(n.refusals().find((r) => r.id === 'a').value, '900', 'the correction is kept');
  assert.equal(n.refusals().find((r) => r.id === 'a').text, 'Not saved: too small.');
  // A slow Save (A) overtaken by another row's Save (B): a redraw while A is in flight keeps what A sent, and A's refusal after it is kept.
  const o = refusalMemory();
  box.a = '2';
  o.begin('a', '2');
  o.begin('b', '10');
  o.remember(read);
  o.succeed('b');
  assert.deepEqual(o.inFlight(), [{ id: 'a', value: '2' }], 'the redraw puts A\'s typed value back and keeps it off');
  o.refuse('a', '2', 'Not saved: too small.');
  assert.deepEqual(o.inFlight(), []);
  assert.deepEqual(o.refusals(), [{ id: 'a', value: '2', text: 'Not saved: too small.' }], 'A\'s typed 2 and its refusal are kept');
  // Trying the same row again takes its old refusal away; the strip's × drops them all.
  o.begin('a', '3');
  assert.deepEqual(o.refusals(), []);
  // The × on one row's message drops that row's refusal only; a × on a message with no row drops none.
  m.close('a');
  assert.deepEqual(m.refusals().map((r) => r.id), ['b'], 'a is closed, b was never closed and stays');
  m.close(null);
  m.close('zzz');
  assert.deepEqual(m.refusals().map((r) => r.id), ['b'], 'a × on another message drops none');
});

test('SP-758: the strip tells each × watcher which message was closed, and a failed route() after a save still says what was saved', () => {
  const app = pageScript();
  assert.match(app, /messageId = said\.id \?\? null;/, 'a message keeps the id its page gave it');
  assert.match(app, /const closed = messageId;\s*clearMessage\(\);\s*for \(const fn of closedWatchers\) fn\(closed\);/, 'watchers are told which message was closed');
  const body = app.slice(app.indexOf('function showResultAfterRoute'), app.indexOf('/** What a redraw was asked to say')).replace(/export /g, '');
  const run = (drew, me) => {
    const shown = [];
    new Function('showMessage', 'me', `${body}; showResultAfterRoute(${drew}, { kind: 'success', text: 'Saved Alpha.' }, { inPlace: true });`)((said, opts) => shown.push({ said, opts }), me);
    return shown;
  };
  assert.deepEqual(run(true, {}), [{ said: { kind: 'success', text: 'Saved Alpha.' }, opts: { inPlace: true } }], 'a page drawn: the result as it is');
  const failed = run(false, {});
  assert.equal(failed.length, 1);
  assert.equal(failed[0].said.kind, 'error');
  assert.equal(failed[0].said.text, 'Saved Alpha. The page could not be read again.', 'the save is not lost');
  assert.deepEqual(run(false, null), [], 'signed out: the sign-in form speaks');
  const projects = WEB('page-projects.mjs');
  assert.equal((projects.match(/showResultAfterRoute\(await route\(\)/g) ?? []).length, 4, 'Add Project, Edit Project, the setup answers and Start Setup');
  assert.doesNotMatch(projects, /if \(await route\(\)\)/);
});

test('SP-758: a redraw that returns early still shows the step\'s result, and route() says whether it drew the page', async () => {
  const { log, make } = redrawHarness();
  const { redrawAfter, resultSaid } = make(async (draw) => { await draw(); });
  await redrawAfter(() => {}, resultSaid('Removed Walk one.'), { inPlace: true });
  assert.equal(log.shown.length, 1, 'the draw said nothing, so the result goes up');
  assert.deepEqual(log.shown[0], { said: { kind: 'success', text: 'Removed Walk one.' }, opts: { inPlace: true } });
  const app = pageScript();
  const route = app.slice(app.indexOf('async function route('), app.indexOf('/** The page\'s text boxes and choosers'));
  assert.match(route, /await drawSetPassword\(\);\s*return false;/);
  assert.match(route, /\breturn true;\s*\} catch \(err\) \{/, 'a page drawn says so');
  assert.match(route, /else showError\(err\);\s*return false;/, 'a page that failed says so');
  for (const file of ['page-projects.mjs']) {
    for (const call of WEB(file).split('\n').filter((l) => /^\s*await route\(\);/.test(l))) assert.fail(`${file}: ${call.trim()} ignores whether the page was drawn`);
  }
  assert.doesNotMatch(app, /errorInStrip/, 'the unused helper is gone');
});

test('SP-758: no handler on the six pages redraws a page without redrawAfter, and the delete on Projects is one of them', () => {
  for (const file of ['page-topics.mjs', 'page-users.mjs', 'page-projects.mjs', 'page-docs.mjs', 'page-usage.mjs']) {
    const source = WEB(file);
    // A page function called from a click handler (await drawX(...)) outside redrawAfter and the route's own call.
    const bare = source.split('\n').filter((l) => /^\s+await draw(Topics|Users|Projects|ProjectDetails|Docs|Usage)\(/.test(l));
    assert.deepEqual(bare, [], `${file} redraws only through redrawAfter`);
  }
  assert.match(WEB('page-projects.mjs'), /await redrawAfter\(\(\) => drawProjects\(`Deleted \$\{name\}\.`\)/);
});

test('SP-758: every Save and row action on the six pages keeps the reader\'s place', () => {
  for (const file of ['page-projects.mjs', 'page-users.mjs', 'page-docs.mjs', 'page-topics.mjs', 'page-usage.mjs']) {
    const source = WEB(file);
    const calls = [...source.matchAll(/showMessage\([^;\n]*\);/g)].map((m) => m[0]);
    assert.ok(calls.length, `${file} reports in the strip`);
    for (const call of calls) assert.match(call, /inPlace: true/, `${file}: ${call} keeps the reader where they are`);
  }
  const settings = WEB('page-settings.mjs');
  const rows = settings.slice(settings.indexOf('async function drawClaudeAccount'), settings.indexOf('/** How often a draining pause'));
  for (const call of [...rows.matchAll(/showMessage\([^;\n]*\);/g)].map((m) => m[0])) assert.match(call, /inPlace: true/, `Settings: ${call}`);
});

// Runs the shared redraw helper from app.mjs's own source against stand-ins, so what it does is tested, not just how it is written.
function redrawHarness() {
  const app = pageScript();
  const src = app.slice(app.indexOf('const resultSaid'), app.indexOf('/** An error stays until its ×'));
  const body = src.replace(/export /g, '').replace(/\/\*\*[\s\S]*?\*\//g, '');
  const log = { shown: [], scrolls: [], errors: [], signIns: 0, drawn: 0 };
  class SignedOut extends Error {}
  // showMessage counts what is shown, as app.mjs's does: redrawAfter reads the count to tell whether the draw said anything.
  const make = (drawAgain) => new Function('drawAgain', 'drawSignIn', 'showError', 'record', 'SignedOut', 'HeldByQuestion', 'window', `let messagesShown = 0; const showMessage = (said, opts) => { messagesShown += 1; record(said, opts); }; ${body}; return { redrawAfter, resultSaid, drawSays: () => { messagesShown += 1; } };`)(
    drawAgain, () => { log.signIns += 1; }, (err) => log.errors.push(err.message), (said, opts) => log.shown.push({ said, opts }), SignedOut, HeldByQuestion,
    { scrollY: 237, scrollTo: (o) => log.scrolls.push(o.top) },
  );
  return { log, make, SignedOut };
}

test('SP-863: a redraw left behind by a newer view shows no error over it, and still says what was done', async () => {
  const { log, make } = redrawHarness();
  const { redrawAfter, resultSaid } = make(async () => { throw new LeftBehind(); });
  await redrawAfter(() => {}, resultSaid('Saved.'), { inPlace: true });
  assert.deepEqual(log.errors, []);
  assert.deepEqual(log.shown.map((x) => x.said.text), ['Saved.']);
});

test('SP-758: a save that worked whose redraw then fails says so, with its own words, in place of "Saving…"', async () => {
  const { log, make } = redrawHarness();
  const { redrawAfter, resultSaid } = make(async () => { throw new Error('the read failed'); });
  await redrawAfter(() => {}, resultSaid('Created Walk one in Alpha.'), { inPlace: true });
  assert.deepEqual(log.errors, ['the read failed'], 'the page itself shows the error');
  assert.equal(log.shown.length, 1);
  assert.equal(log.shown[0].said.kind, 'error');
  assert.equal(log.shown[0].said.text, 'Created Walk one in Alpha. The page could not be read again: the read failed', 'what was done is not lost');
  assert.deepEqual(log.shown[0].opts, { inPlace: true });
});

test('SP-758: a redraw that fails after no change (a project pick, Cancel) claims no change and keeps the error\'s own words', async () => {
  const { log, make } = redrawHarness();
  const { redrawAfter, resultSaid } = make(async () => { throw new Error('no answer'); });
  await redrawAfter(() => {}, null);
  assert.equal(log.shown[0].said.text, 'The page could not be read again: no answer');
  assert.doesNotMatch(log.shown[0].said.text, /change/);
  await redrawAfter(() => {}, resultSaid('The tracker said it was saved, but it does not read back as sent.', true));
  assert.equal(log.shown[1].said.text, 'The tracker said it was saved, but it does not read back as sent. The page could not be read again: no answer');
  assert.equal(resultSaid(''), null, 'no words, no message');
});

test('SP-758: a redraw that works says nothing itself, keeps the place when asked, and a sign-out goes to sign-in', async () => {
  const { log, make, SignedOut } = redrawHarness();
  const ok = make(async (draw) => { await draw(); });
  await ok.redrawAfter(() => { log.drawn += 1; ok.drawSays(); }, ok.resultSaid('Saved.'), { inPlace: true });
  assert.equal(log.drawn, 1);
  assert.deepEqual(log.shown, [], 'the page draws its own result');
  assert.deepEqual(log.scrolls, [237], 'the reader is back where they were');
  await ok.redrawAfter(() => {}, null);
  assert.deepEqual(log.shown, [], 'no result, nothing said');
  assert.equal(log.scrolls.length, 1, 'a redraw that was not in place does not move the page');
  const out = make(async () => { throw new SignedOut('gone'); });
  await out.redrawAfter(() => {}, out.resultSaid('Saved.'), { inPlace: true });
  assert.equal(log.signIns, 1);
  assert.deepEqual(log.shown, [], 'nothing else is said over the sign-in view');
});

test('SP-758: Topics, Users, Projects, Docs and API Usage redraw through the one shared helper, and no page keeps its own copy', () => {
  for (const [file, count] of [['page-topics.mjs', 1], ['page-users.mjs', 1], ['page-projects.mjs', 3], ['page-docs.mjs', 2], ['page-usage.mjs', 1]]) {
    const source = WEB(file);
    assert.equal([...source.matchAll(/redrawAfter\(\(\) => draw/g)].length, count, `${file} redraws through redrawAfter`);
    assert.doesNotMatch(source, /\.catch\(\(err\) => \(err instanceof SignedOut \? drawSignIn\(\) : showError\(err\)\)\)/, `${file} keeps no copy of the failed-redraw handling`);
  }
  assert.doesNotMatch(WEB('page-usage.mjs'), /could not be read again|The change may not have been made/, 'API Usage no longer words its own failed redraw');
});

test('SP-757: the Tasks pages, Task Details and the Add Task box report through the strip, and each says it once', () => {
  for (const file of ['page-tasks.mjs', 'page-ticket.mjs']) {
    const source = WEB(file);
    assert.doesNotMatch(source, /\.className = 'note|note\.textContent|Note\.textContent|listNote/, `${file}: no note beside a button`);
    assert.match(source, /showMessage\(/, `${file}: reports through the strip`);
  }
  const add = WEB('page-add-task.mjs');
  assert.match(add, /const say = \(text, kind = 'info'\) => \{[^}]*showMessage\(\{ kind, text \}\);/, 'the Add Task box says what it does in the strip');
  assert.doesNotMatch(add, /fileNote|note\.className/, 'no filing note beside the buttons');
});

test('SP-757: a failed answer, comment or new task says it failed and keeps what was typed', () => {
  const ticket = WEB('page-ticket.mjs');
  // Answer (the lettered buttons and the pick list): a failed post says so, frees the buttons, and never redraws over the page.
  const pick = ticket.slice(ticket.indexOf("pickForm?.addEventListener('submit'"), ticket.indexOf('// The answers the card names'));
  assert.match(pick, /pickSelect\.disabled = false;\s*pickSelect\.value = '';\s*return showMessage\(\{ kind: 'error', text: `Not posted: \$\{err\.message\}` \}\);/);
  const words = ticket.slice(ticket.indexOf('const wordButtons'), ticket.indexOf('// A held bug report'));
  assert.match(words, /for \(const b of wordButtons\) b\.disabled = false;\s*return showMessage\(\{ kind: 'error', text: `Not posted: \$\{err\.message\}` \}\);/);
  // Comment: the words stay in the box (no redraw, no clearing) and the button comes back.
  const comment = ticket.slice(ticket.indexOf("const commentForm = main.querySelector('form.add-comment');"));
  assert.match(comment, /showMessage\(\{ kind: 'error', text: `Not posted: \$\{err\.message\}` \}\);\s*button\.disabled = false;\s*return;/);
  assert.doesNotMatch(comment, /commentBox\.value = ''/);
  // New task: the title and description are kept by the draft (keep()), the box is not redrawn, and the buttons come back.
  const add = WEB('page-add-task.mjs');
  assert.match(add, /say\(`Not filed: \$\{err\.message\}`, 'error'\);\s*busy\(false\);\s*return;/);
  assert.match(add, /form\.addEventListener\('submit', async \(e\) => \{\s*e\.preventDefault\(\);\s*keep\(\);/, 'what was typed is saved before anything is sent');
});

test('SP-757: an error stays on the strip across the timed refresh, and a read that fails is never put on the strip', () => {
  const app = pageScript();
  // A page redrawn by the timed refresh keeps the message; only a page opened anew empties the strip.
  assert.match(app, /if \(!refreshing\) clearMessage\(\);/);
  // drawAgain (a save's own redraw) never empties it either.
  const again = app.slice(app.indexOf('export async function drawAgain'), app.indexOf('/** Why this beat must leave the page alone'));
  assert.doesNotMatch(again, /clearMessage/);
  // A failed page read stands in place of the page (showError) or leaves the page as it was; none is a strip message, so several failing together are all visible.
  const route = app.slice(app.indexOf('export async function route'), app.indexOf('/** The page\'s text boxes and choosers'));
  assert.doesNotMatch(route, /showMessage/);
  const refresh = app.slice(app.indexOf('async function refreshPage'), app.indexOf('/** One beat'));
  assert.doesNotMatch(refresh, /showMessage/);
  // A progress line is taken back only while it is the one showing, so an error shown meanwhile stays until its ×.
  assert.match(app, /function clearMessageIf\(text\) \{\s*if \(messageIs\(text\)\) clearMessage\(\);/);
  // A step that ends without putting a result on the strip must not leave its progress line there.
  assert.match(app, /function drawSignIn\(problem\) \{\s*\/\/[^\n]*\n\s*clearMessage\(\);\s*signedOutHeader\(/, 'drawing the sign-in view empties the strip');
  const addTask = WEB('page-add-task.mjs');
  assert.match(addTask, /could not be drawn again: \$\{err\.message\}`, 'error'\);\s*return;\s*\}\s*\/\/[^\n]*\n\s*unsay\(\);\s*\}\);/, 'a successful filing takes its progress line back');
});

test('SP-757: a delete whose redraw fails says the ticket was deleted and never leaves "Deleting…" on the strip', () => {
  const tasks = WEB('page-tasks.mjs');
  const del = tasks.slice(tasks.indexOf('function wireDelete'), tasks.indexOf('Size each Lanes cell'));
  assert.match(del, /try \{\s*await drawAgain\(\(\) => again\(\)\);\s*\} catch \(err\) \{\s*if \(err instanceof SignedOut\) return drawSignIn\(`You were signed out; \$\{id\} was deleted, but the page could not show it\.`\);\s*showMessage\(\{ kind: 'error', text: `Deleted \$\{id\}, but the page could not refresh \(\$\{err\.message\}\)\. Reload to see the list as stored\.` \}, \{ inPlace: true \}\);\s*return;\s*\}/);
});

test('SP-757: every success that says Saved on Task Details and the List is the small card', () => {
  const tasks = WEB('page-tasks.mjs');
  assert.match(tasks, /\$\{r\.text\}\$\{\/\[\.!\?\]\$\/\.test\(r\.text\) \? '' : '\.'\}` \}, \{ afterSave: true, inPlace: true \}\);/, 'the List\'s Save');
  const ticket = WEB('page-ticket.mjs');
  assert.match(ticket, /showMessage\(\{ kind: 'success', text: 'Saved\.' \}, \{ afterSave: true \}\);/, 'Approve and Reject');
  assert.match(ticket, /: said\.text \}, \{ afterSave: Boolean\(said\.field\) \}\);/, 'the Name, Description and field Saves');
  // Posted, deleted and filed results stay on the plain strip.
  assert.doesNotMatch(ticket, /Comment posted[^\n]*afterSave/);
});

test('SP-757: a read that fails on the timed refresh says so beside the page, names every read that failed, and goes when a refresh works', () => {
  const app = pageScript();
  const refresh = app.slice(app.indexOf('async function refreshPage'), app.indexOf('/** What a read\'s address'));
  assert.match(refresh, /Promise\.allSettled\(/, 'every read is waited for, so two failing together are both seen');
  assert.match(refresh, /if \(failed\.length\) return showStale\(failed\);\s*clearStale\(\);/, 'a failure is shown; a clean refresh takes the line away');
  assert.doesNotMatch(refresh, /showMessage/, 'never on the strip');
  assert.doesNotMatch(refresh, /Promise\.all\(/);
  // A redraw that fails (route called with a place) is not silent either.
  assert.match(app, /if \(place && !\(err instanceof SignedOut\)\) \{\s*if \(began\.seq === drawSeq && began\.address === here\(\)\) showStale\(\[`the page itself \(\$\{err\.message\}\)`\]\);\s*return false;\s*\}/);
  const stale = app.slice(app.indexOf('function showStale'), app.indexOf('/** One beat'));
  assert.match(stale, /line\.textContent = `Could not refresh \$\{failed\.join\(' or '\)\}\./, 'all failures are named in one line');
  assert.match(stale, /main\.querySelector\('p\.stale'\)\?\.remove\(\)/);
  assert.doesNotMatch(stale, /showMessage|clearMessage/, 'the strip is untouched');
});

test('SP-757: readName gives the board and the projects different names, and the Console reads plain ones', () => {
  const app = pageScript();
  const src = app.slice(app.indexOf('function readName'), app.indexOf('/** Beside the page, never on the strip'));
  const readName = new Function(`${src}; return readName;`)();
  assert.equal(readName('/projects/alpha/board'), 'the list');
  assert.equal(readName('/all-projects/board'), 'the list');
  assert.equal(readName('/projects'), 'the projects');
  assert.notEqual(readName('/projects/alpha/board'), readName('/projects'), 'two failing reads are two names');
  assert.equal(readName('/in-flight'), 'the work in flight');
  assert.equal(readName('/stage-colours'), 'the stage colours');
});

test('SP-757: a redraw that fails late says so only on the page it began on, and only if no newer draw began', () => {
  const app = pageScript();
  assert.match(app, /const began = \{ seq: \+\+drawSeq, address: here\(\) \};/, 'every draw notes its number and address');
  assert.match(app, /if \(began\.seq === drawSeq && began\.address === here\(\)\) showStale\(/, 'the stale line is written only for the newest draw on the same address');
});

test('SP-757: a progress line never outlives its step, and a row save keeps the reader\'s place', () => {
  const ticket = WEB('page-ticket.mjs');
  assert.match(ticket, /await route\(\);\s*\/\/[^\n]*\n\s*clearMessageIf\('Copying…'\);/, 'Copy takes its line back after the redraw, even when a timed redraw made route() keep the strip');
  assert.match(ticket, /await route\(\);\s*clearMessageIf\('Deleting…'\);/, 'Delete does the same');
  const tasks = WEB('page-tasks.mjs');
  assert.match(tasks, /if \(messageIs\(progress\)\) showResult\(after\);/, 'a row save whose list read failed still shows its result');
  assert.doesNotMatch(tasks, /showMessage\(\{ kind: 'info', text: progress \}\);/, 'the row save\'s Saving… never scrolls the page');
});

test('an empty project list says which empty it is: no project exists, or the person is on none (Alphire UX 7.4, SP-760)', async () => {
  const { noProjectsLine } = await import('./web/render.mjs');
  assert.match(noProjectsLine(false), /^No project is set up yet, so there is nothing to show here yet\. Set one up on the Projects page\.$/);
  assert.match(noProjectsLine(true), /^You are not on any project yet, so there is nothing to show here yet\. Ask an admin to add you to one on the Projects page\.$/);
  assert.match(noProjectsLine(true, 'this table has no rows', true), /Ask an admin to add you to one\.$/, 'on the Projects page itself, no "on the Projects page"');
  for (const file of ['page-topics.mjs', 'page-usage.mjs', 'page-docs.mjs', 'page-tasks.mjs', 'page-projects.mjs']) {
    assert.match(WEB(file), /yourProjectsOnly/, `${file} reads GET /projects' yourProjectsOnly`);
    assert.doesNotMatch(WEB(file), /There are no projects/, `${file} no longer says a project does not exist when the person is only on none`);
  }
});

test('a refused Save keeps what was typed last, even when typed while the Save was being answered (SP-760)', () => {
  assert.match(WEB('page-settings.mjs'), /const typed = rowOf\(id\)\?\.querySelector\('input, select'\)\?\.value \?\? raw;\s*memory\.refuse\(id, typed,/);
});
