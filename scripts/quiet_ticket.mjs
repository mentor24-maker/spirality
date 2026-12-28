#!/usr/bin/env node
/**
 * `npm run quiet-ticket` — a ticket in Building, In review or Rework that has
 * gone quiet, said on the bus (SP-631). Why, and the hallmarks it looks for,
 * are in lib/quietTicket.js (RS-14 sat 4.5 hours in Building on 2026-12-17
 * with 18 tickets waiting on it and nothing said so).
 *
 *   npm run quiet-ticket                        read, print the report, post nothing
 *   npm run quiet-ticket -- --check             the same, and post to the bus what is due
 *   npm run quiet-ticket -- --check --dry-run   say what it WOULD post, send nothing
 *   npm run quiet-ticket -- --check --force     ignore the read throttle
 *
 * Exit codes. Without --check: 0 nothing quiet, 1 something quiet, 2 cannot
 * tell. With --check, whether the check did its job (as stale-ready):
 *   0  read, and every post due was made (or already said)
 *   1  a bus post failed (not recorded, so the next pass tries again)
 *   2  the tickets could not be read, or the project has no bus
 *
 * The line is the Settings page's `quiet.hours` (default 2, 1 to 48), read on
 * every run and printed on the first line; a failed read uses the default,
 * says so there and never silences the check (SP-632).
 *
 * Waiters are counted across every project on the tracker (a StarCaster
 * ticket waited on Reel Spinner's RS-14). A project that cannot be read only
 * lowers the waiter count; it is named in the report and never hides a stall.
 *
 * The record of each stall is one JSON line in `<logDir>/<slug>-quiet-tickets.jsonl`;
 * its `cause` is left empty for a person or a later ticket to fill. Run by
 * scripts/run_relay.sh on every wake (scripts/lib/relay_watchdogs.sh); nothing
 * here can fail the relay.
 */
import { readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadProjectConfig, namedProjectFolder } from '../lib/projectConfig.mjs';
import { withAlarmBus } from '../lib/alarmBus.mjs';
import { laneFile } from './lib/laneFiles.mjs';
import { fileClock } from './stale_ready.mjs';
import * as door from './lib/watchdogDoor.mjs';

const require = createRequire(import.meta.url);
const quiet = require('../lib/quietTicket.js');
const { dueAgain } = require('../lib/staleReady.js');

/** A reading costs a status-history read per ticket; the line is hours, so ten minutes is ample. */
export const READ_EVERY_MS = 10 * 60 * 1000;

function doorJson(args, what) {
  const r = door.runDoor(args);
  if (r.error || r.status !== 0) {
    const said = String(r.stderr || r.stdout || r.error?.message || '').trim().split('\n').find((l) => l.trim()) || `it exited ${r.status}`;
    throw new Error(`${what} failed: ${said.slice(0, 200)}`);
  }
  let out;
  try { out = JSON.parse(String(r.stdout || '').trim() || 'null'); } catch { out = null; }
  if (!Array.isArray(out)) throw new Error(`${what}: the door printed something that is not a JSON list of tickets`);
  return out;
}

/**
 * The line in force, from the Settings page through the door's `settings`
 * command (`quiet.hours`). A failed read gives the default and a note saying
 * so; it never silences the check.
 */
export function readQuietHours({ run = door.runDoor } = {}) {
  const r = run(['settings'], { timeoutMs: 60_000 });
  if (r.error || r.status !== 0) {
    const why = String(r.stderr || r.stdout || r.error?.message || '').trim().split('\n').find((l) => l.trim()) || `it exited ${r.status}`;
    return quiet.hoursFromSettings({ ok: false, why });
  }
  return quiet.hoursFromSettings({ ok: true, text: String(r.stdout || '') });
}

/**
 * The home project's tickets with comments, and every project's waits.
 * Throws when the home read fails; other projects that fail come back in `unread`.
 */
