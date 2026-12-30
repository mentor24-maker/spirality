// Every button on the tracker page is one of StarCaster's four kinds, in one
// of two sizes (docs/UI_DOCTRINE.md section 3, SP-321): `btn` (secondary),
// `btn btn-primary` (the main action), `btn btn-save` (every Save, and every
// answer a ticket waits on him for, SP-415) or
// `btn btn-danger` (anything that removes), `btn-sm` inside a table row. A
// button never sets its own height, padding or colour. This reads the page's
// source and its stylesheet and names each button or rule that breaks it, so
// a new bare `<button>` fails `npm run verify` instead of reaching the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { declarationsOf, rootTokens } from './cssTokens.mjs';
import { PAGE_SCRIPTS, RENDER_SCRIPTS } from './pageScripts.mjs';
import { renderMergeAction, renderGoAction, renderCloseAction, renderBugReportActions, renderMlistAnswer, renderWordsAction, answerControl, needsSteps } from './web/render.mjs';
import operatorCard from '../lib/operatorCard.js';

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const SOURCES = [...PAGE_SCRIPTS.map((name) => `./web/${name}`), ...RENDER_SCRIPTS.map((name) => `./web/${name}`), './web/index.html'];
const CSS = read('./web/app.css');

/**
 * The buttons that are not one of the four kinds, by their class, and why
 * (UI_DOCTRINE section 3, "Not a kind"). Each draws itself in its own rule.
 */
export const EXCEPTIONS = Object.freeze({
  action: 'an icon button in a table row (Edit, Delete, …)',
  'status-info': 'the "i" icon beside a ticket\'s status',
  'suggestion-info-open': 'the "i" icon beside a suggested task',
  'drag-handle': 'the grip that drags a suggested task into order',
  'remove-tag': 'the small × on a tag or topic chip',
  close: 'the × in a dialog\'s corner',
  'message-close': 'the × that closes an error in the message strip (SP-323)',
  sort: 'a table heading that sorts its column',
  link: 'a button written as a link in a sentence ("Forgot Password?")',
  'feature-pick': 'a Console tile\'s feature chip, a filter that toggles',
  'section-info': 'the "i" icon beside a Reporting section\'s heading (SP-557) or the Add Task form\'s Files label (SP-719), which opens its explanation',
  'kpi-open': 'a Reporting KPI figure\'s label, a headline that opens a details dialog',
  key: 'an entry in the Tasks by Day chart\'s key, a switch that shows or hides its bars (SP-633)',
  'title-star': 'the icon after a ticket\'s title that offers three better titles (SP-775)',
  'pipeline-pod': 'the Pipeline Status pod in the Tasks toolbar, a card that opens a dialog',
  'link-icon': 'the round link icon on the Console\'s Queued area, between two tasks that wait on each other or in a waiting tile\'s corner, which opens why one waits on the other (SP-780)',
  'hangup-open': 'a hung-up ticket\'s green dot, on the List and in the Console\'s "+N More" list, which opens its task and a prompt to copy (SP-884)',
  'film-button': 'the video icon just right of Reporting\'s filter bar: Make, a percent while a film is made, or Play (SP-878)',
  'stage-name': 'a Console stage\'s name, which opens that stage\'s help (SP-800)',
});

const KINDS = ['btn-primary', 'btn-save', 'btn-danger', 'btn-steps'];
const SIZES = ['btn-sm'];

/** The classes of an opening tag, or [] when it has none. */
const classesOf = (tag) => (/\bclass="([^"]*)"/.exec(tag)?.[1] ?? '').split(/\s+/).filter(Boolean);

