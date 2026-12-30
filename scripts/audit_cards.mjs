#!/usr/bin/env node
/**
 * `npm run audit:cards` — the monthly audit card (SP-851), run by the relay on
 * every pass of every project.
 *
 *   npm run audit:cards                 act on answered cards, file this month's card if it is due
 *   npm run audit:cards -- --dry-run    print what would be filed or started, write nothing
 *
 * Once a month each project gets one ticket in its own queue asking Dane
 * whether to audit it (lib/auditCards.js decides when, what to recommend and
 * what the card says). This step:
 *
 *   1. finds the project's card tickets (tag `audit-card`). One filed but
 *      never handed over (an earlier pass stopped halfway) is handed over now,
 *      never filed twice;
 *   2. for a card the relay's hand-back returned to `Queued` with his answer,
 *      reads the answer without AI. A letter or `go`/`light`/`standard`/`deep`
 *      runs `npm run audit` for this project at that level (or, for skip or a
 *      close phrase, closes the card as Live, outcome wont-do, saying when the
 *      next card is due). A started audit is linked on the card, which closes
 *      as Live, outcome done. An answer it cannot read starts nothing and is
 *      asked once more. If the audit command refuses (another audit running,
 *      something paused, a usage limit), the card stays open, says why once,
 *      and the next pass tries again;
 *   3. files this month's card when it is due: after noon Mountain time on the
 *      project's day, no card is open, 28 days since the last finished audit
 *      and 21 since the last card, the project and pipeline not paused.
 *
 * Before starting an audit it looks for a report ticket filed since the answer,
 * so a pass that stopped halfway never starts a second one.
 *
 * No project is named here: the project, its repository and its settings come
 * from the project config, its day from its place in the tracker's list.
 *
 * EXIT CODES. 0 the step ran (or nothing was due, or a dry run). 1 something
 * could not be read or a write did not read back: the line says `FAILED` and
 * why, and the next relay pass tries again. 2 asked wrongly.
 *
 * Run by scripts/lib/relay_audit_cards.sh; a failure there raises the existing
 * failed-job alarm and never changes the relay's own result.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectConfig, namedProjectFolder } from '../lib/projectConfig.mjs';
import { runDoor as realDoor } from './lib/watchdogDoorCalls.mjs';
import { realPaused } from './audit.mjs';

const require = createRequire(import.meta.url);
const A = require('../lib/auditReport.js');
const C = require('../lib/auditCards.js');
const { isAcknowledgment } = require('../lib/mergeOnComment.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const SPIRALITY_ROOT = resolve(HERE, '..');
const HIS = new Set(['needs your input', 'ready to launch']);
const MERGED_LIMIT = 500;

const why = (r) => String((r && (r.stderr || r.stdout)) || 'it gave no reason').split('\n').map((l) => l.trim()).find((l) => l && !/^tracker: \d+ request/.test(l))?.slice(0, 200) || 'it gave no reason';
const parseJson = (r) => { try { return r && r.status === 0 ? JSON.parse(String(r.stdout || '').trim() || 'null') : null; } catch { return null; } };
/** The description part of `get`'s output: everything after the header's `---` line. */
function descriptionOf(text) {
  const t = String(text || '').replace(/\r\n?/g, '\n');
  const at = t.indexOf('\n---\n');
  return at < 0 ? '' : t.slice(at + 5).replace(/\s+$/, '');
}

