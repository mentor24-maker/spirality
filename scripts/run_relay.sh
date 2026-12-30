#!/bin/bash
#
# What the relay schedule actually runs: bring the main checkout up to date,
# then one `relay` pass of the door (`npm run clickup`, which talks to the
# tracker the project config names), then one pass of the project's
# application checks (`npm run app-checks`, SP-274), then the ticket
# watchdogs (`stale-ready`, `stale-answer`, SP-267), then the throughput and
# checkout-currency watchdogs (SP-268), then every hour the clean-up of
# finished worktrees (SP-444).
#
#   ./scripts/run_relay.sh            # one pass, output to stdout
#   ./scripts/run_relay.sh --dry-run  # one pass that prints and writes nothing
#   ./scripts/run_relay.sh --tick     # what launchd runs every minute: a pass
#                                     # only when the relay's wake time is up
#
# The relay's wake time is set on the tracker's Settings page (SP-236), so
# launchd starts this every RELAY_TICK seconds (scripts/lib/loopSchedule.mjs)
# with --tick, and a tick runs a pass only when that wake time has passed
# since the last real start, or a wake was sent (scripts/lib/wakeLane.mjs).
# Every other tick ends at once, before the lock, the pull and Doppler, and
# writes nothing to the log. A run without --tick (by hand) always runs.
#
# Same shape as StarCaster's scripts/run_bus_relay.sh with the StarCaster-only
# watchdogs left out. The pull is deliberately timid — only main, only a clean
# tree, only fast-forward — and never blocks the pass: a refusal is logged and
# the relay runs on the code that is here. It takes the same sync lock the loop
# runners take around their own pull, so two lanes never pull into one
# checkout at once.
#
# A project's relay pass runs on the Spirality release the tracker names for
# it (SP-276): this script, in Spirality's main checkout, takes the lock and
# pulls the project's main, then runs the door, the application checks and
# the watchdogs from that release's own checkout, which
# scripts/lib/releaseCheckout.mjs keeps in Spirality's log folder.
# Spirality's own relay runs all of it from this folder, on main. The tick
# and the pause check come first, before the release is read, so they run
# from this folder for every project.
#
# Every project-specific value (the log folder, the project's short name)
# comes from the project config through scripts/project_config.mjs; nothing
# here names a project.

set -u

# launchd hands the job almost no environment. Set the PATH once, here.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"

# The repo is WHERE THIS SCRIPT LIVES, and it must be the MAIN checkout: a
# worktree is deleted when its work ships, and a schedule pointing at one
# works perfectly until the day it silently does not.
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ -f "$REPO/.git" ] && grep -q '^gitdir:.*worktrees' "$REPO/.git" 2>/dev/null; then
  echo "[relay] Refusing to run from a worktree ($REPO) — worktrees are deleted when their work ships." >&2
  exit 1
fi
# The project this relay works for (SP-271). Unset, it is Spirality itself,
# exactly as before. Set (the installer's --project writes it into the
# plist), SPIRALITY_PROJECT names another project's checkout: the pull below
# is of THAT checkout's main, never of Spirality's (only Spirality's own lanes
# pull Spirality), and the door and the application checks run from this
# folder, acting for the project because the name is exported.
PROJECT="$REPO"
if [ -n "${SPIRALITY_PROJECT:-}" ]; then
  PROJECT="$(cd "$SPIRALITY_PROJECT" 2>/dev/null && pwd)" || { echo "[relay] SPIRALITY_PROJECT names $SPIRALITY_PROJECT, which is not a folder on this machine. Stopping." >&2; exit 1; }
  if [ -f "$PROJECT/.git" ] && grep -q '^gitdir:.*worktrees' "$PROJECT/.git" 2>/dev/null; then
    echo "[relay] Refusing to run for a worktree ($PROJECT) — worktrees are deleted when their work ships." >&2
    exit 1
  fi
  export SPIRALITY_PROJECT="$PROJECT"
fi
# Yes when this relay works for Spirality's own checkout.
OWN=""
[ "$(cd "$PROJECT" && pwd -P)" = "$(cd "$REPO" && pwd -P)" ] && OWN=yes
cd "$PROJECT" || exit 1

