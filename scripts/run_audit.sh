#!/bin/bash
# run_audit.sh — one audit pass, started by `npm run audit` (SP-862, the third
# slice of SP-850). Never run by hand: `npm run audit` files the report ticket,
# takes the one lock and starts this as a one-off launchd job (or attached, with
# --foreground).
#
#   run_audit.sh --project <folder> --level <level> --ticket <id> --code-dir <dir> --log <file> [--label <launchd label>] [--changes-only]
#
# What it does:
#   1. signs in to Claude the way the lanes do (scripts/lib/lane_signin.sh:
#      the account switch, the account's token, the lanes' Doppler token) and
#      makes this run's own temporary folder (scripts/lib/pass_tmp.sh);
#   2. starts a headless Claude pass, under the level's time limit
#      (lib/auditReport.js, through run_with_time_limit.sh), told to follow
#      <code-dir>/commands/audit/SKILL.md. It has no Edit tool; the lane hook
#      that refuses merges and direct Doppler reads stays on (it is the
#      project's own hooks, or Spirality's plugin for another project's run);
#   3. whatever happens, ends the run with `auditRun.mjs finish`: the report is
#      checked, the ticket goes to Dane with a card, or says in its first line
#      why the run failed, and the failed-job alarm is raised;
#   4. removes the temporary folder and, last, its own launchd job.
#
# The run's log stays in the Mini's log folder, outside every repository.
PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT=""; LEVEL=""; TICKET=""; CODE_DIR=""; LOG=""; LABEL=""; CHANGES_ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT="$2"; shift 2 ;;
    --level) LEVEL="$2"; shift 2 ;;
    --ticket) TICKET="$2"; shift 2 ;;
    --code-dir) CODE_DIR="$2"; shift 2 ;;
    --log) LOG="$2"; shift 2 ;;
    --label) LABEL="$2"; shift 2 ;;
    --changes-only) CHANGES_ONLY=yes; shift ;;
    *) echo "run_audit: unknown argument $1" >&2; exit 2 ;;
  esac
done
if [ -z "$PROJECT" ] || [ -z "$LEVEL" ] || [ -z "$TICKET" ] || [ -z "$CODE_DIR" ] || [ -z "$LOG" ]; then
  echo "usage: run_audit.sh --project <folder> --level <level> --ticket <id> --code-dir <dir> --log <file>" >&2
  exit 2
fi
mkdir -p "$(dirname "$LOG")"
say() { echo "[audit] $(date "+%H:%M:%S") $*" >> "$LOG"; }

# The one place the level's time limit lives: lib/auditReport.js.
LIMIT="${AUDIT_LIMIT_SECONDS:-}"  # a test's shorter limit; a real run never sets it
[ -n "$LIMIT" ] || LIMIT="$(cd "$REPO" && node -e 'const A=require("./lib/auditReport.js");const l=A.parseLevel(process.argv[1]);if(!l.ok){process.exit(2)}process.stdout.write(String(A.timeLimitSeconds(l.level)))' "$LEVEL")" || { echo "run_audit: \"$LEVEL\" is not a level" >&2; exit 2; }

cd "$REPO" || exit 1
# This run speaks as the project's loop-intake lane, which already has a sign-in
# in Doppler, so no new secret is needed. The door reads the value itself.
export TRACKER_TOKEN_NAME="TRACKER_TOKEN_LOOP_INTAKE"
export SPIRALITY_PROJECT="$PROJECT"

# What lane_signin.sh reads. The Claude account and its limits are Spirality's
# own, as the lanes' are (every project's lanes sign in from here).
LANE="$(SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" laneName 2>/dev/null)"
LOG_DIR="${AUDIT_LOG_DIR:-$(SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" logDir 2>/dev/null)}"
SKILL=audit
# Spirality's own manifest says whether usage limits are honoured, as every lane's does.
USAGE_LIMIT_SLEEP=""
if [ "$(SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" usageLimitSleep 2>/dev/null)" = "true" ]; then USAGE_LIMIT_SLEEP=yes; fi
# The model family this run uses (Claude's default, read in the project's folder), so a limit
# recorded for that model on an account is seen by the account pick, as the lanes see it.
PASS_FAMILY=""
if [ -f "$REPO/scripts/lib/modelFamily.mjs" ]; then
  PASS_FAMILY="$(node "$REPO/scripts/lib/modelFamily.mjs" default --cwd "$PROJECT" 2>/dev/null < /dev/null | head -1)"
  case "$PASS_FAMILY" in ""|*[!a-z]*) PASS_FAMILY="" ;; esac
