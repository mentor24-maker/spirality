'use strict';

/**
 * RULEBOOK CATCH-UP TICKETS (SP-870): the decisions, with no network.
 *
 * Every Alphire app follows one shared UX rulebook that lives in its own
 * repository. When it changes, each project's copy falls behind, and nothing
 * used to say so. Each project's relay now compares the commit its
 * `rulebookCommit` setting records with the newest one, and files one
 * catch-up ticket in that project's own queue when the files that matter to an
 * app differ. scripts/rulebook_tickets.mjs reads GitHub and the tracker and
 * makes the writes; this file only decides and words.
 *
 * TEXT FROM GITHUB IS DATA. The rulebook's repository is private and its
 * commit messages and stylesheet are written by others. Nothing from them is
 * copied into a ticket except token names and values of a strict shape and
 * commit subjects cut down to plain characters, each on one line that starts
 * with "- ", so they can never add a heading, a `Waits on:` line or a
 * `PR opened:` line. No rulebook text is kept in this repository (it is
 * public); a value is only ever shown in the ticket of the project that follows it.
 */

const TAG = 'rulebook';
const DUE_EVERY_MS = 60 * 60 * 1000;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const COMMIT_LINE = 'Rulebook commit';
const MAX_LISTED = 40;

/** True when it has been an hour since the last check finished (or none has). */
function isDue({ now, lastDoneAt }) {
  const last = Date.parse(String(lastDoneAt || '').trim());
  if (!Number.isFinite(last)) return true;
  return now.getTime() - last >= DUE_EVERY_MS;
}

const short = (sha) => String(sha || '').slice(0, 7);

