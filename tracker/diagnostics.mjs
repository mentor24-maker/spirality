/**
 * The Reporting page's Diagnostics section: Alerts Needing You and Overall
 * Health. Everything is read from records the tracker and this machine
 * already keep, across every project the reader can see, except the two
 * GitHub rows (Main's Build and Stuck Pull Requests), whose answers the
 * server reads and hands in (tracker/ciState.mjs, tracker/prState.mjs).
 * Nothing is written or sent.
 *
 * Which tickets are the reader's move is not decided here: it is
 * pageData.waitingFor, the same answer the bell and Waiting on You show, so
 * the list cannot drift from them. A source that cannot be read is named in
 * `unread`, never counted as having nothing in it.
 *
 * Overall Health is judged by the heartbeat's own readers and rules
 * (scripts/heartbeat.mjs and the modules it uses), so the page and the
 * alarms cannot disagree and no limit is invented here. A reading that
 * cannot be taken is `cannot-tell`, never green.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import busFallback from '../lib/busFallback.js';
import trackerBus from '../lib/trackerBus.js';
import hb from '../lib/heartbeat.js';
import ds from '../lib/diskSpace.js';
import mem from '../lib/memoryPressure.js';
import staleReady from '../lib/staleReady.js';
import noticeboards from '../lib/loopNoticeboards.js';
import { reportIsStale } from '../lib/healthReport.mjs';
import { LANES } from '../lib/onboardLanes.mjs';
import { loadProjectConfig, PROJECT_ENV } from '../lib/projectConfig.mjs';
import { laneFile } from '../scripts/lib/laneFiles.mjs';
import { BACKUP_JOB, OFF_MINI_STALE_MS, laneSettings, offMiniCopyState, passLimitMs, readDiskSpace, readLaneLog } from '../scripts/heartbeat.mjs';
import { heldForDisk, heldFreshMs, pausedBy, readEarlierTail, readTail, STAGES } from './pipeline.mjs';
import { prToCheck, waitingFor } from './pageData.mjs';
import { trailComments, visibleProjects } from './pageData-common.mjs';
import { cardAsk } from './web/render.mjs';

const { isTeamChatTask } = busFallback;
const { hasNoticeboardTag } = noticeboards;
const { mountainTime } = trackerBus;

/** When `ticket` entered the status it is in now: its newest move there, or its filing. */
function enteredAt(store, ticket) {
  const move = store.listEvents(ticket.id).filter((e) => e.field === 'status' && e.to === ticket.status).at(-1);
  return move?.at ?? store.getTicket(ticket.id).createdAt;
}

/**
 * The `Your move:` line of the ticket's newest operator card, without the
 * label, or "Open the ticket" when there is no card or its ask names no
 * move. A card is a loop's: one a person pasted into a comment is not read.
 */
function moveOf(store, ticketId) {
  for (const comment of store.listComments(ticketId).reverse()) {
    if (store.getActor(comment.author)?.kind === 'human') continue;
    const ask = cardAsk(comment.body);
    if (ask == null) continue;
    const last = ask.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '';
    const move = /^\**\s*Your move:\s*\**\s*((?:Merge|Close|Reply)\b.*)$/i.exec(last);
    return move ? move[1].replace(/\*+\s*$/, '').trim() : 'Open the ticket';
  }
  return 'Open the ticket';
}

/** The tickets that are the reader's move, and the ones the verdict cannot decide. */
function ticketAlerts(store, { viewerId, only, pipeline, prStates }) {
  const { waiting, unsure } = waitingFor(store, viewerId, { only, pipeline, prStates });
  const row = (t, action) => ({
    project: t.projectName,
    what: `${t.id} ${t.name}`,
    since: enteredAt(store, t),
    action,
    link: `/t/${encodeURIComponent(t.id)}`,
  });
  return [
    ...waiting.map((t) => row(t, moveOf(store, t.id))),
    ...unsure.map((t) => row(t, 'Cannot tell')),
  ];
}