SLUG="$(node "$REPO/scripts/project_config.mjs" projectSlug)" || { echo "[relay] could not read projectSlug from the project config" >&2; exit 1; }
LANE="$(node "$REPO/scripts/project_config.mjs" laneName)" || { echo "[relay] could not read laneName from the project config" >&2; exit 1; }
LOG_DIR="$(node "$REPO/scripts/project_config.mjs" logDir)" || { echo "[relay] could not read logDir from the project config" >&2; exit 1; }
PREFIX="$(node "$REPO/scripts/project_config.mjs" launchdPrefix)" || { echo "[relay] could not read launchdPrefix from the project config" >&2; exit 1; }
# Empty when the project runs no tracker: the restart step then does nothing.
TRACKER_PORT="$(node "$REPO/scripts/project_config.mjs" trackerPort)" || { echo "[relay] could not read trackerPort from the project config" >&2; exit 1; }
# The tracker is Spirality's own service: only Spirality's own relay restarts it.
[ -n "$OWN" ] || TRACKER_PORT=""
# The project's own server, when its manifest names one (SP-442): empty job
# and port mean none, and the restart step after the pull does nothing.
SERVER_JOB="$(node "$REPO/scripts/project_config.mjs" server.job)" || { echo "[relay] could not read server.job from the project config" >&2; exit 1; }
SERVER_PORT="$(node "$REPO/scripts/project_config.mjs" server.port)" || { echo "[relay] could not read server.port from the project config" >&2; exit 1; }
SERVER_WATCH_LINES="$(node "$REPO/scripts/project_config.mjs" server.watch)" || { echo "[relay] could not read server.watch from the project config" >&2; exit 1; }
SERVER_WATCH=()
while IFS= read -r line; do [ -n "$line" ] && SERVER_WATCH+=("$line"); done <<< "$SERVER_WATCH_LINES"
mkdir -p "$LOG_DIR"
LOCK="$LOG_DIR/$LANE-relay.lock"
SYNC_LOCK="$LOG_DIR/$LANE-sync.lock"
# Passes in a row that gave up waiting for the sync lock: "<count> <first
# skipped, epoch seconds> <lock folder>". The checkout-currency watchdog reads
# it, so a lock that stays held is said on the bus, not only in this log. One
# pass that takes the lock removes it.
export RELAY_SYNC_SKIPS_FILE="$LOG_DIR/$LANE-sync-lock-skips"
# Who holds a lock, and how a stale one is taken over (SP-456): the lanes' own
# helpers, so the relay and the runner judge a lock by one rule.
# shellcheck source=lib/lock_holder.sh
source "$REPO/scripts/lib/lock_holder.sh" || { echo "[relay] could not load $REPO/scripts/lib/lock_holder.sh" >&2; exit 1; }
# After the relay part, one application-checks pass (SP-274).
# shellcheck source=lib/relay_app_checks.sh
source "$REPO/scripts/lib/relay_app_checks.sh"
# And after that, the heartbeat: is each lane still running? (SP-266)
# shellcheck source=lib/relay_heartbeat.sh
source "$REPO/scripts/lib/relay_heartbeat.sh"
# The Production SQL step (SP-684): Spirality reads production and writes the
# health report. A copy of this runner without the file runs on without it.
# shellcheck source=lib/relay_production_sql.sh
[ -f "$REPO/scripts/lib/relay_production_sql.sh" ] && source "$REPO/scripts/lib/relay_production_sql.sh"
# And the ticket watchdogs: stale-ready and stale-answer (SP-267).
# shellcheck source=lib/relay_watchdogs.sh
source "$REPO/scripts/lib/relay_watchdogs.sh"
# The changed-files step (SP-349): which files each open pull request changes.
# A copy of this runner without the file runs on without it.
# shellcheck source=lib/relay_pr_files.sh
[ -f "$REPO/scripts/lib/relay_pr_files.sh" ] && source "$REPO/scripts/lib/relay_pr_files.sh"
# The weekly Dependabot step (SP-844): a ticket for each open Dependabot pull
# request. A copy of this runner without the file runs on without it.
# shellcheck source=lib/relay_dependabot_tickets.sh
[ -f "$REPO/scripts/lib/relay_dependabot_tickets.sh" ] && source "$REPO/scripts/lib/relay_dependabot_tickets.sh"
# The hourly rulebook step (SP-870): a catch-up ticket when the project's copy of the shared UX rulebook is behind.
# shellcheck source=lib/relay_rulebook_tickets.sh
[ -f "$REPO/scripts/lib/relay_rulebook_tickets.sh" ] && source "$REPO/scripts/lib/relay_rulebook_tickets.sh"
# The monthly audit card (SP-851). A copy of this runner without the file runs on without it.
# shellcheck source=lib/relay_audit_cards.sh
[ -f "$REPO/scripts/lib/relay_audit_cards.sh" ] && source "$REPO/scripts/lib/relay_audit_cards.sh"
# shellcheck source=lib/relay_audit_picks.sh
[ -f "$REPO/scripts/lib/relay_audit_picks.sh" ] && source "$REPO/scripts/lib/relay_audit_picks.sh"
# And the throughput and checkout-currency watchdogs (SP-268). A copy of this
# runner without the file runs on without them.
# shellcheck source=lib/relay_queue_watchdogs.sh
[ -f "$REPO/scripts/lib/relay_queue_watchdogs.sh" ] && source "$REPO/scripts/lib/relay_queue_watchdogs.sh"
# And every hour, the clean-up of finished worktrees (SP-444). A copy of this
# runner without the file runs on without it.
# shellcheck source=lib/relay_worktree_cleanup.sh
[ -f "$REPO/scripts/lib/relay_worktree_cleanup.sh" ] && source "$REPO/scripts/lib/relay_worktree_cleanup.sh"
# And once a day, the sweep of the temporary folder (SP-664). A copy of this
# runner without the file runs on without it.
# shellcheck source=lib/relay_temp_leftovers.sh
[ -f "$REPO/scripts/lib/relay_temp_leftovers.sh" ] && source "$REPO/scripts/lib/relay_temp_leftovers.sh"
# And on every pass, the check for an audit run a restart cut off (SP-862). A
# copy of this runner without the file runs on without it.
# shellcheck source=lib/relay_audit_sweep.sh
[ -f "$REPO/scripts/lib/relay_audit_sweep.sh" ] && source "$REPO/scripts/lib/relay_audit_sweep.sh"
# A pass is time-limited so a stuck one cannot hold the relay for good; two
# passes never overlap, whatever the wake time, because the second finds the
# lock held.
PASS_LIMIT="${RELAY_PASS_LIMIT_SECONDS:-480}"
# The application checks' share of it (SP-274), set aside only when the
# manifest lists a check: a project that lists none keeps the whole limit for
# the relay part, as before SP-274.
CHECKS_SHARE="${RELAY_APP_CHECKS_LIMIT_SECONDS:-180}"
if ! relay_limits_usable "$PASS_LIMIT" "$CHECKS_SHARE"; then
  echo "[relay] the time limits are not usable (pass ${PASS_LIMIT}s, application checks ${CHECKS_SHARE}s): both whole seconds, the checks' share at least 1 and less than the pass's." >&2
  exit 2
