#!/bin/bash
# lane_signin.sh — how a Claude pass signs in: the Doppler read, the account
# switch and pick, the account and model marked out, and read_claude_token.
# Sourced by scripts/loop_runner.sh (the lanes) and meant for any other job that
# starts a Claude pass on the Mini and must sign in the same way, so the sign-in
# is written once (SP-850). Moved out of the runner unchanged; the runner's own
# tests read this file for the text they run.
#
# It reads these from the shell that sources it, and sets nothing at load:
#   REPO LANE LOG LOG_DIR SKILL DOPPLER_BIN TOKEN_PROJECT TOKEN_CONFIG
#   CLAUDE_TOKEN_KEY, and (for the pick and the model mark) USAGE_LIMIT_SLEEP
#   PASS_FAMILY. scripts/lib/claude_account.sh must be sourced first.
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
  PICK_KIND=""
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
  PICK_KIND="$kind"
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
  local every_out=""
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
        every_out=yes
        case "$out_seconds" in ""|*[!0-9]*) ;; *) ACCOUNT_OUT_SECONDS="$out_seconds" ;; esac
        echo "[loop-runner] $(date "+%H:%M:%S") $out_rest" >> "$LOG" ;;
    esac
  fi
  if [ -n "$write_stand_down" ]; then
    node "$REPO/scripts/loop_policy.mjs" stand-down --lane "$LANE/$SKILL" --dir "$LOG_DIR" --slug "$LANE" \
      --seconds "$ACCOUNT_OUT_SECONDS" --reason "$reason" ${stand_account:+--account "$stand_account"} ${every_out:+--all-out} >> "$LOG" 2>&1 < /dev/null || true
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
# The paid API key (SP-891). Only the lanes' own runner may use it
# (LANE_MAY_USE_PAID_API=yes, set in scripts/loop_runner.sh); an audit, the
# tracker's suggestions and every other job never do, so they never ask.
# paid_api_gate returns 0 when THIS pass may sign in with the key, and then
# PAID_KEY holds it (never printed, never in a command line). Otherwise it
# returns 1 with PAID_LINE (one plain sentence, empty when the key is simply not
# switched on, so a lane without the switch logs nothing new). The key is
# used only when: CLAUDE_PAID_API is `on`; no paid failure pause or unrecorded
# paid pass is on file; `paid-api-spend` answers `open` (anything else, a
# failure or a missing command means no); and the key is one stored word.
# Record one paid pass's spend (SP-891). 0 = recorded, or the pass spent nothing
# (usage-record says "spent no tokens", exit 2). Every other outcome, exit 2
# for "no transcript" included, is NOT recorded. PAID_RECORD_OUT holds what the
# command printed (never a key; not logged).
paid_record_session() {
  local rc
  PAID_RECORD_OUT="$(cd "${RUN_DIR:-$REPO}" && npm run --silent clickup -- usage-record --session "$1" --action "/$2" --account "$CLAUDE_PAID_API_ACCOUNT" 2>&1 < /dev/null)"
  rc=$?
  [ "$rc" -eq 0 ] && return 0
  if [ "$rc" -eq 2 ]; then case "$PAID_RECORD_OUT" in *"spent no tokens"*) return 0 ;; esac; fi
  return 1
}
# Is a pending note's pass still running? $1 its runner's pid, $2 when that
# runner started. The pid alone is not enough: after a restart it can belong to
# another program (lock_holder.sh, SP-407), and that pass's spend would never be
# counted. This runner asks between its own passes, so its own note is over.
paid_note_in_flight() {
  [ "$1" -gt 0 ] && [ "$1" != "$$" ] && [ -n "$2" ] && kill -0 "$1" 2>/dev/null || return 1
  declare -F process_started >/dev/null && [ "$2" = "$(process_started "$1")" ]
}
paid_api_gate() {
  PAID_KEY=""
  PAID_LINE=""
  [ "${LANE_MAY_USE_PAID_API:-}" = yes ] || return 1
  # An older checkout may not carry the names (claude_account.sh): no key then.
  [ -n "${CLAUDE_PAID_API_SWITCH_KEY:-}" ] && [ -n "${CLAUDE_PAID_API_KEY_NAME:-}" ] || return 1
  [ -n "${LOG_DIR:-}" ] && [ -n "${LANE:-}" ] || return 1
  local rc where="$TOKEN_PROJECT/$TOKEN_CONFIG" until_epoch now_epoch sess answer word
  doppler_read "$CLAUDE_PAID_API_SWITCH_KEY"; rc=$?
  if [ "$rc" -ne 0 ] || [ "$DOPPLER_GOT" != "on" ]; then DOPPLER_GOT=""; return 1; fi
  DOPPLER_GOT=""
  now_epoch="$(date +%s)"
  if [ -f "$LOG_DIR/$LANE-paid-pause" ]; then
    until_epoch="$(sed -n 1p "$LOG_DIR/$LANE-paid-pause" 2>/dev/null)"
    case "$until_epoch" in ""|*[!0-9]*) until_epoch=0 ;; esac
    if [ "$until_epoch" -gt "$now_epoch" ]; then
      PAID_LINE="the paid API key is not used: $(sed -n 2p "$LOG_DIR/$LANE-paid-pause" 2>/dev/null)"
      return 1
    fi
    rm -f "$LOG_DIR/$LANE-paid-pause"
  fi
  # Every paid pass leaves a pending note BEFORE it starts (paid-norecord.<session>:
  # its skill, the runner's pid, 0 once the pass is over and unrecorded, and
  # when that runner started). A note whose runner is still alive is a pass in
  # flight: neither retried (its transcript is half written) nor a reason to
  # wait. Any other note is spend not on the API Usage report, and the paid
  # passes wait until it is.
  local f skill npid nstarted
  for f in "$LOG_DIR/$LANE"-paid-norecord.*; do
    [ -e "$f" ] || continue
    sess="${f##*/$LANE-paid-norecord.}"
    skill="$(sed -n 1p "$f" 2>/dev/null)"; npid="$(sed -n 2p "$f" 2>/dev/null)"; nstarted="$(sed -n 3p "$f" 2>/dev/null)"
    case "$npid" in ""|*[!0-9]*) npid=0 ;; esac
    if paid_note_in_flight "$npid" "$nstarted"; then continue; fi
    case "$skill" in ""|*[!A-Za-z0-9_-]*) skill=unknown ;; esac
    if paid_record_session "$sess" "$skill"; then rm -f "$f"; continue; fi
    # A session with no transcript at all never will have one; after a day it is dropped.
    case "$PAID_RECORD_OUT" in *"no transcript"*) if [ -n "$(find "$f" -mmin +1440 2>/dev/null)" ]; then rm -f "$f"; continue; fi ;; esac
    PAID_LINE="the paid API key is not used: a paid pass's spend (session $sess) could not be recorded on the API Usage report, and the paid passes wait until a recording works"
    return 1
  done
  answer="$(cd "${RUN_DIR:-$REPO}" && npm run --silent clickup -- paid-api-spend 2>/dev/null < /dev/null | tail -1)"
  read -r word _ <<< "$answer"
  if [ "$word" != "open" ]; then
    PAID_LINE="the paid API key is switched on but not used: ${answer:-the spend check gave no answer (the command may be missing)}; the lanes stay paused until a plan account resets or the daily limit has room"
    return 1
  fi
  doppler_read "$CLAUDE_PAID_API_KEY_NAME"; rc=$?
  if [ "$rc" -ne 0 ]; then
    PAID_LINE="the paid API key is switched on but not used: $DOPPLER_WHY"
    DOPPLER_GOT=""
    return 1
  fi
  if [ -z "$DOPPLER_GOT" ] || [[ "$DOPPLER_GOT" =~ [[:space:]] ]]; then
    PAID_LINE="the paid API key is switched on but not used: $CLAUDE_PAID_API_KEY_NAME in Doppler $where is empty or not a single word"
    DOPPLER_GOT=""
    return 1
  fi
  PAID_KEY="$DOPPLER_GOT"
  DOPPLER_GOT=""
  return 0
}
# The sign-in, and the paid key's last rule (SP-891). A lane let past the
# stand-down only because the key could be used (PAID_STANDDOWN_LIFTED) starts
# on the key, or on a plan account the pick found with quota, and on nothing
# else: not the account that is out because the names could not be listed, not
# the plain key or this machine's own sign-in because the switch could not be
# read. A lane held for its model (PICK_NO_MODEL_SECONDS) is the caller's to hold.
read_claude_token() {
  choose_claude_token
  [ -n "${PAID_STANDDOWN_LIFTED:-}" ] && [ -z "$PAID_MODE" ] && [ -z "$PAID_REFUSED" ] && [ -z "$PICK_NO_MODEL_SECONDS" ] || return 0
  [ "$PICK_KIND" = "use" ] && [ -n "$CLAUDE_TOKEN_ACCOUNT" ] && return 0
  PAID_REFUSED=yes
  CLAUDE_TOKEN=""
  CLAUDE_TOKEN_ACCOUNT=""
  TOKEN_LINE="this lane was let past the every-account-out pause only for the paid API key, and no plan account is known to have quota (without this rule: $TOKEN_LINE); no pass starts"
}
choose_claude_token() {
  CLAUDE_TOKEN=""
  PAID_MODE=""
  PAID_REFUSED=""
  PICK_KIND=""
  PAID_KEY=""
  PAID_LINE=""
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
      # Every plan account is out (SP-891): the paid key, only if the gate says so.
      if [ "$PICK_KIND" = "all-out" ]; then
        if paid_api_gate; then
          CLAUDE_TOKEN_KEY="$CLAUDE_PAID_API_KEY_NAME"
          CLAUDE_TOKEN_ACCOUNT="$CLAUDE_PAID_API_ACCOUNT"
          PAID_MODE=yes
          TOKEN_LINE="this pass signs in to Claude with the paid API key $CLAUDE_PAID_API_KEY_NAME (account $CLAUDE_PAID_API_ACCOUNT) from Doppler $where: ${PICK_SENTENCE:-every plan account is out}, and the daily spend limit has room"
          return 0
        elif [ -n "${PAID_STANDDOWN_LIFTED:-}" ]; then
          # The stand-down was passed only because the key could be used, and
          # the key now cannot: never fall to the plan account that is out.
          PAID_REFUSED=yes
          TOKEN_LINE="every plan account is out and the paid API key can no longer be used${PAID_LINE:+ ($PAID_LINE)}; no pass starts"
          return 0
        fi
      fi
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
        TOKEN_LINE="this pass signs in to Claude with $acct_key (account $account) from Doppler $where${PICK_SENTENCE:+: $PICK_SENTENCE}${PAID_LINE:+; $PAID_LINE}"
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