function realGh(args) {
  const r = spawnSync('gh', args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
  return { ok: !r.error && r.status === 0, stdout: String(r.stdout || ''), stderr: String(r.error ? r.error.message : r.stderr || '') };
}

/** `npm run audit` for the project, run as its own process. */
function realStartAudit({ folder, level, changesOnly }) {
  const args = [join(SPIRALITY_ROOT, 'scripts', 'audit.mjs'), '--project', folder, '--level', level, ...(changesOnly ? ['--changes-only'] : [])];
  const r = spawnSync(process.execPath, args, { cwd: SPIRALITY_ROOT, encoding: 'utf8', env: { ...process.env, SPIRALITY_PROJECT: folder }, timeout: 10 * 60_000 });
  return { status: r.status === null ? 1 : r.status, stdout: String(r.stdout || ''), stderr: String(r.stderr || r.error?.message || '') };
}

/**
 * The step. Everything outside the process comes in through `deps`, so a test
 * reaches every branch with no GitHub, no tracker and no audit.
 *
 *   settings  { slug, repo, trackerUrl, changesOnly, folder }
 */
export function check({ dryRun = false, settings, now = new Date(), gh = realGh, door = realDoor, startAudit = realStartAudit, paused = () => null, say = console.log, complain = console.error }) {
  const failures = [];
  const fail = (text) => { failures.push(text); complain(`audit-cards FAILED: ${text}`); };
  const out = (text) => say(`audit-cards: ${text}`);
  const link = (id) => `${settings.trackerUrl}/t/${id}`;

  // 1. This project's place in the tracker's list, its name and every ticket (closed ones too).
  const listed = door(['release', 'list', '--json']);
  const projects = parseJson(listed);
  if (!Array.isArray(projects)) { fail(`the tracker's project list could not be read (${why(listed)}). Nothing was filed or started.`); return { code: 1, failures }; }
  const me = projects.find((p) => p.slug === settings.slug);
  if (!me || !Number.isInteger(me.place)) { fail(`this project (${settings.slug}) has no place in the tracker's project list, so its day cannot be worked out. Nothing was filed or started.`); return { code: 1, failures }; }
  const project = me.name || settings.slug;
  const all = door(['tickets', '--json', '--include-closed']);
  const rows = parseJson(all);
  if (!Array.isArray(rows)) { fail(`the tracker's tickets could not be read (${why(all)}). Nothing was filed or started.`); return { code: 1, failures }; }
  const tagged = (tag) => rows.filter((t) => (t.tags || []).includes(tag));
  const cards = tagged(C.CARD_TAG).map((t) => ({ id: t.id, status: String(t.status || '').toLowerCase(), created: t.created, outcome: t.outcome ?? null }));

  // The facts a card reports, read once and only when needed.
  let facts = null;
  const readFacts = () => {
    if (facts) return facts.ok ? facts : null;
    facts = { ok: false };
    // The newest FINISHED audit: its report's first line is a scope line. A running or failed one is never counted.
    const reports = tagged(A.REPORT_TAG).sort((a, b) => (Date.parse(b.created) || 0) - (Date.parse(a.created) || 0));
    let lastAudit = null;
    for (const t of reports) {
      const got = door(['get', '--task', t.id]);
      if (got.status !== 0) { fail(`the report ${t.id} could not be read (${why(got)}), so the last audit is not known. Nothing was filed or started.`); return null; }
      const scope = C.parseScope(A.firstLine(descriptionOf(got.stdout)));
      if (scope) { lastAudit = scope; break; }
    }
    const search = lastAudit ? ['--search', `merged:>=${lastAudit.date}`] : [];
    const merged = gh(['pr', 'list', '--repo', settings.repo, '--state', 'merged', ...search, '--limit', String(MERGED_LIMIT), '--json', 'number']);
    let list;
    try { list = merged.ok ? JSON.parse(merged.stdout) : null; } catch { list = null; }
    if (!Array.isArray(list)) { fail(`GitHub's merged pull requests for ${settings.repo} could not be read (${why(merged)}). Nothing was filed or started.`); return null; }
    const count = list.length;
    const rec = C.recommend({ merged: count, never: !lastAudit, changesOnly: settings.changesOnly });
    facts = { ok: true, lastAudit, merged: count, rec };
    return facts;
  };

  const pausedWhy = paused();

  // 2. Cards already filed.
  for (const c of cards) {
    if (c.status === 'live') {
      // Moved to Live but the outcome did not land last pass: set it now, from the note the card carries.
      if (!c.outcome) {
        const com = door(['comments', '--task', c.id, '--json']);
        const comments = parseJson(com);
        if (!Array.isArray(comments)) { fail(`card ${c.id} is Live with no outcome and could not be read (${why(com)}); the next pass tries again.`); continue; }
        const said = (mark) => comments.some((x) => x.author?.kind === 'machine' && String(x.text).includes(mark));
        const outcome = said(C.STARTED_MARK) ? 'done' : said(C.SKIP_MARK) ? 'wont-do' : null;
        if (!outcome) continue;
        if (dryRun) { out(`would set card ${c.id}'s outcome to ${outcome}.`); continue; }
        const cls = door(['classify', '--task', c.id, '--outcome', outcome]);
        if (cls.status !== 0) fail(`card ${c.id}: its outcome (${outcome}) did not land (${why(cls)}); the next pass tries again.`);
        else out(`card ${c.id}: its outcome was missing; set to ${outcome}.`);
      }
      continue;
    }
    if (c.status !== 'queued') { out(`card ${c.id} is in ${c.status}; it is not this step's to move.`); continue; }
    const got = door(['get', '--task', c.id]);
    const com = door(['comments', '--task', c.id, '--json']);
    const comments = parseJson(com);
    if (got.status !== 0 || !Array.isArray(comments)) { fail(`card ${c.id} could not be read (${why(got.status !== 0 ? got : com)}); the next pass tries again.`); continue; }
    const sent = [...comments].reverse().find((x) => x.author?.kind === 'machine' && String(x.text).includes(C.CARD_MARK));
    const machine = (mark) => comments.filter((x) => x.author?.kind === 'machine' && String(x.text).includes(mark));

    // 2a. Filed but never handed over: hand it over now.
    if (!sent) {
      const f = readFacts();
      if (!f) continue;
      const text = C.card({ project, lastAudit: f.lastAudit, merged: f.merged, rec: f.rec, changesOnly: settings.changesOnly, link: link(c.id) });
      if (dryRun) { out(`would hand over card ${c.id} (filed but not yet asked).`); continue; }
      const asked = door(['ask', '--task', c.id, '--status', 'Needs your input', '--body-file', '-'], { input: text });
      if (asked.status !== 0) fail(`card ${c.id} could not be handed over (${why(asked)}); the next pass tries again.`);
      else out(`card ${c.id} was filed but not handed over; handed over now.`);
      continue;
    }

    // 2b. Handed over and answered: his newest answer after the card.
    const answer = (() => {
      const mine = comments.filter((x) => ['human', 'delegate'].includes(x.author?.kind) && (Date.parse(x.at) || 0) > (Date.parse(sent.at) || 0));
      const real = mine.filter((x) => !isAcknowledgment(x.text));
      return (real.length ? real : mine).slice(-1)[0] || null;
    })();
    if (!answer) { out(`card ${c.id} is in Queued but no answer to its card has been written; left alone.`); continue; }
    const opts = C.readCardOptions(sent.text);
    if (!opts) { fail(`card ${c.id}: its card could not be read back for its options, so his answer was not acted on.`); continue; }
    const read = C.parseAnswer(answer.text, opts);
    if (!read.ok) {
      out(`card ${c.id}: his answer (comment ${answer.id}) could not be read: ${read.why}. ${dryRun ? 'Would ask once more.' : 'Asking once more.'}`);
      if (dryRun) continue;
      const askedAfter = machine(C.REREAD_MARK).filter((x) => (Date.parse(x.at) || 0) > (Date.parse(answer.at) || 0));
      if (askedAfter.length) { out(`card ${c.id}: the ask-again card is already posted after that answer; left for his reply.`); continue; }
      const asked = door(['ask', '--task', c.id, '--status', 'Needs your input', '--after-his-answer', '--body-file', '-'], { input: C.rereadCard({ project, why: read.why, link: link(c.id), recommendedLetter: opts.recommended }) });
      if (asked.status !== 0) fail(`card ${c.id}: the card asking again was refused or failed (${why(asked)})`);
      continue;
    }
    const answeredAt = new Date(Date.parse(answer.at) || now.getTime());

    if (read.action === 'skip') {
      const nextAt = C.nextCardAfter({ now, place: me.place });
      out(`card ${c.id}: skip; ${dryRun ? 'would close' : 'closing'} it as won't do, the next card due no earlier than ${C.dateWords(nextAt)}.`);
      if (dryRun) { c.status = 'live'; continue; }
      if (!machine(C.SKIP_MARK).length) {
        const note = door(['comment', '--task', c.id, '--body-file', '-'], { input: C.skipNote({ answeredAt, nextAt }) });
        if (note.status !== 0) { fail(`card ${c.id}: the note did not land (${why(note)}); the next pass tries again.`); continue; }
      }
      const moved = door(['status', '--task', c.id, '--status', 'Live', '--if-status', 'Queued']);
      if (moved.status === 3) { out(`card ${c.id} moved meanwhile; left alone.`); continue; }
      if (moved.status !== 0) { fail(`card ${c.id}: moving it to Live failed (${why(moved)}); the next pass tries again.`); continue; }
      const cls = door(['classify', '--task', c.id, '--outcome', 'wont-do']);
      if (cls.status !== 0) { fail(`card ${c.id}: moved to Live, but its outcome did not land (${why(cls)}); the next pass tries again.`); continue; }
      c.status = 'live';
      continue;
    }

    // 2c. Run an audit: never a second one for the same answer.
    const since = Date.parse(answer.at) || 0;
    const already = tagged(A.REPORT_TAG).filter((t) => (Date.parse(t.created) || 0) >= since).sort((a, b) => (Date.parse(a.created) || 0) - (Date.parse(b.created) || 0))[0];
    let reportId = already ? already.id : null;
    const level = read.level;
    // With the project's changes-only setting on, light and standard are told to read only the changes.
    const changesOnly = settings.changesOnly && level !== 'deep';
    if (!reportId && dryRun) { out(`card ${c.id}: would start a ${level} audit${changesOnly ? ' (changes only)' : ''} and close the card as done.`); continue; }
    if (!reportId) {
      const ran = startAudit({ folder: settings.folder, level, changesOnly });
      const filedId = /^Filed (\S+?):/m.exec(ran.stdout)?.[1] || null;
      if (ran.status === 3) {
        // Refused for a reason that may pass: say why once, keep the card open, try again next pass.
        const reason = why(ran).replace(/^audit: /, '').replace(/\s*Nothing was filed\.?$/, '');
        const note = C.waitingNote({ why: reason });
        if (!machine(C.WAITING_MARK).some((x) => String(x.text).trim() === note)) {
          const posted = door(['comment', '--task', c.id, '--body-file', '-'], { input: note });
          if (posted.status !== 0) fail(`card ${c.id}: the audit was refused (${reason}) and the note saying so did not land (${why(posted)}).`);
        }
        out(`card ${c.id}: the audit was not started (${reason}); the card stays open and the next pass tries again.`);
        continue;
      }
      if (ran.status !== 0 && !filedId) { fail(`card ${c.id}: the audit could not be started (exit ${ran.status}: ${why(ran)}); the next pass tries again.`); continue; }
      if (ran.status !== 0) out(`card ${c.id}: the audit command exited ${ran.status} after filing ${filedId}; that report says what happened.`);
      reportId = filedId;
      if (!reportId) { fail(`card ${c.id}: the audit started but its report ticket could not be named from the command's lines; the next pass looks for one filed since the answer.`); continue; }
      out(`card ${c.id}: ${level} audit started; report ticket ${reportId}.`);
    } else out(`card ${c.id}: a report ticket (${reportId}) was already filed since his answer; no second audit is started.`);

    if (!machine(C.STARTED_MARK).length) {
      const note = door(['comment', '--task', c.id, '--body-file', '-'], { input: C.startedNote({ level, id: reportId, link: link(reportId), changesOnly }) });
      if (note.status !== 0) { fail(`card ${c.id}: the audit started (${reportId}) but the note naming it did not land (${why(note)}); the next pass tries again.`); continue; }
    }
    const moved = door(['status', '--task', c.id, '--status', 'Live', '--if-status', 'Queued']);
    if (moved.status === 3) { out(`card ${c.id} moved meanwhile; left alone.`); continue; }
    if (moved.status !== 0) { fail(`card ${c.id}: moving it to Live failed (${why(moved)}); the next pass tries again.`); continue; }
    const cls = door(['classify', '--task', c.id, '--outcome', 'done']);
    if (cls.status !== 0) { fail(`card ${c.id}: moved to Live, but its outcome did not land (${why(cls)}); the next pass tries again.`); continue; }
    c.status = 'live';
  }
  if (failures.length) { complain(`audit-cards FAILED: ${failures.length} step(s) did not complete; the next relay pass tries again.`); return { code: 1, failures }; }

  // 3. This month's card.
  const f = readFacts();
  if (!f) { if (failures.length) complain(`audit-cards FAILED: ${failures.length} step(s) did not complete; the next relay pass tries again.`); return { code: 1, failures }; }
  const plan = C.dueNow({ now, place: me.place, cards, lastAudit: f.lastAudit, paused: pausedWhy });
  if (dryRun) {
    out(`${project}: day ${plan.day} of the month (place ${me.place}); last audit ${f.lastAudit ? `${f.lastAudit.date} (${f.lastAudit.level})` : 'none'}; ${f.merged} pull request${f.merged === 1 ? '' : 's'} merged since; recommended: ${f.rec.level}.`);
  }
  if (!plan.due) { out(`no card is due: ${plan.why}.`); } else if (dryRun) {
    out(`would file "${C.cardName({ now, project })}" in Queued and hand it to him with the card (recommended ${f.rec.level}).`);
  } else {
    const name = C.cardName({ now, project });
    const made = door(['task', '--name', name, '--body-file', '-', '--status', C.CARD_STATUS, '--tags', C.CARD_TAG, '--type', C.CARD_TYPE, '--started-by', 'agent', '--priority', 'normal'], { input: C.ticketBody({ now, project, lastAudit: f.lastAudit, merged: f.merged, rec: f.rec, changesOnly: settings.changesOnly }) });
    const id = /Created task (\S+)/.exec(String(made.stdout || ''))?.[1];
    if (made.status !== 0 || !id) { fail(`the card was not filed cleanly (${why(made)}); the next pass finds or files it.`); } else {
      const back = door(['get', '--task', id]);
      const okBack = back.status === 0 && /^status:\s*queued\b/mi.test(back.stdout) && /^tags:.*\baudit-card\b/m.test(back.stdout) && back.stdout.includes(A.HAND_RUN_LINE);
      if (!okBack) fail(`card ${id} was filed but did not read back whole; the next pass hands it over or reports it.`); else {
        const text = C.card({ project, lastAudit: f.lastAudit, merged: f.merged, rec: f.rec, changesOnly: settings.changesOnly, link: link(id) });
        const asked = door(['ask', '--task', id, '--status', 'Needs your input', '--body-file', '-'], { input: text });
        if (asked.status !== 0) fail(`card ${id} was filed but could not be handed over (${why(asked)}); the next pass hands it over.`);
        else out(`filed ${id} "${name}" and handed it to him (recommended ${f.rec.level}).`);
      }
    }
  }
  if (failures.length) { complain(`audit-cards FAILED: ${failures.length} step(s) did not complete; the next relay pass tries again.`); return { code: 1, failures }; }
  if (dryRun) out('dry run, nothing written.');
  return { code: 0, failures };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const odd = argv.filter((a) => a !== '--dry-run');
  if (odd.length) { console.error(`audit-cards: unknown option ${odd.join(' ')}. Use --dry-run. Nothing was done.`); process.exit(2); }
  let settings; let project;
  try {
    const folder = namedProjectFolder(process.env) || SPIRALITY_ROOT;
    const config = loadProjectConfig({ project: folder, env: process.env });
    project = { slug: String(config.projectSlug), laneName: config.laneName, trackerUrl: String(config.trackerUrl || '').replace(/\/+$/, '') };
    settings = { slug: String(config.projectSlug), repo: config.githubRepo, trackerUrl: project.trackerUrl, changesOnly: Boolean(config.audit?.changesOnly), folder };
    if (!settings.repo || !settings.trackerUrl) throw new Error('the project config names no githubRepo or trackerUrl');
  } catch (err) {
    console.error(`audit-cards FAILED: the project config could not be read (${String(err?.message || err)}). Nothing was done.`);
    process.exit(1);
  }
  const paused = () => realPaused({ folder: settings.folder, project, limits: false });
  process.exit(check({ dryRun: argv.includes('--dry-run'), settings, paused }).code);
}