fi

# The tick (SP-236). Three small files beside the lock, named like it:
#   <slug>-relay.last-start  when the last real pass started (seconds since 1970)
#   <slug>-relay.interval    the wake time the last ticked pass read from the
#                            tracker; the default from loopSchedule.mjs until then
#   <slug>-relay.wake        a wake sent by wakeLane.mjs: run this tick
# A tick counts as due within half a tick of the wake time, so a pass due at
# 600s is not pushed to 660s by a second's jitter in launchd's start. A
# missing or unreadable start time, or one in the future, is due.
LAST_START_FILE="$LOG_DIR/$LANE-relay.last-start"
INTERVAL_FILE="$LOG_DIR/$LANE-relay.interval"
WAKE_FILE="$LOG_DIR/$LANE-relay.wake"
TICKED=""
if [ "${1:-}" = "--tick" ]; then
  shift
  TICKED=yes
  if [ ! -e "$WAKE_FILE" ]; then
    LAST="$(cat "$LAST_START_FILE" 2>/dev/null || true)"
    EVERY="$(cat "$INTERVAL_FILE" 2>/dev/null || true)"
    case "$EVERY" in ""|*[!0-9]*) EVERY="$(node "$REPO/scripts/lib/loopSchedule.mjs" interval relay 2>/dev/null)" ;; esac
    TICK="$(node "$REPO/scripts/lib/loopSchedule.mjs" tick 2>/dev/null)"
    NOW="$(date +%s)"
    # Any of these not a number (a schedule that could not be read) is due:
    # a pass that runs too often is seen, a relay that never runs is not.
    case "$LAST$EVERY$TICK" in
      *[!0-9]*) ;;
      *) if [ -n "$LAST" ] && [ -n "$EVERY" ] && [ -n "$TICK" ] && [ "$NOW" -ge "$LAST" ] && [ $((NOW - LAST)) -lt $((EVERY - TICK / 2)) ]; then exit 0; fi ;;
    esac
  fi
fi
DRY_RUN=""
for a in "$@"; do [ "$a" = "--dry-run" ] && DRY_RUN=yes; done

# Paused? (SP-237) The Settings page's switches, the whole pipeline and the
# relay, asked before the START line and the lock, so a paused relay touches nothing
# and the Pipeline Status pod never reads a pass that did not run. ANY
# non-zero exit counts as paused, a check that could not run included (it
# fails safe); a paused pass is not a failed one, so it exits 0 and writes no
# END line.
# The check signs in as the relay, as the pass below does.
export TRACKER_TOKEN_NAME=TRACKER_TOKEN_RELAY
PAUSE_LINE="$("$REPO/scripts/pause_check.sh" relay)"
PAUSE_CODE=$?
if [ "$PAUSE_CODE" -ne 0 ]; then
  [ -n "$PAUSE_LINE" ] || PAUSE_LINE="could not read the pipeline settings (the check exited $PAUSE_CODE and said nothing; its errors are above), so the relay pass is treated as PAUSED and not starting (it fails safe)"
  echo "[relay] $(date '+%Y-%m-%d %H:%M:%S') $PAUSE_LINE"
  exit 0
fi

echo ""
echo "===== $(date '+%Y-%m-%d %H:%M:%S') START relay — $PROJECT ====="

# One relay at a time. launchd never overlaps the same job, but a pass run by
# hand during a scheduled one would. A stale lock (its holder gone, from an
# earlier boot, or its pid now some other program) is announced and taken over
# by exactly one taker, so a crash or a restart never leaves the relay dead
# behind it, judged by the lanes' own rule (SP-407, SP-456).
if ! mkdir "$LOCK" 2>/dev/null; then
  if lock_holder_live "$LOCK" "*run_relay.sh*"; then
    echo "[relay] a relay pass is already running (pid $LOCK_HOLDER_PID, lock: $LOCK). Not starting a second."
    exit 0
  fi
  if ! take_over_stale_lock "$LOCK"; then
    echo "[relay] another relay pass is starting or taking over the lock ($LOCK; it looked stale: $LOCK_STALE_WHY). Not starting a second."
    exit 0
  fi
  echo "[relay] found a STALE lock ($LOCK_STALE_WHY) — cleared it and took over."
fi
claim_lock "$LOCK"
# What a refused pull said, for the checkout-currency watchdog to name
# (SP-268). A temporary file, removed when the pass ends.
PULL_OUTPUT="$(mktemp "${TMPDIR:-/tmp}/$LANE-relay-pull.XXXXXX")" || PULL_OUTPUT=""
# A real start: the next tick counts from here, and any wake sent before now
# is answered by this pass. A dry run writes nothing, these included.
if [ -z "$DRY_RUN" ]; then
  date +%s > "$LAST_START_FILE"
  rm -f "$WAKE_FILE"
fi
trap 'rm -rf "$LOCK" 2>/dev/null; [ -n "$PULL_OUTPUT" ] && rm -f "$PULL_OUTPUT"; [ "$(cat "$SYNC_LOCK/pid" 2>/dev/null)" = "$$" ] && rm -rf "$SYNC_LOCK"' EXIT

