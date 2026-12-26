// SP-759: the tracker page asks "Are you sure?" in its own dialog (Alphire UX 9
// and 3.9), never in the browser's confirm() or prompt(), which no style can
// reach. This reads the page's source for any browser box left, and drives the
// dialog (tracker/web/page-dialog.mjs) against a small stand-in for the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { askFirst, renderAsk, isAsking, closeAsk, markTimed, giveUpIfAsking, HeldByQuestion, keepHeld, leavingPage, ASK_TONES } from './web/page-dialog.mjs';
import { PAGE_SCRIPTS } from './pageScripts.mjs';
import { redrawHold } from './web/render.mjs';

const WEB = fileURLToPath(new URL('./web/', import.meta.url));
const read = (name) => readFileSync(`${WEB}${name}`, 'utf8');

test('no browser confirm( or prompt( box is left anywhere in tracker/web/', () => {
  const found = [];
  for (const name of readdirSync(WEB).filter((n) => n.endsWith('.mjs') || n.endsWith('.html'))) {
    const code = read(name).split('\n').map((line, i) => ({ line: line.replace(/\/\/.*$/, ''), n: i + 1 }));
    for (const { line, n } of code) if (/(?<![\w.$])(?:window\.)?(?:confirm|prompt)\s*\(/.test(line) && !/^\s*(?:\*|\/\*)/.test(line)) found.push(`${name}:${n}: ${line.trim()}`);
  }
  assert.deepEqual(found, [], 'ask through askFirst() from page-dialog.mjs');
});

test('the dialog file is served with the page, and every page that asks imports it', () => {
  assert.ok(PAGE_SCRIPTS.includes('page-dialog.mjs'));
  const users = PAGE_SCRIPTS.filter((n) => /askFirst\(/.test(read(n)) && n !== 'page-dialog.mjs');
  assert.ok(users.length >= 8, `found only ${users.length} pages asking`);
  for (const n of users) assert.match(read(n), /import \{ askFirst(, keepHeld)? \} from '\.\/page-dialog\.mjs';/, n);
});

test('every question waits for the answer before it writes: the ask comes before the api call in each handler', () => {
  for (const n of PAGE_SCRIPTS.filter((x) => x !== 'page-dialog.mjs')) {
    const src = read(n);
    for (const m of src.matchAll(/await askFirst\(/g)) {
      const after = src.slice(m.index);
      const nextWrite = after.search(/api\('(?:POST|PATCH|DELETE|PUT)'|changeMember\(|change\(button|uploadEach\(/);
      assert.ok(nextWrite > 0, `${n}: an ask with no write after it`);
    }
  }
});

test('markup: every word is escaped, and the go-ahead button carries the tone\'s kind as literal markup', () => {
  const html = renderAsk({ question: 'Delete <b>x</b> "now"?', button: 'Delete', tone: 'danger' });
  assert.ok(!html.includes('<b>'), 'the question is text, never markup');
  assert.match(html, /class="btn btn-danger ask-go">Delete<\/button>/);
  assert.match(renderAsk({ question: 'q', button: 'Go', tone: 'go' }), /class="btn btn-save ask-go">Go</);
  assert.match(renderAsk({ question: 'q', button: 'Rename', tone: 'choice', value: 'a"b' }), /class="btn btn-primary ask-go">Rename<[\s\S]*value="a&quot;b"|value="a&quot;b"[\s\S]*btn-primary/);
  assert.match(renderAsk({ question: 'q', button: 'x' }), /<button type="button" class="btn ask-cancel">Cancel<\/button>/);
});

test('the three tones draw the three kinds: red removes, green goes ahead, blue chooses', () => {
  assert.deepEqual(ASK_TONES, { danger: 'btn btn-danger', go: 'btn btn-save', choice: 'btn btn-primary' });
});

// ── A stand-in for the page ─────────────────────────────────────────────────

class El {
  constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; this.attrs = {}; this.isConnected = false; this.open = false; this.value = ''; this.textContent = ''; this.className = ''; }
  setAttribute(k, v) { this.attrs[k] = v; }
  set innerHTML(html) {
    this.children = [];
    for (const m of html.matchAll(/<(button|p|input)\b([^>]*)>([^<]*)/g)) {
      const el = this.doc.createElement(m[1]);
      el.className = /class="([^"]*)"/.exec(m[2])?.[1] ?? '';
      const label = /aria-label="([^"]*)"/.exec(m[2])?.[1];
      if (label !== undefined) el.attrs['aria-label'] = label;
      el.value = /value="([^"]*)"/.exec(m[2])?.[1] ?? '';
      el.textContent = m[3].replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
      this.append(el);
    }
  }
  querySelector(sel) { return this.find(sel.slice(1)); }
  append(...kids) { for (const k of kids) { this.children.push(k); k.parent = this; if (this.isConnected) k.setConnected(true); } }
  setConnected(v) { this.isConnected = v; for (const k of this.children) k.setConnected(v); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  fire(type, event = {}) { const e = { target: this, preventDefault() { this.prevented = true; }, ...event }; for (const fn of this.listeners[type] ?? []) fn(e); return e; }
  click() { return this.fire('click'); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.setConnected(false); }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() { this.doc.activeElement = this; }
  select() { this.selected = true; }
  find(cls) { for (const c of this.children) { if (c.className.split(' ').includes(cls)) return c; const d = c.find(cls); if (d) return d; } return null; }
  all(tag) { return this.children.flatMap((c) => [...(c.tag === tag ? [c] : []), ...c.all(tag)]); }
}
function page() {
  const doc = { activeElement: null, body: new El('body'), createElement(tag) { const e = new El(tag); e.doc = doc; return e; } };
  doc.body.doc = doc;
  doc.body.isConnected = true;
  const opener = doc.createElement('button');
  doc.body.append(opener);
  opener.focus();
  const shown = () => doc.body.children.find((c) => c.tag === 'dialog');
  return { doc, opener, shown };
}
const buttonNamed = (d, text) => d.all('button').find((b) => b.textContent === text);

test('the dialog shows the question, the named button in its tone and a white Cancel, and holds the keyboard', async () => {
  const { doc, opener, shown } = page();
  const asked = askFirst({ question: 'Delete SP-12?', button: 'Delete', tone: 'danger', doc });
  const d = shown();
  assert.equal(d.open, true, 'a modal dialog: the keyboard stays inside it');
  assert.equal(d.find('ask-question').textContent, 'Delete SP-12?');
  assert.equal(buttonNamed(d, 'Delete').className, 'btn btn-danger ask-go');
  assert.equal(buttonNamed(d, 'Cancel').className, 'btn ask-cancel');
  assert.equal(d.find('close').attrs['aria-label'], 'Dismiss', 'the × is not named like the go-ahead Close');
  assert.equal(d.attrs['aria-labelledby'], d.find('ask-question').attrs.id ?? 'ask-question', 'the question names the dialog');
  buttonNamed(d, 'Delete').click();
  assert.equal(await asked, true);
  assert.equal(shown(), undefined, 'the dialog is gone');
  assert.equal(doc.activeElement, opener, 'the keyboard goes back to the button that opened it');
});

test('Cancel, the corner ×, Escape and a click outside each answer no and write nothing', async () => {
  for (const how of ['cancel', 'close', 'escape', 'outside']) {
    const { doc, opener, shown } = page();
    const asked = askFirst({ question: 'Remove x from y?', button: 'Remove', doc });
    const d = shown();
    if (how === 'cancel') buttonNamed(d, 'Cancel').click();
    if (how === 'close') d.find('close').click();
    if (how === 'escape') assert.equal(d.fire('cancel').prevented, true, 'Escape is handled by the dialog, not left to close it unread');
    if (how === 'outside') { d.fire('mousedown', { target: d, clientX: -5, clientY: 5 }); d.fire('click', { target: d, clientX: -5, clientY: 5 }); }
    assert.equal(await asked, false, how);
    assert.equal(doc.activeElement, opener, how);
  }
});

test('only the named button goes ahead, and a second press while it is open does nothing', async () => {
  const { doc, shown } = page();
  const first = askFirst({ question: 'Merge it?', button: 'Merge', tone: 'go', doc });
  const second = askFirst({ question: 'Merge it?', button: 'Merge', tone: 'go', doc });
  assert.equal(await second, false, 'the second ask answers no at once');
  assert.equal(doc.body.children.filter((c) => c.tag === 'dialog').length, 1, 'one dialog');
  const d = shown();
  const go = buttonNamed(d, 'Merge');
  go.click(); go.click();
  assert.equal(await first, true);
  // After it closed, a new question opens normally.
  const again = askFirst({ question: 'Merge it?', button: 'Merge', doc });
  assert.ok(shown());
  buttonNamed(shown(), 'Cancel').click();
  assert.equal(await again, false);
});

test('the Merge question survives the page refreshing behind it: the words and the answer do not change', async () => {
  const { doc, shown } = page();
  const main = doc.createElement('main');
  doc.body.append(main);
  let ticket = 'SP-1';
  const posted = [];
  // What the Merge handler does: ask about SP-1, then post for SP-1 only if the answer is yes.
  const handler = async (t) => { if (await askFirst({ question: `Merge ${t}?`, button: 'Merge', tone: 'go', doc })) posted.push(t); };
  const done = handler(ticket);
  const d = shown();
  // The timed refresh redraws <main> and the page now shows another ticket.
  main.children = []; ticket = 'SP-2';
  assert.equal(shown(), d, 'the redraw of <main> does not close the dialog');
  assert.equal(d.find('ask-question').textContent, 'Merge SP-1?', 'it still asks about the first ticket');
  buttonNamed(d, 'Merge').click();
  await done;
  assert.deepEqual(posted, ['SP-1'], 'the answer is for the ticket it was asked about, once');
});

test('a rename asks with a text box holding the old name: the button answers the typed name, anything else null', async () => {
  const { doc, shown } = page();
  const asked = askFirst({ question: 'New name for a.txt (on SP-1):', button: 'Rename', tone: 'choice', value: 'a.txt', doc });
  const d = shown();
  const box = d.all('input')[0];
  assert.equal(box.value, 'a.txt');
  assert.equal(buttonNamed(d, 'Rename').className, 'btn btn-primary ask-go');
  box.value = 'b.txt';
  buttonNamed(d, 'Rename').click();
  assert.equal(await asked, 'b.txt');
  const cancelled = askFirst({ question: 'q', button: 'Rename', tone: 'choice', value: 'a.txt', doc });
  shown().all('input')[0].value = 'typed then abandoned';
  buttonNamed(shown(), 'Cancel').click();
  assert.equal(await cancelled, null);
  const entered = askFirst({ question: 'q', button: 'Rename', tone: 'choice', value: 'a.txt', doc });
  shown().all('input')[0].fire('keydown', { key: 'Enter' });
  assert.equal(await entered, 'a.txt');
});

test('a click on the dialog\'s own padding is not a click outside: the typed name stays', async () => {
  const { doc, shown } = page();
  const asked = askFirst({ question: 'q', button: 'Rename', tone: 'choice', value: 'a.txt', doc });
  const d = shown();
  d.getBoundingClientRect = () => ({ left: 10, right: 110, top: 10, bottom: 60 });
  d.fire('mousedown', { target: d, clientX: 50, clientY: 30 });
  d.fire('click', { target: d, clientX: 50, clientY: 30 });
  assert.equal(d.open, true, 'a click inside its edges leaves it open');
  d.fire('mousedown', { target: d, clientX: 200, clientY: 30 });
  d.fire('click', { target: d, clientX: 200, clientY: 30 });
  assert.equal(await asked, null, 'a click on the backdrop answers no');
});

test('a drag that began inside the box and was released outside keeps the typed name', async () => {
  const { doc, shown } = page();
  const asked = askFirst({ question: 'q', button: 'Rename', tone: 'choice', value: 'a.txt', doc });
  const d = shown();
  d.getBoundingClientRect = () => ({ left: 10, right: 110, top: 10, bottom: 60 });
  // The press began on the text box (the event target is the box), the release landed on the backdrop.
  d.fire('mousedown', { target: d.all('input')[0], clientX: 50, clientY: 30 });
  d.fire('click', { target: d, clientX: 200, clientY: 30 });
  assert.equal(d.open, true, 'a press that began inside does not close it');
  d.fire('mousedown', { target: d, clientX: 200, clientY: 30 });
  d.fire('click', { target: d, clientX: 200, clientY: 30 });
  assert.equal(await asked, null);
});

test('Enter while an input method is still composing does not submit the rename', async () => {
  const { doc, shown } = page();
  const asked = askFirst({ question: 'q', button: 'Rename', tone: 'choice', value: 'a.txt', doc });
  shown().all('input')[0].fire('keydown', { key: 'Enter', isComposing: true });
  assert.ok(shown(), 'still open');
  shown().all('input')[0].fire('keydown', { key: 'Enter', isComposing: false, keyCode: 229 });
  assert.ok(shown(), 'Safari\'s composing Enter (keyCode 229) is ignored too');
  shown().all('input')[0].fire('keydown', { key: 'Enter' });
  assert.equal(await asked, 'a.txt');
});

test('an open question holds the timed refresh: the real hold reads isAsking()', async () => {
  const { doc, shown } = page();
  assert.equal(redrawHold({ dialog: isAsking() }), null);
  const asked = askFirst({ question: 'Merge it?', button: 'Merge', tone: 'go', doc });
  assert.equal(redrawHold({ dialog: isAsking() }), 'dialog', 'the beat leaves the page alone while the question is open');
  buttonNamed(shown(), 'Merge').click();
  await asked;
  assert.equal(redrawHold({ dialog: isAsking() }), null, 'and carries on once it is answered');
  assert.match(read('app.mjs'), /dialog: Boolean\(main\.querySelector\('dialog\[open\]'\)\) \|\| isAsking\(\)/, 'app.mjs hold() counts the open question');
});

test('a change of the page\'s address answers no and closes the question; a refresh does not', async () => {
  const { doc, shown } = page();
  const asked = askFirst({ question: 'Merge PR #12?', button: 'Merge', tone: 'go', doc });
  closeAsk();
  assert.equal(await asked, false);
  assert.equal(shown(), undefined);
  assert.equal(isAsking(), false);
  closeAsk(); // nothing open: nothing happens
  assert.match(read('app.mjs'), /if \(!timed\) \{\n    closeAsk\(\);/, 'route() closes it for every call but the timed refresh\'s own, never by the shared refreshing flag');
  assert.match(read('app.mjs'), /const timed = place !== null;/, 'only the timed refresh passes a place');
  assert.doesNotMatch(read('app.mjs'), /if \(!refreshing\) closeAsk\(\)/);
});

test('a timed redraw already reading when the question opens gives up on its next answered read; an ordinary draw, or no question, does not', async () => {
  const { doc, shown } = page();
  const timed = new Map(); markTimed(timed);
  const ordinary = new Map();
  giveUpIfAsking(timed); // no question yet: the redraw carries on
  const asked = askFirst({ question: 'Merge PR #12?', button: 'Merge', tone: 'go', doc });
  assert.throws(() => giveUpIfAsking(timed), HeldByQuestion, 'the timed redraw stops before it replaces the page');
  giveUpIfAsking(ordinary); // a draw he asked for (a link, Back) is not held
  giveUpIfAsking(null);
  buttonNamed(shown(), 'Cancel').click();
  assert.equal(await asked, false);
  giveUpIfAsking(timed); // answered: the next beat's redraw reads freely
  const src = read('app.mjs');
  assert.match(src, /if \(!write\) giveUpIfAsking\(reads\);\n  if \(!write\) reads\?\.set\(path/, 'api() checks each read before it is kept');
  assert.match(src, /if \(err instanceof HeldByQuestion\) return false;/, 'route() ends quietly: no stale line, the page as it was');
  assert.match(src, /if \(!timed\) \{\n    closeAsk\(\);[\s\S]*?leavingPage\(true\);\n    leaving = true;\n    recording = null;\n  \} else markTimed\(reads\);/);
});

test('a question open when the session ends is closed before the sign-in form draws', () => {
  assert.match(read('app.mjs'), /function drawSignIn\(problem\) \{[\s\S]*?signedOutHeader\([^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*closeAsk\(\);\n\s*main\.innerHTML = renderSignIn/);
});

test('while an ordinary route() is drawing, a question asked of the old page answers no at once; a timed redraw does not block it', async () => {
  const { doc, shown } = page();
  leavingPage(true); // a link was pressed and the new page is still reading
  assert.equal(await askFirst({ question: 'Merge PR #12?', button: 'Merge', tone: 'go', doc }), false, 'no dialog, nothing to confirm over another page');
  assert.equal(await askFirst({ question: 'Name?', button: 'Rename', tone: 'choice', value: 'x', doc }), null);
  assert.equal(shown(), undefined, 'no dialog was drawn');
  assert.equal(isAsking(), false);
  leavingPage(false); // the draw ended
  const asked = askFirst({ question: 'Merge PR #12?', button: 'Merge', tone: 'go', doc });
  assert.equal(isAsking(), true, 'once the page is settled a question opens as usual');
  buttonNamed(shown(), 'Cancel').click();
  assert.equal(await asked, false);
  leavingPage(false); // an extra end never leaves the count below zero
  const again = askFirst({ question: 'Merge PR #12?', button: 'Merge', tone: 'go', doc });
  assert.equal(isAsking(), true);
  buttonNamed(shown(), 'Cancel').click();
  await again;
});

test('a read a page may do without still stops a timed redraw behind an open question', async () => {
  const { doc, shown } = page();
  const timed = new Map(); markTimed(timed);
  const asked = askFirst({ question: 'Delete SP-1?', button: 'Delete', tone: 'danger', doc });
  // The shape of the swallowing reads in drawProject and drawConsole: the stage colours are optional, the question is not.
  const optionalRead = async () => { giveUpIfAsking(timed); return {}; };
  const swallowed = await optionalRead().then((v) => v, (err) => { keepHeld(err); return {}; }).then(() => 'drew', (err) => (err instanceof HeldByQuestion ? 'gave up' : 'other'));
  assert.equal(swallowed, 'gave up', 'the redraw stops instead of replacing the page behind the Delete question');
  keepHeld(new Error('the tracker answered 500.')); // an ordinary failure is still swallowed by the caller
  buttonNamed(shown(), 'Cancel').click();
  await asked;
  for (const [file, pattern] of [['page-tasks.mjs', /api\('GET', '\/stage-colours'\)\.then\(stageLooks, \(err\) => \{ keepHeld\(err\);/], ['page-console.mjs', /api\('GET', '\/stage-colours'\)\.catch\(\(err\) => \{ keepHeld\(err\);/]]) {
    assert.match(read(file), pattern, `${file}: the optional read lets the held-by-question stop through`);
  }
});

test('an ordinary route() forgets the timed redraw\'s reads and ends its leaving count even when the draw fails', () => {
  const src = read('app.mjs');
  assert.match(src, /leavingPage\(true\);\n    leaving = true;\n    recording = null;/, 'its own /me read is never taken for the timed redraw\'s');
  assert.match(src, /if \(leaving\) leavingPage\(false\);\n    drawing -= 1;/, 'the count ends in finally, if the draw never reached its page');
});

test('the leaving count ends once the new page is drawn, while the header counts are still reading, and only once', async () => {
  const src = read('app.mjs');
  assert.match(src, /place\?\.restore\(\);\n[^\n]*\n    if \(leaving\) \{ leaving = false; leavingPage\(false\); \}\n    const kept/, 'ended right after the page is drawn, before the count reads');
  assert.ok(src.indexOf('if (leaving) { leaving = false; leavingPage(false); }') < src.indexOf('if (!waiting) await refreshCount();'), 'before any await of the header counts');
  // The order of events: link pressed, page drawn, count still reading, Merge pressed.
  const { doc, shown } = page();
  leavingPage(true);
  let leaving = true;
  const endOnce = () => { if (leaving) { leaving = false; leavingPage(false); } };
  endOnce(); // page drawn
  const asked = askFirst({ question: 'Merge PR #12?', button: 'Merge', tone: 'go', doc }); // count still reading
  assert.equal(isAsking(), true, 'the drawn page\'s Merge button opens its question');
  endOnce(); // finally runs: a second end changes nothing
  buttonNamed(shown(), 'Cancel').click();
  assert.equal(await asked, false);
});
