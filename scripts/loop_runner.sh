#!/bin/bash
# Run one Spirality loop skill on a fixed interval, forever.
#
#   loop_runner.sh <skill-name> [interval-seconds]
#
# A seed-sized copy of StarCaster's scripts/loop_runner.sh: the lock, the
# pull-before-pass, the time limit and the honest END line are kept. A
# project's own pause switch and its lane environment (`lanePauseCommand`,
# `laneEnv` in its manifest, SP-395) are asked and handed to each pass too, and
# a project whose manifest turns on `usageLimitSleep` gets StarCaster's
# usage-limit guard (SP-396, below), and a project that names a
# `laneHeartbeatCommand` gets one beat after every turn of the loop (SP-397).
#
# Each iteration is a FRESH headless Claude Code session started in the main
# checkout (Spirality's own, or the project's that SPIRALITY_PROJECT names,
# with Spirality's skills and hooks handed to it: see SESSION_ARGS below).
# Every loop skill picks the next ticket from the tracker on each run,
# so there is no state to carry between runs, and a crashed run costs one
# interval rather than the whole night.
#
# --allowedTools is used instead of --dangerously-skip-permissions so the
# repo's PreToolUse hook (no edits on main) still applies. A headless run
# cannot answer a permission prompt, so anything not listed is refused and
# the run continues.
#
# A project's passes run on the Spirality release the tracker names for it
# (SP-276): this runner, in Spirality's main checkout, launches them, and
# everything a pass runs of Spirality's (the door, the plugin's skills and
# hooks, the pause, work, wake and model checks) comes from that release's
# own checkout, which scripts/lib/releaseCheckout.mjs keeps in Spirality's
# log folder. Spirality's own passes run from this folder, on main.
#
# Every project-specific name (the log folder, the short name each log and
# lock starts with, the launchd label) comes from the project config through
# scripts/project_config.mjs, the way the installer and run_relay.sh read
# them; nothing here names a project.
set -u

# launchd hands the job almost no environment. Set the PATH once, here.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"

SKILL=${1:?usage: loop_runner.sh <skill-name> [interval-seconds]}
# The first sleep's length, handed in by the installer (the default in
# scripts/lib/loopSchedule.mjs). Before every sleep the runner asks the
# tracker for the wake time set on the Settings page (read_wake_time, below)
# and keeps this one only while that cannot be read.
INTERVAL=${2:-1800}

# The repo is WHERE THIS SCRIPT LIVES, never a path typed from memory, and it
# must be the MAIN checkout: a worktree is deleted when its work ships.
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ -f "$REPO/.git" ] && grep -q '^gitdir:.*worktrees' "$REPO/.git" 2>/dev/null; then
  echo "[loop-runner] Refusing to run from a worktree ($REPO) — worktrees are deleted when their work ships." >&2
  exit 1
fi

# The project this runner works for (SP-271). Unset, it is Spirality itself,
# exactly as before. Set (the installer's --project writes it into the
# plist), SPIRALITY_PROJECT names another project's checkout: every pass then
# starts THERE, so its CLAUDE.md and `npm run verify` apply, and the pull
# below is of THAT checkout's main, never of Spirality's (which only
# Spirality's own lanes pull, so a project's lanes never pick up new
# Spirality code mid-pass). Spirality's own scripts (the door, the pause and
# work checks) still run from this folder, and read the project's manifest
# because the name is exported.
PROJECT="$REPO"
if [ -n "${SPIRALITY_PROJECT:-}" ]; then
  PROJECT="$(cd "$SPIRALITY_PROJECT" 2>/dev/null && pwd)" || { echo "[loop-runner] SPIRALITY_PROJECT names $SPIRALITY_PROJECT, which is not a folder on this machine. Stopping." >&2; exit 1; }
  if [ -f "$PROJECT/.git" ] && grep -q '^gitdir:.*worktrees' "$PROJECT/.git" 2>/dev/null; then
    echo "[loop-runner] Refusing to run for a worktree ($PROJECT) — worktrees are deleted when their work ships." >&2
    exit 1
  fi
  export SPIRALITY_PROJECT="$PROJECT"
fi
# Yes when this runner works for Spirality's own checkout.
OWN=""
[ "$(cd "$PROJECT" && pwd -P)" = "$(cd "$REPO" && pwd -P)" ] && OWN=yes

cd "$PROJECT" || exit 1

# The skills and hooks a project's pass works under (SP-272). Spirality's own
# pass finds them in its own .claude/ folder, exactly as before, so it gets
# no extra options. A project's pass is handed Spirality's plugin folder
# (plugin/: the skills, through a link to .claude/skills, and the hooks in
# plugin/hooks/hooks.json, which run from this folder) with Claude Code's
# standard --plugin-dir option, and asks for the skill by its plugin name,
# /<plugin>:<skill>: a project that still carries its own copy of a skill
# under the same name would otherwise win over Spirality's (checked
# 2026-11-14 on Claude Code 2.1.323). The project's own CLAUDE.md is read as
# always: the pass starts in its checkout. This folder's plugin is checked
# once, here, so a runner that could never hand a pass its skill stops at
# once; each pass is then handed the plugin of the release it runs
# (pass_args, below, SP-276).
PROMPT="/$SKILL"
SESSION_ARGS=()
if [ -z "$OWN" ]; then
  PLUGIN_DIR="$REPO/plugin"
  PLUGIN_NAME="$(node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).name || ""))' "$PLUGIN_DIR/.claude-plugin/plugin.json" 2>/dev/null)"
  case "$PLUGIN_NAME" in
    ""|*[!a-z0-9-]*) echo "[loop-runner] Spirality's plugin folder ($PLUGIN_DIR) has no usable name in .claude-plugin/plugin.json, so a project's pass would find no skills or hooks. Stopping." >&2; exit 1 ;;
  esac
  if [ ! -f "$PLUGIN_DIR/skills/$SKILL/SKILL.md" ]; then
    echo "[loop-runner] Spirality's plugin folder has no /$SKILL skill ($PLUGIN_DIR/skills/$SKILL/SKILL.md). Stopping." >&2
    exit 1
  fi
fi

# The prompt and the plugin folder for one pass run from Spirality folder $1
# (SP-276: a release checkout, for a project). Spirality's own pass: the
# skill by its plain name, no extra options. Returns 1, with PASS_ARGS_WHY
# saying why in one line, when that folder's plugin cannot hand the pass a
# skill. Run in this shell, never in $( ), so PROMPT and SESSION_ARGS stick.
pass_args() {
  local code_dir="$1" name
  PROMPT="/$SKILL"
  SESSION_ARGS=()
  PASS_ARGS_WHY=""
  [ -n "$OWN" ] && return 0
  name="$(node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).name || ""))' "$code_dir/plugin/.claude-plugin/plugin.json" 2>/dev/null)"
  case "$name" in
    ""|*[!a-z0-9-]*) PASS_ARGS_WHY="the plugin folder in $code_dir has no usable name in .claude-plugin/plugin.json"; return 1 ;;
  esac
  if [ ! -f "$code_dir/plugin/skills/$SKILL/SKILL.md" ]; then
    PASS_ARGS_WHY="the plugin folder in $code_dir has no /$SKILL skill"
    return 1
  fi
  PROMPT="/$name:$SKILL"
  SESSION_ARGS=(--plugin-dir "$code_dir/plugin")
}
# The Spirality folder this pass runs from: this one, until a project's
# release is read just before each pass (step 4 below). The pause and work
# checks always run from this folder, as the relay's tick and pause check do.
RUN_DIR="$REPO"

SLUG="$(node "$REPO/scripts/project_config.mjs" projectSlug)" || { echo "[loop-runner] could not read projectSlug from the project config" >&2; exit 1; }
LANE="$(node "$REPO/scripts/project_config.mjs" laneName)" || { echo "[loop-runner] could not read laneName from the project config" >&2; exit 1; }
LOG_DIR="$(node "$REPO/scripts/project_config.mjs" logDir)" || { echo "[loop-runner] could not read logDir from the project config" >&2; exit 1; }
PREFIX="$(node "$REPO/scripts/project_config.mjs" launchdPrefix)" || { echo "[loop-runner] could not read launchdPrefix from the project config" >&2; exit 1; }
# Empty when the project runs no tracker: the restart step then does nothing.
TRACKER_PORT="$(node "$REPO/scripts/project_config.mjs" trackerPort)" || { echo "[loop-runner] could not read trackerPort from the project config" >&2; exit 1; }
# The tracker is Spirality's own service: only Spirality's own lanes restart it.
[ -n "$OWN" ] || TRACKER_PORT=""
# The project's own server, when its manifest names one (SP-442): empty job
# and port mean none, and the restart step after the pull does nothing.
SERVER_JOB="$(node "$REPO/scripts/project_config.mjs" server.job)" || { echo "[loop-runner] could not read server.job from the project config" >&2; exit 1; }
SERVER_PORT="$(node "$REPO/scripts/project_config.mjs" server.port)" || { echo "[loop-runner] could not read server.port from the project config" >&2; exit 1; }
SERVER_WATCH_LINES="$(node "$REPO/scripts/project_config.mjs" server.watch)" || { echo "[loop-runner] could not read server.watch from the project config" >&2; exit 1; }
SERVER_WATCH=()
while IFS= read -r line; do [ -n "$line" ] && SERVER_WATCH+=("$line"); done <<< "$SERVER_WATCH_LINES"
LOG="$LOG_DIR/$LANE-$SKILL.log"
LOCK="$LOG_DIR/$LANE-$SKILL.lock"
# A file here ends the sleep between passes early (SP-219); `node
# scripts/lib/wakeLane.mjs <lane>` writes it. Named like the lock, from the
# project config.
WAKE="$LOG_DIR/$LANE-$SKILL.wake"
# How often the sleep looks for the wake file, in seconds.
WAKE_POLL="${LOOP_WAKE_POLL_SECONDS:-5}"
case "$WAKE_POLL" in ""|*[!0-9]*|0) WAKE_POLL=5 ;; esac
# How often a long usage-limit sleep writes its dated SKIP line (SP-484): a
# weekly limit can hold a lane for days, and the heartbeat (lib/heartbeat.js)
# calls a lane with no dated line for hours quiet and texts an ALARM.
LIMIT_BEAT="${LOOP_USAGE_LIMIT_BEAT_SECONDS:-900}"
case "$LIMIT_BEAT" in ""|*[!0-9]*|0) LIMIT_BEAT=900 ;; esac
# The longest a lane goes without a real Claude pass while its queue is
# empty, in seconds (SP-292): the work check skips empty passes only while
# the last real one is younger than this. 0 turns the skipping off.
IDLE_PASS_EVERY="${LOOP_IDLE_PASS_EVERY_SECONDS:-21600}"
case "$IDLE_PASS_EVERY" in ""|*[!0-9]*) IDLE_PASS_EVERY=21600 ;; esac
# When the last real pass started (epoch seconds); 0 until the first, which always runs.
LAST_REAL_PASS=0
mkdir -p "$LOG_DIR"
CLAUDE_BIN="${CLAUDE_BIN:-$(command -v claude || echo "$HOME/.local/bin/claude")}"