/**
 * The noticeboard tickets assigned to the reader: a standing board is theirs
 * exactly while whoever keeps it has them assigned, in whatever status. A
 * Team chat is never one, because its posts are events, not a standing ask.
 */
function noticeboardAlerts(store, { viewerId, only }) {
  const rows = [];
  for (const project of visibleProjects(store, only)) {
    for (const ticket of store.listTickets(project.slug)) {
      if (ticket.assignee !== viewerId || !hasNoticeboardTag(ticket) || isTeamChatTask(ticket)) continue;
      const heading = /^# +(.+)/.exec(ticket.description.split('\n')[0])?.[1].trim();
      const assigned = store.listEvents(ticket.id).filter((e) => e.field === 'assignee' && e.to === String(viewerId)).at(-1);
      rows.push({
        project: project.name,
        what: `${ticket.id} ${ticket.name}${heading ? `: ${heading}` : ''}`,
        since: assigned?.at ?? ticket.updatedAt,
        action: 'Open the ticket',
        link: `/t/${encodeURIComponent(ticket.id)}`,
      });
    }
  }
  return rows;
}

/**
 * The alerts for one reader: `{ rows, unread }`. Each row is `{ project,
 * what, since, action, link }`, `since` in ISO; `unread` names each source
 * that could not be read. `only`, `pipeline` and `prStates` are what
 * waitingFor takes for the bell; `log` gets why a source failed.
 */
export function alertsOf(store, { viewerId, only = null, pipeline = null, prStates = null, log = () => {} }) {
  const rows = [];
  const unread = [];
  const sources = [
    ['tickets waiting on you', () => ticketAlerts(store, { viewerId, only, pipeline, prStates })],
    ['noticeboards assigned to you', () => noticeboardAlerts(store, { viewerId, only })],
  ];
  for (const [source, read] of sources) {
    try {
      rows.push(...read());
    } catch (err) {
      log(`diagnostics: ${source} could not be read (${err.message}).`);
      unread.push(source);
    }
  }
  return { rows, unread };
}

/** The group the machine's own rows are shown under, first. */
const MACHINE = 'The Mini';

/** The memory recorder writes every 60 seconds: an older newest block is no reading. */
const MEMORY_STALE_MS = 5 * 60_000;

const laneName = (job) => STAGES.find((s) => s.job === job)?.name ?? job;

/**
 * The projects whose lanes run on this machine: `home` (the tracker's own),
 * then each checkout a lane's launch agent names (in the PROJECT_ENV
 * variable, else as its working directory), read from that checkout's own
 * project config.
 * Answers `{ projects, unread }`; a config that cannot be read is named in
 * `unread` by its launch agent, never dropped.
 */
export function laneProjectsOf(home, { agentsDir = join(homedir(), 'Library', 'LaunchAgents'), load = (folder) => loadProjectConfig({ project: folder }) } = {}) {
  const installed = (prefix) => (job) => existsSync(join(agentsDir, `${prefix}.${job}.plist`));
  const entry = (c) => ({
    slug: c.projectSlug, logDir: c.logDir, lane: c.laneName ?? c.projectSlug,
    projectLanes: c.projectLanes ?? [], installed: installed(c.launchdPrefix),
  });
  const projects = [home.launchdPrefix ? { ...home, installed: installed(home.launchdPrefix) } : home];
  const unread = [];
  let names;
  try {
    names = readdirSync(agentsDir).filter((n) => n.endsWith('.plist')).sort();
  } catch (err) {
    return { projects, unread: [`the other projects' lanes (the launch agents folder: ${err.code || err.message})`] };
  }
  const folders = new Set();
  for (const name of names) {
    if (!LANES.some((job) => name.endsWith(`.${job}.plist`))) continue;
    try {
      const plist = readFileSync(join(agentsDir, name), 'utf8');
      const valueOf = (key) => new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plist)?.[1];
      // A project still running its own copy of the loop names its folder only as the working directory.
      const folder = valueOf(PROJECT_ENV) ?? valueOf('WorkingDirectory');
      if (!folder || folders.has(folder)) continue;
      folders.add(folder);
      const found = entry(load(folder));
      if (!projects.some((p) => p.slug === found.slug)) projects.push(found);
    } catch {
      unread.push(`the lanes behind the launch agent ${name.replace(/\.plist$/, '')}`);
    }
  }
  return { projects, unread };
}

