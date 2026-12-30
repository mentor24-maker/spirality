#!/usr/bin/env node
/**
 * clickup.mjs — Spirality's one door into ClickUp: read the Loop Queue,
 * claim a ticket, move statuses, hand work to Dane and record the PR and
 * review trails. It talks to ClickUp's own REST API, never the claude.ai
 * connector (whose shared budget starves under loop traffic).
 *
 * A seed-sized copy of StarCaster's scripts/clickup_direct.mjs: the same
 * commands, the same guards, the same ids, with the StarCaster-only machinery
 * (bus relay, auto-merge lanes, pacing, heartbeat) left out until Spirality
 * needs it.
 *
 * Every ClickUp web address lives in scripts/tracker/clickupTracker.mjs, and
 * every address of the tracker's own API in scripts/tracker/apiTracker.mjs;
 * this file talks to the one the project config names (`tracker`, default
 * "clickup"), so the commands and their guards do not know which one it is.
 *
 * The token comes from the environment, never printed and never logged.
 * package.json wraps this in `doppler run` for the project config's
 * dopplerProject and dopplerConfig (scripts/with_doppler.mjs), so no agent or
 * human handles the value:
 *
 *   npm run clickup -- whoami
 *
 * Run `npm run clickup` bare for the command list. Data goes to stdout
 * (tab-separated where a caller would parse it); counts and diagnostics go to
 * stderr, so piping stdout is always safe.
 */

import { watchList as trackerWatchList, SERVER_ENTRY as TRACKER_ENTRY } from './lib/trackerFiles.mjs';
import { readFileSync, writeFileSync, existsSync, statSync, unlinkSync, mkdirSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { homedir, hostname } from 'node:os';
import { join as joinPath, basename, extname, resolve as resolvePath, dirname } from 'node:path';
import { laneFile } from './lib/laneFiles.mjs';
import {
  DISPLAY, STAGE_ORDER, CLAIMABLE_BY_BUILD, OPERATOR_STATUSES, BUILDING, NEEDS_YOUR_INPUT, QUEUED, LIVE, PRIORITY_VALUE,
  isClaimableByBuild, isOperatorStatus, isReadyToLaunch, claimOrder, compareWithinStatus, statusOf, TERMINAL_STATUSES,
} from './lib/loopStatuses.mjs';
import {
  prOpenedComment, verdictComment, prTrailLanded, bodyNamesTicket,
  readyToLaunchGate, nextRound, wouldEscalate, roundSummaryLines, sendBackRounds, operatorSpokeLast,
  findPullRequest, newestFirst, ESCALATE_AT_ROUND,
} from './lib/loopTrail.mjs';
import { mergeChoiceStandsOnPass } from '../lib/loopTrail.js';
import { checkProductionSql } from '../lib/productionSql.mjs';
import { buildCard, readMergeChoice, cardSurvived, findBlockquoteLines, findBranchLinks, branchLinkRefusal, sqlFilesWithoutBlock, sqlHandoffRefusal, databaseFiles, sqlBlockFor, sqlHeaderSentence, sqlFilesMissingFromNeeded, launchSqlRefusal, urlPath, CONTEXT_MIN_WORDS, CONTEXT_MAX_WORDS } from './lib/operatorCard.mjs';
import { isMachineAuthored, isOperatorAuthored, stripMachineMarker } from './lib/machineComment.mjs';
import { isGivenUp } from './lib/givenUp.mjs';
import { parseHumanHours, findHumanHours } from '../lib/humanHours.js';
import { createClickupTracker } from './tracker/clickupTracker.mjs';
import { createApiTracker, trackerTokenEnv } from './tracker/apiTracker.mjs';
import { projectSeats } from './lib/expectedSecrets.mjs';
import { compareRepo, projectEditUrl } from './lib/repoCheck.mjs';
import { filedTrackerUrl, machineSenderTag } from '../lib/substrateConfig.js';
// The auto-merge lanes (SP-202): the pass, and the ledger's file IO.
import { runLanePass, isMergeDigestAlarm } from '../lib/relayAutoMerge.js';
import { readLedgerFile, saveLedgerIfReadable } from '../lib/autoMergeLedgerFile.js';
import { classifyCommitRuns, newestFinishedBuild } from '../lib/autoMergeLane.js';
import { readLeaseFile, saveLeaseIfReadable } from '../lib/mergeWindowLeaseFile.js';
import { windowDecision } from '../lib/mergeWindowLease.js';

import { loadProjectConfig, namedProjectFolder, ProjectConfigError, ownLanesDecision } from '../lib/projectConfig.mjs';
import { alarmBusOf } from '../lib/alarmBus.mjs';
// Spirality's releases (SP-265): what one is, and reading the tags.
import { isReleaseName, OWN_PROJECT_RELEASE, readReleaseTags, releaseRemote } from '../lib/releases.mjs';
// A project moves to the newest release by itself after a quiet period (SP-277).
import { followReleases, QUIET_DAYS_KEY } from '../lib/releaseFollow.mjs';
// The merge lane's decisions (task 86bchpkxz). `mergeDecision` says whether
// Dane's word authorizes a merge, `githubGate` whether GitHub allows it; the
// notices pair the words he reads with the marker the next pass reads. All
// from the package, so every project's relay decides the same way.
import {
  mergeDecision, githubGate, isMergeChoiceAnswer, rerunDecision, rerunNote, rerunStartedNote, rerunUnstartedReason, isMergeCommand, MERGE_MARKER, parseMergeMarker,
  byDateNewestFirst, isLoopVerdict, isReviewPassed, reviewedCommitOf, findPullRequest as findLoopPullRequest,
  refusalNotice, refusalBusLine, conflictHandOffNotice, mergedNotice, alreadyMergedPlan, unaskedMergePlan, mergeRecordedOnTicket, filesMadeLines, REFUSAL_CODES,
} from '../lib/mergeOnComment.js';
import {
  PR_VIEW_FIELDS, markerBookkeeping, recordBookkeeping, emptyBooks, mergeDestination, relayLine,
  handbackAnswer, earlierAnswerIds, handbackPlan, closePlan, questionCardMove, newestQuestionCard, conflictFilingPlan, CATCH_UP_WORKED_STATUSES,
  mergeWithPreMergeStep, databaseUncheckedLines, databaseHold, relayTimeLeft, commandLine, mergedBusLine, conflictBusLine, busAnnouncer, stalledHandOffPlan, remindStalledHandOff,
} from '../lib/relayLane.js';
import cardCheck from '../lib/cardCheck.js';
import { runSecretCheck } from './lib/cardCheckDoppler.mjs';
import { runProjectCheck } from './lib/cardCheckProject.mjs';
import {
  conflictTicketName, conflictTicketBody, conflictTicketFiledComment, findConflictTicket, unstuckPullRequest, aheadConflictVerdict,
  stalledSummaryHeadline, catchUpClosePlan, fixupLiveNote, catchUpTicketFields,
} from '../lib/conflictWork.js';
import { touchesTracker, trackerRunsMerge, gateTrail, holdNote as liveHoldNote, liveNote, alarmNote, alarmDue } from '../lib/liveGate.js';
import {
  handbackDoneText, handbackFailureText, repliesShowHandbackDone, repliesShowHandbackFailure, HANDBACK_FAILURE_MARKER,
  noMergeOfferedText, repliesShowNoMergeOffered, cannotActText, repliesShowCannotAct,
  isCloseCommand, closeRefusedText, latestCloseRefusal,
} from '../lib/busRelayPlan.js';
// The bus, in the tracker (SP-24): StarCaster's alarm channel.
import trackerBus from '../lib/trackerBus.js';
import { FALLBACK_TASK_NAME } from '../lib/busFallback.js';
// Tickets as data for scheduled checks (SP-205).
import ticketsJson from '../lib/ticketsJson.js';
import { CLASS_FIELDS, classValue, LOOP_FILING_CLASS } from '../lib/ticketClass.js';
// Stage counts for StarCaster's weekly report (SP-206).
import stageCounts from '../lib/stageCounts.js';
// A ticket's `Waits on:` line (task 86bctfun6): the claim leaves it alone
// until every ticket it names is closed.
import {
  waitsOn, waitsOnText, holdReasons, readWaitsOn, loopNodes, findWaitsOnLoops, loopReleases, loopLine, loopClosedBy,
} from '../lib/waitsOn.js';
import { isNoticeboard } from '../lib/loopNoticeboards.js';
import waitingOnOperator from '../lib/waitingOnOperator.js';
import { ticketLine, findTicketId } from '../lib/clickupTicketLink.js';
// Which files each open pull request changes (SP-349).
import { parseRestFiles, sharedWith, refreshPlan, sharedLine, normalFiles } from '../lib/prFiles.js';
import { readSession, SESSION_ID, transcriptsRoot } from './lib/usageRecord.mjs';
import { claudeAccountValid } from './lib/claudeAccount.mjs';
// Holding a ticket back while open work changes the same files (SP-351).
import { fileHolds, holdApplies, holdReason, holdNote, holdNoteDue, readLikelyFiles, withLikelyFilesLine } from '../lib/fileHold.js';
// Telling in-flight tickets that main moved under them (task 86bctjffu).
import {
  checkBranch, branchContains, tellTickets, latestMainMoved,
} from '../lib/mainMoved.js';
import { parseRepoFromRemoteUrl } from '../lib/branchCatchUp.js';
// Keeping Ready to launch pull requests current after a merge (SP-294).
import { catchUpReadyTickets } from '../lib/readyCatchUp.js';
// A ticket left in Building by a build pass that died (SP-101).
import passClaim from '../lib/passClaim.js';
import passTimeout from '../lib/passTimeout.js';
import { readHealthReport, reportIsStale } from '../lib/healthReport.mjs';
import { settingsPauseVerdict } from '../lib/pipelinePause.js';
import paidApiSpend from '../lib/paidApiSpend.js';
import { capInForce, wipCheckVerdict, unknownVerdict } from '../lib/wipCheck.js';
import {
  BUILD_SKILL, buildLockPath, lockState, writesMarker, seatGate, handbackDestination, leftoverWorktrees, markerBlocksClaim, handbackNote,
} from '../lib/passHandback.js';
import { runGh, ghFailure } from './lib/ghRun.mjs';
import { parseWorktreeList, passWorktrees, prForBranch, worktreeFlag, worktreeLine, countLine, folderName, removalPlan, removalLine, failedLine, removalCountLine } from '../lib/staleWorktrees.js';
import { readFiles, offList, baseUnderCleanMerges, missingFromGitHub, readPrograms, programBlocking, splitToolFiles, setAside, folderKb, newestEditMs, slimFolders, onSlimList, folderWrittenMs } from '../lib/worktreeFacts.mjs';
import { slimPlan, runSlim, slimCountLine } from '../lib/slimWorktrees.js';

// ── The ids, written down once ───────────────────────────────────────────────
// They live in spirality.project.json at the repository root (see
// lib/projectConfig.mjs). Each is still overridable from the environment
// (CLICKUP_LOOP_QUEUE_LIST, CLICKUP_OPERATOR_ID, ...), so a moved list or a
// renamed seat is a one-line change in Doppler, not a code change.
//
// THE PROJECT IT ACTS FOR (SP-270). With SPIRALITY_PROJECT set to a project's
// checkout folder, this door, run from Spirality's folder, reads that
// project's spirality.project.json (its tracker, prefix, queue, seats) and
// does its git work in that checkout, so the project needs no copy of the
// door. Unset: the manifest found from the current folder up, as always.
// When this command's time began (SP-483): the runner's own clock, when
// run_relay.sh gives it (its time limit started before npm and Doppler did),
// else this process's start.
const RELAY_STARTED_MS = /^\d+$/.test(String(process.env.RELAY_STARTED_AT_EPOCH || ''))
  ? Number(process.env.RELAY_STARTED_AT_EPOCH) * 1000
  : Date.now() - Math.round(process.uptime() * 1000);
const NAMED_PROJECT = namedProjectFolder();
let project;
try {
  project = loadProjectConfig({ project: NAMED_PROJECT });
} catch (err) {
  if (!(err instanceof ProjectConfigError)) throw err;
  console.error(`clickup: the project config is not usable — ${err.message}`);
  process.exit(1);
}
export const WORKSPACE = project.workspaceId;
export const SPACE = project.spaceId;                // the project's SPACE
export const LOOP_QUEUE_LIST = project.loopQueueListId; // the Loop Queue LIST
/** Dane's seat. Every handoff assigns this id. The token ALSO acts as this
 *  seat (`whoami` says so), which is why every comment this script posts is
 *  stamped with the machine marker — see lib/machineComment.mjs. */
export const OPERATOR_ID = Number(project.operatorUserId);
/** The workspace's service account. NEVER assign it. */
export const MACHINE_ID = Number(project.machineUserId);

// ── The tracker ──────────────────────────────────────────────────────────────
// The project config names it (lib/projectConfig.mjs refuses any other value
// before we get here); this table is the door's half of that agreement.
// `tokenEnv` names the environment variable that holds the token: Doppler
// supplies it, and the door never prints it. Each loop's runner names its
// own tracker token (trackerTokenEnv), so the tracker knows which loop wrote.
const TRACKERS = {
  clickup: {
    tokenEnv: () => 'CLICKUP_API_TOKEN',
    make: (token) => createClickupTracker({
      token,
      apiBase: process.env.CLICKUP_API_BASE,
      timeoutMs: process.env.CLICKUP_HTTP_TIMEOUT_MS,
    }),
  },
  api: {
    tokenEnv: () => trackerTokenEnv(process.env, projectSeats(project)),
    make: (token) => createApiTracker({
      token,
      baseUrl: project.trackerApiUrl,
      project: project.projectSlug,
      listId: LOOP_QUEUE_LIST,
      timeoutMs: process.env.TRACKER_HTTP_TIMEOUT_MS,
      // SP-885: 20 seconds, once per command, of retrying a refused connection; 0 never retries.
      refusedWaitMs: process.env.TRACKER_REFUSED_WAIT_MS === undefined || process.env.TRACKER_REFUSED_WAIT_MS === '' ? 20000 : Number(process.env.TRACKER_REFUSED_WAIT_MS),
    }),
  },
};
if (!Object.hasOwn(TRACKERS, project.tracker)) {
  console.error(`clickup: the project config is not usable — "tracker" is ${JSON.stringify(project.tracker)}, and this door knows only: ${Object.keys(TRACKERS).join(', ')}`);
  process.exit(1);
}
let TOKEN_ENV;
try {
  TOKEN_ENV = TRACKERS[project.tracker].tokenEnv();
} catch (err) {
  console.error(`clickup: ${err.message}`);
  process.exit(1);
}
const TOKEN = process.env[TOKEN_ENV];
const tracker = TRACKERS[project.tracker].make(TOKEN);

const PRIORITY = PRIORITY_VALUE;

// ── Argument helpers ─────────────────────────────────────────────────────────
function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}
function flag(name) { return process.argv.includes(`--${name}`); }
function readBody(spec) { return spec === '-' ? readFileSync(0, 'utf8') : readFileSync(spec, 'utf8'); }

// ── Failures ─────────────────────────────────────────────────────────────────
function reportLimits() { tracker.reportLimits(); }

function die(label, { res, json, text }) {
  console.error(`\n${label} FAILED — HTTP ${res.status}`);
  console.error(json?.err || json?.error || String(text || '').slice(0, 500));
  if (res.status === 401) {
    if (/team not authorized/i.test(String(json?.err || json?.error || text))) {
      console.error('\n"Team not authorized" usually means the ID is the wrong KIND of thing — a space id where a');
      console.error(`list id belongs (the SPACE is ${SPACE}; the Loop Queue LIST is ${LOOP_QUEUE_LIST}).`);
      console.error('Run `npm run clickup -- lists` to resolve list ids by name before blaming the token.');
    } else if (project.tracker === 'api') {
      console.error(`\n401 means the tracker refused ${TOKEN_ENV}: it is wrong, or not this loop's — not that the tracker is down.`);
      console.error(`The token lives in Doppler (${project.dopplerProject}/${project.dopplerConfig}, ${TOKEN_ENV}).`);
      console.error('Run through `npm run clickup -- ...` so Doppler supplies it.');
    } else {
      console.error('\n401 means the token is wrong or expired — not that ClickUp is down.');
      console.error(`The token lives in Doppler (${project.dopplerProject}/${project.dopplerConfig}, ${TOKEN_ENV}).`);
      console.error('Run through `npm run clickup -- ...` so Doppler supplies it.');
    }
  }
  if (res.status === 429) console.error('\n429 is ClickUp throttling; wait 60s and run the same command again.');
  if (res.status === 0) console.error('\nHTTP 0: the request never left this machine or never arrived. Check the network and run it again.');
  process.exit(1);
}

function usage(code = 2) {
  console.error(`
npm run clickup -- <command> [flags]      (Loop Queue: list ${LOOP_QUEUE_LIST}, space ${SPACE})

  whoami                                          prove the token works and say who it acts as
  repo-check                                      does the tracker project's GitHub repository agree with githubRepo? (exit 1 if not)
  lists [--space <id>]                            resolve list ids by name (default: the project's space)
  queue [--list <id>] [--claimable [--note-holds] | --status S [--unbuilt] [--not-given-up]]  the tickets, one per line: id, status, priority, created, name.
                                                  --not-given-up leaves out a ticket loop-intake's newest note gave up on, unless
                                                  Dane wrote after it (the intake work check's rule, SP-724)
                                                  --claimable leaves out a Queued ticket that shares a file with an open pull
                                                  request or a ticket in Building (SP-351); --note-holds tells it why, once
  pass-reconcile                                  FIRST in every build pass: the ticket the last runner pass claimed and left
                                                  in Building goes back (Rework if it has a PR, else Queued), with a note.
                                                  Exit 0 nothing to do / 3 handed one back / 1 a write failed / 2 could not tell
  pass-timeout --pass <skill> --limit <seconds> --snapshot <file>
                                                  the build runner, after the time limit stopped a pass: the ticket its claim
                                                  marker names (still in Building) gets a note on what was running; the second
                                                  stop since its last PR goes to the operator with a card. Exit 0 done or held
                                                  nothing / 1 a step failed (named) / 2 bad flags
  get --task <id>                                 header + body, with one attachments: line per file on the ticket
  attachments --task <id> --to <folder>           save every file on the ticket into the folder, each checked against its
                                                  size; exit 1 if any did not save (or the tracker keeps no files)
  context-docs [--to <folder>]                    the project's Context Documents: list them, or with --to save each into the
                                                  folder, checked against its size; exit 1 if any did not save (or the tracker
                                                  keeps none)
  title-examples                                  read-only: titles the operator changed, newest first, one per line:
                                                  - <old title> => <the title he chose>. Read before naming a ticket (SP-827)
  task-name --task <id>                           the name and nothing else (for a PR title)
  move --task <id> --to <project slug>            move a ticket, with every comment, file, tag and event, into another
                                                  tracker project under its next id; the old id keeps opening it. Read
                                                  back: exit 1 if the comment count differs, 2 if refused (nothing moved)
  comments --task <id> [--json]                   the comments, oldest first; --json prints them as the tickets --json comment
                                                  shape (author kind included), for a step that must tell his reply from a loop's
  waiting [--task <id>]                           read-only: is this ACTUALLY waiting on Dane? exit 0 no / 3 yes / 1 could not tell
  task --name "..." --body-file <f|-> [--list <id>] [--status S] [--priority p] [--tags a,b] [--id-out <file>]
       [--type t] [--started-by s] [--outcome o]  the ticket's class (SP-345), tracker only; see classify
  describe --task <id> --body-file <f|->          REPLACE the description (the left column)
  rename --task <id> --name "..."                 change the ticket's name, read back; exit 2 once a pull request is recorded,
                                                  3 if the ticket moved; a name breaking the title rule is saved with a warning
  likely-files --task <id> --files a,b,...        add the Likely files: line to a ticket that has none, read back (SP-351)
  comment --task <id> --body-file <f|->           a plain note
  claim --task <id>                               safe claim: reads the status and guards the write on it; exit 3 if it
                                                  waits on a ticket or shares a file with work in flight, 2 if it names no files
  status --task <id> --status S [--if-status S] [--assign <uid>] [--clear-assignees] [--no-auto-assign] [--no-card]
  ask --task <id> [--status "Needs your input"|"Ready to launch"] --body-file <f|-> [--no-move] [--after-his-answer]
                                                  [--ask-anyway] [--ask-again]
  fixup-live --task <id> [--if-status S]         a ticket whose work already merged (a catch-up ticket's PR, SP-288, or its own
                                                  PR, SP-406): move it to Live with a note, never ask Dane. Exit 0 moved /
                                                  4 not one (no PR, not merged, an earlier round's or a next slice): carry on /
                                                  3 moved meanwhile / 1 a read or write failed
  pr-opened --task <id> --pr <url|number> [--repo owner/name] [--if-missing] [--human-hours <N>] [--body-file <f|->]
  pr-files [--task <id>] [--files a,b,...] [--json]   which files each open pull request changes (SP-349); with --files or
                                                  --task, the open pull requests sharing any of them. Exit 0 none shared /
                                                  3 some shared / 1 could not tell
  usage-record --session <id> --action <name> [--ticket <id>] [--account <name>] [--transcripts <folder>] [--dry-run]
                                                  what one Claude session spent, per model, from its transcript, onto the API
                                                  Usage report (SP-398), read back. Exit 0 recorded (or already was) / 2 no
                                                  transcript or nothing spent / 1 a write failed
  paid-api-spend                                  read-only: may a lane spend on the paid Claude API key? One line, estimated dollars over every
                                                  project: "open <today> <month> <limit>", or "closed <seconds to midnight Mountain> <today>
                                                  <month> <limit>" at or over the Settings page's Daily API Limit ($). Exit 0 answered /
                                                  1 could not tell, and neither word is printed (SP-890)
  pr-files-refresh [--dry-run]                    the relay's step: re-read each open pull request's files when its branch
                                                  moved, forget merged or closed ones. Exit 1 if any read or write failed
  verdict --task <id> --pass --commit <sha>|--fail --if-status "In review" [--body-file <f|->] [--no-guard] [--fourth-round-anyway]
                                                  a PASS names the commit reviewed (the PR's head on GitHub now, SP-470);
                                                  the relay merges that commit and nothing pushed after it
  priority --task <id> --priority urgent|high|normal|low [--operator-asked]
  classify --task <id> [--type feature|fix|operational|documentation|ux] [--started-by operator|client|agent]
           [--outcome done|wont-do|duplicate|test]   the ticket's class (SP-345, docs/LOOP_CONTRACT.md), each read
                                                  back; "none" clears one. An ending only on a closed ticket. Tracker only.
  tag --task <id> --add <name> | --remove <name>  e.g. wont-do, deferred, an epic name
  relay [--list <id>] [--dry-run]                 the merge lane: act on Dane's merge phrase on every "Ready to launch"
                                                  ticket (re-check every gate, merge, move the ticket, write the record),
                                                  and the hand-back: his answer to the question card on a "Needs your input"
                                                  ticket moves it to Queued, Rework or Live by the contract's table.
                                                  With "autoMergeLanes" in the project config, the auto-merge lanes run too, up to
                                                  a "would merge" note: nothing merges without his word yet (SP-202).
                                                  On the tracker's home project it also moves each other project whose
                                                  release.quiet-days is above 0 to the newest release once that has run that
                                                  many days with no ALARM on this project's bus, and tells its bus (SP-277).
                                                  One line per ticket he holds. --dry-run prints what it would do, writes nothing
  tickets --json [--include-closed] [--project <slug>] [--comments] [--waits]
                                                  read-only: the tickets as JSON for a scheduled check, one object each (id,
                                                  name, status, priority, tags, type, startedBy, outcome, created, updated, statusSince; --comments adds
                                                  the top-level comments; --waits adds waitsOn, the ids its Waits on: line names). Exit 1 naming what failed, printing nothing, on any failed read
  replies --task <id> --comment <id> --json       read-only: one comment's replies as a JSON list, oldest first, in the
                                                  tickets --json comment shape (what stale-answer reads for the relay's
                                                  hand-back-done reply). Exit 1, printing nothing, on a failed read
  status-moves --json [--within-hours <N>]       read-only: the status moves of every ticket edited in the last N hours (default 24), as a
                                                  JSON list of { id, name, status, moves: [{ at, to }] }, oldest move first (SP-705: what the
                                                  claim-churn alarm counts). Exit 1, printing nothing, on any failed read
  stage-counts [--project <slug> | --list <id>] [--since YYYY-MM-DD [--until YYYY-MM-DD]]
                                                  read-only: one JSON object for the weekly report: tickets per status now
                                                  (byStatus, total) and, in the window (whole UTC days), how many shipped
                                                  (closedInWindow), were filed (startedInWindow) and entered each status
                                                  (enteredInWindow). Exit 2 on a bad date; 1, printing nothing, on any failed read
  bus-post --body-file <f|-> [--from <name>]      post an alarm or report to the bus project's "Team chat" ticket, read back; a message starting ALARM: is texted
  bus-read [--operator] [--since <time>]          the bus's comments, oldest first: time (ISO, UTC: feeds --since), ticket, operator|machine, author, first line
  project-lanes                                   send the project config's projectLanes to the tracker, so each gets its own
                                                  pause switch on the Settings page; read back, one paused.<lane>=<value> line each
  settings                                        read-only: this project's pipeline controls (the Settings page), one
                                                  name=value line each, defaults included. Exit 1 saying why when they cannot be read
  health-report --check <name> --clear            remove that check's report (a check that found it no longer applies); read back that it
                                                  is gone. Refused (2) with --state, --every or --note. Exit 0 cleared or none there / 2 refused / 1 not cleared
  health-report --check <name> --state ok|warn|alarm --every <minutes> [--note <line>]
                                                  one of this project's own checks says how it is, shown on the Reporting
                                                  page's Overall Health; read back. Unrenewed for twice --every it shows
                                                  Cannot Tell. Exit 0 saved / 2 refused / 1 not saved
  health-reports                                  read-only: this project's health reports, one tab-separated line each (project, check,
                                                  state, note, age, then STALE when unrenewed for twice its --every) and a count line.
                                                  Exit 0 read / 1 the tracker could not be read, nothing printed
  pause-check --lane <lane>                       read-only: may this lane start a pass? One line; exit 0 run, 3 paused (the Settings
                                                  page's switches, SP-237). Settings that cannot be read count as paused (exit 3)
  stale-worktrees                                 read-only: every worktree under .claude/worktrees/, one tab-separated line each
                                                  (folder, branch, pushed, uncommitted edits, pull request, ticket and its status,
                                                  then STALE, UNPUSHED, ACTIVE or UNKNOWN and why), then a count line (SP-421).
                                                  Deletes nothing, writes nothing. Exit 1 when the worktrees or pull requests could not be listed
  stale-worktrees --remove [--dry-run]            clears each clean STALE worktree (git worktree remove, never --force), deleting its
                                                  local branch only when its pull request is merged or closed and the branch holds
                                                  nothing past it. One line each: removed / would remove / kept / FAILED, then a
                                                  count line. UNPUSHED, ACTIVE, UNKNOWN, dirty ones and a no-pull-request one that is
                                                  not a -review checkout (a fresh build) are kept, and so is any made or last moved
                                                  by git under 6 hours ago (SP-444). A merged pull request's folder is also kept for a
                                                  lock, a commit missing from GitHub, an ignored file off the rebuildable list or a
                                                  running program (SP-662); the count line adds the space recovered. --dry-run changes nothing. Exit 1 on any
                                                  FAILED (SP-434)
  wip-check                                       read-only: may loop-build claim another ticket? One line, "room: N of CAP in flight"
                                                  (exit 0) or "full: N of CAP in flight (<ids>)" (exit 3), the cap from the Settings page
                                                  (SP-238). Exit 1 when it could not tell: the pass goes on without the cap
  restart-server [--dry-run]                      restarts the acting project's own server (the job its spirality.project.json names under
                                                  "server", nothing else; takes no job name) and proves it: a new process answers on the port.
                                                  Prints when it started, Mountain time (exit 0). --dry-run names the job, port and how long
                                                  it has run, restarts nothing. Exit 2 when the project names no server, 1 on any failure
                                                  (SP-628). A lane runs this itself; it never asks Dane to restart a server
  release list                                    Spirality's releases: each project and the release it runs (tab-separated), Spirality's own
                                                  as "${OWN_PROJECT_RELEASE}", then the newest release. Exit 1 saying why on a failed read
  release name --project <slug> --to release-<n>  name the release a project runs, read back. Refused (exit 2) for a release with no tag
                                                  and for Spirality's own project; exit 1 when the write did not stick
  release back --project <slug>                   roll a project back: name the release it ran before this one again, read back.
                                                  Exit 2 when there is none; 1 when the write did not stick
                                                  (cut a release with \`npm run release -- cut\`)
  main-moved --pr <merged #> [--list <id>] [--dry-run]
                                                  tell every Building / In review / Rework ticket with an open PR whether
                                                  that merge moved main under it: no-overlap, same-files, conflict or
                                                  cannot-tell (the relay runs this after each merge it makes)

Statuses (matched case-insensitively): ${STAGE_ORDER.join(' / ')}.
Two are Dane's and only \`ask\` may set them: ${OPERATOR_STATUSES.map((s) => DISPLAY[s]).join(', ')}.
`);
  process.exit(code);
}

// ── Readers ──────────────────────────────────────────────────────────────────
async function fetchAllTasks(list, { includeClosed = false, markdown = false, strict = false } = {}) {
  const tasks = [];
  for (let page = 0; page < 50; page += 1) {
    const out = await tracker.listTasksPage(list, page, { includeClosed, markdown });
    if (!out.res.ok) die('list tasks', out);
    if (!out.json || !Array.isArray(out.json.tasks)) die('list tasks (the response body was not the expected JSON)', out);
    tasks.push(...out.json.tasks);
    if (out.json.last_page !== false || out.json.tasks.length === 0) return tasks;
  }
  console.error('Stopped after 50 pages — treat this output as INCOMPLETE.');
  // A caller that prints the list as whole cannot carry on with half of it.
  if (strict) process.exit(1);
  return tasks;
}

/**
 * A ticket's class fields (SP-345): the API's name, the door's flag, and the
 * key a read ticket carries.
 */
const CLASS_FLAGS = Object.freeze([
  { field: 'type', flag: 'type', key: 'type' },
  { field: 'startedBy', flag: 'started-by', key: 'started_by' },
  { field: 'outcome', flag: 'outcome', key: 'outcome' },
]);

/**
 * The class flags given on the command line, checked: `{ wanted }`, the API
 * field -> its value (null for "none"), only the flags given. A value that
 * is not one of the field's exits 2, and so does a class flag on a tracker
 * that keeps none (ClickUp): nothing is written either way.
 */
function classFlags(doing) {
  const wanted = {};
  for (const { field, flag: name } of CLASS_FLAGS) {
    if (!process.argv.includes(`--${name}`)) continue;
    const given = arg(name);
    if (given == null) { console.error(`--${name} needs a value: ${CLASS_FIELDS[field].values.join(', ')} or none. ${doing}`); process.exit(2); }
    const read = classValue(field, given);
    if (read.problem) { console.error(`--${name}: ${read.problem} ${doing}`); process.exit(2); }
    wanted[field] = read.value;
  }
  if (Object.keys(wanted).length && project.tracker !== 'api') {
    console.error(`A ticket's type, who started it and how it ended are kept only on the tracker, not on ${project.tracker}. ${doing}`);
    process.exit(2);
  }
  return wanted;
}

/**
 * The class a ticket the door files on its own carries (SP-346,
 * lib/ticketClass.js LOOP_FILING_CLASS): Operational, started by an agent
 * session. Only the tracker keeps a class, so on ClickUp it is nothing.
 */
const ownFilingClass = () => (project.tracker === 'api' ? LOOP_FILING_CLASS : {});

/** The class fields a read ticket carries that differ from `wanted`, as "Type: asked x, got y" lines. */
function classMismatches(t, wanted) {
  return CLASS_FLAGS.filter(({ field }) => field in wanted)
    .filter(({ field, key }) => (t[key] ?? null) !== wanted[field])
    .map(({ field, key }) => `${CLASS_FIELDS[field].label}: asked "${wanted[field] ?? 'none'}", got "${t[key] ?? 'none'}"`);
}

async function readTask(task) {
  const out = await tracker.getTask(task, { markdown: true });
  if (!out.res.ok) die('read the task', out);
  return out.json;
}

/** The ticket, or null when it could not be read: for a caller that reports
 *  a failed read on one ticket and carries on with the rest. */
async function readTaskOrNull(task) {
  const out = await tracker.getTask(task);
  return out.res.ok && out.json && out.json.status ? out.json : null;
}

/** 'open', 'closed' or 'unreadable' for every ticket the given tickets'
 *  `Waits on:` lines name (lib/waitsOn.js). Ids in `openIds` are known open
 *  without a read; every other one is read, once. */
async function prerequisiteStates(tickets, openIds = []) {
  const open = new Set(openIds.map((id) => String(id).toLowerCase()));
  const states = new Map();
  for (const t of tickets) {
    for (const id of waitsOn(waitsOnText(t))) {
      if (states.has(id)) continue;
      if (open.has(id)) { states.set(id, 'open'); continue; }
      const pre = await readTaskOrNull(id);
      if (!pre) states.set(id, 'unreadable');
      else states.set(id, ['closed', 'done'].includes(pre.status?.type) || TERMINAL_STATUSES.includes(statusOf(pre)) ? 'closed' : 'open');
    }
  }
  return states;
}

/**
 * The same-file hold (lib/fileHold.js) for every ticket in `candidates`,
 * against `tasks` (the project's open tickets, markdown descriptions) and the
 * tracker's record of each open pull request's files. Answers `{ holds }`, a
 * Map from ticket id to fileHolds' answer, or `{ skipped }` with why the
 * check could not run: a tracker that keeps no files (ClickUp), or one that
 * did not answer. It fails open, as the work-in-progress cap does, and the
 * caller says so: refusing on a passing outage would stop all work.
 */
async function sharedFileHolds(candidates, tasks) {
  let out;
  try { out = await tracker.prFiles(); } catch (err) { return { skipped: `the open pull requests' files could not be read (${err?.message || err})` }; }
  if (out.unsupported) return { skipped: out.json?.err || 'this tracker keeps no pull request files' };
  if (!out.res.ok || !Array.isArray(out.json?.pullRequests)) return { skipped: `the open pull requests' files could not be read (HTTP ${out.res.status})` };
  const holds = new Map();
  for (const t of candidates) {
    holds.set(t.id, fileHolds({
      ticket: t, tickets: tasks, records: out.json.pullRequests, repo: project.githubRepo, buildingStatus: BUILDING, queuedStatus: QUEUED,
    }));
  }
  return { holds };
}

/** Every comment on the ticket, newest first, across ALL pages: ClickUp
 *  returns only the newest 25 per request (lib/commentPages.js). Half a
 *  trail that looks whole is how a reader concludes something never
 *  happened, so an incomplete read stops the command. */
async function readComments(task) {
  const { paged, bad } = await tracker.listComments(task);
  if (bad) die(bad.res.ok ? 'read comments (no comment list in the body)' : 'read comments', bad);
  if (!paged.complete) {
    console.error(`\nread comments FAILED — stopped after ${paged.comments.length} comment(s) without reaching the oldest; the trail is INCOMPLETE`);
    process.exit(1);
  }
  return paged.comments;
}

/**
 * The commit the catch-up ticket for PR `prNumber` reviewed, if one is on
 * file on this ticket (`CONFLICT TICKET FILED:`) and its newest loop verdict
 * is a PASS naming one (SP-470). That ticket's review covered the branch
 * after a conflict was resolved on it, so the relay counts it beside the
 * ticket's own PASS. [] when there is none or it cannot be read: the merge is
 * then judged on the ticket's own PASS alone, which only ever refuses more.
 */
async function catchUpReviewedCommits(comments, prNumber) {
  const filed = findConflictTicket(comments, prNumber);
  if (!filed || !filed.id) return [];
  const read = await readCommentsOrProblem(filed.id);
  if (!read.comments) return [];
  const verdict = byDateNewestFirst(read.comments).find(isLoopVerdict);
  const sha = verdict && isReviewPassed(verdict.comment_text) ? reviewedCommitOf(verdict.comment_text) : '';
  return sha ? [sha] : [];
}

/** readComments for a caller that must carry on: { comments } or { problem }, never an exit. */
async function readCommentsOrProblem(task) {
  try {
    const { paged, bad } = await tracker.listComments(task);
    if (bad) return { problem: bad.res.ok ? 'no comment list in the body' : `HTTP ${bad.res.status}` };
    if (!paged.complete) return { problem: `stopped after ${paged.comments.length} comment(s) without reaching the oldest` };
    return { comments: paged.comments };
  } catch (err) {
    return { problem: String(err?.message || err) };
  }
}

/**
 * The ticket's attachments: { files } or { problem, unsupported }, never an
 * exit. `unsupported` means this tracker keeps no files at all (ClickUp).
 */
async function readAttachments(task) {
  const out = await tracker.listAttachments(task);
  if (out.unsupported) return { unsupported: true, problem: out.json?.err || 'this tracker keeps no attachments' };
  if (!out.res.ok) return { problem: `HTTP ${out.res.status}: ${out.json?.err || String(out.text || '').slice(0, 300)}`, out };
  return { files: out.json.attachments };
}