# The lanes' long-lived Claude sign-in (SP-385). A browser sign-in kept in the
# keychain ends on a fixed date and every lane stops with it, so each pass
# signs in with the token `claude setup-token` makes for unattended jobs
# (about a year), stored as CLAUDE_CODE_OAUTH_TOKEN in Doppler by
# scripts/claude_token_to_doppler.sh. It is read from the Doppler project and
# config of THIS folder's own manifest, never the project's a runner works
# for: every project's lanes run from here, so one token serves them all.
# The read is made from this folder too: Doppler picks its sign-in by the
# folder it runs in, and a project's folder may carry one that reads only
# that project (SP-554).
# The value lives in a shell variable that is never exported, printed or put
# on a command line (ps shows command lines, not environments); only the
# claude process, and what it starts, gets it. A token that cannot be read
# leaves the pass on this machine's own sign-in, as before, said in one line.
CLAUDE_TOKEN_KEY=CLAUDE_CODE_OAUTH_TOKEN
# One token per account and a switch naming the account (SP-581): the names are
# in scripts/lib/claude_account.sh, shared with the store and switch scripts.
[ -f "$REPO/scripts/lib/claude_account.sh" ] && source "$REPO/scripts/lib/claude_account.sh"
DOPPLER_BIN="${DOPPLER_BIN:-$(command -v doppler || true)}"
TOKEN_PROJECT="$(cd "$REPO" && SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" dopplerProject 2>/dev/null)"
TOKEN_CONFIG="$(cd "$REPO" && SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" dopplerConfig 2>/dev/null)"
# Why Doppler failed, from its stderr in file $1, as one short line: its
# "Doppler Error:" line, else the first line that says anything. Doppler's
# errors carry no secret values; anything shaped like a token is hidden anyway.
doppler_reason() {
  { grep -m1 '^Doppler Error:' "$1" || grep -m1 '[^[:space:]]' "$1"; } 2>/dev/null \
    | LC_ALL=C tr -d '\000-\037\177' \
    | LC_ALL=C sed -E 's/(dp\.[a-z_]+\.|sk-ant-)[A-Za-z0-9._-]+/[hidden]/g' \
    | cut -c1-200
}
# Reads one Doppler value, plainly, into DOPPLER_GOT. Returns 0 got a value
# (maybe empty), 1 no such secret, 2 Doppler could not be read; DOPPLER_WHY
# says which, in one line. The value is never printed.
doppler_read() {
  local key="$1" code err reason
  err="$(mktemp "${TMPDIR:-/tmp}/$LANE-token-err.XXXXXX")"
  DOPPLER_GOT="$(cd "$REPO" && "$DOPPLER_BIN" secrets get "$key" --plain --project "$TOKEN_PROJECT" --config "$TOKEN_CONFIG" 2>"$err")"
  code=$?
  DOPPLER_WHY=""
  if [ "$code" -ne 0 ]; then
    DOPPLER_GOT=""
    if grep -qi "could not find requested secret" "$err" 2>/dev/null; then
      DOPPLER_WHY="no $key in Doppler $TOKEN_PROJECT/$TOKEN_CONFIG"
      rm -f "$err"
      return 1
    fi
    reason="$(doppler_reason "$err")"
    DOPPLER_WHY="Doppler $TOKEN_PROJECT/$TOKEN_CONFIG could not be read for $key (doppler exited $code${reason:+: $reason})"
    rm -f "$err"
    return 2
  fi
  rm -f "$err"
  return 0
}
# Sets CLAUDE_TOKEN (empty when there is none to use), CLAUDE_TOKEN_KEY (the key
# it came from) and TOKEN_LINE, the one log line saying where this pass's
# sign-in comes from. Run in this shell, never in $( ), so CLAUDE_TOKEN sticks
# without passing through stdout.
# The switch (SP-581): CLAUDE_ACCOUNT names an account, whose token is
# CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>. No switch, or a switch whose token cannot
# be used, says so on the same line and falls back to the plain key, then to
# the machine's own sign-in.
# Reads the account switch (CLAUDE_ACCOUNT) into DOPPLER_GOT; the same read
# read_claude_token and the stand-down check make (SP-640). Returns doppler_read's.
read_account_switch() {
  doppler_read "$CLAUDE_ACCOUNT_SWITCH_KEY"
}
# Which account this pass signs in with (SP-641). Asks `loop_policy.mjs
# account-pick` for the switch's account ($1), or the next stored account when
# a usage limit closed it; the key NAMES Doppler holds (never a value) go in on
# its stdin. Sets PICK_ACCOUNT and PICK_SENTENCE (why it moved, or every
# account is out). Any failure leaves the switch's account, as before.
pick_claude_account() {
  PICK_ACCOUNT="$1"
  PICK_SENTENCE=""
  PICK_NO_MODEL_SECONDS=""
  [ -n "$LOG_DIR" ] && [ -n "$LANE" ] && [ -f "$REPO/scripts/loop_policy.mjs" ] || return 0
  local said kind who rest
  local names nerr
  nerr="$(mktemp "${TMPDIR:-/tmp}/$LANE-names-err.XXXXXX")"
  # From $REPO, as doppler_read does: a project's folder may carry a Doppler
  # sign-in that reads only that project (SP-554).
  if ! names="$(cd "$REPO" && "$DOPPLER_BIN" secrets --project "$TOKEN_PROJECT" --config "$TOKEN_CONFIG" --only-names --json --no-check-version 2>"$nerr" < /dev/null)"; then
    echo "[loop-runner] $(date "+%H:%M:%S") the Claude account names could not be listed ($(doppler_reason "$nerr")); this pass uses the switch's account" >> "${LOG:-/dev/null}"
    rm -f "$nerr"
    return 0
  fi
  rm -f "$nerr"
  said="$(printf '%s' "$names" | (cd "$REPO" && node "$REPO/scripts/loop_policy.mjs" account-pick --switch "$1" --dir "$LOG_DIR" --slug "$LANE" ${USAGE_LIMIT_SLEEP:+${PASS_FAMILY:+--model "$PASS_FAMILY"}}) 2>>"${LOG:-/dev/null}")"
  read -r kind who rest <<< "$said"
  case "$kind" in
    use|all-out) if claude_account_valid "$who"; then PICK_ACCOUNT="$who"; PICK_SENTENCE="$rest"; fi ;;
    # No account has this pass's model (SP-762): $who is the seconds until the
    # first one will. The caller holds the lane; the account stays the switch's.
    no-model) case "$who" in ""|*[!0-9]*) ;; *) PICK_NO_MODEL_SECONDS="$who"; PICK_SENTENCE="$rest" ;; esac ;;
  esac
}
# The account this pass signed in with is out for $1 seconds, for the reason
# $2: a usage limit closed a pass, or the usage check found it past the cutoff
# (SP-647). A limit on one account is not the project's (SP-641): record the
# account out, and pause the lanes only when every stored account is. Anything
# unclear stands down as before. Sets ACCOUNT_OUT_KIND (rolled: another
# account has quota and no stand-down was written; stood-down otherwise) and
# ACCOUNT_OUT_SECONDS (how long the lanes stand down).
mark_account_out() {
  local seconds="$1" reason="$2" stand_account write_stand_down=1
  local out_nerr out_names out_said out_kind out_seconds out_rest
  ACCOUNT_OUT_KIND=stood-down
  ACCOUNT_OUT_SECONDS="$seconds"
  stand_account="${CLAUDE_SWITCH_ACCOUNT:-$CLAUDE_TOKEN_ACCOUNT}"
  if [ -n "$CLAUDE_TOKEN_ACCOUNT" ] && [ -n "$DOPPLER_BIN" ] && [ -x "$DOPPLER_BIN" ] && [ -n "$TOKEN_PROJECT" ] && [ -n "$TOKEN_CONFIG" ]; then
    out_nerr="$(mktemp "${TMPDIR:-/tmp}/$LANE-names-err.XXXXXX")"
    out_names="$(cd "$REPO" && "$DOPPLER_BIN" secrets --project "$TOKEN_PROJECT" --config "$TOKEN_CONFIG" --only-names --json --no-check-version 2>"$out_nerr" < /dev/null)" \
      || echo "[loop-runner] $(date "+%H:%M:%S") the Claude account names could not be listed ($(doppler_reason "$out_nerr")); standing down as before" >> "$LOG"
    rm -f "$out_nerr"
    out_said="$(printf '%s' "$out_names" | node "$REPO/scripts/loop_policy.mjs" account-out --account "$CLAUDE_TOKEN_ACCOUNT" --seconds "$seconds" --dir "$LOG_DIR" --slug "$LANE" 2>>"$LOG")"
    read -r out_kind out_seconds out_rest <<< "$out_said"
    case "$out_kind" in
      rolled)
        echo "[loop-runner] $(date "+%H:%M:%S") $out_rest" >> "$LOG"
        write_stand_down=""
        ACCOUNT_OUT_KIND=rolled
        ACCOUNT_OUT_SECONDS=0 ;;
      all-out)
        case "$out_seconds" in ""|*[!0-9]*) ;; *) ACCOUNT_OUT_SECONDS="$out_seconds" ;; esac
        echo "[loop-runner] $(date "+%H:%M:%S") $out_rest" >> "$LOG" ;;
    esac
  fi
  if [ -n "$write_stand_down" ]; then
    node "$REPO/scripts/loop_policy.mjs" stand-down --lane "$LANE/$SKILL" --dir "$LOG_DIR" --slug "$LANE" \
      --seconds "$ACCOUNT_OUT_SECONDS" --reason "$reason" ${stand_account:+--account "$stand_account"} >> "$LOG" 2>&1 < /dev/null || true
  fi
}
# A usage limit named ONE model ($2, a family) and closed a pass on the account
# it signed in with, for $1 seconds (SP-762). Marks that model on that account
# and nothing else: the account is not out and no stand-down is written, so
# the lanes on other models go on. Sets MODEL_OUT_KIND (rolled: another account
# has the model; no-model: none does; unknown: no account name to mark, or the
# record could not be used), MODEL_OUT_SECONDS (until the first account has it)
# and MODEL_OUT_SENTENCE.
mark_model_out() {
  local seconds="$1" family="$2" out_nerr out_names out_said out_kind out_seconds out_rest
  MODEL_OUT_KIND=unknown
  MODEL_OUT_SECONDS=0
  MODEL_OUT_SENTENCE=""
  local names_failed=""
  [ -n "${CLAUDE_TOKEN_ACCOUNT:-}" ] && [ -n "$DOPPLER_BIN" ] && [ -x "$DOPPLER_BIN" ] && [ -n "$TOKEN_PROJECT" ] && [ -n "$TOKEN_CONFIG" ] || return 0
  out_nerr="$(mktemp "${TMPDIR:-/tmp}/$LANE-names-err.XXXXXX")"
  out_names="$(cd "$REPO" && "$DOPPLER_BIN" secrets --project "$TOKEN_PROJECT" --config "$TOKEN_CONFIG" --only-names --json --no-check-version 2>"$out_nerr" < /dev/null)" \
    || { names_failed=yes; echo "[loop-runner] $(date "+%H:%M:%S") the Claude account names could not be listed ($(doppler_reason "$out_nerr")); this lane holds for the $family limit and asks again in 15 minutes" >> "$LOG"; }
  rm -f "$out_nerr"
  out_said="$(printf '%s' "$out_names" | node "$REPO/scripts/loop_policy.mjs" model-out --account "$CLAUDE_TOKEN_ACCOUNT" --model "$family" --seconds "$seconds" --dir "$LOG_DIR" --slug "$LANE" 2>>"$LOG")"
  read -r out_kind out_seconds out_rest <<< "$out_said"
  # One failed read of the names is not a reason to sleep until a reset that
  # may be days away: the lane holds in 15-minute steps, and the next check
  # marks the account once the names can be read.
  if [ -n "$names_failed" ]; then MODEL_OUT_KIND=names-failed; return 0; fi
  case "$out_kind" in
    rolled)
      MODEL_OUT_KIND=rolled
      echo "[loop-runner] $(date "+%H:%M:%S") $out_rest" >> "$LOG" ;;
    no-model)
      case "$out_seconds" in ""|*[!0-9]*) ;; *)
        MODEL_OUT_KIND=no-model
        MODEL_OUT_SECONDS="$out_seconds"
        MODEL_OUT_SENTENCE="$out_rest"
        echo "[loop-runner] $(date "+%H:%M:%S") $out_rest" >> "$LOG" ;;
      esac ;;
    # The lane has an account name but the record (or the list) gave no
    # answer: hold in 15-minute steps, never the long sleep for a lane
    # without a name.
    *) MODEL_OUT_KIND=record-failed
       echo "[loop-runner] $(date "+%H:%M:%S") the Claude account record gave no answer for account $CLAUDE_TOKEN_ACCOUNT; this lane holds for the $family limit and asks again in 15 minutes" >> "$LOG" ;;
  esac
}
# The lane holds its pass because no account has its model (SP-762): $1 the
# seconds until the first one will, $2 the sentence saying so. Run before the
# pass starts or after one a model limit closed. Claude is not started; a dated
# SKIP line naming the model and the time (the heartbeat reads it as the lane
# alive), the project's stood-down beat, one line on the bus per wait, and a
# sleep of at most RECHECK (15 minutes), so a model changed on the Settings
# page or a reset is noticed at the next check. A wake ends the sleep.
hold_for_model() {
  local left="$1" sentence="$2" step=900
  [ "$left" -lt "$step" ] && step="$left"
  [ "$step" -lt 1 ] && step=1
  echo "===== $(date "+%Y-%m-%d %H:%M:%S") SKIP /$SKILL ($sentence; Claude not started) =====" >> "$LOG"
  lane_heartbeat --stood-down "$sentence"
  if declare -F report_model_wait >/dev/null; then
    report_model_wait "$RUN_DIR" "$MODEL_WAIT_STAMP" "$SKILL" "${PASS_FAMILY:-the model}" "$sentence" >> "$LOG" 2>&1 || true
  fi
  rm -f "$WAKE"
  echo "[loop-runner] $(date "+%H:%M:%S") sleeping ${step}s before asking again whether /$SKILL may start (a wake ends it early)" >> "$LOG"
  sleep_until_woken "$step"
}
read_claude_token() {
  CLAUDE_TOKEN=""
  PICK_NO_MODEL_SECONDS=""
  CLAUDE_TOKEN_KEY=CLAUDE_CODE_OAUTH_TOKEN
  CLAUDE_TOKEN_ACCOUNT=""
  CLAUDE_SWITCH_ACCOUNT=""
  local where="$TOKEN_PROJECT/$TOKEN_CONFIG" got rc account acct_key note=""
  local fallback="this pass uses this machine's own Claude sign-in"
  if [ -z "$TOKEN_PROJECT" ] || [ -z "$TOKEN_CONFIG" ]; then
    TOKEN_LINE="the project config in $REPO names no Doppler project and config to read $CLAUDE_TOKEN_KEY from; $fallback"
    return 0
  fi
  if [ -z "$DOPPLER_BIN" ] || [ ! -x "$DOPPLER_BIN" ]; then
    TOKEN_LINE="no doppler on this machine to read $CLAUDE_TOKEN_KEY with; $fallback"
    return 0
  fi
  if declare -F claude_account_key >/dev/null; then
    read_account_switch; rc=$?
    account="$DOPPLER_GOT"
    if [ "$rc" -eq 1 ]; then
      note="no account switch ($CLAUDE_ACCOUNT_SWITCH_KEY) in Doppler $where, so the plain key is used; "
    elif [ "$rc" -eq 2 ]; then
      note="the account switch could not be read ($DOPPLER_WHY), so the plain key is used; "
    elif [ -z "$account" ]; then
      note="the account switch in Doppler $where is empty, so the plain key is used; "
    elif ! acct_key="$(claude_account_key "$account")"; then
      note="the account switch in Doppler $where is not a plain account name (letters, digits and _), so the plain key is used; "
    else
      CLAUDE_SWITCH_ACCOUNT="$account"
      pick_claude_account "$account"
      if [ "$PICK_ACCOUNT" != "$account" ]; then account="$PICK_ACCOUNT"; acct_key="$(claude_account_key "$account")"; fi
      doppler_read "$acct_key"; rc=$?
      got="$DOPPLER_GOT"
      if [ "$rc" -ne 0 ]; then
        note="account $account: $DOPPLER_WHY, so the plain key is used; "
      elif [ -z "$got" ]; then
        note="account $account: $acct_key in Doppler $where is empty, so the plain key is used; "
      elif [[ "$got" =~ [[:space:]] ]]; then
        note="account $account: $acct_key in Doppler $where is not a single word (a paste gone wrong?), so it is not used and the plain key is used; "
      else
        CLAUDE_TOKEN="$got"
        CLAUDE_TOKEN_KEY="$acct_key"
        CLAUDE_TOKEN_ACCOUNT="$account"
        TOKEN_LINE="this pass signs in to Claude with $acct_key (account $account) from Doppler $where${PICK_SENTENCE:+: $PICK_SENTENCE}"
        got=""
        DOPPLER_GOT=""
        return 0
      fi
      got=""
    fi
  fi
  doppler_read "$CLAUDE_TOKEN_KEY"; rc=$?
  got="$DOPPLER_GOT"
  if [ "$rc" -ne 0 ]; then
    TOKEN_LINE="$note$DOPPLER_WHY; $fallback"
  elif [ -z "$got" ]; then
    TOKEN_LINE="$note$CLAUDE_TOKEN_KEY in Doppler $where is empty; $fallback"
  elif [[ "$got" =~ [[:space:]] ]]; then
    # A token is one word. Anything else is a paste gone wrong; never logged.
    TOKEN_LINE="$note$CLAUDE_TOKEN_KEY in Doppler $where is not a single word (a paste gone wrong?), so it is not used; $fallback"
  else
    CLAUDE_TOKEN="$got"
    TOKEN_LINE="${note}this pass signs in to Claude with $CLAUDE_TOKEN_KEY from Doppler $where"
  fi
  got=""
  DOPPLER_GOT=""
}