# The timid pull, under the loops' sync lock. Wait up to two minutes for the
# other lane; a stale lock is cleared, judged as the lanes judge it: any lane's
# runner, the relay or a release fetch may hold it, anything else is stale.
take_sync_lock() {
  local waited=0
  until mkdir "$SYNC_LOCK" 2>/dev/null; do
    if ! lock_holder_live "$SYNC_LOCK" "${SYNC_LOCK_HOLDERS[@]}"; then
      if take_over_stale_lock "$SYNC_LOCK"; then
        echo "[relay] cleared a STALE sync lock ($LOCK_STALE_WHY)"
        break
      fi
    fi
    [ "$waited" -ge 120 ] && return 1
    sleep 5; waited=$((waited + 5))
  done
  claim_lock "$SYNC_LOCK"
}
# A checkout left on a branch that has merged and gone from origin (a new
# project's lanes run from its setup branch until it merges) goes back to main
# first, under the same lock, so the pull below can run. No dirty-tree check
# before it: the helper decides, so untracked files alone do not keep it on the
# branch and a tracked change is named (SP-393).
# shellcheck source=lib/back_to_main.sh
source "$REPO/scripts/lib/back_to_main.sh"
# A pull that changes a file the tracker server loads restarts it, so it runs the new code (SP-150).
# shellcheck source=lib/tracker_restart.sh
source "$REPO/scripts/lib/tracker_restart.sh"
# An empty index.lock a crashed git left behind is cleared before the pull (SP-515).
# shellcheck source=lib/stale_git_lock.sh
source "$REPO/scripts/lib/stale_git_lock.sh"
# Where main was before this pass synced: noted before the back-to-main step,
# which can fast-forward main itself (SP-150).
BEFORE="$(git rev-parse HEAD 2>/dev/null)"
if [ "$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" != "main" ]; then
  if take_sync_lock; then
    MOVED="$(back_to_main_if_merged)"
    [ -n "$MOVED" ] && echo "[relay] $MOVED"
    rm -rf "$SYNC_LOCK"
  fi
fi
if [ "$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" = "main" ] && [ -z "$(git status --porcelain)" ]; then
  if take_sync_lock; then
    # The pull's own words still go to the log; a refusal's are kept too, so
    # the checkout-currency watchdog below names git's reason (SP-268).
    LOCK_SAID="$(clear_stale_index_lock "$PWD")"
    [ -n "$LOCK_SAID" ] && echo "[relay] $LOCK_SAID"
    if ! PULL_SAID="$(git pull -q --ff-only origin main 2>&1)"; then
      [ -n "$PULL_SAID" ] && printf '%s\n' "$PULL_SAID"
      [ -n "$PULL_OUTPUT" ] && printf '%s\n' "${PULL_SAID:-git pull --ff-only failed and said nothing}" > "$PULL_OUTPUT"
      echo "[relay] pull of main refused (see above) — running on the checkout as it is"
    else
      [ -n "$PULL_SAID" ] && printf '%s\n' "$PULL_SAID"
    fi
    # The loop lanes run npm ci on every pull; the relay only when the pull
    # changed the package files, so a restart below lands on the new
    # dependencies, not the old node_modules (SP-150).
    if [ -n "$BEFORE" ] && ! git diff --quiet "$BEFORE" HEAD -- package.json package-lock.json 2>/dev/null; then
      npm ci --silent 2>&1 || echo "[relay] npm ci failed — the restarts below run with the node_modules already present"
    fi
    RESTARTED="$(restart_tracker_if_changed "$BEFORE" "$(git rev-parse HEAD 2>/dev/null)" "$PREFIX" "$TRACKER_PORT")"
    [ -n "$RESTARTED" ] && echo "[relay] $RESTARTED"
    # And the project's own server, the same way (SP-442).
    RESTARTED="$(restart_server_if_changed "$BEFORE" "$(git rev-parse HEAD 2>/dev/null)" "$PREFIX" "$SERVER_JOB" "$SERVER_PORT" ${SERVER_WATCH[@]+"${SERVER_WATCH[@]}"})"
    [ -n "$RESTARTED" ] && echo "[relay] $RESTARTED"
    rm -rf "$SYNC_LOCK"
    [ -z "$DRY_RUN" ] && rm -f "$RELAY_SYNC_SKIPS_FILE"
  else
    echo "[relay] another lane held the sync lock for two minutes — not pulling this pass"
    if [ -z "$DRY_RUN" ]; then
      read -r SKIPS SKIP_SINCE _ < "$RELAY_SYNC_SKIPS_FILE" 2>/dev/null || { SKIPS=0; SKIP_SINCE=""; }
      case "$SKIPS" in ''|*[!0-9]*) SKIPS=0 ;; esac
      case "$SKIP_SINCE" in ''|*[!0-9]*) SKIP_SINCE="$(date +%s)" ;; esac
      [ "$SKIPS" -eq 0 ] && SKIP_SINCE="$(date +%s)"
      printf '%s %s %s\n' "$((SKIPS + 1))" "$SKIP_SINCE" "$SYNC_LOCK" > "$RELAY_SYNC_SKIPS_FILE" 2>/dev/null || true
    fi
  fi
else
  echo "[relay] main checkout is not on a clean main — not pulling. Every pass runs stale code until it is put back on main."
fi

