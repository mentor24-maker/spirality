#!/bin/bash
# relay_dependabot_tickets.sh — the relay's weekly Dependabot step (SP-844),
# sourced by scripts/run_relay.sh and by its test
# (scripts/lib/relayDependabotTickets.test.mjs).
#
#   run_relay_dependabot_tickets <repo> <limit-seconds> [--dry-run]
#
# Runs `node <repo>/scripts/dependabot_tickets.mjs` from <repo> under its own
# time limit: once a week (the first pass after noon Mountain time on a
# Monday, or the next pass after a missed one) a ticket is filed in `In
# review` for each open Dependabot pull request of the project, and tickets
# whose pull request is gone are ended. A dry run passes --dry-run too: it
# prints what it would do and writes nothing.
#
# A folder with no scripts/dependabot_tickets.mjs (a project on an older release) is skipped with one
# line, no alarm.
#
# It NEVER fails the relay: whatever the check does, this returns 0. A failed
# check prints FAILED lines, is NOT marked done (the next pass tries again) and
# raises the existing failed-job alarm (scripts/report_job_failure.mjs, at most
# once every 6 hours); a dry run raises no alarm.
run_relay_dependabot_tickets() {
  local repo="$1" limit="$2" dry="${3:-}" status log
  local args=()
  # A project on an older named release has no such script yet (SP-844): say so once, no alarm.
  if [ ! -f "$repo/scripts/dependabot_tickets.mjs" ]; then
    echo "[relay] dependabot-tickets: this release has no Dependabot step yet; skipped until the project moves to a release that has it."
    return 0
  fi
  [ "$dry" = "--dry-run" ] && args+=(--dry-run)
  log="$(mktemp "${TMPDIR:-/tmp}/dependabot-tickets.XXXXXX")" || log=""
  if [ -n "$log" ]; then
    (cd "$repo" && "$repo/scripts/run_with_time_limit.sh" "$limit" -- node "$repo/scripts/dependabot_tickets.mjs" ${args[@]+"${args[@]}"}) 2>&1 | tee "$log"
    status=${PIPESTATUS[0]}
  else
    (cd "$repo" && "$repo/scripts/run_with_time_limit.sh" "$limit" -- node "$repo/scripts/dependabot_tickets.mjs" ${args[@]+"${args[@]}"})
    status=$?
  fi
  if [ "$status" -ne 0 ]; then
    echo "[relay] dependabot-tickets FAILED (exit $status; its lines above say why). The relay pass carries on and its verdict is unchanged; the next pass tries again."
    if [ -z "$dry" ] && [ -f "$repo/scripts/report_job_failure.mjs" ]; then
      node "$repo/scripts/report_job_failure.mjs" --job dependabot-tickets --status "$status" ${log:+--log "$log"} || \
        echo "[relay] the dependabot-tickets failure report did NOT reach the bus (its line above says why)."
    fi
  fi
  [ -n "$log" ] && rm -f "$log"
  return 0
}
