#!/usr/bin/env node
/**
 * A throwaway tracker with test data, for trying Dane's page by hand:
 *
 *   node tracker/demo.mjs
 *
 * It makes a fresh store in a temporary folder (never the real one), fills
 * it from tracker/demoData.mjs, starts the server on a free port and prints
 * the address, the test operator's email and a fresh password to sign in
 * with, and a set-password link for the operator, as the setup email would
 * carry. "Forgot password?" and the Users page's invites send nothing:
 * each email is printed here instead, an invite with its link on a line of
 * its own (`Invite link for <email>: <link>`). It also makes a demo outside
 * site, `demo-site`, whose page is http://localhost:3000/spirality, and
 * prints its token, so the Users page can send an invite's link there and
 * "Forgot password?" can be tried through it (docs/OUTSIDE_SITE_API.md).
 * The Tasks page's Pipeline Status pod reads scratch loop logs written to
 * the same folder. The Suggest Next Tasks box answers five made-up tasks
 * from a stand-in, without running Claude. All of it is for this throwaway store only and dies with it.
 * Ctrl-C stops it and deletes the folder.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './store.mjs';
import { CLOSE_PHRASE, GO_PHRASE, startServer } from './server.mjs';
import { DEMO_OWN_PROJECT, DEMO_TOPICS, demoAiAccounts, demoCodeSize, demoSqlFile, demoNewestRelease, demoPrState, demoSuggest, seedDemo, tickingClock, writeDemoLogs } from './demoData.mjs';
import { setPasswordUrl } from './account.mjs';
import { loadProjectConfig } from '../lib/projectConfig.mjs';
import { buildReport, dueWeek } from './progressReport.mjs';

/** The test operator's email, on a domain kept for examples, so nothing is ever sent to it. */
const DEMO_EMAIL = 'operator@example.com';

const dir = mkdtempSync(join(tmpdir(), 'tracker-demo-'));
const clock = tickingClock(Date.now() - 60 * 60_000);
const store = openStore(join(dir, 'tracker.db'), { now: clock });
const { operator } = seedDemo(store, { clock });
const password = randomBytes(9).toString('base64url');
store.setEmail(operator.id, DEMO_EMAIL);
store.setPassword(operator.id, password);
const site = store.createActor({ kind: 'machine', name: 'demo-site', siteUrl: 'http://localhost:3000/spirality' });
const siteToken = store.issueToken(site.id);
/**
 * The reset and invite emails, printed rather than sent: the demo's email
 * addresses are example ones. An invite's link is also printed on a line
 * of its own, to open in a private window.
 */
const printEmail = async ({ to, subject, text, kind, link }) => {
  console.log(`\n--- email to ${to} (printed, not sent) ---\nSubject: ${subject}\n\n${text}--- end of email ---\n`);
  if (kind === 'invite') console.log(`Invite link for ${to}: ${link}\n`);
};
const port = Number(process.env.TRACKER_PORT ?? 0);
// The Merge button posts the project config's first merge phrase, as on the real server.
let mergePhrase = null;
let config = null;
try { config = loadProjectConfig(); mergePhrase = config.mergePhrases[0] ?? null; } catch (err) { console.log(`no Merge button: the project config is not usable (${err.message}).`); }
// The Suggest Next Tasks info box (SP-305): Alpha gets this repository as
// its GitHub repository, so a suggested file opens a real file there, and
// the topics the stand-in suggestions name.
if (config?.githubRepo) store.updateProject('alpha', { repo: config.githubRepo });
for (const name of DEMO_TOPICS) store.addTopic({ project: 'alpha', name, actor: operator.id });
// Twelve earlier weeks of Dev Progress Reports on Alpha, so the Docs page
// shows ten and View More Reports (SP-487); this week's is written when the
// page first reads the list, as on the real tracker.
for (let weeks = 12; weeks >= 1; weeks -= 1) {
  const when = new Date(Date.now() - weeks * 7 * 24 * 60 * 60_000);
  const report = buildReport({ project: store.getProject('alpha'), ...dueWeek(when), tickets: store.listTickets('alpha'), liveMoves: store.statusMoves('alpha', 'live'), at: when.toISOString() });
  store.saveProgressReport({ project: 'alpha', ...report, at: when.toISOString() });
}
const accountMail = { send: printEmail, pageUrl: null, projectName: 'Demo' };
// The Pipeline Status pod reads scratch logs in the demo's own folder, never
// the Mini's real ones, written as Alpha's, so the Settings page shows what
// Alpha's lanes last used beside each wake time (SP-236) and Alpha's pause
// switches show in the pod (SP-237).
writeDemoLogs(dir, 'alpha');
const pipeline = { logDir: dir, slug: 'alpha' };
// The pull requests' state on GitHub is a stand-in (SP-226): the demo never calls GitHub.
const server = await startServer({ store, port, log: (line) => console.log(line), mergePhrase, closePhrase: CLOSE_PHRASE, goPhrase: GO_PHRASE, accountMail, pipeline, readPrState: demoPrState,
  // The codebase's size on GitHub is a stand-in too: a made-up figure, never GitHub (SP-441).
  readCodeSize: demoCodeSize,
  readSqlFile: demoSqlFile,
  // The Settings page's Spirality Release group: Alpha stands in for Spirality's own project, and the newest release is a stand-in too (SP-275).
  ownProject: DEMO_OWN_PROJECT, newestRelease: demoNewestRelease,
  // The Settings page's AI Account table: made-up accounts in memory, never Doppler or Claude (SP-798).
  ...demoAiAccounts(store),
  // The Tasks page's Suggest Next Tasks box: a quick stand-in that answers five made-up tasks, never Claude (SP-251).
  suggest: { run: demoSuggest() },
  // The hang-up check runs at start, so the Console and Lanes show their red dot on the demo's ticket that can never start (SP-816), and a green one on the ticket for a hand-run session (SP-884).
  hangupsOn: true,
  // The Reporting page's video button: a stand-in that climbs to 100 percent in a few seconds and saves a tiny made-up test pattern, never Chrome or ffmpeg (SP-878).
  films: { dir: join(dir, 'films'), db: join(dir, 'tracker.db'), script: fileURLToPath(new URL('./demoFilm.mjs', import.meta.url)) } });
accountMail.pageUrl = `http://127.0.0.1:${server.address().port}`;

console.log(`\nDemo tracker (test data only) at http://127.0.0.1:${server.address().port}/`);
console.log(`Sign in as ${operator.name} with this throwaway email and password:\n\n  email:    ${DEMO_EMAIL}\n  password: ${password}\n`);
const link = store.makeLink({ purpose: 'setup', email: DEMO_EMAIL, actor: operator.id, madeBy: operator.id });
console.log(`Set-password link for ${operator.name} (test data only): ${setPasswordUrl(`http://127.0.0.1:${server.address().port}`, link.token)}\n`);
console.log(`Demo outside site "${site.name}" (actor ${site.id}), page ${store.siteUrlOf(site.id)}, token (test data only): ${siteToken}\n`);
console.log('Ctrl-C stops it and deletes the test data.');

function stop() {
  server.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
