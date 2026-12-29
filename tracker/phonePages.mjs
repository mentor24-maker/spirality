/**
 * Every page address the tracker serves as a page, each with the phone check
 * it passed (SP-840). tracker/web-phone-pages.test.mjs fails when
 * tracker/server.mjs serves an address that is not named here, so a new page
 * cannot skip the phone check. `at` is an address the demo tracker answers;
 * `check` says what was looked at and where.
 */
const WIDTHS = 'Measured at 390 and 360 pixels wide in headless Chrome against the demo tracker: the document was no wider than the window';
const BOX = `${WIDTHS}; a wide table scrolls inside its own box.`;
const FIT = `${WIDTHS}.`;

export const PHONE_PAGES = [
  { at: '/', check: FIT },
  { at: '/tasks', check: BOX },
  { at: '/board', check: BOX },
  { at: '/list', check: BOX },
  { at: '/new', check: BOX },
  { at: '/lanes', check: BOX },
  { at: '/console', check: FIT },
  { at: '/mlist', check: FIT },
  { at: '/search', check: FIT },
  { at: '/t/SP-1', check: FIT },
  { at: '/settings', check: BOX },
  { at: '/set-password', check: FIT },
  { at: '/users', check: BOX },
  { at: '/topics', check: BOX },
  { at: '/projects', check: BOX },
  { at: '/projects/new', check: FIT },
  { at: '/projects/spirality', check: FIT },
  { at: '/projects/spirality/overview', check: FIT },
  { at: '/projects/spirality/edit', check: FIT },
  { at: '/setup/spirality', check: FIT },
  { at: '/setup/spirality/answers', check: FIT },
  { at: '/reporting', check: BOX },
  { at: '/reporting/usage', check: FIT },
  { at: '/docs', check: BOX },
  { at: '/docs/spirality/README.md', check: FIT },
];
