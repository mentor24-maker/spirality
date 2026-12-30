#!/bin/bash
# relay_audit_cards.sh — the relay's monthly audit card step (SP-851),
# sourced by scripts/run_relay.sh and by its test
# (scripts/lib/relayAuditCards.test.mjs).
#
#   run_relay_audit_cards <repo> <limit-seconds> [--dry-run]
#
# Runs `node <repo>/scripts/audit_cards.mjs` from <repo> under its own time
# limit: once a month (the first pass after noon Mountain time on the project's
# day) a card is filed in the project's queue asking Dane whether to audit it,
# and a card he has answered starts the audit or closes. A dry run passes
# --dry-run too: it prints what it would do and writes nothing.
#
# A folder with no scripts/audit_cards.mjs (a project on an older release) is skipped with one
# line, no alarm.
#
# It NEVER fails the relay: whatever the check does, this returns 0. A failed
# check prints FAILED lines, is NOT marked done (the next pass tries again) and
# raises the existing failed-job alarm (scripts/report_job_failure.mjs, at most
# once every 6 hours); a good pass clears that reminder so the next failure is said
# at once; a dry run raises no alarm and clears nothing.
run_relay_audit_cards() {
  local repo="$1" limit="$2" dry="${3:-}" status log
  local args=()
  # A project on an older named release has no such script yet (SP-851): say so once, no alarm.
  if [ ! -f "$repo/scripts/audit_cards.mjs" ]; then
    echo "[relay] audit-cards: this release has no monthly audit card step yet; skipped until the project moves to a release that has it."
    return 0
  fi
  [ "$dry" = "--dry-run" ] && args+=(--dry-run)
  log="$(mktemp "${TMPDIR:-/tmp}/audit-cards.XXXXXX")" || log=""
  if [ -n "$log" ]; then
    (cd "$repo" && "$repo/scripts/run_with_time_limit.sh" "$limit" -- node "$repo/scripts/audit_cards.mjs" ${args[@]+"${args[@]}"}) 2>&1 | tee "$log"
    status=${PIPESTATUS[0]}
  else
    (cd "$repo" && "$repo/scripts/run_with_time_limit.sh" "$limit" -- node "$repo/scripts/audit_cards.mjs" ${args[@]+"${args[@]}"})
    status=$?
  fi
  if [ "$status" -ne 0 ]; then
    echo "[relay] audit-cards FAILED (exit $status; its lines above say why). The relay pass carries on and its verdict is unchanged; the next pass tries again."
    if [ -z "$dry" ] && [ -f "$repo/scripts/report_job_failure.mjs" ]; then
      node "$repo/scripts/report_job_failure.mjs" --job audit-cards --status "$status" ${log:+--log "$log"} || \
        echo "[relay] the audit-cards failure report did NOT reach the bus (its line above says why)."
    fi
  elif [ -z "$dry" ] && [ -f "$repo/scripts/report_job_failure.mjs" ]; then
    # A good pass clears the 6-hour reminder, so a new failure soon after a fixed one is said at once.
    node "$repo/scripts/report_job_failure.mjs" --job audit-cards --clear || \
      echo "[relay] the audit-cards failure reminder could not be cleared (its line above says why)."
  fi
  [ -n "$log" ] && rm -f "$log"
  return 0
}
