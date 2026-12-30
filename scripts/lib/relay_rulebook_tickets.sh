#!/bin/bash
# relay_rulebook_tickets.sh — the relay's hourly rulebook step (SP-870),
# sourced by scripts/run_relay.sh and by its test
# (scripts/lib/relayRulebookTickets.test.mjs).
#
#   run_relay_rulebook_tickets <repo> <limit-seconds> [--dry-run]
#
# Runs `node <repo>/scripts/rulebook_tickets.mjs` from <repo> under its own
# time limit: at most once an hour, a project whose copy of the shared UX
# rulebook is behind gets one catch-up ticket in its own queue. A dry run passes
# --dry-run too: it prints what it would do and writes nothing.
#
# A folder with no scripts/rulebook_tickets.mjs (a project on an older release) is skipped with one
# line, no alarm.
#
# It NEVER fails the relay: whatever the check does, this returns 0. A failed
# check prints FAILED lines, is NOT marked done (the next pass tries again) and
# raises the existing failed-job alarm (scripts/report_job_failure.mjs, at most
# once every 6 hours); a dry run raises no alarm.
run_relay_rulebook_tickets() {
  local repo="$1" limit="$2" dry="${3:-}" status log
  local args=()
  # A project on an older named release has no such script yet (SP-870): say so once, no alarm.
  if [ ! -f "$repo/scripts/rulebook_tickets.mjs" ]; then
    echo "[relay] rulebook-tickets: this release has no rulebook step yet; skipped until the project moves to a release that has it."
    return 0
  fi
  [ "$dry" = "--dry-run" ] && args+=(--dry-run)
  log="$(mktemp "${TMPDIR:-/tmp}/rulebook-tickets.XXXXXX")" || log=""
  if [ -n "$log" ]; then
    (cd "$repo" && "$repo/scripts/run_with_time_limit.sh" "$limit" -- node "$repo/scripts/rulebook_tickets.mjs" ${args[@]+"${args[@]}"}) 2>&1 | tee "$log"
    status=${PIPESTATUS[0]}
  else
    (cd "$repo" && "$repo/scripts/run_with_time_limit.sh" "$limit" -- node "$repo/scripts/rulebook_tickets.mjs" ${args[@]+"${args[@]}"})
    status=$?
  fi
  if [ "$status" -ne 0 ]; then
    echo "[relay] rulebook-tickets FAILED (exit $status; its lines above say why). The relay pass carries on and its verdict is unchanged; the next pass tries again."
    if [ -z "$dry" ] && [ -f "$repo/scripts/report_job_failure.mjs" ]; then
      node "$repo/scripts/report_job_failure.mjs" --job rulebook-tickets --status "$status" ${log:+--log "$log"} || \
        echo "[relay] the rulebook-tickets failure report did NOT reach the bus (its line above says why)."
    fi
  elif [ -z "$dry" ] && [ -f "$repo/scripts/report_job_failure.mjs" ]; then
    # A good pass clears the 6-hour reminder, so a new failure soon after a fixed one is said at once.
    node "$repo/scripts/report_job_failure.mjs" --job rulebook-tickets --clear || \
      echo "[relay] the rulebook-tickets failure reminder could not be cleared (its line above says why)."
  fi
  [ -n "$log" ] && rm -f "$log"
  return 0
}
