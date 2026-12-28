/**
 * The Menu button on a phone (SP-836): it opens the site links, who is
 * signed in and Sign Out, which phone.css folds away at a phone's width.
 * Part of Dane's page; app.mjs imports this file. It imports nothing back,
 * so the page cannot hang on a load-order cycle.
 *
 * It closes on a pick, on Escape (focus returns to the button) and on a tap
 * outside the header. The button's aria-expanded tells a screen reader which.
 */
export const OPEN_CLASS = 'menu-open';

/** Wire `button` to open and close `header`'s menu; returns the close function. */
export function wireMenu(button, header, doc = document) {
  const set = (open) => {
    header.classList.toggle(OPEN_CLASS, open);
    button.setAttribute('aria-expanded', String(open));
  };
  const close = () => set(false);
  button.addEventListener('click', () => set(!header.classList.contains(OPEN_CLASS)));
  // A pick: any link or button in the header other than the Menu button itself.
  header.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target.closest('a, button') : null;
    if (target && target !== button) close();
  });
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !header.classList.contains(OPEN_CLASS)) return;
    close();
    button.focus();
  });
  doc.addEventListener('click', (e) => {
    if (e.target instanceof Node && !header.contains(e.target)) close();
  });
  window.addEventListener('popstate', close);
  return close;
}
