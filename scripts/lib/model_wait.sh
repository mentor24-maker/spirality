#!/bin/bash
# model_wait.sh — the one line a lane says when it starts waiting because no
# Claude account has its model (SP-762), sourced by scripts/loop_runner.sh and
# by its test.
#
#   report_model_wait <repo> <stamp-file> <lane> <model-family> <sentence> [<closing words>]
#   clear_model_wait <stamp-file>
#
# Once per wait, never once per check: <stamp-file> holds the family the lane
# last said it was waiting on, so a second check on the same wait posts
# nothing, and a post that did not land leaves no stamp, so the next check
# tries again. clear_model_wait removes it when the lane runs a pass again, so
# the next wait is said again. The line goes to the project's bus
# (`npm run clickup -- bus-post`, from <repo>, under a short time limit). It is
# a plain line, never an ALARM: limits stopped being texted in #661.
#
# It NEVER changes the runner's exit, the pass's code or the next pass: it
# always returns 0, and a post that did not land is one line saying so.
report_model_wait() {
  local repo="$1" stamp="$2" lane="$3" family="$4" sentence="$5" tail="${6:-}" body status
  [ -n "$tail" ] || tail="It tries again at least every 15 minutes and starts the moment an account has the model back. To start it sooner, pick another model for it under Model per Lane on the Settings page."
  if [ "$(cat "$stamp" 2>/dev/null)" = "$family" ]; then return 0; fi
  body="$(mktemp "${TMPDIR:-/tmp}/model-wait.XXXXXX")" || return 0
  printf '%s\n' "The /$lane lane is waiting: $sentence. $tail" > "$body"
  (cd "$repo" && RUN_WITH_TIME_LIMIT_POLL=1 RUN_WITH_TIME_LIMIT_GRACE=5 \
    "$repo/scripts/run_with_time_limit.sh" "${MODEL_WAIT_LIMIT_SECONDS:-90}" -- \
    npm run --silent clickup -- bus-post --body-file "$body")
  status=$?
  rm -f "$body"
  if [ "$status" -ne 0 ]; then
    echo "[loop-runner] $(date "+%H:%M:%S") the line that /$lane is waiting for $family did NOT reach the bus (exit $status; its line above says why). The runner carries on."
    return 0
  fi
  mkdir -p "$(dirname "$stamp")" 2>/dev/null
  printf '%s\n' "$family" > "$stamp" 2>/dev/null
  return 0
}
clear_model_wait() {
  rm -f "$1" 2>/dev/null
  return 0
}
