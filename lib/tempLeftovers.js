'use strict';

/**
 * WHICH ENTRIES IN THE TEMPORARY FOLDER ARE THE LOOPS' OWN LEFTOVERS? (SP-664)
 *
 * The Mini's per-user temporary folder held 266,841 entries on 2026-12-21,
 * about 3 GB, nearly all of them folders that tests (and a few scripts) made
 * and never removed. Other programs share that folder, so nothing may clear
 * it wholesale. This module decides, for one entry, whether the daily sweep
 * (scripts/temp_leftovers.mjs) may remove it. It runs nothing and reads
 * nothing: the sweep reads the facts and calls decide().
 *
 * AN ENTRY MAY GO ONLY WHEN ALL OF THESE HOLD, in this order (the first that
 * fails is the reason it is kept):
 *   1. its name is a listed start followed by exactly six letters or digits,
 *      the random ending mkdtemp and mktemp give (a bare listed word, or a
 *      name that only begins with one, is not ours);
 *   2. it sits directly in the temporary folder (the sweep lists that folder
 *      only, never below it);
 *   3. it belongs to this user;
 *   4. it is not a link;
 *   5. nothing in it changed for 24 hours;
 *   6. no running program is using it;
 *   7. everything above could be read. Anything unreadable is kept.
 *
 * THE LISTS. SPIRALITY_PREFIXES is every name start Spirality's own code makes
 * (lib/tempLeftovers.test.js reads the source and fails when a
 * mkdtemp call uses one that is not here, so a new one cannot be forgotten).
 * Other projects' starts come from `tempLeftoverPrefixes` in their manifest
 * (docs/PROJECT_MANIFEST.md); no project's own name is written in this file.
 * A `*` in a start stands for a name in the middle (`onboard-*-`).
 *
 * THE TICKET RULE (SP-809). The machine-wide `/private/tmp` (`/tmp`) is also
 * littered by build and review passes, whose scratch names begin with a ticket
 * id (`sp775r2`, `UB-44-preview`, `sc1179-srv5.log`). That folder gets its own
 * rule: a name starting with a known project's `trackerPrefix` (any letter
 * case), an optional hyphen, then digits. Everything in the list above still
 * applies (this user's, not a link, 24 hours quiet, nothing running uses it,
 * unreadable is kept), and two more keeps: a git worktree, and anything a
 * running container mounts. A name that does not match is never touched.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const ENDING = '[A-Za-z0-9]{6}';

// Every name start Spirality's own code gives a temporary folder or file.
const SPIRALITY_PREFIXES = Object.freeze([
  'account-usage-',
  'acct-rec-',
  'agents-',
  'ai-accounts-',
  'ai-routes-',
  'answers-',
  'api-tracker-',
  'appchecks-',
  'appchecks-run-',
  'appchecks-throw-',
  'audit-alarm-',
  'audit-ask-',
  'audit-cards.',
  'audit-describe-',
  'audit-home-',
  'audit-launch-',
  'audit-logs-',
  'audit-picks.',
  'audit-release-',
  'audit-report-',
  'audit-run-test-',
  'audit-run.',
  'audit-test-',
  'auto-merge-ledger-',
  'back-to-main-',
  'bare-project-',
  'bug-demo-',
  'bug-demo-old-',
  'bus-project-',
  'ci-',
  'claude-account-',
  'claude-trust-',
  'clickup-door-',
  'clickup-snapshot-',
  'clickup-snapshot-backup-',
  'code-size-',
  'commands-copy-',
  'commands-list-',
  'context-docs-door-',
  'context-docs-short-',
  'dependabot-tickets.',
  'docs-folder-',
  'doctor-',
  'dry-onboard-lanes.',
  'dry-project.',
  'every-board-',
  'file-hold-door-',
  'film-keep-',
  'film-lock-',
  'film-test-',
  'films-',
  'films-server-',
  'gh-auth-',
  'gh-run-',
  'health-',
  'health-door-',
  'heartbeat-',
  'heartbeat-clear-',
  'heartbeat-tail-',
  'heartbeat-trim-',
  'installer-home-',
  'installer-project-',
  'lane-doppler-scope.',
  'lane-governance-',
  'lane-heartbeat-',
  'lane-name-',
  'lane-scope-',
  'lane-settings-',
  'lane-usage-',
  'launch-sql-',
  'launchd-domain-',
  'launchd-reload-',
  'leftover-',
  'look-oldname-',
  'loop-policy-',
  'loop-timeout-',
  'main-moved-',
  'memrec-',
  'merge-window-',
  'model-family-',
  'model-wait.',
  'move-door-',
  'move-operator-',
  'named-project-',
  'next-suggest-',
  'next-suggest-store-',
  'next-suggest-sweep-',
  'off-mini-',
  'off-mini-cli-',
  'off-mini-test-',
  'old-runner-',
  'onboard-*-',
  'onboard-copy-',
  'onboard-lanes-',
  'onboard-retire-',
  'onboard-settings-test-',
  'onboard-wizard-test-',
  'ophandoff-',
  'ophandoff-active-',
  'ophandoff-bin-',
  'ophandoff-name-',
  'ophandoff-nogit-',
  'ophandoff-repo-',
  'ophandoff-tr-',
  'ophandoff-wt-',
  'outcomes-',
  'own-lanes-',
  'paid-api-',
  'paid-full-',
  'paid-classify-',
  'paid-runner-',
  'pass-timeout-',
  'pass-timeout-cmd-',
  'passclaim-',
  'pause-check-',
  'pick-same-',
  'pipe-lane-',
  'pipeline-',
  'plist-drift-',
  'plist-drift.',
  'policy-beat-',
  'policy-cli-',
  'pr-files-',
  'pr-files-door-',
  'progress-report-',
  'projcfg-',
  'projcfg-none-',
  'project-lanes-',
  'project-lanes-door-',
  'project-pause-',
  'psql-report-',
  'quiet-',
  'reconcile-',
  'relay-app-checks-',
  'relay-audit-cards-',
  'relay-audit-picks-',
  'relay-dependabot-',
  'relay-heartbeat-',
  'relay-plist-drift-',
  'relay-pr-files-',
  'relay-psql-',
  'relay-rulebook-',
  'relay-temp-leftovers-',
  'relay-temp-leftovers.',
  'relay-tick-',
  'relay-tick-logs-',
  'relay-watchdogs-',
  'relay-worktree-cleanup-',
  'relay-worktree-cleanup-out.',
  'relay-worktree-cleanup-post.',
  'relay-worktree-cleanup.',
  'release-',
  'release-checkout-',
  'restart-now-',
  'rollover-',
  'rulebook-tickets.',
  'run-audit-test-',
  'runner-names-',
  'runner-names-logs-',
  'runner-wake-',
  'runner-wake-logs-',
  'runtests-parent-',
  'sc-catchup-',
  'sc-catchup-test-',
  'scope-',
  'scope-lanes-',
  'scratch-git-',
  'scratch-git-decoy-',
  'setup-token-',
  'signin-warning.',
  'signins-',
  'signins-cli-',
  'sp108-',
  'sp268-',
  'sp268-lane-',
  'sp268-relay-',
  'sp302-',
  'sp407-',
  'sp407-runner-',
  'sp407-runner-logs-',
  'sp453-backup-',
  'sp456-',
  'sp456-race-',
  'sp463-checkout-',
  'sp470-',
  'sp485-trim-',
  'sp490-',
  'sp504-',
  'sp510-',
  'sp591-',
  'sp654-',
  'spirality-suggest-',
  'spirality-tests-',
  'sql-text-',
  'stale-git-lock-',
  'stale-git-lock-ps-',
  'stale-watchdogs-',
  'store-map-',
  'store-old-runs-',
  'stub-claude-',
  'stub-local-',
  'substrate-config-',
  'substrate-named-',
  'suggest-confinement-',
  'switch-check-',
  'switch-check-bad-',
  'switch-check-guest-',
  'system-tracker-',
  'temp-leftovers-test-',
  'throughput-stamps-',
  'ticket-class-door-',
  'ticket-rename-door-',
  'title-examples-door-',
  'token-fallback-',
  'token-fallback.',
  'token-line-',
  'token-store-',
  'top-five-',
  'tracker-account-',
  'tracker-admin-',
  'tracker-admin-delegate-',
  'tracker-all-days-',
  'tracker-backup-',
  'tracker-claude-',
  'tracker-conflicts-',
  'tracker-delegate-',
  'tracker-demo-',
  'tracker-demo-all-',
  'tracker-demo-custom-',
  'tracker-demo-kpi-lists-',
  'tracker-demo-reports-',
  'tracker-demo-sp305-',
  'tracker-demo-types-',
  'tracker-files-',
  'tracker-funnel-',
  'tracker-funnel-db-',
  'tracker-import-',
  'tracker-import-dry-',
  'tracker-loads-',
  'tracker-nogit-',
  'tracker-notify-',
  'tracker-notify-late-',
  'tracker-oldid-',
  'tracker-pipeline-paused-',
  'tracker-prstate-',
  'tracker-reports-',
  'tracker-restart-',
  'tracker-running-',
  'tracker-search-',
  'tracker-server-',
  'tracker-setup-page-',
  'tracker-store-',
  'tracker-wake-',
  'tracker-web-',
  'tracker-web-release-',
  'usage-door-',
  'usage-limit-',
  'usage-probe-',
  'usage-record-',
  'usage-stub-',
  'wake-lane-',
  'weekly-digest-',
  'wizard-relays-',
  'work-check-',
  'worktree-facts-',
]);

// What a manifest entry may look like: a letter first, then letters, digits,
// dots and dashes, three characters at least. A very common word (`model`,
// `door`) is allowed, because the six-character ending is always required.
const MANIFEST_ENTRY = /^[A-Za-z][A-Za-z0-9._-]{2,}$/;

/** Why a manifest's tempLeftoverPrefixes cannot be used, or null when it can. */
function manifestPrefixesProblem(list) {
  if (!Array.isArray(list)) return 'must be a list of name starts';
  for (const entry of list) {
    if (typeof entry !== 'string' || !MANIFEST_ENTRY.test(entry)) {
      return `entry ${JSON.stringify(entry)} must be a name start: a letter, then letters, digits, dots or dashes, 3 characters at least (the six-character ending is added by the sweep)`;
    }
  }
  return null;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The pattern for one listed start: the start, then six letters or digits, nothing more. */
const PATTERNS = new Map();
function startPattern(start) {
  let re = PATTERNS.get(start);
  if (!re) {
    const body = start.split('*').map(escapeRe).join('[A-Za-z0-9._-]+');
    re = new RegExp(`^${body}${ENDING}$`);
    PATTERNS.set(start, re);
  }
  return re;
}

/** The listed start a name carries, or null. The longest start wins, so each entry is counted once. */
function matchStart(name, starts) {
  let best = null;
  for (const start of starts) {
    if (start.length > (best ? best.length : 0) && startPattern(start).test(name)) best = start;
  }
  return best;
}

const TICKET_PREFIX = /^[A-Za-z][A-Za-z0-9]*$/;

/** The tracker prefixes usable by the ticket rule, longest first, as given (letters and digits, a letter first). */
function ticketPrefixes(list) {
  return [...new Set(list.filter((p) => typeof p === 'string' && TICKET_PREFIX.test(p)))].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/**
 * The tracker prefix (upper case) a name starts with under the ticket rule:
 * the prefix in any letter case, an optional hyphen, then a digit. Null when
 * the name is not a ticket's. `claude-502` and `cc-socks` never match.
 */
function matchTicket(name, prefixes) {
  for (const p of ticketPrefixes(prefixes)) {
    const rest = name.length > p.length && name.slice(0, p.length).toLowerCase() === p.toLowerCase() ? name.slice(p.length) : null;
    if (rest !== null && /^-?[0-9]/.test(rest)) return p.toUpperCase();
  }
  return null;
}

/**
 * decide(facts, { starts, now }) -> { action: 'remove' | 'keep' | 'ignore', start, reason }
 *
 * facts: { name, isLink, uid, newestMs, inUse }, with null for anything that
 * could not be read. 'ignore' is a name that is not ours at all: it is never
 * counted as kept, and never named in the log.
 */
function decide(facts, { starts, now, uid, ticketPrefixes: tickets = null }) {
  const start = tickets ? matchTicket(facts.name, tickets) : matchStart(facts.name, starts);
  if (!start) return { action: 'ignore', start: null, reason: 'not a listed name' };
  const keep = (reason) => ({ action: 'keep', start, reason });
  if (facts.isLink === null || facts.uid === null || facts.newestMs === null || facts.inUse === null) {
    return keep('could not be read');
  }
  // The ticket rule's two extra facts; undefined means the rule does not ask.
  if (tickets && (facts.isWorktree == null || facts.mounted == null)) return keep('could not be read');
  if (facts.uid !== uid) return keep('belongs to another user');
  if (facts.isLink) return keep('is a link');
  if (now - facts.newestMs < DAY_MS) return keep('changed in the last 24 hours');
  if (facts.inUse) return keep('is in use by a running program');
  if (tickets && facts.isWorktree) return keep('is a git worktree');
  if (tickets && facts.mounted) return keep('is mounted by a container');
  return { action: 'remove', start, reason: 'a leftover over a day old' };
}

module.exports = {
  DAY_MS,
  ENDING,
  SPIRALITY_PREFIXES,
  manifestPrefixesProblem,
  startPattern,
  matchStart,
  ticketPrefixes,
  matchTicket,
  decide,
};