fi
CLAUDE_BIN="${CLAUDE_BIN:-$(command -v claude || echo "$HOME/.local/bin/claude")}"
DOPPLER_BIN="${DOPPLER_BIN:-$(command -v doppler || true)}"
TOKEN_PROJECT="$(cd "$REPO" && SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" dopplerProject 2>/dev/null)"
TOKEN_CONFIG="$(cd "$REPO" && SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" dopplerConfig 2>/dev/null)"
LANE_DOPPLER_FILE="$(SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" dopplerLaneTokenFile 2>/dev/null)"
HOME_OPERATOR_CONFIG="$(cd "$REPO" && SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" dopplerOperatorConfig 2>/dev/null)"
CLAUDE_TOKEN_KEY=CLAUDE_CODE_OAUTH_TOKEN
# shellcheck source=lib/claude_account.sh
source "$REPO/scripts/lib/claude_account.sh" || { echo "run_audit: could not load claude_account.sh" >&2; exit 1; }
# shellcheck source=lib/lane_signin.sh
source "$REPO/scripts/lib/lane_signin.sh" || { echo "run_audit: could not load lane_signin.sh" >&2; exit 1; }
# shellcheck source=lib/lock_holder.sh
source "$REPO/scripts/lib/lock_holder.sh" || { echo "run_audit: could not load lock_holder.sh" >&2; exit 1; }
# shellcheck source=lib/pass_tmp.sh
source "$REPO/scripts/lib/pass_tmp.sh" || { echo "run_audit: could not load pass_tmp.sh" >&2; exit 1; }

# The project's own name (its folder's name can differ: the phoebe folder is cassidy).
PROJECT_SLUG="$(SPIRALITY_PROJECT="$PROJECT" node "$REPO/scripts/project_config.mjs" projectSlug 2>/dev/null)"
if [ -z "$PROJECT_SLUG" ]; then echo "run_audit: could not read the project's name from $PROJECT" >&2; exit 2; fi

STARTED="$(date +%s)"
say "audit of $PROJECT, level $LEVEL, ticket $TICKET, time limit ${LIMIT}s, command read from $CODE_DIR"

# The run script holds the lock from here, so a restart that kills it is found
# by the next start or relay pass.
node "$REPO/scripts/lib/auditRun.mjs" adopt --pid "$$" >> "$LOG" 2>&1 || say "could not adopt the audit lock (the run goes on)"

# A project's run reads its command and plugin from a Spirality release: mark the
# release in use by THIS script (npm run audit has gone by now), so the relay's
# release clean-up never removes it under the run. Cleared at the end.
RELEASE_MARKED=""
# A run for another project always reads a release, even when this script is itself in that release
# (an audit started from a project's monthly card, SP-851), so both folders are compared.
if [ "$(cd "$CODE_DIR" && pwd -P)" != "$(cd "$REPO" && pwd -P)" ] || [ "$(cd "$PROJECT" && pwd -P)" != "$(cd "$REPO" && pwd -P)" ]; then
  if node "$REPO/scripts/lib/releaseCheckout.mjs" prepare --root "$REPO" --project "$PROJECT_SLUG" --pid "$$" --dry-run >> "$LOG" 2>&1; then RELEASE_MARKED=yes; else say "could not mark the release $CODE_DIR in use (the run goes on)"; fi
fi

PASS_TMP=""
pass_tmp_make "$LANE" audit >> "$LOG" 2>&1 || PASS_TMP=""
if [ -z "$PASS_TMP" ]; then PASS_TMP="$(mktemp -d "${TMPDIR:-/tmp}/audit-run.XXXXXX")"; fi
# Where a run cut off by a restart left its folder, so the sweep can clear it.
node "$REPO/scripts/lib/auditRun.mjs" set-tmp --tmp "$PASS_TMP" >> "$LOG" 2>&1 || say "could not record the run's temporary folder on the lock (a restart would leave it behind)"