# The pass's own Doppler access (SP-465). This machine's Doppler login reads
# every config of every project, the operator's own tracker sign-in among
# them, and a pass is a Claude session that ticket text reaches. So when the
# project config names `dopplerLaneTokenFile`, a file outside the repository
# holding a Doppler service token that reads the lanes' own `dopplerConfig`
# and nothing else (scripts/move_operator_token.sh makes it), the pass gets
# that token as DOPPLER_TOKEN, and every doppler command it runs (the door's
# `doppler run`) reaches that config only. It is read from the manifest of
# the project this runner works for, whose Doppler the door reads. The value
# is never printed or put on a command line; only the claude process, and
# what it starts, gets it. The file is read every pass, so it takes effect on
# the next pass after it is written; and so is the setting that names it
# (SP-654): each pass reads dopplerLaneTokenFile again after step 1's pull of
# main, so a merged manifest change needs no restart. The first read, at
# start-up, stops the runner if it fails; a later one that fails logs a line
# and keeps the path from the last good read, never dropping to the
# machine's own login on its own. A file named but missing or empty leaves the
# pass on the machine's own login, as before, said in a line starting
# LANE DOPPLER NOT SCOPED: a lane never stops for it. So does a project
# that names no file while Spirality's own manifest keeps the operator's
# sign-in in a config of its own (dopplerOperatorConfig): this machine's
# login can read that config, so such a pass is not scoped either. A project
# gets its file from scripts/scope_project_lanes.sh (SP-608, one run for every
# project) and a manifest line naming it; until both, its lanes say this
# line every pass (docs/ONBOARDING_A_PROJECT.md).
LANE_DOPPLER_FILE="$(node "$REPO/scripts/project_config.mjs" dopplerLaneTokenFile)" || { echo "[loop-runner] could not read dopplerLaneTokenFile from the project config" >&2; exit 1; }
HOME_OPERATOR_CONFIG="$(cd "$REPO" && SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" dopplerOperatorConfig 2>/dev/null)"
# Sets LANE_DOPPLER_TOKEN (empty when there is none) and LANE_DOPPLER_LINE
# (empty when the project names no file). Run in this shell, never in $( ).
read_lane_doppler_token() {
  LANE_DOPPLER_TOKEN=""
  LANE_DOPPLER_LINE=""
  local fresh=""
  if fresh="$(node "$REPO/scripts/project_config.mjs" dopplerLaneTokenFile 2>/dev/null)"; then
    LANE_DOPPLER_FILE="$fresh"
  else
    echo "[loop-runner] $(date "+%H:%M:%S") could not read dopplerLaneTokenFile from the project config this pass; keeping the last path read: ${LANE_DOPPLER_FILE:-(none)}" >> "$LOG"
  fi
  if [ -z "$LANE_DOPPLER_FILE" ]; then
    if [ -n "$HOME_OPERATOR_CONFIG" ]; then
      LANE_DOPPLER_LINE="LANE DOPPLER NOT SCOPED: this project's config names no dopplerLaneTokenFile, so this pass runs on this machine's own Doppler login, which can read the operator's sign-in in $TOKEN_PROJECT/$HOME_OPERATOR_CONFIG"
    fi
    return 0
  fi
  local got=""
  local unscoped="this pass runs on this machine's own Doppler login, which also reads the operator's config; run scripts/move_operator_token.sh to make it"
  if [ ! -f "$LANE_DOPPLER_FILE" ]; then
    LANE_DOPPLER_LINE="LANE DOPPLER NOT SCOPED: no file at $LANE_DOPPLER_FILE (dopplerLaneTokenFile); $unscoped"
    return 0
  fi
  if ! got="$(cat "$LANE_DOPPLER_FILE" 2>/dev/null)"; then
    LANE_DOPPLER_LINE="LANE DOPPLER NOT SCOPED: $LANE_DOPPLER_FILE (dopplerLaneTokenFile) could not be read; $unscoped"
    return 0
  fi
  got="${got%$'\n'}"
  if [ -z "$got" ]; then
    LANE_DOPPLER_LINE="LANE DOPPLER NOT SCOPED: $LANE_DOPPLER_FILE (dopplerLaneTokenFile) is empty; $unscoped"
  elif [[ "$got" =~ [[:space:]] ]]; then
    # A token is one word. Anything else is a file gone wrong; never logged.
    LANE_DOPPLER_LINE="LANE DOPPLER NOT SCOPED: $LANE_DOPPLER_FILE (dopplerLaneTokenFile) does not hold a single word, so it is not used; $unscoped"
  else
    LANE_DOPPLER_TOKEN="$got"
    LANE_DOPPLER_LINE="this pass reaches Doppler with the lanes' own service token from $LANE_DOPPLER_FILE, which reads the lanes' config only"
  fi
  got=""
}

# This loop's own tracker sign-in (docs/TRACKER_MVP.md, "Running it"): the
# NAME of its Doppler secret, e.g. loop-build -> TRACKER_TOKEN_LOOP_BUILD.
# The door reads the value inside its own `doppler run`, so the token never
# enters this session's environment or its log.
export TRACKER_TOKEN_NAME="TRACKER_TOKEN_$(printf '%s' "$SKILL" | tr 'a-z-' 'A-Z_')"

# Who holds a lock (SP-407), and how a stale one is taken over by exactly one
# taker (SP-456): current_boot, claim_lock, lock_holder_live and
# take_over_stale_lock, shared with the relay (scripts/run_relay.sh).
# shellcheck source=lib/lock_holder.sh
source "$REPO/scripts/lib/lock_holder.sh" || { echo "[loop-runner] could not load $REPO/scripts/lib/lock_holder.sh. Stopping." >&2; exit 1; }

# One runner per skill. A stale lock (its holder gone, from an earlier boot, or
# its pid now some other program) is announced and taken over, so a reboot
# never leaves the loop dead behind a lock nobody holds.
LANE_RUNNER_PATTERN="*loop_runner.sh $SKILL *"
if ! mkdir "$LOCK" 2>/dev/null; then
  if lock_holder_live "$LOCK" "$LANE_RUNNER_PATTERN"; then
    echo "[loop-runner] $SKILL is already running (pid $LOCK_HOLDER_PID, lock: $LOCK). Refusing to start a second."
    exit 1
  fi
  if ! take_over_stale_lock "$LOCK"; then
    echo "[loop-runner] another $SKILL runner is starting or taking over the lock ($LOCK; it looked stale: $LOCK_STALE_WHY). Refusing to start a second." | tee -a "$LOG"
    exit 1
  fi
  echo "[loop-runner] found a STALE lock ($LOCK_STALE_WHY) — cleared it and took over." | tee -a "$LOG"
fi
claim_lock "$LOCK"
# The pass reads this to know it is the runner's pass, not a hand-run session:
# only a claim made under the build runner writes the claim marker that lets
# the next pass hand back a ticket a dead pass left in Building (SP-101).
export LOOP_RUNNER_PID="$$"

# The project's own lane settings (SP-395): `lanePauseCommand` and `laneEnv`
# in its manifest, read by scripts/lib/laneSettings.mjs. A copy of this runner
# without that script runs on without either.
LANE_SETTINGS="$REPO/scripts/lib/laneSettings.mjs"
[ -f "$LANE_SETTINGS" ] || LANE_SETTINGS=""

# The usage-limit guard (SP-396), moved from StarCaster's runner, on only for
# a project whose manifest says `"usageLimitSleep": true`. On, a pass that
# exits non-zero is read by scripts/loop_runner_delay.mjs; one a Claude usage
# limit closed sleeps the lane until the limit says it resets, and records the
# limit in the project's stand-down file (scripts/loop_policy.mjs), which
# every lane of the project asks before each pass. Read before every pass, so
# a change takes effect at the next one. A config that cannot be read leaves
# the guard off: a guard is never a reason a lane stops. Off, the runner does
# exactly what it did before, and its log says nothing new. Both guard scripts
# answer on stdout and never fail; an answer the runner cannot use counts the
# pass as blocked and the lane sleeps its usual wake time. Run in this shell,
# never in $( ), so USAGE_LIMIT_SLEEP sticks.
USAGE_LIMIT_SLEEP=""
read_usage_limit_sleep() {
  local said was="$USAGE_LIMIT_SLEEP"
  said="$(node "$REPO/scripts/project_config.mjs" usageLimitSleep 2>/dev/null)"
  if [ "$said" = "true" ]; then USAGE_LIMIT_SLEEP=yes; else USAGE_LIMIT_SLEEP=""; fi
  if [ "$USAGE_LIMIT_SLEEP" != "$was" ]; then
    if [ -n "$USAGE_LIMIT_SLEEP" ]; then
      echo "[loop-runner] $(date "+%H:%M:%S") usageLimitSleep is on: a pass a usage limit closes sleeps /$SKILL until the limit resets, and the project's other lanes are told" >> "$LOG"
    else
      echo "[loop-runner] $(date "+%H:%M:%S") usageLimitSleep is now off (or the config could not say): /$SKILL sleeps its usual wake time after every pass" >> "$LOG"
    fi
  fi
}
# What the guard made of the last pass: ran, stood-down, blocked or
# timed-out, the seconds to sleep for a limit, and its sentence. The heartbeat
# after each pass (SP-397) hands these on.
PASS_KIND=ran
GUARD_SECONDS=0
GUARD_WHY=""