/** Plain words only, on one line: anything else becomes a space. */
function plain(text, max = 90) {
  return String(text || '').split('\n')[0]
    .replace(/[^A-Za-z0-9 .,:;'"()/_#+&!?-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

/** A commit subject that is safe to list, or a stand-in. */
function subject(message) {
  const s = plain(message, 100);
  if (!s || /waits\s+on|pr\s+opened|rulebook\s+commit|filed\s+by|\.sql\b|:\/\/|www\.|github\.com/i.test(s)) return '(subject not shown)';
  return s;
}

/** The address of GitHub's comparison page, built here from the setting and two commits. */
function compareUrl(repo, from, to) {
  return `https://github.com/${repo}/compare/${from}...${to}`;
}

const TOKEN_NAME_RE = /^--[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const GROUP_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * The values in a stylesheet's `:root`, each with the group its nearest
 * `GROUP: <name>.` comment names: [{ group, name, value }]. A name or group of
 * the wrong shape is dropped; a value is squeezed to one line and cut at 120
 * characters, with backticks removed.
 */
function parseTokens(css) {
  const out = [];
  let group = null;
  const text = String(css || '');
  const start = text.indexOf(':root');
  if (start < 0) return out;
  const body = text.slice(start);
  const re = /\/\*\s*GROUP:\s*([A-Za-z0-9-]+)\b[\s\S]*?\*\/|(--[A-Za-z0-9-]+)\s*:\s*([^;{}]*);/g;
  for (const m of body.matchAll(re)) {
    if (m[1] !== undefined) { group = GROUP_NAME_RE.test(m[1].toLowerCase()) ? m[1].toLowerCase() : null; continue; }
    if (!TOKEN_NAME_RE.test(m[2])) continue;
    const value = m[3].replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/[`\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    out.push({ group: group || 'ungrouped', name: m[2], value });
  }
  return out;
}

/** What differs between two token lists: { added, changed, removed }, each in name order. */
function diffTokens(before, after) {
  const a = new Map(before.map((t) => [t.name, t]));
  const b = new Map(after.map((t) => [t.name, t]));
  const byName = (x, y) => x.name.localeCompare(y.name);
  const added = [...b.values()].filter((t) => !a.has(t.name)).sort(byName);
  const removed = [...a.values()].filter((t) => !b.has(t.name)).sort(byName);
  const changed = [...b.values()].filter((t) => a.has(t.name) && a.get(t.name).value !== t.value)
    .map((t) => ({ group: t.group, name: t.name, from: a.get(t.name).value, to: t.value })).sort(byName);
  return { added, changed, removed };
}

/** True when nothing differs. */
const noTokenChange = (d) => !d.added.length && !d.changed.length && !d.removed.length;

/**
 * The named files a comparison says changed: those in `named`, in the order named.
 * A file renamed in the rulebook counts under its old name and its new one.
 */
function changedNamed(compareFiles, named) {
  const changed = new Set();
  for (const f of compareFiles || []) {
    if (!f) continue;
    changed.add(String(f.filename));
    if (f.previous) changed.add(String(f.previous));
  }
  return named.filter((n) => changed.has(n));
}

/** The last commit a ticket's text says it covers (a `Rulebook commit: <40 hex>` line of its own), or null. */
function coveredCommit(text) {
  const re = new RegExp(`^${COMMIT_LINE}: ([0-9a-f]{40})\\s*$`, 'gm');
  let last = null;
  for (const m of String(text || '').matchAll(re)) last = m[1];
  return last;
}

/** Every commit a ticket's text names on `Rulebook commit:` lines of their own, in order. */
function allCoveredCommits(text) {
  const re = new RegExp(`^${COMMIT_LINE}: ([0-9a-f]{40})\\s*$`, 'gm');
  return [...String(text || '').matchAll(re)].map((m) => m[1]);
}

/** The line that marks a ticket as one this check filed (a tag alone is not proof). */
const FILED_BY_LINE = 'Filed by: rulebook check';

/** A ticket closed with no outcome (a normal merge) or as done counts as done; won't do is its own case. */
const isDone = (t) => t.outcome === 'done' || t.outcome == null || t.outcome === '';
const isDecided = (t) => isDone(t) || t.outcome === 'wont-do';

const HIS = new Set(['needs your input', 'ready to launch']);

/**
 * What to do for this project. Inputs, all already read:
 *   recorded      the project's `rulebookCommit`: null (none yet), "none", or a commit
 *   own           true when this project's repository IS the rulebook's
 *   newest        the newest commit on the rulebook's main
 *   behind        true when a named file differs between `recorded` and `newest`
 *                 (ignored when nothing is recorded)
 *   tickets       this project's `rulebook` tickets: { id, status, outcome, covered, described,
 *                 changedSince } where `covered` is the commit its text last names and
 *                 `changedSince` is whether a named file changed from `covered` to `newest`
 * Returns { action, ... }:
 *   skip (why)               nothing to do
 *   uptodate                 nothing to do
 *   file (kind)              file one ticket; kind is "behind" or "no-version"
 *   comment (ticket)         add one comment to that open ticket
 *   leave (ticket, why)      a ticket is open and is left as it is
 *   unknown (ticket, why)    an open ticket whose covered commit cannot be read
 *   alarm (ticket, why)      something is wrong that a person must see
 */
function plan({ recorded, own, newest, behind, tickets }) {
  if (own) return { action: 'skip', why: 'this project is the rulebook\'s own repository' };
  if (recorded === 'none') return { action: 'skip', why: 'this project records "none": it does not follow the rulebook' };
  const noVersion = recorded == null;
  if (!noVersion && !behind) return { action: 'uptodate' };
  const kind = noVersion ? 'no-version' : 'behind';

  const mine = (tickets || []).slice().sort((x, y) => numberOf(y.id) - numberOf(x.id));
  const open = mine.find((t) => t.status !== 'live');
  if (open) {
    if (HIS.has(open.status)) return { action: 'leave', ticket: open, why: `it is in ${open.status === 'needs your input' ? 'Needs your input' : 'Ready to launch'}, which is Dane's` };
    // No readable `Rulebook commit:` line (a filing whose read-back failed): unknown, never "covered".
    if (!open.covered) return { action: 'unknown', ticket: open, why: `ticket ${open.id} names no readable rulebook commit, so what it covers is not known` };
    if (open.covered === newest || !open.changedSince) return { action: 'leave', ticket: open, why: 'it already covers the newest rulebook change' };
    return { action: 'comment', ticket: open };
  }
  // Only a ticket closed as done or as won't do says anything about this project; a Duplicate or a Test closes
  // nothing that was decided, so it is passed over.
  const last = mine.find((t) => t.status === 'live' && isDecided(t));
  if (last) {
    if (last.covered && last.covered !== newest && last.changedSince) return { action: 'file', kind };
    if (last.outcome === 'wont-do') return { action: 'leave', ticket: last, why: 'it was closed as won\'t do and the rulebook has not changed since' };
    // Closed as done, but later comments moved its covered commit past what its description (and so the work) covered:
    // the project recorded exactly what the work covered, so the later change is new work, not a fault.
    if (!noVersion && recorded !== last.covered && (last.all || []).includes(recorded)) return { action: 'file', kind };
    return {
      action: 'alarm', ticket: last,
      why: noVersion
        ? `ticket ${last.id} was closed as done but this project still records no rulebookCommit`
        : `ticket ${last.id} was closed as done but this project's rulebookCommit (${short(recorded)}) is still behind the rulebook (${short(newest)})`,
    };
  }
  return { action: 'file', kind };
}

const numberOf = (id) => Number(/(\d+)$/.exec(String(id || ''))?.[1]) || 0;

/** The ticket's name (the title rule: action first, 5 to 10 words), from the setting's display name. */
function ticketName({ kind, rulebookName }) {
  const name = plain(rulebookName, 40) || 'the shared';
  return kind === 'no-version'
    ? `Record which ${name} version this project follows`
    : `Catch this project up with ${name} changes`;
}

const tokenLine = (t) => `\`${t.name}\`: \`${t.value}\``;
const changedLine = (t) => `\`${t.name}\`: \`${t.from}\` to \`${t.to}\``;

/** The changed values, as list lines: the shared group apart from the look group, and any other group named. */
function valueLines(diff) {
  if (diff == null) return ['- (The values could not be compared; read the comparison below.)'];
  if (noTokenChange(diff)) return ['- No shared or look value was added, changed or removed.'];
  const out = [];
  const groups = [...new Set([...diff.added, ...diff.changed, ...diff.removed].map((t) => t.group))]
    .sort((x, y) => (x === 'shared' ? -1 : y === 'shared' ? 1 : x === 'look' ? -1 : y === 'look' ? 1 : x.localeCompare(y)));
  let listed = 0;
  let cut = 0;
  for (const g of groups) {
    out.push(`**${g === 'shared' ? 'Shared values (the same in every app)' : g === 'look' ? 'Look values (an app with its own look meets these, never copies them)' : `Values in the ${g} group`}**`);
    const lines = [
      ...diff.changed.filter((t) => t.group === g).map((t) => `Changed ${changedLine(t)}`),
      ...diff.added.filter((t) => t.group === g).map((t) => `Added ${tokenLine(t)}`),
      ...diff.removed.filter((t) => t.group === g).map((t) => `Removed ${tokenLine(t)}`),
    ];
    for (const l of lines) {
      if (listed >= MAX_LISTED) { cut += 1; continue; }
      listed += 1;
      out.push(`- ${l}`);
    }
    out.push('');
  }
  if (cut) out.push(`- ...and ${cut} more; the comparison below lists them all.`);
  while (out[out.length - 1] === '') out.pop();
  return out;
}

/** The merged changes that touched the named files, as list lines. */
function changeLines(commits) {
  if (!commits || !commits.length) return ['- (No merged change to the rulebook files could be listed; read the comparison below.)'];
  const shown = commits.slice(0, MAX_LISTED).map((c) => `- ${subject(c.message)} (${short(c.sha)})`);
  if (commits.length > MAX_LISTED) shown.push(`- ...and ${commits.length - MAX_LISTED} more; the comparison below lists them all.`);
  return shown;
}

/** The files that changed, as one line of names from the setting. */
const filesLine = (files) => (files && files.length ? files.join(', ') : 'none');

/**
 * The catch-up ticket's description. `project` is the project's own repository
 * name and `recordFile` the manifest it records the commit in.
 */
function ticketBody({ kind, rulebookName, repo, recorded, newest, diff, commits, changedFiles }) {
  const name = plain(rulebookName, 40) || 'the shared';
  const lines = [
    '## Brief',
    kind === 'no-version'
      ? `This project records no version of the ${name} rulebook. Say which commit its copy matches, or that it follows none, and catch up if it is behind.`
      : `The ${name} rulebook changed since the version this project's copy matches. Bring the project up to date with what changed.`,
    '',
    '## Type',
    'UX: bring the project\'s screens in line with the shared rulebook.',
    '',
    '## The versions',
  ];
  if (kind === 'behind') lines.push(`- This project records: ${recorded} (rulebookCommit in spirality.project.json)`);
  else lines.push('- This project records: no version yet (rulebookCommit in spirality.project.json is not set)');
  lines.push(`- The newest rulebook commit: ${newest}`);
  if (kind === 'behind') lines.push(`- Comparison: ${compareUrl(repo, recorded, newest)}`);
  else lines.push(`- Repository: https://github.com/${repo}`);
  if (kind === 'behind') lines.push(`- Files that changed: ${filesLine(changedFiles)}`);
  if (kind === 'behind') {
    lines.push('', '## Values added, changed or removed', ...valueLines(diff));
    lines.push('', '## Changes to the rulebook', ...changeLines(commits));
  } else {
    lines.push('', '## What to do first',
      `- Work out which commit of the ${name} rulebook this project's screens match, and set rulebookCommit in spirality.project.json to it, or to "none" if the project does not follow the rulebook.`,
      '- If that commit is older than the newest one above, catch up with what changed since: read the comparison from it to the newest commit.');
  }
  lines.push('',
    '## Standing rules',
    '- An app with its own look meets a changed look rule and does not copy the value.',
    '- Exceptions the project has already recorded stay as they are.',
    '',
    '## Done when',
    kind === 'no-version'
      ? `- The project's rulebookCommit is set: to the commit its copy matches, or to "none" if it does not follow the rulebook. If it matches an older commit than ${newest}, the catch-up work is finished and the project's own test reads the setting.`
      : `- The project's work is finished, rulebookCommit names the new commit (${newest}), and the project's own test reads it from there.`,
    '',
    FILED_BY_LINE,
    `${COMMIT_LINE}: ${newest}`);
  return lines.join('\n');
}

/** The one comment added to an open catch-up ticket when the rulebook changed again. */
function updateComment({ repo, covered, newest, diff, commits, noVersion = false }) {
  const lines = [
    `The rulebook changed again. The newest commit is now ${short(newest)}; this ticket covered ${short(covered)}.`,
    `Comparison: ${compareUrl(repo, covered, newest)}`,
    '',
    'Values added, changed or removed since then:',
    ...valueLines(diff),
    '',
    'Changes to the rulebook since then:',
    ...changeLines(commits),
    '',
    noVersion
      ? `Done now means rulebookCommit is set to the commit the project's copy matches, or to "none" if it does not follow the rulebook; if that is older than ${newest}, the catch-up work is finished too.`
      : `Done now means rulebookCommit names ${newest}.`,
    `${COMMIT_LINE}: ${newest}`,
  ];
  return lines.join('\n');
}

module.exports = {
  TAG, COMMIT_RE, COMMIT_LINE, isDue, plain, subject, compareUrl, parseTokens, diffTokens, noTokenChange,
  changedNamed, coveredCommit, allCoveredCommits, FILED_BY_LINE, isDone, isDecided, plan, ticketName, ticketBody, updateComment, valueLines, changeLines, numberOf,
};
