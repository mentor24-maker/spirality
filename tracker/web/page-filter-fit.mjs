/**
 * A filter bar that stays one row (SP-771, Alphire UX 8.10, docs/UI_DOCTRINE.md
 * section 4): the last step when sizing alone is not enough. The bar is drawn
 * whole first. When its controls would wrap onto a second row, the foldable
 * ones move into a small panel and the bar shows only what stays (the Search
 * box), a **Filters** button and **Clear**. The controls are moved, never
 * copied, so every listener the page put on them keeps working.
 *
 * The Console and Search use it; another bar can by calling wireFilterFit.
 *
 * No imports: this file is loaded by every page and must not meet an import
 * cycle (a page file reading app.mjs at load time hangs the page).
 */

/** The button's words: "Filters (2)" with two filters in use, "Filters" with none. */
export function filtersLabel(count) {
  return count > 0 ? `Filters (${count})` : 'Filters';
}

/**
 * How many filters are in use: the pickers (anything with a `value`) set to
 * something other than Any, which is the empty value. A picker greyed out
 * (disabled) is not in use. Text boxes such as Ticket Number are lookups, and
 * the Features key's buttons are not filters, so neither is passed in.
 */
export function filterCount(selects) {
  return [...selects].filter((s) => !s.disabled && s.value !== '').length;
}

/**
 * Whether a bar's items have wrapped: `boxes` is each shown item's `{ top,
 * bottom }`. Items of one row all lie inside that row, so one starting at or
 * below where another ends is on a second row. (Comparing tops alone would
 * call a short label and a tall box on one row two rows, because the row
 * centres them.)
 */
export function wrapped(boxes) {
  const list = [...boxes];
  if (list.length < 2) return false;
  return Math.max(...list.map((b) => b.top)) >= Math.min(...list.map((b) => b.bottom));
}

/** Put every picker back to Any (All Projects for Project), which is the empty choice. */
export function clearSelects(selects) {
  for (const s of selects) s.value = '';
}

/** The bar whose panel was open, so a redraw of the page (the Console draws itself every minute) keeps it open. */
let openFor = null;
let watching = null;
/** Whether focus was last inside the panel, so a redraw (which drops it) can put it back on the Filters button, which does not hold the Console's minute refresh the way a picker does. */
let focusInPanel = false;

/**
 * Wire the page's filter bar (the Tasks header's `.tasks-bar`). `fold` lists the selectors of the controls that go into the
 * panel when the bar cannot fit them (the controls that stay are left out);
 * `key` names the bar for the open panel; `clear` is the page's own way to put
 * every filter back (it redraws the page, so it is the page's to write).
 * `whole()` answers true while the bar must be left unfolded (the List's edit
 * bar, SP-854, which fits by sizing). Answers the function that fits the bar
 * again, for a page that changes what the bar shows.
 */
export function wireFilterFit({ fold, key, clear, whole = () => false }) {
  const bar = document.querySelector('.tasks-bar');
  if (!bar) return () => {};
  // A redraw wires a new bar: let go of the old one's watchers.
  watching?.observer.disconnect();
  if (watching) {
    document.removeEventListener('focusin', watching.track);
    document.removeEventListener('click', watching.outside);
    document.removeEventListener('keydown', watching.escape);
  }
  if (openFor !== key) openFor = null;
  const id = `filters-panel-${key}`;
  // Drawn as HTML, like every other button on the page (UI_DOCTRINE 3): the standard kind, no size of its own.
  bar.insertAdjacentHTML('beforeend', `<button type="button" class="btn filters-button" aria-expanded="false" aria-controls="${id}" hidden>Filters</button>`
    + '<button type="button" class="btn filters-clear" hidden>Clear</button>'
    + `<div class="filters-panel" id="${id}" role="group" aria-label="Filters" hidden></div>`);
  const [button, clearButton, panel] = [bar.querySelector(':scope > .filters-button'), bar.querySelector(':scope > .filters-clear'), bar.querySelector(':scope > .filters-panel')];
  bar.classList.add('fits-one-row');

  // Each foldable item keeps a marker where it sat, so folding and unfolding put it back in its own place.
  const marks = fold.flatMap((selector) => [...bar.querySelectorAll(`:scope > ${selector}`)]).map((el) => {
    const mark = document.createComment('');
    el.before(mark);
    return [el, mark];
  });
  const unfold = () => {
    for (const [el, mark] of marks) mark.before(el);
    for (const el of [button, clearButton, panel]) el.hidden = true;
  };

  const count = () => filterCount(panel.querySelectorAll('select'));
  const say = () => { button.textContent = filtersLabel(count()); };
  const setOpen = (on) => {
    panel.hidden = !on;
    button.setAttribute('aria-expanded', String(on));
    openFor = on ? key : null;
    if (!on) focusInPanel = false;
  };
  const folded = () => !button.hidden;
  const fit = () => {
    if (!bar.isConnected) return;
    const wasOpen = !panel.hidden;
    // Moving controls drops focus: keep the one that had it and focus it again after.
    const focused = bar.contains(document.activeElement) ? document.activeElement : null;
    unfold();
    if (whole()) { openFor = null; refocus(focused); return; }
    // Search's pickers sit in a box drawn as `display: contents`, so it is their own items that wrap, not the box.
    const items = [...bar.children].flatMap((c) => (getComputedStyle(c).display === 'contents' ? [...c.children] : [c]));
    const shown = items.filter((c) => c.getClientRects().length > 0);
    if (!wrapped(shown.map((c) => ({ top: c.offsetTop, bottom: c.offsetTop + c.offsetHeight })))) { refocus(focused); return; }
    for (const [el] of marks) panel.append(el);
    button.hidden = false;
    clearButton.hidden = false;
    say();
    setOpen(wasOpen || openFor === key);
    refocus(focused);
  };
  const refocus = (el) => {
    if (el?.isConnected && !el.closest('[hidden]') && document.activeElement !== el) el.focus();
  };

  button.addEventListener('click', () => setOpen(panel.hidden));
  clearButton.addEventListener('click', () => {
    // The Search box empties too; the page's `clear` puts the pickers back and redraws.
    clear();
  });
  panel.addEventListener('change', say);
  // Remember whether focus is in the panel: a pick redraws the page, and the new bar puts focus on the Filters button.
  const track = (e) => { focusInPanel = panel.contains(e.target); };
  document.addEventListener('focusin', track);
  // Escape closes the panel wherever focus is (after a redraw it may be on the page body).
  const escape = (e) => {
    if (e.key !== 'Escape' || !folded() || panel.hidden) return;
    setOpen(false);
    button.focus();
  };
  document.addEventListener('keydown', escape);
  // A click anywhere else closes the panel.
  const outside = (e) => {
    if (!folded() || panel.hidden || panel.contains(e.target) || button.contains(e.target)) return;
    setOpen(false);
  };
  document.addEventListener('click', outside);

  fit();
  // A redraw dropped focus from a control in the open panel: put it on the Filters button.
  if (focusInPanel && folded() && !panel.hidden && !bar.contains(document.activeElement)) button.focus();
  // The window changing size, and a redraw (which wires a new bar), both fit again.
  const observer = new ResizeObserver(fit);
  observer.observe(bar);
  watching = { observer, outside, escape, track };
  return fit;
}