# The project's own heartbeat (SP-397): the manifest's `laneHeartbeatCommand`,
# for a project whose watchdog reads beats its own command records (as
# StarCaster's runner gives them: `npm run heartbeat -- --beat --role <skill>`).
# Run once every turn of the loop, the pass's or the reason it did not run, in
# the project's checkout with no shell, given the project's laneEnv and
# `--role <skill>`, and for anything but a pass that ran, one of
# `--stood-down`, `--blocked` or `--timed-out` and a sentence saying why, the
# flags StarCaster's runner passes. Read afresh at every beat, so a change
# takes effect at the next one. Under a short time limit, its output in the
# log; a beat that fails, runs past the limit or cannot be read is one log
# line and is lost, and never changes a pass's exit, the runner's or the next
# pass. No command named: nothing is run and nothing is logged.
# Spirality's own heartbeat (scripts/heartbeat.mjs) reads the lane logs and is
# not this. $1 is the flag (empty for a pass that ran), $2 its sentence.
HEARTBEAT_LIMIT="${LOOP_HEARTBEAT_LIMIT_SECONDS:-60}"
case "$HEARTBEAT_LIMIT" in ""|*[!0-9]*|0) HEARTBEAT_LIMIT=60 ;; esac
lane_heartbeat() {
  local list code arg what cmd=() kind=()
  [ -n "$LANE_SETTINGS" ] || return 0
  list="$(mktemp "${TMPDIR:-/tmp}/$LANE-heartbeat-command.XXXXXX")"
  node "$LANE_SETTINGS" heartbeat-command > "$list" 2>>"$LOG"
  code=$?
  if [ "$code" -ne 0 ]; then
    rm -f "$list"
    echo "[loop-runner] $(date "+%H:%M:%S") could not read the project's laneHeartbeatCommand from its config (exit $code; its errors are above) — no heartbeat for this turn of /$SKILL" >> "$LOG"
    return 0
  fi
  while IFS= read -r -d '' arg; do cmd+=("$arg"); done < "$list"
  rm -f "$list"
  [ "${#cmd[@]}" -eq 0 ] && return 0
  [ -n "${1:-}" ] && kind=("$1" "${2:-}")
  (cd "$PROJECT" && RUN_WITH_TIME_LIMIT_POLL=1 "$REPO/scripts/run_with_time_limit.sh" "$HEARTBEAT_LIMIT" -- \
    env ${LANE_ENV_PAIRS[@]+"${LANE_ENV_PAIRS[@]}"} "${cmd[@]}" --role "$SKILL" ${kind[@]+"${kind[@]}"}) >> "$LOG" 2>&1 < /dev/null
  code=$?
  [ "$code" -eq 0 ] && return 0
  case "$code" in
    124) what="ran past ${HEARTBEAT_LIMIT}s and was stopped" ;;
    126|127) what="could not be started (exit $code)" ;;
    *) what="exited $code" ;;
  esac
  echo "[loop-runner] $(date "+%H:%M:%S") the project's heartbeat command (${cmd[*]}) $what — this turn's beat${1:+ ($1)} is lost; /$SKILL carries on" >> "$LOG"
  return 0
}

# The sync lock every lane takes around pull + npm ci (the only lock the lanes
# share; each lane's own lock above is its alone). Wait up to 10 minutes
# for another lane; a stale lock is cleared, as above.
SYNC_LOCK="$LOG_DIR/$LANE-sync.lock"
take_sync_lock() {
  local waited=0
  until mkdir "$SYNC_LOCK" 2>/dev/null; do
    # Any lane's runner, the relay or a release fetch may hold it; anything else is stale.
    if ! lock_holder_live "$SYNC_LOCK" "${SYNC_LOCK_HOLDERS[@]}"; then
      if take_over_stale_lock "$SYNC_LOCK"; then
        echo "[loop-runner] $(date "+%H:%M:%S") cleared a STALE sync lock ($LOCK_STALE_WHY)" >> "$LOG"
        break
      fi
    fi
    [ "$waited" -ge 600 ] && return 1
    sleep 5; waited=$((waited + 5))
  done
  claim_lock "$SYNC_LOCK"
}

# packages_to_install
# Prints "no" when the checkout's package files name no package for `npm ci`
# to install (the lockfile has nothing past its root "" entry, or, with no
# lockfile, package.json has no dependencies of any kind), and "yes"
# otherwise. Files it cannot read or parse, or no node, print "yes" (or
# nothing), which the caller treats as "there are packages": when in doubt,
# install.
packages_to_install() {
  node -e '
    const fs = require("fs");
    const read = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return e.code === "ENOENT" ? null : undefined; } };
    const some = (o) => !!o && typeof o === "object" && Object.keys(o).length > 0;
    const lock = read("package-lock.json");
    if (lock === undefined) { console.log("yes"); process.exit(0); }
    if (lock) {
      const pkgs = Object.keys(lock.packages || {}).filter((k) => k !== "");
      console.log(pkgs.length > 0 || some(lock.dependencies) ? "yes" : "no");
      process.exit(0);
    }
    const pkg = read("package.json");
    if (pkg === undefined) { console.log("yes"); process.exit(0); }
    const deps = pkg ? ["dependencies", "devDependencies", "optionalDependencies"].some((k) => some(pkg[k])) : false;
    console.log(deps ? "yes" : "no");
  ' 2>/dev/null
}

# reinstall_packages_if_changed OLD
# The packages follow the lockfile, so a merged change to package.json or
# package-lock.json takes effect on the next pass. But `npm ci` throws away
# node_modules and reinstalls every package: minutes for a large project,
# all of it inside the sync lock, and the project's running server loses its
# packages meanwhile. So it runs only when the pull since OLD (where main was
# before this pass synced) changed one of those two files, when OLD cannot be
# read, or when the checkout has no node_modules at all, the same rule the
# relay follows (SP-463). A missing node_modules counts only when the package
# files name a package to install: a project with none (Spirality itself) gets
# no node_modules from `npm ci`, so the folder would be missing on every pass
# and every pass would reinstall. Run in the checkout, under the sync lock;
# every line it has goes to stdout, for the caller's log. A failed `npm ci`
# says so and the pass carries on.
reinstall_packages_if_changed() {
  local why=""
  if [ ! -d node_modules ] && [ "$(packages_to_install)" != "no" ]; then
    why="there is no node_modules in the checkout"
  elif [ -z "$1" ]; then
    why="where main was before the pull could not be read"
  elif ! git diff --quiet "$1" HEAD -- package.json package-lock.json 2>/dev/null; then
    why="the pull changed package.json or package-lock.json"
  fi
  [ -n "$why" ] || return 0
  echo "[loop-runner] $(date "+%H:%M:%S") reinstalling packages: $why"
  npm ci --silent 2>&1 || echo "[loop-runner] $(date "+%H:%M:%S") npm ci failed — running with the node_modules already present"
}

# The sleep between passes, in steps of WAKE_POLL seconds, so a wake file
# ends it early. It never cuts a pass short: it only runs between passes. A
# wake that arrived during the pass is still there, so the next pass starts at
# once, and any number of wakes sent during one pass start exactly one more
# (they are all the same file). The file is cleared as a pass starts, never
# here, so a wake that lands just as the timer runs out is not left over to
# start a second pass behind it.
# $1, when given, is how long to sleep in place of the wake time (the
# usage-limit guard's sleep, SP-396).
sleep_until_woken() {
  local slept=0 step total="${1:-$INTERVAL}"
  while [ "$slept" -lt "$total" ]; do
    if [ -e "$WAKE" ]; then
      echo "[loop-runner] $(date "+%H:%M:%S") woken early after ${slept}s of ${total}s (wake file $WAKE) — starting the next /$SKILL now" >> "$LOG"
      return 0
    fi
    step=$WAKE_POLL
    [ $((total - slept)) -lt "$step" ] && step=$((total - slept))
    sleep "$step"; slept=$((slept + step))
  done
}

# The usage-limit sleep (SP-396), $1 seconds, in steps of at most LIMIT_BEAT
# (SP-484). Before each step: a dated SKIP line, which the heartbeat reads as
# the lane alive (never as a pass), and, after the first, the project's
# stood-down beat, as the stand-down check does; so a lane held for days by a weekly limit is never
# called quiet. A wake file ends the whole sleep early, as before.
sleep_usage_limit() {
  local left="$1" step first=yes
  local until_s=$(( $(date +%s) + left ))
  while [ "$left" -gt 0 ]; do
    echo "===== $(date "+%Y-%m-%d %H:%M:%S") SKIP /$SKILL (usage limit, ${left}s left until it resets; Claude not started) =====" >> "$LOG"
    # The pass's own stood-down beat was just sent; later steps send their own.
    [ -z "$first" ] && lane_heartbeat --stood-down "a usage limit closed /$SKILL; the runner is sleeping ${left}s more until it resets"
    first=""
    step=$LIMIT_BEAT
    [ "$left" -lt "$step" ] && step=$left
    sleep_until_woken "$step"
    [ -e "$WAKE" ] && return 0
    left=$(( until_s - $(date +%s) ))
  done
}

# A pause, from either switch: its one line, the dated PAUSED line (SP-266:
# the runner is alive and holding off on purpose, and the heartbeat,
# lib/heartbeat.js, reads it as a beat, so a lane just unpaused is not called
# quiet on the last pass from before the pause; never START or END, so no
# reader counts it as a pass), the wake file cleared (a wake sent while paused
# is answered by this check, not kept: kept, it would end every sleep at once
# and ask again every few seconds), the project's stood-down beat (SP-397),
# and the normal sleep.
sleep_paused() {
  echo "[loop-runner] $(date "+%H:%M:%S") $1" >> "$LOG"
  echo "===== $(date "+%Y-%m-%d %H:%M:%S") PAUSED /$SKILL =====" >> "$LOG"
  lane_heartbeat --stood-down "$1"
  rm -f "$WAKE"
  echo "[loop-runner] $(date "+%H:%M:%S") sleeping ${INTERVAL}s before the next /$SKILL (a wake ends it early)" >> "$LOG"
  sleep_until_woken
}

# The project's lane environment (SP-395): the manifest's `laneEnv`, a few
# plain NAME=value settings (never a secret; lib/projectConfig.mjs refuses a
# name that reads like one, or one the runner, git, node or the shell owns).
# Read before every pass into LANE_ENV_PAIRS and handed, with `env`, to the
# pass and the project's pause command ONLY: never exported here, so a name
# like LOCK or LOG can never replace the runner's own (the exit trap removes
# $LOCK), and Spirality's own steps (the pull, npm ci, the Settings page's
# checks) never see a project's variables. A config that cannot be read
# returns 1 with LANE_ENV_WHY saying so: the lane is treated as paused (it
# fails safe), the same as a pause command that cannot be read. The names are
# logged when they first reach a pass or change, never their values. Run in
# this shell, never in $( ), so the array sticks.
LANE_ENV_PAIRS=()
LANE_ENV_LOGGED=""
load_lane_env() {
  LANE_ENV_WHY=""
  LANE_ENV_PAIRS=()
  local list code pair names=""
  [ -n "$LANE_SETTINGS" ] || return 0
  list="$(mktemp "${TMPDIR:-/tmp}/$LANE-lane-env.XXXXXX")"
  node "$LANE_SETTINGS" env > "$list" 2>>"$LOG"
  code=$?
  if [ "$code" -ne 0 ]; then
    rm -f "$list"
    LANE_ENV_WHY="could not read the project's laneEnv from its config (exit $code; its errors are above), so /$SKILL is treated as PAUSED and not starting (it fails safe)"
    return 1
  fi
  while IFS= read -r -d '' pair; do
    LANE_ENV_PAIRS+=("$pair")
    names="$names ${pair%%=*}"
  done < "$list"
  rm -f "$list"
  if [ "$names" != "$LANE_ENV_LOGGED" ]; then
    if [ -n "$names" ]; then
      echo "[loop-runner] $(date "+%H:%M:%S") the project's laneEnv is given to every pass and its pause command:$names" >> "$LOG"
    else
      echo "[loop-runner] $(date "+%H:%M:%S") the project's laneEnv is now empty" >> "$LOG"
    fi
    LANE_ENV_LOGGED="$names"
  fi
  return 0
}

