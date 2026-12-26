/**
 * Spirality's own "Are you sure?" dialog (Alphire UX 9 and 3.9), in place of
 * the browser's confirm() and prompt(), which no style can reach.
 *
 * One dialog for every question: a corner ×, Escape closes it, the keyboard
 * stays inside it (a modal <dialog> does that), and the button that opened it
 * gets the keyboard back. Cancel, the × and Escape all answer "no"; only the
 * named button answers "yes", once.
 *
 * It is appended to <body>, never to the page's <main>, so the timed refresh
 * that redraws <main> neither closes it nor changes what it is asking: the
 * words are fixed when it opens, and the caller's own closure holds the ticket.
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

const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The dialog's inside, as markup the button check can read. Every word is escaped; the tone picks the go-ahead button's kind. */
export function renderAsk({ question, button, tone = 'danger', value }) {
  const go = {
    danger: `<button type="button" class="btn btn-danger ask-go">${escape(button)}</button>`,
    go: `<button type="button" class="btn btn-save ask-go">${escape(button)}</button>`,
    choice: `<button type="button" class="btn btn-primary ask-go">${escape(button)}</button>`,
  }[tone] ?? `<button type="button" class="btn btn-danger ask-go">${escape(button)}</button>`;
  return `<button type="button" class="close" aria-label="Close">×</button>
    <p class="ask-question">${escape(question)}</p>
    ${value === undefined ? '' : `<input type="text" class="ask-input" aria-label="${escape(question)}" value="${escape(value)}">`}
    <div class="row"><button type="button" class="btn ask-cancel">Cancel</button>${go}</div>`;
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
export function askFirst({ question, button, tone = 'danger', value, doc = document, opener = doc.activeElement }) {
  if (open) return Promise.resolve(value === undefined ? false : null);
  open = true;
  const text = value !== undefined;
  const dialog = doc.createElement('dialog');
  dialog.className = 'ask-dialog';
  dialog.setAttribute('aria-label', 'Confirm');
  dialog.innerHTML = renderAsk({ question, button, tone, value });
  const box = dialog.querySelector('.ask-input');
  return new Promise((resolve) => {
    let answered = false;
    const finish = (yes) => {
      if (answered) return;
      answered = true;
      open = false;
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
    dialog.addEventListener('click', (e) => { if (e.target === dialog) finish(false); });
    if (box) box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } });
    doc.body.append(dialog);
    dialog.showModal();
    (box ?? dialog.querySelector('.ask-cancel')).focus();
    if (box) box.select();
  });
}
