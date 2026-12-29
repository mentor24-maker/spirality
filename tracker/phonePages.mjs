/**
 * Every page address the tracker serves as a page, each with the phone check
 * it passed (SP-840). tracker/web-phone-pages.test.mjs fails when the server
 * (the lists exported from tracker/server.mjs) answers an address that no
 * entry here matches, and when an entry names a ticket, project, document or
 * command the demo tracker does not have, so a check cannot be recorded for a
 * page that drew an error. `at` is an address the demo tracker answers (the
 * ticket, project, document and command it names are the demo's); `needs`
 * names what the page reads from the demo; `check` says what was looked at.
 *
 * A page is walked with `node tracker/demo.mjs` in headless Chrome at 390 and
 * 360 pixels wide. The setup pages need a server that can read setups, which
 * the demo is not, so they are walked on a scratch copy of it that passes
 * `setup`. Reporting API Usage is walked with usage rows added (POST
 * /projects/alpha/usage), as without them its filter bar and tables are not
 * drawn.
 */
const WIDTHS = 'Measured at 390 and 360 pixels wide in headless Chrome against the demo tracker: the document was no wider than the window';
const BOX = `${WIDTHS}; a wide table scrolls inside its own box.`;
const FIT = `${WIDTHS}.`;
const DEMO_TICKET = 'AL-1';
const DEMO_PROJECT = 'alpha';

export const PHONE_PAGES = [
  { at: '/', check: FIT },
  { at: '/tasks', check: BOX },
  { at: '/board', check: BOX },
  { at: `/board/${DEMO_PROJECT}`, needs: { project: DEMO_PROJECT }, check: BOX },
  { at: '/list', check: BOX },
  { at: `/list/${DEMO_PROJECT}`, needs: { project: DEMO_PROJECT }, check: BOX },
  { at: '/new', check: BOX },
  { at: '/lanes', check: BOX },
  { at: `/lanes/${DEMO_PROJECT}`, needs: { project: DEMO_PROJECT }, check: BOX },
  { at: '/console', check: FIT },
  { at: '/mlist', check: FIT },
  { at: '/search', check: FIT },
  { at: `/t/${DEMO_TICKET}`, needs: { ticket: DEMO_TICKET }, check: FIT },
  { at: '/settings', check: BOX },
  { at: '/set-password', check: `${FIT} Opened with the set-password link the demo prints; the bare address says the link is not valid, so it was not what was measured.` },
  { at: '/users', check: BOX },
  { at: '/topics', check: BOX },
  { at: '/projects', check: BOX },
  { at: '/projects/new', check: FIT },
  { at: `/projects/${DEMO_PROJECT}`, needs: { project: DEMO_PROJECT }, check: FIT },
  { at: `/projects/${DEMO_PROJECT}/overview`, needs: { project: DEMO_PROJECT }, check: BOX },
  { at: `/projects/${DEMO_PROJECT}/edit`, needs: { project: DEMO_PROJECT }, check: FIT },
  { at: '/setup/new', check: `${FIT} Walked on a scratch copy of the demo that can read setups.` },
  { at: `/setup/${DEMO_PROJECT}`, check: `${FIT} Walked on a scratch copy of the demo that can read setups.` },
  { at: `/setup/${DEMO_PROJECT}/answers`, check: `${FIT} Walked on a scratch copy of the demo that can read setups.` },
  { at: '/reporting', check: BOX },
  { at: '/reporting/usage', check: `${WIDTHS}, with 80 usage rows added so the filter bar and tables are drawn; a wide table scrolls inside its own box.` },
  { at: '/docs', check: BOX },
  { at: '/docs/spirality/PLAN.md', needs: { doc: 'PLAN.md' }, check: FIT },
  { at: '/docs/commands/loop-build', needs: { command: 'loop-build' }, check: FIT },
  { at: '/docs/commands/audit', needs: { command: 'audit' }, check: BOX },
  { at: `/docs/progress-reports/${DEMO_PROJECT}/1`, needs: { report: { project: DEMO_PROJECT, id: 1 } }, check: BOX },
];