OUT="$PASS_TMP/pass.out"
CODE=1
finish_run() {
  local flag=""
  [ -n "${USAGE_LIMITED:-}" ] && flag="--usage-limit"
  node "$REPO/scripts/lib/auditRun.mjs" finish --code "$CODE" --out "$OUT" $flag >> "$LOG" 2>&1 || {
    say "ENDING THE RUN FAILED: the report ticket $TICKET may still say the audit is running; the next audit or relay pass tries again"
    FINISH_FAILED=yes
  }
}

# An audit never uses the paid API key (SP-891): LANE_MAY_USE_PAID_API is left
# unset here, so the sign-in never reads it, and ANTHROPIC_API_KEY is removed
# from this run, its usage check and the audit itself.
unset ANTHROPIC_API_KEY LANE_MAY_USE_PAID_API
read_claude_token
say "$TOKEN_LINE"
read_lane_doppler_token
[ -n "$LANE_DOPPLER_LINE" ] && say "$LANE_DOPPLER_LINE"

# Not started at all when no account has the model or the account is past the usage cutoff
# (the lanes' own checks): the run ends as one a usage limit stopped, naming why.
SKIP_RUN=""
USAGE_LIMITED=""
if [ -n "${PICK_NO_MODEL_SECONDS:-}" ]; then
  SKIP_RUN=yes; USAGE_LIMITED=yes
  say "NOT STARTED: no Claude account has this run's model for another ${PICK_NO_MODEL_SECONDS}s${PICK_SENTENCE:+ ($PICK_SENTENCE)}"
fi
if [ -z "$SKIP_RUN" ] && [ -n "$USAGE_LIMIT_SLEEP" ] && [ -f "$REPO/scripts/lib/usageProbe.mjs" ]; then
  PROBE_SAID="$(
    unset ANTHROPIC_API_KEY
    if [ -n "$CLAUDE_TOKEN" ]; then export CLAUDE_CODE_OAUTH_TOKEN="$CLAUDE_TOKEN"; fi
    CLAUDE_TOKEN=""
    LANE_DOPPLER_TOKEN=""
    CLAUDE_BIN="$CLAUDE_BIN" node "$REPO/scripts/lib/usageProbe.mjs" 2>>"$LOG" < /dev/null
  )"
  read -r PROBE_KIND PROBE_SECONDS PROBE_LINE <<< "$PROBE_SAID"
  case "$PROBE_SECONDS" in ""|*[!0-9]*) PROBE_SECONDS=0 ;; esac
  if [ "$PROBE_KIND" = "over" ] && [ "$PROBE_SECONDS" -gt 0 ]; then
    SKIP_RUN=yes; USAGE_LIMITED=yes
    say "NOT STARTED: $PROBE_LINE"
    mark_account_out "$PROBE_SECONDS" "the account reached the usage cutoff before an audit"
  elif [ -n "$PROBE_LINE" ]; then
    say "usage check: $PROBE_LINE"
  fi
fi

# The run's own Claude session id, so what it spent reaches the API Usage report.
PASS_SESSION="$(uuidgen 2>/dev/null | tr 'A-Z' 'a-z')"
case "$PASS_SESSION" in
  [0-9a-f]*-*-*-*-*) PASS_SESSION_ARGS=(--session-id "$PASS_SESSION") ;;
  *) PASS_SESSION=""; PASS_SESSION_ARGS=() ;;
esac

PROMPT="$(cd "$REPO" && node -e 'const A=require("./lib/auditReport.js");process.stdout.write(A.auditPrompt({commandFile:process.argv[1],folder:process.argv[2],slug:process.argv[3],level:process.argv[4],ticket:process.argv[5],tmp:process.argv[6],changesOnly:process.argv[7]==="yes"}))' \
  "$CODE_DIR/commands/audit/SKILL.md" "$PROJECT" "$PROJECT_SLUG" "$LEVEL" "$TICKET" "$PASS_TMP" "$CHANGES_ONLY")"

# A project's run is handed Spirality's plugin (skills and hooks) from the
# release it is on, as its lanes are; Spirality's own run finds them in .claude/.
PLUGIN_ARGS=()
if [ "$(cd "$PROJECT" && pwd -P)" != "$(cd "$REPO" && pwd -P)" ] && [ -d "$CODE_DIR/plugin" ]; then
  PLUGIN_ARGS=(--plugin-dir "$CODE_DIR/plugin")
fi