/** One attachment as `get` lists it. */
function attachmentLine(a) {
  return `${a.name} (${a.size} bytes, attachment ${a.id})`;
}

/**
 * A name to save `name` under in `folder` that nothing else there has, nor
 * any name in `taken`: the name itself, then `stem-2.ext`, `stem-3.ext`, ...
 * Only the file name's last part is used, so a name can never leave the folder.
 */
function freeFileName(folder, name, taken, fallback = 'attachment') {
  let base = basename(String(name).replace(/\\/g, '/'));
  if (!base || base === '.' || base === '..') base = fallback;
  const ext = extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  for (let n = 1; ; n += 1) {
    const candidate = n === 1 ? base : `${stem}-${n}${ext}`;
    if (!taken.has(candidate) && !existsSync(joinPath(folder, candidate))) return candidate;
  }
}

function assigneeNames(t) {
  return (t.assignees || []).map((a) => `${a.username} (${a.id})`).join(', ') || '(nobody)';
}

function clock(ms) {
  return new Date(Number(ms)).toLocaleString('en-US', { timeZone: 'America/Denver', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// Every gh call reads up to 64 MB and names a bigger answer as too big (SP-449).
function gh(args) {
  return runGh(args);
}

/**
 * Which files pull request `number` in `repo` changes, read from GitHub
 * (SP-349): `{ ok: true, files, head, state }`, or `{ ok: false, why }`.
 * The pull request's own head commit and changed-file count are read first,
 * then every page of its files; a count that does not match (the branch
 * moved between the two reads, or GitHub cut the list short) is a failed
 * read, never a short list. A failed read is never "no files".
 */
function readPrFilesFromGitHub(repo, number) {
  const first = (text) => String(text || '').trim().split('\n')[0] || 'gh failed';
  const view = gh(['pr', 'view', String(number), '--repo', repo, '--json', 'headRefOid,changedFiles,state']);
  if (!view.ok) return { ok: false, why: `GitHub did not answer for PR #${number}: ${first(view.stderr)}` };
  let pr;
  try { pr = JSON.parse(view.stdout); } catch { return { ok: false, why: `GitHub answered PR #${number} with something that is not JSON` }; }
  if (!Number.isInteger(pr?.changedFiles) || typeof pr?.headRefOid !== 'string') return { ok: false, why: `GitHub's answer for PR #${number} has no changed-file count or head commit` };
  const list = gh(['api', '--paginate', `repos/${repo}/pulls/${number}/files`, '--jq', '.[] | [.filename, (.previous_filename // "")] | @tsv']);
  if (!list.ok) return { ok: false, why: `GitHub did not list PR #${number}'s files: ${first(list.stderr)}` };
  const { files, count } = parseRestFiles(list.stdout);
  if (files == null) return { ok: false, why: `GitHub's list of PR #${number}'s files could not be read` };
  if (count !== pr.changedFiles) return { ok: false, why: `GitHub listed ${count} changed file(s) for PR #${number} but the pull request says ${pr.changedFiles}` };
  return { ok: true, files, head: pr.headRefOid, state: pr.state };
}

/** True when `repo` is the project's own repository (owner/name, any case). */
function isProjectRepo(repo) {
  return String(repo || '').trim().toLowerCase() === String(project.githubRepo || '').trim().toLowerCase();
}

/**
 * Read PR #number's files from GitHub and record them on the tracker for
 * `ticket`, read back (SP-349). `{ ok, line }` on a record that stuck;
 * `{ ok: false, unsupported?, notOpen?, otherRepo?, why }` otherwise,
 * nothing stored. Only the project's own repository is kept: records are
 * keyed by pull request number alone, and the relay's refresh lists only
 * that repository, so another repository's #7 would be read back as this
 * one's. Only an open pull request is kept: a merged or closed one would
 * show other tickets a false shared-files line until the next refresh.
 * `read` is an already-made GitHub read, to save a second one.
 */
async function recordPrFiles(ticket, repo, number, read = null) {
  if (!isProjectRepo(repo)) return { ok: false, otherRepo: true, why: `PR #${number} is in ${repo}, not this project's repository (${project.githubRepo}), so its files are not kept` };
  const got = read || readPrFilesFromGitHub(repo, number);
  if (!got.ok) return { ok: false, why: got.why };
  if (got.state !== 'OPEN') return { ok: false, notOpen: true, why: `PR #${number} is ${String(got.state || 'not open').toLowerCase()}, so its files are not kept` };
  const out = await tracker.recordPrFiles(number, { ticket: String(ticket).toUpperCase(), repo, head: got.head, files: got.files });
  if (out.unsupported) return { ok: false, unsupported: true, why: out.json?.err || 'not kept on this tracker' };
  if (out.res.status === 404 && out.json?.error === 'unknown-ticket') return { ok: false, unknownTicket: true, why: `${String(ticket).toUpperCase()} is not a ticket on this project` };
  if (!out.res.ok) return { ok: false, why: `the tracker refused the record (HTTP ${out.res.status}${out.json?.message ? `: ${out.json.message}` : out.json?.err ? `: ${out.json.err}` : ''})` };
  const kept = normalFiles(out.json?.files);
  if (!kept || JSON.stringify(kept) !== JSON.stringify(got.files) || out.json?.head !== got.head) {
    return { ok: false, why: 'the record did not read back as written' };
  }
  return { ok: true, files: kept, line: `PR #${number} (${String(ticket).toUpperCase()}): ${kept.length} changed file(s) recorded at ${got.head.slice(0, 7)}, read back.` };
}

/**
 * A recorded PR's live state, as waitingVerdict reads it (SP-217): null for
 * no PR recorded, else { number, state } with state OPEN, MERGED or CLOSED,
 * or state null when GitHub could not be read. The PR is read in the repository it
 * was recorded in, which may not be the project's own (SP-598).
 * A failed read is null, never a guess.
 */
function livePrState(found, repo) {
  if (!found) return null;
  // Read where the pull request was recorded, which may be another repository (SP-598).
  const view = gh(['pr', 'view', String(found.number), '--repo', `${found.owner}/${found.repo}`, '--json', 'state']);
  if (!view.ok) return { number: found.number, state: null };
  try { return { number: found.number, state: String(JSON.parse(view.stdout).state || '') || null }; } catch { return { number: found.number, state: null }; }
}

/**
 * Every file a pull request changed, as GitHub lists them (SP-166), all pages.
 * GitHub answers 100 a page and stops at 3000 files. Any page that fails or is
 * not a list makes the whole answer null: half a list is never passed on.
 */
function readPrFiles(repo, number) {
  const all = [];
  for (let page = 1; page <= 30; page++) {
    const out = gh(['api', `repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`]);
    if (!out.ok) return null;
    let got;
    try { got = JSON.parse(out.stdout); } catch { return null; }
    if (!Array.isArray(got)) return null;
    all.push(...got);
    if (got.length < 100) return all;
  }
  return all;
}

/**
 * The pull request's database files for the merge step (SP-655): `{ ok, files }`
 * of paths, or `{ ok: false, why }` when GitHub's list cannot be read. Never
 * "none" for a list that could not be read.
 */
function mergeDatabaseFiles(repo, number) {
  const all = readPrFiles(repo, number);
  if (!all) return { ok: false, why: `GitHub did not give PR #${number}'s file list` };
  return { ok: true, files: databaseFiles(all, project.sqlPaths).map((f) => f.filename) };
}

/**
 * SP-681: Spirality's own reading of production for a pull request's database
 * files, made before the merge. Returns `{ read, answer }`: `read` is
 * `mergeDatabaseFiles`'s result, `answer` is `checkProductionSql`'s (null when
 * the pull request has no database file or the files could not be read). The
 * pull request's own files are not on disk yet, so they ride in as extras
 * read at the head commit; a file that cannot be read there is cannot-tell,
 * never skipped. Reads only; the answer carries no secret value.
 */
async function databaseAnswerFor(repo, number, headSha) {
  const read = mergeDatabaseFiles(repo, number);
  if (!read.ok || !read.files.length) return { read, answer: null };
  const plain = project.productionSql && project.productionSql.history === 'plain-files';
  const extraFiles = [];
  for (const path of read.files) {
    if (!plain) { extraFiles.push({ path }); continue; }
    const got = gh(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/${urlPath(path)}?ref=${headSha}`]);
    if (!got.ok) return { read, answer: { state: 'cannot-tell', reason: `could not read ${path} at the pull request's head commit` } };
    extraFiles.push({ path, sql: got.stdout });
  }
  let answer;
  try {
    answer = await checkProductionSql({ root: REPO_ROOT, sqlPaths: project.sqlPaths, productionSql: project.productionSql || null }, { extraFiles });
  } catch (e) {
    answer = { state: 'cannot-tell', reason: `the reader failed: ${String(e && e.message || e).split('\n')[0]}` };
  }
  if (answer.state === 'missing') answer = { ...answer, onMain: answer.files.filter((f) => !read.files.includes(f)) };
  return { read, answer };
}

/**
 * A Ready to launch card must hand over the pull request's database files
 * (SP-534): null to carry on, else the exit code, with the reason printed.
 * Files that cannot be read refuse; they are never taken as "none".
 */
async function launchSqlRefused(task, needed) {
  const nothing = 'Nothing was posted and the status has NOT moved.';
  const read = await readTask(task);
  const target = findLoopPullRequest(await readComments(task))
    || unstuckPullRequest(read.markdown_description || read.description || '');
  if (!target) return null;
  const repo = `${target.owner}/${target.repo}`;
  const files = readPrFiles(repo, target.number);
  if (!files) {
    console.error(`\nCould not read PR #${target.number}'s files from GitHub, so a database file in it could be missed. ${nothing} Try again.\n`);
    return 1;
  }
  const found = databaseFiles(files, project.sqlPaths);
  const paths = sqlFilesMissingFromNeeded(found.map((f) => f.filename), needed);
  if (!paths.length) return null;
  const missing = paths.map((path) => {
    const url = found.find((f) => f.filename === path).contents_url || '';
    const commit = /[?&]ref=([0-9a-f]{7,40})\b/i.exec(url)?.[1];
    const body = commit ? gh(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/${urlPath(path)}?ref=${commit}`]) : null;
    return { path, commit, sentence: body?.ok ? sqlHeaderSentence(body.stdout) : 'The file could not be read; say what it does from the pull request.' };
  });
  console.error(`\n${launchSqlRefusal(missing, nothing, repo)}\n`);
  return 2;
}

// ── Guards shared by `status` and `ask` ──────────────────────────────────────
/** `ask --no-move` leaves the status alone, so the card is checked against the ticket's own: Ready to launch is held to its stricter rule, any other status as Needs your input (SP-626). */
async function noMoveStatus(task) {
  const read = await readTaskOrNull(task);
  if (!read) throw new Error(`NOTHING WRITTEN: ${task} could not be read, so the card cannot be checked against its status. Run again, or pass a status.`);
  const now = String(read.status?.status ?? '').toLowerCase();
  return isReadyToLaunch(now) ? now : undefined;
}

/** A ticket may not reach Ready to launch without a passing review on it. */
async function readyToLaunchRefused(task, status) {
  if (!isReadyToLaunch(status)) return false;
  if (flag('operator-asked')) {
    console.error('Review gate bypassed on your say-so (--operator-asked). Recorded in this transcript.');
    return false;
  }
  const gate = readyToLaunchGate(await readComments(task));
  if (gate.ok) return false;
  console.error(`\n"Ready to launch" is Dane's safe-to-merge signal, and ${gate.why}.`);
  console.error('Nothing was moved. If review really did pass, record the verdict first:');
  console.error(`  npm run clickup -- verdict --task ${task} --pass --commit <the commit you reviewed> --if-status "In review" --body-file -\n`);
  return true;
}

/**
 * The relay's reading of who answered the card on a Needs your input ticket
 * (SP-302): anyone on the project, and once an earlier answer after the card
 * carries the done reply, only his own words newer than it. Shared by the
 * relay and the `ask` guard, so the two cannot read a teammate differently.
 * Returns { verdict } or { unreadable: <comment id> } when the replies under
 * an earlier answer could not be read.
 */
async function teamAnswerVerdict(comments) {
  const opts = { comments, operatorId: OPERATOR_ID, isMachine: isMachineAuthored, teammates: true };
  let verdict = handbackAnswer(opts);
  const earlier = earlierAnswerIds({ comments, verdict, operatorId: OPERATOR_ID, isMachine: isMachineAuthored });
  if (!earlier.length) return { verdict };
  const spent = [];
  for (const id of earlier) {
    const out = await tracker.listReplies(id);
    if (!out.res.ok) return { unreadable: id };
    if (repliesShowHandbackDone(out.json?.comments || out.json?.replies || [])) spent.push(id);
  }
  if (spent.length) verdict = handbackAnswer({ ...opts, spent });
  return { verdict };
}

/**
 * Dane must not be asked for something already answered: by him, or, on a
 * Needs your input ticket, by a teammate whose reply the relay will act on
 * (SP-302 round 2). A new card over that reply would make it older than the
 * card, and the answer would be ignored.
 */
async function alreadyAnsweredRefused(task, status) {
  if (!isOperatorStatus(status)) return null;
  if (flag('after-his-answer')) {
    console.error('Handing this back although it was answered last (--after-his-answer). Recorded in this transcript.');
    return null;
  }
  const comments = await readComments(task);
  const refuse = (whose) => {
    console.error(`\nREFUSED — ${whose} is the NEWEST one on ${task}, so a machine owes the next move.`);
    console.error('Asking again now asks for the same answer twice. Read what was said:');
    console.error(`  npm run clickup -- waiting --task ${task}`);
    console.error('If this really is a NEW question, say so on the record: ... --after-his-answer');
    console.error('Nothing was posted and the status has NOT moved.');
    return 2;
  };
  if (operatorSpokeLast(comments, OPERATOR_ID)) return refuse("Dane's own comment");
  const t = await readTask(task);
  if (statusOf(t) !== NEEDS_YOUR_INPUT) return null;
  const newest = newestFirst(comments)[0];
  if (!newest) return null;
  const read = await teamAnswerVerdict(comments);
  if (read.unreadable != null) {
    console.error(`\nREFUSED — the replies under comment ${read.unreadable} on ${task} could not be read, so it cannot be told whether a teammate's newest comment is an answer the relay will act on.`);
    console.error('Nothing was posted and the status has NOT moved. Try again, or pass --after-his-answer if this really is a NEW question.');
    return 1;
  }
  const { verdict } = read;
  if (verdict.state === 'answered' && verdict.answer && String(verdict.answer.id) === String(newest.id)) {
    return refuse(`${newest.user?.username ?? 'a teammate'}'s answer to the card`);
  }
  return null;
}

/**
 * A ticket and whether its work already landed (SP-288; its own PR, SP-406):
 * the ticket, its comments, its own recorded PR or the PR it was filed to
 * unstick, and catchUpClosePlan's answer. GitHub is asked only when the
 * answer turns on it.
 */
async function catchUpReading(task) {
  const t = await readTask(task);
  const comments = await readComments(task);
  const ownPr = findPullRequest(comments);
  const description = t.markdown_description || t.description || '';
  const unstuck = ownPr ? null : unstuckPullRequest(description);
  const status = t.status?.status ?? '';
  // Any merge record for its own PR, newer verdict or not: a ticket back in a
  // loop status with its PR's merge recorded is in a later round (a next
  // slice, a question between slices), never live work to close (SP-406).
  const earlierRound = ownPr ? mergeRecordedOnTicket({ comments, prNumber: ownPr.number }) : false;
  const nextSlice = ownPr ? statusOf(mergeDestination(description).status) !== LIVE : false;
  const facts = { status, ownPr, unstuck, earlierRound, nextSlice };
  let live = null;
  let plan = catchUpClosePlan({ ...facts, live });
  if (plan.act === 'cannot-tell') {
    live = { state: null, mergedAt: null };
    const pr = plan.pr;
    if (`${pr.owner}/${pr.repo}`.toLowerCase() === String(project.githubRepo).toLowerCase()) {
      const view = gh(['pr', 'view', String(pr.number), '--repo', project.githubRepo, '--json', 'state,mergedAt']);
      if (view.ok) {
        try {
          const got = JSON.parse(view.stdout);
          live = { state: String(got.state || '') || null, mergedAt: got.mergedAt || null };
        } catch { /* non-JSON: left unread */ }
      }
    }
    plan = catchUpClosePlan({ ...facts, live });
  }
  return { t, comments, ownPr, unstuck, live, plan };
}


/**
 * Live means "you can see it now" (SP-617, lib/liveGate.js). Whether a merged
 * pull request must wait for the running tracker before its ticket goes Live:
 * only for a Spirality-style project whose checkout holds the tracker server,
 * only for its own repository, and only when the merge changed a file the
 * server loads. Every failed read counts as "hold": a short wait costs
 * nothing, a wrong Live is the bug this closes.
 * Returns { gated: false } (go Live now) or { gated: true, hold, why,
 * mergedAt }; hold is false once the running tracker reports the merge.
 */
async function checkLiveGate(prNumber, prRepo = project.githubRepo) {
  if (project.tracker !== 'api' || typeof tracker.running !== 'function') return { gated: false };
  if (!existsSync(joinPath(REPO_ROOT, TRACKER_ENTRY))) return { gated: false };
  // The tracker the server runs is this checkout's own: the project's repository must be its origin.
  const origin = relayGit(['remote', 'get-url', 'origin']);
  if (origin.status !== 0 || !String(origin.stdout || '').toLowerCase().includes(String(project.githubRepo).toLowerCase())) return { gated: false };
  if (String(prRepo).toLowerCase() !== String(project.githubRepo).toLowerCase()) return { gated: false };
  const view = gh(['pr', 'view', String(prNumber), '--repo', prRepo, '--json', 'mergeCommit,mergedAt']);
  let got = null;
  if (view.ok) { try { got = JSON.parse(view.stdout); } catch { got = null; } }
  const files = readPrFiles(prRepo, prNumber);
  let watch = null;
  try { watch = trackerWatchList(REPO_ROOT); } catch { watch = null; }
  if (!got || files === null || !watch) {
    return { gated: true, hold: true, why: 'the merge or the tracker\'s file list could not be read', mergedAt: got?.mergedAt || '' };
  }
  if (!touchesTracker(files, watch)) return { gated: false };
  const oid = String(got.mergeCommit?.oid || '');
  const run = await tracker.running();
  const running = run.res.ok ? run.json : null;
  let contains = null;
  if (oid && running?.commit) {
    relayGit(['fetch', '--quiet', 'origin']);
    const anc = relayGit(['merge-base', '--is-ancestor', oid, String(running.commit)]);
    contains = anc.status === 0 ? true : anc.status === 1 ? false : null;
  }
  const runs = trackerRunsMerge({ running, contains });
  return { gated: true, hold: !runs, why: runs ? '' : `the tracker is on ${String(running?.commit || 'an unknown commit').slice(0, 12)}, not yet on the merge`, mergedAt: got.mergedAt || '' };
}

/** A merge time from GitHub, in Mountain time, or '' when there is none. */
function mergedAtText(iso) {
  const ms = Date.parse(String(iso || ''));
  return Number.isFinite(ms) ? `${clock(ms)} MT` : '';
}

/**
 * `ask` must not hand Dane a ticket whose work already merged (a catch-up
 * ticket's PR, SP-288, or its own, SP-406): there is nothing for him to do,
 * and `fixup-live` closes it.
 * Returns the exit code, or null to carry on. A failed GitHub read carries on:
 * the ask stands as it did before this guard.
 */
async function catchUpMergedRefused(task) {
  if (flag('ask-anyway')) {
    console.error('Asking although its pull request may already be merged (--ask-anyway). Recorded in this transcript.');
    return null;
  }
  const r = await catchUpReading(task);
  if (r.plan.act !== 'close') return null;
  console.error(`\nREFUSED — ${task}: ${r.plan.why}${r.live?.mergedAt ? ` (${mergedAtText(r.live.mergedAt)})` : ''}.`);
  console.error('Its work is already live, so there is nothing to ask Dane. Close it yourself, with a note:');
  console.error(`  npm run clickup -- fixup-live --task ${task} --if-status "${r.t.status?.status ?? ''}"`);
  console.error('Nothing was posted and the status has NOT moved.');
  return 2;
}

/**
 * One question, one card (SP-288): a ticket already in that status of his,
 * with a machine card he has not answered yet, has been asked. A second card
 * posts the same question twice on his list.
 */
async function alreadyAskedRefused(task, status) {
  if (flag('ask-again')) {
    console.error('Posting a second card on an unanswered one (--ask-again). Recorded in this transcript.');
    return null;
  }
  const t = await readTask(task);
  if (statusOf(t.status?.status ?? '') !== statusOf(status)) return null;
  const comments = await readComments(task);
  // In Needs your input a teammate's reply answers the card too (SP-302).
  const teammates = statusOf(status) === statusOf('Needs your input');
  const verdict = handbackAnswer({ comments, operatorId: OPERATOR_ID, isMachine: isMachineAuthored, teammates });
  if (verdict.state !== 'none') return null;
  console.error(`\nREFUSED — ${task} is already in "${t.status?.status}" with a card Dane has not answered yet, so he has been asked.`);
  console.error('A second card puts the same question in front of him twice. To add something, post a plain note:');
  console.error(`  npm run clickup -- comment --task ${task} --body-file -`);
  console.error('If this really is a different question, say so on the record: ... --ask-again');
  console.error('Nothing was posted and the status has NOT moved.');
  return 2;
}

/** Exit 2, before any write, when `text` links a GitHub file by branch (SP-178). */
function refuseBranchLinks(text, nothing) {
  const links = findBranchLinks(text);
  if (!links.length) return;
  console.error(`\n${branchLinkRefusal(links, nothing)}\n`);
  process.exit(2);
}

/**
 * Exit 2, before any write, when `text` names a `.sql` file without the run
 * block DOCTRINE 6.5 gives for it, printing the block ready to paste. Only
 * `ask` and `comment` check: they hand SQL over; a spec only names it.
 */
function refuseSqlWithoutBlock(text, nothing) {
  const files = sqlFilesWithoutBlock(text);
  if (!files.length) return;
  console.error(`\n${sqlHandoffRefusal(files, nothing, project.githubRepo)}\n`);
  process.exit(2);
}

/**
 * Exit 2, before any write, when `text` has a `Waits on:` line with a piece
 * that is not a ticket id or link. The claim reads that same line, and a
 * piece it cannot read holds the ticket back for good, unseen until the
 * ticket sits unclaimed; refusing it here says so while the writer is
 * still at the keyboard.
 */
function refuseUnreadableWaitsOn(text, nothing) {
  const { unparsed } = readWaitsOn(text);
  if (!unparsed.length) return;
  console.error('\nThe body has a "Waits on:" line the build loop cannot read, so the ticket would never be claimed.');
  for (const piece of unparsed) console.error(`  not a ticket id or link: "${piece}"`);
  console.error('Write each ticket it waits on as an id, optionally with its title in quotes, separated by commas:');
  console.error('  Waits on: SP-333');
  console.error('  Waits on: SP-333 ("title"), SP-334');
  console.error('Move anything else (why it waits, what the other ticket does) to a line of its own.');
  console.error(`${nothing}\n`);
  process.exit(2);
}

/**
 * Exit 2, before any write, when giving `task` the body's `Waits on:` line
 * would close a loop with the open tickets' current lines (SP-476): two
 * tickets waiting on each other are never claimed, so the loop is refused
 * while the writer is still at the keyboard. A body that names no ticket is
 * never checked, so it costs no read.
 */
async function refuseWaitsOnLoop(task, text, nothing) {
  const waits = waitsOn(text);
  if (!waits.length) return;
  const open = await fetchAllTasks(LOOP_QUEUE_LIST, { markdown: true, strict: true });
  const closed = loopClosedBy({ id: task, waits, nodes: loopNodes(open) });
  if (!closed) return;
  console.error(`\nThe body's "Waits on:" line would close a loop: ${closed.cycle.join(' -> ')}.`);
  console.error('Tickets in a loop wait on each other, so the build loop holds all but the oldest of them.');
  console.error(`Drop ${closed.drop} from this ticket's Waits on: line (or drop the line on the other side of the loop first).`);
  console.error(`${nothing}\n`);
  process.exit(2);
}

async function postComment(task, body) {
  // Every loop comment (comment, ask, verdict, pr-opened, bus-post) comes through here.
  // A card arrives as rich-text pieces; its code blocks (his own words) are quoted, not links.
  const text = Array.isArray(body.comment)
    ? body.comment.filter((p) => !p.attributes?.['code-block']).map((p) => p.text ?? '').join('')
    : String(body.comment_text ?? body.comment ?? '');
  refuseBranchLinks(text, 'Nothing was posted.');
  const out = await tracker.postComment(task, body);
  if (!out.res.ok) die('post comment', out);
  const id = String(out.json?.id ?? '');
  const stored = (await readComments(task)).find((c) => String(c.id) === id);
  if (!stored || !(stored.comment_text || '').trim()) {
    console.error(`Comment did NOT land intact: id ${id || '(none)'} ${stored ? 'saved empty' : 'not found on the task'}.`);
    process.exit(1);
  }
  return { id, stored };
}

// ── The auto-merge lanes' reads and writes (SP-202) ──────────────────────────
// lib/relayAutoMerge.js decides; these are its hands, each returning
// { ok, ... } or { ok: false, why }, never an exit, because the relay has
// other tickets to get through.

/** h:mm am/pm, Mountain time, the clock Dane reads. */
function clockAt(ms) {
  const d = new Date(Number(ms));
  const time = d.toLocaleTimeString('en-US', { timeZone: 'America/Denver', hour: 'numeric', minute: '2-digit' }).toLowerCase().replace(/\s/g, '');
  return `${time} MT`;
}

/**
 * The ledger lives beside the repository's git data, so every checkout of
 * one project shares one, and nothing in it is committed. Absolute, so a
 * relay started from a subfolder finds the same file (review note 4, SP-199).
 */
function autoMergeLedgerPath() {
  const out = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  const dir = out.status === 0 ? String(out.stdout || '').trim() : '';
  return dir ? joinPath(dir, 'auto-merge-ledger.json') : null;
}

/**
 * Every message on the bus, or why it could not be read. One unread ticket
 * is unreadable. In the project's own queue the bus is its noticeboards
 * only (SP-356): a comment on a work ticket is never a stop word.
 */
async function readBusMessages() {
  if (project.tracker !== 'api') return { ok: false, why: `the bus is a tracker project, and this project's tracker is "${project.tracker}"` };
  const bus = project.busProject;
  if (!bus) return { ok: false, why: 'this project has no bus ("busProject" in the project config)' };
  const listed = await tracker.listTasksPage(bus, 0, { includeClosed: true });
  if (!listed.res.ok || !Array.isArray(listed.json?.tasks)) return { ok: false, why: `the bus project ${bus} could not be listed (HTTP ${listed.res.status})` };
  const messages = [];
  for (const t of trackerBus.busTickets(listed.json.tasks, { ownQueue: trackerBus.busIsOwnQueue(project) })) {
    const read = await readCommentsOrProblem(t.id);
    if (read.problem) return { ok: false, why: `the comments on ${t.id} "${t.name}" could not be read (${read.problem})` };
    for (const c of read.comments) {
      messages.push({ id: String(c.id), at: Number(c.date) || 0, authorId: c.user?.id == null ? null : Number(c.user.id), authorKind: c.user?.kind ?? null, ticket: String(t.id), text: String(c.comment_text ?? '') });
    }
  }
  return { ok: true, messages };
}

/**
 * Where this project's alarms and relay notices go (SP-514): its own bus, or
 * the tracker home project's when it has none. Read once.
 */
let alarmBusCache = null;
function alarmBus() {
  if (!alarmBusCache) alarmBusCache = alarmBusOf(project);
  return alarmBusCache;
}

/**
 * Post to the bus's Team chat ticket and read it back. Never creates it: `bus-post` does that.
 * `bus` is this project's own bus unless another is named (the release
 * step tells another project's bus that it moved, SP-277).
 */
async function postBusMessage(text, bus) {
  if (bus === undefined) {
    // No bus named: the alarm bus; on the home bus the post starts with this project's name.
    const alarm = alarmBus();
    bus = alarm.bus;
    if (alarm.viaHome) text = trackerBus.labelPost(alarm.label, text);
  }
  if (project.tracker !== 'api' || !bus) return { ok: false, why: 'this project has no bus, and no home bus to use instead' };
  const listed = await tracker.listTasksPage(bus, 0, { includeClosed: true });
  if (!listed.res.ok || !Array.isArray(listed.json?.tasks)) return { ok: false, why: `the bus project ${bus} could not be listed (HTTP ${listed.res.status})` };
  const chat = trackerBus.pickTeamChat(trackerBus.busTickets(listed.json.tasks, { ownQueue: true }));
  if (!chat) return { ok: false, why: `there is no "${FALLBACK_TASK_NAME}" ticket in ${bus} (npm run clickup -- bus-post makes one)` };
  const post = trackerBus.renderBusPost({ text, node: hostname(), at: trackerBus.mountainTime(Date.now()) });
  if (!post) return { ok: false, why: 'the message was empty' };
  const out = await tracker.postComment(chat.id, { comment_text: post });
  if (!out.res.ok) return { ok: false, why: `HTTP ${out.res.status}` };
  const id = String(out.json?.id ?? '');
  const back = await readCommentsOrProblem(chat.id);
  if (back.problem || !back.comments.some((c) => String(c.id) === id)) return { ok: false, why: `comment ${id || '(no id)'} did not read back` };
  return { ok: true, id };
}

/**
 * The relay's release step (SP-277, lib/releaseFollow.mjs). Reads every
 * project's Quiet Days Before Moving first, and nothing more when none is
 * above 0, so the step costs one read while it is off everywhere. Acts only
 * when this door's project is the tracker's home. Answers `{ lines, problems }`.
 */
async function releaseFollowStep({ dryRun }) {
  const fail = (why) => ({ lines: [], problems: [`release-follow: ${why}; no project was moved by it this pass`] });
  const controls = await tracker.allPipelineControls();
  if (!controls.res.ok) return fail(`the pipeline controls could not be read (HTTP ${controls.res.status}: ${String(controls.json?.err || controls.text || '').slice(0, 200)})`);
  const quietDaysOf = new Map(controls.json.projects.map((v) => [v.project?.slug, Number(v.controls?.find((c) => c.key === QUIET_DAYS_KEY)?.value ?? 0)]));
  const on = [...quietDaysOf.values()].some((n) => n > 0);
  if (!on) return { lines: [], problems: [] };

  const all = await tracker.releases();
  if (!all.res.ok) return fail(`the releases could not be read (HTTP ${all.res.status}: ${String(all.json?.err || all.text || '').slice(0, 200)})`);
  const ownProject = all.json.ownProject ?? null;
  if (!ownProject) return fail('the tracker cannot say which project is its home (its project config was not usable when it started)');
  if (ownProject !== project.projectSlug) return { lines: [], problems: [] }; // the home project's relay does it
  const git = (args) => spawnSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000 });
  const remote = releaseRemote();
  const tags = readReleaseTags({ git, remote });
  if (tags.problem) return fail(`the release tags could not be read: ${tags.problem}`);
  const slugs = new Set(all.json.projects.map((p) => p.slug));

  return followReleases({
    projects: all.json.projects.map((p) => ({ ...p, quietDays: quietDaysOf.get(p.slug) ?? 0 })),
    newest: tags.tags[0] ?? null,
    now: Date.now(),
    dryRun,
    io: {
      // When the release's commit reached main: here already, or fetched
      // (into FETCH_HEAD only; no branch or tag here is changed).
      releasedAt: (commit) => {
        const when = () => git(['show', '-s', '--format=%ct', `${commit}^{commit}`]);
        let out = when();
        if (out.status !== 0) {
          const fetched = git(['fetch', '--quiet', '--no-tags', remote, 'main']);
          if (fetched.status !== 0) return { problem: `git fetch ${remote} main failed: ${String(fetched.stderr || '').trim().slice(0, 200)}` };
          out = when();
        }
        const secs = Number(String(out.stdout || '').trim());
        return out.status === 0 && secs > 0 ? secs * 1000 : { problem: `commit ${commit.slice(0, 12)} is not in this checkout or on ${remote}'s main` };
      },
      alarms: async () => {
        if (!project.busProject) return { problem: `${project.projectSlug}'s project config names no bus ("busProject"), so no alarm could be seen` };
        const read = await readBusMessages();
        if (!read.ok) return { problem: `its bus could not be read (${read.why})` };
        return { times: read.messages.filter((m) => trackerBus.isAlarmPost(m.text) && !isMergeDigestAlarm(m.text) && !trackerBus.isOtherProjectAlarm(m.text, slugs, project.projectSlug)).map((m) => m.at) };
      },
      nameRelease: async (slug, to) => {
        const out = await tracker.nameRelease(slug, to);
        if (!out.res.ok) return { ok: false, problem: `HTTP ${out.res.status}: ${String(out.json?.err || out.text || '').slice(0, 200)}` };
        const back = await tracker.projectRelease(slug);
        if (!back.res.ok) return { ok: false, problem: `named, but the record could not be read back (HTTP ${back.res.status})` };
        return { ok: true, release: back.json.release ?? null };
      },
      // Its "<slug>-bus" project, else itself when its own queue holds a
      // Team chat (SP-356); a queue that cannot be read is no bus, said.
      busOf: async (slug) => {
        if (slugs.has(trackerBus.separateBusSlug(slug))) return trackerBus.separateBusSlug(slug);
        const listed = await tracker.listTasksPage(slug, 0, { includeClosed: true });
        if (!listed.res.ok || !Array.isArray(listed.json?.tasks)) return { problem: `its queue could not be read to find its bus (HTTP ${listed.res.status})` };
        return trackerBus.busOfProject(slug, { slugs, tasks: listed.json.tasks });
      },
      postBus: async (bus, text) => {
        const out = await postBusMessage(text, bus);
        return out.ok ? { ok: true } : { ok: false, problem: out.why };
      },
    },
  });
}

/** Post a lane notice on a ticket and read it back, returning the tracker's own time for it. */
async function postLaneNotice(taskId, body) {
  const out = await tracker.postComment(taskId, { comment_text: body });
  if (!out.res.ok) return { ok: false, why: `the notice did not post (HTTP ${out.res.status})` };
  const id = String(out.json?.id ?? '');
  const back = await readCommentsOrProblem(taskId);
  if (back.problem) return { ok: false, why: `the notice posted but could not be read back (${back.problem})` };
  const found = back.comments.find((c) => String(c.id) === id);
  if (!found || !Number(found.date)) return { ok: false, why: 'the notice did not read back' };
  return { ok: true, at: Number(found.date), commentId: String(found.id) };
}

/** The merge window's file, beside the ledger in the repository's git folder (absolute, as the ledger's is). */
function mergeWindowPath() {
  const ledger = autoMergeLedgerPath();
  return ledger ? joinPath(ledger, '..', 'merge-window-lease.json') : null;
}

function laneIo(repo) {
  return {
    readLedger: () => readLedgerFile(autoMergeLedgerPath()),
    saveLedger: (read, ledger) => saveLedgerIfReadable(read, ledger),
    readWindow: () => readLeaseFile(mergeWindowPath()),
    saveWindow: (read, lease) => saveLeaseIfReadable(read, lease),
    // GitHub's own catch-up of a branch that is behind main: never a force push.
    updateBranch: (number) => {
      const out = gh(['pr', 'update-branch', String(number), '--repo', repo]);
      return out.ok ? { ok: true } : { ok: false, why: out.stderr.trim().slice(0, 200) || 'gh failed' };
    },
    readBus: readBusMessages,
    postBus: postBusMessage,
    prFiles: (number) => {
      const files = readPrFiles(repo, number);
      return files ? { ok: true, files: files.map((f) => f.filename) } : { ok: false, why: 'GitHub did not list them all' };
    },
    prView: (number) => {
      const view = gh(['pr', 'view', String(number), '--repo', repo, '--json', PR_VIEW_FIELDS.join(',')]);
      if (!view.ok) return { ok: false, why: view.stderr.trim().slice(0, 200) || 'gh failed' };
      try { return { ok: true, pr: JSON.parse(view.stdout) }; } catch { return { ok: false, why: 'gh returned non-JSON' }; }
    },
    postNotice: postLaneNotice,
    // Main's newest FINISHED build, with the commit it ran on (SP-832): the
    // relay holds a pass when it is red and is not an auto-merged change's own.
    mainBuildIsRed: (onRepo) => {
      const out = gh(['run', 'list', '--repo', onRepo, '--branch', 'main', '--limit', '30', '--json', 'conclusion,status,createdAt,headSha,event']);
      if (!out.ok) return { known: false, red: false, why: 'could not read the build history for main' };
      try {
        const runs = JSON.parse(out.stdout);
        if (!Array.isArray(runs)) return { known: false, red: false, why: 'the build history for main was unparseable' };
        // A fork's pull request can have a branch named main: only runs of main itself count.
        const own = runs.filter((r) => !/^pull_request/.test(String(r && r.event || '')));
        return { known: true, ...(newestFinishedBuild(own) || { red: false }) };
      } catch {
        return { known: false, red: false, why: 'the build history for main was unparseable' };
      }
    },
    // The build of ONE commit on main: 'green', 'red' or 'pending' (SP-832).
    buildOfCommit: (onRepo, sha) => {
      const out = gh(['run', 'list', '--repo', onRepo, '--branch', 'main', '--commit', String(sha), '--limit', '30', '--json', 'conclusion,status,event']);
      if (!out.ok) return { known: false, why: `could not read the build for commit ${String(sha).slice(0, 12)}` };
      try {
        const runs = JSON.parse(out.stdout);
        if (!Array.isArray(runs)) return { known: false, why: `the build for commit ${String(sha).slice(0, 12)} was unparseable` };
        // Same filter as mainBuildIsRed: a pull request run can share main's branch and commit.
        return { known: true, state: classifyCommitRuns(runs.filter((r) => !/^pull_request/.test(String(r && r.event || '')))) };
      } catch {
        return { known: false, why: `the build for commit ${String(sha).slice(0, 12)} was unparseable` };
      }
    },
    // The merge commit of a merged pull request, from GitHub.
    mergeCommit: (onRepo, number) => {
      const out = gh(['pr', 'view', String(number), '--repo', onRepo, '--json', 'state,mergeCommit']);
      if (!out.ok) return { ok: false, why: out.stderr.trim().slice(0, 200) || 'gh failed' };
      try {
        const got = JSON.parse(out.stdout);
        const oid = String(got?.mergeCommit?.oid || '');
        return oid && String(got.state).toUpperCase() === 'MERGED' ? { ok: true, sha: oid } : { ok: false, why: `PR #${number} shows no merge commit` };
      } catch { return { ok: false, why: 'gh returned non-JSON' }; }
    },
  };
}

// ── Main moved: tell every ticket still in flight (task 86bctjffu) ───────────
// The Spirality checkout this script lives in (its releases are read here).
const SPIRALITY_ROOT = fileURLToPath(new URL('..', import.meta.url));
// The checkout of the project the door acts for: the one SPIRALITY_PROJECT
// names (SP-270), else this one. The relay runs from the main checkout; the
// git reads here are a fetch and an in-memory merge, so nothing in it moves.
const REPO_ROOT = NAMED_PROJECT ?? SPIRALITY_ROOT;
/** Run a card's check, whichever kind it is (SP-627, SP-629): the verdict, never a throw. */
const runCardCheck = (check) => (check.kind === 'project'
  ? runProjectCheck(check, project, { cwd: REPO_ROOT })
  : runSecretCheck(check, project));
// Where the git reads that follow the current folder run (worktrees, the
// claim marker): the named project's checkout, else the current folder.
const GIT_CWD = NAMED_PROJECT ?? undefined;
// The relay's git reads for the reviewed-commit check (SP-470): a fetch and
// read-only queries in the project's checkout, where the relay merges from.
const relayGit = (args) => spawnSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 });

/**
 * After PR `mergedNumber` merged: one `MAIN MOVED:` note on every ticket in a
 * machine status whose recorded PR is still open against the same base, each
 * read back. Never exits: the relay calls this after a merge it has already
 * recorded, so a failure — even a failed comment read on one ticket — is
 * returned in `problems` and the pass carries on (lib/mainMoved.js tellTickets).
 *
 * @param tasks the list's open tickets when the caller already has them
 * @returns {{ lines: string[], problems: string[], told: number, ctx }}
 *   `ctx` ({ merge, base, openPrs }) is set only when the merge, the fetch and
 *   the open PRs all read, so the Ready to launch catch-up (SP-294) reuses
 *   them instead of reading them again.
 */
async function tellMainMoved({ mergedNumber, list, dryRun, tasks = null }) {
  const lines = [], problems = [];
  let told = 0;
  const repo = project.githubRepo;
  const view = gh(['pr', 'view', String(mergedNumber), '--repo', repo, '--json', 'number,url,state,baseRefName,mergeCommit']);
  let merged = null;
  try { merged = view.ok ? JSON.parse(view.stdout) : null; } catch { merged = null; }
  if (!merged || String(merged.state).toUpperCase() !== 'MERGED' || !merged.mergeCommit?.oid) {
    problems.push(`PR #${mergedNumber} ${merged ? `is ${merged.state || 'in no readable state'}, not merged` : `could not be read (${view.stderr.trim().slice(0, 200)})`} — no ticket was told`);
    return { lines, problems, told };
  }
  const base = String(merged.baseRefName || '');
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const here = parseRepoFromRemoteUrl(remote.status === 0 ? remote.stdout : '');
  if (here.toLowerCase() !== String(repo).toLowerCase()) {
    problems.push(`this checkout is ${here || 'an unknown repo'}, not ${repo} — no ticket was told`);
    return { lines, problems, told };
  }
  const fetched = spawnSync('git', ['fetch', '--quiet', '--prune', 'origin'], { cwd: REPO_ROOT, encoding: 'utf8' });
  if (fetched.status !== 0) {
    problems.push(`git fetch failed (${String(fetched.stderr || '').trim().slice(0, 200)}) — no ticket was told`);
    return { lines, problems, told };
  }
  const listed = gh(['pr', 'list', '--repo', repo, '--state', 'open', '--base', base, '--json', 'number,headRefName', '--limit', '200']);
  let openPrs;
  try { openPrs = new Map(JSON.parse(listed.stdout).map((p) => [Number(p.number), String(p.headRefName)])); } catch { openPrs = null; }
  if (!listed.ok || !openPrs) {
    problems.push(`the open PRs could not be listed (${listed.stderr.trim().slice(0, 200)}) — no ticket was told`);
    return { lines, problems, told };
  }

  const merge = { number: Number(merged.number), url: merged.url, oid: merged.mergeCommit.oid };
  const io = {
    readComments: readCommentsOrProblem,
    readStatus: async (id) => (await readTaskOrNull(id))?.status?.status ?? null,
    postNote: async (id, text) => {
      const out = await tracker.postComment(id, { comment_text: text });
      return out.res.ok ? { ok: true, id: String(out.json?.id ?? '') } : { ok: false, problem: `HTTP ${out.res.status}` };
    },
    findPullRequest,
    contains: ({ branch }) => branchContains({ branch, mergeCommit: merge.oid, cwd: REPO_ROOT }),
    check: ({ branch }) => checkBranch({ base, branch, mergeCommit: merge.oid, cwd: REPO_ROOT }),
  };
  // The relay passes its own list; the standalone command reads it here.
  const result = await tellTickets({ tasks: tasks || await fetchAllTasks(list), merge, base, repo, openPrs, dryRun, io });
  return { ...result, ctx: { merge, base, openPrs } };
}

// ── Building tickets a dead pass left behind (SP-101) ────────────────────────
/** The build runner's lock as it is on disk now (scripts/loop_runner.sh writes it). */
function readBuildLock(dir) {
  if (!existsSync(dir)) return { exists: false };
  let pid = null;
  try { pid = readFileSync(joinPath(dir, 'pid'), 'utf8').trim(); } catch { pid = null; }
  let alive = false;
  if (/^\d+$/.test(String(pid))) {
    try { process.kill(Number(pid), 0); alive = true; } catch (err) { alive = err?.code === 'EPERM'; }
  }
  return { exists: true, pid, alive, ancestors: ancestorPids(), runnerPid: process.env.LOOP_RUNNER_PID || null };
}

/** What the build lane's lock says about this process (lib/passHandback.js lockState). */
function buildLock() {
  const dir = buildLockPath({ logDir: project.logDir, projectSlug: project.projectSlug, laneName: project.laneName, home: homedir() });
  return { dir, ...lockState(readBuildLock(dir)) };
}

/** This process's parent, its parent, and so on up to launchd. */
function ancestorPids() {
  const pids = [];
  let pid = process.pid;
  for (let i = 0; i < 64 && pid > 1; i += 1) {
    const out = spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' });
    const parent = Number(String(out.stdout || '').trim());
    if (out.status !== 0 || !Number.isInteger(parent) || parent <= 0) break;
    pids.push(parent);
    pid = parent;
  }
  return pids;
}

/** Every linked worktree of the checkout the door runs in: path, branch, when it was made, pushed?, dirty? */
function listWorktrees() {
  const out = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: GIT_CWD, encoding: 'utf8' });
  if (out.status !== 0) return { problem: String(out.stderr || '').trim().slice(0, 200) || 'git worktree list failed', worktrees: [] };
  const entries = parseWorktreeList(out.stdout);
  // The first entry is the main checkout itself, never a pass's worktree.
  const worktrees = entries.slice(1).map((e) => {
    let createdMs = NaN;
    try { const st = statSync(joinPath(e.path, '.git')); createdMs = st.birthtimeMs || st.mtimeMs; } catch { /* gone or unreadable */ }
    const pushed = Boolean(e.branch) && spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${e.branch}`], { cwd: GIT_CWD }).status === 0;
    const st = spawnSync('git', ['-C', e.path, 'status', '--porcelain'], { encoding: 'utf8' });
    return { path: e.path, branch: e.branch || '', createdMs, pushed, dirty: st.status === 0 && String(st.stdout).trim() !== '' };
  });
  return { worktrees };
}

/**
 * Where this checkout's claim marker lives (lib/passClaim.js): the checkout
 * the door runs in, which `npm run` makes the project's own. Asked of git,
 * because the claim happens in the main checkout and the hand-off inside the
 * pass's worktree, where plain `.git` is a FILE pointing elsewhere.
 */
function passMarkerPath() {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: GIT_CWD, encoding: 'utf8' });
  const out = r.status === 0 ? String(r.stdout || '').trim() : '';
  return passClaim.markerPath(out || '.git');
}

/** Written BEFORE the status write, never after: a pass that dies in between
 *  must leave a marker naming the ticket it was about to take. A claim whose
 *  guard is then refused clears it again (clearRefusedClaimMarker): the ticket
 *  may have gone to a hand-run session, whose claim no pass may take back. */
function writePassMarker(task, skill) {
  const file = passMarkerPath();
  try {
    writeFileSync(file, `${JSON.stringify(passClaim.newClaimRecord({ task, skill, pid: process.pid }), null, 2)}\n`);
    console.error(`  (pass marker written for ${task}: the next ${skill} pass hands it back if this one does not finish)`);
  } catch (err) {
    // Not fatal, and said out loud: the claim is what matters.
    console.error(`  (WARNING: the pass marker could not be written (${err?.message || err}). If this pass dies, its ticket strands in Building.)`);
  }
}

/** Set by a claim that wrote the marker: the task its status write is for. */
let claimMarkerTask = '';

/** A claim refused at its guard (someone else moved the ticket first) took
 *  nothing, so the marker it wrote must not survive to name that ticket. */
function clearRefusedClaimMarker() {
  if (!claimMarkerTask) return;
  const file = passMarkerPath();
  const m = passClaim.readMarker(file);
  if (!m.found || !m.record || String(m.record.task) !== String(claimMarkerTask)) return;
  try {
    unlinkSync(file);
    console.error(`  (pass marker cleared: the claim of ${claimMarkerTask} was refused, so this pass holds nothing)`);
  } catch (err) {
    console.error(`  (WARNING: the pass marker for the refused claim of ${claimMarkerTask} could not be cleared (${err?.message || err}). The next pass may hand that ticket back while someone else builds it: remove ${file}.)`);
  }
}

/** Cleared whenever the marked ticket leaves Building by a verified write. */
function clearPassMarkerFor(task, newStatus) {
  if (statusOf(newStatus) === BUILDING) return;
  const file = passMarkerPath();
  const m = passClaim.readMarker(file);
  if (!m.found || !m.record || String(m.record.task) !== String(task)) return;
  try {
    unlinkSync(file);
    console.error(`  (pass marker cleared: ${task} was handed on)`);
  } catch { /* the next reconcile sees the ticket has moved and clears it */ }
}

// ── Commands ─────────────────────────────────────────────────────────────────
if (!TOKEN) {
  console.error(`${TOKEN_ENV} is not set in this environment.\n`);
  console.error('The sanctioned route is Doppler, which holds the token:  npm run clickup -- <command> ...');
  console.error(`(package.json wraps this script in \`doppler run --project ${project.dopplerProject} --config ${project.dopplerConfig}\`.)`);
  process.exit(2);
}

let cmd = process.argv[2];
if (!cmd || cmd === 'help' || cmd === '--help') usage(0);

if (cmd === 'claim') {
  const task = arg('task');
  if (!task) usage();
  const seen = await readTask(task);
  const now = seen.status?.status ?? '';
  if (!isClaimableByBuild(now)) {
    console.error(`NOT claimed: "${task}" is "${now || '?'}", which loop-build may not claim.`);
    console.error(`Claimable statuses, in drain order: ${CLAIMABLE_BY_BUILD.map((x) => DISPLAY[x]).join(', ')}. Take the next task.`);
    process.exit(3);
  }
  // A noticeboard is not work (SP-356): with the bus in the project's own
  // queue, a steward's question parked in a claimable status by hand must
  // still never be built.
  if (isNoticeboard(seen)) {
    console.error(`NOT claimed: "${task}" is a noticeboard (Team chat, the pause switch, or tagged noticeboard), not work. Nothing was written. Take the next task.`);
    process.exit(3);
  }
  const states = await prerequisiteStates([seen]);
  // A Waits on: loop (SP-476) is found among the same open tickets queue
  // --claimable reads, so the two never disagree; read only when a
  // prerequisite is open, since only then can the ticket be in one.
  let open = null;
  let releasedFrom;
  if ([...states.values()].includes('open')) {
    open = await fetchAllTasks(LOOP_QUEUE_LIST, { markdown: true });
    const listed = open.some((t) => String(t.id).toUpperCase() === String(seen.id).toUpperCase());
    const loops = findWaitsOnLoops(loopNodes(listed ? open : [...open, seen]))
      .filter((l) => l.members.some((m) => m.toUpperCase() === String(seen.id).toUpperCase()));
    for (const loop of loops) console.error(loopLine(loop));
    releasedFrom = loopReleases(loops).get(String(seen.id).toLowerCase());
  }
  // A hand-run-only ticket is refused to a build runner's pass only; the
  // hand-run session it is for may still claim it (SP-704).
  const held = holdReasons(seen, (id) => states.get(id), { releasedFrom, handRun: writesMarker(buildLock()) });
  if (held.reasons.length) {
    console.error(`NOT claimed: "${task}" ${held.reasons.join('; ')}. Nothing was written.${held.unreadable ? '' : ' Take the next task.'}`);
    process.exit(held.unreadable ? 1 : 3);
  }
  // Same files as work in flight (SP-351): the same rule queue --claimable
  // applies, so the two never disagree.
  if (holdApplies(seen, { queuedStatus: QUEUED })) {
    if (!open) open = await fetchAllTasks(LOOP_QUEUE_LIST, { markdown: true });
    const listed = open.some((t) => String(t.id).toUpperCase() === String(seen.id).toUpperCase());
    const files = await sharedFileHolds([seen], listed ? open : [...open, seen]);
    const hold = files.holds?.get(seen.id);
    if (files.skipped) console.error(`  (same-file check NOT applied: ${files.skipped})`);
    else if (hold?.applies && !hold.source && hold.inFlight) {
      console.error(`NOT claimed: "${task}" names no files it will change (no Likely files: line, no paths under ## Affected files / artifacts), so it cannot be checked against the ${hold.inFlight} pull request(s) and ticket(s) in flight. Nothing was written.`);
      console.error(`Work them out from its spec and write them first: npm run clickup -- likely-files --task ${task} --files <path>,<path>   then claim again.`);
      process.exit(2);
    } else if (hold?.holders.length) {
      console.error(`NOT claimed: "${task}" ${holdReason(hold.holders)}. Nothing was written. Take the next task.`);
      process.exit(3);
    }
  }
  // Only a claim made under the build runner arms the marker (SP-101): a
  // hand-run session never does, so no loop pass can take its ticket back.
  const lock = buildLock();
  if (writesMarker(lock)) {
    // Never over a marker still owed a hand-back: it is the only record of
    // the ticket a dead pass stranded, and pass-reconcile keeps it after a
    // failed or unsure try so the next pass tries again.
    const existing = passClaim.readMarker(passMarkerPath());
    let markedStatus = '';
    if (existing.found && existing.record && String(existing.record.task) !== String(task)) {
      const marked = await readTaskOrNull(existing.record.task);
      if (marked) markedStatus = statusOf(marked);
    }
    const blocked = markerBlocksClaim({ marker: existing, task, status: markedStatus });
    if (blocked) {
      console.error(`NOT claimed: ${blocked}. Nothing was written.`);
      console.error('Stop this pass: run `npm run clickup -- pass-reconcile` and fix what it reports first, or a person clears the marker. Claiming now would lose that ticket for good.');
      process.exit(1);
    }
    writePassMarker(task, BUILD_SKILL);
    claimMarkerTask = task;
  } else console.error(`  (no pass marker: ${lock.why}, so this is not a build runner's pass)`);
  process.argv = [...process.argv.slice(0, 2), 'status', ...process.argv.slice(3), '--status', DISPLAY[BUILDING], '--if-status', now];
  console.error(`claiming ${task} out of "${now}" (guarded on that exact status)`);
  cmd = 'status';
}

if (cmd === 'whoami') {
  const out = await tracker.whoAmI();
  if (!out.res.ok) die('whoami', out);
  console.log(`Token valid. Acting as: ${out.json.user.username} <${out.json.user.email}> (id ${out.json.user.id})`);
  if (Number(out.json.user.id) === OPERATOR_ID) console.error("  (This is Dane's own seat, as on ClickUp. The ClickUp door stamps every comment it posts with the [machine] marker so readers can tell; on the tracker each loop signs in as its own machine actor instead.)");
  reportLimits();

} else if (cmd === 'repo-check') {
  // Read-only: the tracker project's GitHub repository field (SP-80) against
  // the githubRepo the loops use. Empty is reported, different fails.
  if (project.tracker !== 'api') {
    console.log(`repository: not checked; the "${project.tracker}" tracker has no GitHub repository field. The loops use githubRepo ${project.githubRepo}.`);
  } else {
    const out = await tracker.projectDetails();
    if (!out.res.ok || !out.json) die(`read the tracker project "${project.projectSlug}"`, out);
    if (!Object.hasOwn(out.json, 'repo')) {
      console.error(`repo-check: the tracker's answer for project "${project.projectSlug}" has no repo field at all, so this check cannot tell. Is the tracker older than SP-80?`);
      process.exit(1);
    }
    const { ok, line } = compareRepo({
      configRepo: project.githubRepo, trackerRepo: out.json.repo, slug: project.projectSlug, editUrl: projectEditUrl(filedTrackerUrl() || project.trackerUrl, project.projectSlug),
    });
    console.log(line);
    reportLimits();
    if (!ok) process.exit(1);
  }

} else if (cmd === 'lists') {
  const space = arg('space') || SPACE;
  const [folderless, folders] = await Promise.all([
    tracker.listsInSpace(space),
    tracker.foldersInSpace(space),
  ]);
  if (!folderless.res.ok || !folderless.json) die('list folderless lists', folderless);
  if (!folders.res.ok || !folders.json) die('list folders', folders);
  for (const l of folderless.json.lists) console.log(`${l.id}\t${l.name}`);
  for (const f of folders.json.folders) for (const l of f.lists || []) console.log(`${l.id}\t${f.name} / ${l.name}`);
  reportLimits();

} else if (cmd === 'queue') {
  const list = arg('list') || LOOP_QUEUE_LIST;
  const status = arg('status');
  const claimable = flag('claimable');
  if (claimable && status) {
    console.error('--claimable and --status are two different questions; pass one.');
    process.exit(2);
  }
  if (flag('unbuilt') && !status) {
    console.error('--unbuilt goes with --status: it drops built tickets from one status\'s list.');
    process.exit(2);
  }
  if (flag('not-given-up') && !status) {
    console.error('--not-given-up goes with --status: it drops tickets intake gave up on from one status\'s list.');
    process.exit(2);
  }
  // --claimable reads the markdown description, as claim does (waitsOnText).
  const tasks = await fetchAllTasks(list, { markdown: claimable });
  let wanted;
  if (claimable) {
    // A ticket from this (open-only) list is open; any other prerequisite
    // is read on its own, so queue and claim apply the same rule.
    const ordered = claimOrder(tasks).filter((t) => {
      if (isNoticeboard(t)) console.error(`skipped ${t.id}: a noticeboard, not work (SP-356)`);
      return !isNoticeboard(t);
    });
    const states = await prerequisiteStates(ordered, tasks.map((t) => t.id));
    // Waits on: loops among the open tickets (SP-476): the oldest in each
    // goes first, and each loop is named once, as claim names it.
    const loops = findWaitsOnLoops(loopNodes(tasks));
    for (const loop of loops) console.error(loopLine(loop));
    const releases = loopReleases(loops);
    wanted = ordered.filter((t) => {
      const held = holdReasons(t, (id) => states.get(id), { releasedFrom: releases.get(String(t.id).toLowerCase()) });
      if (held.reasons.length) console.error(`skipped ${t.id}: ${held.reasons.join('; ')}`);
      return !held.reasons.length;
    });
    // Same files as work in flight (SP-351). With --note-holds (the build
    // lane), a held ticket is told once which tickets and files hold it.
    const files = await sharedFileHolds(wanted, tasks);
    if (files.skipped) console.error(`same-file check NOT applied this time: ${files.skipped}`);
    else {
      const kept = [];
      for (const t of wanted) {
        const hold = files.holds.get(t.id);
        if (hold.applies && !hold.source && hold.inFlight) console.error(`note ${t.id}: names no files it will change; write them before claiming (npm run clickup -- likely-files --task ${t.id} --files ...)`);
        if (!hold.holders.length) { kept.push(t); continue; }
        console.error(`skipped ${t.id}: ${holdReason(hold.holders)}`);
        if (!flag('note-holds')) continue;
        const read = await readCommentsOrProblem(t.id);
        if (read.problem) { console.error(`  ${t.id}: its comments could not be read (${read.problem}), so no hold note was written; the next pass tries again.`); continue; }
        if (!holdNoteDue(read.comments, hold.holders)) continue;
        // Not postComment: it ends the command on a failed write, and one
        // note that did not land must not stop the queue being listed.
        const posted = await tracker.postComment(t.id, { comment_text: holdNote(hold.holders) });
        const noteId = String(posted.json?.id ?? '');
        const back = posted.res.ok ? await readCommentsOrProblem(t.id) : null;
        if (back?.comments?.some((c) => String(c.id) === noteId && String(c.comment_text || '').trim())) console.error(`  ${t.id}: hold note ${noteId} written and read back.`);
        else console.error(`  ${t.id}: the hold note did NOT land (${posted.res.ok ? (back?.problem || 'not found on the ticket when read back') : `HTTP ${posted.res.status}`}); the next pass tries again.`);
      }
      wanted = kept;
    }
  } else {
    wanted = status ? tasks.filter((t) => (t.status?.status ?? '').toLowerCase() === status.toLowerCase()) : tasks.slice();
    wanted.sort(compareWithinStatus);
    if (flag('unbuilt') || flag('not-given-up')) {
      // --unbuilt: a ticket a loop sign-in already opened a pull request for
      // is built work (a builder job's ticket): leave it out. --not-given-up
      // (SP-724): leave out one loop-intake gave up on, by the skill's own
      // step 1 rule (lib/givenUp.mjs). Each ticket's comments are read once.
      // Comments that cannot be read keep the ticket, so a real request is
      // never hidden.
      const kept = [];
      for (const t of wanted) {
        const read = await readCommentsOrProblem(t.id);
        if (read.problem) {
          console.error(`kept ${t.id}: its comments could not be read (${read.problem}), so it is not known to be ${flag('unbuilt') ? 'built' : 'given up on'}`);
          kept.push(t);
          continue;
        }
        const pr = flag('unbuilt') ? findPullRequest(read.comments) : null;
        if (pr) { console.error(`skipped ${t.id}: already built, PR opened: ${pr.url}`); continue; }
        if (flag('not-given-up') && isGivenUp(read.comments, OPERATOR_ID)) { console.error(`skipped ${t.id}: loop-intake gave up on it`); continue; }
        kept.push(t);
      }
      wanted = kept;
    }
  }
  for (const t of wanted) {
    const created = new Date(Number(t.date_created)).toISOString().slice(0, 10);
    console.log([t.id, t.status?.status ?? '?', t.priority?.priority ?? 'none', created, t.name].join('\t'));
  }
  const scope = claimable ? ` claimable by loop-build (${CLAIMABLE_BY_BUILD.join(' then ')})` : (status ? ` with status "${status}"` : '');
  console.error(`${wanted.length} task(s)${scope} in list ${list} (first line is the one to take)`);
  if (claimable && wanted.length) console.error(`  claim it: npm run clickup -- claim --task ${wanted[0].id}`);
  reportLimits();

} else if (cmd === 'stale-worktrees') {
  // Which worktrees under .claude/worktrees/ can go? (SP-421, lib/staleWorktrees.js
  // decides.) Plain, it is READ-ONLY: git and gh only list and read. With
  // --remove (SP-434) it clears the clean STALE ones, in the one marked part
  // at the end, and nowhere else. Never a tracker write. Pull requests come
  // from ONE `gh pr list --state all`, never one call per branch; a ticket is
  // read only for an open pull request, and each ticket once.
  const removing = flag('remove');
  const dryRun = flag('dry-run');
  if (dryRun && !removing) {
    console.error('--dry-run goes with --remove: stale-worktrees --remove --dry-run');
    process.exit(2);
  }
  const listed = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: GIT_CWD, encoding: 'utf8' });
  if (listed.status !== 0) {
    console.log(`the worktrees could not be listed: ${String(listed.stderr || '').trim().split('\n')[0] || 'git worktree list failed'}`);
    process.exit(1);
  }
  const prsOut = gh(['pr', 'list', '--repo', project.githubRepo, '--state', 'all', '--json', 'number,state,headRefName,headRefOid,body', '--limit', '5000']);
  let prs = null;
  if (prsOut.ok) { try { prs = JSON.parse(prsOut.stdout); } catch { prs = null; } }
  if (!Array.isArray(prs)) {
    console.log(`the pull requests for ${project.githubRepo} could not be listed: ${ghFailure(prsOut)}`);
    process.exit(1);
  }
  // Which branches reached the remote: one reading, not one per worktree.
  const refs = spawnSync('git', ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/'], { cwd: GIT_CWD, encoding: 'utf8' });
  const remote = refs.status === 0
    ? new Set(String(refs.stdout).split('\n').filter(Boolean).map((r) => r.replace(/^refs\/remotes\/origin\//, '')))
    : null;
  if (!remote) console.error('  (the remote branches could not be listed, so every branch reads "not pushed")');
  // Which local branches' commits are already on the remote's main: one reading.
  const merged = spawnSync('git', ['branch', '--merged', 'origin/main', '--format=%(refname:short)'], { cwd: GIT_CWD, encoding: 'utf8' });
  const onMainBranches = merged.status === 0 ? new Set(String(merged.stdout).split('\n').filter(Boolean)) : null;
  if (!onMainBranches) console.error('  (the branches already on main could not be listed, so none reads as on main)');
  const onMain = (e) => {
    if (e.branch) return Boolean(onMainBranches?.has(e.branch));
    return Boolean(e.head) && spawnSync('git', ['merge-base', '--is-ancestor', e.head, 'origin/main'], { cwd: GIT_CWD }).status === 0;
  };
  const tickets = new Map();
  const ticketFor = async (id, again = false) => {
    const key = id.toLowerCase();
    if (again || !tickets.has(key)) {
      let reading;
      try {
        const out = await tracker.getTask(id);
        reading = out.res.ok && out.json?.status ? { id, status: out.json.status } : { id, problem: `HTTP ${out.res.status}` };
      } catch (err) {
        reading = { id, problem: err.message };
      }
      tickets.set(key, reading);
    }
    return tickets.get(key);
  };
  // The worktree this command runs from is never removed (it is a pass's own).
  const here = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  const realOf = (p) => { try { return realpathSync(p); } catch { return String(p); } };
  const herePath = here.status === 0 ? realOf(String(here.stdout).trim()) : '';
  // When a worktree was made or git last moved it (SP-444): the newest of its
  // `.git` file's birth (written by `git worktree add`) and its own reflog,
  // logs/HEAD in its admin folder, which a commit, merge or checkout in it
  // appends to. Never its index: any `git status` rewrites that. NaN when the
  // `.git` file cannot be read; removalPlan() keeps a worktree it cannot date.
  const touchedAt = (p) => {
    let made;
    let gitdir;
    try {
      const st = statSync(joinPath(p, '.git'));
      made = st.birthtimeMs || st.mtimeMs;
      gitdir = /^gitdir: (.+)$/m.exec(readFileSync(joinPath(p, '.git'), 'utf8'))?.[1]?.trim();
    } catch { return NaN; }
    if (!Number.isFinite(made)) return NaN;
    if (!gitdir) return made;
    try { return Math.max(made, statSync(joinPath(resolvePath(p, gitdir), 'logs', 'HEAD')).mtimeMs); } catch { return made; }
  };
  const read = [];
  for (const e of passWorktrees(parseWorktreeList(listed.stdout))) {
    const files = readFiles(e.path);
    // Files git could not list count as uncommitted edits: never removed on a reading not taken.
    // Files a tool wrote by itself, proven by content, do not count (SP-808).
    const split = files ? splitToolFiles(e.path, files) : null;
    const dirty = !files || split.rest.length > 0;
    const w = { ...e, pushed: Boolean(e.branch) && Boolean(remote?.has(e.branch)), dirty: removing ? dirty : Boolean(files) && dirty, unread: !files, changed: split?.rest[0] || '', toolFiles: split?.tool || [], ignoredFiles: files?.ignored ?? null, onMain: onMain(e), self: Boolean(herePath) && realOf(e.path) === herePath, touchedMs: removing ? touchedAt(e.path) : NaN };
    // A review checkout that is only clean merges of main onto a pull request's
    // head belongs to that pull request (SP-662).
    w.base = baseUnderCleanMerges(GIT_CWD, e.head, (c) => prs.some((p) => p && p.headRefOid === c));
    const pr = prForBranch(prs, e) || (w.base !== e.head ? prForBranch(prs, { branch: '', head: w.base }) : null);
    const id = pr ? findTicketId(pr.body) : '';
    // A finished pull request settles the flag on its own; its ticket is named, not read.
    const ticket = id && String(pr.state).toUpperCase() === 'OPEN' ? await ticketFor(id) : { id, unread: Boolean(id) };
    read.push({ w, pr, ticket, verdict: worktreeFlag(w, pr, ticket) });
  }
  if (!removing) {
    for (const r of read) console.log(worktreeLine(r.w, r.pr, r.ticket, r.verdict));
    console.log(countLine(read.map((r) => r.verdict.flag)));
    reportLimits();
    process.exit(0);
  }
  // ── --remove from here on (SP-434): the only part of this command that deletes.
  // `git worktree remove` without --force, so git itself refuses a worktree
  // with edits; `git branch -D` only for a finished pull request, local only.
  // Never prune, never a remote branch. A refusal is a FAILED line, the rest
  // still run, and the exit is 1.
  // A finished pull request's branch goes only when nothing on it is anywhere
  // but that pull request's head or main: `rev-list` counting what is on the
  // branch tip and in neither. Not read (git could not tell) keeps the branch.
  const tipInPr = (w, pr) => {
    const state = pr ? String(pr.state || '').toUpperCase() : '';
    if (!w.branch || !w.head || !pr?.headRefOid || (state !== 'MERGED' && state !== 'CLOSED')) return null;
    const extra = spawnSync('git', ['rev-list', '--count', w.head, `^${pr.headRefOid}`, '^origin/main'], { cwd: GIT_CWD, encoding: 'utf8' });
    if (extra.status !== 0) return null;
    return String(extra.stdout).trim() === '0';
  };
  const tally = { removed: 0, kept: 0, failed: 0, kb: 0, unmeasured: 0 };
  const rebuildable = project.rebuildableIgnored;
  const notChecked = new Set();
  const gonePaths = new Set();
  const programs = readPrograms();
  const measured = (kb) => { if (kb === null) tally.unmeasured += 1; else tally.kb += kb; };
  for (const r of read) {
    const merged = String(r.pr?.state || '').toUpperCase() === 'MERGED';
    const facts = {};
    // The pull request's head is fetched inside missingFromGitHub, so it runs before tipInPr reads it.
    if (merged) facts.missing = missingFromGitHub(GIT_CWD, r.w.base, r.pr);
    facts.tipInPr = tipInPr({ ...r.w, head: r.w.base }, r.pr);
    // A project with no list keeps today's behaviour for ignored files, named below.
    const ignoredOf = (list) => (rebuildable === null ? [] : list && offList(list, rebuildable));
    if (merged) facts.ignored = ignoredOf(r.w.ignoredFiles);
    if (merged || r.w.toolFiles.length) facts.program = programBlocking(programs, realOf(r.w.path));
    let plan = removalPlan({ ...r.w, ...facts }, r.pr, r.verdict);
    const folder = folderName(r.w.path);
    if (plan.remove && !dryRun) {
      // The readings above are old by now: read this folder's files and the programs again, just before it goes.
      const fresh = readFiles(r.w.path);
      const freshSplit = fresh ? splitToolFiles(r.w.path, fresh) : null;
      const again = { ...r.w, ...facts, unread: !fresh, dirty: !fresh || freshSplit.rest.length > 0, changed: freshSplit?.rest[0] || '', toolFiles: freshSplit?.tool || [] };
      if (merged) again.ignored = ignoredOf(fresh?.ignored ?? null);
      if (merged || again.toolFiles.length) again.program = programBlocking(readPrograms(), realOf(r.w.path));
      plan = removalPlan(again, r.pr, r.verdict);
      // Set the tool-written files aside, so the ordinary `git worktree remove` (never forced) can run.
      if (plan.remove && plan.toolFiles.length) {
        const bad = setAside(r.w.path, again.toolFiles);
        if (bad) { tally.failed += 1; console.log(failedLine(folder, bad, 'tool-written files')); continue; }
      }
    }
    if (!plan.remove) { tally.kept += 1; console.log(removalLine(folder, plan, dryRun)); continue; }
    if (merged && rebuildable === null) for (const f of offList(r.w.ignoredFiles || [], [])) notChecked.add(f);
    const kb = folderKb(r.w.path);
    if (dryRun) { tally.removed += 1; measured(kb); console.log(removalLine(folder, plan, true)); continue; }
    const gone = spawnSync('git', ['worktree', 'remove', r.w.path], { cwd: GIT_CWD, encoding: 'utf8' });
    if (gone.status !== 0) { tally.failed += 1; console.log(failedLine(folder, gone.stderr || gone.error?.message)); continue; }
    measured(kb);
    if (plan.deleteBranch) {
      const cut = spawnSync('git', ['branch', '-D', plan.branch], { cwd: GIT_CWD, encoding: 'utf8' });
      if (cut.status !== 0) { tally.failed += 1; console.log(failedLine(folder, cut.stderr || cut.error?.message, `removed, but branch ${plan.branch} was not deleted`)); continue; }
    }
    tally.removed += 1;
    gonePaths.add(r.w.path);
    console.log(removalLine(folder, plan, false));
  }
  // ── Slimming (SP-812): below the disk manager's first level only, the
  // worktrees that stay lose their installed packages and build output
  // (lib/slimWorktrees.js decides; worktreeFacts.mjs slimFolders deletes).
  let slimLine = '';
  let slimFailed = 0;
  // --no-slim: a project whose lanes run their own copy of the loop, whose skills do not reinstall packages in a reused worktree (the relay's sweep passes it).
  if (flag('no-slim')) console.log('packages: not cleared, this project runs its own copy of the loop and may not reinstall them');
  else {
    const { readDiskSpace } = await import('./heartbeat.mjs');
    const { default: diskHold } = await import('../lib/diskHold.js');
    let limitsRead;
    try {
      // One disk, one set of limits: the tracker's home project's page (as pause-check does).
      const homeSlug = (() => { try { return loadProjectConfig({ project: SPIRALITY_ROOT }).projectSlug; } catch { return null; } })();
      const out = await tracker.pipelineSettings(homeSlug && homeSlug !== project.projectSlug ? homeSlug : undefined);
      limitsRead = out.unsupported ? { ok: false, why: out.json?.err || 'unsupported' } : !out.res.ok ? { ok: false, why: `HTTP ${out.res.status}` } : { ok: true, text: (out.json.controls || []).map((c) => `${c.key}=${c.value}`).join('\n') };
    } catch (err) { limitsRead = { ok: false, why: err.message }; }
    const limits = diskHold.holdLimitsFrom(limitsRead);
    // SPIRALITY_DISK_FREE_GB stands in for the real reading, as in pause-check (tests and trials).
    const stood = Number(process.env.SPIRALITY_DISK_FREE_GB);
    const standIn = Boolean(process.env.SPIRALITY_DISK_FREE_GB) && Number.isFinite(stood) && stood >= 0;
    const freeNow = () => {
      if (standIn) return stood * diskHold.GB_BYTES;
      const rd = readDiskSpace(GIT_CWD);
      return rd.ok ? rd.freeBytes : null;
    };
    const limitBytes = limits.cleanGb * diskHold.GB_BYTES;
    const first = freeNow();
    if (first === null) console.log('packages: not cleared, free space could not be read');
    else if (first >= limitBytes) console.log(`packages: not cleared, ${(first / diskHold.GB_BYTES).toFixed(1)} GB free is not below ${limits.cleanGb} GB`);
    else {
      const idleNow = Date.now();
      const entries = [];
      const slimmable = (p) => onSlimList(p, project.slimmableFolders ?? []);
      // Everything slimPlan needs, read now. `ticket` is the reading to use: the one taken at the start for the first plan, a fresh one just before a deletion.
      const factsFor = (r, ticket, programsNow) => {
        const fresh = readFiles(r.w.path);
        const touchedMs = r.w.touchedMs;
        return {
          self: r.w.self, locked: r.w.locked, unread: !fresh, ignored: fresh?.ignored ?? null, touchedMs,
          newestEditMs: fresh ? newestEditMs(r.w.path, fresh.changed) : NaN,
          program: programBlocking(programsNow, realOf(r.w.path)),
          hasPr: Boolean(r.pr),
          ticketId: ticket?.id || '',
          // A pull request that is finished is named, not read (`unread` then only means that): it may be slimmed. A ticket that could not be read (`problem`) keeps the folder.
          ticketProblem: Boolean(ticket?.problem),
          ticketStatus: ticket && !ticket.problem && !ticket.unread ? statusOf(ticket) : '',
        };
      };
      const planFor = (r, w, nowMs) => slimPlan(w, { nowMs, isRebuildable: slimmable, mtimeOf: (f) => folderWrittenMs(r.w.path, f) });
      const byPath = new Map();
      for (const r of read) {
        if (gonePaths.has(r.w.path)) continue;
        byPath.set(r.w.path, r);
        const touchedMs = r.w.touchedMs;
        entries.push({ folder: folderName(r.w.path), path: r.w.path, touchedMs: Number.isFinite(touchedMs) ? touchedMs : 0, plan: planFor(r, factsFor(r, r.ticket, programs), idleNow) });
      }
      // The whole pass keeps inside the relay's 900 seconds: it stops starting new worktrees at 600 seconds from the command's start (the removals before it count).
      const budgetMs = Math.max(1, Number(process.env.SPIRALITY_SLIM_BUDGET_SECONDS) || 600) * 1000;
      const result = await runSlim({
        entries, freeBytes: freeNow, stopAtBytes: limitBytes, dryRun,
        deadlineMs: Date.now() - process.uptime() * 1000 + budgetMs,
        slim: async (e) => {
          // Everything is read again just before the folders go: the ticket, the last-used time, the files and the programs (a pass may have taken the folder up since the first reading).
          const r = byPath.get(e.path);
          const ticketNow = r.ticket?.id && String(r.pr?.state).toUpperCase() === 'OPEN' ? await ticketFor(r.ticket.id, true) : r.ticket;
          const again = { ...r, w: { ...r.w, touchedMs: touchedAt(e.path) } };
          const replan = planFor(again, factsFor(again, ticketNow, readPrograms()), Date.now());
          if (!replan.slim) return { kept: `read again just before deleting: ${replan.why}` };
          return slimFolders(e.path, replan.folders);
        },
      });
      for (const l of result.lines) console.log(l);
      slimFailed = result.failed;
      slimLine = slimCountLine(result, dryRun);
    }
  }
  if (notChecked.size) {
    const names = [...notChecked].sort();
    console.log(`ignored files were not checked (the manifest has no rebuildableIgnored list): ${names.slice(0, 20).join(', ')}${names.length > 20 ? ` and ${names.length - 20} more` : ''}`);
  }
  if (slimLine) console.log(slimLine);
  console.log(removalCountLine(tally, dryRun));
  reportLimits();
  process.exit(tally.failed || slimFailed ? 1 : 0);

} else if (cmd === 'pass-reconcile') {
  // THE FIRST THING A LOOP-BUILD PASS DOES (SP-101; StarCaster's command of
  // the same name, task 86bbtmbpc). A build pass that dies leaves its ticket
  // in Building, which no loop claims from. Nothing in a killed session runs
  // again, so the repair is done by the next pass: the claim left a marker
  // (lib/passClaim.js), and only a claim under the build runner writes one.
  // Run once, BEFORE this pass claims: after, the marker is this pass's own.
  const file = passMarkerPath();
  const marker = passClaim.readMarker(file);
  const lock = buildLock();
  console.error(`build lock ${lock.dir}: ${lock.state} (${lock.why})`);

  let status = '';
  let seen = null;
  if (marker.found && marker.record) {
    // An unreadable status is NOT a hand-back: moving a ticket on a reading
    // not taken is how a live build gets yanked out from under its pass.
    seen = await readTaskOrNull(marker.record.task);
    if (seen) status = statusOf(seen);
  }
  // The pass seat's inference (a new pass means the old one ended) holds only
  // under the runner, or with no runner at all; seatGate refuses it otherwise.
  const decision = seatGate(lock, marker)
    || passClaim.reconcileDecision({ marker, status, trigger: passClaim.TRIGGER_PASS });
  let ok = true;
  let destination = '';

  if (decision.action === 'handback') {
    const task = decision.task;
    const read = await readCommentsOrProblem(task);
    const dest = handbackDestination(read.problem ? null : Boolean(findPullRequest(read.comments)));
    destination = dest.status;
    // Guarded on Building: a ticket that moved since the read is not moved again.
    const out = await tracker.updateTask(task, {
      status: dest.status,
      assignees: { add: [], rem: (seen.assignees || []).map((a) => a.id) },
    }, { ifStatus: DISPLAY[BUILDING] });
    const now = out.json?.status?.status ?? '';
    if (out.moved || !out.res.ok || now.toLowerCase() !== dest.status.toLowerCase()) {
      ok = false;
      console.error(`  ${task}: NOT moved (${out.moved ? 'it moved underneath this pass' : out.res.ok ? `the write came back "${now || '?'}"` : `HTTP ${out.res.status}`}). The marker stays, so the next pass tries again.`);
    } else {
      const worktrees = listWorktrees();
      if (worktrees.problem) console.error(`  the worktrees could not be listed (${worktrees.problem}); the note says so`);
      const claimedMs = Date.parse(marker.record.at);
      const leftovers = Number.isFinite(claimedMs) ? leftoverWorktrees(worktrees.worktrees, { claimedMs }) : [];
      const text = handbackNote({ when: Number.isFinite(claimedMs) ? clock(claimedMs) : '', destination: dest, leftovers, unlisted: worktrees.problem || '' });
      const posted = await tracker.postComment(task, { comment_text: text });
      const id = String(posted.json?.id ?? '');
      const back = posted.res.ok ? await readCommentsOrProblem(task) : { problem: `HTTP ${posted.res.status}` };
      if (back.problem || !back.comments.some((c) => String(c.id) === id && String(c.comment_text || '').trim())) {
        // The move stuck, so the marker is spent; the missing note is the failure.
        console.error(`  ${task}: moved to ${dest.status}, but its note did NOT save (${back.problem || `comment ${id || '(no id)'} not found on read-back`}).`);
        try { unlinkSync(file); } catch { /* it reads as resolved next pass */ }
        console.log(passClaim.reconcileMessage(decision, { destination }));
        process.exit(1);
      }
      console.error(`  ${task}: note ${id} read back`);
    }
  }

  // Removed for every outcome that RESOLVED it, kept for every one that did
  // not: a failure is retried next pass, an unreadable marker stays for a person.
  if (decision.action === 'resolved' || (decision.action === 'handback' && ok)) {
    try { unlinkSync(file); } catch { /* it will read as resolved next pass */ }
  }
  console.log(passClaim.reconcileMessage(decision, { destination }));
  reportLimits();
  process.exit(passClaim.reconcileExitCode({ action: decision.action, ok }));

} else if (cmd === 'pass-timeout') {
  // A PASS THE TIME LIMIT STOPPED (SP-455; lib/passTimeout.js). The runner
  // calls this after run_with_time_limit.sh exits 124, with the process
  // snapshot it took. The ticket the pass held gets a note naming what was
  // running; the second stop since its last pull request goes to the operator
  // with the card instead of back to the claim line. The ticket is the one
  // the claim marker names, and only while it is still in Building: no
  // marker, another lane's, or a ticket already handed on, and nothing is
  // written. The runner ignores the exit code and logs what this prints.
  const skill = arg('pass'), limitArg = arg('limit'), snapshotFile = arg('snapshot');
  if (!skill || !limitArg) usage();
  const limitSeconds = Number(limitArg);
  if (!Number.isFinite(limitSeconds) || limitSeconds <= 0) { console.error(`--limit must be a number of seconds, got "${limitArg}". Nothing was written.`); process.exit(2); }
  const marker = passClaim.readMarker(passMarkerPath());
  if (!marker.found) { console.log(`pass-timeout: no ticket was held (no claim marker), so nothing was written.`); process.exit(0); }
  if (!marker.record) { console.error(`pass-timeout: the claim marker could not be read (${marker.why}). Nothing was written; pass-reconcile reports it.`); process.exit(1); }
  if (marker.record.skill !== skill) { console.log(`pass-timeout: no ticket was held by /${skill} (the claim marker is /${marker.record.skill || '?'}'s), so nothing was written.`); process.exit(0); }
  const task = marker.record.task;
  const seen = await readTaskOrNull(task);
  if (!seen) { console.error(`pass-timeout: step "read the ticket" FAILED for ${task}. Nothing was written.`); process.exit(1); }
  if (statusOf(seen) !== BUILDING) { console.log(`pass-timeout: ${task} is "${seen.status?.status ?? '?'}", not ${DISPLAY[BUILDING]}: the pass had handed it on, so nothing was written.`); process.exit(0); }

  let text = null;
  let why = '';
  if (!snapshotFile) why = 'the runner named no snapshot file';
  else {
    try { text = readFileSync(snapshotFile, 'utf8'); } catch (err) { why = `the snapshot file could not be read (${err?.code || err?.message || err})`; }
  }
  const rows = passTimeout.blankRows(passTimeout.parseSnapshot(text ?? ''));
  if (text !== null && !rows.length) why = 'the snapshot of its processes was empty (nothing was running, or the process list could not be taken)';
  const stuck = rows.length ? passTimeout.describeStuck(rows) : passTimeout.unknownStuck(why);

  const before = await readCommentsOrProblem(task);
  if (before.problem) { console.error(`pass-timeout: step "read the comments" FAILED for ${task} (${before.problem}), so this stop cannot be counted. Nothing was written.`); process.exit(1); }
  const decision = passTimeout.timeoutDecision(passTimeout.priorTimeouts(before.comments));
  const at = clock(Date.now());
  const note = passTimeout.timeoutNote({ skill, limitSeconds, at, rows, stuck, decision });
  const posted = await tracker.postComment(task, { comment_text: note });
  const noteId = String(posted.json?.id ?? '');
  const back = posted.res.ok ? await readCommentsOrProblem(task) : { problem: `HTTP ${posted.res.status}` };
  if (back.problem || !back.comments.some((c) => String(c.id) === noteId && String(c.comment_text || '').trim().startsWith(passTimeout.TIMEOUT_MARK))) {
    console.error(`pass-timeout: step "post the time-out note" FAILED on ${task} (${back.problem || `comment ${noteId || '(no id)'} not found on read-back`}).`);
    process.exit(1);
  }
  console.log(`pass-timeout: ${task} note ${noteId} posted (read back): stop ${decision.stop}, ${passTimeout.stuckSentence(stuck)}.`);
  if (!decision.escalate) { reportLimits(); process.exit(0); }

  // The second stop: the card, through `ask`'s own checks, then the move,
  // guarded on Building so a ticket that moved since the read is left alone.
  let card, commentBody;
  try {
    ({ card, comment: commentBody } = buildCard(passTimeout.escalationCard({ skill, limitSeconds, stuck, decision, at })));
  } catch (err) { console.error(`pass-timeout: step "build the card" FAILED (${err.message}). ${task} stays in ${DISPLAY[BUILDING]}.`); process.exit(1); }
  const cardPost = await tracker.postComment(task, { comment: commentBody });
  const cardId = String(cardPost.json?.id ?? '');
  const cardBack = cardPost.res.ok ? await readCommentsOrProblem(task) : { problem: `HTTP ${cardPost.res.status}` };
  const stored = cardBack.problem ? null : cardBack.comments.find((c) => String(c.id) === cardId);
  const lost = stored ? cardSurvived(card, stored.comment_text) : (cardBack.problem || `comment ${cardId || '(no id)'} not found on read-back`);
  if (lost) { console.error(`pass-timeout: step "post the card" FAILED on ${task} (${lost}). The status has NOT moved.`); process.exit(1); }
  const status = DISPLAY[NEEDS_YOUR_INPUT];
  const moved = await tracker.updateTask(task, { status, assignees: { add: [OPERATOR_ID], rem: [] } }, { ifStatus: DISPLAY[BUILDING] });
  const now = moved.json?.status?.status ?? '';
  if (moved.moved || !moved.res.ok || statusOf(now) !== NEEDS_YOUR_INPUT) {
    console.error(`pass-timeout: step "move to ${status}" FAILED on ${task} (${moved.moved ? 'it moved underneath this command' : moved.res.ok ? `the write came back "${now || '?'}"` : `HTTP ${moved.res.status}`}). Card ${cardId} is on the ticket.`);
    process.exit(1);
  }
  const after = await readTaskOrNull(task);
  if (!after || statusOf(after) !== NEEDS_YOUR_INPUT || !(after.assignees || []).some((a) => a.id === OPERATOR_ID)) {
    console.error(`pass-timeout: step "read back the move" FAILED on ${task} (${after ? `it reads "${after.status?.status ?? '?'}", assigned: ${assigneeNames(after)}` : 'the ticket could not be read'}). Card ${cardId} is on the ticket.`);
    process.exit(1);
  }
  console.log(`pass-timeout: ${task} card ${cardId} posted, "${DISPLAY[BUILDING]}" -> "${DISPLAY[statusOf(after)] ?? after.status.status}", assigned: ${assigneeNames(after)} (read back).`);
  clearPassMarkerFor(task, after.status.status);
  reportLimits();

} else if (cmd === 'get') {
  const task = arg('task');
  if (!task) usage();
  const t = await readTask(task);
  const comments = await readComments(task);
  const pr = findPullRequest(comments);
  console.log(`id:       ${t.id}`);
  console.log(`name:     ${t.name}`);
  console.log(`status:   ${t.status?.status ?? '?'}`);
  console.log(`priority: ${t.priority?.priority ?? 'none'}`);
  console.log(`assigned: ${assigneeNames(t)}`);
  console.log(`tags:     ${(t.tags || []).map((x) => x.name).join(', ') || '(none)'}`);
  // Its class (SP-345): only the tracker keeps one, so a ClickUp task shows none of these lines.
  if ('type' in t) {
    console.log(`type:     ${t.type ?? '(none)'}`);
    console.log(`started:  ${t.started_by ?? '(none)'}`);
    // Only a ticket filed from a Suggest Next Tasks run has this line.
    if (t.suggestion) {
      const day = new Date(t.suggestion.at).toLocaleDateString('en-US', { timeZone: 'America/Denver', month: 'short', day: 'numeric', year: 'numeric' });
      console.log(`from:     a Suggest Next Tasks run, ${day} (run ${t.suggestion.run}, suggestion ${t.suggestion.places.join(', ')})`);
    }
    console.log(`ended:    ${t.outcome ?? (t.status?.type === 'closed' ? '(none)' : '(still open)')}`);
  }
  console.log(`list:     ${t.list?.name} (${t.list?.id})`);
  console.log(`pr:       ${pr ? pr.url : '(none recorded)'}`);
  console.log(`rounds:   ${sendBackRounds(comments)} send-back(s) so far`);
  const moved = pr ? latestMainMoved(comments, pr.number) : null;
  console.log(`main:     ${moved ? `moved — newest note: PR #${moved.merged} merged, this branch ${moved.kind} (comment ${moved.commentId})` : '(no MAIN MOVED note)'}`);
  // Dane's files shape the spec and the build, so a list that could not be
  // read says so on its own line, never "(none)". It does not stop `get`:
  // every pass reads the ticket through it, and a tracker still running from
  // before attachments existed answers 404 for the list.
  const files = await readAttachments(t.id ?? task);
  if (files.unsupported) console.log('attachments: (not kept on ClickUp)');
  else if (files.problem) {
    console.log(`attachments: COULD NOT BE READ (${files.problem}); this ticket's files are unknown`);
    console.error(`\nread the attachments FAILED — ${files.problem.replace(/\.$/, '')}. The ticket may have files this pass cannot see; say so before speccing or building from it.`);
  } else if (!files.files.length) console.log('attachments: (none)');
  else for (const a of files.files) console.log(`attachments: ${attachmentLine(a)}`);
  console.log(`url:      ${t.url}`);
  console.log('---');
  console.log(t.markdown_description || t.description || '(no body)');
  reportLimits();

} else if (cmd === 'attachments') {
  const task = arg('task');
  const to = arg('to');
  if (!task || !to) usage();
  const listed = await readAttachments(task);
  if (listed.unsupported) {
    console.error(listed.problem);
    process.exit(1);
  }
  if (listed.problem) die('read the attachments', listed.out);
  if (!listed.files.length) {
    console.log(`no attachments on ${task}; nothing to save`);
    reportLimits();
    process.exit(0);
  }
  const folder = resolvePath(to);
  try {
    mkdirSync(folder, { recursive: true });
  } catch (err) {
    console.error(`could not make the folder ${folder} (${err.message}); nothing was saved.`);
    process.exit(1);
  }
  const taken = new Set();
  const failed = [];
  for (const a of listed.files) {
    const got = await tracker.downloadAttachment(task, a.id);
    if (!got.res.ok || !got.bytes) {
      failed.push(a.name);
      console.error(`NOT saved ${a.name} (attachment ${a.id}): HTTP ${got.res.status} ${got.json?.err || String(got.text || '').slice(0, 300)}`);
      continue;
    }
    if (got.bytes.length !== Number(a.size)) {
      failed.push(a.name);
      console.error(`NOT saved ${a.name} (attachment ${a.id}): ${got.bytes.length} bytes arrived, the tracker lists ${a.size}`);
      continue;
    }
    const name = freeFileName(folder, a.name, taken);
    const path = joinPath(folder, name);
    try {
      // `wx`: never over a file already there, even one made since the name was chosen.
      writeFileSync(path, got.bytes, { flag: 'wx' });
      taken.add(name);
      const onDisk = statSync(path).size;
      if (onDisk !== Number(a.size)) throw new Error(`${onDisk} bytes on disk, the tracker lists ${a.size}`);
    } catch (err) {
      failed.push(a.name);
      console.error(`NOT saved ${a.name} (attachment ${a.id}) to ${path}: ${err.message}`);
      continue;
    }
    console.log(`saved ${path} (${a.size} bytes)`);
  }
  reportLimits();
  if (failed.length) {
    console.error(`\n${failed.length} of ${listed.files.length} attachment(s) on ${task} did NOT save: ${failed.join(', ')}`);
    process.exit(1);
  }
  console.error(`${listed.files.length} attachment(s) on ${task} saved to ${folder}`);

} else if (cmd === 'title-examples') {
  // The titles the operator changed (SP-827): the task-title skill sends
  // every pass that names a ticket here first, to learn his wording.
  const listed = await tracker.listTitleExamples();
  if (listed.unsupported) {
    console.error(listed.json?.err || 'this tracker keeps no title examples');
    process.exit(1);
  }
  if (!listed.res.ok) die('read the title examples', listed);
  const { exampleLines } = await import('../tracker/titleSuggest.mjs');
  const lines = exampleLines(listed.json.examples);
  console.log(lines.length ? lines.join('\n') : 'title-examples: (none)');
  reportLimits();

} else if (cmd === 'context-docs') {
  // The project's Context Documents (the tracker's Docs page): listed, or
  // saved into a folder for the pass to read before it starts (SP-501).
  const to = arg('to');
  if (flag('to') && (!to || to.startsWith('--'))) {
    console.error('context-docs: --to needs a folder after it; nothing was listed or saved.');
    process.exit(1);
  }
  const listed = await tracker.listProjectDocs();
  if (listed.unsupported) {
    console.error(listed.json?.err || 'this tracker keeps no context documents');
    process.exit(1);
  }
  if (!listed.res.ok) die('read the context documents', listed);
  const docs = listed.json.docs;
  if (!to) {
    if (!docs.length) console.log('context-docs: (none)');
    for (const d of docs) console.log(`context-doc: ${d.name} (${d.size} bytes, doc ${d.id})`);
    reportLimits();
    process.exit(0);
  }
  if (!docs.length) {
    console.log('context-docs: (none); nothing to save');
    reportLimits();
    process.exit(0);
  }
  const folder = resolvePath(to);
  try {
    mkdirSync(folder, { recursive: true });
  } catch (err) {
    console.error(`could not make the folder ${folder} (${err.message}); nothing was saved.`);
    process.exit(1);
  }
  const taken = new Set();
  const failed = [];
  for (const d of docs) {
    const got = await tracker.downloadProjectDoc(d.id);
    if (!got.res.ok || !got.bytes) {
      failed.push(d.name);
      console.error(`NOT saved ${d.name} (doc ${d.id}): HTTP ${got.res.status} ${got.json?.err || String(got.text || '').slice(0, 300)}`);
      continue;
    }
    if (got.bytes.length !== Number(d.size)) {
      failed.push(d.name);
      console.error(`NOT saved ${d.name} (doc ${d.id}): ${got.bytes.length} bytes arrived, the tracker lists ${d.size}`);
      continue;
    }
    const name = freeFileName(folder, d.name, taken, 'context-doc');
    const path = joinPath(folder, name);
    try {
      writeFileSync(path, got.bytes, { flag: 'wx' });
      taken.add(name);
      const onDisk = statSync(path).size;
      if (onDisk !== Number(d.size)) throw new Error(`${onDisk} bytes on disk, the tracker lists ${d.size}`);
    } catch (err) {
      failed.push(d.name);
      console.error(`NOT saved ${d.name} (doc ${d.id}) to ${path}: ${err.message}`);
      continue;
    }
    console.log(`saved ${path} (${d.size} bytes)`);
  }
  reportLimits();
  if (failed.length) {
    console.error(`\n${failed.length} of ${docs.length} context document(s) did NOT save: ${failed.join(', ')}`);
    process.exit(1);
  }
  console.error(`${docs.length} context document(s) saved to ${folder}`);

} else if (cmd === 'task-name') {
  const task = arg('task');
  if (!task) usage();
  const t = await readTask(task);
  const name = String(t.name ?? '');
  if (!name.trim()) { console.error(`Task ${task} has an empty name.`); process.exit(1); }
  process.stdout.write(`${name}\n`);

} else if (cmd === 'move') {
  // Take a ticket into another project with all it carries (the buses' Team
  // chat tickets into their own projects). The tracker does the move in one
  // transaction; this reads the ticket before and after, and the comment
  // count must match, else the move is reported as failed (rule 5).
  const task = arg('task');
  const to = arg('to');
  if (!task || !to) usage();
  const refuse = (why) => { console.error(`move: refused — ${why}`); reportLimits(); process.exit(2); };
  const fail = (why) => { console.error(`move FAILED — ${why}`); reportLimits(); process.exit(1); };
  const before = await tracker.ticketRecord(task);
  if (!before.res.ok) {
    if (before.unsupported) refuse(before.json.err);
    die(`read ${task}`, before);
  }
  if (!Array.isArray(before.json?.comments)) fail(`the tracker answered ${task} without its comments, so the move could not be checked; nothing was moved.`);
  if (before.json.project === to) refuse(`${before.json.id} is already in project "${to}"; nothing was moved.`);
  const want = before.json.comments.length;
  const out = await tracker.moveTicket(before.json.id, to);
  if (!out.res.ok) {
    if (out.res.status >= 400 && out.res.status < 500) refuse(`${out.json?.err || out.text} (HTTP ${out.res.status}); nothing was moved.`);
    die(`move ${task} to ${to}`, out);
  }
  const newId = out.json?.ticket?.id;
  if (!newId) fail(`the tracker answered the move of ${task} without the new id; read ${task} to see where it is.`);
  const back = await tracker.ticketRecord(newId);
  if (!back.res.ok || !Array.isArray(back.json?.comments)) fail(`the tracker said ${task} is now ${newId}, but reading ${newId} back failed (HTTP ${back.res.status}); treat the move as unchecked.`);
  const got = back.json.comments.length;
  if (back.json.id !== newId || back.json.project !== to) fail(`${newId} read back as ${back.json.id} in project "${back.json.project}", not in "${to}".`);
  if (got !== want) fail(`${task} had ${want} comment(s); ${newId} reads back with ${got}.`);
  const old = await tracker.ticketRecord(task);
  if (!old.res.ok || old.json?.id !== newId) fail(`${newId} read back whole, but the old id ${task} does not open it (HTTP ${old.res.status}${old.json?.id ? `, it opens ${old.json.id}` : ''}).`);
  console.log(`${before.json.id}\t${newId}`);
  console.error(`Moved ${before.json.id} to ${newId} in ${to} with its ${got} comment(s), verified by reading it back; ${task} still opens it.`);
  if (out.json.addedTags?.length) console.error(`  tag(s) made in ${to}: ${out.json.addedTags.join(', ')}`);
  if (out.json.droppedTopics?.length) console.error(`  topic(s) left behind (a topic belongs to its own project): ${out.json.droppedTopics.join(', ')}`);
  reportLimits();

} else if (cmd === 'comments') {
  const task = arg('task');
  if (!task) usage();
  const comments = newestFirst(await readComments(task)).reverse();
  if (flag('json')) {
    console.log(JSON.stringify(comments.map((c) => ticketsJson.commentJson(c, { operatorId: OPERATOR_ID })), null, 2));
    console.error(`${comments.length} comment(s) on task ${task}`);
    reportLimits();
  } else {
    for (const c of comments) {
      const who = isMachineAuthored(c) ? `${c.user?.username ?? '?'} [machine]` : (c.user?.username ?? '?');
      console.log(`[${clock(c.date)} MT] ${who} (${c.user?.id ?? '?'}, comment ${c.id}):`);
      console.log(stripMachineMarker(c.comment_text) || '(empty)');
      console.log('---');
    }
    console.error(`${comments.length} comment(s) on task ${task}`);
    reportLimits();
  }

} else if (cmd === 'waiting') {
  // The verdict is waitingOnOperator's, the same module the tracker page
  // uses, so the door and the page cannot disagree (SP-217). This command
  // only does the reads: the ticket, its comments and, in his two lanes, the
  // recorded PR's live state on GitHub.
  const { waitingVerdict, verdictLine, prLabel, exitCodeFor, sweepSummary, WAITING, CANNOT_TELL } = waitingOnOperator;
  const task = arg('task');
  const tasks = task ? [await readTask(task)] : (await fetchAllTasks(LOOP_QUEUE_LIST)).filter((t) => isOperatorStatus(t.status?.status));
  const verdicts = [];
  for (const t of tasks) {
    const comments = await readComments(t.id);
    const newest = newestFirst(comments)[0];
    const assigned = (t.assignees || []).some((a) => a.id === OPERATOR_ID);
    const status = t.status?.status ?? '?';
    // GitHub is asked only in his two lanes; a machine status settles it.
    const recorded = findPullRequest(comments);
    const pr = isOperatorStatus(status) ? livePrState(recorded, project.githubRepo) : null;
    const prText = !isOperatorStatus(status) && recorded ? `PR #${recorded.number} not checked (machine status)` : prLabel(pr);
    const result = waitingVerdict({ task: t, comments, pr }, { operatorId: OPERATOR_ID });
    verdicts.push(result.verdict);
    const lastWord = newest ? `${isMachineAuthored(newest) ? 'a loop' : (newest.user?.username ?? '?')} ${clock(newest.date)} MT` : '(no comments)';
    console.log(`${t.id}\t${status}\tassigned: ${assigned ? 'Dane' : 'not Dane'}\tlast word: ${lastWord}\t${prText}\t${verdictLine(result)}\t${t.name}`);
  }
  console.error(sweepSummary({
    checked: tasks.length,
    waiting: verdicts.filter((v) => v === WAITING).length,
    cannotTell: verdicts.filter((v) => v === CANNOT_TELL).length,
    lists: task ? [] : [`list ${LOOP_QUEUE_LIST}`],
  }));
  process.exit(exitCodeFor(verdicts));

} else if (cmd === 'task') {
  const list = arg('list') || LOOP_QUEUE_LIST;
  const name = arg('name');
  const bodyFile = arg('body-file');
  if (!name || !bodyFile) usage();
  if (String(arg('priority', '')).toLowerCase() === 'urgent' && !flag('operator-asked')) {
    console.error('\nUrgent is reserved for Dane, not something an agent sets on its own. File at High or below.');
    console.error('If he explicitly asked for Urgent, add --operator-asked — your written claim, visible in the transcript.\n');
    process.exit(1);
  }
  const body = readBody(bodyFile);
  const quoted = findBlockquoteLines(body);
  if (quoted.length) {
    console.error(`The body has "> " blockquote lines (${quoted.join(', ')}). ClickUp DELETES them silently. Use a fenced block. Nothing was created.`);
    process.exit(2);
  }
  refuseBranchLinks(body, 'Nothing was created.');
  refuseUnreadableWaitsOn(body, 'Nothing was created.');
  const classWanted = classFlags('Nothing was created.');
  const tags = arg('tags') ? arg('tags').split(',').map((s) => s.trim()).filter(Boolean) : undefined;
  const boardProblem = trackerBus.noticeboardFilingProblem({ status: arg('status'), tags });
  if (boardProblem) { console.error(`task: ${boardProblem}. Nothing was created.`); process.exit(2); }
  const out = await tracker.createTask(list, {
    name,
    markdown_description: body,
    status: arg('status') || undefined,
    priority: PRIORITY[String(arg('priority', '')).toLowerCase()] || undefined,
    tags,
    ...classWanted,
  });
  if (!out.res.ok) die('create task', out);
  const id = out.json.id;
  if (arg('id-out')) writeFileSync(arg('id-out'), id);
  console.log(`\nCreated task ${id}\n  ${out.json.url}`);
  const t = await readTask(id);
  const chars = (t.description || '').length;
  console.log('\nVerified by reading the task back:');
  console.log(`  name:        ${t.name}`);
  console.log(`  list:        ${t.list?.name} (${t.list?.id})`);
  console.log(`  status:      ${t.status?.status}`);
  console.log(`  priority:    ${t.priority?.priority ?? '(none)'}`);
  console.log(`  tags:        ${(t.tags || []).map((x) => x.name).join(', ') || '(none)'}`);
  if ('type' in t) console.log(`  type:        ${t.type ?? '(none)'}; started by ${t.started_by ?? '(none)'}; ended ${t.outcome ?? '(none)'}`);
  console.log(`  description: ${chars} characters`);
  const classWrong = classMismatches(t, classWanted);
  if (classWrong.length) { console.error(`\n  CLASS DID NOT STICK: ${classWrong.join('; ')}`); process.exit(1); }
  if (tags && tags.length) {
    const landed = new Set((t.tags || []).map((x) => String(x.name || '').toLowerCase()));
    const missing = tags.filter((w) => !landed.has(w.toLowerCase()));
    if (missing.length) { console.error(`\n  TAGS DID NOT STICK: [${missing.join(', ')}]`); process.exit(1); }
  }
  if (chars === 0) { console.error('\n  BODY IS EMPTY — the description did not save. The task exists but is a shell.'); process.exit(1); }
  if (arg('status') && String(t.status?.status).toLowerCase() !== String(arg('status')).toLowerCase()) {
    console.error(`\n  STATUS DID NOT STICK: asked "${arg('status')}", got "${t.status?.status}". The list may not have that status yet (docs/CLICKUP_SETUP.md).`);
    process.exit(1);
  }
  reportLimits();

} else if (cmd === 'describe') {
  const task = arg('task'), bodyFile = arg('body-file');
  if (!task || !bodyFile) usage();
  const body = readBody(bodyFile);
  if (!body.trim()) { console.error('Refusing to replace the description with an empty body.'); process.exit(2); }
  const quoted = findBlockquoteLines(body);
  if (quoted.length) { console.error(`The body has "> " blockquote lines (${quoted.join(', ')}). ClickUp DELETES them. Nothing was written.`); process.exit(2); }
  refuseBranchLinks(body, 'Nothing was written.');
  refuseUnreadableWaitsOn(body, 'Nothing was written.');
  await refuseWaitsOnLoop(task, body, 'Nothing was written.');
  const out = await tracker.updateTask(task, { markdown_description: body });
  if (!out.res.ok) die('replace description', out);
  const t = await readTask(task);
  const chars = (t.description || '').length;
  if (chars === 0) { console.error('The description came back EMPTY after the write.'); process.exit(1); }
  console.log(`Task ${task}: description replaced (${chars} characters, read back).`);
  reportLimits();

} else if (cmd === 'rename') {
  // Change a ticket's name, read back (SP-795). Refused once a pull request is
  // recorded: its title must match the ticket's name byte for byte. A name
  // that breaks the title rule is saved as given, with a warning.
  const task = arg('task');
  if (!task) usage();
  const known = ['task', 'name'];
  const unknown = process.argv.slice(3).filter((a) => a.startsWith('--') && !known.includes(a.slice(2)));
  if (unknown.length) { console.error(`rename: unknown option ${unknown.join(', ')}; give --task and --name. Nothing was written.`); process.exit(2); }
  const wanted = String(arg('name') ?? '').trim();
  if (!wanted) { console.error('rename: give the new name with --name "...". Nothing was written.'); process.exit(2); }
  const before = await readTask(task);
  const oldName = String(before.name ?? '');
  const pr = findPullRequest(await readComments(task));
  if (pr) { console.error(`rename: ${task} has a pull request recorded (${pr.url}), and its title must match the ticket's name. Nothing was written.`); process.exit(2); }
  if (wanted === oldName) { console.log(`Task ${task}: the name is already "${oldName}"; nothing written.`); reportLimits(); process.exit(0); }
  const was = before.status?.status ?? '';
  const out = await tracker.updateTask(task, { name: wanted }, { ifStatus: was || undefined });
  if (out.moved) { console.error(`rename: ${task} moved out of "${was}" while this ran. Nothing was written.`); process.exit(3); }
  if (!out.res.ok) die('rename the ticket', out);
  const back = String((await readTask(task)).name ?? '');
  if (back !== wanted) { console.error(`rename: the name did NOT read back as asked on ${task}: asked "${wanted}", read "${back}".`); process.exit(1); }
  console.log(`Task ${task}: name "${oldName}" -> "${back}" (read back).`);
  const { wordCount, OUTER_TITLE_WORDS } = await import('../tracker/titleSuggest.mjs');
  if (wordCount(back) > OUTER_TITLE_WORDS || back.includes(':')) {
    console.error(`warning: this name breaks the title rule (${wordCount(back)} words${back.includes(':') ? ', has a colon' : ''}); saved as given. See .claude/skills/task-title/SKILL.md.`);
  }
  reportLimits();

} else if (cmd === 'likely-files') {
  // Add the Likely files: line to a ticket that has none (SP-351): an older
  // ticket the same-file hold cannot check until it names its files. Only
  // adds the line, never rewrites the rest, and reads it back.
  const task = arg('task');
  const files = arg('files') != null ? normalFiles(String(arg('files')).split(',')) : null;
  if (!task || !files?.length) { console.error('likely-files --task <id> --files <path>,<path>   (repository-relative paths, comma-separated)'); process.exit(2); }
  const t = await readTask(task);
  const now = t.markdown_description ?? t.description ?? '';
  const next = withLikelyFilesLine(now, files);
  if (next.error) { console.error(`likely-files: ${task} was not changed: ${next.error}.`); process.exit(2); }
  if (project.tracker !== 'api') {
    const quoted = findBlockquoteLines(next.description);
    if (quoted.length) { console.error(`likely-files: ${task}'s description has "> " blockquote lines (${quoted.join(', ')}), which ClickUp deletes on a write. Nothing was written.`); process.exit(2); }
  }
  const out = await tracker.updateTask(task, { markdown_description: next.description });
  if (!out.res.ok) die('add the Likely files: line', out);
  const back = readLikelyFiles((await readTask(task)).markdown_description ?? '');
  if (back.source !== 'line' || back.files.join(',') !== files.join(',')) {
    console.error(`likely-files: the line did NOT read back as written on ${task} (read: ${back.files.join(', ') || 'nothing'}).`);
    process.exit(1);
  }
  console.log(`Task ${task}: Likely files: ${back.files.join(', ')} (added and read back).`);
  reportLimits();

} else if (cmd === 'comment') {
  const task = arg('task'), bodyFile = arg('body-file');
  if (!task || !bodyFile) usage();
  const sent = readBody(bodyFile);
  const quoted = findBlockquoteLines(sent);
  if (quoted.length) { console.error(`The comment has "> " blockquote lines (${quoted.join(', ')}). ClickUp DELETES them. Nothing was posted.`); process.exit(2); }
  refuseBranchLinks(sent, 'Nothing was posted.');
  refuseSqlWithoutBlock(sent, 'Nothing was posted.');
  const { id, stored } = await postComment(task, { comment_text: sent });
  console.log(`Comment ${id} added to task ${task} (${stored.comment_text.length} characters, verified by reading it back).`);
  reportLimits();

} else if (cmd === 'status') {
  const task = arg('task'), status = arg('status');
  if (!task || !status) usage();
  const assignId = arg('assign') ? Number(arg('assign')) : null;
  if (assignId !== null && !Number.isInteger(assignId)) { console.error('--assign needs a numeric ClickUp user id.'); process.exit(2); }
  if (assignId === MACHINE_ID) { console.error('Refusing to assign the machine account (Pulse). Handoffs go to Dane.'); process.exit(2); }
  if (isOperatorStatus(status) && !flag('no-card')) {
    console.error(`\n"${status}" is a handoff to Dane, not just a status. Use \`ask\`, which posts the operator card and moves the status together:`);
    console.error(`  npm run clickup -- ask --task ${task} --status "${status}" --body-file -\n`);
    console.error(`The card: @@ASKED (his words, verbatim) / @@WHEN (optional) / @@CONTEXT (${CONTEXT_MIN_WORDS}-${CONTEXT_MAX_WORDS} words) / @@NEEDED (the ask, ending "Your move: Merge|Close|Reply — why") / @@EVIDENCE (costly asks only).`);
    console.error('If this really is a status move with no ask attached, pass --no-card — your written claim that a card is not owed.\n');
    process.exit(2);
  }
  if (await readyToLaunchRefused(task, status)) process.exit(2);
  const answered = await alreadyAnsweredRefused(task, status);
  if (answered !== null) process.exit(answered);

  const before = await readTask(task);
  const was = before.status?.status ?? '?';
  const ifStatus = arg('if-status');
  if (ifStatus && was.toLowerCase() !== ifStatus.toLowerCase()) {
    console.error(`NOT moved: expected status "${ifStatus}" but the task is "${was}" — another loop or Dane got there first. Take the next task.`);
    clearRefusedClaimMarker();
    process.exit(3);
  }
  const toOperator = isOperatorStatus(status);
  let add = assignId !== null ? [assignId] : [];
  let clearing = flag('clear-assignees');
  if (!flag('no-auto-assign')) {
    if (toOperator && add.length === 0) add = [OPERATOR_ID];
    if (!toOperator && !clearing && add.length === 0) clearing = true;
  }
  const rem = clearing ? (before.assignees || []).map((a) => a.id).filter((id) => !add.includes(id)) : [];
  const body = { status };
  if (add.length || rem.length) body.assignees = { add, rem };
  // The same guard, handed to the tracker: the tracker's own store refuses a
  // raced write atomically (ClickUp cannot, and ignores it).
  const out = await tracker.updateTask(task, body, { ifStatus: ifStatus || undefined });
  if (out.moved) {
    console.error(`NOT moved: expected status "${ifStatus}" but the tracker refused the write — ${String(out.json?.err || 'the ticket moved').replace(/\.$/, '')}. Another loop or Dane got there first. Take the next task.`);
    clearRefusedClaimMarker();
    process.exit(3);
  }
  if (!out.res.ok) die('set status', out);
  const t = out.json;
  const now = t.status?.status ?? '?';
  if (now.toLowerCase() !== status.toLowerCase()) {
    console.error(`Status did NOT stick: asked for "${status}", the write came back "${now}".`);
    console.error('Usually the list does not have that status — statuses are per-list in ClickUp (docs/CLICKUP_SETUP.md).');
    process.exit(1);
  }
  const finalIds = (t.assignees || []).map((a) => a.id);
  for (const id of add) if (!finalIds.includes(id)) { console.error(`Assignee did NOT stick: asked to assign ${id}, the task carries [${finalIds.join(', ')}].`); process.exit(1); }
  if (clearing && finalIds.some((id) => !add.includes(id))) { console.error(`Assignees did NOT clear: [${finalIds.join(', ')}] still on the task.`); process.exit(1); }
  console.log(`Task ${task}: "${was}" -> "${now}", assigned: ${assigneeNames(t)} (verified from the write response).`);
  clearPassMarkerFor(task, now);
  reportLimits();

} else if (cmd === 'priority') {
  const task = arg('task'), wanted = String(arg('priority', '')).toLowerCase();
  if (!task || !(wanted in PRIORITY)) usage();
  if (wanted === 'urgent' && !flag('operator-asked')) { console.error('Urgent is reserved for Dane. Add --operator-asked only if he explicitly asked.'); process.exit(1); }
  const before = await readTask(task);
  const out = await tracker.updateTask(task, { priority: PRIORITY[wanted] });
  if (!out.res.ok) die('set priority', out);
  const now = out.json.priority?.priority ?? '(none)';
  if (now !== wanted) { console.error(`Priority did NOT stick: asked "${wanted}", got "${now}".`); process.exit(1); }
  console.log(`Task ${task}: priority "${before.priority?.priority ?? '(none)'}" -> "${now}".`);
  reportLimits();

} else if (cmd === 'classify') {
  // A ticket's type, who started it and how it ended (SP-345, lib/ticketClass.js),
  // set after filing, each read back. "none" clears one. Only a closed ticket
  // has an ending: the tracker refuses one on an open ticket, writing nothing.
  const task = arg('task');
  if (!task) usage();
  // Any other option is refused, so a mistyped one never passes for a
  // change that was asked for and silently not made.
  const known = ['task', ...CLASS_FLAGS.map(({ flag }) => flag)];
  const unknown = process.argv.slice(3).filter((a) => a.startsWith('--') && !known.includes(a.slice(2)));
  if (unknown.length) { console.error(`classify: unknown option ${unknown.join(', ')}; give --type, --started-by or --outcome. Nothing was written.`); process.exit(2); }
  const wanted = classFlags('Nothing was written.');
  if (!Object.keys(wanted).length) { console.error('classify: give at least one of --type, --started-by, --outcome. Nothing was written.'); usage(); }
  const before = await readTask(task);
  const out = await tracker.updateTask(task, wanted);
  if (!out.res.ok) die('set the ticket class', out);
  const t = await readTask(task);
  const wrong = classMismatches(t, wanted);
  if (wrong.length) { console.error(`The class did NOT stick on ${task}: ${wrong.join('; ')}.`); process.exit(1); }
  const said = CLASS_FLAGS.filter(({ field }) => field in wanted)
    .map(({ field, key }) => `${CLASS_FIELDS[field].label.toLowerCase()} "${before[key] ?? 'none'}" -> "${t[key] ?? 'none'}"`);
  console.log(`Task ${task}: ${said.join(', ')} (read back).`);
  reportLimits();

} else if (cmd === 'tag') {
  const task = arg('task'), add = arg('add'), remove = arg('remove');
  if (!task || (!add && !remove) || (add && remove)) usage();
  const out = await tracker.setTag(task, add || remove, Boolean(add));
  if (!out.res.ok) die(add ? 'add tag' : 'remove tag', out);
  const t = await readTask(task);
  const has = (t.tags || []).some((x) => String(x.name).toLowerCase() === String(add || remove).toLowerCase());
  if (add && !has) { console.error(`Tag "${add}" did NOT stick.`); process.exit(1); }
  if (remove && has) { console.error(`Tag "${remove}" is still on the task.`); process.exit(1); }
  console.log(`Task ${task}: tags now [${(t.tags || []).map((x) => x.name).join(', ')}].`);
  reportLimits();

} else if (cmd === 'pr-opened') {
  const task = arg('task'), prArg = arg('pr');
  if (!task || !prArg) usage();
  // Checked before anything is read or written: a bad estimate writes nothing (SP-78).
  let humanHours = null;
  if (flag('human-hours')) {
    const parsed = parseHumanHours(arg('human-hours'));
    if (!parsed.ok) { console.error(`--human-hours: ${parsed.why}. Nothing was written.`); process.exit(2); }
    humanHours = parsed.hours;
  }
  const m = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/.exec(prArg.trim());
  let repo = arg('repo'), prNumber;
  if (m) { repo = repo || `${m[1]}/${m[2]}`; prNumber = Number(m[3]); } else if (/^\d+$/.test(prArg.trim())) {
    if (!repo) { console.error('--pr got a bare number, so --repo owner/name is needed.'); process.exit(2); }
    prNumber = Number(prArg.trim());
  } else { console.error(`--pr got "${prArg}", which is neither a GitHub pull-request URL nor a number.`); process.exit(2); }
  const prUrl = `https://github.com/${repo}/pull/${prNumber}`;
  const view = gh(['pr', 'view', String(prNumber), '--repo', repo, '--json', 'body,url']);
  if (!view.ok) { console.error(`Could not read PR #${prNumber} from ${repo}: ${view.stderr.slice(0, 300)}\nNothing was written.`); process.exit(1); }
  let prJson;
  try { prJson = JSON.parse(view.stdout); } catch { console.error('gh returned non-JSON. Nothing was written.'); process.exit(1); }
  if (!bodyNamesTicket(prJson.body, task, project)) {
    console.error(`\nPR #${prNumber} has no link back to this ticket in its body, so nothing was written.`);
    // No `project` here: the line people paste uses the config FILE's address, not TRACKER_URL (SP-32).
    console.error(`Add this line to the PR body and run again:\n  ${ticketLine(task)}\n`);
    process.exit(4);
  }
  let already = false;
  if (flag('if-missing') && prTrailLanded(await readComments(task), prNumber).ok) {
    already = true;
    console.log(`Task ${task}: PR #${prNumber} is already recorded — nothing written.`);
  }
  if (!already) {
    const text = prOpenedComment(prUrl, arg('body-file') ? readBody(arg('body-file')) : '', { humanHours });
    await postComment(task, { comment_text: text });
    const after = await readComments(task);
    const landed = prTrailLanded(after, prNumber);
    if (!landed.ok) { console.error(`\nThe "PR opened" trail did NOT land: ${landed.why}. Fix the comment by hand before handing this to review.\n`); process.exit(1); }
    if (humanHours != null && findHumanHours(after) !== humanHours) {
      console.error(`\nThe PR was recorded, but the human-hours estimate (${humanHours}) does NOT read back from it. Fix the comment by hand.\n`);
      process.exit(1);
    }
    console.log(`Task ${task}: PR #${prNumber} recorded (${prUrl}), read back and parsed by the gate's own reader.`);
    if (humanHours != null) console.log(`Task ${task}: human-hours estimate ${humanHours} recorded and read back.`);
  }
  // Which files it changes (SP-349). The PR trail above is the record review
  // and merge read, so a files read that fails does not undo it or fail the
  // hand-off: it is said, nothing is stored as "no files", and the relay's
  // pr-files-refresh reads them again on its next pass.
  const filesKept = await recordPrFiles(task, repo, prNumber);
  if (filesKept.ok) console.log(`Task ${task}: ${filesKept.line}`);
  else if (filesKept.unsupported) console.error(`Task ${task}: changed files not recorded: ${filesKept.why}`);
  else if (filesKept.notOpen || filesKept.otherRepo) console.log(`Task ${task}: ${filesKept.why}.`);
  else console.error(`Task ${task}: PR #${prNumber}'s changed files were NOT recorded: ${filesKept.why}. Nothing was stored for them; the relay's next pr-files-refresh tries again.`);
  reportLimits();

} else if (cmd === 'usage-record') {
  // SP-398: what one Claude session spent, onto the project's API Usage
  // report (Reporting). Reads the session's transcript and its subagents'
  // (scripts/lib/usageRecord.mjs), adds up the tokens per model, and records
  // one row per model with the action, the ticket (--ticket, else the one
  // the session claimed or named) and when the session started. A model the
  // session already has a row for is left alone, so a second run never counts
  // a pass twice. Every row is read back from the report's list.
  const session = String(arg('session') ?? '');
  const action = String(arg('action') ?? '').trim();
  if (!SESSION_ID.test(session) || !action) {
    console.error('usage-record: name the session (--session <id>, as claude --session-id took it) and what it was (--action, e.g. /loop-build).');
    process.exit(2);
  }
  const account = arg('account') == null ? null : String(arg('account'));
  if (account !== null && !claudeAccountValid(account)) {
    console.error('usage-record: --account is letters, digits and _, starting with a letter or digit; nothing was recorded.');
    process.exit(2);
  }
  const root = arg('transcripts') ? resolvePath(String(arg('transcripts'))) : transcriptsRoot();
  const read = readSession(root, session);
  if (!read.files.length) { console.error(`usage-record: no transcript of session ${session} under ${root}; nothing recorded.`); process.exit(2); }
  if (!read.models.length) { console.log(`usage-record: session ${session} spent no tokens (${read.files.length} transcript file(s)); nothing recorded.`); process.exit(2); }
  const ticket = arg('ticket') ? String(arg('ticket')) : read.ticket;
  const at = read.startedAt ?? new Date().toISOString();
  const rows = read.models.map((m) => ({ at, action, model: m.model, ticket, input: m.input, output: m.output, cacheWrite: m.cacheWrite, cacheRead: m.cacheRead, session, ...(account ? { account } : {}) }));
  const what = (r) => `${r.model}: ${r.input + r.output + r.cacheWrite + r.cacheRead} tokens (input ${r.input}, output ${r.output}, cache write ${r.cacheWrite}, cache read ${r.cacheRead})${r.account ? `, account ${r.account}` : ''}`;
  if (flag('dry-run')) {
    for (const r of rows) console.log(`usage-record (dry run, nothing written): ${action} on ${ticket ?? 'no ticket'}, ${what(r)}`);
    process.exit(0);
  }
  let failed = 0;
  for (const r of rows) {
    const out = await tracker.recordUsage(r);
    if (out.unsupported) { console.error(`usage-record: ${out.json?.err}`); process.exit(1); }
    if (out.res.status === 409) console.log(`usage-record: ${action}, ${r.model} was already recorded for session ${session}; left as it was.`);
    else if (!out.res.ok) { failed += 1; console.error(`usage-record FAILED: ${action}, ${r.model} was NOT recorded (HTTP ${out.res.status}: ${out.json?.message ?? out.json?.error ?? 'no answer'}).`); }
  }
  const back = await tracker.listUsage();
  if (!back.res?.ok) { console.error(`usage-record FAILED: the report could not be read back (HTTP ${back.res?.status}); treat the rows as not recorded.`); process.exit(1); }
  for (const r of rows) {
    const found = back.json.rows.find((x) => x.session === session && x.model === r.model);
    if (!found) { failed += 1; console.error(`usage-record FAILED: ${action}, ${r.model} is not on the report when read back.`); continue; }
    console.log(`usage-record: ${found.action} on ${found.ticket ?? 'no ticket'}, ${what(found)} (row ${found.id}, read back).`);
  }
  reportLimits();
  process.exit(failed ? 1 : 0);

} else if (cmd === 'paid-api-spend') {
  // Asked by a lane's sign-in before a pass on the paid key (SP-890): is
  // today's spend under the daily limit? The tracker adds it up over every
  // project (lib/paidApiSpend.js). Anything but a whole answer is exit 1 with
  // nothing on standard output: money is never spent on a guess.
  const cannotTell = (why) => {
    console.error(`paid-api-spend FAILED: ${why}. The key must not be used on this answer.`);
    reportLimits();
    process.exit(1);
  };
  let out;
  try { out = await tracker.paidApiSpend(); } catch (err) { cannotTell(`the tracker could not be reached (${err.message})`); }
  if (out.unsupported) cannotTell(out.json?.err ?? 'this tracker keeps no API usage');
  if (!out.res.ok) cannotTell(`the tracker did not say (HTTP ${out.res.status}${out.json?.message ? `: ${out.json.message}` : ''})`);
  const line = paidApiSpend.answerLine(out.json);
  if (!line) cannotTell('the tracker answered something that is not a spend figure');
  console.log(line);
  const unknown = Array.isArray(out.json.unknownModels) ? out.json.unknownModels : [];
  if (unknown.length) console.error(`paid-api-spend: no list price is known for ${unknown.join(', ')}, so it was priced at the dearest known rate (lib/paidApiSpend.js).`);
  reportLimits();

} else if (cmd === 'pr-files') {
  // Read-only (SP-349): which files each open pull request changes, as the
  // tracker keeps them. With --files (comma-separated paths), which open
  // pull requests change any of them; with --task, that ticket's own pull
  // request's files and the other open pull requests sharing any. --json for
  // the lanes. Exit 0 nothing shared (or a plain list), 3 some open pull
  // request shares a file, 1 could not tell.
  const task = arg('task') ? String(arg('task')).toUpperCase() : null;
  const asked = arg('files') != null ? normalFiles(String(arg('files')).split(',')) : null;
  if (arg('files') != null && !asked?.length) { console.error('pr-files: --files names one or more paths, comma-separated.'); process.exit(2); }
  const out = await tracker.prFiles();
  if (out.unsupported) { console.error(`pr-files: ${out.json?.err}`); process.exit(1); }
  if (!out.res.ok) { console.error(`pr-files: could not read the records (HTTP ${out.res.status}). Could not tell.`); process.exit(1); }
  const records = out.json.pullRequests;
  const own = task ? records.filter((r) => String(r.ticket).toUpperCase() === task) : [];
  if (task && !asked && !own.length) {
    if (flag('json')) console.log(JSON.stringify({ ticket: task, pullRequests: [], shared: [] }));
    else console.log(`${task}: no open pull request of its has its files recorded.`);
    reportLimits();
    process.exit(0);
  }
  if (!task && !asked) {
    if (flag('json')) console.log(JSON.stringify({ project: out.json.project, pullRequests: records }));
    else for (const r of records) console.log(`#${r.number}\t${r.ticket}\t${r.files.length} file(s)\t${r.head ? r.head.slice(0, 7) : '-'}\t${r.readAt}`);
    console.error(`pr-files: ${records.length} open pull request(s) with files recorded on ${out.json.project}.`);
    reportLimits();
    process.exit(0);
  }
  const files = asked || normalFiles(own.flatMap((r) => r.files));
  const shared = sharedWith(records, files, task ? { ticket: task } : {});
  if (flag('json')) console.log(JSON.stringify({ ticket: task, files, pullRequests: own, shared }));
  else if (shared.length) for (const x of shared) console.log(sharedLine(x));
  else console.log(`No other open pull request changes ${asked ? 'any of those files' : `the files ${task}'s pull request changes`}.`);
  reportLimits();
  process.exit(shared.length ? 3 : 0);

} else if (cmd === 'pr-files-refresh') {
  // Run by the relay every pass (scripts/run_relay.sh, SP-349): bring the
  // tracker's record of each open pull request's files up to date. A pull
  // request with no record, or whose branch has moved since it was read, is
  // read again; a record whose pull request merged or closed is forgotten.
  // A pull request whose body links no ticket is left out, said in one line.
  // Exit 0 all current, 1 some read or write failed (each said); --dry-run
  // reads and prints only.
  const dryRun = flag('dry-run');
  const repo = project.githubRepo;
  const out = await tracker.prFiles();
  if (out.unsupported) { console.log(`pr-files-refresh: nothing to do — ${out.json?.err}`); process.exit(0); }
  if (!out.res.ok) { console.error(`pr-files-refresh FAILED: the records could not be read (HTTP ${out.res.status}). Nothing was changed.`); process.exit(1); }
  // A record from another repository (kept before pr-opened refused them)
  // is left alone: this project's open list says nothing about it.
  const records = out.json.pullRequests.filter((r) => isProjectRepo(r.repo));
  const elsewhere = out.json.pullRequests.length - records.length;
  if (elsewhere) console.log(`pr-files-refresh: ${elsewhere} record(s) from a repository other than ${repo} left alone.`);
  const listed = gh(['pr', 'list', '--repo', repo, '--state', 'open', '--json', 'number,headRefOid,body', '--limit', '500']);
  let openPrs = null;
  if (listed.ok) { try { openPrs = JSON.parse(listed.stdout); } catch { openPrs = null; } }
  if (!Array.isArray(openPrs)) {
    console.error(`pr-files-refresh FAILED: GitHub's open pull requests for ${repo} could not be listed (${listed.ok ? 'not a list' : listed.stderr.trim().split('\n')[0] || 'gh failed'}). Nothing was changed, nothing forgotten.`);
    process.exit(1);
  }
  const plan = refreshPlan({ records, openPrs });
  const failed = [];
  let recorded = 0, forgotten = 0, untracked = 0;
  for (const pr of plan.read) {
    const had = records.find((r) => r.number === pr.number);
    const ticket = had?.ticket || findTicketId(pr.body, project) || null;
    if (!ticket) { untracked += 1; console.log(`PR #${pr.number}: its body links no ticket, so its files are not kept.`); continue; }
    if (dryRun) { console.log(`PR #${pr.number} (${String(ticket).toUpperCase()}): would read its files (${had ? 'branch moved' : 'none recorded'}).`); continue; }
    const kept = await recordPrFiles(ticket, repo, pr.number);
    if (kept.ok) { recorded += 1; console.log(kept.line); } else if (kept.unknownTicket) { untracked += 1; console.log(`PR #${pr.number}: ${kept.why}, so its files are not kept.`); } else if (kept.notOpen) { console.log(`${kept.why} (it closed since GitHub listed it).`); } else { failed.push(`PR #${pr.number}: ${kept.why}`); }
  }
  for (const r of plan.forget) {
    if (dryRun) { console.log(`PR #${r.number} (${r.ticket}): would forget its files (no longer open).`); continue; }
    const gone = await tracker.forgetPrFiles(r.number);
    if (!gone.res.ok) { failed.push(`PR #${r.number}: no longer open, but its record could NOT be forgotten (HTTP ${gone.res.status})`); continue; }
    forgotten += 1;
    console.log(`PR #${r.number} (${r.ticket}): no longer open, its files forgotten.`);
  }
  for (const f of failed) console.error(`pr-files-refresh: ${f}. Nothing was stored for it; the next pass tries again.`);
  console.log(`pr-files-refresh: ${openPrs.length} open pull request(s); ${plan.current} already current, ${recorded} read, ${forgotten} forgotten, ${untracked} with no ticket, ${failed.length} failed${dryRun ? ' (dry run: nothing written)' : ''}.`);
  reportLimits();
  process.exit(failed.length ? 1 : 0);

} else if (cmd === 'verdict') {
  const task = arg('task');
  const passed = flag('pass'), failed = flag('fail');
  if (!task || passed === failed) { console.error('verdict needs --task <id> and exactly one of --pass or --fail.'); process.exit(2); }
  const ifStatus = arg('if-status');
  if (!ifStatus && !flag('no-guard')) {
    console.error('\nverdict needs --if-status "<the status you claimed>" — normally --if-status "In review".');
    console.error('It refuses to write if the ticket moved while you were reviewing. Pass --no-guard only as a written claim.\n');
    process.exit(2);
  }
  if (ifStatus) {
    const was = (await readTask(task)).status?.status ?? '?';
    if (was.toLowerCase() !== ifStatus.toLowerCase()) {
      console.error(`\nNOTHING WRITTEN: expected "${ifStatus}", the ticket is now "${was}". It moved while you were reviewing.`);
      console.error(`Stand down: re-read with \`comments --task ${task}\` and \`get --task ${task}\`, then take the next task.\n`);
      process.exit(3);
    }
  }
  const note = arg('body-file') ? readBody(arg('body-file')).trim() : '';
  if (!passed) {
    const history = await readComments(task);
    const round = nextRound(history);
    if (wouldEscalate(history) && !flag('fourth-round-anyway')) {
      console.error(`\nNOTHING WRITTEN: this would be send-back round ${round}, and the loop escalates at ${ESCALATE_AT_ROUND}.`);
      console.error('Three rounds means the spec is wrong, not the build. Ask Dane instead:');
      for (const line of roundSummaryLines(history)) console.error(`  ${line}`);
      console.error(`\n  npm run clickup -- ask --task ${task} --status "Needs your input" --body-file -`);
      console.error('Offer him named options (respec / split / drop). --fourth-round-anyway overrides, on the record.\n');
      process.exit(3);
    }
    if (!note) { console.error('\nNOTHING WRITTEN: a send-back needs a reason (--body-file -). Its first line is what the board shows.\n'); process.exit(2); }
  }
  // A PASS names the commit it reviewed (SP-470), and that commit must be the
  // pull request's head on GitHub right now: the relay merges that commit and
  // nothing pushed after it. A ticket with no pull request at all (its own or
  // one it was filed to unstick) has nothing to pin, so needs none.
  let reviewed = '';
  if (passed) {
    reviewed = String(arg('commit') || '').trim().toLowerCase();
    if (reviewed && !/^[0-9a-f]{40}$/.test(reviewed)) {
      console.error(`\nNOTHING WRITTEN: --commit must be the full 40-character commit id you reviewed (\`git rev-parse HEAD\` in the PR's worktree), not "${reviewed}".\n`);
      process.exit(2);
    }
    if (/^\s*Reviewed commit:/im.test(note)) {
      console.error('\nNOTHING WRITTEN: the note carries its own "Reviewed commit:" line. Give the commit with --commit only; the command writes the line.\n');
      process.exit(2);
    }
    const history = await readComments(task);
    const own = findLoopPullRequest(history);
    const read = own ? null : await readTask(task);
    const target = own || unstuckPullRequest((read && (read.markdown_description || read.description)) || '');
    if (target && !reviewed) {
      console.error(`\nNOTHING WRITTEN: this ticket has PR #${target.number}, so a PASS must name the commit you reviewed:`);
      console.error(`  npm run clickup -- verdict --task ${task} --pass --commit "$(git rev-parse HEAD)" --if-status "${ifStatus || 'In review'}" --body-file -`);
      console.error('Run it in the worktree you reviewed, after `git fetch` shows nothing new on the branch. The relay merges that commit and nothing pushed after it.\n');
      process.exit(2);
    }
    if (target) {
      const view = gh(['pr', 'view', String(target.number), '--repo', `${target.owner}/${target.repo}`, '--json', 'headRefOid']);
      let head = '';
      try { head = view.ok ? String(JSON.parse(view.stdout).headRefOid || '').toLowerCase() : ''; } catch { head = ''; }
      if (!head) {
        console.error(`\nNOTHING WRITTEN: GitHub did not say which commit PR #${target.number} is at, so the reviewed commit cannot be checked. Try again.\n`);
        process.exit(1);
      }
      if (head !== reviewed) {
        console.error(`\nNOTHING WRITTEN: PR #${target.number} is at ${head.slice(0, 12)}, not the commit you reviewed (${reviewed.slice(0, 12)}).`);
        console.error('Something was pushed after the commit you checked. Fetch it, review what changed, and pass the commit you actually reviewed.\n');
        process.exit(3);
      }
    } else if (reviewed) {
      console.error('\nNOTHING WRITTEN: --commit was given, but this ticket names no pull request (no "PR opened:" line and no "- PR:" line it was filed to unstick), so there is nothing to check it against.\n');
      process.exit(2);
    }
  }
  const { id } = await postComment(task, { comment_text: verdictComment(passed, note, { commit: reviewed }) });
  const after = await readComments(task);
  const gate = readyToLaunchGate(after);
  if (passed && !gate.ok) { console.error(`\nThe PASS verdict posted but does NOT read back as a pass: ${gate.why}.\n`); process.exit(1); }
  if (passed && reviewed) {
    const back = after.find((c) => String(c.id) === String(id));
    if (reviewedCommitOf(back && back.comment_text) !== reviewed) {
      console.error(`\nThe PASS posted as comment ${id}, but its "Reviewed commit:" line does not read back as ${reviewed}. The relay will refuse to merge on it; check the ticket by eye.\n`);
      process.exit(1);
    }
  }
  if (!passed && gate.ok) { console.error('\nA send-back posted, but the newest verdict still reads as a PASS. Check the ticket by eye.\n'); process.exit(1); }
  const rounds = sendBackRounds(after);
  console.log(`Task ${task}: verdict ${passed ? 'PASSED' : `sent back (round ${rounds})`} recorded as comment ${id}, verified through the Ready-to-launch gate itself.`);
  if (!passed) {
    console.log(`Next: npm run clickup -- status --task ${task} --status Rework --if-status "In review"`);
    if (rounds + 1 >= ESCALATE_AT_ROUND) console.log(`NOTE: a further send-back would be round ${rounds + 1} — the loop escalates to Dane at ${ESCALATE_AT_ROUND}.`);
  }
  reportLimits();

} else if (cmd === 'ask') {
  const task = arg('task'), bodyFile = arg('body-file');
  if (!task || !bodyFile) usage();
  const noMove = flag('no-move');
  const status = arg('status') || DISPLAY['needs your input'];
  if (!noMove && !isOperatorStatus(status)) {
    console.error(`\`ask\` hands work to Dane, so --status must be one of: ${OPERATOR_STATUSES.map((s) => DISPLAY[s]).join(', ')}. For a machine status use \`status\`.`);
    process.exit(2);
  }
  if (!noMove && await readyToLaunchRefused(task, status)) process.exit(2);
  let card, commentBody;
  try { ({ card, comment: commentBody } = buildCard(readBody(bodyFile), noMove ? await noMoveStatus(task) : status)); } catch (err) { console.error(`\n${err.message}\n`); process.exit(2); }
  // A "Check: secret ..." or "Check: project ..." line is run now (SP-627): a check that already passes,
  // or that nobody could read, posts nothing.
  {
    const check = cardCheck.readCheck(card.needed);
    if (check.found && (check.kind === 'secret' || check.kind === 'project')) {
      const problems = cardCheck.checkResultProblems(check, runCardCheck(check));
      if (problems.length) { console.error(`\nNOTHING WRITTEN: ${problems.join('\n')}\n`); process.exit(2); }
    }
  }
  // A card naming a merge choice needs a pull request to merge (SP-506).
  if (readMergeChoice(card.needed) && !findPullRequest(await readComments(task))) {
    console.error(`\nNOTHING WRITTEN: the card has a "Merge choice:" line, but ${task} has no "PR opened:" line, so there is nothing to merge. Drop the line and the merge option.\n`);
    process.exit(2);
  }
  // ...and a PASS to stand on: his letter runs the same merge step as Ready to
  // launch, which refuses without one, so a card offering it on a ticket whose
  // newest verdict is a send-back (or none) could never merge (SP-506 round 2).
  if (readMergeChoice(card.needed) && !noMove) {
    const gate = mergeChoiceStandsOnPass(await readComments(task));
    if (!gate.ok) {
      console.error(`\nNOTHING WRITTEN: the card has a "Merge choice:" line, but ${gate.why}, and the merge step refuses without a PASS.`);
      console.error('Record the verdict first, then post the card:');
      console.error(`  npm run clickup -- verdict --task ${task} --pass --commit <the commit you reviewed> --if-status "In review" --body-file -\n`);
      process.exit(2);
    }
  }
  // @@ASKED is exempt: it is his own words, fenced on the card.
  refuseBranchLinks([card.context, card.needed, card.evidence].join('\n'), 'Nothing was posted and the status has NOT moved.');
  refuseSqlWithoutBlock([card.context, card.needed, card.evidence].join('\n'), 'Nothing was posted and the status has NOT moved.');
  if (!noMove) { const stop = await alreadyAnsweredRefused(task, status); if (stop !== null) process.exit(stop); }
  if (!noMove) { const stop = await catchUpMergedRefused(task); if (stop !== null) process.exit(stop); }
  if (!noMove) { const stop = await alreadyAskedRefused(task, status); if (stop !== null) process.exit(stop); }
  if (!noMove && statusOf(status) === 'ready to launch') { const stop = await launchSqlRefused(task, card.needed); if (stop !== null) process.exit(stop); }
  const { id: cardId, stored } = await postComment(task, { comment: commentBody });
  const lost = cardSurvived(card, stored.comment_text);
  if (lost) { console.error(`\n${lost}\nComment ${cardId} is on the task. The status has NOT been moved.`); process.exit(1); }
  if (noMove) { console.log(`Task ${task}: card ${cardId} posted (status untouched, --no-move).`); reportLimits(); process.exit(0); }
  const was = (await readTask(task)).status?.status ?? '?';
  const moved = await tracker.updateTask(task, { status, assignees: { add: [OPERATOR_ID], rem: [] } });
  if (!moved.res.ok) { console.error(`The card posted (comment ${cardId}) but the status did NOT move.`); die('set status', moved); }
  const now = moved.json.status?.status ?? '?';
  if (now.toLowerCase() !== status.toLowerCase()) { console.error(`Card posted (comment ${cardId}), but the status did NOT stick: asked "${status}", got "${now}".`); process.exit(1); }
  if (!(moved.json.assignees || []).some((a) => a.id === OPERATOR_ID)) { console.error(`Card posted and status moved to "${now}", but Dane is NOT assigned — the handoff is incomplete.`); process.exit(1); }
  console.log(`Task ${task}: card ${cardId} posted, "${was}" -> "${now}", assigned: ${assigneeNames(moved.json)}.`);
  clearPassMarkerFor(task, now);
  reportLimits();

} else if (cmd === 'fixup-live') {
  // A catch-up ticket whose PR already merged closes itself (SP-288), and so
  // does a ticket whose own PR merged under another ticket's merge (SP-406):
  // the pass that finds it moves it to Live with one note, and Dane is never asked.
  const task = arg('task');
  if (!task) usage();
  const ifStatus = arg('if-status');
  const r = await catchUpReading(task);
  const was = r.t.status?.status ?? '?';
  if (ifStatus && statusOf(was) !== statusOf(ifStatus)) {
    console.error(`NOT moved: expected status "${ifStatus}" but the task is "${was}" — another loop or Dane got there first.`);
    process.exit(3);
  }
  if (r.plan.act === 'cannot-tell') { console.error(`${task}: NOT moved — ${r.plan.why}. Try again, or carry on as before.`); process.exit(1); }
  if (r.plan.act !== 'close') { console.log(`${task}: left as it is — ${r.plan.why}. Carry on as before.`); process.exit(4); }
  // A merge the running tracker has not caught up to is not Live yet (SP-617).
  const fixupPr = r.ownPr || r.unstuck;
  const fixupGate = fixupPr ? await checkLiveGate(fixupPr.number, fixupPr.owner && fixupPr.repo ? `${fixupPr.owner}/${fixupPr.repo}` : project.githubRepo) : { gated: false };
  if (fixupGate.gated && fixupGate.hold) {
    console.log(`${task}: left as it is — PR #${fixupPr.number} is merged, but the tracker on the Mini is not running it yet (${fixupGate.why}); the relay moves a Ready to launch or Needs your input ticket to Live once it is, and a later fixup-live closes any other. Carry on as before.`);
    process.exit(4);
  }
  const rem = (r.t.assignees || []).map((a) => a.id);
  const out = await tracker.updateTask(task, { status: DISPLAY[LIVE], assignees: { add: [], rem } }, { ifStatus: was });
  if (out.moved) { console.error(`NOT moved: the tracker refused the write — ${String(out.json?.err || 'the ticket moved').replace(/\.$/, '')}. Another loop or Dane got there first.`); process.exit(3); }
  if (!out.res.ok) die('set status', out);
  const back = await readTask(task);
  const now = back.status?.status ?? '?';
  if (statusOf(now) !== LIVE) { console.error(`Status did NOT stick: asked for "${DISPLAY[LIVE]}", the ticket reads back "${now}". No note was posted.`); process.exit(1); }
  if ((back.assignees || []).length) { console.error(`Moved to "${now}", but assignees did NOT clear: ${assigneeNames(back)}.`); process.exit(1); }
  clearPassMarkerFor(task, now);
  const note = fixupLiveNote({ unstuck: r.unstuck, own: r.ownPr, mergedAt: mergedAtText(r.live?.mergedAt), from: was });
  const { id } = await postComment(task, { comment_text: note });
  console.log(`Task ${task}: "${was}" -> "${now}" (read back), note ${id} posted (read back): ${r.plan.why}.`);
  reportLimits();

} else if (cmd === 'relay') {
  // ── The merge lane (task 86bchpkxz) ───────────────────────────────────────
  // Dane's merge phrase on a `Ready to launch` ticket IS the merge
  // authorization the loop contract requires; this pass is the hands. It is
  // the same shape as StarCaster's bus-relay merge step, built on the
  // package's mergeOnComment: only his user id authorizes, only a ticket in
  // Ready to launch NOW, only with a PASS verdict his word is not older than,
  // only a PR the ticket recorded, and only when GitHub's own reading of that
  // PR is open, green, current and conflict-free. Every refusal is written on
  // the ticket once, naming the gate, and leaves his word unspent so the next
  // pass merges on it the moment the reason clears. A merged PR's marker is
  // spent forever. A script never resolves a conflict.
  //
  // The `Needs your input` hand-back (slice 2): his answer to the newest
  // machine-written question card releases the ticket to Queued, Rework or
  // Live by the contract's table (`handbackPlan` in lib/relayLane.js, on
  // busRelayPlan's rules). The move is read back, then his answer is marked
  // spent so a ticket he parks there again by hand stays put.
  const list = arg('list') || LOOP_QUEUE_LIST;
  const dryRun = flag('dry-run');
  const repo = project.githubRepo;
  const who = project.operatorName;
  const unchecked = [];
  const say = (task, outcome, detail) => console.log(relayLine({ task, status: task.status?.status, outcome, detail }));
  // What is left of this pass's budget (SP-483): run_relay.sh says how many
  // seconds its time limit gives this command, so a project's pre-merge step
  // is stopped, and refused with a note, before that limit kills the pass.
  // No budget given (a run by hand): the step keeps its 10 minutes.
  const timeLeftMs = relayTimeLeft({ limitSeconds: process.env.RELAY_TIME_LIMIT_SECONDS, startedAtMs: RELAY_STARTED_MS });
  // Every ticket read this pass, for the auto-merge lanes' stop switch, and
  // the Ready to launch ones this pass merged or closed, which no lane judges.
  const seen = new Map();
  const settled = new Set();

  // The project's bus hears each merge and each refusal the first time it is
  // written on the ticket (SP-207). No `busProject`, nothing new is written.
  const busTag = machineSenderTag('bus-relay');
  const ticketUrl = (task) => task.url || `${filedTrackerUrl() || project.trackerUrl}/t/${task.id}`;
  const announce = busAnnouncer({ busProject: project.busProject, homeBus: alarmBus().viaHome ? alarmBus().bus : null, projectSlug: project.projectSlug, dryRun, postBus: postBusMessage, say, unchecked });
  // Conflict hand-offs a day old with nothing cleared (stalledHandOffPlan),
  // listed at the end of the pass. A stuck ticket is not a failed step, so
  // they do not change the exit code.
  const stalledHandOffs = [];

  /** Write the dedup marker as a threaded reply on his comment, and read it back.
   *  An unverified marker means the next pass may act on the same word again,
   *  which is reported, never assumed away. Returns true only when it stuck. */
  const markMergeHandled = async (commentId, task, what) => {
    const wanted = parseMergeMarker(`${MERGE_MARKER} ${what}`);
    const out = await tracker.replyToComment(commentId, { comment_text: `${MERGE_MARKER} ${what} — ${new Date().toISOString()}` });
    if (!out.res.ok) {
      unchecked.push(`${task.id} comment ${commentId}: acted on the merge command (${what}) but could NOT write the dedup marker (HTTP ${out.res.status}: ${String(out.json?.err || out.text || 'no reason given').slice(0, 300)}) — the NEXT pass will see this authorization as unhandled`);
      return false;
    }
    const verify = await tracker.listReplies(commentId);
    const replies = verify.res.ok ? (verify.json?.comments || verify.json?.replies || []) : [];
    const stuck = replies.some((r) => {
      const got = parseMergeMarker(r?.comment_text);
      return got && got.kind === wanted.kind && got.reason === wanted.reason;
    });
    if (!stuck) unchecked.push(`${task.id} comment ${commentId}: the merge marker did not read back — the NEXT pass may act on this authorization again`);
    return stuck;
  };

  /** Post a plain comment on the ticket and read it back. Returns the id, or null. */
  const postNote = async (task, body, about) => {
    const out = await tracker.postComment(task.id, { comment_text: body });
    if (!out.res.ok) { unchecked.push(`${task.id}: ${about}, but the note FAILED to post (HTTP ${out.res.status}) — ${who} has not been told`); return null; }
    const id = String(out.json?.id ?? '');
    const stored = (await readComments(task.id)).find((c) => String(c.id) === id);
    if (!stored || !(stored.comment_text || '').trim()) { unchecked.push(`${task.id}: ${about}, but the note did not read back intact (id ${id || 'none'})`); return null; }
    return id;
  };

  /** What the relay does with a ticket whose merge the running tracker has not caught up to (SP-617): the
   *  held note once, the late alarm (a note and a bus line) once, nothing else. */
  const HELD = 'held';
  const holdTicket = async (task, prNumber, gate) => {
    const trail = gateTrail(await readComments(task.id), prNumber);
    if (!trail.held) await postNote(task, liveHoldNote(prNumber), `PR #${prNumber} merged and held for the tracker`);
    const mergedMs = Date.parse(gate.mergedAt || '');
    if (alarmDue({ mergedAtMs: mergedMs, nowMs: Date.now(), alarmed: trail.alarmed })) {
      const noteId = await postNote(task, alarmNote(prNumber, mergedAtText(gate.mergedAt)), `PR #${prNumber}: the tracker has not restarted on it`);
      if (noteId) await announce(task, `${busTag} ${ticketUrl(task)} — the tracker on the Mini has not restarted on PR #${prNumber} more than 15 minutes after the merge; the ticket is held until it does. Restart it by hand (docs/TRACKER_MVP.md, "Running it").`, `PR #${prNumber}: the tracker has not restarted`);
    }
    return HELD;
  };
  /** After the move to Live of a ticket that was held: the one note saying why it is Live now. */
  const releaseNote = async (task, prNumber, gate) => {
    if (!gate?.gated) return;
    const trail = gateTrail(await readComments(task.id), prNumber);
    if (trail.held && !trail.released) await postNote(task, liveNote(prNumber), `PR #${prNumber}: the ticket is Live`);
  };

  /** Move a merged ticket to its destination and read the move back. */
  // `nextPassRetries` (SP-216): the caller left his word open, so the next
  // pass makes the move again; nobody has to make it by hand.
  // A merge that changed a file the tracker loads is held in its status until
  // the running tracker has it (SP-617): returns HELD, writes nothing to the
  // status and nothing to `unchecked`. `gate` is a reading the caller already made.
  const moveMergedTicket = async (task, prNumber, dest, { nextPassRetries = false, gate = null, prRepo = repo } = {}) => {
    const then = nextPassRetries ? 'the next pass tries again' : 'move it by hand';
    const live = dest.status.toLowerCase() === 'live';
    const gateNow = live ? (gate ?? await checkLiveGate(prNumber, prRepo)) : { gated: false };
    if (gateNow.gated && gateNow.hold) return holdTicket(task, prNumber, gateNow);
    const rem = (task.assignees || []).map((a) => a.id);
    const out = await tracker.updateTask(task.id, { status: dest.status, assignees: { add: [], rem } });
    if (!out.res.ok) { unchecked.push(`${task.id}: PR #${prNumber} MERGED but the ticket did NOT move to ${dest.status} (HTTP ${out.res.status}) — ${then}`); return false; }
    const back = await readTaskOrNull(task.id);
    const now = back?.status?.status ?? '?';
    if (!back || now.toLowerCase() !== dest.status.toLowerCase()) { unchecked.push(`${task.id}: PR #${prNumber} MERGED but the move to ${dest.status} did not stick (${back ? `reads back "${now}"` : 'could not be read back'}) — ${then}`); return false; }
    const leftover = (back.assignees || []).map((a) => a.id);
    if (leftover.length) unchecked.push(`${task.id}: moved to ${dest.status} but assignees did not clear ([${leftover.join(', ')}])`);
    await releaseNote(task, prNumber, gateNow);
    return true;
  };

  /** File the catch-up ticket for a conflicting PR in the Loop Queue, as
   *  Queued, and read it back. Returns { id, url } only when the ticket reads
   *  back with that name, in Queued, with a description; otherwise null, with
   *  the reason in `unchecked`. */
  // `ahead` ({ mergedNumber, files }): filed when main moved, before his
  // merge word (SP-294), so the body does not claim he has given it.
  const fileCatchUp = async (task, prRef, branch, name, commentId, ahead = null) => {
    const body = conflictTicketBody({ task, pr: prRef, branch, localVerdict: ahead ? aheadConflictVerdict(ahead) : null, commentId, ahead });
    const out = await tracker.createTask(list, catchUpTicketFields({ name, body, keepsClass: project.tracker === 'api' }));
    const id = out.res.ok && out.json?.id ? String(out.json.id) : '';
    if (!id) {
      unchecked.push(`${task.id}: PR #${prRef.number} conflicts, and filing the catch-up ticket FAILED (HTTP ${out.res.status}) — the next pass tries again`);
      return null;
    }
    const back = await readTaskOrNull(id);
    const now = String(back?.status?.status ?? '');
    if (!back || back.name !== name || now.toLowerCase() !== QUEUED || !String(back.description || '').trim()) {
      const why = !back ? 'it could not be read back' : `it reads back as "${back.name}" in "${now || '?'}"${String(back.description || '').trim() ? '' : ' with an empty description'}`;
      unchecked.push(`${task.id}: PR #${prRef.number} conflicts; catch-up ticket ${id} was created but ${why} — not counted as filed, a session must look`);
      return null;
    }
    // Its class (SP-346) is read back too; one that did not stick is said, but
    // the ticket still counts as filed: the conflict is the urgent part.
    const classWrong = classMismatches(back, ownFilingClass());
    if (classWrong.length) unchecked.push(`${task.id}: catch-up ticket ${id} is filed, but its class did not stick (${classWrong.join('; ')}) — set it with classify`);
    return { id, url: out.json.url || back.url || `https://app.clickup.com/t/${id}` };
  };

  /** Write the `CONFLICT TICKET FILED:` trail on the waiting ticket — the
   *  line the next pass reads so it never files twice — and read it back
   *  through the same parser. Returns true only when it reads back. */
  const recordCatchUp = async (task, filed, prNumber, refiledFrom = null, localVerdict = null) => {
    const body = conflictTicketFiledComment({ id: filed.id, url: filed.url, prNumber, localVerdict, refiledFrom });
    const noteId = await postNote(task, body, `catch-up ticket ${filed.id} filed for PR #${prNumber}`);
    if (!noteId) return false;
    const found = findConflictTicket(await readComments(task.id), prNumber);
    if (!found || found.id !== filed.id) {
      unchecked.push(`${task.id}: the "CONFLICT TICKET FILED" line for ${filed.id} posted but does not read back — the next pass finds the ticket by name instead`);
      return false;
    }
    return true;
  };

  /** File the catch-up ticket for a `Ready to launch` PR that conflicts with
   *  the main a merge just made, before his merge word (SP-294). The same
   *  plan, ticket and trail the merge step uses at his word, so that step
   *  finds it on file and never files a second. */
  const fileConflictAhead = async ({ task, comments, pr, branch, verdict }, mergedNumber) => {
    // merge-tree found the overlap: a finding, so the real-conflict words.
    const ahead = { mergedNumber, files: verdict.files };
    const localVerdict = aheadConflictVerdict(ahead);
    const ticketName = conflictTicketName({ pr, branch, localVerdict });
    const trail = findConflictTicket(comments, pr.number);
    let filedStatus = null;
    if (trail) {
      const listed = tasks.find((t) => String(t.id).toLowerCase() === String(trail.id).toLowerCase());
      const read = listed || await readTaskOrNull(trail.id);
      filedStatus = read ? String(read.status?.status ?? '') : null;
    }
    const plan = conflictFilingPlan({ comments, prNumber: pr.number, queueTasks: tasks, ticketName, localVerdict, filedStatus });
    if (plan.act === 'cannot-tell') return { ok: false, problem: `the catch-up ticket on file (${plan.filed.id}) could not be read` };
    if (plan.act === 'none') return { ok: false, problem: 'the filing plan filed nothing' };
    let filed = plan.filed;
    if (plan.act === 'file') {
      filed = await fileCatchUp(task, pr, branch, ticketName, null, ahead);
      if (!filed) return { ok: false, problem: 'filing it failed (the reason is listed with the unchecked lines)' };
    }
    // A trail that does not read back is in `unchecked` already; the ticket
    // exists, and the merge step finds it by name.
    if (!plan.recorded) await recordCatchUp(task, filed, pr.number, plan.refiledFrom, localVerdict);
    return { ok: true, filed, already: plan.act !== 'file' };
  };

  /** main just moved: tell every ticket still in flight (task 86bctjffu),
   *  then keep each Ready to launch PR current, or file its fix-up (SP-294). */
  const afterMainMoved = async (task, mergedNumber) => {
    const news = await tellMainMoved({ mergedNumber, list, dryRun: false, tasks });
    for (const l of news.lines) console.log(`  main-moved\t${l}`);
    unchecked.push(...news.problems.map((p) => `main-moved after PR #${mergedNumber}: ${p}`));
    say(task, 'main-moved', `${news.told} in-flight ticket(s) told that PR #${mergedNumber} moved main`);
    if (!news.ctx) {
      unchecked.push(`ready-catch-up after PR #${mergedNumber}: not run, because main-moved could not read the merge, fetch or the open PRs (above) — no Ready to launch PR was checked`);
      return;
    }
    const { merge, base, openPrs } = news.ctx;
    const io = {
      readComments: readCommentsOrProblem,
      readStatus: async (id) => (await readTaskOrNull(id))?.status?.status ?? null,
      findPullRequest,
      contains: ({ branch }) => branchContains({ branch, mergeCommit: merge.oid, cwd: REPO_ROOT }),
      check: ({ branch }) => checkBranch({ base, branch, mergeCommit: merge.oid, cwd: REPO_ROOT }),
      // A catch-up ticket on file for this PR, still with the loops, owns
      // the branch (the newest trail; its status read from this pass's list).
      catchUpBeingWorked: async ({ comments, prNumber }) => {
        const trail = findConflictTicket(comments, prNumber);
        if (!trail) return null;
        const listed = tasks.find((t) => String(t.id).toLowerCase() === String(trail.id).toLowerCase());
        const read = listed || await readTaskOrNull(trail.id);
        const status = read ? statusOf(read) : '';
        if (!status) return { id: trail.id, cannotTell: true };
        return CATCH_UP_WORKED_STATUSES.includes(status) ? { id: trail.id, status: DISPLAY[status] || status } : null;
      },
      window: ({ pr: n }) => windowDecision({ read: readLeaseFile(mergeWindowPath()), repo, pr: n, now: new Date().toISOString() }),
      updateBranch: (n) => {
        const out = gh(['pr', 'update-branch', String(n), '--repo', repo]);
        return out.ok ? { ok: true } : { ok: false, why: out.stderr.trim().slice(0, 200) || 'gh failed' };
      },
      fileConflict: (args) => fileConflictAhead(args, mergedNumber),
    };
    const ready = await catchUpReadyTickets({ tasks, merge, base, repo, openPrs, dryRun: false, io });
    for (const l of ready.lines) console.log(`  ready-catch-up\t${l}`);
    unchecked.push(...ready.problems.map((p) => `ready-catch-up after PR #${mergedNumber}: ${p}`));
    say(task, 'ready-catch-up', `${ready.caughtUp} Ready to launch PR(s) caught up and ${ready.filed} catch-up ticket(s) filed after PR #${mergedNumber} moved main`);
  };

  /** Read a comment's reply thread, or null when it could not be read. */
  const readReplies = async (commentId) => {
    const out = await tracker.listReplies(commentId);
    return out.res.ok ? (out.json?.comments || out.json?.replies || []) : null;
  };

  /** The ticket's recorded PR, as handbackDestination wants it: null for no
   *  `PR opened:` line, else { number, state }, with state '' and a `why`
   *  when GitHub could not be read. A reading that failed is never a guess. */
  const handbackPr = (comments) => prStateOf(findPullRequest(comments));

  /** { owner, repo, number } -> { number, state }, the same way: null for
   *  none, state '' with a `why` when it could not be read. */
  const prStateOf = (found) => {
    if (!found) return null;
    // Read where it was recorded, which may be another repository (SP-598).
    const view = gh(['pr', 'view', String(found.number), '--repo', `${found.owner}/${found.repo}`, '--json', 'state,number']);
    if (!view.ok) return { number: found.number, state: '', why: view.stderr.trim().slice(0, 200) || 'gh failed' };
    try { return { number: found.number, state: String(JSON.parse(view.stdout).state || '') }; } catch { return { number: found.number, state: '', why: 'gh returned non-JSON' }; }
  };

  // An answer the relay cannot act on is said on the ticket, once, under his
  // answer (SP-598): never only a log line. Returns nothing; failures go to unchecked.
  const sayCannotAct = async (task, answerId, replies, why) => {
    if (repliesShowCannotAct(replies)) return;
    if (dryRun) { say(task, 'would-say-cannot-act', `under comment ${answerId}: ${why}`); return; }
    const note = await tracker.replyToComment(answerId, { comment_text: cannotActText({ why, at: new Date().toISOString() }) });
    const back = note.res.ok ? await readReplies(answerId) : null;
    if (!(back && repliesShowCannotAct(back))) {
      unchecked.push(`${task.id}: could not act on ${who}'s answer (${why}), and the reply saying so ${note.res.ok ? 'did not read back' : `FAILED (HTTP ${note.res.status})`} under comment ${answerId}`);
      return;
    }
    say(task, 'cannot-act-said', `${why} — said under ${who}'s comment ${answerId}`);
  };

  // ── His close word on a Ready to launch ticket (SP-68) ──────────────────
  // Live once its work is merged (its own PR, or the PR a catch-up ticket
  // was filed to unstick), or, with no PR anywhere, when the card he answered
  // is a Close card (SP-375); otherwise the reason, said once under his word.
  // The decision is closePlan's (lib/relayLane.js). Returns true when it
  // decided this ticket, so the merge step does not also act on it.
  const relayCloseReadyToLaunch = async (task, comments) => {
    const verdict = handbackAnswer({ comments, operatorId: OPERATOR_ID, isMachine: isMachineAuthored });
    if (verdict.state !== 'answered' || !isCloseCommand(verdict.answer?.comment_text)) return false;
    const answerId = verdict.answer.id;
    const replies = await readReplies(answerId);
    if (replies === null) {
      unchecked.push(`${task.id}: ${who} said to close it, but the replies under comment ${answerId} could not be read — not closed this pass`);
      say(task, 'unchecked', `could not read the replies under comment ${answerId}`);
      return true;
    }
    if (repliesShowHandbackDone(replies)) return false;
    const ownPr = handbackPr(comments);
    let unstuckPr = null;
    if (!ownPr) {
      const out = await tracker.getTask(task.id, { markdown: true });
      if (!out.res.ok || !out.json) {
        unchecked.push(`${task.id}: ${who} said to close it, but the description could not be read (HTTP ${out.res.status}) to find the PR it was filed to unstick — not closed this pass`);
        say(task, 'unchecked', `could not read the description (HTTP ${out.res.status})`);
        return true;
      }
      unstuckPr = prStateOf(unstuckPullRequest(out.json.markdown_description || out.json.description || ''));
    }
    // With no PR anywhere, the card he answered decides (SP-375): a Close card closes it.
    const questionMove = questionCardMove({ comments, isMachine: isMachineAuthored });
    const plan = closePlan({ verdict, answerReplies: replies, ownPr, unstuckPr, questionMove });
    if (plan.act === 'not-close') return false;
    if (plan.act === 'cannot-tell') {
      unchecked.push(`${task.id}: ${who} said to close it, but ${plan.why}`);
      say(task, 'unchecked', plan.why);
      await sayCannotAct(task, answerId, replies, plan.why);
      return true;
    }
    if (plan.act === 'refused-quiet') { say(task, 'close-refused-quiet', plan.why); return true; }

    if (plan.act === 'refuse') {
      if (dryRun) { say(task, 'would-refuse-close', plan.why); return true; }
      const note = await tracker.replyToComment(answerId, { comment_text: closeRefusedText({ why: plan.why, pending: plan.pending, at: new Date().toISOString() }) });
      const back = note.res.ok ? await readReplies(answerId) : null;
      if (!(back && latestCloseRefusal(back) === plan.why)) {
        unchecked.push(`${task.id}: did not close it (${plan.why}), and the reply saying so ${note.res.ok ? 'did not read back' : `FAILED (HTTP ${note.res.status})`} under comment ${answerId}`);
        say(task, 'unchecked', `close refused (${plan.why}); the reply did not stick`);
        return true;
      }
      say(task, 'close-refused', `${plan.why} — said under ${who}'s comment ${answerId}`);
      return true;
    }

    // plan.act === 'move'
    const target = plan.target;
    if (dryRun) { say(task, 'would-close', `-> "${target}" on ${who}'s comment ${answerId}: ${plan.why}`); return true; }
    // Re-read right before the write: if he moved it meanwhile, his move stands.
    const fresh = await readTaskOrNull(task.id);
    const before = String(fresh?.status?.status ?? '');
    if (!fresh || !isReadyToLaunch(before)) {
      if (!fresh) unchecked.push(`${task.id}: ${who} said to close it, but the ticket could not be re-read before the move — not closed this pass`);
      say(task, fresh ? 'skip' : 'unchecked', fresh ? `it moved to "${before || '?'}" during this pass — left where it is` : 'could not re-read the ticket before the move');
      return true;
    }
    const rem = (fresh.assignees || []).map((a) => a.id);
    const out = await tracker.updateTask(task.id, { status: target, assignees: { add: [], rem } });
    const back = out.res.ok ? await readTaskOrNull(task.id) : null;
    const now = String(back?.status?.status ?? '');
    if (!out.res.ok || now.toLowerCase() !== target.toLowerCase()) {
      const why = !out.res.ok ? `HTTP ${out.res.status}` : back ? `the ticket reads back as "${now || '?'}"` : 'the ticket could not be read back';
      // No done marker was written, so the next pass re-derives this and tries again.
      unchecked.push(`${task.id}: ${who} said to close it and its work is merged, but the move to "${target}" FAILED (${why}) — the next pass tries again`);
      say(task, 'unchecked', `move to "${target}" failed (${why})`);
      return true;
    }
    const leftover = (back.assignees || []).map((a) => a.id);
    if (leftover.length) unchecked.push(`${task.id}: closed to "${now}" but assignees did not clear ([${leftover.join(', ')}])`);
    const done = await tracker.replyToComment(answerId, { comment_text: handbackDoneText({ target: now, at: new Date().toISOString() }) });
    const doneBack = done.res.ok ? await readReplies(answerId) : null;
    const stuck = Boolean(doneBack && repliesShowHandbackDone(doneBack));
    if (!stuck) unchecked.push(`${task.id}: closed to "${now}", but the reply saying so under comment ${answerId} ${done.res.ok ? 'did not read back' : `FAILED (HTTP ${done.res.status})`}`);
    say(task, 'closed', `-> "${now}" on ${who}'s comment ${answerId}, reply ${stuck ? 'verified' : 'UNVERIFIED'}: ${plan.why}`);
    return true;
  };

  // ── A Ready to launch ticket whose own PR merged with no word of his (SP-406)
  // Its PR went in under another ticket's merge, or by hand: finished the way
  // the SP-216 path finishes one (move first, then the note, the bus line and
  // main-moved), decided by unaskedMergePlan. An open PR, an earlier slice's
  // PR or one GitHub cannot read leaves the ticket exactly where it is.
  // Returns true when this pass decided the ticket (moved it, or said why it
  // could not), so the caller says nothing more.
  const finishUnaskedMerge = async (task, comments) => {
    const ownPr = findPullRequest(comments);
    if (!ownPr) return false;
    let prJson = null;
    let unread = '';
    {
      const view = gh(['pr', 'view', String(ownPr.number), '--repo', `${ownPr.owner}/${ownPr.repo}`, '--json', 'state,mergedAt,baseRefName']);
      if (!view.ok) unread = view.stderr.trim().slice(0, 200) || 'gh failed';
      else {
        try { prJson = JSON.parse(view.stdout); } catch { unread = 'gh returned non-JSON'; }
      }
    }
    // Where it goes hangs on the description's "Next slice:" line; read only
    // once GitHub says merged, so an open PR costs no tracker read.
    let dest = null;
    if (String(prJson?.state || '').toUpperCase() === 'MERGED') {
      const out = await tracker.getTask(task.id, { markdown: true });
      if (!out.res.ok || !out.json) {
        unchecked.push(`${task.id}: PR #${ownPr.number} is merged with no merge word on this ticket, but the description could not be read (HTTP ${out.res.status}) to see whether a next slice remains — not moved this pass; the next pass tries again`);
        say(task, 'unchecked', `could not read the description (HTTP ${out.res.status})`);
        return true;
      }
      dest = mergeDestination(out.json.markdown_description || out.json.description);
    }
    const plan = unaskedMergePlan({ ownPr, prJson, comments, dest, mergedAtLabel: mergedAtText(prJson?.mergedAt) });
    if (plan.act === 'none' || plan.act === 'open') return false;
    if (plan.act === 'cannot-tell') {
      unchecked.push(`${task.id}: could not read PR #${ownPr.number} from GitHub (${unread || plan.why}) to see whether it is already merged — left in Ready to launch`);
      say(task, 'unchecked', `could not read PR #${ownPr.number}: ${unread || plan.why}`);
      return true;
    }
    if (plan.act === 'earlier-round') { say(task, 'nothing', plan.why); return true; }
    // plan.act === 'finish'
    if (dryRun) {
      say(task, 'would-finish-merged', `PR #${ownPr.number} is already merged with no merge word here; would move the ticket to "${dest.status}" because ${dest.why}, then record it and tell in-flight tickets main moved`);
      return true;
    }
    // Re-read right before the write: if he moved it meanwhile, his move stands.
    const fresh = await readTaskOrNull(task.id);
    const before = String(fresh?.status?.status ?? '');
    if (!fresh || !isReadyToLaunch(before)) {
      if (!fresh) unchecked.push(`${task.id}: PR #${ownPr.number} is merged, but the ticket could not be re-read before the move — not moved this pass`);
      say(task, fresh ? 'skip' : 'unchecked', fresh ? `it moved to "${before || '?'}" during this pass — left where it is` : 'could not re-read the ticket before the move');
      return true;
    }
    settled.add(task.id);
    const moved = await moveMergedTicket(fresh, ownPr.number, dest, { nextPassRetries: true, prRepo: `${ownPr.owner}/${ownPr.repo}` });
    if (moved === HELD) {
      say(task, 'held', `PR #${ownPr.number} is merged, but the tracker on the Mini is not running it yet; the ticket stays in "${before}" until it is`);
      return true;
    }
    if (!moved) {
      say(task, 'unchecked', `PR #${ownPr.number} is already merged, but the move to "${dest.status}" FAILED — nothing recorded; the next pass tries again`);
      return true;
    }
    // A ticket the relay itself merged and then held for the tracker (SP-617)
    // already has its merge record; moveMergedTicket's release note is all it
    // needs. "Merged elsewhere", a second bus line and a second main-moved
    // round would be false.
    if (mergeRecordedOnTicket({ comments, prNumber: ownPr.number })) {
      say(task, 'released', `PR #${ownPr.number} was merged and recorded here earlier; ticket -> ${dest.status} (verified), release note posted by the move`);
      return true;
    }
    const noteId = await postNote(task, plan.body, `PR #${ownPr.number} merged elsewhere and the ticket moved to ${dest.status}`);
    say(task, 'merged-elsewhere', `PR #${ownPr.number}${plan.mergedAt ? ` merged at ${plan.mergedAt}` : ''} with no merge word here; ticket -> ${dest.status} (verified)${noteId ? '' : ' (note FAILED, see below)'} (${dest.why})`);
    await announce(task, mergedBusLine({ tag: busTag, task, url: ticketUrl(task), pr: ownPr, dest, already: true }), `PR #${ownPr.number} merged elsewhere`);
    if (`${ownPr.owner}/${ownPr.repo}`.toLowerCase() === String(repo).toLowerCase()) await afterMainMoved(task, ownPr.number);
    return true;
  };

  // `choice` ({ letter, cardAt }) is set when a `Needs your input` card named
  // its merge choice and his answer is that letter or a merge phrase (SP-506):
  // the very same merge step then runs, gates and all, on that ticket.
  const relayReadyToLaunch = async (task, { choice = null } = {}) => {
    const comments = await readComments(task.id);
    seen.set(task.id, { task, comments });
    if (!choice && await relayCloseReadyToLaunch(task, comments)) { settled.add(task.id); return; }
    // Only his merge phrases need their reply threads read — that is where an
    // earlier pass left its marker. Everything else costs a request and says nothing.
    const books = emptyBooks();
    const hisPhrases = comments.filter((c) => isOperatorAuthored(c, OPERATOR_ID)
      && (choice ? isMergeChoiceAnswer(c.comment_text, choice.letter) : isMergeCommand(c.comment_text)));
    for (const c of hisPhrases) {
      const out = await tracker.listReplies(c.id);
      if (!out.res.ok) {
        unchecked.push(`${task.id} comment ${c.id}: could not read its replies (HTTP ${out.res.status}) — NOT eligible to merge this pass`);
        books.handled.add(String(c.id));
        continue;
      }
      recordBookkeeping(books, c.id, markerBookkeeping(out.json?.comments || out.json?.replies || []));
    }
    const decision = mergeDecision({ status: task.status?.status, comments, operatorId: OPERATOR_ID, mergeChoice: choice, ...books });
    if (decision.act === 'ignore') {
      // No word of his to act on, but its own PR may be merged already, under
      // another ticket's merge or by hand (SP-406): then it is finished here.
      if (!choice && await finishUnaskedMerge(task, comments)) return;
      say(task, 'nothing', decision.reason);
      return;
    }

    // A refusal already given, for a reason that is still the true one, is not
    // news: quiet. Anything else is written on the ticket once, with its marker.
    const refuse = async (why, plainEnglish, refusalCode) => {
      if (decision.priorRefusal === why) { say(task, 'refused-quiet', `${why} (already said; nothing posted)`); return; }
      if (dryRun) { say(task, 'would-refuse', why); return; }
      let notice;
      try {
        notice = refusalNotice({ commentId: decision.commentId, why, plainEnglish, refusalCode });
      } catch (err) {
        // An unclassified code is a defect in the relay, not in the PR. Nothing
        // is invented for him to read; his word stays unspent; the pass goes on.
        unchecked.push(`${task.id}: merge refused (${why}) but the reason could not be classified (${err.message}) — nothing was posted; this is a defect in the relay`);
        say(task, 'unchecked', why);
        return;
      }
      const noteId = await postNote(task, notice.body, `merge refused (${why})`);
      if (!noteId) { say(task, 'unchecked', why); return; }
      const stuck = await markMergeHandled(decision.commentId, task, notice.marker);
      say(task, 'refused', `${why} — explained in comment ${noteId}, marker ${stuck ? 'verified' : 'UNVERIFIED'}`);
      await announce(task, refusalBusLine({ label: `"${task.name}" (${task.id})`, url: ticketUrl(task), why, kind: notice.kind }), `merge refused (${why})`);
    };

    if (decision.act === 'refuse') { await refuse(decision.reason, 'This ticket is not in a state a script may merge from.', decision.refusalCode); return; }

    const pr = decision.pr;
    // The pull request is read and merged where it was recorded (SP-598). In a
    // repository other than the project's own there is no CI and no local clone
    // to compare commits in: the merge is pinned to the reviewed commit alone,
    // and the project's pre-merge step and main-moved tell-round do not apply.
    const prRepo = `${pr.owner}/${pr.repo}`;
    const foreign = prRepo.toLowerCase() !== String(repo).toLowerCase();
    const view = gh(['pr', 'view', String(pr.number), '--repo', prRepo, '--json', PR_VIEW_FIELDS.join(',')]);
    if (!view.ok) {
      unchecked.push(`${task.id}: could not read PR #${pr.number} from GitHub (${view.stderr.trim().slice(0, 200)}) — merge authorization still pending`);
      say(task, 'unchecked', `could not read PR #${pr.number}`);
      return;
    }
    let prJson;
    try { prJson = JSON.parse(view.stdout); } catch { unchecked.push(`${task.id}: gh returned non-JSON for PR #${pr.number} — merge authorization still pending`); say(task, 'unchecked', `PR #${pr.number} unreadable`); return; }

    let gate = githubGate(prJson, { allowNoChecks: foreign });

    // Already merged (SP-216): an earlier pass merged it and could not read
    // the result back, or it was merged by hand on GitHub. Nothing is left to
    // merge, so this is not a refusal: write the record the merge path below
    // writes after its own merge, move the ticket on, and tell the in-flight
    // tickets main moved (an earlier merge that never read back never did).
    // A ticket that already got the old "the PR is already merged" refusal
    // carries a re-decidable marker, so it lands here on its next pass too.
    {
      let dest = null;
      if (gate.refusalCode === REFUSAL_CODES.prAlreadyMerged) {
        // Where it goes hangs on the description's "Next slice:" line; never guess it.
        const out = await tracker.getTask(task.id, { markdown: true });
        if (!out.res.ok || !out.json) {
          unchecked.push(`${task.id}: PR #${pr.number} is already merged, but the description could not be read (HTTP ${out.res.status}) to see whether a next slice remains — nothing recorded this pass; the next pass tries again`);
          say(task, 'unchecked', `could not read the description (HTTP ${out.res.status})`);
          return;
        }
        dest = mergeDestination(out.json.markdown_description || out.json.description);
      }
      const plan = alreadyMergedPlan({ gate, prJson, pr, commentId: decision.commentId, priorRefusal: decision.priorRefusal, dest, verdictDate: decision.verdictDate });
      if (plan.act === 'stale') say(task, 'stale-merged', `${plan.reason} — refused as before`);
      if (plan.act === 'finish') {
        if (dryRun) {
          say(task, 'would-finish-merged', `PR #${pr.number} is already merged${plan.mergedAt ? ` (at ${plan.mergedAt})` : ''}; would move the ticket to "${dest.status}" because ${dest.why}, then record it and tell in-flight tickets main moved`);
          return;
        }
        // MOVE FIRST. The merge is already done, so nothing irreversible waits
        // on his word: it is spent only once the move has read back. A move
        // that fails writes nothing else, leaves his word open, and the next
        // pass finishes the job instead of leaving the ticket on the bell.
        settled.add(task.id);
        const moved = await moveMergedTicket(task, pr.number, dest, { nextPassRetries: true, prRepo: `${pr.owner}/${pr.repo}` });
        if (moved === HELD) {
          say(task, 'held', `PR #${pr.number} is already merged, but the tracker on the Mini is not running it yet; ${who}'s comment ${decision.commentId} stays open and the next pass tries again`);
          return;
        }
        if (!moved) {
          say(task, 'unchecked', `PR #${pr.number} is already merged, but the move to "${dest.status}" FAILED — nothing recorded, ${who}'s comment ${decision.commentId} left open; the next pass tries again`);
          return;
        }
        const noteId = await postNote(task, plan.body, `PR #${pr.number} already merged and the ticket moved to ${dest.status}`);
        const stuck = await markMergeHandled(decision.commentId, task, plan.marker);
        const failed = [!noteId && 'note FAILED', !stuck && 'marker UNVERIFIED'].filter(Boolean);
        say(task, 'already-merged', `PR #${pr.number}${plan.mergedAt ? ` merged at ${plan.mergedAt}` : ''}; ticket -> ${dest.status} (verified); recorded on ${who}'s comment ${decision.commentId}${failed.length ? ` (${failed.join(', ')}, see below)` : ''} (${dest.why})${plan.healed ? '; replaces the old "already merged" refusal' : ''}`);
        await announce(task, mergedBusLine({ tag: busTag, task, url: ticketUrl(task), pr, dest, already: true }), `PR #${pr.number} already merged`);
        if (!foreign) await afterMainMoved(task, pr.number);
        return;
      }
    }

    // Behind main: the machine's own job. Catch it up through GitHub, let the
    // checks re-run, and decide on a later pass against the new run — never
    // merge on a green that described an older branch.
    // In another repository a catch-up commit would move the head off the
    // reviewed commit the merge is pinned to, so it is skipped there (SP-598).
    if (gate.action === 'update-branch' && foreign) {
      gate = { action: 'merge', cannotTell: false, reason: `${gate.reason}; not caught up here, since the merge is pinned to the reviewed commit` };
    }
    if (gate.action === 'update-branch') {
      if (dryRun) { say(task, 'would-update-branch', `PR #${pr.number}: ${gate.reason}`); return; }
      const upd = gh(['pr', 'update-branch', String(pr.number), '--repo', prRepo]);
      if (upd.ok) { say(task, 'caught-up', `PR #${pr.number} was behind main; caught up, its checks re-run, the next pass decides`); return; }
      gate = { action: 'conflict', cannotTell: false, reason: `the branch could not be caught up with main (${upd.stderr.trim().slice(0, 200)})` };
    }

    if (gate.action === 'wait') { say(task, 'waiting', `PR #${pr.number}: ${gate.reason}`); return; }

    // A conflict is never resolved by a script. This pass does no local
    // cross-check (no scratch checkout on the relay machine yet), so the
    // notice says exactly that: GitHub reported it and nothing confirmed it.
    // What it does do is file the work (task 86bctbev9): a Queued ticket the
    // build loop drains, recorded on this ticket so no later pass files a
    // second one. The marker is re-decidable, so his word merges the branch
    // once it is fixed.
    if (gate.action === 'conflict' || gate.action === 'catch-up-locally') {
      const localVerdict = null;
      const prRef = { number: pr.number, url: pr.url };
      const branch = String(prJson.headRefName || '');
      const ticketName = conflictTicketName({ pr: prRef, branch, localVerdict });
      // The catch-up ticket on file counts only while a loop still works it
      // (SP-100), so read its status: from this pass's queue read, or by id
      // when it is not there (a Live ticket is not in the open list).
      const trail = findConflictTicket(comments, pr.number);
      let filedStatus = null;
      if (trail) {
        const listed = tasks.find((t) => String(t.id).toLowerCase() === String(trail.id).toLowerCase());
        const read = listed || await readTaskOrNull(trail.id);
        filedStatus = read ? String(read.status?.status ?? '') : null;
      }
      const plan = conflictFilingPlan({ comments, prNumber: pr.number, queueTasks: tasks, ticketName, localVerdict, filedStatus });
      if (plan.act === 'cannot-tell') {
        unchecked.push(`${task.id}: PR #${pr.number} conflicts, and the catch-up ticket on file (${plan.filed.id}) could not be read — not counted as on file and nothing filed; a session must look`);
        say(task, 'unchecked', `PR #${pr.number}: ${gate.reason} — catch-up ticket ${plan.filed.id} could not be read`);
        return;
      }
      const again = plan.refiledFrom ? ` (the earlier catch-up ${plan.refiledFrom.id} is in ${plan.refiledFrom.status}; main moved again)` : '';
      const reason = conflictHandOffNotice({ commentId: decision.commentId, pr: prRef, localVerdict, filed: null }).marker.replace(/^refused:\s*/i, '');
      const alreadySaid = decision.priorRefusal === reason;
      // Said before and nothing new filed: quiet, unless it is a day old (or
      // nothing was ever filed), and then it is news again.
      const stall = alreadySaid && plan.act !== 'file'
        ? stalledHandOffPlan({ priorRefusalAt: decision.priorRefusalAt, now: Date.now(), filed: plan.filed || null, localVerdict, tag: busTag, task, pr: prRef })
        : { act: 'quiet' };
      if (stall.act === 'stalled') stalledHandOffs.push({ line: stall.line, kind: stall.kind });

      // Filing comes BEFORE the "already said" check: a hand-off written
      // before this fix (or one whose filing failed) still gets its ticket
      // on the next pass, instead of staying quiet forever.
      if (dryRun) {
        const filing = plan.act === 'file' ? `would file "${ticketName}" as Queued in list ${list}${again}`
          : plan.act === 'already-filed' ? `catch-up ticket ${plan.filed.id} already on file${plan.recorded ? '' : ' (would record it on this ticket)'}${again}`
            : 'no catch-up ticket needed';
        const stuck = stall.act === 'stalled' ? `; STUCK: ${stall.why}${project.busProject ? ' — would post it to the bus' : ''}` : '';
        say(task, plan.act === 'file' ? 'would-file-catch-up' : stall.act === 'stalled' ? 'would-report-stalled' : alreadySaid ? 'refused-quiet' : 'would-refuse', `PR #${pr.number}: ${gate.reason} — ${filing}${alreadySaid ? '; hand-off already said' : ''}${stuck}`);
        return;
      }
      let filed = plan.filed;
      if (plan.act === 'file') filed = await fileCatchUp(task, prRef, branch, ticketName, decision.commentId);
      let recordedNow = false;
      if (filed && !plan.recorded) recordedNow = await recordCatchUp(task, filed, pr.number, plan.refiledFrom);

      if (alreadySaid && !recordedNow && stall.act === 'stalled') {
        say(task, 'stalled', `PR #${pr.number}: ${stall.why}`);
        // The bus is told, and only a reminder that landed restamps the
        // marker: that stamp is the clock, so a post nobody saw must not buy
        // a quiet day. No bus: the end-of-pass list below is the only place
        // it is said, as before.
        await remindStalledHandOff({ announce, task, stall, prNumber: pr.number,
          restamp: () => markMergeHandled(decision.commentId, task, conflictHandOffNotice({ commentId: decision.commentId, pr: prRef, localVerdict, filed }).marker) });
        return;
      }
      if (alreadySaid) {
        say(task, recordedNow ? 'filed' : 'refused-quiet', recordedNow
          ? `PR #${pr.number}: ${gate.reason} — catch-up ticket ${filed.id} filed and recorded${again} (hand-off already said)`
          : `${gate.reason} (already said; nothing posted)${filed ? '' : ' — the catch-up ticket could NOT be filed, see below'}`);
        return;
      }
      const notice = conflictHandOffNotice({ commentId: decision.commentId, pr: prRef, localVerdict, filed });
      const noteId = await postNote(task, notice.body, `merge refused (${gate.reason})`);
      if (!noteId) { say(task, 'unchecked', gate.reason); return; }
      const stuck = await markMergeHandled(decision.commentId, task, notice.marker);
      say(task, 'refused', `PR #${pr.number}: ${gate.reason} — explained in comment ${noteId}, marker ${stuck ? 'verified' : 'UNVERIFIED'}${filed ? `, catch-up ticket ${filed.id}${again}` : ', NO catch-up ticket'}`);
      await announce(task, conflictBusLine({ tag: busTag, task, url: ticketUrl(task), pr: prRef, filed, branch, operatorName: who }), `PR #${pr.number} conflict handed off`);
      return;
    }

    // Red checks on a merge he has authorised (SP-505): re-run the failed
    // run once per head commit, say so on the ticket, and decide next pass.
    // Never a merge on red, never a code change, never a status move.
    if (gate.action === 'refuse' && gate.refusalCode === REFUSAL_CODES.checksRed) {
      const again = rerunDecision({ gate, prJson, comments });
      if (again.act === 'refuse-twice' || again.act === 'refuse-unstarted') { await refuse(again.reason, `PR #${pr.number} is not in a state that can be merged safely.`, gate.refusalCode); return; }
      if (again.act === 'wait') { say(task, 'waiting', `PR #${pr.number}: the automatic re-run is still going; nothing is merged on red`); return; }
      if (again.act === 'rerun') {
        if (dryRun) { say(task, 'would-rerun', `PR #${pr.number}: ${gate.reason} — would re-run run ${again.runIds.join(', ')} once for ${again.head.slice(0, 12)}`); return; }
        // The record first: a re-run that started and a note that did not post
        // would re-run twice. A failed re-run still leaves the record, so the
        // pass refuses as before instead of trying again.
        const noteId = await postNote(task, rerunNote({ head: again.head, runIds: again.runIds, names: again.names, pr: pr.number }), `re-running failed check(s) on PR #${pr.number}`);
        if (!noteId) { say(task, 'unchecked', `${gate.reason} — the re-run note FAILED to post, so nothing was re-run`); return; }
        const failures = [];
        for (const id of again.runIds) {
          const r = gh(['run', 'rerun', id, '--failed', '--repo', prRepo]);
          if (!r.ok) failures.push(`run ${id}: ${r.stderr.trim().slice(0, 200)}`);
        }
        if (failures.length) {
          // The same sentence every later pass says, so it is posted once;
          // gh's own words go on the FAILED line and in the explanation.
          const why = rerunUnstartedReason(gate, again.head);
          const detail = `the automatic re-run FAILED (${failures.join('; ')})`;
          unchecked.push(`${task.id}: PR #${pr.number}: ${gate.reason} — ${detail}`);
          say(task, 'FAILED', `${gate.reason} — ${detail}`);
          await refuse(why, `PR #${pr.number} is not in a state that can be merged safely. ${detail}`, gate.refusalCode);
          return;
        }
        const startedId = await postNote(task, rerunStartedNote({ head: again.head, runIds: again.runIds, pr: pr.number }), `re-run started on PR #${pr.number}`);
        if (!startedId) say(task, 'unchecked', `PR #${pr.number}: the re-run started but its record FAILED to post; the next pass says it was never confirmed`);
        say(task, 'rerun', `PR #${pr.number}: ${gate.reason} — re-ran run ${again.runIds.join(', ')} once for ${again.head.slice(0, 12)} (comment ${noteId}); the next pass decides`);
        return;
      }
    }

    if (gate.action === 'refuse') { await refuse(gate.reason, `PR #${pr.number} is not in a state that can be merged safely.`, gate.refusalCode); return; }

    // gate.action === 'merge'. Where the ticket goes afterwards is decided
    // from the description BEFORE merging, so the dry run can say it too.
    const fresh = await readTask(task.id);
    const dest = mergeDestination(fresh.markdown_description || fresh.description);
    const preMerge = foreign ? null : project.preMergeCommand;
    if (dryRun) {
      // SP-681: the dry run reads production too (read only), so a held
      // database pull request prints would-refuse, never would-merge.
      if (!foreign) {
        const dryHead = String(prJson.headRefOid || '');
        const dry = await databaseAnswerFor(prRepo, pr.number, dryHead);
        const held = !dry.read.ok
          ? { why: `could not read PR #${pr.number}'s files to tell whether it changes the database (${dry.read.why})` }
          : dry.read.files.length ? databaseHold({ answer: dry.answer, pr, head: dryHead, base: String(prJson.baseRefName || '') || 'main', blockOf: (f) => f }) : null;
        if (held) { say(task, 'would-refuse', `PR #${pr.number}: ${held.why}`); return; }
      }
      const step = preMerge ? `would first run the pre-merge step \`${commandLine(preMerge)}\` for ${String(prJson.headRefOid || '').slice(0, 12) || 'an unknown commit'} (not run in a dry run), then merge ` : '';
      const pinned = `pinned to the reviewed commit ${String(decision.reviewedCommit).slice(0, 12)} (the head must be it, or it plus clean catch-ups of main; not checked in a dry run) `;
      say(task, 'would-merge', `${step}PR #${pr.number} ${pinned}(${gate.reason}); then "${dest.status}" because ${dest.why}`);
      return;
    }

    // --squash, never --admin, never any force: a convenience command does not
    // get to route around a standing decision. With a project pre-merge step
    // (SP-185), the step runs first and the merge is pinned to the commit it
    // saw; a step that fails merges nothing and is refused like any gate.
    const dbReading = foreign ? null : await databaseAnswerFor(prRepo, pr.number, String(prJson.headRefOid || ''));
    const outcome = mergeWithPreMergeStep({
      command: preMerge,
      pr,
      repo: prRepo,
      headSha: String(prJson.headRefOid || ''),
      // The commit the review PASS names (SP-470): the merge is refused
      // unless the head is it plus clean catch-ups of main, and pinned.
      reviewedSha: decision.reviewedCommit,
      alsoReviewed: await catchUpReviewedCommits(comments, pr.number),
      baseBranch: String(prJson.baseRefName || ''),
      ticketId: task.id,
      runStep: (command, env, timeoutMs) => spawnSync(command[0], command.slice(1), {
        cwd: REPO_ROOT, env: { ...process.env, ...env }, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024,
      }),
      runGh: gh,
      runGit: foreign ? null : relayGit,
      timeLeftMs,
      readDatabaseFiles: foreign ? null : () => dbReading.read,
      databaseAnswer: dbReading ? dbReading.answer : null,
      blockFor: (file, commit) => sqlBlockFor(file, prRepo, commit),
    });
    if (outcome.stage === 'deferred') {
      // Nothing ran and nothing is written: his word stays unspent and the
      // next pass runs the step with a fresh budget.
      say(task, 'deferred', `PR #${pr.number}: ${outcome.why}`);
      return;
    }
    if (outcome.stage === 'pre-merge') {
      await refuse(outcome.refusal.why, outcome.refusal.plainEnglish, outcome.refusal.refusalCode);
      return;
    }
    const merged = outcome.merged;
    if (!merged.ok) { await refuse(`the merge command itself failed (${merged.stderr.trim().slice(0, 300)})`, `PR #${pr.number} could not be merged.`, REFUSAL_CODES.mergeCommandFailed); return; }

    // `gh` exiting 0 is not a merge. Read the PR back; only MERGED earns the record.
    const after = gh(['pr', 'view', String(pr.number), '--repo', prRepo, '--json', 'state,mergedAt,baseRefName']);
    let afterJson = null;
    try { afterJson = after.ok ? JSON.parse(after.stdout) : null; } catch { afterJson = null; }
    const state = String(afterJson?.state || '').toUpperCase();
    if (state !== 'MERGED') {
      unchecked.push(`${task.id}: \`gh pr merge\` exited 0 but PR #${pr.number} reads back as "${state || 'unreadable'}", not MERGED — nothing recorded on the ticket; the next pass re-decides`);
      say(task, 'unchecked', `PR #${pr.number} merge not observed`);
      return;
    }
    const mergedAt = afterJson.mergedAt || new Date().toISOString();

    // Spent forever, FIRST: if anything after this fails, the one thing that
    // must never happen (a second decision on a merged PR) still cannot.
    const record = mergedNotice({ commentId: decision.commentId, pr: { number: pr.number, url: pr.url }, mergedAt });
    await markMergeHandled(decision.commentId, task, record.marker);

    // The files the pull request made, linked on the branch it merged into
    // (SP-166). Read AFTER the merge is confirmed, so it can never stop or
    // change one; a list that cannot be read says so instead of guessing.
    const made = filesMadeLines({ repo: prRepo, branch: afterJson.baseRefName, files: readPrFiles(prRepo, pr.number) });
    if (made.problem) unchecked.push(`${task.id}: PR #${pr.number} merged, but ${made.problem} — the merge note says so`);

    const liveGate = dest.status.toLowerCase() === 'live' ? await checkLiveGate(pr.number, prRepo) : { gated: false };
    const heldForTracker = liveGate.gated && liveGate.hold;
    const body = [
      `Merged: PR #${pr.number} (${pr.url}) squash-merged into ${afterJson.baseRefName || 'main'} at ${mergedAt}, on your comment ${decision.commentId}.`,
      foreign
        ? `This repository (${prRepo}) is not the project's own and has no checks, so the merge was pinned to the commit review passed (${String(decision.reviewedCommit).slice(0, 12)}); the branch has been deleted.`
        : 'Checks were green and the branch was up to date at merge time; the branch has been deleted.',
      '',
      heldForTracker
        ? `This ticket stays where it is until the tracker on the Mini is running this merge (${dest.why}).`
        : dest.status.toLowerCase() === 'live'
          ? `This ticket is now Live (${dest.why}).`
          : `This ticket goes back to ${dest.status} for the next build pass, because ${dest.why}.`,
      '',
      ...(outcome.step ? [`The project's pre-merge step (\`${commandLine(preMerge)}\`) passed first.${outcome.step.tail ? ' Its last lines of output:' : ' It printed nothing.'}`, ...(outcome.step.tail ? ['', '```', outcome.step.tail, '```'] : []), ''] : []),
      ...(outcome.database && outcome.database.checked ? ['Spirality read the production database first: every database file in this pull request, and every earlier one on main, had run.', ''] : []),
      ...(!outcome.step && outcome.database && !outcome.database.checked ? databaseUncheckedLines(outcome.database) : []),
      ...(made.lines.length ? [...made.lines, ''] : []),
      '(Automatic — relay merge step.)',
    ].join('\n');
    await postNote(task, body, `PR #${pr.number} MERGED`);
    const moved = await moveMergedTicket(task, pr.number, dest, { gate: liveGate, prRepo });
    settled.add(task.id);
    const wentTo = moved === HELD ? 'stays until the tracker on the Mini runs it' : `-> ${dest.status}${moved ? '' : ' (MOVE FAILED, see below)'}`;
    say(task, 'merged', `PR #${pr.number} at ${mergedAt}; ticket ${wentTo} (${dest.why})`);
    await announce(task, mergedBusLine({ tag: busTag, task, url: ticketUrl(task), pr, dest, held: moved === HELD }), `PR #${pr.number} merged`);

    // main just moved: tell every ticket still in flight, so its next pass
    // catches up before review instead of after (task 86bctjffu). A merge in
    // another repository moved nothing of this project's main (SP-598).
    if (!foreign) await afterMainMoved(task, pr.number);
  };

  const tasks = await fetchAllTasks(list);
  const ready = tasks.filter((t) => isReadyToLaunch(t.status?.status)).sort(compareWithinStatus);
  const asked = tasks.filter((t) => statusOf(t) === NEEDS_YOUR_INPUT).sort(compareWithinStatus);
  console.error(`relay${dryRun ? ' — DRY RUN, nothing will be written' : ''}: ${ready.length} "Ready to launch", ${asked.length} "Needs your input" in list ${list}`);

  for (const t of ready) {
    // One ticket's crash must not end the pass for the tickets after it.
    try { await relayReadyToLaunch(t); } catch (err) {
      unchecked.push(`${t.id}: the relay stopped on this ticket (${err.message}) — nothing more was written for it`);
      say(t, 'unchecked', `the relay stopped on this ticket: ${err.message}`);
    }
  }
  /**
   * The card's own check (SP-627, lib/cardCheck.js). Returns true when this pass
   * is done with the ticket (the check handled it, or said why it did not),
   * false to carry on with the answer path. Only a `Check: secret` line is run,
   * and only NAMES are read from Doppler.
   */
  const relayCardCheck = async (task, comments, verdict) => {
    const card = newestQuestionCard({ comments, isMachine: isMachineAuthored });
    let plan = cardCheck.checkPlan({ verdict, card, comments, pr: null });
    if (plan.act === 'none') return false;
    if (plan.act === 'run') {
      const pr = handbackPr(comments);
      plan = cardCheck.checkPlan({ verdict, card, comments, pr });
      if (plan.act === 'skip' && pr && !pr.state) unchecked.push(`${task.id}: the card's check was not used: ${plan.why}`);
    }
    if (plan.act === 'skip') { say(task, 'check-skipped', plan.why); return true; }
    const result = runCardCheck(plan.check);
    const what = cardCheck.describeCheck(plan.check);
    if (result.state === 'unreadable' || result.state === 'unlisted') {
      unchecked.push(`${task.id}: the card's check (${what}) could not be run: ${result.why} — not moved this pass`);
      say(task, 'unchecked', `the check could not be run: ${result.why}`);
      return true;
    }
    if (result.state === 'not-yet') { say(task, 'check-waiting', plan.check.kind === 'project' ? `${what} is not true yet` : `still missing in Doppler: ${result.missing.join(', ')}`); return true; }
    const target = plan.target;
    if (dryRun) { say(task, 'would-check-pass', `-> "${target}": ${what} passes (card ${card.id})`); return true; }
    // The list read is minutes old: read the ticket again right before the write.
    const fresh = await readTaskOrNull(task.id);
    if (!fresh) { unchecked.push(`${task.id}: the card's check passed, but the ticket could not be re-read before the move — not moved this pass`); say(task, 'unchecked', 'could not re-read the ticket before the move'); return true; }
    const before = fresh.status?.status ?? '';
    if (before.toLowerCase() !== 'needs your input') { say(task, 'skip', `it moved to "${before || '?'}" during this pass — left where it is`); return true; }
    const rem = (fresh.assignees || []).map((a) => a.id);
    const out = await tracker.updateTask(task.id, { status: target, assignees: { add: [], rem } });
    const back = out.res.ok ? await readTaskOrNull(task.id) : null;
    const now = back?.status?.status ?? '';
    if (!out.res.ok || now.toLowerCase() !== target.toLowerCase()) {
      unchecked.push(`${task.id}: the card's check passed, but the move to "${target}" FAILED (${!out.res.ok ? `HTTP ${out.res.status}` : back ? `reads back "${now || '?'}"` : 'could not be read back'}) — the next pass tries again`);
      say(task, 'unchecked', `move to "${target}" failed`);
      return true;
    }
    const leftover = (back.assignees || []).map((a) => a.id);
    if (leftover.length) unchecked.push(`${task.id}: moved to "${now}" but assignees did not clear ([${leftover.join(', ')}])`);
    const noted = await postNote(task, cardCheck.checkPassedText({ cardId: card.id, names: plan.check.names, project: plan.check.name, target: now, at: new Date().toISOString() }),
      `the card's check passed and the ticket moved to "${now}"`);
    if (!noted) unchecked.push(`${task.id}: moved to "${now}", but the ${cardCheck.CHECK_PASSED_MARKER} note did not stick — parking this ticket here again by hand could release it again`);
    say(task, 'check-passed', `-> "${now}": ${what} (card ${card.id}), note ${noted ? 'verified' : 'UNVERIFIED'}`);
    return true;
  };
  const relayNeedsYourInput = async (task) => {
    const comments = await readComments(task.id);
    seen.set(task.id, { task, comments });
    // Anyone on the project answers the card here, not only him (SP-302).
    const read = await teamAnswerVerdict(comments);
    if (read.unreadable != null) {
      unchecked.push(`${task.id}: could not read the replies under an earlier answer (comment ${read.unreadable}) to see whether it was already acted on — not moved this pass`);
      say(task, 'unchecked', `could not read the replies under comment ${read.unreadable}`);
      return;
    }
    const { verdict } = read;
    // No answer yet: a check the card names may settle it (SP-627). His word,
    // a hand-held ticket and a handled answer all go the way they always did.
    if (verdict.state === 'none' && await relayCardCheck(task, comments, verdict)) return;
    let replies = [];
    if (verdict.state === 'answered') {
      replies = await readReplies(verdict.answer.id);
      if (replies === null) {
        unchecked.push(`${task.id}: could not read the replies under ${who}'s answer (comment ${verdict.answer.id}) — not moved this pass`);
        say(task, 'unchecked', `could not read the replies under comment ${verdict.answer.id}`);
        return;
      }
    }
    const pr = verdict.state === 'answered' ? handbackPr(comments) : null;
    // A merged PR goes to Live unless the description's "Next slice:" line
    // names more work (task 86bcrvwam) — the list read carries no markdown
    // description, so read the ticket itself, and never guess when it fails.
    let description;
    if (String(pr?.state || '').toUpperCase() === 'MERGED') {
      const out = await tracker.getTask(task.id, { markdown: true });
      if (!out.res.ok || !out.json) {
        unchecked.push(`${task.id}: ${who} answered and PR #${pr.number} is merged, but the description could not be read (HTTP ${out.res.status}) to see whether a next slice remains — not moved this pass`);
        say(task, 'unchecked', `could not read the description (HTTP ${out.res.status})`);
        return;
      }
      description = out.json.markdown_description || out.json.description || '';
    }
    const plan = handbackPlan({
      status: task.status?.status, verdict, answerReplies: replies, pr, description, noticeboard: isNoticeboard(task), operatorId: OPERATOR_ID,
    });
    if (plan.act === 'waiting') { say(task, 'waiting', `waiting on ${who}: ${plan.why}`); return; }
    if (plan.act === 'cannot-tell') {
      unchecked.push(`${task.id}: ${who} answered, but ${plan.why}`);
      say(task, 'unchecked', plan.why);
      await sayCannotAct(task, verdict.answer.id, replies, plan.why);
      return;
    }
    if (plan.act === 'merge') {
      // His answer is the card's merge choice (SP-506): the merge step decides.
      // A refusal there leaves the ticket in his status; it is never moved to
      // Rework on a merge answer.
      await relayReadyToLaunch(task, { choice: { letter: plan.letter, cardAt: plan.cardAt } });
      return;
    }
    if (plan.act === 'no-merge-offered') {
      const answerId = verdict.answer.id;
      if (dryRun) { say(task, 'would-say-no-merge-offered', `under ${who}'s comment ${answerId}: ${plan.why}`); return; }
      const note = await tracker.replyToComment(answerId, { comment_text: noMergeOfferedText({ at: new Date().toISOString() }) });
      const back = note.res.ok ? await readReplies(answerId) : null;
      if (!(back && repliesShowNoMergeOffered(back))) {
        unchecked.push(`${task.id}: ${who} said to merge on a card that offered no merge, and the reply saying so ${note.res.ok ? 'did not read back' : `FAILED (HTTP ${note.res.status})`} under comment ${answerId}`);
        say(task, 'unchecked', 'the no-merge reply did not stick');
        return;
      }
      say(task, 'no-merge-offered', `${plan.why} — said under ${who}'s comment ${answerId}`);
      return;
    }
    if (plan.act !== 'move') { say(task, plan.act, plan.why); return; }

    const target = plan.target;
    const answerId = verdict.answer.id;
    if (dryRun) { say(task, 'would-hand-back', `-> "${target}" on ${who}'s comment ${answerId}: ${plan.why}`); return; }

    // The status above came from the list read at the start of the pass, and
    // the merge lane may have spent minutes since. Read it again right before
    // the write, the guard --if-status gives every other writer: if he moved
    // or re-parked it meanwhile, his move stands.
    const fresh = await readTaskOrNull(task.id);
    if (!fresh) {
      unchecked.push(`${task.id}: ${who} answered, but the ticket could not be re-read before the move — not moved this pass`);
      say(task, 'unchecked', 'could not re-read the ticket before the move');
      return;
    }
    const before = fresh.status?.status ?? '';
    if (before.toLowerCase() !== 'needs your input') {
      say(task, 'skip', `it moved to "${before || '?'}" during this pass — left where it is`);
      return;
    }

    // A merged PR whose merge changed a file the tracker loads waits for the
    // running tracker before the ticket is Live (SP-617).
    const handbackGate = target.toLowerCase() === 'live' && String(pr?.state || '').toUpperCase() === 'MERGED'
      ? await checkLiveGate(pr.number, pr.owner && pr.repo ? `${pr.owner}/${pr.repo}` : repo) : { gated: false };
    if (handbackGate.gated && handbackGate.hold) {
      await holdTicket(task, pr.number, handbackGate);
      say(task, 'held', `PR #${pr.number} is merged, but the tracker on the Mini is not running it yet; the ticket stays in "${before}" until it is`);
      return;
    }

    // A machine status carries no assignees (the handoff rule): clear them in
    // the same write, then read the ticket back before believing either half.
    const rem = (fresh.assignees || []).map((a) => a.id);
    const out = await tracker.updateTask(task.id, { status: target, assignees: { add: [], rem } });
    const back = out.res.ok ? await readTaskOrNull(task.id) : null;
    const now = back?.status?.status ?? '';
    if (!out.res.ok || now.toLowerCase() !== target.toLowerCase()) {
      const why = !out.res.ok ? `HTTP ${out.res.status}`
        : back ? `the ticket reads back as "${now || '?'}"` : 'the ticket could not be read back';
      // Still in his status (or unreadable): the next pass re-derives it and
      // retries. Anywhere else: no pass reads it again, and the note says so.
      const stillHis = !back || now.toLowerCase() === 'needs your input';
      unchecked.push(stillHis
        ? `${task.id}: ${who} answered, but the move to "${target}" FAILED (${why}) — still in "${before}"; the next pass re-derives it and tries again`
        : `${task.id}: ${who} answered; the move to "${target}" was accepted but the ticket reads back as "${now}" — a session must look, no later pass will retry`);
      // Noted on his answer ONCE, not once per pass: a status write that keeps
      // failing would otherwise write the same note every ten minutes. Read
      // back like every other write.
      if (!plan.failureNoted) {
        const at = new Date().toISOString();
        const text = stillHis
          ? handbackFailureText({ target, status: before, why, at })
          : `${HANDBACK_FAILURE_MARKER} Your answer was delivered, but returning this ticket to "${target}" `
            + `did not stick: it reads back as "${now}". The relay only reads tickets in "Needs your input", `
            + `so no later pass will retry this; a session needs to look. (Automatic — bus-relay, ${at}.)`;
        const note = await tracker.replyToComment(answerId, { comment_text: text });
        const noteBack = note.res.ok ? await readReplies(answerId) : null;
        if (!(noteBack && repliesShowHandbackFailure(noteBack))) {
          unchecked.push(`${task.id}: could not record the failed move on comment ${answerId} either (${note.res.ok ? 'it did not read back' : `HTTP ${note.res.status}`})`);
        }
      }
      say(task, 'unchecked', `move to "${target}" failed (${why})`);
      return;
    }
    const leftover = (back.assignees || []).map((a) => a.id);
    if (leftover.length) unchecked.push(`${task.id}: moved to "${now}" but assignees did not clear ([${leftover.join(', ')}])`);
    await releaseNote(task, pr?.number, handbackGate);

    // The move stuck, so his answer is spent. Written AFTER the read-back,
    // never before: a marker on a move that did not happen would stop the
    // retry. If it does not stick, the cost is that re-parking this ticket by
    // hand could release it again, and that is said out loud.
    const done = await tracker.replyToComment(answerId, {
      comment_text: handbackDoneText({ target: now, at: new Date().toISOString() }),
    });
    const doneBack = done.res.ok ? await readReplies(answerId) : null;
    const stuck = Boolean(doneBack && repliesShowHandbackDone(doneBack));
    if (!stuck) unchecked.push(`${task.id}: moved to "${now}", but the hand-back marker on comment ${answerId} ${done.res.ok ? 'did not read back' : `FAILED (HTTP ${done.res.status})`} — parking this ticket here again by hand could release it again`);
    say(task, 'handed-back', `-> "${now}" on ${who}'s comment ${answerId}, marker ${stuck ? 'verified' : 'UNVERIFIED'}: ${plan.why}`);
  };

  for (const t of asked) {
    try { await relayNeedsYourInput(t); } catch (err) {
      unchecked.push(`${t.id}: the relay stopped on this ticket (${err.message}) — nothing more was written for it`);
      say(t, 'unchecked', `the relay stopped on this ticket: ${err.message}`);
    }
  }

  // ── The auto-merge lanes: announce, wait the hour, merge (SP-202, SP-203) ─
  // Lanes A and B (docs/LOOP_CONTRACT.md, "The auto-merge
  // lanes"), run only for the lanes the project config lists; with
  // none listed nothing below reads or writes anything. They run AFTER both
  // loops above, so the self-disable judges the whole pass's account of what
  // it could not check. At the end of an unopposed hour they merge
  // (SP-203), through laneMerge and recordLaneMerge above.
  // SP-203: the lane's merge and its bookkeeping are the phrase merge's own
  // steps above (the pre-merge step, `gh pr merge --squash` pinned to the
  // commit, the MERGED read-back, the Live move, MAIN MOVED), so the two
  // paths cannot drift. Only the authorization differs: the hour, not his word.
  const laneMerge = async ({ task, pr, view }) => {
    // The lanes merge on the hour, not his word, but on the same reviewed
    // commit (SP-470): read from the newest verdict the loop wrote, read now.
    const laneRead = await readCommentsOrProblem(task.id);
    if (!laneRead.comments) return { outcome: 'refused', why: `the ticket's comments could not be read to find the commit review passed (${laneRead.problem})` };
    const laneVerdict = byDateNewestFirst(laneRead.comments).find(isLoopVerdict);
    const laneDb = await databaseAnswerFor(repo, pr.number, String(view.headRefOid || ''));
    const outcome = mergeWithPreMergeStep({
      command: project.preMergeCommand,
      pr,
      repo,
      headSha: String(view.headRefOid || ''),
      reviewedSha: laneVerdict && isReviewPassed(laneVerdict.comment_text) ? reviewedCommitOf(laneVerdict.comment_text) : '',
      alsoReviewed: await catchUpReviewedCommits(laneRead.comments, pr.number),
      baseBranch: String(view.baseRefName || ''),
      ticketId: task.id,
      runStep: (command, env, timeoutMs) => spawnSync(command[0], command.slice(1), {
        cwd: REPO_ROOT, env: { ...process.env, ...env }, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024,
      }),
      runGh: gh,
      runGit: relayGit,
      timeLeftMs,
      readDatabaseFiles: () => laneDb.read,
      databaseAnswer: laneDb.answer,
      blockFor: (file, commit) => sqlBlockFor(file, repo, commit),
    });
    if (outcome.stage === 'deferred') return { outcome: 'deferred', why: outcome.why };
    if (outcome.stage === 'pre-merge') return { outcome: 'refused', why: outcome.refusal.why };
    if (!outcome.merged.ok) return { outcome: 'refused', why: `the merge command itself failed (${outcome.merged.stderr.trim().slice(0, 300)})` };
    // `gh` exiting 0 is not a merge. Only MERGED, read back, is one.
    const after = gh(['pr', 'view', String(pr.number), '--repo', repo, '--json', 'state,mergedAt,mergeCommit']);
    let afterJson = null;
    try { afterJson = after.ok ? JSON.parse(after.stdout) : null; } catch { afterJson = null; }
    const state = String(afterJson?.state || '').toUpperCase();
    if (state !== 'MERGED') return { outcome: 'not-observed', why: `\`gh pr merge\` exited 0 but PR #${pr.number} reads back as "${state || 'unreadable'}", not MERGED` };
    return { outcome: 'merged', mergedAt: afterJson.mergedAt || new Date().toISOString(), base: String(view.baseRefName || ''), commit: String(afterJson.mergeCommit?.oid || '') };
  };

  /** After a lane merge: the note, the Live (or Queued) move, MAIN MOVED. Problems are returned, never thrown. */
  const recordLaneMerge = async ({ task, pr, laneName, mergedAt, base = '', alreadyMerged = false }) => {
    const fresh = await readTaskOrNull(task.id);
    if (!fresh) return { ok: false, dest: null, problems: [`${task.id}: PR #${pr.number} is merged, but the ticket could not be read to move it on — move it by hand`] };
    const dest = mergeDestination(fresh.markdown_description || fresh.description);
    const made = alreadyMerged ? { lines: [], problem: '' } : filesMadeLines({ repo, branch: base || 'main', files: readPrFiles(repo, pr.number) });
    if (made.problem) unchecked.push(`${task.id}: PR #${pr.number} merged, but ${made.problem} — the merge note says so`);
    const liveGate = dest.status.toLowerCase() === 'live' ? await checkLiveGate(pr.number) : { gated: false };
    const heldForTracker = liveGate.gated && liveGate.hold;
    const body = [
      alreadyMerged
        ? `PR #${pr.number} (${pr.url}) is already merged${mergedAt ? ` (at ${mergedAt})` : ''}, so Lane ${laneName} has nothing left to merge.`
        : `Merged by Lane ${laneName}: PR #${pr.number} (${pr.url}) squash-merged into ${base || 'main'} at ${mergedAt}. The hour announced on this ticket ended with no comment from ${who}.`,
      ...(alreadyMerged ? [] : ['A review PASS was on file, checks were green and the branch was up to date at merge time.']),
      '',
      heldForTracker
        ? `This ticket stays where it is until the tracker on the Mini is running this merge (${dest.why}).`
        : dest.status.toLowerCase() === 'live'
          ? `This ticket is now Live (${dest.why}).`
          : `This ticket goes back to ${dest.status} for the next build pass, because ${dest.why}.`,
      '',
      ...(made.lines.length ? [...made.lines, ''] : []),
      `(Automatic — Lane ${laneName}, relay auto-merge.)`,
    ].join('\n');
    await postNote(task, body, `PR #${pr.number} MERGED by Lane ${laneName}`);
    const moved = await moveMergedTicket(task, pr.number, dest, { gate: liveGate });
    settled.add(task.id);
    say(task, alreadyMerged ? 'already-merged' : 'merged', moved === HELD
      ? `Lane ${laneName}: PR #${pr.number}; ticket stays until the tracker on the Mini runs it (${dest.why})`
      : `Lane ${laneName}: PR #${pr.number}; ticket -> ${dest.status}${moved ? '' : ' (MOVE FAILED, see below)'} (${dest.why})`);
    if (!alreadyMerged) {
      await afterMainMoved(task, pr.number);
    }
    // postNote, moveMergedTicket and tellMainMoved report into `unchecked` themselves.
    return { ok: Boolean(moved), held: moved === HELD, dest, problems: [] };
  };

  const lanes = Array.isArray(project.autoMergeLanes) ? project.autoMergeLanes : [];
  if (lanes.length) {
    const candidates = ready
      .filter((t) => !settled.has(t.id) && seen.has(t.id))
      .map((t) => seen.get(t.id));
    let laneOut;
    try {
      laneOut = await runLanePass({
        lanes,
        governancePaths: Array.isArray(project.governancePaths) ? project.governancePaths : null,
        candidates,
        switchTickets: [...seen.values()],
        operatorId: OPERATOR_ID,
        operatorName: who,
        mergePhrase: (project.mergePhrases || [])[0] || 'merge',
        repo,
        unchecked,
        dryRun,
        clock: clockAt,
        tag: machineSenderTag('relay'),
        io: { ...laneIo(repo), merge: laneMerge, recordMerge: recordLaneMerge },
        log: (line) => console.error(line),
      });
    } catch (err) {
      unchecked.push(`the auto-merge lanes stopped (${err.message}) — nothing more was written for them this pass`);
    }
    if (laneOut?.ran) {
      console.log(laneOut.line);
      if (laneOut.busSkipped.length) {
        console.error(`\nBUS — ${laneOut.busSkipped.length} post(s) or read(s) did not land:`);
        for (const line of laneOut.busSkipped) console.error(`  - ${line}`);
      }
    }
  }

  // Spirality's releases (SP-277): a project whose Quiet Days Before Moving
  // is above 0 moves to the newest release once it has run that long on
  // Spirality's own lanes with no alarm on Spirality's bus. Only the relay of
  // the tracker's home project does it, for every other project.
  if (project.tracker === 'api') {
    try {
      const follow = await releaseFollowStep({ dryRun });
      for (const l of follow.lines) console.log(l);
      unchecked.push(...follow.problems);
    } catch (err) {
      unchecked.push(`release-follow stopped (${err.message}); no project was moved by it this pass`);
    }
  }

  if (stalledHandOffs.length) {
    console.error(`\n${stalledSummaryHeadline(stalledHandOffs.map((h) => h.kind))} — ${stalledHandOffs.length} approved merge(s) are not moving:`);
    for (const h of stalledHandOffs) console.error(`  - ${h.line}`);
  }
  if (unchecked.length) {
    console.error(`\nUNCHECKED — ${unchecked.length} step(s) failed and say so:`);
    for (const line of unchecked) console.error(`  - ${line}`);
  }
  console.error(`relay done: ${ready.length + asked.length} ticket(s) looked at${dryRun ? ', nothing written (dry run)' : ''}.`);
  reportLimits();
  process.exit(unchecked.length ? 1 : 0);

} else if (cmd === 'bus-post' || cmd === 'bus-read') {
  // The bus (SP-24, lib/trackerBus.js): the project's alarm channel, a
  // tracker project of its own named in the project config. ClickUp has its
  // own bus in StarCaster's code; this door does not pretend to be it.
  if (project.tracker !== 'api') {
    console.error(`${cmd}: the bus is a tracker project, and this project's tracker is "${project.tracker}". Nothing was ${cmd === 'bus-post' ? 'posted' : 'read'}.`);
    process.exit(2);
  }
  // A post goes to the alarm bus (SP-514): the project's own, or else the
  // tracker home project's, its text starting with the project's name. A read
  // is only ever of the project's own bus.
  const alarm = cmd === 'bus-post' ? alarmBus() : { bus: project.busProject, viaHome: false };
  const bus = alarm.bus;
  if (!bus) {
    console.error(`${cmd}: this project has no bus${cmd === 'bus-post' && alarm.why ? ` (${alarm.why})` : ''}. Name its tracker project as "busProject" in the project config (docs/TRACKER_MVP.md, "The bus"). Nothing was ${cmd === 'bus-post' ? 'posted' : 'read'}.`);
    process.exit(2);
  }
  const listed = await tracker.listTasksPage(bus, 0, { includeClosed: true });
  if (!listed.res.ok || !Array.isArray(listed.json?.tasks)) {
    if (listed.res.status === 404) {
      console.error(`${cmd}: the tracker has no project "${bus}" that this loop can see. Create it on the tracker's Projects page (or put this loop on it). Nothing was ${cmd === 'bus-post' ? 'posted' : 'read'}.`);
      process.exit(1);
    }
    die(`read the bus project ${bus}`, listed);
  }

  if (cmd === 'bus-post') {
    const bodyFile = arg('body-file');
    if (!bodyFile) usage();
    const post = trackerBus.renderBusPost({ text: alarm.viaHome ? trackerBus.labelPost(alarm.label, readBody(bodyFile)) : readBody(bodyFile), node: arg('from') || hostname(), at: trackerBus.mountainTime(Date.now()) });
    if (!post) { console.error('bus-post: the message is empty. Nothing was posted.'); process.exit(2); }
    let chat = trackerBus.pickTeamChat(trackerBus.busTickets(listed.json.tasks, { ownQueue: true }));
    if (!chat) {
      // The tag that keeps it off the work counts and in what bus-read reads
      // (SP-356): saved on the project first, so the Tags page lists it.
      const tagWord = trackerBus.NOTICEBOARD_TAG;
      const saved = await tracker.listProjectTags(bus);
      if (!saved.res.ok || !Array.isArray(saved.json?.tags)) die(`read the tags of ${bus}`, saved);
      if (!saved.json.tags.some((g) => String(g.name).toLowerCase() === tagWord)) {
        const add = await tracker.addProjectTag(bus, tagWord, 'A standing ticket that is not work: Team chat and other boards. No loop builds it.');
        if (!add.res.ok && add.res.status !== 409) die(`save the ${tagWord} tag on ${bus}`, add);
        const again = await tracker.listProjectTags(bus);
        if (!again.res.ok || !Array.isArray(again.json?.tags) || !again.json.tags.some((g) => String(g.name).toLowerCase() === tagWord)) {
          console.error(`bus-post: the ${tagWord} tag did NOT read back on ${bus}'s tag list. Nothing was created or posted.`);
          process.exit(1);
        }
      }
      const made = await tracker.createTask(bus, {
        name: FALLBACK_TASK_NAME, markdown_description: trackerBus.renderTeamChatSeed(), status: trackerBus.TEAM_CHAT_STATUS,
        tags: [tagWord], ...LOOP_FILING_CLASS,
      });
      if (!made.res.ok) die(`create the "${FALLBACK_TASK_NAME}" ticket in ${bus}`, made);
      chat = await readTask(made.json.id);
      if (String(chat.name) !== FALLBACK_TASK_NAME) {
        console.error(`bus-post: created ${made.json.id}, but it read back named ${JSON.stringify(chat.name)}. Nothing was posted.`);
        process.exit(1);
      }
      // Live keeps every loop from claiming it, the tag keeps it off the
      // work counts and in what bus-read reads (rule 5: read both back).
      const unstuck = trackerBus.teamChatReadBackProblems(chat);
      if (unstuck.length) {
        console.error(`bus-post: created ${chat.id} "${chat.name}", but ${unstuck.join('; and ')}. Nothing was posted; put that right on the page.`);
        process.exit(1);
      }
      const classWrong = classMismatches(chat, LOOP_FILING_CLASS);
      if (classWrong.length) console.error(`bus-post: created ${chat.id}, but its class did not stick (${classWrong.join('; ')}); set it with classify.`);
      console.error(`bus-post: there was no "${FALLBACK_TASK_NAME}" ticket in ${bus}; created ${chat.id} in ${trackerBus.TEAM_CHAT_STATUS}, tagged ${trackerBus.NOTICEBOARD_TAG} (both read back).`);
    }
    const { id } = await postComment(chat.id, { comment_text: post });
    console.log(`Posted to the bus: comment ${id} on ${chat.id} "${chat.name}" in ${bus} (verified by reading it back).`);
    console.log(`  ${filedTrackerUrl() || project.trackerUrl}/t/${chat.id}`);
    // How loud it is (SP-163): the tracker sends the text, so this says what it will do, not that it did.
    console.log(trackerBus.isAlarmPost(post)
      ? `  It starts with ${trackerBus.ALARM_PREFIX}, so the tracker texts it to ${bus}'s alert phone (none set: no text; the tracker's log says which).`
      : `  Not an alarm (no ${trackerBus.ALARM_PREFIX} at the start), so no text: it counts in the page's "New on the Bus" number.`);
  } else {
    const since = trackerBus.parseSince(arg('since'));
    if (since && typeof since === 'object') { console.error(`bus-read: ${since.error}. Nothing was read.`); process.exit(2); }
    // One unreadable ticket must not hide the rest (Dane's stop word on Team
    // chat above all): name it, carry on, and fail at the end.
    const tickets = [];
    const unread = [];
    const ownQueue = trackerBus.busIsOwnQueue(project);
    for (const t of trackerBus.busTickets(listed.json.tasks, { ownQueue })) {
      const read = await readCommentsOrProblem(t.id);
      if (read.problem) { unread.push(t); console.error(`bus-read: could NOT read the comments on ${t.id} "${t.name}" (${read.problem}); its messages are missing below.`); continue; }
      tickets.push({ id: t.id, name: t.name, comments: read.comments });
    }
    const messages = trackerBus.busMessages(tickets, { operatorId: OPERATOR_ID, operatorOnly: flag('operator'), since });
    for (const m of messages) console.log(trackerBus.busLine(m));
    console.error(`${messages.length} message(s) on the bus (${bus}, ${tickets.length} ${ownQueue ? 'noticeboard ' : ''}ticket(s) read in full)${flag('operator') ? ', the operator\'s only' : ''}${since != null ? ` after ${trackerBus.mountainTime(since)}` : ''}.`);
    if (unread.length) {
      console.error(`bus-read FAILED on ${unread.length} ticket(s): ${unread.map((t) => t.id).join(', ')}. The list above is incomplete.`);
      reportLimits();
      process.exit(1);
    }
  }
  reportLimits();

} else if (cmd === 'tickets') {
  // Tickets as data (SP-205, lib/ticketsJson.js): what StarCaster's scheduled
  // checks read instead of ClickUp's API. Read-only. Every read must come
  // back, or nothing is printed: a check that counts half a list as the whole
  // reports a quiet queue that is not quiet.
  if (!flag('json')) {
    console.error('tickets: say --json (the one format it prints). Nothing was read.');
    usage();
  }
  const slug = arg('project');
  if (process.argv.includes('--project') && !slug) usage();
  const list = slug || LOOP_QUEUE_LIST;
  const withComments = flag('comments');
  const withWaits = flag('waits');
  const listed = await fetchAllTasks(list, { includeClosed: flag('include-closed'), strict: true, markdown: withWaits });
  const out = [];
  const problems = [];
  for (const t of listed) {
    const since = await tracker.getTimeInStatus(t.id);
    const statusSince = since.res.ok ? ticketsJson.statusSinceFrom(since.json) : null;
    if (!since.res.ok || !statusSince) {
      problems.push({ id: t.id, what: 'status history', problem: since.res.ok ? 'no time it entered its status' : `HTTP ${since.res.status}${since.json?.err ? `: ${since.json.err}` : ''}` });
    }
    let comments;
    if (withComments) {
      const read = await readCommentsOrProblem(t.id);
      if (read.problem) problems.push({ id: t.id, what: 'comments', problem: read.problem });
      else comments = read.comments;
    }
    out.push(ticketsJson.ticketJson(t, { statusSince, comments, operatorId: OPERATOR_ID, waits: withWaits ? waitsOn(waitsOnText(t)) : undefined }));
  }
  const failed = ticketsJson.failedReadsLine(problems);
  if (failed) {
    console.error(failed);
    reportLimits();
    process.exit(1);
  }
  console.log(JSON.stringify(out, null, 2));
  console.error(`${out.length} ticket(s) in ${slug || (project.tracker === 'api' ? project.projectSlug : `list ${LOOP_QUEUE_LIST}`)}${flag('include-closed') ? ', Live included' : ', open only'}${withComments ? ', with their comments' : ''}.`);
  reportLimits();

} else if (cmd === 'replies') {
  // One comment's reply thread as data (SP-267): stale-answer reads it, only
  // for an answer already past its threshold, to see the relay's
  // `[bus-relay-handback-done]` reply, the same marker the relay itself treats
  // as "this answer is spent". Read-only. The ticket's comments are read first
  // because the tracker finds a comment's replies through its ticket.
  const task = arg('task');
  const commentId = arg('comment');
  if (!task || !commentId || !flag('json')) usage();
  const read = await readCommentsOrProblem(task);
  if (read.problem) {
    console.error(`replies FAILED: the comments on ${task} could not be read (${read.problem}), so nothing was printed.`);
    process.exit(1);
  }
  if (!read.comments.some((c) => String(c.id) === String(commentId))) {
    console.error(`replies FAILED: ${task} has no top-level comment ${commentId}, so nothing was printed.`);
    process.exit(1);
  }
  const out = await tracker.listReplies(commentId);
  const replies = out.res.ok ? (out.json?.comments || out.json?.replies) : null;
  if (!Array.isArray(replies)) {
    console.error(`replies FAILED: the replies to comment ${commentId} could not be read (${out.res.ok ? 'no reply list in the answer' : `HTTP ${out.res.status}`}), so nothing was printed.`);
    process.exit(1);
  }
  console.log(JSON.stringify(replies.map((c) => ticketsJson.commentJson(c, { operatorId: OPERATOR_ID })), null, 2));
  console.error(`${replies.length} repl(ies) to comment ${commentId} on ${task}.`);
  reportLimits();

} else if (cmd === 'status-moves') {
  // Each recently edited ticket's status moves (SP-705), for the claim-churn
  // alarm in scripts/loop_throughput.mjs. A claim edits the ticket, so a ticket
  // not edited inside the window cannot have been claimed in it, and its history
  // is not read (one request per ticket otherwise). Every read must come back,
  // or nothing is printed: half a list would read as a quiet queue.
  if (!flag('json')) {
    console.error('status-moves: say --json (the one format it prints). Nothing was read.');
    usage();
  }
  const within = process.argv.includes('--within-hours') ? Number(arg('within-hours')) : 24;
  if (!Number.isFinite(within) || within <= 0) {
    console.error('status-moves: --within-hours needs a number of hours above 0. Nothing was read.');
    process.exit(2);
  }
  const cutoff = Date.now() - within * 3600 * 1000;
  const listed = await fetchAllTasks(LOOP_QUEUE_LIST, { includeClosed: true, strict: true });
  const out = [];
  const problems = [];
  for (const t of listed.filter((x) => !isNoticeboard(x))) {
    const updated = Number(t.date_updated);
    // An edit time that cannot be read is read in full, never assumed old.
    if (Number.isFinite(updated) && updated < cutoff) continue;
    const read = await tracker.getStatusHistory(t.id);
    if (read.unsupported) { console.error(`status-moves: ${read.json.err}`); reportLimits(); process.exit(1); }
    if (read.res.ok && Array.isArray(read.json?.moves)) {
      out.push({ id: String(t.id), name: t.name, status: String(t.status?.status ?? '').toLowerCase(), moves: read.json.moves });
    } else {
      problems.push(`${t.id} (HTTP ${read.res.status}${read.json?.err ? `: ${read.json.err}` : ''})`);
    }
  }
  if (problems.length) {
    console.error(`status-moves FAILED: ${problems.length} ticket history read(s) did not come back, so nothing was printed: ${problems.join('; ')}`);
    reportLimits();
    process.exit(1);
  }
  console.log(JSON.stringify(out));
  console.error(`status-moves: ${out.length} ticket(s) edited in the last ${within} hour(s) of ${listed.length}.`);
  reportLimits();

} else if (cmd === 'stage-counts') {
  // Every stage counted, as JSON, for StarCaster's weekly report
  // (lib/stageCounts.js holds the shape and the counting). Read-only. `--list`
  // is StarCaster's spelling and means the same as `--project`.
  for (const name of ['project', 'list', 'since', 'until']) {
    if (process.argv.includes(`--${name}`) && !arg(name)) usage();
  }
  if (arg('project') && arg('list') && arg('project') !== arg('list')) {
    console.error(`stage-counts: --project "${arg('project')}" and --list "${arg('list')}" name two different places; give one. Nothing was read.`);
    process.exit(2);
  }
  const since = arg('since');
  const until = arg('until');
  // The dates are checked before anything is read: a typo is found for free.
  const window = stageCounts.parseWindow(since, until);
  if (window.error) {
    console.error(`stage-counts: ${window.error} Nothing was read.`);
    process.exit(2);
  }
  const list = arg('project') || arg('list') || LOOP_QUEUE_LIST;
  // On the tracker the configured list id stands for this project: say its name.
  const where = String(list) === String(LOOP_QUEUE_LIST) && project.tracker === 'api' ? project.projectSlug : list;
  const tickets = await fetchAllTasks(list, { includeClosed: true, strict: true });
  // Each ticket's history only when there is a window to count in it. Every
  // one must come back, or nothing is printed: a report that counts half the
  // history as the whole of it prints a quiet week that was not quiet.
  const histories = new Map();
  const problems = [];
  if (window.cutoff != null) {
    // A noticeboard is left out of the counts (SP-357), so its history is not read.
    for (const t of tickets.filter((x) => !isNoticeboard(x))) {
      const read = await tracker.getStatusHistory(t.id);
      if (read.res.ok && Array.isArray(read.json?.moves)) histories.set(String(t.id), read.json.moves);
      else problems.push({ id: t.id, problem: read.res.ok ? 'no status moves in the answer' : `HTTP ${read.res.status}${read.json?.err ? `: ${read.json.err}` : ''}` });
    }
  }
  const failed = stageCounts.failedHistoryLine(problems);
  if (failed) {
    console.error(failed);
    reportLimits();
    process.exit(1);
  }
  console.log(JSON.stringify(stageCounts.countStages(tickets, { list: where, since, until, window, histories }), null, 2));
  const boards = tickets.filter((x) => isNoticeboard(x)).length;
  console.error(`stage-counts: ${tickets.length - boards} ticket(s) in ${where}${boards ? ` (${boards} noticeboard(s) left out)` : ''}${window.cutoff == null ? ', no window' : `, window ${since} to ${until || 'now'} (UTC days)`}.`);
  reportLimits();

} else if (cmd === 'settings') {
  // The pipeline controls Dane sets on the Settings page (SP-224), for the
  // lanes to read: this project's, as the project config names it, never a
  // literal. Every control is printed, defaults included, or nothing is: a
  // lane that reads half a list would run on a default it was told to drop.
  const out = await tracker.pipelineSettings();
  if (!out.res.ok) die('read the pipeline controls', out);
  const lines = out.json.controls.map((c) => `${c.key}=${c.value}`);
  if (out.json.controls.some((c) => typeof c.key !== 'string' || c.value == null)) {
    console.error('read the pipeline controls FAILED — the tracker answered a control without a name or a value. Nothing was printed.');
    process.exit(1);
  }
  for (const l of lines) console.log(l);
  const changed = out.json.controls.filter((c) => !c.isDefault).length;
  console.error(`settings: ${lines.length} pipeline control(s) for ${project.projectSlug}, ${changed} changed from the default.`);
  reportLimits();

} else if (cmd === 'health-report') {
  // A project's own watchdog says how one check is (lib/healthReport.mjs),
  // for the Reporting page's Overall Health. The success line is printed only
  // once the tracker reads the same report back.
  const refuse = (why) => { console.error(`health-report: refused — ${why} Nothing was saved.`); reportLimits(); process.exit(2); };
  if (flag('clear')) {
    if (['state', 'every', 'note'].some((k) => flag(k))) refuse('--clear takes only --check, not --state, --every or --note.');
    const name = arg('check');
    if (!name || !name.trim()) refuse('--clear needs --check <name>.');
    const gone = await tracker.clearHealth(name.trim());
    if (gone.unsupported) refuse(gone.json.err);
    if (!gone.res.ok) die('clear the health report', gone);
    const back = await tracker.healthReports();
    if (!back.res.ok) die('read the health reports back', back);
    if (!Array.isArray(back.json?.reports) || back.json.reports.some((r) => r.check === name.trim())) {
      console.error(`health-report FAILED — "${name.trim()}" is still there after the clear; treat it as not cleared.`);
      reportLimits();
      process.exit(1);
    }
    console.log(`${name.trim()}\t${gone.json?.cleared ? 'cleared' : 'none'}`);
    console.error(gone.json?.cleared ? `health-report: ${project.projectSlug} "${name.trim()}" cleared, read back as gone.` : `health-report: ${project.projectSlug} had no "${name.trim()}" report; nothing to clear.`);
    reportLimits();
    process.exit(0);
  }
  const every = arg('every');
  if (flag('note') && arg('note') == null) refuse('--note needs its line after it.');
  const read = readHealthReport({ check: arg('check'), state: arg('state'), note: arg('note', ''), every: /^[0-9]+$/.test(every ?? '') ? Number(every) : null });
  if (read.problem) refuse(read.problem);
  const sent = await tracker.reportHealth(read.report);
  if (sent.unsupported) refuse(sent.json.err);
  if (!sent.res.ok) die('save the health report', sent);
  const back = await tracker.healthReports();
  if (!back.res.ok) die('read the health report back', back);
  const kept = back.json?.reports?.find((r) => r.check === read.report.check);
  const wrong = !kept || kept.at !== sent.json?.at || ['state', 'note', 'every'].some((k) => kept[k] !== read.report[k]);
  if (wrong) {
    console.error(`health-report FAILED — "${read.report.check}" did not read back as sent; treat it as not saved.`);
    reportLimits();
    process.exit(1);
  }
  console.log(`${kept.check}\t${kept.state}\t${kept.at}`);
  console.error(`health-report: ${project.projectSlug} "${kept.check}" is ${kept.state}, read back.`);
  reportLimits();

} else if (cmd === 'health-reports') {
  // Read-only: what this project's checks last said, for /my-move
  // (commands/my-move/SKILL.md). A report unrenewed for twice its own
  // `every` is marked STALE: its state may be out of date.
  const read = await tracker.healthReports();
  if (read.unsupported) { console.error(`health-reports: ${read.json.err}`); reportLimits(); process.exit(1); }
  if (!read.res.ok) die('read the health reports', read);
  if (!Array.isArray(read.json?.reports)) {
    console.error('health-reports FAILED — the tracker answered without a list of reports. Nothing was printed.');
    reportLimits();
    process.exit(1);
  }
  const now = Date.now();
  const ago = (at) => {
    const t = Date.parse(at);
    if (Number.isNaN(t)) return 'unknown time';
    const mins = Math.max(0, Math.round((now - t) / 60_000));
    if (mins < 60) return `${mins} min ago`;
    return mins < 2880 ? `${Math.round(mins / 60)} hr ago` : `${Math.round(mins / 1440)} days ago`;
  };
  for (const r of read.json.reports) {
    const cells = [project.projectSlug, r.check, r.state, r.note || '(no note)', ago(r.at)];
    if (reportIsStale(r, now)) cells.push('STALE');
    console.log(cells.join('\t'));
  }
  console.error(`health-reports: ${read.json.reports.length} report(s) for ${project.projectSlug}.`);
  reportLimits();

} else if (cmd === 'project-lanes') {
  // A project's own lanes (its config's `projectLanes`, SP-401) to the
  // tracker, which cannot read the config for itself: each lane it keeps
  // gets a `paused.<lane>` switch on the project's Settings page. Run by
  // onboarding and by hand. Sends the whole list (an empty one too), then
  // reads the controls back and checks every lane has its switch.
  const lanes = [...project.projectLanes];
  const sent = await tracker.setProjectLanes(lanes);
  if (sent.unsupported) {
    console.error(`project-lanes: refused — ${sent.json?.err || 'this project keeps no pipeline controls'}`);
    reportLimits();
    process.exit(2);
  }
  if (!sent.res.ok) die('send the project\'s lanes', sent);
  const kept = Array.isArray(sent.json?.lanes) ? sent.json.lanes : null;
  if (!kept || JSON.stringify(kept) !== JSON.stringify(lanes)) {
    console.error(`send the project's lanes FAILED — the tracker answered ${kept ? kept.join(', ') || 'none' : 'without a list'}, not ${lanes.join(', ') || 'none'}.`);
    process.exit(1);
  }
  const read = await tracker.pipelineSettings();
  if (!read.res.ok) die('read the pipeline controls back', read);
  const missing = lanes.filter((l) => !read.json.controls.some((c) => c.key === `paused.${l}`));
  if (missing.length) {
    console.error(`send the project's lanes FAILED — the lanes were kept, but the controls read back with no switch for ${missing.join(', ')}.`);
    process.exit(1);
  }
  for (const l of lanes) console.log(`paused.${l}=${read.json.controls.find((c) => c.key === `paused.${l}`).value}`);
  const said = (xs) => xs.join(', ') || 'none';
  console.error(`project-lanes: ${project.projectSlug} runs ${lanes.length} lane(s) of its own (${said(lanes)}), read back${sent.json.changed ? `: added ${said(sent.json.added ?? [])}, removed ${said(sent.json.removed ?? [])}` : ', unchanged'}.`);
  reportLimits();

} else if (cmd === 'restart-server') {
  // SP-628: a lane restarts its project's own server itself (a key saved in
  // Doppler changes no file, so the restart after a pull never fires). Only
  // the manifest's server job, so the command takes no name. The restart and
  // the proof are scripts/lib/tracker_restart.sh's restart_server_now.
  const srv = project.server;
  const shell = spawnSync('bash', ['-c', 'source "$1"; restart_server_now "$2" "$3" "$4" "$5"', 'x',
    joinPath(SPIRALITY_ROOT, 'scripts', 'lib', 'tracker_restart.sh'),
    project.launchdPrefix ?? '', srv?.job ?? '', srv?.port == null ? '' : String(srv.port), flag('dry-run') ? '--dry-run' : ''], { encoding: 'utf8', timeout: 120_000 });
  const said = (shell.stdout ?? '').trim();
  if (said) console.log(said);
  if (shell.error || shell.status === null) {
    console.error(`restart-server FAILED: the restart did not finish (${shell.error?.message ?? 'killed'})`);
    process.exit(1);
  }
  if (shell.stderr?.trim()) console.error(shell.stderr.trim());
  process.exit(shell.status);

} else if (cmd === 'wip-check') {
  // Asked by loop-build before it claims (its SKILL.md, SP-238): is the
  // number of tickets in flight at the cap Dane set on the Settings page?
  // Read-only. The deciding is lib/wipCheck.js; this block only reads the
  // three facts it needs. Any fact that cannot be read is exit 1, "could not
  // tell", and the pass goes on and says so (the cap fails open, as
  // lib/wipCap.js explains).
  const stop = (why) => {
    const v = unknownVerdict(why);
    console.log(v.line);
    reportLimits();
    process.exit(v.code);
  };
  let settings;
  try {
    const out = await tracker.pipelineSettings();
    if (out.unsupported) settings = { unsupported: true };
    else if (!out.res.ok) settings = { ok: false, why: `HTTP ${out.res.status}${out.json?.err ? `: ${out.json.err}` : ''}` };
    else settings = { ok: true, controls: out.json.controls };
  } catch (err) {
    settings = { ok: false, why: err.message };
  }
  const cap = capInForce({ settings, env: process.env });
  if (cap.cap == null) stop(cap.why);
  // Every ticket, closed ones too: a pull request whose ticket is Live must
  // be known as that, not as "no ticket found".
  const tickets = [];
  try {
    for (let page = 0; ; page += 1) {
      if (page >= 50) stop('the ticket list ran past 50 pages, so the count would be a guess');
      const out = await tracker.listTasksPage(LOOP_QUEUE_LIST, page, { includeClosed: true });
      if (!out.res.ok || !Array.isArray(out.json?.tasks)) stop(`the tickets could not be listed (HTTP ${out.res.status})`);
      tickets.push(...out.json.tasks);
      if (out.json.last_page !== false || out.json.tasks.length === 0) break;
    }
  } catch (err) {
    stop(`the tickets could not be listed: ${err.message}`);
  }
  const prs = gh(['pr', 'list', '--repo', project.githubRepo, '--state', 'open', '--json', 'number,state,body', '--limit', '500']);
  if (!prs.ok) stop(`GitHub's open pull requests for ${project.githubRepo} could not be listed: ${prs.stderr.trim().split('\n')[0] || 'gh failed'}`);
  let openPrs;
  try { openPrs = JSON.parse(prs.stdout); } catch { openPrs = null; }
  if (!Array.isArray(openPrs)) stop('GitHub answered the pull request list with something that is not a list');
  const verdict = wipCheckVerdict({ tickets, prs: openPrs, cap: cap.cap });
  console.log(verdict.line);
  console.error(`wip-check: cap ${cap.cap} from ${cap.source}; ${verdict.detail}`);
  reportLimits();
  process.exit(verdict.code);

} else if (cmd === 'pause-check') {
  // Asked by a lane's runner before every pass (scripts/pause_check.sh,
  // SP-237): is the whole pipeline, or this lane, paused on the Settings
  // page? One line on stdout, which the runner logs. It fails safe: a read
  // that did not work is exit 3, paused, in words that say so; only a project
  // whose tickets are not on the tracker (no controls exist) runs unasked.
  // A lane the controls do not list is not refused here: the verdict finds
  // no switch for it and counts it as paused, saying which setting is missing,
  // unless the project config names it in projectLanes: then it obeys the
  // whole-pipeline switch alone until it has a switch of its own.
  const lane = arg('lane');
  if (!lane || !/^[a-z][a-z-]*$/.test(lane)) {
    console.error(`pause-check: refused — --lane names the lane asking, e.g. loop-build or relay; got ${lane == null ? 'none' : `"${lane}"`}.`);
    process.exit(2);
  }
  let read;
  try {
    const out = await tracker.pipelineSettings();
    if (out.unsupported) read = { unsupported: true, why: out.json?.err };
    else if (!out.res.ok) read = { ok: false, why: `HTTP ${out.res.status}${out.json?.err ? `: ${out.json.err}` : ''}` };
    else read = { ok: true, controls: out.json.controls, changes: out.json.changes };
  } catch (err) {
    read = { ok: false, why: err.message };
  }
  const verdict = settingsPauseVerdict(read, lane, { projectLanes: project.projectLanes });
  if (verdict.code !== 0) {
    console.log(verdict.line);
    reportLimits();
    process.exit(verdict.code);
  }
  // Not paused: then the disk (SP-811). Low free space holds a lane the same
  // way a pause does (exit 3, one line the runner logs, a pass already
  // running finishes); the relay is never held, and a disk that cannot be
  // read holds nothing. The memory of "held" (the gap that stops flapping)
  // is one small file per lane in the log folder.
  const { readDiskSpace } = await import('./heartbeat.mjs');
  const { default: diskHold } = await import('../lib/diskHold.js');
  // There is one disk, so every project's lanes obey the limits set on the
  // tracker's home project (the one whose config sits in Spirality's own
  // folder), never their own project's page, which has no Disk Space part.
  const homeSlug = (() => { try { return loadProjectConfig({ project: SPIRALITY_ROOT }).projectSlug; } catch { return null; } })();
  let limitsRead = read;
  if (homeSlug && homeSlug !== project.projectSlug) {
    try {
      const out = await tracker.pipelineSettings(homeSlug);
      limitsRead = out.unsupported ? { ok: false, why: out.json?.err || 'unsupported' }
        : !out.res.ok ? { ok: false, why: `${homeSlug}'s settings: HTTP ${out.res.status}` }
          : { ok: true, controls: out.json.controls };
    } catch (err) {
      limitsRead = { ok: false, why: `${homeSlug}'s settings: ${err.message}` };
    }
  }
  const limits = diskHold.holdLimitsFrom(limitsRead.ok ? { ok: true, text: (limitsRead.controls || []).map((c) => `${c.key}=${c.value}`).join('\n') } : { ok: false, why: limitsRead.why });
  let stateFile = null;
  try { stateFile = laneFile(project, `disk-hold-${lane}`); } catch (e) { console.error(`pause-check: no place for the disk-hold memory (${e.message}); judging by free space alone.`); }
  let wasHeld = false;
  try { wasHeld = stateFile != null && diskHold.readHeld(existsSync(stateFile) ? readFileSync(stateFile, 'utf8') : ''); } catch { wasHeld = false; }
  // SPIRALITY_DISK_FREE_GB stands in for the real reading, for tests and for
  // trying the hold by hand (it is read here and nowhere else). A stand-in
  // reading never writes the lane's real memory (a trial at 22 GB would leave
  // a real lane held), unless SPIRALITY_DISK_FREE_KEEP is set, which the tests
  // that check the memory itself set.
  const stood = Number(process.env.SPIRALITY_DISK_FREE_GB);
  const standIn = Boolean(process.env.SPIRALITY_DISK_FREE_GB) && Number.isFinite(stood) && stood >= 0;
  const reading = standIn
    ? { ok: true, freeBytes: stood * diskHold.GB_BYTES, totalBytes: 1000 * diskHold.GB_BYTES }
    : readDiskSpace(stateFile ? dirname(stateFile) : homedir());
  const hold = diskHold.holdVerdict({ reading, limits, lane, wasHeld });
  // --peek asks without keeping the memory (the quiet-ticket alarm asking, not a lane).
  if (stateFile && hold.next !== wasHeld && !process.argv.includes('--peek') && !(standIn && !process.env.SPIRALITY_DISK_FREE_KEEP)) {
    try {
      if (hold.next) { mkdirSync(dirname(stateFile), { recursive: true }); writeFileSync(stateFile, 'held\n'); } else unlinkSync(stateFile);
    } catch (e) {
      console.error(`pause-check: could not keep the disk-hold memory in ${stateFile} (${e.code || e.message}); the next check judges by free space alone.`);
    }
  }
  const settled = limits.problem ? ` (disk limits are the defaults: ${limits.problem})` : '';
  if (hold.held) {
    console.log(`${hold.line} — not starting /${lane}${settled}; a pass already running finishes`);
    reportLimits();
    process.exit(3);
  }
  console.log(hold.unknown ? `${verdict.line}; ${hold.line}${settled}` : limits.problem ? `${verdict.line}${settled}` : verdict.line);
  reportLimits();
  process.exit(0);

} else if (cmd === 'release') {
  // Spirality's releases (SP-265, docs/INTEGRATION.md "How a change reaches
  // the projects"). A release is a tag on Spirality's main; which one each
  // project runs is the tracker's record. The tags are read from the remote
  // of the Spirality checkout this door runs from, never a local copy.
  const sub = process.argv[3];
  const git = (args) => spawnSync('git', args, { cwd: SPIRALITY_ROOT, encoding: 'utf8', timeout: 60_000 });
  const remote = releaseRemote();
  const refuse = (why) => { console.error(`release ${sub}: refused — ${why}`); reportLimits(); process.exit(2); };
  const fail = (why) => { console.error(`release ${sub} FAILED — ${why}`); reportLimits(); process.exit(1); };
  const all = await tracker.releases();
  if (!all.res.ok) {
    if (all.unsupported) refuse(all.json.err);
    die('read the releases', all);
  }
  const ownProject = all.json.ownProject ?? null;

  if (sub === 'list' && process.argv.includes('--json')) {
    // The monthly audit card (SP-851) reads each project's place in the list from here.
    console.log(JSON.stringify(all.json.projects.map((p) => ({ slug: p.slug, name: p.name ?? null, place: p.place ?? null, own: Boolean(p.own) }))));
    reportLimits();

  } else if (sub === 'list') {
    for (const p of all.json.projects) {
      console.log(`${p.slug}\t${p.own ? OWN_PROJECT_RELEASE : p.release ?? 'none named'}`);
    }
    const read = readReleaseTags({ git, remote });
    if (read.problem) fail(`the projects are above, but the newest release could not be read: ${read.problem}`);
    console.error(`release list: ${all.json.projects.length} project(s); the newest release is ${read.tags[0]?.name ?? 'none (no release cut yet: npm run release -- cut)'}.`);
    if (!ownProject) console.error('  (the tracker could not say which project is Spirality\'s own: its project config was not usable when it started.)');
    reportLimits();

  } else if (sub === 'name' || sub === 'back') {
    const slug = arg('project');
    const to = sub === 'name' ? arg('to') : null;
    if (!slug || (sub === 'name' && !to)) usage();
    if (!ownProject) fail('the tracker cannot say which project is Spirality\'s own (its project config was not usable when it started), so no release can be named.');
    const target = all.json.projects.find((p) => p.slug === slug);
    if (!target) refuse(`no project "${slug}" that this sign-in can see.`);
    if (slug === ownProject) refuse(`${slug} is Spirality's own project: Spirality's own lanes always run main, so no release is named for it.`);
    // A project that runs its own lanes is never put on a Spirality release
    // (SP-636). Its manifest sits in a sibling of Spirality's main checkout.
    const mainDir = (spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: SPIRALITY_ROOT, encoding: 'utf8' }).stdout || '').trim().replace(/\/\.git$/, '') || SPIRALITY_ROOT;
    const ownLanes = ownLanesDecision(slug, [process.env.SPIRALITY_PROJECTS_DIR || resolvePath(mainDir, '..')]);
    if (ownLanes) refuse(`${slug} runs its own lanes (${ownLanes}): Spirality will not name a release for it.`);
    if (sub === 'name') {
      if (!isReleaseName(to)) refuse(`"${to}" is not a release name; a release is named release-<n>, n a whole number from 1.`);
      const read = readReleaseTags({ git, remote });
      if (read.problem) fail(`could not check that ${to} exists: ${read.problem}`);
      if (!read.tags.some((t) => t.name === to)) {
        refuse(`${to} has no tag on ${remote}${read.tags.length ? `; the newest release is ${read.tags[0].name}` : '; no release has been cut yet (npm run release -- cut)'}.`);
      }
    }
    const out = sub === 'name' ? await tracker.nameRelease(slug, to) : await tracker.rollBackRelease(slug);
    if (!out.res.ok) {
      const why = out.json?.err || out.json?.message || String(out.text || '').slice(0, 300);
      if (out.res.status >= 400 && out.res.status < 500) refuse(why);
      fail(`HTTP ${out.res.status}: ${why}`);
    }
    const saved = out.json.saved;
    const back = await tracker.projectRelease(slug);
    if (!back.res.ok) fail(`the tracker answered, but the record could not be read back (HTTP ${back.res.status}); treat it as not saved.`);
    if (back.json.release !== saved.to) fail(`${slug}'s release read back as ${back.json.release ?? 'none'}, not ${saved.to}; treat it as not saved.`);
    console.log(`${slug}\t${back.json.release}`);
    console.error(saved.changed
      ? `release ${sub}: ${slug} now runs ${saved.to} (it ran ${saved.from ?? 'none named'}), read back.`
      : `release ${sub}: ${slug} already runs ${saved.to}; nothing written.`);
    reportLimits();

  } else {
    usage();
  }

} else if (cmd === 'main-moved') {
  // The relay runs this step after every merge it makes; a session that
  // merged by hand runs it with the PR it merged.
  const mergedNumber = Number(String(arg('pr', '')).replace(/^#/, ''));
  if (!Number.isInteger(mergedNumber) || mergedNumber <= 0) usage();
  const list = arg('list') || LOOP_QUEUE_LIST;
  const dryRun = flag('dry-run');
  const { lines, problems, told } = await tellMainMoved({ mergedNumber, list, dryRun });
  for (const l of lines) console.log(l);
  if (!lines.length && !problems.length) console.error(`No ticket in Building, In review or Rework in list ${list} — nobody to tell.`);
  for (const p of problems) console.error(`FAILED: ${p}`);
  console.error(`main-moved: PR #${mergedNumber}, ${dryRun ? 'DRY RUN, nothing written' : `${told} ticket(s) told`}.`);
  reportLimits();
  process.exit(problems.length ? 1 : 0);

} else {
  console.error(`Unknown command "${cmd}".`);
  usage();
}
