/**
 * Tests for the phone fit of every page (SP-836): the viewport line on every
 * page, phone.css served and held to one narrow-screen width, and the Menu
 * button that opens the site links. One file per page (SP-352).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fixture, WEB } from './webTestKit.mjs';
import { pageScript } from './pageScripts.mjs';
import { wireMenu, OPEN_CLASS } from './web/page-menu.mjs';

const HTML = readFileSync(WEB('index.html'), 'utf8');
const PHONE = readFileSync(WEB('phone.css'), 'utf8');

test('every page carries the viewport line, and the script never adds or removes one', () => {
  assert.match(HTML, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.doesNotMatch(readFileSync(WEB('page-mlist.mjs'), 'utf8'), /querySelector\('meta|createElement\('meta/);
  assert.match(HTML, /app\.css">\s*<link rel="stylesheet" href="\/web\/phone\.css">/, 'phone.css loads after app.css');
});

test('phone.css is served as a stylesheet', async () => {
  const f = await fixture();
  try {
    const res = await f.call('GET', '/web/phone.css', { token: null });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/css/);
  } finally { await f.cleanup(); }
});

test('every rule in phone.css sits inside the one narrow-screen query', () => {
  const stripped = PHONE.replace(/\/\*[^]*?\*\//g, '');
  const start = stripped.indexOf('@media (max-width: 960px) {');
  assert.ok(start >= 0);
  assert.equal(stripped.slice(0, start).trim(), '', 'nothing before the query');
  let depth = 0;
  let end = -1;
  for (let i = start; i < stripped.length; i++) {
    if (stripped[i] === '{') depth++;
    if (stripped[i] === '}' && --depth === 0) { end = i; break; }
  }
  assert.equal(stripped.slice(end + 1).trim(), '', 'nothing after the query');
  assert.equal((stripped.match(/@media/g) ?? []).length, 1, 'one query');
});

test('the Menu button is hidden until signed in and is shown and hidden with the site links', () => {
  assert.match(HTML, /<button id="menu-toggle" type="button" class="btn menu-toggle" aria-controls="site-menu" aria-expanded="false" hidden>Menu<\/button>/);
  assert.match(HTML, /<nav class="site" id="site-menu" hidden>/);
  const app = pageScript();
  assert.equal((app.match(/menuToggle\.hidden = true;/g) ?? []).length, (app.match(/siteNav\.hidden = true;/g) ?? []).length);
  assert.equal((app.match(/menuToggle\.hidden = false;/g) ?? []).length, (app.match(/siteNav\.hidden = false;/g) ?? []).length);
  assert.match(readFileSync(WEB('app.css'), 'utf8'), /header \.menu-toggle \{ display: none; \}/, 'a wide screen never shows it');
});

/** A small stand-in for the page: just enough event handling to drive wireMenu. */
function stage() {
  globalThis.Element = class {};
  globalThis.Node = class {};
  const inside = new globalThis.Node();
  const listeners = { doc: {}, header: {}, button: {}, win: {} };
  const on = (bag) => (type, fn) => { (bag[type] ??= []).push(fn); };
  const classes = new Set();
  const attrs = {};
  const button = { addEventListener: on(listeners.button), setAttribute: (k, v) => { attrs[k] = v; }, focus() { this.focused = true; } };
  const header = { addEventListener: on(listeners.header), contains: (n) => n === button || n === inside, classList: { toggle: (c, on) => { on ? classes.add(c) : classes.delete(c); }, contains: (c) => classes.has(c) } };
  const doc = { addEventListener: on(listeners.doc) };
  globalThis.window = { addEventListener: on(listeners.win) };
  const fire = (bag, type, e) => (bag[type] ?? []).forEach((fn) => fn(e));
  return { button, header, doc, attrs, classes, listeners, fire, inside };
}

test('the Menu button opens and closes the menu and says so to a screen reader', () => {
  const s = stage();
  wireMenu(s.button, s.header, s.doc);
  s.fire(s.listeners.button, 'click', {});
  assert.ok(s.classes.has(OPEN_CLASS));
  assert.equal(s.attrs['aria-expanded'], 'true');
  s.fire(s.listeners.button, 'click', {});
  assert.ok(!s.classes.has(OPEN_CLASS));
  assert.equal(s.attrs['aria-expanded'], 'false');
});

test('the menu closes on a pick, on Escape (focus back on the button) and on a tap outside', () => {
  const s = stage();
  wireMenu(s.button, s.header, s.doc);
  const open = () => s.fire(s.listeners.button, 'click', {});
  const link = new globalThis.Element();
  link.closest = () => link;
  open();
  s.fire(s.listeners.header, 'click', { target: link });
  assert.ok(!s.classes.has(OPEN_CLASS), 'a pick closes it');
  open();
  s.fire(s.listeners.doc, 'keydown', { key: 'Enter' });
  assert.ok(s.classes.has(OPEN_CLASS), 'other keys leave it open');
  s.fire(s.listeners.doc, 'keydown', { key: 'Escape' });
  assert.ok(!s.classes.has(OPEN_CLASS), 'Escape closes it');
  assert.equal(s.button.focused, true);
  open();
  s.fire(s.listeners.doc, 'click', { target: new globalThis.Node() });
  assert.ok(!s.classes.has(OPEN_CLASS), 'a tap outside closes it');
  open();
  s.fire(s.listeners.doc, 'click', { target: s.inside });
  assert.ok(s.classes.has(OPEN_CLASS), 'a tap inside the header does not');
});

test('a Console pop-up never takes a negative top edge from a header that scrolled away (SP-836)', () => {
  const src = readFileSync(WEB('page-console.mjs'), 'utf8');
  assert.match(src, /top: Math\.max\(0, document\.querySelector\('body > header'\)\.getBoundingClientRect\(\)\.bottom\)/);
});

test('phone dropdowns have room for 16-pixel text (SP-836)', () => {
  assert.match(PHONE, /body main select \{ min-width: 7rem/);
  assert.match(PHONE, /\.tasks-bar, form\.report-scope[^}]*select \{ width: auto !important/);
});

test('the Tasks List keeps a width its dropdowns fit in, and the Docs search box wraps (SP-836)', () => {
  assert.match(PHONE, /main \.group table \{ min-width: 80rem; \}/);
  assert.match(PHONE, /main \.doc-filters \{ flex-wrap: wrap; \}/);
  assert.match(PHONE, /main \.doc-filters #doc-search \{ min-width: 0; \}/);
});
