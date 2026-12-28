#!/bin/bash
# relay_temp_leftovers.sh — the relay's daily sweep of the temporary folder (SP-664),
# sourced by scripts/run_relay.sh and by its test (scripts/lib/relayTempLeftovers.test.mjs).
#
#   run_relay_temp_leftovers <spirality-folder> <limit-seconds> <stamp-file> <log-file> <agents-dir> [project-checkout] [--dry-run]
#
# Tests and a few scripts leave folders in the Mini's per-user temporary
# folder (266,841 entries on 2026-12-21). This runs
# `node scripts/temp_leftovers.mjs` from <spirality-folder>, which removes only
# the loops' own leftovers (lib/tempLeftovers.js decides: a listed name start
# and the random ending, over a day old, not in use). It names the start lists
# of the projects whose relay plists sit in <agents-dir>, and of
# [project-checkout] when given, from each project's own manifest.
#
# Once a day, not on every wake: <stamp-file> holds when the last run was
# STARTED (seconds since 1970; a run that dies or runs past its limit is not
# run again until tomorrow, by design: its count line says so and the next
# day's run carries on). A wake less than 24 hours after it does nothing and
# prints nothing. A missing, unreadable or future stamp is due. A stamp that
# could not be written says so, and the next wake runs again.
#
# What it prints in the relay log is one line, `[relay] temp leftovers:` and the
# command's count line (removed, kept, failed, space recovered), or for a run
# that printed none, the exit code. The per-start lines and every FAILED line go
# to <log-file>, overwritten on every run, so the relay log stays short.
#
# It NEVER fails the relay: whatever the sweep does, this returns 0, so the
# relay pass carries on to its END line with its own verdict unchanged.
#
# The same function also runs the /private/tmp sweep (SP-809) through
# run_relay_tmp_ticket_leftovers, which sets RELAY_TEMP_LEFTOVERS_EXTRA to
# `--ticket-names` and RELAY_TEMP_LEFTOVERS_LABEL to `temp leftovers (/private/tmp)`,
# so that sweep has its own stamp, its own log file and its own count line.
#
# A dry run passes --dry-run, runs whatever the stamp says, and writes neither
# the stamp nor <log-file>.

RELAY_TEMP_LEFTOVERS_EVERY=86400

# Is a run due? 0 yes, 1 not yet.
relay_temp_leftovers_due() {
  local stamp_file="$1" now="${2:-$(date +%s)}" last
  # A run asked for now by the heartbeat when the disk is low (SP-811): <stamp-file>.force.
  [ -e "$stamp_file.force" ] && return 0
  last="$(cat "$stamp_file" 2>/dev/null || true)"
  case "$last" in ""|*[!0-9]*) return 0 ;; esac
  [ "$now" -lt "$last" ] && return 0
  [ $((now - last)) -ge "$RELAY_TEMP_LEFTOVERS_EVERY" ] && return 0
  return 1
}

run_relay_temp_leftovers() {
  local repo="$1" limit="$2" stamp_file="$3" log_file="$4" agents="$5" project="" dry="" flag out status count t
  local label="${RELAY_TEMP_LEFTOVERS_LABEL:-temp leftovers}"
  shift 5
  for flag in "$@"; do
    case "$flag" in --dry-run) dry="--dry-run" ;; *) project="$flag" ;; esac
  done
  if [ -z "$dry" ] && ! relay_temp_leftovers_due "$stamp_file"; then
    return 0
  fi
  out="$log_file"
  if [ -n "$dry" ]; then
    out="$(mktemp "${TMPDIR:-/tmp}/relay-temp-leftovers.XXXXXX")" || out="/dev/null"
  fi
  # The sweep stops itself a little before the outer limit, so it can say so.
  local args=(--limit-seconds "$limit" --agents "$agents" --repo "$repo")
  [ -n "${RELAY_TEMP_LEFTOVERS_EXTRA:-}" ] && args+=("$RELAY_TEMP_LEFTOVERS_EXTRA")
  [ -n "$project" ] && args+=(--project "$project")
  [ -n "$dry" ] && args+=(--dry-run)
  # Stamp first: a run the relay kills (it is time-limited) is not retried at every wake.
  if [ -z "$dry" ]; then
    rm -f "$stamp_file.force"
    t="$(date +%s)"
    { printf '%s\n' "$t" > "$stamp_file"; } 2>/dev/null
    if [ "$(cat "$stamp_file" 2>/dev/null)" != "$t" ]; then
      echo "[relay] $label: the time of this run could NOT be written to $stamp_file, so the next wake runs the sweep again."
    fi
  fi
  (cd "$repo" && "$repo/scripts/run_with_time_limit.sh" $((limit + 120)) -- node "$repo/scripts/temp_leftovers.mjs" "${args[@]}") > "$out" 2>&1
  status=$?
  count="$(grep -E '^[0-9]+ (removed|would be removed), [0-9]+ kept, [0-9]+ failed(, [0-9.]+ (KB|MB|GB) (recovered|would be recovered))?$' "$out" 2>/dev/null | tail -1)"
  local where="the per-start lines and each FAILED line are in $log_file"
  [ -n "$dry" ] && where="a dry run: nothing removed, nothing written"
  if [ -n "$count" ]; then
    case "$status" in
      0) echo "[relay] $label: $count ($where)" ;;
      124) echo "[relay] $label: $count (stopped at its time limit; the rest carries on tomorrow; $where)" ;;
      *) echo "[relay] $label: $count (exit $status: something failed or a manifest list was unusable, see PROBLEM and FAILED lines; $where)" ;;
    esac
  else
    echo "[relay] $label: the sweep FAILED (exit $status: it printed no count line; $where). The relay pass carries on and its verdict is unchanged."
    [ -n "$dry" ] && while IFS= read -r said_line; do [ -n "$said_line" ] && echo "[relay] $label said: $said_line"; done < "$out"
  fi
  if [ -n "$dry" ] && [ "$out" != "/dev/null" ]; then rm -f "$out"; fi
  return 0
}

# The /private/tmp sweep by ticket name (SP-809). Same arguments as run_relay_temp_leftovers.
run_relay_tmp_ticket_leftovers() {
  RELAY_TEMP_LEFTOVERS_EXTRA="--ticket-names" RELAY_TEMP_LEFTOVERS_LABEL="temp leftovers (/private/tmp)" run_relay_temp_leftovers "$@"
}