# Which Spirality the rest of the pass runs (SP-276). Spirality's own relay:
# this folder, on the main just pulled. A project's: the release the tracker
# names for it, read now, so a move or a roll-back takes effect at this pass.
# A release that cannot be made ready falls back to the one the project ran
# last (said once on its bus); with none to fall back on, or none named, the
# pass does not run, and says so. Never a silent run on main.
# It runs under its own time limit, so a new release's fetch and `npm ci`
# (or a wait on the releases or sync lock) never hold the relay lock past
# it: the time is counted against the relay's own share below. Its errors
# are kept and printed here, so the END line's "why" is in this log.
RUN_DIR="$REPO"
RELEASE_LIMIT="${RELAY_RELEASE_LIMIT_SECONDS:-300}"
case "$RELEASE_LIMIT" in ""|*[!0-9]*|0) RELEASE_LIMIT=300 ;; esac
if [ -z "$OWN" ]; then
  RELEASE_ERR="$(mktemp "${TMPDIR:-/tmp}/$LANE-relay-release.XXXXXX")" || RELEASE_ERR="/dev/null"
  RELEASE_START=$(date +%s)
  RELEASE_SAID="$(RUN_WITH_TIME_LIMIT_POLL=1 "$REPO/scripts/run_with_time_limit.sh" "$RELEASE_LIMIT" -- \
    node "$REPO/scripts/lib/releaseCheckout.mjs" prepare --root "$REPO" --project "$SLUG" --pid "$$" ${DRY_RUN:+--dry-run} 2>"$RELEASE_ERR")"
  RELEASE_CODE=$?
  RELEASE_TOOK=$(( $(date +%s) - RELEASE_START ))
  RUN_DIR="$(printf '%s\n' "$RELEASE_SAID" | head -1)"
  printf '%s\n' "$RELEASE_SAID" | tail -n +2 | sed -n 's/^\(..*\)$/[relay] release: \1/p'
  if [ "$RELEASE_ERR" != "/dev/null" ]; then
    sed -n 's/^\(..*\)$/[relay] release check said: \1/p' "$RELEASE_ERR"
    rm -f "$RELEASE_ERR"
  fi
  if [ -z "$RUN_DIR" ] || [ ! -d "$RUN_DIR" ]; then
    case "$RELEASE_CODE" in
      4) WHY_NOT="no Spirality release is named for this project" ;;
      5) WHY_NOT="the named release could not be made ready and there is no earlier one to fall back on" ;;
      124) WHY_NOT="the release check ran past its ${RELEASE_LIMIT}s limit and was stopped" ;;
      *) WHY_NOT="the release check failed" ;;
    esac
    echo "===== $(date '+%Y-%m-%d %H:%M:%S') END relay — not run: no Spirality release to run on ($WHY_NOT; it exited $RELEASE_CODE, its lines above say more) ====="
    # No release named is a project not switched over yet, not a failure.
    [ "$RELEASE_CODE" -eq 4 ] && exit 0
    exit 1
  fi
fi

# Everything from here runs Spirality's own scripts, so from that folder (for
# Spirality's own relay, this one).
cd "$RUN_DIR" || exit 1

# The pass itself. Through npm, so Doppler supplies the token the same way
# every other write to the tracker gets it. A dry run is passed straight through.
# On the tracker, the relay signs in as itself: TRACKER_TOKEN_NAME names its
# own Doppler secret (never the value), which the door reads.
export TRACKER_TOKEN_NAME=TRACKER_TOKEN_RELAY
# How many checks the manifest lists, read after the pull so it is this
# pass's manifest: "none", a number, or "unknown" when it cannot be read here.
# Unknown sets the share aside too, so the check step still gets its time and
# says what it found.
CHECKS_LISTED="$(relay_app_checks_listed "$PROJECT")"
if [ "$CHECKS_LISTED" = "none" ]; then RELAY_LIMIT="$PASS_LIMIT"; else RELAY_LIMIT=$((PASS_LIMIT - CHECKS_SHARE)); fi
# The release check's time comes out of the relay's own share (SP-276), never
# below a minute, so one pass stays near the pass limit however long a new
# release took to set up.
RELAY_LIMIT=$(( RELAY_LIMIT - ${RELEASE_TOOK:-0} ))
[ "$RELAY_LIMIT" -lt 60 ] && RELAY_LIMIT=60
PASS_START=$(date +%s)
# The relay is told its budget and when it began (SP-483), so a project's
# pre-merge step is stopped, and refused with a note on its ticket, before
# this time limit kills the whole pass with nothing said.
RELAY_TIME_LIMIT_SECONDS="$RELAY_LIMIT" RELAY_STARTED_AT_EPOCH="$PASS_START" \
  "$RUN_DIR/scripts/run_with_time_limit.sh" "$RELAY_LIMIT" -- \
  npm run --silent clickup -- relay "$@"
status=$?

# The wake time for the next tick to go by, read from the tracker after a
# ticked pass (a run by hand leaves it as it is, so the Settings page never
# reads a value from a relay launchd is not yet ticking). A read that fails
# keeps the last good one and says so in one line.
if [ -n "$TICKED" ] && [ -z "$DRY_RUN" ]; then
  SAID="$(node "$RUN_DIR/scripts/lib/wakeSetting.mjs" relay 2>/dev/null)"
  SAID_CODE=$?
  case "$SAID" in
    ""|*[!0-9]*) SAID_OK="" ;;
    *) SAID_OK="$([ "$SAID_CODE" -eq 0 ] && [ "$SAID" -ge 60 ] && echo yes)" ;;
  esac
  if [ -n "$SAID_OK" ]; then
    echo "$SAID" > "$INTERVAL_FILE"
  else
    echo "[relay] could not read the relay's wake time from the tracker (${SAID:-no answer}) — keeping the last good value, $(cat "$INTERVAL_FILE" 2>/dev/null || node "$RUN_DIR/scripts/lib/loopSchedule.mjs" interval relay)s"
  fi
