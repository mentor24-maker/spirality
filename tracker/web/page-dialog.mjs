/**
 * Spirality's own "Are you sure?" dialog (Alphire UX 9 and 3.9), in place of
 * the browser's confirm() and prompt(), which no style can reach.
 *
 * One dialog for every question: a corner ×, Escape closes it, the keyboard
 * stays inside it (a modal <dialog> does that), and the button that opened it
 * gets the keyboard back. Cancel, the × and Escape all answer "no"; only the
 * named button answers "yes", once.
 *
 * It is appended to <body>, never to the page's <main>, so a redraw of <main>
 * neither closes it nor changes what it is asking: the words are fixed when it
 * opens, and the caller's own closure holds the ticket. The timed refresh does
 * not redraw behind it at all: app.mjs asks isAsking() and holds the beat while
 * a question is open, and a redraw already reading when the question opens gives
 * up before it replaces the page, so the button a handler holds is still on the
 * page when the answer comes. A change of the page's address (Back, a link) answers no
 * through closeAsk(), so a question never stays over a different page.
 * Its answer arrives later than the browser's did, so a caller does nothing
 * (posts, deletes, merges) until the promise settles, and a second question
 * asked while one is open answers "no" at once, so a double press does nothing.
 *
 * No imports: this file is loaded by every page and must not meet an import
 * cycle (DOCTRINE: a page file reading app.mjs at load time hangs the page).
 */

/** The three colours a dialog's go-ahead button takes: red removes, green goes ahead, blue chooses. */
export const ASK_TONES = Object.freeze({ danger: 'btn btn-danger', go: 'btn btn-save', choice: 'btn btn-primary' });

let open = false;
let closeNow = null;

// Safari does not focus a button when it is clicked, so activeElement may not be the button that opened a
// question. The last button pressed is, so a capture listener remembers it for the keyboard's way back.
let pressed = null;
if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('click', (e) => { pressed = e.target?.closest?.('button') ?? null; }, true);
}

/** True while a question is open: the timed refresh holds its redraw. */
export const isAsking = () => open;

/** A timed refresh's read that came back after a question opened: the redraw gives up, the next beat tries again. */
export class HeldByQuestion extends Error {}
const timedReads = new WeakSet();
/** Note the read record of a timed refresh's redraw: only its reads give way to an open question. */
export const markTimed = (reads) => { timedReads.add(reads); };
/** Called as each read of a redraw is answered, before anything is drawn from it: a timed redraw that finds a question open stops, so the page is never replaced behind it. */
export function giveUpIfAsking(reads) { if (open && reads && timedReads.has(reads)) throw new HeldByQuestion(); }

/** A draw's read that came back after the reader moved on to another page or picked again: that draw ends without a word, whatever the read said. */
export class LeftBehind extends HeldByQuestion {
  constructor() { super('another view took its place.'); }
}
const liveReads = new Set();
const leftReads = new WeakSet();
/** Note the read record of a draw that begins, until drawEnds. */
export const drawBegins = (reads) => { liveReads.add(reads); };
export const drawEnds = (reads) => { liveReads.delete(reads); };
/** A newer view begins: every draw still waiting for an answer is left behind, so it can no longer replace what is on screen. */
export function leaveDraws() {
  for (const reads of liveReads) leftReads.add(reads);
  liveReads.clear();
}
export const isLeft = (reads) => Boolean(reads) && leftReads.has(reads);
export function giveUpIfLeft(reads) { if (isLeft(reads)) throw new LeftBehind(); }

/** For a read a page may do without: it must not swallow the whole redraw being stopped, by a question opening during a timed one or by a newer view taking its place. */
export function keepHeld(err) { if (err instanceof HeldByQuestion) throw err; }

// While an ordinary route() (a link, Back, a save's redraw) is drawing, the old page is on its way out: a question
// asked of it now would sit over another page, or its button would be replaced behind it, so it answers no at once.
let leaving = 0;
/** An ordinary route() begins (true) or ends (false). */
export function leavingPage(on) { leaving = Math.max(0, leaving + (on ? 1 : -1)); }

