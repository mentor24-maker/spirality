#!/bin/bash
# token_fallback.sh — the lane runner's alarm that a pass could not use the
# long-lived Claude sign-in, sourced by scripts/loop_runner.sh and by its test
# (scripts/loopRunner.test.mjs).
#
#   report_token_fallback <repo> <stamp-file> <lane> <used-token> <token-line>
#
# After every pass. A pass with <used-token> empty ran on this machine's own
# Claude sign-in, which sits in the Keychain: locked after a restart until
# someone signs in at the screen, and every lane relying on it then stops. That
# was only a line in each lane's log. This posts one ALARM to the project's bus
# (`npm run clickup -- bus-post`, from <repo>, under a short time limit) naming
# the lane, the runner's own line saying why (<token-line>) and the fix.
# <stamp-file> holds the day of the last alarm that landed, so a project says it
# at most once a day; a post that did not land leaves no stamp, so the next pass
# tries again. A pass that signed in with the token clears the stamp.
#
# TOKEN_FALLBACK_TODAY (YYYY-MM-DD) stands in for today's date, for the test.
#
# It NEVER changes the runner's exit, the pass's code or the next pass: it
# always returns 0, and a post that did not land is one line saying so.
report_token_fallback() {
  local repo="$1" stamp="$2" lane="$3" used="$4" why="$5" today body status
  if [ -n "$used" ]; then
    rm -f "$stamp" 2>/dev/null
    return 0
  fi
  today="${TOKEN_FALLBACK_TODAY:-$(date +%Y-%m-%d)}"
  if [ "$(cat "$stamp" 2>/dev/null)" = "$today" ]; then return 0; fi
  body="$(mktemp "${TMPDIR:-/tmp}/token-fallback.XXXXXX")" || return 0
  printf '%s\n' "ALARM: the /$lane lane on $(hostname -s 2>/dev/null || echo this machine) ran a pass without the long-lived Claude sign-in. After a restart with nobody signed in at its screen, such a lane stops. Why: $why. Fix: if the token is missing or wrong, on that machine run claude setup-token, then bash scripts/claude_token_to_doppler.sh in Spirality's folder; if Doppler could not be read, fix the error named above." > "$body"
  (cd "$repo" && RUN_WITH_TIME_LIMIT_POLL=1 RUN_WITH_TIME_LIMIT_GRACE=5 \
    "$repo/scripts/run_with_time_limit.sh" "${TOKEN_FALLBACK_LIMIT_SECONDS:-90}" -- \
    npm run --silent clickup -- bus-post --body-file "$body")
  status=$?
  rm -f "$body"
  if [ "$status" -ne 0 ]; then
    echo "[loop-runner] $(date "+%H:%M:%S") the alarm that /$lane ran without the long-lived Claude sign-in did NOT reach the bus (exit $status; its line above says why). The runner carries on."
    return 0
  fi
  mkdir -p "$(dirname "$stamp")" 2>/dev/null
  printf '%s\n' "$today" > "$stamp" 2>/dev/null
  return 0
}