fi

# Then the project's application checks (SP-274), signed in as the relay too,
# with what is left of the pass's time. It runs whatever the relay part did,
# and nothing it does can undo that part: the merges and hand-backs are done.
CHECK_ARGS=()
for arg in "$@"; do [ "$arg" = "--dry-run" ] && CHECK_ARGS+=(--dry-run); done
# A project's checks are read from its own manifest, and run in its checkout.
[ -n "$OWN" ] || CHECK_ARGS+=(--config "$PROJECT/spirality.project.json")
CHECKS_LIMIT=0
if [ "$CHECKS_LISTED" = "none" ]; then
  # Nothing to run, so nothing is started: the relay part may have used the
  # whole limit, and "none listed" is a clean pass, not a skipped one.
  echo "app-checks: none listed"
  checks_status=0
else
  CHECKS_LIMIT="$(relay_app_checks_budget "$PASS_LIMIT" "$CHECKS_SHARE" $(( $(date +%s) - PASS_START )))"
  run_relay_app_checks "$CHECKS_LIMIT" ${CHECK_ARGS[@]+"${CHECK_ARGS[@]}"}
  checks_status=$?
fi

# Then the heartbeat (SP-266): is each of this project's lanes still running?
# A lane that has gone quiet is said on the bus, at most once every 6 hours
# per lane (scripts/heartbeat.mjs). It runs on every wake, whatever the steps
# above did, and it never changes this pass's verdict or stops it: a failure
# is one line naming the heartbeat and its exit code. A dry run asks only,
# posting nothing. (The relay cannot report itself quiet from here; this
# check is for the lanes that run on their own.)
#
# A project with no bus of its own (no busProject in its project config) has
# its alarms posted to the tracker home project's bus instead (SP-514), so
# every watchdog below runs as it does for a project with a bus. Only a
# project with nowhere at all to post (SP-386: each watchdog would exit with
# "nowhere to post" on every pass) says so as a FAILED line, its heartbeat,
# throughput and checkout-currency checks only report, and its ticket
# watchdogs do not run. A config that cannot be read is "unknown", and every
# watchdog runs as before, so this can never silence a project with a bus.
BUS_STATE="$(relay_bus_state "$RUN_DIR")"
NO_BUS=""
if [ "$BUS_STATE" = "no" ]; then
  NO_BUS=yes
  relay_no_bus_line "$SLUG"
elif [ "$BUS_STATE" = "predates" ]; then
  NO_BUS=yes
  relay_predates_line "$SLUG" "$(basename "$RUN_DIR")"
elif [ "$BUS_STATE" = "yes" ]; then
  HOME_BUS="$(relay_home_bus "$RUN_DIR")"
  [ -n "$HOME_BUS" ] && relay_home_bus_line "$SLUG" "$HOME_BUS"
fi
run_relay_heartbeat "$RUN_DIR" "${RELAY_HEARTBEAT_LIMIT_SECONDS:-180}" ${DRY_RUN:+--dry-run} ${NO_BUS:+--no-bus}

# Then the ticket watchdogs (SP-267): a ticket stuck in Ready to launch, and
# an answer in Needs your input that nothing acted on, each said on the bus at
# most once per ticket per reason every 6 hours (scripts/stale_ready.mjs,
# scripts/stale_answer.mjs). They run on every wake, whatever the steps above
# did, each under its own time limit, and they never change this pass's
# verdict or stop it: a failure is one line naming the watchdog and its exit
# code. A dry run reads and prints only. The same step first runs the funnel
# watchdog (SP-490) for a project with a trackerPublicUrl: the public address
# dead while the tracker answers reconnects Tailscale, under its own limit
# (RELAY_FUNNEL_LIMIT_SECONDS), and never changes this pass's verdict.
run_relay_watchdogs "$RUN_DIR" "${RELAY_WATCHDOG_LIMIT_SECONDS:-180}" ${DRY_RUN:+--dry-run} ${NO_BUS:+--no-bus}

# Then which files each open pull request changes (SP-349): a pull request
# whose branch moved since its files were read is read again, and one that
# merged or closed is forgotten (`npm run clickup -- pr-files-refresh`). It
# runs on every wake, whatever the steps above did, under its own time limit,
# and never changes this pass's verdict or stops it: a failure is one line
# naming the step and its exit code. A dry run reads and prints only.
if declare -F run_relay_pr_files >/dev/null; then
  run_relay_pr_files "$RUN_DIR" "${RELAY_PR_FILES_LIMIT_SECONDS:-180}" ${DRY_RUN:+--dry-run}
fi

# Then, once a week, a ticket for each open Dependabot pull request (SP-844):
# the first pass after noon Mountain time on a Monday, or the next after a
# missed one (`node scripts/dependabot_tickets.mjs`). It runs on every wake
# (the script itself says "already done" in one line when it is not due),
# under its own time limit, and never changes this pass's verdict or stops
# it: a failure is FAILED lines, one failed-job alarm and a retry next pass.
# A dry run prints what it would file and writes nothing.
if declare -F run_relay_dependabot_tickets >/dev/null; then
  run_relay_dependabot_tickets "$RUN_DIR" "${RELAY_DEPENDABOT_LIMIT_SECONDS:-300}" ${DRY_RUN:+--dry-run}
fi

