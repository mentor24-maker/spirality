#!/usr/bin/env node
/**
 * `npm run dependabot:tickets` — a ticket for every open Dependabot pull
 * request, once a week (SP-844).
 *
 *   npm run dependabot:tickets                 the weekly check, if it is due
 *   npm run dependabot:tickets -- --dry-run    print what would be filed or closed, write nothing
 *   npm run dependabot:tickets -- --force      run even if this week's check is already done
 *
 * Dependabot (GitHub's bot that proposes package updates) opens pull requests
 * no loop ever sees. This lists the project's open ones (the repository is
 * the project config's `githubRepo`; no project is named here), and for each:
 *
 *   - no ticket yet: files one in `In review` (the code exists already),
 *     tagged `dependabot`, adds the ticket link to the end of the pull
 *     request's body, and records it with `pr-opened`;
 *   - a ticket filed but never recorded (an earlier run stopped halfway):
 *     finishes it, never files a second;
 *   - a ticket whose pull request merged: `fixup-live`; closed unmerged:
 *     `Live` with outcome `wont-do` and a note; in `Building`: left alone.
 *
 * Pull request text is data (lib/dependabotTickets.js): only package names and
 * versions of a strict shape reach a ticket.
 *
 * EXIT CODES. 0 the check ran (or is not due, or a dry run). 1 something could
 * not be read or a write did not read back: the line says `FAILED` and why,
 * the week is NOT marked done, and the next relay pass tries again. 2 asked wrongly.
 * The "done this week" mark is written only when the whole check succeeded
 * and, for a real run, never on a dry run.
 *
 * Run by scripts/lib/relay_dependabot_tickets.sh from the relay; a failure
 * there raises the existing failed-job alarm and never changes the relay.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { watchdogSettings, runDoor as realDoor } from './lib/watchdogDoorCalls.mjs';

const require = createRequire(import.meta.url);
const dt = require('../lib/dependabotTickets.js');
const posts = require('../lib/watchdogPosts.js');
const { ticketLine, bodyNamesTicket } = require('../lib/clickupTicketLink.js');

const DISPLAY = {
  rework: 'Rework', queued: 'Queued', building: 'Building', 'in review': 'In review',
  'needs your input': 'Needs your input', 'ready to launch': 'Ready to launch', live: 'Live',
};
const HIS = new Set(['needs your input', 'ready to launch']);

function realGh(args, input) {
  const r = spawnSync('gh', args, { encoding: 'utf8', input, timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
  return { ok: !r.error && r.status === 0, stdout: String(r.stdout || ''), stderr: String(r.error ? r.error.message : r.stderr || '') };
}

const why = (r) => String((r && (r.stderr || r.stdout)) || 'it gave no reason').split('\n').map((l) => l.trim()).find((l) => l && !/^tracker: \d+ request/.test(l))?.slice(0, 200) || 'it gave no reason';

/**
 * The check. Everything outside the process comes in through `deps`, so a
 * test reaches every branch with no GitHub and no tracker.
 */