# The project's own pause switch (SP-395): the manifest's `lanePauseCommand`,
# the program then each argument, run with no shell in the project's checkout
# under a time limit. Exit 0 means run. Any other exit, a command that cannot
# start, one that runs past the limit, or a config that cannot be read means
# paused (it fails safe, as a project's own runner does): returns 1 with
# PROJECT_PAUSE_WHY saying which. No command set: returns 0 at once, saying
# nothing. Run in this shell, never in $( ), so PROJECT_PAUSE_WHY sticks.
PAUSE_COMMAND_LIMIT="${LOOP_PAUSE_COMMAND_LIMIT_SECONDS:-120}"
case "$PAUSE_COMMAND_LIMIT" in ""|*[!0-9]*|0) PAUSE_COMMAND_LIMIT=120 ;; esac
project_pause_check() {
  PROJECT_PAUSE_WHY=""
  local list code arg out first cmd=()
  [ -n "$LANE_SETTINGS" ] || return 0
  list="$(mktemp "${TMPDIR:-/tmp}/$LANE-pause-command.XXXXXX")"
  node "$LANE_SETTINGS" pause-command > "$list" 2>>"$LOG"
  code=$?
  if [ "$code" -ne 0 ]; then
    rm -f "$list"
    PROJECT_PAUSE_WHY="could not read the project's lanePauseCommand from its config (exit $code; its errors are above), so /$SKILL is treated as PAUSED and not starting (it fails safe)"
    return 1
  fi
  while IFS= read -r -d '' arg; do cmd+=("$arg"); done < "$list"
  rm -f "$list"
  [ "${#cmd[@]}" -eq 0 ] && return 0
  # Polled every second, not the pass's 15, so a quick answer costs no wait.
  # The project's laneEnv goes to the command alone, through `env`.
  out="$(RUN_WITH_TIME_LIMIT_POLL=1 "$REPO/scripts/run_with_time_limit.sh" "$PAUSE_COMMAND_LIMIT" -- env ${LANE_ENV_PAIRS[@]+"${LANE_ENV_PAIRS[@]}"} "${cmd[@]}" 2>&1 < /dev/null)"
  code=$?
  [ "$code" -eq 0 ] && return 0
  first="$(printf '%s\n' "$out" | grep -m1 '[^[:space:]]')"
  case "$code" in
    124) PROJECT_PAUSE_WHY="the project's pause command (${cmd[*]}) ran past ${PAUSE_COMMAND_LIMIT}s and was stopped, so /$SKILL is treated as PAUSED and not starting (it fails safe)" ;;
    126|127) PROJECT_PAUSE_WHY="the project's pause command (${cmd[*]}) could not be started (exit $code${first:+: $first}), so /$SKILL is treated as PAUSED and not starting (it fails safe)" ;;
    *) PROJECT_PAUSE_WHY="the project's pause command (${cmd[*]}) exited $code, so /$SKILL is PAUSED and not starting${first:+ — it said: $first}" ;;
  esac
  return 1
}

# The wake time Dane set for this lane on the tracker's Settings page
# (SP-236), read before every sleep, so a change takes effect at the next
# sleep with no launchd reload. scripts/lib/wakeSetting.mjs prints the number,
# or one line saying why it could not; only a whole number of at least 60
# seconds is ever slept on. Anything else keeps the last good value (on the
# first pass, the one launchd passed in), and the log says so in one line:
# the lane never stops and never sleeps 0.
read_wake_time() {
  local said
  said="$(node "$RUN_DIR/scripts/lib/wakeSetting.mjs" "$SKILL" 2>/dev/null)"
  local code=$?
  case "$said" in
    ""|*[!0-9]*) ;;
    *) if [ "$code" -eq 0 ] && [ "$said" -ge 60 ]; then INTERVAL="$said"; return 0; fi ;;
  esac
  echo "[loop-runner] $(date "+%H:%M:%S") could not read /$SKILL's wake time from the tracker (${said:-no answer}) — keeping the last good value, ${INTERVAL}s" >> "$LOG"
}

# The model Dane chose for this lane on the tracker's Settings page (SP-239),
# read before every pass, so a change takes effect at the next pass with no
# launchd reload. scripts/lib/modelSetting.mjs prints `default` or one id from
# the Settings page's own list (scripts/lib/laneModels.mjs MODELS), or one
# line saying why it could not. A chosen model adds `--model <id>` to the
# claude line; `default`, or anything that could not be read or is not a
# plain model id, adds nothing, so the command is exactly what it was before
# the setting existed, and the log says why in one line. PASS_MODEL is what
# the START line names.
read_model() {
  PASS_MODEL=default
  PASS_MODEL_NOTE=""
  MODEL_ARGS=()
  local said code
  said="$(node "$RUN_DIR/scripts/lib/modelSetting.mjs" "$SKILL" 2>/dev/null)"
  code=$?
  if [ "$code" -eq 0 ]; then
    case "$said" in
      default) return 0 ;;
      by-ticket)
        # "By Ticket" (SP-493, the build lane only): the model comes from the
        # type of the ticket the pass will claim, read ahead of the claim by
        # scripts/lib/ticketModel.mjs ("<model> <ticket> <type>", or one line
        # saying why not, when the pass runs on Claude's default).
        local chosen
        chosen="$(node "$RUN_DIR/scripts/lib/ticketModel.mjs" 2>/dev/null)"
        code=$?
        if [ "$code" -eq 0 ]; then
          # Three fields, each checked again here (like the model id above):
          # the ticket id and the type go into the START line, so neither may
          # carry anything but plain characters.
          local cm cid ctype
          local cnote
          cnote="$(printf '%s\n' "$chosen" | sed -n 2p)"
          chosen="$(printf '%s\n' "$chosen" | sed -n 1p)"
          read -r cm cid ctype <<< "$chosen"
          if [ -n "$cnote" ]; then echo "[loop-runner] $(date "+%H:%M:%S") /$SKILL by ticket: $cnote" >> "$LOG"; fi
          case "$cm" in *[!a-z0-9.-]*|"") cm="" ;; esac
          case "$cid" in *[!A-Za-z0-9-]*|"") cm="" ;; esac
          case "$ctype" in *[!a-z,\ -]*|"") cm="" ;; esac
          case "$cm" in
            claude-?*)
              PASS_MODEL="$cm"; MODEL_ARGS=(--model "$cm")
              PASS_MODEL_NOTE=", by ticket $cid, $ctype"
              return 0 ;;
          esac
        fi
        echo "[loop-runner] $(date "+%H:%M:%S") could not choose /$SKILL's model by ticket (${chosen:-no answer}) — this pass runs on Claude's default" >> "$LOG"
        return 0 ;;
      *[!a-z0-9.-]*) ;;
      claude-?*) PASS_MODEL="$said"; MODEL_ARGS=(--model "$said"); return 0 ;;
    esac
  fi
  echo "[loop-runner] $(date "+%H:%M:%S") could not read /$SKILL's model from the tracker (${said:-no answer}) — this pass runs on Claude's default" >> "$LOG"
}

# A template with X's, the one form macOS and GNU mktemp both accept.
PASS_OUT="$(mktemp "${TMPDIR:-/tmp}/$LANE-pass.XXXXXX")"
PASS_TMP=""
PASS_TMP_RELEASE_OK=""
# The locks go first, so a slow or cut-short delete never leaves them behind;
# then the pass folder, unless the pass program is still running (a stop signal
# to the runner alone), when it stays for the next pass's clear-up (SP-810).
trap 'rm -rf "$LOCK" "$PASS_OUT" 2>/dev/null; [ "$(cat "$SYNC_LOCK/pid" 2>/dev/null)" = "$$" ] && rm -rf "$SYNC_LOCK"; [ -n "$PASS_TMP" ] && declare -F pass_tmp_exit_remove >/dev/null && pass_tmp_exit_remove "$PASS_TMP" >> "$LOG" 2>&1' EXIT

# One temporary folder per pass, deleted when it ends (SP-810).
# shellcheck source=lib/pass_tmp.sh
# A copy of this runner without the file runs on without a pass folder.
[ -f "$REPO/scripts/lib/pass_tmp.sh" ] && source "$REPO/scripts/lib/pass_tmp.sh"
# shellcheck source=lib/back_to_main.sh
source "$REPO/scripts/lib/back_to_main.sh"
# A pull that changes a file the tracker server loads restarts it, so it runs the new code (SP-150).
# shellcheck source=lib/tracker_restart.sh
source "$REPO/scripts/lib/tracker_restart.sh"
# An empty index.lock a crashed git left behind is cleared before the pull (SP-515).
# shellcheck source=lib/stale_git_lock.sh
source "$REPO/scripts/lib/stale_git_lock.sh"
# A pass that exits non-zero is said on the bus (SP-268). A copy of this
# runner without the file runs on without it.
# shellcheck source=lib/lane_failure.sh
[ -f "$REPO/scripts/lib/lane_failure.sh" ] && source "$REPO/scripts/lib/lane_failure.sh"
# The reminder that this lane's failure was already posted, cleared by its
# next good pass: lib/watchdogPosts.js failureStampFile names the same file.
WATCHDOG_DIR="$LOG_DIR/$LANE-watchdogs"
FAILURE_STAMP="$WATCHDOG_DIR/failed-$(printf '%s' "$SKILL" | tr -c 'A-Za-z0-9-' '-').stamp"
# Claude's warning that its sign-in ends soon is said on the bus a week ahead,
# at most once a day across this project's lanes (SP-388). A copy of this
# runner without the file runs on without it.
# shellcheck source=lib/signin_warning.sh
[ -f "$REPO/scripts/lib/signin_warning.sh" ] && source "$REPO/scripts/lib/signin_warning.sh"
SIGNIN_WARNING_STAMP="$WATCHDOG_DIR/claude-signin-warning.stamp"
# A pass that ran without the long-lived Claude sign-in is said on the bus, at
# most once a day across this project's lanes (token_fallback.sh). A copy of
# this runner without the file runs on without it.
# shellcheck source=lib/token_fallback.sh
[ -f "$REPO/scripts/lib/token_fallback.sh" ] && source "$REPO/scripts/lib/token_fallback.sh"
TOKEN_FALLBACK_STAMP="$WATCHDOG_DIR/claude-token-fallback.stamp"
# A lane waiting because no account has its model says so once on the bus
# (model_wait.sh, SP-762). A copy of this runner without the file runs on
# without it.
# shellcheck source=lib/model_wait.sh
[ -f "$REPO/scripts/lib/model_wait.sh" ] && source "$REPO/scripts/lib/model_wait.sh"
MODEL_WAIT_STAMP="$WATCHDOG_DIR/model-wait-$SKILL.stamp"
LIMIT_FAMILY_FILE="$WATCHDOG_DIR/model-limit-family-$SKILL"
# A project whose lanes reach Doppler unscoped is said on the bus once, and
# again when fixed (lane_doppler_scope.sh). A copy of this runner without the
# file runs on without it.
# shellcheck source=lib/lane_doppler_scope.sh
[ -f "$REPO/scripts/lib/lane_doppler_scope.sh" ] && source "$REPO/scripts/lib/lane_doppler_scope.sh"
LANE_DOPPLER_SCOPE_STAMP="$WATCHDOG_DIR/lane-doppler-unscoped.stamp"