# Then, at most once an hour, a catch-up ticket when the shared UX rulebook has
# changed since the commit this project records (SP-870, `node
# scripts/rulebook_tickets.mjs`). It runs on every wake (the script itself says
# "already done" in one line inside the hour), under its own time limit, and
# never changes this pass's verdict or stops it: a failure is FAILED lines, one
# failed-job alarm and a retry next pass. A dry run writes nothing.
if declare -F run_relay_rulebook_tickets >/dev/null; then
  run_relay_rulebook_tickets "$RUN_DIR" "${RELAY_RULEBOOK_LIMIT_SECONDS:-300}" ${DRY_RUN:+--dry-run}
fi

# Then the monthly audit card (SP-851): a card asking Dane whether to audit this
# project, filed on the project's day of the month, and an answered card starts
# the audit or closes (`node scripts/audit_cards.mjs`). It runs on every wake,
# under its own time limit, and never changes this pass's verdict or stops it: a
# failure is FAILED lines, one failed-job alarm and a retry next pass.
if declare -F run_relay_audit_cards >/dev/null; then
  run_relay_audit_cards "$RUN_DIR" "${RELAY_AUDIT_CARDS_LIMIT_SECONDS:-600}" ${DRY_RUN:+--dry-run}
fi

# Then the audit picks (SP-855): a report ticket `npm run audit` filed that
# Dane answered (the hand-back put it back in Queued) gets one Requested ticket
# per finding he picked, the rest noted as turned down, and a Close card
# (`node scripts/audit_picks.mjs`). It runs on every wake, under its own time
# limit, and never changes this pass's verdict or stops it: a failure is FAILED
# lines, a note on the report, one failed-job alarm and a retry next pass.
if declare -F run_relay_audit_picks >/dev/null; then
  run_relay_audit_picks "$RUN_DIR" "${RELAY_AUDIT_PICKS_LIMIT_SECONDS:-300}" ${DRY_RUN:+--dry-run}
fi

# Then the throughput and checkout-currency watchdogs (SP-268): is the queue
# getting shorter, and did the pull above leave this machine on main's code?
# Each posts to the bus only when something is wrong (STALLED, UNKNOWN or a
# stale checkout), at most once every 6 hours per finding; the checkout one
# only reports, never pulls or repairs. They run on every wake, whatever the
# steps above did, each under its own time limit, and they never change this
# pass's verdict or stop it: a failure is one line naming the watchdog. A dry
# run reads and prints only.
if declare -F run_relay_queue_watchdogs >/dev/null; then
  # From the project's checkout, the one the pull above brought level and
  # $BEFORE was read in: the currency check reads the checkout it runs in,
  # and a release checkout is detached at a tag and behind main on purpose,
  # so read there it would cry STALE CHECKOUT on every pass (SP-276).
  (cd "$PROJECT" && run_relay_queue_watchdogs "$RUN_DIR" "${RELAY_QUEUE_WATCHDOG_LIMIT_SECONDS:-180}" "$BEFORE" "$PULL_OUTPUT" ${DRY_RUN:+--dry-run} ${NO_BUS:+--no-bus})
fi

# Then the Production SQL report (SP-684): Spirality reads this project's
# production database (read only) and writes the reserved "Production SQL"
# health report itself: alarm while database files wait, ok only after a read
# that found none, warn when it could not read. `--every` is this relay's own
# wake time, so a stopped relay shows Cannot Tell. A project with no database
# folder has its old report removed (never replaced by an ok). Its own time limit (a few seconds in practice: two
# key reads and one web call, so the 480-second pass is not squeezed, and it
# runs on every pass); it never changes this pass's verdict or stops it. A dry
# run prints and writes nothing.
if declare -F run_relay_production_sql >/dev/null; then
  SQL_EVERY="$(cat "$INTERVAL_FILE" 2>/dev/null || true)"
  case "$SQL_EVERY" in ""|*[!0-9]*|0) SQL_EVERY="$(node "$REPO/scripts/lib/loopSchedule.mjs" interval relay 2>/dev/null)" ;; esac
  case "$SQL_EVERY" in ""|*[!0-9]*|0) SQL_EVERY=600 ;; esac
  run_relay_production_sql "$RUN_DIR" "$PROJECT" "${RELAY_PRODUCTION_SQL_LIMIT_SECONDS:-90}" "$SQL_EVERY" ${DRY_RUN:+--dry-run}
fi

# Then, every hour, the finished worktrees go (SP-444): every build and
# review pass leaves one under the project's .claude/worktrees/, and on
# 2026-11-30 they filled the Mini's disk. `npm run clickup -- stale-worktrees
# --remove`, acting for this project, decides which go and removes them
# (never forced, never one with edits, unpushed, in use, or made or used in
# the last six hours). A wake less than an hour after the last finished run
# skips it and prints nothing; a run stopped at its limit, or one that
# printed no count line, writes no stamp, so the next wake tries again. One
# `[relay] worktrees:` line here, each worktree's line in its own log file.
# Its own time limit, since the first run may remove hundreds. It never
# changes this pass's verdict or stops it. A dry run removes nothing and
# writes no stamp.
if declare -F run_relay_worktree_cleanup >/dev/null; then
  # Spirality's own folder ($REPO), never $RUN_DIR: a project's relay runs a
  # release checkout there, which can be older than `stale-worktrees` (SP-507).
  RELAY_WORKTREE_CLEANUP_PROJECT="$PROJECT" run_relay_worktree_cleanup "$REPO" "${RELAY_WORKTREE_CLEANUP_LIMIT_SECONDS:-900}" \
    "$LOG_DIR/$LANE-relay.worktree-cleanup" "$LOG_DIR/$LANE-worktree-cleanup.log" ${DRY_RUN:+--dry-run} ${NO_BUS:+--no-bus}
  # Spirality's own relay also clears the worktrees of every project whose
  # relay still runs its own wizard copy and so never gets the step above
  # (SP-500, gap 1 in docs/ONBOARDING_A_PROJECT.md): every hour each, with
  # its own stamp and log in this folder. A project's own relay never does.
  if [ -n "$OWN" ] && declare -F run_relay_worktree_sweep >/dev/null; then
    run_relay_worktree_sweep "$REPO" "${RELAY_WORKTREE_CLEANUP_LIMIT_SECONDS:-900}" "$LOG_DIR" \
      "${RELAY_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}" "$LOG_DIR/$LANE-relay.worktree-sweep-note" ${DRY_RUN:+--dry-run} ${NO_BUS:+--no-bus}
  fi
  # And the alarm (SP-807): any project, Spirality included, whose clean-up has
  # not finished in a day puts one ALARM: message a day on Spirality's bus.
  # Only Spirality's own relay; it never changes this pass's verdict.
  if [ -n "$OWN" ] && declare -F run_relay_uncleared_check >/dev/null; then
    run_relay_uncleared_check "$REPO" "$LOG_DIR" \
      "${RELAY_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}" ${DRY_RUN:+--dry-run} ${NO_BUS:+--no-bus}
  fi