/** A project's Settings page as the heartbeat takes it: `{ ok, text }`, `name=value` lines. */
function settingsOf(store, slug) {
  try {
    return { ok: true, text: store.pipelineSettings(slug).map((c) => `${c.key}=${c.value}`).join('\n') };
  } catch (err) {
    return { ok: false, why: err.message };
  }
}

/** When the pause that holds `job` was switched on, from the change log, or null. */
function pausedAt(store, slug, job, scope) {
  const setting = scope === 'pipeline' ? 'paused' : `paused.${job}`;
  return store.pipelineSettingChanges(slug).find((c) => c.setting === setting && c.to === 'on')?.at ?? null;
}

/** One lane's row, judged as runHeartbeat judges it. */
function laneRow(store, project, name, job, { now, env }) {
  const row = (state, reading, lastGood = null) => ({ project: name, what: laneName(job), state, reading, lastGood });
  if (project.installed && !project.installed(job)) return row('cannot-tell', 'No launch agent is installed for this lane');
  const settings = settingsOf(store, project.slug);
  if (!settings.ok) return row('cannot-tell', 'The Settings page could not be read');
  const set = laneSettings(settings, job, { projectLanes: project.projectLanes ?? [] });
  const log = readLaneLog(laneFile({ logDir: project.logDir, projectSlug: project.slug, laneName: project.lane }, `${job}.log`), job);
  const beat = log.readable ? hb.lastBeatFromLog(log.text, job, { now, passLimitMs: passLimitMs(job, env) }) : { found: false };
  const last = beat.found && Date.parse(beat.lastLineAt) <= now ? beat.lastLineAt : null;
  if (set.paused) {
    const scope = pausedBy(store.pipelineSettings(project.slug), job);
    if (!scope) return row('cannot-tell', 'The Settings page has no pause switch for this lane', last);
    const at = pausedAt(store, project.slug, job, scope);
    return row('amber', at ? `Paused since ${mountainTime(Date.parse(at))}` : 'Paused since a time not recorded', last);
  }
  // Held for low disk space: on purpose, so amber and never green or
  // red, the same as the Console's Paused (the runner writes a PAUSED beat).
  const held = log.readable && job !== 'relay' ? heldForDisk(log.text, { now, maxAgeMs: heldFreshMs(set.intervalMs / 1000) }) : null;
  if (held) return row('amber', `Held for disk space: ${held.replace(/^held for disk space: /, '')}`, last);
  const report = hb.recencyReport({
    now,
    emitters: { [job]: { intervalMs: set.intervalMs, beatMeans: 'liveness' } },
    entries: [{ role: job, beat: log.readable ? { readable: true, found: beat.found, beat } : { readable: false, why: log.why } }],
  });
  if (report.quiet.length) return row('red', `Quiet: ${report.quiet[0].reason}`, last);
  if (report.fresh.length) return row('green', beat.running ? 'A pass is under way' : `Last ran ${hb.ageText(report.fresh[0].ageMs)}`, last);
  const why = report.unknown[0]?.why ?? 'no verdict';
  return row('cannot-tell', `${why[0].toUpperCase()}${why.slice(1)}`, last);
}

