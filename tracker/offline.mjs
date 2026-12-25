/**
 * Which projects' lanes are paused because every Claude account is out of
 * quota (SP-717): the answer's `offline` list on GET /pipeline, which the page
 * draws as a red Pipeline Offline strip.
 *
 * The runner writes a project's stand-down file (`<logDir>/<lane>-standdown`,
 * scripts/loop_policy.mjs) when every stored account is out, with `until`; the
 * project's account record (`<logDir>/<lane>-claude-accounts`) says which
 * accounts are out and when each resets. A project is offline while the
 * stand-down's `until` is still to come. One account out while the lanes
 * carry on with another writes no stand-down, so it is never listed here.
 * Names and times only leave this module: never a line of either file's other
 * text. A file that is missing or cannot be read lists nothing.
 */
import { readFileSync } from 'node:fs';
import { standdownFile } from '../scripts/lib/laneFiles.mjs';
import { claudeAccountRecordFile, claudeAccountsOutUntil } from '../scripts/lib/claudeAccount.mjs';

const textOf = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

const isoOf = (value) => {
  const ms = Date.parse(String(value ?? ''));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/**
 * One project's offline entry, or null when it is not offline:
 * `{ project, name, stoppedAt, resumesAt, accounts: [{ account, resetsAt }], lane }`.
 * `source` is `{ slug, logDir, lane }` (a lane project, tracker/diagnostics.mjs laneProjectsOf).
 */
export function offlineEntryOf(source, name, { now = Date.now(), read = textOf } = {}) {
  let standdown;
  let accounts = [];
  try {
    const config = { logDir: source.logDir, projectSlug: source.slug, laneName: source.lane };
    const text = read(standdownFile(config));
    if (text == null) return null;
    standdown = JSON.parse(text);
    accounts = claudeAccountsOutUntil(read(claudeAccountRecordFile(config)), now);
  } catch {
    return null;
  }
  const until = Date.parse(String(standdown?.until ?? ''));
  if (!Number.isFinite(until) || until <= now) return null;
  const setBy = typeof standdown.setBy === 'string' ? standdown.setBy.split('/').pop() : '';
  return {
    project: source.slug,
    name: name ?? source.slug,
    stoppedAt: isoOf(standdown.writtenAt),
    resumesAt: new Date(until).toISOString(),
    accounts: accounts.map((a) => ({ account: a.account, resetsAt: new Date(a.untilMs).toISOString() })),
    lane: /^[A-Za-z0-9_-]{1,40}$/.test(setBy) ? setBy : null,
  };
}

/**
 * The `offline` list: every lane project in `sources` (`{ projects }`, or null
 * for none) that `visible` (a Map of slug to name) lets the caller see and
 * that is offline now. Soonest resume first.
 */
export function offlineOf(sources, visible, opts = {}) {
  const out = [];
  for (const source of sources?.projects ?? []) {
    if (!visible.has(source.slug)) continue;
    const entry = offlineEntryOf(source, visible.get(source.slug), opts);
    if (entry) out.push(entry);
  }
  return out.sort((a, b) => Date.parse(a.resumesAt) - Date.parse(b.resumesAt));
}
