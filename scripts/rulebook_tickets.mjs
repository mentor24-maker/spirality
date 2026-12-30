#!/usr/bin/env node
/**
 * `npm run rulebook:tickets` — a catch-up ticket when the shared UX rulebook
 * has changed since the version this project's copy matches (SP-870).
 *
 *   npm run rulebook:tickets                 the hourly check, if it is due
 *   npm run rulebook:tickets -- --dry-run    print what would be filed or commented, write nothing
 *   npm run rulebook:tickets -- --force      run even if this hour's check is already done
 *
 * The rulebook's repository, its display name and the files that matter to an
 * app come from `sharedRulebook` in the Spirality copy this runs from; the
 * commit the project's copy matches is its own `rulebookCommit`. Nothing about
 * a project or the rulebook is named here (engineering rule 2).
 *
 *   - behind (a named file differs between the recorded commit and the newest
 *     `main`): one ticket, in `Queued`, tagged `rulebook`, type `ux`; while one
 *     is open a further change adds one comment to it, never a second ticket;
 *   - no version recorded: one ticket asking the project to record one;
 *   - `"none"`, or the rulebook's own repository: nothing.
 *
 * Text from GitHub is data (lib/rulebookTickets.js).
 *
 * EXIT CODES. 0 the check ran (or is not due, or a dry run). 1 something could
 * not be read, a write did not read back, or a closed ticket left the project
 * behind: the line says `FAILED` and why, this hour is NOT marked done, and
 * the next relay pass tries again. 2 asked wrongly. It never says "up to date"
 * after a failed read.
 *
 * Run by scripts/lib/relay_rulebook_tickets.sh from the relay; a failure there
 * raises the existing failed-job alarm and never changes the relay.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { watchdogSettings, runDoor as realDoor, REPO as SPIRALITY } from './lib/watchdogDoorCalls.mjs';
import { loadProjectConfig, namedProjectFolder } from '../lib/projectConfig.mjs';

const require = createRequire(import.meta.url);
const rt = require('../lib/rulebookTickets.js');
const posts = require('../lib/watchdogPosts.js');

function realGh(args) {
  const r = spawnSync('gh', args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
  return { ok: !r.error && r.status === 0, stdout: String(r.stdout || ''), stderr: String(r.error ? r.error.message : r.stderr || '') };
}

const why = (r) => String((r && (r.stderr || r.stdout)) || 'it gave no reason').split('\n').map((l) => l.trim()).find((l) => l && !/^tracker: \d+ request/.test(l))?.slice(0, 200) || 'it gave no reason';
const json = (r) => { try { return r.ok ? JSON.parse(r.stdout) : null; } catch { return null; } };
const enc = (path) => path.split('/').map(encodeURIComponent).join('/');

/**
 * The check. Everything outside the process comes in through `deps`, so a
 * test reaches every branch with no GitHub and no tracker.
 */