/** Every project slug on the tracker, from `release list` (tab-separated, slug first). */
function listProjects() {
  const r = door.runDoor(['release', 'list']);
  if (r.error || r.status !== 0) throw new Error(`listing the projects failed: ${String(r.stderr || r.error?.message || '').trim().split('\n')[0].slice(0, 120) || `exit ${r.status}`}`);
  return String(r.stdout || '').split('\n').map((l) => l.split('\t')[0].trim()).filter(Boolean);
}

export function readAll({ ownSlug, run, projects = listProjects } = {}) {
  const read = run || doorJson;
  const own = read(['tickets', '--json', '--comments', '--waits'], 'reading the tickets and their comments');
  const unread = [];
  let all = [...own];
  try {
    for (const slug of projects()) {
      if (slug === ownSlug) continue;
      try { all = all.concat(read(['tickets', '--json', '--waits', '--project', slug], `reading ${slug}'s tickets`)); } catch (err) { unread.push(`${slug} (${String(err.message).slice(0, 120)})`); }
    }
  } catch (err) {
    unread.push(`the other projects (${String(err.message).slice(0, 120)})`);
  }
  return { own, all, unread };
}

/** Rewrite the record in one step: a torn write would lose every earlier stall. */
export function writeRecord(file, record) {
  try {
    writeFileSync(`${file}.tmp`, quiet.serializeRecord(record));
    renameSync(`${file}.tmp`, file);
    return null;
  } catch (err) { return String(err?.message || err); }
}

export function readRecord(file) {
  try { return quiet.parseRecord(readFileSync(file, 'utf8')); } catch { return []; }
}

/**
 * One pass; every read and write is handed in so a test needs no tracker.
 *   readTickets   () => { own, all, unread }, throws on a failed read
 *   readRecord    () => record
 *   writeRecord   (record) => null | why
 *   paused        () => { paused, why }
 *   diskHeld      () => { held, why }  a lane held for low disk space (SP-811)
 *   post          (text, { alarm }) => { ok, why }
 *   readClock     fileClock-shaped
 */