/** Answer no to the open question, if any (the page's address changed). */
export function closeAsk() { if (closeNow) closeNow(); }

const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The dialog's inside, as markup the button check can read. Every word is escaped; the tone picks the go-ahead button's kind. */
export function renderAsk({ question, button, tone = 'danger', value }) {
  const go = {
    danger: `<button type="button" class="btn btn-danger ask-go">${escape(button)}</button>`,
    go: `<button type="button" class="btn btn-save ask-go">${escape(button)}</button>`,
    choice: `<button type="button" class="btn btn-primary ask-go">${escape(button)}</button>`,
  }[tone] ?? `<button type="button" class="btn btn-danger ask-go">${escape(button)}</button>`;
  return `<button type="button" class="close" aria-label="Dismiss">×</button>
    <p class="ask-question" id="ask-question">${escape(question)}</p>
    ${value === undefined ? '' : `<input type="text" class="ask-input" aria-label="${escape(question)}" value="${escape(value)}">`}
    <div class="row"><button type="button" class="btn ask-cancel">Cancel</button>${go}</div>`;
}

/** True when a click on the dialog itself landed outside its edges (the backdrop), not on its padding. */
function outside(e, dialog) {
  if (typeof dialog.getBoundingClientRect !== 'function') return true;
  const r = dialog.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

/**
 * Ask a question in a dialog.
 *
 *   askFirst({ question, button: 'Delete', tone: 'danger' })      -> true | false
 *   askFirst({ question, button: 'Rename', tone: 'choice', value: 'old name' }) -> the typed text | null
 *
 * `question` is plain text (escaped, never HTML). With `value` given the
 * dialog holds a text box starting with it, and answers the typed text on the
 * go-ahead button, or `null` on Cancel, ×, Escape or a click outside.
 */
export function askFirst({ question, button, tone = 'danger', value, doc = document, opener = pressed?.isConnected ? pressed : doc.activeElement }) {
  if (open || leaving > 0) return Promise.resolve(value === undefined ? false : null);
  open = true;
  const text = value !== undefined;
  const dialog = doc.createElement('dialog');
  dialog.className = 'ask-dialog';
  dialog.setAttribute('aria-labelledby', 'ask-question');
  dialog.innerHTML = renderAsk({ question, button, tone, value });
  const box = dialog.querySelector('.ask-input');
  return new Promise((resolve) => {
    let answered = false;
    const finish = (yes) => {
      if (answered) return;
      answered = true;
      open = false;
      closeNow = null;
      const typed = box ? box.value : null;
      if (dialog.open) dialog.close();
      dialog.remove();
      // The keyboard goes back to the button that opened the question, if the page still has it.
      if (opener?.isConnected && typeof opener.focus === 'function') opener.focus();
      resolve(text ? (yes ? typed : null) : yes);
    };
    dialog.querySelector('.ask-go').addEventListener('click', () => finish(true));
    dialog.querySelector('.ask-cancel').addEventListener('click', () => finish(false));
    dialog.querySelector('.close').addEventListener('click', () => finish(false));
    // Escape fires "cancel" on a modal dialog; a click on the backdrop lands on the dialog itself.
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); });
    // Only a click that also began on the backdrop closes it: a drag out of the text box, released outside, keeps the typed name.
    let beganOutside = false;
    dialog.addEventListener('mousedown', (e) => { beganOutside = e.target === dialog && outside(e, dialog); });
    dialog.addEventListener('click', (e) => { if (beganOutside && e.target === dialog && outside(e, dialog)) finish(false); beganOutside = false; });
    closeNow = () => finish(false);
    // A key that only picks a character in an input method (Japanese, Chinese, Korean) is not an Enter; Safari sends it with isComposing already false and keyCode 229.
    if (box) box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); finish(true); } });
    doc.body.append(dialog);
    dialog.showModal();
    (box ?? dialog.querySelector('.ask-cancel')).focus();
    if (box) box.select();
  });
}