export function check({ dryRun = false, force = false, repo, rulebook, recorded = null, recordedNow = () => recorded, stampFile, now = new Date(), gh = realGh, door = realDoor, read = (f) => readFileSync(f, 'utf8'), write = (f, text) => { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, text); }, say = console.log, complain = console.error }) {
  const failures = [];
  const fail = (text) => { failures.push(text); complain(`rulebook-tickets FAILED: ${text}`); };
  const done = () => ({ code: failures.length ? 1 : 0, failures });
  // This hour's check finished cleanly: mark it, so the next ten-minute pass does not read GitHub again. Never on a dry run.
  const mark = () => {
    if (dryRun) return null;
    try { write(stampFile, `${now.toISOString()}\n`); return null; } catch (err) { complain(`rulebook-tickets FAILED: the done mark could not be written (${String(err?.message || err)}); the next pass checks again.`); failures.push('stamp'); return { code: 1, failures }; }
  };

  if (!rulebook) { say('rulebook-tickets: this Spirality copy names no sharedRulebook; nothing to check.'); return done(); }
  const own = String(repo).toLowerCase() === String(rulebook.repo).toLowerCase();
  const early = rt.plan({ recorded, own, newest: null, behind: false, tickets: [] });
  if (early.action === 'skip') { say(`rulebook-tickets: skipped: ${early.why}.`); return done(); }

  if (!dryRun && !force) {
    let last = null;
    try { last = read(stampFile).trim(); } catch { /* none yet */ }
    if (!rt.isDue({ now, lastDoneAt: last })) { say('rulebook-tickets: this hour\'s check is already done; nothing to do.'); return done(); }
  }

  const R = rulebook.repo;
  // 1. The newest commit on the rulebook's main.
  const head = gh(['api', `repos/${R}/commits/main`, '--jq', '.sha']);
  const newest = head.ok ? head.stdout.trim() : '';
  if (!rt.COMMIT_RE.test(newest)) { fail(`the rulebook's newest commit could not be read (${why(head)}). Nothing was filed or commented.`); return done(); }

  // A comparison of two commits, cached: { files: [{filename,status}], commits: [{sha,message}] } or null (failed, already reported).
  const compared = new Map();
  const compare = (from, to) => {
    const key = `${from}...${to}`;
    if (compared.has(key)) return compared.get(key);
    const r = gh(['api', `repos/${R}/compare/${key}`]);
    const j = json(r);
    let out = null;
    if (!j || !Array.isArray(j.files) || !Array.isArray(j.commits)) fail(`the comparison ${from.slice(0, 7)} to ${to.slice(0, 7)} could not be read (${why(r)}); a commit GitHub does not know gives this. Nothing was filed or commented.`);
    else if (j.files.length >= 300) fail(`the comparison ${from.slice(0, 7)} to ${to.slice(0, 7)} lists ${j.files.length} files, which is GitHub's limit, so the list may be cut short and cannot be trusted. Nothing was filed or commented.`);
    else if (!['identical', 'ahead'].includes(j.status)) fail(`the comparison ${from.slice(0, 7)} to ${to.slice(0, 7)} cannot be worked out: GitHub says it is "${String(j.status).slice(0, 20)}", not a straight line forward. Nothing was filed or commented.`);
    else out = { files: j.files.map((f) => ({ filename: String(f.filename), status: String(f.status), previous: f.previous_filename ? String(f.previous_filename) : null })), commits: j.commits.map((c) => ({ sha: String(c.sha), message: String(c.commit?.message || '') })) };
    compared.set(key, out);
    return out;
  };

  // 2. Behind?
  let behind = false;
  let main = null;
  if (recorded) {
    main = compare(recorded, newest);
    if (!main) return done();
    behind = rt.changedNamed(main.files, rulebook.files).length > 0;
  }
  if (recorded && !behind) {
    say(`rulebook-tickets: ${repo} is up to date with the ${rulebook.name} rulebook (none of its named files changed since ${recorded.slice(0, 7)}).`);
    return mark() || done();
  }

  // 3. The project's rulebook tickets, closed ones included.
  const rows = [];
  if (!recorded || behind) {
    const all = door(['tickets', '--json', '--include-closed']);
    let list;
    try { list = all.status === 0 ? JSON.parse(String(all.stdout || '').trim() || 'null') : null; } catch { list = null; }
    if (!Array.isArray(list)) { fail(`the tracker's tickets could not be read (${why(all)}). Nothing was filed or commented.`); return done(); }
    const tagged = list.filter((x) => (x.tags || []).includes(rt.TAG)).sort((x, y) => rt.numberOf(y.id) - rt.numberOf(x.id));
    const filedLine = new RegExp(`^${rt.FILED_BY_LINE}\\s*$`, 'm');
    const ourNames = new Set(['behind', 'no-version'].map((kind) => rt.ticketName({ kind, rulebookName: rulebook.name })));
    // Reads one ticket; null (already reported) when it cannot be read.
    const read1 = (t, ours) => {
      const got = door(['get', '--task', t.id]);
      const com = door(['comments', '--task', t.id]);
      if (got.status !== 0 || com.status !== 0) { fail(`ticket ${t.id} could not be read (${why(got.status !== 0 ? got : com)}). Nothing was filed or commented.`); return null; }
      const text = `${got.stdout}\n${com.stdout}`;
      return { text, marked: filedLine.test(String(got.stdout)), covered: rt.coveredCommit(text), all: rt.allCoveredCommits(text), ours };
    };
    const rowFor = (t, r) => {
      let changedSince = false;
      if (r.covered && r.covered !== newest) {
        const c = compare(r.covered, newest);
        if (!c) return null;
        changedSince = rt.changedNamed(c.files, rulebook.files).length > 0;
      }
      return { id: t.id, status: t.status, outcome: t.outcome ?? null, covered: r.covered, all: r.all, changedSince };
    };
    // Every OPEN ticket tagged `rulebook` blocks filing. One without the filing line (a save that lost its text, or a
    // description rewritten) is ours when its name is one this check makes; any other is left alone and nothing is filed.
    for (const t of tagged.filter((x) => x.status !== 'live')) {
      const r = read1(t, true);
      if (!r) return done();
      if (!r.marked && !ourNames.has(String(t.name || '').trim())) {
        say(`rulebook-tickets: open ticket ${t.id} carries the \`${rt.TAG}\` tag but not this check's filing line, so it is left as it is and nothing is filed while it is open.`);
        return mark() || done();
      }
      const row = rowFor(t, r);
      if (!row) return done();
      rows.push(row);
    }
    // Closed tickets: the decided ones, newest first, up to the first that carries the filing line (a stranger's closed
    // ticket must not hide ours, and an old one naming a commit GitHub no longer knows must not block every later check).
    for (const t of tagged.filter((x) => x.status === 'live' && rt.isDecided(x))) {
      const r = read1(t, false);
      if (!r) return done();
      if (!r.marked) continue;
      const row = rowFor(t, r);
      if (!row) return done();
      rows.push(row);
      break;
    }
  }

  const decision = rt.plan({ recorded, own, newest, behind, tickets: rows });
  if (decision.action === 'uptodate') return mark() || done();

  // The project's rulebookCommit on its current main: { value } (null when none is recorded) or { failed: why } when it cannot be read.
  const readNow = () => {
    try { return { value: recordedNow() ?? null }; } catch (err) { return { failed: `the project's rulebookCommit on main could not be read (${String(err?.message || err).slice(0, 150)})` }; }
  };

  // What changed from `base` to `newest`: the values and the merged changes that touched a named file.
  const changesSince = (base) => {
    const c = compare(base, newest);
    if (!c) return null;
    const touched = rt.changedNamed(c.files, rulebook.files);
    let before = [];
    let after = [];
    let diff = null;
    const sheets = touched.filter((f) => f.endsWith('.css'));
    for (const f of sheets) {
      // A named file may have been renamed: read it under its old name at `base` and its new name at `newest`.
      const entry = c.files.find((x) => x.filename === f || x.previous === f);
      const status = entry?.status;
      const pathNow = entry ? entry.filename : f;
      const pathThen = entry && entry.previous ? entry.previous : pathNow;
      const rawAt = (ref, path) => gh(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${R}/contents/${enc(path)}?ref=${ref}`]);
      const was = status === 'added' ? { ok: true, stdout: '' } : rawAt(base, pathThen);
      const is = status === 'removed' ? { ok: true, stdout: '' } : rawAt(newest, pathNow);
      if (!was.ok || !is.ok) { fail(`${f} could not be read from the rulebook (${why(was.ok ? is : was)}). Nothing was filed or commented.`); return null; }
      before = before.concat(rt.parseTokens(was.stdout));
      after = after.concat(rt.parseTokens(is.stdout));
    }
    diff = rt.diffTokens(before, after);
    const inRange = new Set(c.commits.map((x) => x.sha));
    const seen = new Map();
    // A renamed file's earlier changes are listed under its old name, so both names are asked for.
    const paths = [...new Set(touched.flatMap((f) => { const e = c.files.find((x) => x.filename === f || x.previous === f); return e ? [e.filename, ...(e.previous ? [e.previous] : [])] : [f]; }))];
    for (const f of paths) {
      const r = gh(['api', `repos/${R}/commits?path=${enc(f)}&sha=${newest}&per_page=100`]);
      const list = json(r);
      if (!Array.isArray(list)) { fail(`the changes to ${f} could not be listed (${why(r)}). Nothing was filed or commented.`); return null; }
      for (const x of list) if (inRange.has(x.sha) && !seen.has(x.sha)) seen.set(x.sha, { sha: String(x.sha), message: String(x.commit?.message || '') });
    }
    const order = new Map(c.commits.map((x, i) => [x.sha, i]));
    const commits = [...seen.values()].sort((x, y) => order.get(y.sha) - order.get(x.sha));
    return { diff, commits, files: touched };
  };

  if (decision.action === 'skip' || decision.action === 'leave') {
    say(decision.ticket ? `rulebook-tickets: ticket ${decision.ticket.id} left as it is: ${decision.why}.` : `rulebook-tickets: skipped: ${decision.why}.`);
  } else if (decision.action === 'alarm') {
    // The checkout this pass runs in may not have the merge that just closed the ticket: ask the project's
    // current main before alarming.
    const now1 = readNow();
    if (now1.failed) fail(`${now1.failed}. No alarm was judged.`);
    else if (now1.value != null && now1.value !== recorded) say(`rulebook-tickets: the project's rulebookCommit on main is now ${String(now1.value).slice(0, 7)}, newer than this checkout's; no alarm, the next check reads it.`);
    else fail(`${decision.why}. Fix the project's rulebookCommit, or file a new ticket by hand tagged \`${rt.TAG}\` (an open one stops this check filing another).`);
  } else if (decision.action === 'unknown') {
    // An open ticket whose commit line cannot be read (a filing whose read-back failed): look again from what the project records.
    if (!recorded) fail(`${decision.why}, and this project records no version to compare from. Fix the ticket's "${rt.COMMIT_LINE}:" line by hand.`);
    else {
      const t = decision.ticket;
      const info = changesSince(recorded);
      if (!info) return done();
      if (dryRun) say(`rulebook-tickets: would add one comment to ${t.id} (its covered commit is unreadable): the rulebook is now at ${newest.slice(0, 7)}.`);
      else {
        const text = rt.updateComment({ repo: R, covered: recorded, newest, diff: info.diff, commits: info.commits, noVersion: !recorded });
        const r = door(['comment', '--task', t.id, '--body-file', '-'], { input: text });
        if (r.status !== 0) fail(`ticket ${t.id}: the comment did not land (${why(r)}); the next check tries again.`);
        else {
          const back = door(['comments', '--task', t.id]);
          if (back.status !== 0 || rt.coveredCommit(back.stdout) !== newest) fail(`ticket ${t.id}: the comment did NOT read back; the next check tries again.`);
          else say(`rulebook-tickets: added one comment to ${t.id} naming ${newest.slice(0, 7)} (read back).`);
        }
      }
    }
  } else if (decision.action === 'file' && (() => {
    // The checkout may predate a merge made earlier in this relay pass: ask the project's current main before filing.
    const now1 = readNow();
    if (now1.failed) { fail(`${now1.failed}. Nothing was filed.`); return true; }
    if (now1.value !== recorded) { say(`rulebook-tickets: the project's rulebookCommit on main is now ${now1.value == null ? 'not set' : String(now1.value).slice(0, 7)}, not what this checkout records; nothing filed, the next check decides.`); return true; }
    return false;
  })()) {
    // nothing filed
  } else if (decision.action === 'file') {
    const kind = decision.kind;
    const info = kind === 'behind' ? changesSince(recorded) : { diff: null, commits: [], files: [] };
    if (!info) return done();
    const name = rt.ticketName({ kind, rulebookName: rulebook.name });
    if (dryRun) say(`rulebook-tickets: would file "${name}" in Queued (${kind === 'behind' ? `behind: ${recorded.slice(0, 7)} to ${newest.slice(0, 7)}` : 'no version recorded'}).`);
    else {
      const body = rt.ticketBody({ kind, rulebookName: rulebook.name, repo: R, recorded, newest, diff: info.diff, commits: info.commits, changedFiles: info.files });
      const made = door(['task', '--name', name, '--body-file', '-', '--status', 'Queued', '--tags', rt.TAG, '--type', 'ux', '--started-by', 'agent', '--priority', 'normal'], { input: body });
      const id = /Created task (\S+)/.exec(String(made.stdout || ''))?.[1];
      if (made.status !== 0 || !id) fail(`the ticket was not filed cleanly (${why(made)}); the next check looks again before filing.`);
      else {
        const back = door(['get', '--task', id]);
        if (back.status !== 0 || rt.coveredCommit(back.stdout) !== newest) fail(`ticket ${id} was filed but did NOT read back with the rulebook commit; the next check looks at it.`);
        else say(`rulebook-tickets: filed ${id} "${name}" (read back).`);
      }
    }
  } else if (decision.action === 'comment') {
    const t = decision.ticket;
    const info = changesSince(t.covered);
    if (!info) return done();
    if (dryRun) say(`rulebook-tickets: would add one comment to ${t.id}: the rulebook is now at ${newest.slice(0, 7)}.`);
    else {
      const text = rt.updateComment({ repo: R, covered: t.covered, newest, diff: info.diff, commits: info.commits, noVersion: !recorded });
      const r = door(['comment', '--task', t.id, '--body-file', '-'], { input: text });
      if (r.status !== 0) fail(`ticket ${t.id}: the comment did not land (${why(r)}); the next check tries again.`);
      else {
        const back = door(['comments', '--task', t.id]);
        if (back.status !== 0 || rt.coveredCommit(back.stdout) !== newest) fail(`ticket ${t.id}: the comment did NOT read back; the next check tries again.`);
        else say(`rulebook-tickets: added one comment to ${t.id} naming ${newest.slice(0, 7)} (read back).`);
      }
    }
  }

  if (failures.length) { complain(`rulebook-tickets FAILED: ${failures.length} step(s) did not complete; this hour is NOT marked done and the next pass tries again.`); return done(); }
  if (dryRun) say('rulebook-tickets: dry run, nothing written.');
  else { const bad = mark(); if (bad) return bad; }
  return done();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const known = new Set(['--dry-run', '--force']);
  const odd = argv.filter((a) => !known.has(a));
  if (odd.length) { console.error(`rulebook-tickets: unknown option ${odd.join(' ')}. Use --dry-run or --force. Nothing was done.`); process.exit(2); }
  let settings; let rulebook; let recorded;
  try {
    settings = watchdogSettings();
    rulebook = loadProjectConfig({ file: join(SPIRALITY, 'spirality.project.json') }).sharedRulebook;
    recorded = loadProjectConfig({ project: namedProjectFolder(process.env) }).rulebookCommit;
  } catch (err) {
    console.error(`rulebook-tickets FAILED: the project config could not be read (${String(err?.message || err)}). Nothing was done.`);
    process.exit(1);
  }
  const stampFile = join(posts.stampDir({ logDir: settings.logDir, slug: settings.slug }), 'rulebook-tickets.done');
  const folder = namedProjectFolder(process.env) || process.cwd();
  // The project's rulebookCommit on its current main, read after a fetch (null when none is recorded; throws when it cannot be read).
  const recordedNow = () => {
    const f = spawnSync('git', ['-C', folder, 'fetch', 'origin', 'main', '--quiet'], { encoding: 'utf8', timeout: 60_000 });
    if (f.error || f.status !== 0) throw new Error('git fetch failed');
    const g = spawnSync('git', ['-C', folder, 'show', 'origin/main:spirality.project.json'], { encoding: 'utf8', timeout: 30_000 });
    if (g.error || g.status !== 0) throw new Error('git show failed');
    const v = JSON.parse(g.stdout).rulebookCommit;
    return typeof v === 'string' ? v : null;
  };
  const out = check({ dryRun: argv.includes('--dry-run'), force: argv.includes('--force'), repo: settings.githubRepo, rulebook, recorded, recordedNow, stampFile });
  process.exit(out.code);
}