export function runQuietTicket({
  argv = [], config, now = Date.now(), readTickets, diskHeld = () => ({ held: false, why: '' }), readRecord: getRecord, writeRecord: putRecord, paused, post, readClock, readHours = () => ({ hours: quiet.QUIET_AFTER_HOURS, note: '' }), out = console.log,
}) {
  const flag = (name) => argv.includes(`--${name}`);
  const CHECK = flag('check');
  const DRY = flag('dry-run');
  if (CHECK && !config.busProject) {
    out(`quiet-ticket --check: ${config.projectSlug || 'this project'} names no busProject in its project config, so there is nowhere to post. Nothing was read or posted.`);
    return 2;
  }
  if (CHECK && !flag('force') && !dueAgain({ lastAt: readClock.read(), now, everyMs: READ_EVERY_MS })) {
    out('quiet-ticket: read within the last ten minutes, not asking the tracker again. (`--force` takes a fresh reading.)');
    return 0;
  }
  const { hours: thresholdHours, note: hoursNote } = readHours();
  out(`quiet-ticket: using quiet.hours=${thresholdHours}${hoursNote ? ` (${hoursNote})` : ' (from the Settings page)'}.`);
  let read;
  try {
    read = readTickets();
  } catch (err) {
    out(`CANNOT TELL: ${String(err?.message || err).slice(0, 300)}`);
    out('Nothing about quiet tickets is known this pass. This is not an all-clear.');
    return 2;
  }
  if (CHECK && !DRY) readClock.write(new Date(now).toISOString());

  const waiters = quiet.countWaiters(read.all);
  const { findings, cannotTell } = quiet.findQuiet({ tickets: read.own, waiters, now, thresholdHours });
  const workingCount = read.own.filter((t) => quiet.WORKING_STATUSES.includes(String(t.status).toLowerCase())).length;
  out(quiet.renderReport({ findings, cannotTell, workingCount, thresholdHours }));
  if (read.unread.length) out(`  Waiter counts are a floor: could not read ${read.unread.join('; ')}.`);

  if (!CHECK) return cannotTell.length && !findings.length ? 2 : (findings.length ? 1 : 0);

  const urlOf = (id) => door.ticketUrl(config.trackerUrl, id);
  const plan = quiet.planPosts({ findings, record: getRecord(), now, urlOf });
  const items = [
    ...plan.posts.map((p) => ({ ...p, mark: (e) => { e.lastPostedAt = new Date(now).toISOString(); } })),
    ...plan.closings.filter((c) => c.text).map((c) => ({ ...c, alarm: false, mark: (e) => { e.movedAt = new Date(now).toISOString(); } })),
  ];
  // A stall never announced closes without a line.
  for (const c of plan.closings.filter((x) => !x.text)) c.entry.movedAt = new Date(now).toISOString();

  if (DRY) {
    if (!items.length) out('quiet-ticket --dry-run: nothing due to post.');
    for (const i of items) { out(''); out('--dry-run: this is what would go to the bus, and nothing was sent:'); out(''); out(i.text); }
    return 0;
  }

  const p = items.length ? paused() : { paused: false };
  if (p.paused) {
    out(`Not posting: the Settings page has the relay paused, or could not be read (${p.why}). The findings above still stand.`);
    // The record still notes new stalls, but nothing is marked said.
    const why = putRecord(plan.record);
    if (why) out(`The record of stalls could not be written (${why}).`);
    return 0;
  }

  // A lane held for low disk space (SP-811) is held on purpose: a ticket
  // waiting on it is not stuck, so nothing is said about it until the hold
  // lifts. Only tickets whose OWN lane is held: between 10 and 20 GB only
  // builds are held, and a stuck In review ticket is still announced.
  const h = items.length ? diskHeld() : { held: false };
  let toPost = items;
  if (h.held) {
    const held = new Set(h.lanes || ['loop-build', 'loop-review', 'loop-intake']);
    const laneOf = (status) => {
      const st = String(status || '').toLowerCase();
      if (st === 'in review') return ['loop-review'];
      if (st === 'building' || st === 'rework' || st === 'queued') return ['loop-build'];
      if (st === 'requested') return ['loop-intake'];
      return null; // unknown: any held lane may be the reason
    };
    const isHeld = (i) => { const l = laneOf(i.entry.status); return l ? l.some((x) => held.has(x)) : true; };
    const silenced = items.filter(isHeld);
    toPost = items.filter((i) => !isHeld(i));
    if (silenced.length) out(`Not posting about ${silenced.map((i) => i.entry.ticket).join(', ')}: the lane that holds ${silenced.length === 1 ? 'it is' : 'them is'} held for low disk space (${h.why}). The findings above still stand.`);
    if (!toPost.length) {
      const why = putRecord(plan.record);
      if (why) out(`The record of stalls could not be written (${why}).`);
      return 0;
    }
  }

  let failed = 0;
  for (const i of toPost) {
    const sent = post(i.text, { alarm: i.alarm });
    if (!sent.ok) {
      failed += 1;
      out(`Could NOT post about ${i.entry.ticket} to the bus (${sent.why}). Not recording it as said, so the next pass tries again.`);
      continue;
    }
    i.mark(i.entry);
  }
  const why = putRecord(plan.record);
  if (why) out(`Posted, but the record of stalls could not be written (${why}); the next pass may post again.`);
  if (toPost.length) out(`Posted ${toPost.length - failed} message(s) to the bus.`);
  return failed ? 1 : 0;
}

function main(argv) {
  const config = withAlarmBus(loadProjectConfig({ project: namedProjectFolder() }));
  const recordFile = laneFile(config, 'quiet-tickets.jsonl');
  const code = runQuietTicket({
    argv,
    config,
    readHours: () => readQuietHours(),
    readTickets: () => readAll({ ownSlug: config.projectSlug }),
    readRecord: () => readRecord(recordFile),
    writeRecord: (record) => writeRecord(recordFile, record),
    paused: () => door.pausedNow(),
    diskHeld: () => door.diskHeldNow(),
    // A message starting ALARM: is texted by the bus; the text itself carries it.
    post: (text) => door.postToBus(text),
    readClock: fileClock(laneFile(config, 'quiet-ticket-read.stamp')),
  });
  process.exit(code);
}

function runAsCommand() {
  try {
    return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (runAsCommand()) main(process.argv.slice(2));