# No Edit tool. The tools named are the lanes' own, less Edit and NotebookEdit.
if [ -n "$SKIP_RUN" ]; then
  CODE=75
  : > "$OUT"
else
(
  unset ANTHROPIC_API_KEY
  if [ -n "$CLAUDE_TOKEN" ]; then export CLAUDE_CODE_OAUTH_TOKEN="$CLAUDE_TOKEN"; fi
  CLAUDE_TOKEN=""
  if [ -n "$LANE_DOPPLER_TOKEN" ]; then export DOPPLER_TOKEN="$LANE_DOPPLER_TOKEN"; fi
  LANE_DOPPLER_TOKEN=""
  export TMPDIR="$PASS_TMP" LOOP_PASS_TMP="$PASS_TMP"
  cd "$PROJECT" || exit 1
  "$REPO/scripts/run_with_time_limit.sh" "$LIMIT" -- \
    "$CLAUDE_BIN" -p "$PROMPT" ${PLUGIN_ARGS[@]+"${PLUGIN_ARGS[@]}"} ${PASS_SESSION_ARGS[@]+"${PASS_SESSION_ARGS[@]}"} \
    --allowedTools Bash Write Read Glob Grep Task TodoWrite WebFetch \
    --disallowedTools Edit NotebookEdit
) > "$OUT" 2>&1
CODE=$?
fi
cat "$OUT" >> "$LOG" 2>/dev/null
say "the Claude pass ended with exit $CODE after $(( $(date +%s) - STARTED ))s"

# What the run spent, onto the project's API Usage report, as the lanes do. Never changes the run's outcome.
if [ -n "$PASS_SESSION" ] && [ -z "$SKIP_RUN" ]; then
  (cd "$REPO" && npm run --silent clickup -- usage-record --session "$PASS_SESSION" --action "/audit" ${CLAUDE_TOKEN_ACCOUNT:+--account "$CLAUDE_TOKEN_ACCOUNT"}) >> "$LOG" 2>&1 < /dev/null || true
fi

# A usage limit closes the account for a while: record it as the lanes do.
if [ -z "$SKIP_RUN" ] && [ "$CODE" -ne 0 ] && [ -f "$REPO/scripts/loop_runner_delay.mjs" ]; then
  GUARD_SAID="$(node "$REPO/scripts/loop_runner_delay.mjs" "$OUT" --exit "$CODE" --skill audit --limit "$LIMIT" --model-aware 2>>"$LOG" < /dev/null)"
  read -r GUARD_KIND GUARD_SECONDS GUARD_WHY <<< "$GUARD_SAID"
  if [ "$GUARD_KIND" = "stood-down" ]; then
    USAGE_LIMITED=yes
    case "$GUARD_SECONDS" in ""|*[!0-9]*) GUARD_SECONDS=0 ;; esac
    mark_account_out "$GUARD_SECONDS" "$GUARD_WHY"
  elif [ "$GUARD_KIND" = "model-limit" ]; then
    # A limit on ONE model is that model's, never the account's: recorded the
    # way the lanes record it (loop_runner.sh), and still a usage limit here.
    USAGE_LIMITED=yes
    case "$GUARD_SECONDS" in ""|*[!0-9]*) GUARD_SECONDS=0 ;; esac
    case "$GUARD_WHY" in ""|*[!a-z]*) GUARD_WHY="" ;; esac
    if [ -n "$GUARD_WHY" ] && [ "$GUARD_SECONDS" -gt 0 ]; then mark_model_out "$GUARD_SECONDS" "$GUARD_WHY"; fi
  fi
fi

FINISH_FAILED=""
finish_run
if [ -n "$PASS_TMP" ]; then pass_tmp_remove "$PASS_TMP" >> "$LOG" 2>&1 || true; fi
if [ -n "$RELEASE_MARKED" ]; then node "$REPO/scripts/lib/releaseCheckout.mjs" finish --root "$REPO" --pid "$$" >> "$LOG" 2>&1 || true; fi
say "run ended${FINISH_FAILED:+ (the ticket could not be marked)}"
# Last of all, the one-off job removes itself.
if [ -n "$LABEL" ]; then
  rm -f "$LOG_DIR/$LABEL.plist"
  "${LAUNCHCTL_BIN:-launchctl}" remove "$LABEL" >> "$LOG" 2>&1
fi
[ -n "$FINISH_FAILED" ] && exit 4
exit 0