while true; do
  # Where main was before this pass synced: noted BEFORE step 0, because that
  # step can fast-forward main itself, and a tracker change it brings in must
  # count too (SP-150).
  BEFORE="$(git rev-parse HEAD 2>/dev/null)"

  # 0. A checkout left on a branch that has merged and gone from origin (a new
  #    project's lanes run from its setup branch until it merges) goes
  #    back to main, under the sync lock, so the pull below can run. No
  #    dirty-tree check here: the helper decides, so untracked files alone do
  #    not keep it on the branch and a tracked change is named (SP-393).
  if [ "$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" != "main" ]; then
    if take_sync_lock; then
      MOVED="$(back_to_main_if_merged)"
      [ -n "$MOVED" ] && echo "[loop-runner] $(date "+%H:%M:%S") $MOVED" >> "$LOG"
      rm -rf "$SYNC_LOCK"
    fi
  fi

  # 1. A timid pull: only main, only a clean tree, only fast-forward. A refusal
  #    is logged but never blocks the pass. Every lane shares this checkout, so
  #    the pull and `npm ci` happen under one shared lock: two at once collide
  #    on .git/index.lock and rebuild node_modules under each other.
  if [ "$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" = "main" ] && [ -z "$(git status --porcelain)" ]; then
    if take_sync_lock; then
      LOCK_SAID="$(clear_stale_index_lock "$PWD")"
      [ -n "$LOCK_SAID" ] && echo "[loop-runner] $(date "+%H:%M:%S") $LOCK_SAID" >> "$LOG"
      git pull -q --ff-only origin main >> "$LOG" 2>&1 || echo "[loop-runner] $(date "+%H:%M:%S") pull of main refused (see above) — running on the checkout as it is" >> "$LOG"
      # Packages are reinstalled only when the pull changed package.json or
      # package-lock.json, or node_modules is missing (the function above).
      reinstall_packages_if_changed "$BEFORE" >> "$LOG"
      # After the reinstall, so a merge that adds a dependency restarts onto it.
      RESTARTED="$(restart_tracker_if_changed "$BEFORE" "$(git rev-parse HEAD 2>/dev/null)" "$PREFIX" "$TRACKER_PORT")"
      [ -n "$RESTARTED" ] && echo "[loop-runner] $(date "+%H:%M:%S") $RESTARTED" >> "$LOG"
      # And the project's own server, the same way: whichever runner pulls a
      # merge first is the one that sees it move, so both run the step (SP-442).
      RESTARTED="$(restart_server_if_changed "$BEFORE" "$(git rev-parse HEAD 2>/dev/null)" "$PREFIX" "$SERVER_JOB" "$SERVER_PORT" ${SERVER_WATCH[@]+"${SERVER_WATCH[@]}"})"
      [ -n "$RESTARTED" ] && echo "[loop-runner] $(date "+%H:%M:%S") $RESTARTED" >> "$LOG"
      rm -rf "$SYNC_LOCK"
    else
      echo "[loop-runner] $(date "+%H:%M:%S") another lane held the sync lock for 10 minutes — not pulling this pass" >> "$LOG"
    fi
  else
    echo "[loop-runner] $(date "+%H:%M:%S") main checkout is not on a clean main — not pulling. Every pass runs stale code until it is put back on main." >> "$LOG"
  fi

  # 1b. Leftover pass folders of this lane's dead passes are cleared every
  #     turn, before the pause and work checks, so an idle or paused lane
  #     does not keep them for hours (SP-810). Only when the Spirality this
  #     lane runs on has the change: Spirality's own lane always (its folder
  #     is the release), a project's lane once a pass has run on a release that
  #     has it (PASS_TMP_RELEASE_OK is set at step 4).
  if [ -n "$OWN" ] && [ -f "$REPO/scripts/lib/pass_tmp.sh" ]; then PASS_TMP_RELEASE_OK=yes; fi
  if [ -n "$PASS_TMP_RELEASE_OK" ] && declare -F pass_tmp_clear_stale >/dev/null; then
    pass_tmp_clear_stale "$LANE" "$SKILL" >> "$LOG" 2>&1
  fi

  # 2. Paused? First the project's own lane settings and switch (SP-395,
  #    load_lane_env and project_pause_check above; nothing at all when its
  #    manifest names neither), then the Settings
  #    page's (SP-237), the whole pipeline and this lane. Both are asked here,
  #    between passes, so a pause never stops a pass already running: it
  #    drains. Asked after the pull, so the check is the newest code. ANY
  #    non-zero exit counts as paused, a check that could not run included
  #    (it fails safe), and the line logged says which.
  if ! load_lane_env; then
    sleep_paused "$LANE_ENV_WHY"
    continue
  fi
  if ! project_pause_check; then
    sleep_paused "$PROJECT_PAUSE_WHY"
    continue
  fi
  PAUSE_LINE="$("$REPO/scripts/pause_check.sh" "$SKILL" 2>>"$LOG")"
  PAUSE_CODE=$?
  if [ "$PAUSE_CODE" -ne 0 ]; then
    [ -n "$PAUSE_LINE" ] || PAUSE_LINE="could not read the pipeline settings (the check exited $PAUSE_CODE and said nothing; its errors are above), so /$SKILL is treated as PAUSED and not starting (it fails safe)"
    sleep_paused "$PAUSE_LINE"
    continue
  fi
  # 2b. A usage limit another lane of this project recorded, or a quiet
  #     window (SP-396, only with usageLimitSleep on): `loop_policy.mjs check`
  #     answers `run 0`, or `stand-down|quiet <seconds> <sentence>`, the
  #     seconds capped at 15 minutes so a lifted stand-down is noticed. Held,
  #     the lane writes a dated SKIP line (the heartbeat and the Pipeline
  #     Status pod read it as the lane alive, never as a pass), clears the
  #     wake file (answered by this check, as a pause does) and sleeps; any
  #     other answer runs the pass, because the rule fails open.
  read_usage_limit_sleep
  if [ -n "$USAGE_LIMIT_SLEEP" ]; then
    # The account the switch names now, so a usage-limit pause set on another
    # account is lifted (SP-640). Read only while a pause is on file: an
    # unreadable switch passes no account and the pause holds as before.
    SWITCH_ACCOUNT=""
    if declare -F claude_account_key >/dev/null && [ -n "$DOPPLER_BIN" ] && [ -x "$DOPPLER_BIN" ] \
       && [ -n "$TOKEN_PROJECT" ] && [ -n "$TOKEN_CONFIG" ] && [ -e "$LOG_DIR/$LANE-standdown" ]; then
      if read_account_switch && claude_account_valid "$DOPPLER_GOT"; then SWITCH_ACCOUNT="$DOPPLER_GOT"; fi
      DOPPLER_GOT=""
    fi
    POLICY_SAID="$(node "$REPO/scripts/loop_policy.mjs" check --lane "$LANE/$SKILL" --dir "$LOG_DIR" --slug "$LANE" ${SWITCH_ACCOUNT:+--account "$SWITCH_ACCOUNT"} 2>>"$LOG" < /dev/null)"
    read -r POLICY_ACTION POLICY_SECONDS POLICY_LINE <<< "$POLICY_SAID"
    # Its sentence ends "— not starting a pass…"; the SKIP line says that already.
    POLICY_LINE="${POLICY_LINE%% — not starting a pass*}"
    case "$POLICY_SECONDS" in ""|*[!0-9]*) POLICY_SECONDS=0 ;; esac
    if { [ "$POLICY_ACTION" = "stand-down" ] || [ "$POLICY_ACTION" = "quiet" ]; } && [ "$POLICY_SECONDS" -gt 0 ]; then
      echo "===== $(date "+%Y-%m-%d %H:%M:%S") SKIP /$SKILL (${POLICY_LINE:-$POLICY_ACTION}; Claude not started) =====" >> "$LOG"
      lane_heartbeat --stood-down "${POLICY_LINE:-$POLICY_ACTION}"
      rm -f "$WAKE"
      echo "[loop-runner] $(date "+%H:%M:%S") sleeping ${POLICY_SECONDS}s before asking again whether /$SKILL may start (a wake ends it early)" >> "$LOG"
      sleep_until_woken "$POLICY_SECONDS"
      continue
    fi
  fi

  # This pass reads the queue afresh (the work check below, then the pass), so
  # every wake sent before now is answered by it. A wake sent from here on is
  # kept for the next one.
  rm -f "$WAKE"

  # 3. Anything to do? (SP-292) A pass with nothing to do used to start a
  #    Claude session only to say "nothing to do", and every one counted
  #    against the weekly limit, so a short wake time cost quota on every
  #    empty tick. scripts/work_check.sh asks the door the same first
  #    questions the skill asks, with no AI, and exits 3 only on a clean read
  #    that found nothing; any other exit (work, could not tell, the check
  #    could not run) starts the pass as before, so a ticket is never left
  #    waiting on the check. It is not asked on the first pass after this
  #    runner starts, nor when the last real pass is IDLE_PASS_EVERY seconds
  #    old or more: those passes run anyway, so a broken Claude sign-in still
  #    shows on the Pipeline Status pod within hours, and a new project's
  #    first pass is still there for `npm run onboard:lanes` to read. The
  #    skipped pass leaves a dated SKIP line (never START or END, so no
  #    reader counts it as a pass), which the pod dates its sleeping lines by.
  if [ "$LAST_REAL_PASS" -gt 0 ] && [ $(( $(date +%s) - LAST_REAL_PASS )) -lt "$IDLE_PASS_EVERY" ]; then
    WORK_LINE="$("$REPO/scripts/work_check.sh" "$SKILL" 2>>"$LOG")"
    WORK_CODE=$?
    if [ "$WORK_CODE" -eq 3 ]; then
      echo "===== $(date "+%Y-%m-%d %H:%M:%S") SKIP /$SKILL (${WORK_LINE:-no work}; Claude not started) =====" >> "$LOG"
      # A lane that honestly found nothing to do is alive and done: a plain beat.
      lane_heartbeat
      read_wake_time
      echo "[loop-runner] $(date "+%H:%M:%S") sleeping ${INTERVAL}s before the next /$SKILL (a wake ends it early)" >> "$LOG"
      sleep_until_woken
      continue
    fi
    echo "[loop-runner] $(date "+%H:%M:%S") work check: ${WORK_LINE:-the check exited $WORK_CODE and said nothing} — starting /$SKILL" >> "$LOG"
  fi
  # 4. Which Spirality this pass runs (SP-276), asked only once the pause
  #    and work checks above have said a pass is due, so a paused or idle
  #    project lane never fetches, checks out or tells the bus anything.
  #    Spirality's own: this folder, on the main just pulled. A project's:
  #    the release the tracker names for it, read now, at the start of the
  #    pass, so a move or a roll-back takes effect at this pass and never
  #    stops one running. A
  #    release that cannot be made ready falls back to the one this project
  #    ran last (said once on its bus); with none to fall back on, or none
  #    named, the pass does not run. Never a silent run on main.
  if [ -z "$OWN" ]; then
    RELEASE_SAID="$(node "$REPO/scripts/lib/releaseCheckout.mjs" prepare --root "$REPO" --project "$SLUG" --pid "$$" 2>>"$LOG")"
    RELEASE_CODE=$?
    RUN_DIR="$(printf '%s\n' "$RELEASE_SAID" | head -1)"
    while IFS= read -r line; do
      [ -n "$line" ] && echo "[loop-runner] $(date "+%H:%M:%S") release: $line" >> "$LOG"
    done < <(printf '%s\n' "$RELEASE_SAID" | tail -n +2)
    WHY_NOT=""
    if [ -z "$RUN_DIR" ] || [ ! -d "$RUN_DIR" ]; then
      WHY_NOT="no Spirality release to run on (the release check exited $RELEASE_CODE)"
    elif ! pass_args "$RUN_DIR"; then
      WHY_NOT="$PASS_ARGS_WHY"
    fi
    if [ -n "$WHY_NOT" ]; then
      RUN_DIR="$REPO"
      echo "===== $(date "+%Y-%m-%d %H:%M:%S") SKIP /$SKILL ($WHY_NOT; Claude not started) =====" >> "$LOG"
      lane_heartbeat --blocked "$WHY_NOT"
      read_wake_time
      echo "[loop-runner] $(date "+%H:%M:%S") sleeping ${INTERVAL}s before the next /$SKILL (a wake ends it early)" >> "$LOG"
      sleep_until_woken
      continue
    fi
  else
    pass_args "$REPO"
  fi

  # Does the Spirality this pass runs from carry the pass folder? A project's
  # release older than the change does not, and its pass runs as before.
  PASS_TMP_RELEASE_OK=""
  [ -f "$RUN_DIR/scripts/lib/pass_tmp.sh" ] && PASS_TMP_RELEASE_OK=yes
  PREV_REAL_PASS="$LAST_REAL_PASS"
  LAST_REAL_PASS="$(date +%s)"
  read_model
  # The model family this pass runs on (SP-762), read now like the model, so a
  # change on the Settings page or to Claude's default frees a held lane at
  # this check. Empty when it cannot be worked out: the lane is never held on
  # a guess.
  PASS_FAMILY=""
  if [ -f "$REPO/scripts/lib/modelFamily.mjs" ]; then
    PASS_FAMILY="$(node "$REPO/scripts/lib/modelFamily.mjs" "$PASS_MODEL" --cwd "$PWD" 2>/dev/null < /dev/null | head -1)"
    case "$PASS_FAMILY" in ""|*[!a-z]*) PASS_FAMILY="" ;; esac
    # A lane on Claude's default whose settings name no family: the family the
    # last limit named for this same model choice and default setting is used,
    # and forgotten when either changes. A lane that has met no limit runs.
    PASS_LIMIT_KEY=""
    if [ "$PASS_MODEL" = "default" ]; then
      PASS_LIMIT_KEY="$PASS_MODEL|$(node "$REPO/scripts/lib/modelFamily.mjs" default --setting --cwd "$PWD" 2>/dev/null < /dev/null | head -1)"
      if [ -z "$PASS_FAMILY" ] && [ -f "$LIMIT_FAMILY_FILE" ]; then
        if [ "$(sed -n 1p "$LIMIT_FAMILY_FILE" 2>/dev/null)" = "$PASS_LIMIT_KEY" ]; then
          PASS_FAMILY="$(sed -n 2p "$LIMIT_FAMILY_FILE" 2>/dev/null)"
          case "$PASS_FAMILY" in ""|*[!a-z]*) PASS_FAMILY="" ;; esac
        else
          rm -f "$LIMIT_FAMILY_FILE"
        fi
      fi
    fi
  fi
  read_claude_token
  # No account has this pass's model (SP-762): hold the lane, start nothing.
  if [ -n "${PICK_NO_MODEL_SECONDS:-}" ]; then
    CLAUDE_TOKEN=""
    LANE_DOPPLER_TOKEN=""
    LAST_REAL_PASS="$PREV_REAL_PASS"
    hold_for_model "$PICK_NO_MODEL_SECONDS" "$PICK_SENTENCE"
    continue
  fi
  read_lane_doppler_token
  # 5. The usage cutoff (SP-647, with usageLimitSleep on). One tiny Claude run
  #    on the account this pass is about to use reads its usage
  #    (scripts/lib/usageProbe.mjs); at or past the cutoff on the Settings
  #    page (95% by default) the account is out until that window resets,
  #    exactly as if a limit had closed a pass: the next turn signs in with
  #    another account that has quota, or every lane stands down. The token
  #    goes into the check's environment only, as it goes into the pass's.
  #    Anything the check cannot tell runs the pass as before. A run of
  #    "over" answers that never settles (a stand-down the policy check
  #    cannot read) sleeps the wake time, so it never becomes a run of checks.
  PROBE_LINE=""
  if [ -n "$USAGE_LIMIT_SLEEP" ]; then
    PROBE_SAID="$(
      if [ -n "$CLAUDE_TOKEN" ]; then export CLAUDE_CODE_OAUTH_TOKEN="$CLAUDE_TOKEN"; fi
      CLAUDE_TOKEN=""
      LANE_DOPPLER_TOKEN=""
      CLAUDE_BIN="$CLAUDE_BIN" node "$REPO/scripts/lib/usageProbe.mjs" 2>>"$LOG" < /dev/null
    )"
    read -r PROBE_KIND PROBE_SECONDS PROBE_LINE <<< "$PROBE_SAID"
    case "$PROBE_SECONDS" in ""|*[!0-9]*) PROBE_SECONDS=0 ;; esac
    if [ "$PROBE_KIND" = "over" ] && [ "$PROBE_SECONDS" -gt 0 ]; then
      CLAUDE_TOKEN=""
      LANE_DOPPLER_TOKEN=""
      LAST_REAL_PASS="$PREV_REAL_PASS"
      PROBE_OVER_STREAK=$(( ${PROBE_OVER_STREAK:-0} + 1 ))
      echo "===== $(date "+%Y-%m-%d %H:%M:%S") SKIP /$SKILL ($PROBE_LINE; Claude not started) =====" >> "$LOG"
      mark_account_out "$PROBE_SECONDS" "the account reached the usage cutoff before a /$SKILL pass"
      lane_heartbeat --stood-down "$PROBE_LINE"
      if [ "$PROBE_OVER_STREAK" -ge 4 ]; then
        read_wake_time
        echo "[loop-runner] $(date "+%H:%M:%S") the usage check has said over $PROBE_OVER_STREAK times in a row; sleeping ${INTERVAL}s before asking again (a wake ends it early)" >> "$LOG"
        sleep_until_woken
      fi
      # Rolled: the next turn signs in with the next account. Stood down: the
      # policy check at the top of the next turn sleeps until the reset.
      continue
    fi
    PROBE_OVER_STREAK=0
  fi
  # The pass's own Claude session id (SP-399), so what it spent can be read
  # from its transcript afterwards and put on the API Usage report. Lower
  # case, as Claude writes it; Node's when uuidgen is missing. With neither,
  # the pass runs as before and only its usage goes unrecorded.
  PASS_SESSION="$(uuidgen 2>/dev/null | tr 'A-Z' 'a-z')"
  case "$PASS_SESSION" in
    [0-9a-f]*-*-*-*-*) ;;
    *) PASS_SESSION="$(node -e 'console.log(require("crypto").randomUUID())' 2>/dev/null < /dev/null)" ;;
  esac
  case "$PASS_SESSION" in
    [0-9a-f]*-*-*-*-*) PASS_SESSION_ARGS=(--session-id "$PASS_SESSION") ;;
    *) PASS_SESSION=""; PASS_SESSION_ARGS=() ;;
  esac
  # This pass's own temporary folder (SP-810): first this lane's leftovers
  # from a pass that died, then a new one, handed to the pass as TMPDIR and
  # LOOP_PASS_TMP. A failure to make one is logged and the pass runs as before.
  PASS_TMP=""
  if [ -n "$PASS_TMP_RELEASE_OK" ] && declare -F pass_tmp_make >/dev/null; then
    pass_tmp_clear_stale "$LANE" "$SKILL" >> "$LOG" 2>&1
    pass_tmp_make "$LANE" "$SKILL" >> "$LOG" 2>&1 || PASS_TMP=""
  fi
  echo "" >> "$LOG"
  # The START line names the model, so the Settings page (tracker/pipeline.mjs)
  # and the time-in-status report can tell which pass ran on what.
  echo "===== $(date "+%Y-%m-%d %H:%M:%S") START /$SKILL (model: $PASS_MODEL$PASS_MODEL_NOTE) =====" >> "$LOG"
  echo "[loop-runner] $(date "+%H:%M:%S") $TOKEN_LINE" >> "$LOG"
  if [ -n "$PROBE_LINE" ]; then echo "[loop-runner] $(date "+%H:%M:%S") usage check: $PROBE_LINE" >> "$LOG"; fi
  if [ -n "$LANE_DOPPLER_LINE" ]; then echo "[loop-runner] $(date "+%H:%M:%S") $LANE_DOPPLER_LINE" >> "$LOG"; fi
  if [ -n "$PASS_SESSION" ]; then
    echo "[loop-runner] $(date "+%H:%M:%S") Claude session $PASS_SESSION" >> "$LOG"
  else
    echo "[loop-runner] $(date "+%H:%M:%S") no session id could be made (uuidgen and node both failed), so this pass's usage will not be recorded" >> "$LOG"
  fi
  # The pass's output goes to the log as it happens AND to its own file, so
  # the sign-in check below reads this pass only, not an older one.
  # The time limit writes what the pass was running into this file when it has
  # to stop it; the pass's own report never arrives in that case. Cleared
  # first, so a stop never reports the previous stop's snapshot.
  SNAPSHOT="$LOG_DIR/$LANE-$SKILL.timeout-snapshot"
  rm -f "$SNAPSHOT"
  # The token is exported inside this subshell only, so the pass gets it in
  # its environment and nothing else the runner starts ever does.
  (
    if [ -n "$CLAUDE_TOKEN" ]; then export CLAUDE_CODE_OAUTH_TOKEN="$CLAUDE_TOKEN"; fi
    CLAUDE_TOKEN=""
    if [ -n "$LANE_DOPPLER_TOKEN" ]; then export DOPPLER_TOKEN="$LANE_DOPPLER_TOKEN"; fi
    LANE_DOPPLER_TOKEN=""
    if [ -n "$PASS_TMP" ]; then
      export TMPDIR="$PASS_TMP" LOOP_PASS_TMP="$PASS_TMP"
      # This subshell outlives a runner killed outright (no exit trap), so
      # its number goes beside the folder now, not only in the trap.
      # (sh's parent is this subshell only when it runs here, not in $(...).)
      sh -c 'echo $PPID' > "$PASS_TMP/.sub" 2>/dev/null
      pass_tmp_record "$PASS_TMP/.pids" "$(cat "$PASS_TMP/.sub" 2>/dev/null)"
      rm -f "$PASS_TMP/.sub"
    fi
    RUN_WITH_TIME_LIMIT_SNAPSHOT="$SNAPSHOT" \
    "$RUN_DIR/scripts/run_with_time_limit.sh" "${LOOP_PASS_LIMIT_SECONDS:-7200}" -- \
      env ${LANE_ENV_PAIRS[@]+"${LANE_ENV_PAIRS[@]}"} "$CLAUDE_BIN" -p "$PROMPT" ${MODEL_ARGS[@]+"${MODEL_ARGS[@]}"} \
      ${PASS_SESSION_ARGS[@]+"${PASS_SESSION_ARGS[@]}"} ${SESSION_ARGS[@]+"${SESSION_ARGS[@]}"} \
      --allowedTools Bash Edit Write Read Glob Grep Task TodoWrite WebFetch
  ) 2>&1 | tee "$PASS_OUT" >> "$LOG"
  CODE=${PIPESTATUS[0]}
  # Which sign-in the pass ran on, for the line below; the value is dropped.
  USED_TOKEN=""
  [ -n "$CLAUDE_TOKEN" ] && USED_TOKEN=yes
  CLAUDE_TOKEN=""
  LANE_DOPPLER_TOKEN=""
  # `claude -p` exits 0 whenever it produced output, so the code is a fact
  # about the process, not a verdict on the pass. The pass's own report is.
  echo "===== $(date "+%Y-%m-%d %H:%M:%S") END /$SKILL (exit $CODE — not a verdict; the pass's report above is) =====" >> "$LOG"
  # The pass is over, however it ended: its temporary folder goes (SP-810).
  # One still in use stays, the line says which program, and the next pass of
  # this lane tries again. Never changes CODE or stops the runner.
  if [ -n "$PASS_TMP" ]; then
    pass_tmp_remove "$PASS_TMP" >> "$LOG" 2>&1 || true
    PASS_TMP=""
  fi
  # A pass the time limit stopped has no report, so the door is asked to say
  # what it was doing, on the ticket the pass held (lib/passTimeout.js), and
  # to hand that ticket to the operator on its second stop (SP-455). It never
  # fails the runner: a failed step is logged, and an older release's door
  # that has no `pass-timeout` answers "Unknown command", which is logged too.
  if [ "$CODE" -eq 124 ]; then
    # Spirality's door, from the Spirality folder this pass ran (a project's
    # checkout may have none, or an older copy); it acts for the exported project.
    (cd "$RUN_DIR" && npm run --silent clickup -- pass-timeout --pass "$SKILL" \
      --limit "${LOOP_PASS_LIMIT_SECONDS:-7200}" --snapshot "$SNAPSHOT") \
      >> "$LOG" 2>&1 || true
    echo "[loop-runner] the pass hit the ${LOOP_PASS_LIMIT_SECONDS:-7200}s time limit and was stopped; its ticket may still be in Building — the next pass or a person should hand it back." >> "$LOG"
  fi
  # What the pass spent, onto the project's API Usage report (SP-399): one
  # row per model, with the lane and the ticket the pass claimed or named,
  # read from the pass's own transcript (scripts/lib/usageRecord.mjs). From
  # the Spirality folder the pass ran, as pass-timeout is. It never changes
  # CODE, the runner's exit or the next pass: an older release's door
  # answers "Unknown command", which is logged, and the runner carries on.
  if [ -n "$PASS_SESSION" ]; then
    # --account only when this pass signed in with an account's own token.
    (cd "$RUN_DIR" && npm run --silent clickup -- usage-record --session "$PASS_SESSION" --action "/$SKILL" ${CLAUDE_TOKEN_ACCOUNT:+--account "$CLAUDE_TOKEN_ACCOUNT"}) \
      >> "$LOG" 2>&1 < /dev/null || true
  fi
  # What the pass was, by the usage-limit guard (SP-396, with usageLimitSleep
  # on): only a pass that exited non-zero is read, so a pass that merely
  # writes about limits never backs the lane off, and it reads this pass's own
  # output, never an older pass's. Run in the project's checkout, where the
  # claim marker naming a stopped pass's ticket is. A limit is recorded for
  # the project's other lanes. Never allowed to change CODE or stop the runner.
  PASS_KIND=ran
  GUARD_SECONDS=0
  GUARD_WHY=""
  LIMIT_CLOSED=0
  MODEL_LIMIT_ALONE=""
  MODEL_LIMIT_FAMILY=""
  if [ -n "$USAGE_LIMIT_SLEEP" ] && [ "$CODE" -ne 0 ]; then
    GUARD_SAID="$(node "$REPO/scripts/loop_runner_delay.mjs" "$PASS_OUT" --exit "$CODE" --skill "$SKILL" --limit "${LOOP_PASS_LIMIT_SECONDS:-7200}" --model-aware 2>>"$LOG" < /dev/null)"
    read -r PASS_KIND GUARD_SECONDS GUARD_WHY <<< "$GUARD_SAID"
    case "$PASS_KIND" in
      ran|stood-down|blocked|timed-out|model-limit) ;;
      *) echo "[loop-runner] $(date "+%H:%M:%S") the usage-limit guard gave no answer the runner can use (${GUARD_SAID:-nothing}) — counting this pass as blocked and sleeping the usual wake time" >> "$LOG"
         PASS_KIND=blocked; GUARD_SECONDS=0; GUARD_WHY="" ;;
    esac
    case "$GUARD_SECONDS" in ""|*[!0-9]*) GUARD_SECONDS=0 ;; esac
    # A limit that names ONE model (SP-762) is that model's, never the
    # account's, and never the project's stand-down. $GUARD_WHY is the family.
    if [ "$PASS_KIND" = "model-limit" ]; then
      MODEL_LIMIT_FAMILY="$GUARD_WHY"
      case "$MODEL_LIMIT_FAMILY" in ""|*[!a-z]*) MODEL_LIMIT_FAMILY="" ;; esac
      if [ -z "$MODEL_LIMIT_FAMILY" ] || [ "$GUARD_SECONDS" -le 0 ]; then
        PASS_KIND=blocked; GUARD_SECONDS=0; GUARD_WHY=""
      else
        LIMIT_CLOSED=1
        # Remember which family this default-model lane was closed on.
        if [ -n "${PASS_LIMIT_KEY:-}" ]; then
          mkdir -p "$WATCHDOG_DIR" 2>/dev/null
          printf '%s\n%s\n' "$PASS_LIMIT_KEY" "$MODEL_LIMIT_FAMILY" > "$LIMIT_FAMILY_FILE" 2>/dev/null
        fi
        mark_model_out "$GUARD_SECONDS" "$MODEL_LIMIT_FAMILY"
        case "$MODEL_OUT_KIND" in
          rolled) PASS_KIND=ran; GUARD_SECONDS=0 ;;
          names-failed) GUARD_SECONDS=900; GUARD_WHY="a $MODEL_LIMIT_FAMILY limit closed this pass and the Claude account names could not be read to mark it; asking again in 15 minutes" ;;
          record-failed) GUARD_SECONDS=900; GUARD_WHY="a $MODEL_LIMIT_FAMILY limit closed this pass and the Claude account record could not be used to mark account $CLAUDE_TOKEN_ACCOUNT; asking again in 15 minutes" ;;
          no-model) GUARD_SECONDS="$MODEL_OUT_SECONDS"; GUARD_WHY="$MODEL_OUT_SENTENCE" ;;
          # No account name to mark (the plain key or this machine's own
          # sign-in): this lane alone sleeps until the reset, no stand-down.
          *) PASS_KIND=stood-down; GUARD_WHY=""; MODEL_LIMIT_ALONE=yes ;;
        esac
      fi
    fi
    if [ "$PASS_KIND" = "stood-down" ] && [ "$GUARD_SECONDS" -gt 0 ] && [ -z "$MODEL_LIMIT_ALONE" ]; then
      LIMIT_CLOSED=1
      mark_account_out "$GUARD_SECONDS" "a usage limit closed a /$SKILL pass"
      if [ "$ACCOUNT_OUT_KIND" = "rolled" ]; then PASS_KIND=ran; GUARD_SECONDS=0; else GUARD_SECONDS="$ACCOUNT_OUT_SECONDS"; fi
    fi
  fi
  # A pass that exited non-zero: one ALARM on the bus naming the lane and its
  # exit, at most once every 6 hours; a good pass clears that reminder
  # (SP-268). Under its own short time limit, and never allowed to change
  # CODE, the runner's exit or the next pass. A pass the guard read as closed
  # by a usage limit is a pause, not a failure: the Pipeline Offline strip on
  # the page says it, so no alarm is posted (the sixth argument).
  if declare -F report_lane_pass >/dev/null; then
    report_lane_pass "$RUN_DIR" "$FAILURE_STAMP" "$SKILL" "$CODE" "$LOG" "$LIMIT_CLOSED" >> "$LOG" 2>&1 || true
  fi
  # The sign-in this pass used ends within a week: one ALARM a day (SP-388).
  # Never allowed to change CODE, the runner's exit or the next pass.
  if declare -F report_signin_warning >/dev/null; then
    report_signin_warning "$RUN_DIR" "$SIGNIN_WARNING_STAMP" "$PASS_OUT" >> "$LOG" 2>&1 || true
  fi
  # The pass ran on this machine's own sign-in: one ALARM a day, with why.
  # Never allowed to change CODE, the runner's exit or the next pass.
  if declare -F report_token_fallback >/dev/null; then
    report_token_fallback "$RUN_DIR" "$TOKEN_FALLBACK_STAMP" "$SKILL" "$USED_TOKEN" "$TOKEN_LINE" >> "$LOG" 2>&1 || true
  fi
  # The lanes reach Doppler unscoped: one ALARM per project, and one line when
  # fixed. Never allowed to change CODE, the runner's exit or the next pass.
  if declare -F report_lane_doppler_scope >/dev/null; then
    report_lane_doppler_scope "$RUN_DIR" "$LANE_DOPPLER_SCOPE_STAMP" "$SKILL" "$LANE_DOPPLER_LINE" "$SLUG" >> "$LOG" 2>&1 || true
  fi
  # Only Claude's own sign-in errors, and only in this pass's last lines: a
  # pass that merely mentions "not logged in" (gh, supabase) is not one.
  if tail -20 "$PASS_OUT" | grep -qiE "OAuth session expired|Failed to authenticate|Invalid API key|Please run /login"; then
    # The fix depends on which sign-in failed (SP-385): a lost or ended
    # long-lived token is replaced, and the next pass reads the new one with no
    # restart; this machine's own sign-in is renewed in a browser.
    if [ -n "$USED_TOKEN" ]; then
      echo "[loop-runner] $(date "+%H:%M:%S") THIS PASS COULD NOT SIGN IN TO CLAUDE with $CLAUDE_TOKEN_KEY from Doppler $TOKEN_PROJECT/$TOKEN_CONFIG. Nothing will change until the account holder makes a new token on this machine (claude setup-token) and stores it (bash $REPO/scripts/claude_token_to_doppler.sh); the next pass reads it, or restart this job now: launchctl kickstart -k gui/$(id -u)/$PREFIX.$SKILL" >> "$LOG"
    else
      echo "[loop-runner] $(date "+%H:%M:%S") THIS PASS COULD NOT SIGN IN TO CLAUDE. Nothing will change until a person signs in on this machine. Best: make a long-lived token for unattended jobs (claude setup-token) and store it (bash $REPO/scripts/claude_token_to_doppler.sh), which the next pass reads; or sign in again (claude login) and restart this job: launchctl kickstart -k gui/$(id -u)/$PREFIX.$SKILL" >> "$LOG"
    fi
  fi

  # A project's pass is over: its release checkout is no longer in use by
  # this runner, and any checkout nothing needs any more is removed (SP-276).
  # It never changes the pass's code or stops the runner.
  if [ -z "$OWN" ]; then
    while IFS= read -r line; do
      [ -n "$line" ] && echo "[loop-runner] $(date "+%H:%M:%S") release: $line" >> "$LOG"
    done < <(node "$REPO/scripts/lib/releaseCheckout.mjs" finish --root "$REPO" --pid "$$" 2>>"$LOG")
  fi

  # The project's beat for this pass (SP-397), with the kind the usage-limit
  # guard read. With the guard off it reads nothing, so a pass that exited
  # non-zero is still told apart here by its exit alone: 124 is the time
  # limit, anything else blocked. Only the beat sees that; the sleep below
  # goes on PASS_KIND as before.
  # A pass that is not held by a model limit ends the wait the bus was told of
  # (SP-762), so the next wait is said again; a retry that meets the same limit
  # is the same wait.
  if [ "$PASS_KIND" != "model-limit" ] && [ -z "$MODEL_LIMIT_ALONE" ] && [ -z "$MODEL_LIMIT_FAMILY" ]; then clear_model_wait "$MODEL_WAIT_STAMP"; fi
  BEAT_KIND="$PASS_KIND"
  if [ "$CODE" -ne 0 ] && [ "$BEAT_KIND" = "ran" ] && [ -z "$USAGE_LIMIT_SLEEP" ]; then
    if [ "$CODE" -eq 124 ]; then BEAT_KIND=timed-out; else BEAT_KIND=blocked; fi
  fi
  case "$BEAT_KIND" in
    stood-down)
      if [ "$GUARD_SECONDS" -gt 0 ]; then
        lane_heartbeat --stood-down "a usage limit closed this pass; the runner is sleeping ${GUARD_SECONDS}s until it resets"
      else
        lane_heartbeat --stood-down "${GUARD_WHY:-the pass stood down (exit $CODE); see $LOG}"
      fi ;;
    model-limit) lane_heartbeat --stood-down "${GUARD_WHY:-no Claude account has the model this lane runs on}" ;;
    blocked) lane_heartbeat --blocked "${GUARD_WHY:-the pass exited $CODE; see $LOG for its report}" ;;
    timed-out) lane_heartbeat --timed-out "${GUARD_WHY:-the pass ran the full ${LOOP_PASS_LIMIT_SECONDS:-7200}s time limit and was stopped; see $LOG}" ;;
    *) lane_heartbeat ;;
  esac

  read_wake_time
  # A usage limit outranks the wake time (SP-396): the lane sleeps until the
  # limit says it resets. A wake sent during the pass is cleared, since the
  # closed window cannot answer it; one sent during the sleep ends it, and the
  # stand-down check above then decides.
  if [ "$PASS_KIND" = "stood-down" ] && [ "$GUARD_SECONDS" -gt 0 ]; then
    rm -f "$WAKE"
    if [ -n "$MODEL_LIMIT_ALONE" ] && declare -F report_model_wait >/dev/null; then
      report_model_wait "$RUN_DIR" "$MODEL_WAIT_STAMP" "$SKILL" "$MODEL_LIMIT_FAMILY" "a $MODEL_LIMIT_FAMILY limit closed this lane's sign-in, which has no account name to mark, so this lane alone sleeps about $(( (GUARD_SECONDS + 59) / 60 )) minutes until it resets" "This sleep does not read the Settings page: picking another model there changes nothing until the limit resets, or until a wake is sent to this lane." >> "$LOG" 2>&1 || true
    fi
    echo "[loop-runner] $(date "+%H:%M:%S") usage limit — sleeping ${GUARD_SECONDS}s before the next /$SKILL, until the limit resets (in place of the ${INTERVAL}s wake time; a wake ends it early)" >> "$LOG"
    sleep_usage_limit "$GUARD_SECONDS"
    continue
  fi
  # No account has the model this pass ran on (SP-762): the lane holds at once
  # rather than after its wake time, naming the model and when it resumes.
  if [ "$PASS_KIND" = "model-limit" ] && [ "$GUARD_SECONDS" -gt 0 ]; then
    PASS_FAMILY="$MODEL_LIMIT_FAMILY"
    hold_for_model "$GUARD_SECONDS" "$GUARD_WHY"
    continue
  fi
  echo "[loop-runner] $(date "+%H:%M:%S") sleeping ${INTERVAL}s before the next /$SKILL (a wake ends it early)" >> "$LOG"
  sleep_until_woken
done