fi

# Every pass, Spirality's own relay looks for an audit run a restart cut off (SP-862):
# a run whose process is gone is marked failed on its report ticket and its lock
# freed. Only Spirality's own relay (the lock and the log folder are the machine's).
# Never changes this pass's verdict or stops it.
if [ -n "$OWN" ] && declare -F run_relay_audit_sweep >/dev/null; then
  run_relay_audit_sweep "$REPO" "${RELAY_AUDIT_SWEEP_LIMIT_SECONDS:-300}" ${DRY_RUN:+--dry-run}
fi

# Then, once a day, Spirality's own relay sweeps the Mini's temporary folder
# (SP-664): `scripts/temp_leftovers.mjs` removes only the loops' own leftovers
# (a listed name start and the random ending, over a day old, not in use),
# with each project's own list from its manifest. Only Spirality's own relay,
# since the folder is the machine's, not a project's. Its own time limit, stamp
# and log file; never changes this pass's verdict or stops it. A dry run
# removes nothing and writes no stamp.
if [ -n "$OWN" ] && declare -F run_relay_temp_leftovers >/dev/null; then
  run_relay_temp_leftovers "$REPO" "${RELAY_TEMP_LEFTOVERS_LIMIT_SECONDS:-600}" \
    "$LOG_DIR/$LANE-relay.temp-leftovers" "$LOG_DIR/$LANE-temp-leftovers.log" \
    "${RELAY_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}" "$PROJECT" ${DRY_RUN:+--dry-run}
fi

# The machine-wide /private/tmp gets its own daily sweep (SP-809), by ticket
# name (a known project's tracker prefix and digits), with its own stamp, log
# file and count line. Same limits as above.
if [ -n "$OWN" ] && declare -F run_relay_tmp_ticket_leftovers >/dev/null; then
  run_relay_tmp_ticket_leftovers "$REPO" "${RELAY_TEMP_LEFTOVERS_LIMIT_SECONDS:-600}" \
    "$LOG_DIR/$LANE-relay.tmp-ticket-leftovers" "$LOG_DIR/$LANE-tmp-ticket-leftovers.log" \
    "${RELAY_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}" "$PROJECT" ${DRY_RUN:+--dry-run}
fi

# Then, once a day, Spirality's own relay checks that the launchd jobs the
# installer manages run the command it writes now (SP-499): Spirality's own,
# then each project whose relay runs Spirality's script (a project on its own
# wizard copy is not checked). One bus warning per project naming each
# out-of-date job and the command that updates it, nothing when all match.
# Only Spirality's own relay, and with a bus to post to. Never changes this pass's verdict or stops it.
if [ -n "$OWN" ] && [ -z "$NO_BUS" ] && declare -F run_relay_plist_drift >/dev/null; then
  run_relay_plist_drift "$REPO" "${RELAY_PLIST_DRIFT_LIMIT_SECONDS:-120}" "$LOG_DIR/$LANE-relay.plist-drift" ${DRY_RUN:+--dry-run}
  if declare -F run_relay_plist_drift_sweep >/dev/null; then
    run_relay_plist_drift_sweep "$REPO" "${RELAY_PLIST_DRIFT_LIMIT_SECONDS:-120}" "$LOG_DIR" \
      "${RELAY_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}" ${DRY_RUN:+--dry-run}
  fi
fi

# A project's pass is over: its release checkout is no longer in use by this
# relay, and any checkout nothing needs any more is removed (SP-276). It
# never changes this pass's verdict. A dry run removes nothing.
if [ -z "$OWN" ] && [ -z "$DRY_RUN" ]; then
  node "$REPO/scripts/lib/releaseCheckout.mjs" finish --root "$REPO" --pid "$$" | sed -n 's/^\(..*\)$/[relay] release: \1/p'
fi

# The exit code is the pass's own verdict, and the END line says it in words,
# the relay part's first, then the checks':
#   0   both finished and every write read back
#   1   at least one step failed and said which (read the UNCHECKED and
#       FAILED lines above); the relay part's own work stands
#   124 the relay part hit its time limit and was stopped
echo "===== $(date '+%Y-%m-%d %H:%M:%S') END relay — $(relay_end_words "$status" "$checks_status" "$RELAY_LIMIT" "$CHECKS_LIMIT") ====="
exit "$(relay_pass_exit "$status" "$checks_status")"
