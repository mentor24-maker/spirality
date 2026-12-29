#!/bin/bash
# relay_audit_sweep.sh — the relay's check for an audit run a restart cut off
# (SP-862), sourced by scripts/run_relay.sh and by its test
# (scripts/lib/auditRun.test.mjs).
#
#   run_relay_audit_sweep <spirality-folder> <limit-seconds> [--dry-run]
#
# `npm run audit` (scripts/audit.mjs) takes one lock while an audit runs. When
# the Mini restarts mid-run the run cannot say so itself, so each relay pass of
# Spirality runs `node scripts/lib/auditRun.mjs sweep`: a lock whose process is
# gone is marked failed on its report ticket (first line, a card to Dane, the
# failed-job alarm) and freed. With no lock, or a live holder, it prints
# nothing. Time-limited, and it NEVER fails the relay: whatever it does, this
# returns 0 so the pass carries on to its own verdict.
#
# A dry run does nothing and says so only when a lock is held.
run_relay_audit_sweep() {
  local repo="$1" limit="$2" out status
  [ "${3:-}" = "--dry-run" ] && return 0
  [ -f "$repo/scripts/lib/auditRun.mjs" ] || return 0
  out="$(cd "$repo" && "$repo/scripts/run_with_time_limit.sh" "$limit" -- node "$repo/scripts/lib/auditRun.mjs" sweep 2>&1 < /dev/null)"
  status=$?
  if [ -n "$out" ]; then
    while IFS= read -r line; do [ -n "$line" ] && echo "[relay] audit sweep: $line"; done <<< "$out"
  fi
  [ "$status" -ne 0 ] && echo "[relay] audit sweep: ended with exit $status (a run cut off may still be unmarked; the next pass tries again)"
  return 0
}