/** The machine's free disk space, by lib/diskSpace.js and the home project's limits. */
function diskRow(settings, reading, now) {
  const limits = ds.limitsFrom(settings);
  const level = ds.diskLevel(reading, limits);
  const state = { ok: 'green', low: 'amber', critical: 'red', stopping: 'red' }[level] ?? 'cannot-tell';
  const line = ds.diskLine(reading, limits).replace(/^disk: /, '').replace(/: (ok|LOW|ALARM|ALARM, about to stop)(?= \(|$)/, '');
  return { project: MACHINE, what: 'Free Disk Space', state, reading: line, lastGood: state === 'cannot-tell' ? null : new Date(now).toISOString() };
}

/**
 * The newest block of the memory recorder's readings (scripts/memory_recorder.sh):
 * `{ at, reading }`, or null when there is no block with a readable time.
 */
export function newestMemoryBlock(text) {
  const block = String(text ?? '').split(/^(?==== )/m).filter((b) => b.startsWith('=== ')).at(-1);
  const head = /^=== (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) (MST|MDT) /.exec(block ?? '');
  if (!head) return null;
  const at = Date.parse(`${head[1]}T${head[2]}${head[3] === 'MDT' ? '-06:00' : '-07:00'}`);
  if (!Number.isFinite(at)) return null;
  const under = (title) => new RegExp(`^--- ${title}\\n(.*)$`, 'm').exec(block)?.[1] ?? '';
  return { at, reading: mem.parseReading({ levelText: under('sysctl kern\\.memorystatus_level'), swapText: under('sysctl vm\\.swapusage') }) };
}

/** The machine's available memory, from the recorder's newest block. */
function memoryRow(settings, file, now) {
  const row = (state, reading, at = null) => ({ project: MACHINE, what: 'Available Memory', state, reading, lastGood: at == null ? null : new Date(at).toISOString() });
  let block;
  try {
    const text = readTail(file);
    if (text == null) return row('cannot-tell', 'The memory recorder has written no readings');
    block = newestMemoryBlock(text);
  } catch (err) {
    return row('cannot-tell', `The memory recorder's readings could not be read (${err.code || err.message})`);
  }
  if (!block) return row('cannot-tell', "The memory recorder's newest reading could not be understood");
  const good = block.reading.ok && block.at <= now ? block.at : null;
  if (block.at > now) return row('cannot-tell', `The memory recorder's newest reading is dated ${mountainTime(block.at)}, in the future`);
  if (now - block.at > MEMORY_STALE_MS) return row('cannot-tell', `The memory recorder has not written since ${mountainTime(block.at)}`, good);
  const limits = mem.limitsFrom(settings);
  const state = { ok: 'green', low: 'amber', critical: 'red' }[mem.memoryLevel(block.reading, limits)] ?? 'cannot-tell';
  const line = mem.memoryLine(block.reading, limits).replace(/^memory: /, '').replace(/: (ok|LOW|ALARM)(?= \(|$)/, '');
  return row(state, line, good);
}

/** The tracker's copy off the machine, by the heartbeat's own reading of the backup log. */
function offMiniRow(file, now) {
  const row = (state, reading, at = null) => ({ project: MACHINE, what: 'Off-Mini Copy', state, reading, lastGood: at == null ? null : new Date(at).toISOString() });
  let copy;
  try {
    let text = readTail(file);
    if (text == null) return row('cannot-tell', 'There is no backup log');
    copy = offMiniCopyState(text);
    if (copy.state === 'none') {
      // The nightly trim may just have moved the last good line to the earlier copy.
      const earlier = readEarlierTail(file);
      if (!earlier.readable) return row('cannot-tell', "The backup log's earlier copy could not be read");
      if (earlier.text) copy = offMiniCopyState(`${earlier.text.replace(/\n?$/, '\n')}${text}`);
    }
  } catch (err) {
    return row('cannot-tell', `The backup log could not be read (${err.code || err.message})`);
  }
  if (copy.state === 'off') return row('amber', 'Switched off');
  if (copy.state === 'none') return row('red', 'No good copy in the backup log');
  if (copy.at > now) return row('cannot-tell', `The newest good copy is dated ${mountainTime(copy.at)}, in the future`);
  const age = `Last good copy ${hb.ageText(now - copy.at)}`;
  if (now - copy.at > OFF_MINI_STALE_MS) return row('red', `${age}, more than ${hb.durationText(OFF_MINI_STALE_MS)} old`, copy.at);
  if (copy.newestFailed) return row('amber', `${age}; the newest try failed`, copy.at);
  return row('green', age, copy.at);
}

/** Run results that say nothing about the build, so the run before one is judged. */
const NO_VERDICT = ['cancelled', 'skipped', 'neutral'];

/**
 * Did the newest finished check run on `main` pass? `runs` is
 * tracker/ciState.mjs's answer, or null when GitHub could not be read.
 */
function buildRow(name, runs) {
  const row = (state, reading, lastGood = null, url = null) => ({
    project: name, what: "Main's Build", state, reading, lastGood,
    ...(url ? { links: [{ label: 'Run', href: url }] } : {}),
  });
  if (!runs) return row('cannot-tell', 'GitHub could not be read');
  if (!runs.length) return row('cannot-tell', 'GitHub lists no runs on main');
  const newest = [...runs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const finished = newest.filter((r) => r.status === 'completed' && !NO_VERDICT.includes(r.conclusion));
  const [judged] = finished;
  if (!judged) return row('cannot-tell', 'No finished run among the newest on main');
  if (judged.conclusion === 'success') {
    const running = newest.slice(0, newest.indexOf(judged)).some((r) => r.status !== 'completed');
    return row('green', running ? 'Running' : 'Passed', judged.createdAt, judged.url);
  }
  const passedAt = finished.findIndex((r) => r.conclusion === 'success');
  const first = finished[passedAt === -1 ? finished.length - 1 : passedAt - 1];
  const since = `${passedAt === -1 ? 'at least ' : ''}${mountainTime(Date.parse(first.createdAt))}`;
  return row('red', `Failed; red since ${since}`, finished[passedAt]?.createdAt ?? null, judged.url);
}

/**
 * The project's approved work that has not merged: its Ready to launch
 * tickets, each on the stale-ready alarm's own clock (lib/staleReady.js).
 * `prStates` is the server's read of each one's pull request.
 */
function stuckRow(store, project, { prStates, now }) {
  const closed = [];
  const unreadable = [];
  const late = [];
  for (const ticket of store.listTickets(project.slug, { status: staleReady.READY_STAGE })) {
    if (prToCheck(store, ticket)) {
      const state = prStates?.get(ticket.id)?.state ?? null;
      if (state === 'CLOSED') { closed.push(ticket.id); continue; }
      if (!state) unreadable.push(ticket.id);
    }
    const approvedAt = staleReady.liveApprovalAt(trailComments(store, ticket.id), { operatorId: project.operator });
    const clock = staleReady.stalenessClock({
      hours: (now - Date.parse(ticket.updatedAt)) / staleReady.MS_PER_HOUR,
      ...(approvedAt > 0 ? { approvedHours: (now - approvedAt) / staleReady.MS_PER_HOUR } : {}),
    });
    if (clock.hours > clock.thresholdHours) late.push(ticket.id);
  }
  const parts = [
    closed.length && `${closed.length} with a pull request closed without merging`,
    unreadable.length && `${unreadable.length} whose pull request could not be read`,
    late.length && `${late.length} past the stale-ready limit`,
  ].filter(Boolean);
  const state = (closed.length && 'red') || (unreadable.length && 'cannot-tell') || (late.length && 'amber') || 'green';
  const ids = [...new Set([...closed, ...unreadable, ...late])];
  return {
    project: project.name,
    what: 'Stuck Pull Requests',
    state,
    reading: parts.join('; ') || 'None past the stale-ready limit',
    lastGood: state === 'green' ? new Date(now).toISOString() : null,
    ...(ids.length ? { links: ids.map((id) => ({ label: id, href: `/t/${encodeURIComponent(id)}` })) } : {}),
  };
}

/** One reported check's row: its own word, or Cannot Tell once it stops arriving. */
function reportRow(name, report, now) {
  const stale = reportIsStale(report, now);
  const state = stale ? 'cannot-tell' : { ok: 'green', warn: 'amber', alarm: 'red' }[report.state] ?? 'cannot-tell';
  const at = Date.parse(report.at);
  const reading = stale
    ? `No report since ${Number.isFinite(at) ? mountainTime(at) : 'a time not recorded'}`
    : report.note || 'No note';
  return { project: name, what: report.check, state, reading, lastGood: report.okAt ?? null };
}

/**
 * Overall Health for one reader: `{ rows, unread }`. Each row is `{ project,
 * what, state, reading, lastGood }`, `state` one of green, amber, red or
 * cannot-tell, `lastGood` ISO or null, and `links` (`{ label, href }`) where
 * a row names a run or tickets. The machine's rows come first and only for a
 * reader who can see the home project; then, for each project they can see,
 * its lanes, when its record names a repository its two GitHub rows, and the
 * checks it reports for itself.
 * `sources` is laneProjectsOf's answer, the home project first; null when
 * this tracker reads no lane logs. `mainRuns` maps a project's slug to its
 * runs on main, and `prStates` is prStatesOf's map; either one missing
 * reads as Cannot Tell.
 */
export function healthOf(store, { sources, only = null, now = Date.now(), env = process.env, readDisk = readDiskSpace, mainRuns = null, prStates = null, log = () => {} }) {
  const rows = [];
  const visible = new Map(visibleProjects(store, only).map((p) => [p.slug, p.name]));
  const unread = only == null ? [...(sources?.unread ?? [])] : [];
  const attempt = (what, read) => {
    try {
      rows.push(read());
    } catch (err) {
      log(`diagnostics: ${what} could not be read (${err.message}).`);
      unread.push(what);
    }
  };
  const reported = (slug, name) => {
    try {
      rows.push(...store.healthReports(slug).map((r) => reportRow(name, r, now)));
    } catch (err) {
      log(`diagnostics: ${name}'s reported checks could not be read (${err.message}).`);
      unread.push(`${name}'s reported checks`);
    }
  };
  if (!sources?.projects.length) {
    // No lane logs to read; what the projects report is in the tracker itself.
    for (const [slug, name] of visible) reported(slug, name);
    return { rows, unread: ["this machine's health", ...unread] };
  }
  const [home] = sources.projects;
  if (visible.has(home.slug)) {
    const settings = settingsOf(store, home.slug);
    const file = (n) => laneFile({ logDir: home.logDir, projectSlug: home.slug, laneName: home.lane }, n);
    attempt('free disk space', () => diskRow(settings, readDisk(file('heartbeat-disk')), now));
    attempt('available memory', () => memoryRow(settings, file('memory-readings.txt'), now));
    attempt('the off-Mini copy', () => offMiniRow(file(`${BACKUP_JOB}.log`), now));
  }
  // Lane projects first, in their order; then any other that has a repository.
  const lanes = new Map(sources.projects.map((p) => [p.slug, p]));
  const records = new Map(visibleProjects(store, only).map((p) => [p.slug, p]));
  for (const slug of new Set([...lanes.keys(), ...records.keys()])) {
    const record = records.get(slug);
    if (!record) continue;
    const { name } = record;
    const project = lanes.get(slug);
    if (project) for (const job of LANES) attempt(`${name}'s ${laneName(job)} lane`, () => laneRow(store, project, name, job, { now, env }));
    if (record.repo) {
      attempt(`${name}'s build on main`, () => buildRow(name, mainRuns?.get(slug) ?? null));
      attempt(`${name}'s stuck pull requests`, () => stuckRow(store, record, { prStates, now }));
    }
    reported(slug, name);
  }
  return { rows, unread };
}
