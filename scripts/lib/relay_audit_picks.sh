#!/bin/bash
# relay_audit_picks.sh — the relay's step that files the audit findings Dane
# picks (SP-855), sourced by scripts/run_relay.sh and by its test
# (scripts/lib/relayAuditPicks.test.mjs).
#
#   run_relay_audit_picks <repo> <limit-seconds> [--dry-run]
#
# Runs `node <repo>/scripts/audit_picks.mjs` from <repo> under its own time
# limit, on every relay pass: a report ticket `npm run audit` filed, back in
# `Queued` because he answered its findings card, gets one `Requested` ticket
# per finding he picked, a `Turned down:` line for the rest, and a Close card.
# With no answered report the script prints one line and does nothing. A dry
# run passes --dry-run too: it prints what it would do and writes nothing.
#
# A folder with no scripts/audit_picks.mjs (a project on an older release) is
# skipped with one line, no alarm.
#
# It NEVER fails the relay: whatever the step does, this returns 0. A failed
# step prints FAILED lines (the script also says so on the report ticket, and
# the next pass tries again) and raises the existing failed-job alarm
# (scripts/report_job_failure.mjs, at most once every 6 hours); a good pass
# clears that reminder so the next failure is said at once; a dry run raises
# no alarm and clears nothing.
run_relay_audit_picks() {
  local repo="$1" limit="$2" dry="${3:-}" status log
  local args=()
  # A project on an older named release has no such script yet (SP-855): say so, no alarm.
  if [ ! -f "$repo/scripts/audit_picks.mjs" ]; then
    echo "[relay] audit-picks: this release has no audit-picks step yet; skipped until the project moves to a release that has it."
    return 0
  fi
  [ "$dry" = "--dry-run" ] && args+=(--dry-run)
  log="$(mktemp "${TMPDIR:-/tmp}/audit-picks.XXXXXX")" || log=""
  if [ -n "$log" ]; then
    (cd "$repo" && "$repo/scripts/run_with_time_limit.sh" "$limit" -- node "$repo/scripts/audit_picks.mjs" ${args[@]+"${args[@]}"}) 2>&1 | tee "$log"
    status=${PIPESTATUS[0]}
  else
    (cd "$repo" && "$repo/scripts/run_with_time_limit.sh" "$limit" -- node "$repo/scripts/audit_picks.mjs" ${args[@]+"${args[@]}"})
    status=$?
  fi
  if [ "$status" -ne 0 ]; then
    echo "[relay] audit-picks FAILED (exit $status; its lines above say why). The relay pass carries on and its verdict is unchanged; the next pass tries again."
    if [ -z "$dry" ] && [ -f "$repo/scripts/report_job_failure.mjs" ]; then
      node "$repo/scripts/report_job_failure.mjs" --job audit-picks --status "$status" ${log:+--log "$log"} || \
        echo "[relay] the audit-picks failure report did NOT reach the bus (its line above says why)."
    fi
  elif [ -z "$dry" ] && [ -f "$repo/scripts/report_job_failure.mjs" ]; then
    # A good pass clears the 6-hour reminder, so a new failure soon after a fixed one is said at once.
    node "$repo/scripts/report_job_failure.mjs" --job audit-picks --clear || \
      echo "[relay] the audit-picks failure reminder could not be cleared (its line above says why)."
  fi
  [ -n "$log" ] && rm -f "$log"
  return 0
}