export function check({ dryRun = false, force = false, repo, stampFile, now = new Date(), gh = realGh, door = realDoor, read = (f) => readFileSync(f, 'utf8'), write = (f, text) => { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, text); }, say = console.log, complain = console.error }) {
  const failures = [];
  const fail = (text) => { failures.push(text); complain(`dependabot-tickets FAILED: ${text}`); };

  if (!dryRun && !force) {
    let last = null;
    try { last = read(stampFile).trim(); } catch { /* none yet */ }
    if (!dt.isDue({ now, lastDoneAt: last })) { say('dependabot-tickets: this week\'s check is already done; nothing to do.'); return { code: 0, failures }; }
  }

  // 1. The open pull requests.
  const listed = gh(['pr', 'list', '--repo', repo, '--author', dt.DEPENDABOT_LOGIN, '--state', 'open', '--limit', '100', '--json', 'number,title,body,headRefName,files,createdAt']);
  let open;
  try { open = listed.ok ? JSON.parse(listed.stdout) : null; } catch { open = null; }
  if (!Array.isArray(open)) {
    fail(`GitHub's open pull requests for ${repo} could not be read (${why(listed)}). Nothing was filed or closed.`);
    return { code: 1, failures };
  }

  // 2. The project's dependabot tickets, closed ones included.
  const all = door(['tickets', '--json', '--include-closed']);
  let rows;
  try { rows = all.status === 0 ? JSON.parse(String(all.stdout || '').trim() || 'null') : null; } catch { rows = null; }
  if (!Array.isArray(rows)) {
    fail(`the tracker's tickets could not be read (${why(all)}). Nothing was filed or closed.`);
    return { code: 1, failures };
  }
  const mine = rows.filter((t) => (t.tags || []).includes(dt.TAG));
  const repoRe = repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tickets = [];
  const loaded = new Set();
  // Reads one ticket's text and comments (two commands); false when either fails.
  const load = (t) => {
    if (loaded.has(t.id)) return true;
    const got = door(['get', '--task', t.id]);
    const com = door(['comments', '--task', t.id]);
    if (got.status !== 0 || com.status !== 0) { fail(`ticket ${t.id} could not be read (${why(got.status !== 0 ? got : com)}). Nothing was filed or closed.`); return false; }
    const text = `${got.stdout}\n${com.stdout}`;
    const m = new RegExp(`github\\.com/${repoRe}/pull/(\\d+)(?!\\d)`, 'i').exec(text);
    const number = m ? Number(m[1]) : null;
    loaded.add(t.id);
    tickets.push({
      id: t.id, status: t.status, tags: t.tags, outcome: t.outcome ?? null, text, number, comments: [com.stdout],
      hasPrOpened: number != null ? dt.hasPrOpened([com.stdout], repo, number) : false,
      closedByUs: number != null ? dt.hasClosedNote([com.stdout], number) : false,
    });
    return true;
  };
  // A Live ticket with no outcome is read once (a merged one is then marked done, so it is never read
  // again). When an open pull request has no ticket still going, any other Live ticket made since that
  // pull request opened is read too, whatever its outcome: Dane may have closed it, or it may be a reopened one.
  for (const t of mine) if (t.status !== 'live' || t.outcome == null) { if (!load(t)) return { code: 1, failures }; }
  const unmatched = open.filter((p) => !tickets.some((t) => t.status !== 'live' && t.number === Number(p.number)));
  if (unmatched.length) {
    const since = Math.min(...unmatched.map((p) => Date.parse(p.createdAt) || 0));
    for (const t of mine) {
      if (t.status !== 'live' || t.outcome == null) continue;
      const made = Date.parse(t.created);
      if (Number.isFinite(made) && made < since) continue;
      if (!load(t)) return { code: 1, failures };
    }
  }

  // 3. The state of every ticketed pull request that is no longer open.
  const openNumbers = new Set(open.map((p) => Number(p.number)));
  for (const t of tickets) {
    if (t.number == null || openNumbers.has(t.number) || t.status === 'building' || HIS.has(t.status)) continue;
    if (t.status === 'live' && (t.outcome != null || t.closedByUs)) continue;
    const v = gh(['pr', 'view', String(t.number), '--repo', repo, '--json', 'state,comments']);
    let j;
    try { j = v.ok ? JSON.parse(v.stdout) : null; } catch { j = null; }
    if (!j) { fail(`PR ${t.number} (ticket ${t.id}) could not be read (${why(v)}). Nothing was filed or closed.`); return { code: 1, failures }; }
    t.prState = j.state === 'MERGED' ? 'merged' : j.state === 'CLOSED' ? 'closed' : 'open';
    t.newer = dt.newerPrIn((j.comments || []).filter((c) => String(c.author?.login || '').includes('dependabot')).map((c) => c.body));
  }

  const plan = dt.planWeek({ openPrs: open, tickets });
  if (!open.length) say(`dependabot-tickets: ${repo} has no open Dependabot pull requests.`);
  const readable = tickets.filter((t) => t.status !== 'live' && t.number != null && openNumbers.has(t.number));
  for (const t of readable) if (!plan.finish.some((f) => f.ticket.id === t.id)) say(`dependabot-tickets: PR ${t.number} already has ticket ${t.id}.`);
  for (const l of plan.leave) say(`dependabot-tickets: ticket ${l.ticket.id} left as it is: ${l.why}.`);

  // 4. The writes.
  const ticketPr = (pr) => ({ repo, number: pr.number, title: pr.title, packages: dt.parsePackages(pr.body), files: (pr.files || []).map((f) => f.path) });
  const join_ = (id, pr) => {
    // The ticket link goes on the end of the pull request's body, the rest kept; then it is recorded.
    const url = dt.prUrl(repo, pr.number);
    const view = gh(['pr', 'view', String(pr.number), '--repo', repo, '--json', 'body']);
    let body;
    try { body = view.ok ? JSON.parse(view.stdout).body : null; } catch { body = null; }
    if (typeof body !== 'string') return `ticket ${id}: PR ${pr.number}'s body could not be read (${why(view)})`;
    if (!bodyNamesTicket(body, id)) {
      const fitted = dt.bodyWithLink(body, ticketLine(id));
      if (fitted.trimmed) say(`dependabot-tickets: PR ${pr.number}'s body was too long to take the ticket link; its end was cut, with a note, to make room.`);
      const edited = gh(['pr', 'edit', String(pr.number), '--repo', repo, '--body-file', '-'], fitted.body);
      if (!edited.ok) return `ticket ${id}: PR ${pr.number}'s body could not be edited (${why(edited)})`;
      const back = gh(['pr', 'view', String(pr.number), '--repo', repo, '--json', 'body']);
      let after;
      try { after = back.ok ? JSON.parse(back.stdout).body : null; } catch { after = null; }
      if (!bodyNamesTicket(after || '', id)) return `ticket ${id}: the link did NOT read back from PR ${pr.number}'s body`;
    }
    const rec = door(['pr-opened', '--task', id, '--pr', url]);
    if (rec.status !== 0) return `ticket ${id}: pr-opened failed (${why(rec)})`;
    return null;
  };

  for (const pr of plan.file) {
    const d = ticketPr(pr);
    const name = dt.ticketName(d);
    if (dryRun) { say(`dependabot-tickets: would file "${name}" in In review for PR ${pr.number}, add the ticket link to its body and record it.`); continue; }
    const made = door(['task', '--name', name, '--body-file', '-', '--status', 'In review', '--tags', dt.TAG, '--type', 'operational', '--started-by', 'agent', '--priority', 'normal'], { input: dt.ticketBody(d) });
    const id = /Created task (\S+)/.exec(String(made.stdout || ''))?.[1];
    if (made.status !== 0 || !id) { fail(`PR ${pr.number}: the ticket was not filed cleanly (${why(made)}); the next check finishes or files it.`); continue; }
    const bad = join_(id, pr);
    if (bad) fail(`${bad}; the next check finishes it.`);
    else say(`dependabot-tickets: filed ${id} "${name}" for PR ${pr.number}, linked and recorded (each read back).`);
  }
  for (const { ticket, pr } of plan.finish) {
    if (dryRun) { say(`dependabot-tickets: would finish ticket ${ticket.id} for PR ${pr.number} (link its body, record the pull request).`); continue; }
    const bad = join_(ticket.id, pr);
    if (bad) fail(`${bad}; the next check tries again.`);
    else say(`dependabot-tickets: finished ticket ${ticket.id} for PR ${pr.number}.`);
  }
  for (const { ticket, how } of plan.end) {
    const was = DISPLAY[ticket.status] || ticket.status;
    if (dryRun) { say(`dependabot-tickets: would end ticket ${ticket.id}: its PR ${ticket.number} ${how === 'merged' ? 'merged (fixup-live)' : 'was closed without merging (Live, won\'t do)'}.`); continue; }
    if (how === 'merged') {
      // fixup-live reads the `PR opened:` line; a ticket filed but never recorded gets it first.
      if (!ticket.hasPrOpened) {
        const bad = join_(ticket.id, { number: ticket.number });
        if (bad) { fail(`${bad}; the next check tries again.`); continue; }
      }
      const r = door(['fixup-live', '--task', ticket.id, '--if-status', was]);
      if (r.status === 0) say(`dependabot-tickets: ticket ${ticket.id} closed: PR ${ticket.number} merged.`);
      else if (r.status === 4 || r.status === 3) say(`dependabot-tickets: ticket ${ticket.id} left as it is for now (${why(r)}).`);
      else fail(`ticket ${ticket.id}: fixup-live failed (${why(r)}); the next check tries again.`);
      continue;
    }
    // Won't do: the note first, so a ticket is never closed with no reason; then Live, then the
    // outcome (the tracker takes one only on a closed ticket). Each step is skipped if it already landed.
    if (!ticket.closedByUs) {
      const note = door(['comment', '--task', ticket.id, '--body-file', '-'], { input: dt.closedNote({ number: ticket.number, newer: ticket.newer }) });
      if (note.status !== 0) { fail(`ticket ${ticket.id}: the note did not land (${why(note)}); the next check tries again.`); continue; }
    }
    const moved = door(['status', '--task', ticket.id, '--status', 'Live', '--if-status', was]);
    if (moved.status === 3) { say(`dependabot-tickets: ticket ${ticket.id} moved meanwhile; left alone.`); continue; }
    if (moved.status !== 0) { fail(`ticket ${ticket.id}: moving it to Live failed (${why(moved)}); the next check tries again.`); continue; }
    const cls = door(['classify', '--task', ticket.id, '--outcome', 'wont-do']);
    if (cls.status !== 0) { fail(`ticket ${ticket.id}: moved to Live, but its outcome did not land (${why(cls)}); the next check tries again.`); continue; }
    say(`dependabot-tickets: ticket ${ticket.id} closed as won't do: PR ${ticket.number} was closed without merging.`);
  }
  // A Live ticket with no outcome whose pull request has ended: record how, so later checks skip it.
  for (const { ticket, outcome } of plan.settle) {
    if (dryRun) { say(`dependabot-tickets: would record the ${outcome} outcome on ${ticket.id}.`); continue; }
    const cls = door(['classify', '--task', ticket.id, '--outcome', outcome]);
    if (cls.status !== 0) fail(`ticket ${ticket.id}: its ${outcome} outcome did not land (${why(cls)}); the next check tries again.`);
  }
  // A Live ticket this check closed whose outcome never landed.
  for (const { ticket } of plan.outcome) {
    if (dryRun) { say(`dependabot-tickets: would record the won't-do outcome on ${ticket.id}.`); continue; }
    const cls = door(['classify', '--task', ticket.id, '--outcome', 'wont-do']);
    if (cls.status !== 0) fail(`ticket ${ticket.id}: its outcome did not land (${why(cls)}); the next check tries again.`);
    else say(`dependabot-tickets: ticket ${ticket.id}: won't-do outcome recorded.`);
  }

  if (failures.length) { complain(`dependabot-tickets FAILED: ${failures.length} step(s) did not complete; this week is NOT marked done and the next pass tries again.`); return { code: 1, failures }; }
  if (!dryRun) {
    try { write(stampFile, `${now.toISOString()}\n`); } catch (err) { complain(`dependabot-tickets FAILED: the done mark could not be written (${String(err?.message || err)}); the next pass checks again.`); return { code: 1, failures }; }
  } else say('dependabot-tickets: dry run, nothing written.');
  return { code: 0, failures };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const known = new Set(['--dry-run', '--force']);
  const odd = argv.filter((a) => !known.has(a));
  if (odd.length) { console.error(`dependabot-tickets: unknown option ${odd.join(' ')}. Use --dry-run or --force. Nothing was done.`); process.exit(2); }
  let settings;
  try { settings = watchdogSettings(); } catch (err) {
    console.error(`dependabot-tickets FAILED: the project config could not be read (${String(err?.message || err)}). Nothing was done.`);
    process.exit(1);
  }
  const stampFile = join(posts.stampDir({ logDir: settings.logDir, slug: settings.slug }), 'dependabot-tickets.done');
  const out = check({ dryRun: argv.includes('--dry-run'), force: argv.includes('--force'), repo: settings.githubRepo, stampFile });
  process.exit(out.code);
}