/** What is wrong with one opening `<button …>` tag, or null when it is a kind or a listed exception. */
export function buttonProblem(tag) {
  const classes = classesOf(tag);
  if (classes.some((c) => c in EXCEPTIONS)) {
    return classes.includes('btn') ? 'is a listed exception and a kind at once' : null;
  }
  if (!classes.includes('btn')) return 'has no kind: add class="btn" (and btn-primary, btn-save or btn-danger for a filled one)';
  const kinds = classes.filter((c) => KINDS.includes(c));
  if (kinds.length > 1) return `has two kinds (${kinds.join(', ')})`;
  const unknown = classes.filter((c) => c.startsWith('btn-') && !KINDS.includes(c) && !SIZES.includes(c));
  if (unknown.length) return `has a kind UI_DOCTRINE section 3 does not list (${unknown.join(', ')})`;
  if (/\bstyle="/.test(tag)) return 'sets its own style';
  return null;
}

/** Every opening button tag in the page's source, as { file, line, tag }. */
function buttonsInSource() {
  const found = [];
  for (const file of SOURCES) {
    const text = read(file);
    for (const m of text.matchAll(/<button\b[^>]*>/g)) {
      found.push({ file, line: text.slice(0, m.index).split('\n').length, tag: m[0] });
    }
  }
  return found;
}

test('the button finder sees the page: a broken pattern must not pass by finding nothing', () => {
  const buttons = buttonsInSource();
  assert.ok(buttons.length > 50, `only ${buttons.length} buttons found in ${SOURCES.join(', ')}`);
  for (const file of SOURCES) assert.doesNotMatch(read(file), /createElement\(['"]button['"]\)/, `${file} builds a button the finder cannot read`);
});

test('every button on the page carries a kind, or is a listed exception (UI_DOCTRINE 3)', () => {
  const wrong = buttonsInSource()
    .map((b) => ({ ...b, problem: buttonProblem(b.tag) }))
    .filter((b) => b.problem)
    .map((b) => `${b.file}:${b.line} ${b.tag} ${b.problem}`);
  assert.deepEqual(wrong, []);
});

test('every link drawn as a button carries a kind too', () => {
  const wrong = [];
  for (const file of SOURCES) {
    for (const m of read(file).matchAll(/<a\b[^>]*\bclass="([^"]*)"[^>]*>/g)) {
      const classes = m[1].split(/\s+/);
      if ((classes.includes('button') || classes.some((c) => c.startsWith('btn'))) && !classes.includes('btn')) wrong.push(`${file}: ${m[0]}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('the check itself: a bare button, two kinds, an unknown kind and an exception with a kind are refused', () => {
  assert.match(buttonProblem('<button type="submit">'), /no kind/);
  assert.match(buttonProblem('<button type="submit" class="note">'), /no kind/);
  assert.match(buttonProblem('<button class="btn btn-save btn-danger">'), /two kinds/);
  assert.match(buttonProblem('<button class="btn btn-green">'), /does not list/);
  assert.match(buttonProblem('<button class="btn close">'), /exception and a kind/);
  assert.match(buttonProblem('<button class="btn" style="color: red">'), /own style/);
  for (const ok of ['<button class="btn">', '<button class="btn btn-primary">', '<button class="btn btn-save btn-sm">', '<button class="btn btn-danger remove-doc" data-x="1">', '<button type="submit" class="close" aria-label="Close">']) {
    assert.equal(buttonProblem(ok), null, ok);
  }
});

const EXCEPTION_NAMES = Object.keys(EXCEPTIONS).join('|');
/** A selector reaching one of the listed exceptions' classes, matched whole: `.close` never matches `.close-action`. */
const EXCEPTION_SELECTOR = new RegExp(`\\.(?:${EXCEPTION_NAMES})(?![\\w-])`);
const DRAWS = /^(?:background(?:-color)?|color|border(?:-[\w-]+)?|height|padding|font-size|font-weight|opacity)$/;

/**
 * The declarations that draw a button which is not a listed exception, as
 * `selector { property: value }`. A rule reaching such a button may place it
 * (margins), never draw it: its look is its kind's.
 */
export function paintedButtons(declarations) {
  return declarations
    .filter((d) => DRAWS.test(d.property)
      && d.selector.split(',').some((s) => /\bbutton\b/.test(s) && !EXCEPTION_SELECTOR.test(s) && s.trim() !== 'button'))
    .map((d) => `${d.selector} { ${d.property}: ${d.value} }`);
}

/** The declarations of the rule whose selector is exactly `selector`, as a property → value map. */
function rule(selector) {
  const found = declarationsOf(CSS).filter((d) => d.selector === selector);
  assert.ok(found.length, `no rule for ${selector}`);
  return Object.fromEntries(found.map((d) => [d.property, d.value]));
}

test('the four kinds and two sizes are drawn as UI_DOCTRINE section 3 lists them', () => {
  const tokens = rootTokens(CSS);
  assert.equal(tokens.get('--btn-height'), '32px');
  assert.equal(tokens.get('--btn-height-sm'), '24px');
  const fills = {
    '--btn-blue': '#0000cc', '--btn-blue-hover': '#0000a3', '--btn-blue-disabled': '#aaaacc',
    '--btn-green': '#00cc00', '--btn-green-hover': '#00a300', '--btn-green-disabled': '#aaccaa',
    '--btn-danger-flat': '#cc0000', '--btn-danger-flat-hover': '#a30000', '--btn-danger-flat-disabled': '#ccaaaa',
    '--btn-text': '#ffffff',
  };
  for (const [name, value] of Object.entries(fills)) assert.equal(tokens.get(name), value, name);

  const base = rule('.btn');
  for (const [p, v] of Object.entries({
    height: 'var(--btn-height)', padding: '0 var(--btn-pad-x)', border: '1px solid var(--btn-secondary-border)',
    'border-radius': 'var(--radius-btn)', background: 'var(--btn-secondary-bg)', color: 'var(--btn-secondary-ink)',
    'font-size': 'var(--text-sm)', 'font-weight': '600', 'line-height': '1.2', 'white-space': 'nowrap',
    width: 'fit-content', 'min-width': 'fit-content', flex: '0 0 auto',
  })) assert.equal(base[p], v, `.btn ${p}`);
  assert.equal(rule('.btn:hover:not(:disabled)').background, 'var(--btn-secondary-hover-bg)');
  assert.equal(rule('.btn:hover:not(:disabled)')['border-color'], 'var(--btn-secondary-hover-border)');
  assert.equal(rule('.btn:disabled, .btn[aria-disabled="true"]').color, 'var(--btn-secondary-disabled-ink)');
  assert.equal(rule('.btn:disabled, .btn[aria-disabled="true"]')['border-color'], 'var(--btn-secondary-disabled-border)');

  for (const [kind, fill] of [['btn-primary', '--btn-blue'], ['btn-save', '--btn-green'], ['btn-danger', '--btn-danger-flat']]) {
    assert.equal(rule(`.${kind}`).background, `var(${fill})`, kind);
    assert.equal(rule(`.${kind}`).color, 'var(--btn-text)', `${kind}: white text`);
    assert.equal(rule(`.${kind}:hover:not(:disabled)`).background, `var(${fill}-hover)`, `${kind} hover`);
    assert.equal(rule(`.${kind}:disabled, .${kind}[aria-disabled="true"]`).background, `var(${fill}-disabled)`, `${kind} disabled`);
  }
  // The orange kind (a report that he did the steps himself) has a fill, a hover and a paler disabled look (the page disables word buttons while an answer posts).
  assert.equal(rule('.btn-steps').background, 'var(--btn-orange)');
  assert.equal(rule('.btn-steps').color, 'var(--btn-text)');
  assert.equal(rule('.btn-steps:hover:not(:disabled)').background, 'var(--btn-orange-hover)');
  assert.equal(rule('.btn-steps:disabled, .btn-steps[aria-disabled="true"]').background, 'var(--btn-orange-disabled)');
  assert.equal(rule('.quick .action-pod:has(.steps-card)').border, '2px solid var(--btn-orange)');
  const small = rule('.btn-sm');
  assert.equal(small.height, 'var(--btn-height-sm)');
  assert.equal(small.padding, '0 var(--btn-pad-x-sm)');
  assert.equal(small['font-size'], 'var(--text-xs)');

  const focus = rule('.btn:focus-visible');
  assert.equal(focus.outline, '2px solid var(--focus-ring-color)');
  assert.equal(focus['outline-offset'], '2px');
});

test('disabled is a colour, never a fade, and no other rule paints a kind\'s button', () => {
  const declarations = declarationsOf(CSS);
  const faded = declarations.filter((d) => /:disabled|aria-disabled/.test(d.selector) && d.property === 'opacity');
  assert.deepEqual(faded.map((d) => d.selector), []);
  // A rule reaching a button that is not a listed exception may place it (margins), never draw it.
  assert.deepEqual(paintedButtons(declarations), []);
});

test('a hidden button stays hidden: .btn\'s display must not beat the hidden attribute', () => {
  assert.equal(rule('.btn[hidden]').display, 'none');
  assert.ok(CSS.indexOf('.btn[hidden]') > CSS.indexOf('.btn {'), '.btn[hidden] comes after .btn, so it wins');
});

test('the check itself: a rule drawing a button is refused unless its class is a listed exception, matched whole', () => {
  const at = (text) => paintedButtons(declarationsOf(text));
  assert.deepEqual(at('.quick form.close-action button { background: red; padding: 0 }'), [
    '.quick form.close-action button { background: red }',
    '.quick form.close-action button { padding: 0 }',
  ]);
  assert.deepEqual(at('button.close-ish { color: red }'), ['button.close-ish { color: red }']);
  assert.deepEqual(at('button.sorted { height: 2rem }'), ['button.sorted { height: 2rem }']);
  assert.deepEqual(at('.toolbar button { margin-left: 1rem }'), [], 'placing a button is fine');
  assert.deepEqual(at('button.close { background: none }'), []);
  assert.deepEqual(at('dialog .close { color: red }'), []);
  assert.deepEqual(at('th button.sort:hover { color: red }'), []);
});

const CARD_CONTEXT = 'The answer buttons are drawn green, the Save kind, because each is the step he is expected to take. '
  + 'This card is here to test it: each move draws its own button, and every one of them must carry the Save kind and never '
  + 'the blue main action, so a later change back to blue fails the check before it reaches the page.';
const card = (...needed) => ({ body: operatorCard.buildCard(['@@ASKED', 'make them green', '@@CONTEXT', CARD_CONTEXT, '@@NEEDED', ...needed].join('\n')).rendered });
const WORDS = { mergePhrase: 'merge', closePhrase: 'close', goPhrase: 'go' };
const ready = { status: 'Ready to launch', pullRequest: 'https://github.com/o/r/pull/3', ...WORDS };
const waiting = { status: 'Needs your input', ...WORDS };

/** The opening tag of the first button inside the form whose class is `form`, in `html`. */
function answerButton(html, form) {
  const m = new RegExp(`<form class="${form}">[^]*?(<button\\b[^>]*>)`).exec(html);
  assert.ok(m, `no ${form} form drawn in: ${html}`);
  return m[1];
}

test('every answer button is the Save green, never the blue main action (UI_DOCTRINE 3, SP-415)', () => {
  const answers = [
    ['ticket page Merge', renderMergeAction({ ...ready, comments: [card('Review passed.', 'Your move: Merge, once you have looked.')] }), 'merge-action'],
    ['ticket page Close', renderCloseAction({ ...waiting, comments: [card('Nothing left to do.', 'Your move: Close: its work is live.')] }), 'close-action'],
    ['ticket page Go', renderGoAction({ ...waiting, comments: [card('Reply "go" to queue it as written.', 'Your move: Reply: "go", or what to change.')] }), 'go-action'],
    ['ticket page Approve', renderBugReportActions({ name: 'Bug report: x', tags: ['bug-report'], status: 'needs your input', comments: [] }), 'approve-action'],
    ['mlist Merge', renderMlistAnswer({ ...ready, comments: [card('Review passed.', 'Your move: Merge, once you have looked.')] }), 'mlist-answer mlist-merge-button'],
    ['mlist Close', renderMlistAnswer({ ...ready, pullRequest: null, comments: [card('Nothing to merge: PR #7 has already landed.', 'Your move: Close: its work is live.')] }), 'mlist-answer mlist-close-button'],
    ['mlist Go', renderMlistAnswer({ ...waiting, comments: [card('Reply "go" to queue it as written.', 'Your move: Reply: "go", or what to change.')] }), 'mlist-answer mlist-go-button'],
  ];
  for (const [name, html, form] of answers) {
    const tag = answerButton(html, form);
    assert.deepEqual(classesOf(tag), ['btn', 'btn-save'], `${name}: ${tag}`);
  }
  // A pick-list posts on pick (SP-587): its form has no button at all.
  const pick = renderMlistAnswer({ ...waiting, comments: [card('Options: A) keep it. B) the smaller one.', 'Your move: Reply A or B.')] });
  assert.doesNotMatch(/<form class="mlist-answer mlist-pick">[^]*?<\/form>/.exec(pick)[0], /<button/);
  // A free-text reply is not the answer the card asked for: it stays secondary.
  const other = renderMlistAnswer({ ...waiting, comments: [card('Reply "go" to queue it as written.', 'Your move: Reply: "go", or what to change.')] });
  assert.deepEqual(classesOf(answerButton(other, 'mlist-answer mlist-text')), ['btn']);
});

test('a run-sheet card draws an orange answer button and border; every other card stays green (RS-101)', () => {
  const sheet = card('1. Open Terminal and run the script.\n2. Check the dashboard.\n3. Confirm the page loads.', 'Your move: Reply "pushed" once all three steps pass.');
  const t = { ...waiting, comments: [sheet] };
  assert.equal(answerControl(t).steps, true);
  const page = renderWordsAction(t);
  assert.match(page, /class="words-action steps-card"/);
  assert.deepEqual(classesOf(/<button[^>]*>/.exec(page)[0]), ['btn', 'btn-steps']);
  const phone = renderMlistAnswer(t);
  assert.match(phone, /class="mlist-answers steps-card"/);
  assert.deepEqual(classesOf(answerButton(phone, 'mlist-answer mlist-word')), ['btn', 'btn-steps']);
  // One numbered line is not a run-sheet, and neither is a plain report or a go card.
  assert.equal(needsSteps('1. Only one step.'), false);
  assert.equal(needsSteps('```\n1. in a fence\n2. also\n```'), false);
  const plain = { ...waiting, comments: [card('Save the key in Doppler.', 'Your move: Reply "saved" once it is in.')] };
  assert.equal(answerControl(plain).steps, false);
  assert.deepEqual(classesOf(/<button[^>]*>/.exec(renderWordsAction(plain))[0]), ['btn', 'btn-save']);
  assert.doesNotMatch(renderMlistAnswer(plain), /steps-card/);
  const go = { ...waiting, comments: [card('Reply "go" to queue it as written.', 'Your move: Reply: "go", or what to change.')] };
  assert.doesNotMatch(renderMlistAnswer(go), /steps-card|btn-steps/);
});
