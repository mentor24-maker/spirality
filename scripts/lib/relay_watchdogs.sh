#!/bin/bash
# relay_watchdogs.sh — the relay's ticket watchdogs (SP-267), sourced by
# scripts/run_relay.sh and by its test (scripts/lib/relayWatchdogs.test.mjs).
#
#   run_relay_watchdogs <repo> <limit-seconds> [--dry-run] [--no-bus]
#   relay_bus_state <repo>          prints yes, no or unknown (SP-386)
#   run_relay_plist_drift <repo> <limit-seconds> <stamp-file> [--dry-run]
#                                   once a day: does each launchd job run the command the installer writes now? (SP-499)
#
# Runs, each under its own time limit, one after the other:
#   node <repo>/scripts/stale_ready.mjs --check    a ticket stuck in Ready to launch
#   node <repo>/scripts/stale_answer.mjs --check   an answer in Needs your input nothing acted on
#   node <repo>/scripts/reconcile.mjs --check      an open ticket whose pull request GitHub merged or closed (SP-354)
#   node <repo>/scripts/quiet_ticket.mjs --check   a ticket in Building, In review or Rework gone quiet (SP-631)
# Each reads the tickets through the door and says what it finds on the bus,
# once per ticket per reason every 6 hours. A dry run passes --dry-run too:
# each reads and prints what it would post, and writes nothing.
#
# A project with no bus of its own (no busProject in its project config) has
# its alarms go to the tracker home project's bus (SP-514), so all four run
# for it as for a project with a bus. Only a project with nowhere at all to
# post would exit 2 on each, as four FAILED lines on every pass (SP-386):
# with --no-bus none of them runs, and the relay says once per pass that they
# were skipped, as a failure (relay_no_bus_line).
#
# Then, for a project whose config sets trackerPublicUrl (SP-490), and with a
# bus or without (it posts only when it has to, and a project with no bus
# gets the log line alone):
#   node <repo>/scripts/funnel_watchdog.mjs        the public address dead while the tracker answers: reconnect Tailscale
# run under its own limit, RELAY_FUNNEL_LIMIT_SECONDS (default 300: it pauses,
# reconnects and waits for the address). A project with no trackerPublicUrl
# prints nothing for it.
#
# It NEVER fails the relay: whatever the watchdogs do, this returns 0. A
# failure is one line naming the watchdog and its exit code, so the relay
# pass carries on to its END line with its own verdict unchanged.
run_relay_watchdogs() {
  local repo="$1" limit="$2" dry="" nobus="" flag name file status
  shift 2
  for flag in "$@"; do
    case "$flag" in
      --dry-run) dry=yes ;;
      --no-bus) nobus=yes ;;
    esac
  done
  run_relay_funnel_watchdog "$repo" ${dry:+--dry-run}
  [ -n "$nobus" ] && return 0
  local args=(--check)
  [ -n "$dry" ] && args+=(--dry-run)
  for name in stale-ready stale-answer reconcile quiet-ticket; do
    file="$repo/scripts/${name//-/_}.mjs"
    # A project's own copy of the runners (the setup wizard's, until its
    # lanes run from Spirality's folder) may not carry the watchdog yet: one
    # line, no failure.
    if [ ! -f "$file" ]; then
      echo "$name: not in this checkout (no scripts/${name//-/_}.mjs), so nothing is watched"
      continue
    fi
    "$repo/scripts/run_with_time_limit.sh" "$limit" -- node "$file" "${args[@]}"
    status=$?
    if [ "$status" -ne 0 ]; then
      echo "[relay] the $name check FAILED (exit $status; its lines above say why). The relay pass carries on and its verdict is unchanged."
    fi
  done
  return 0
}

# The funnel watchdog (SP-490). Skipped without a word when the project's
# config reads and sets no trackerPublicUrl; a config that cannot be read, or
# a checkout with no project_config.mjs, runs it (it says what is wrong).
run_relay_funnel_watchdog() {
  local repo="$1" file="$1/scripts/funnel_watchdog.mjs" status url
  shift
  if [ ! -f "$file" ]; then
    echo "funnel: not in this checkout (no scripts/funnel_watchdog.mjs), so the public address is not watched"
    return 0
  fi
  if [ -f "$repo/scripts/project_config.mjs" ] && url="$(node "$repo/scripts/project_config.mjs" trackerPublicUrl 2>/dev/null)" && [ -z "$url" ]; then
    return 0
  fi
  "$repo/scripts/run_with_time_limit.sh" "${RELAY_FUNNEL_LIMIT_SECONDS:-300}" -- node "$file" "$@"
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "[relay] the funnel check FAILED (exit $status; its lines above say why). The relay pass carries on and its verdict is unchanged."
  fi
  return 0
}

# Has this project somewhere to post an alarm? Asked once per relay pass, of
# the checkout whose watchdogs actually run (the project's release, "$RUN_DIR",
# never Spirality's main: a release older than SP-514 cannot post to the home
# bus), with SPIRALITY_PROJECT set as for them. Its own bus, or else the
# tracker home project's (SP-514): `alarmBus`. Prints
#   yes        somewhere to post
#   no         a config that reads and has neither
#   predates   a release that does not know `alarmBus` and whose project has no
#              bus of its own: its watchdogs would exit "nowhere to post", so
#              they keep --no-bus until the project's release moves
#   unknown    a config that cannot be read: the watchdogs run exactly as
#              before, so a wrong answer here can never silence a project
#              that has a bus
relay_bus_state() {
  local repo="$1" bus own code
  bus="$(node "$repo/scripts/project_config.mjs" alarmBus 2>/dev/null)"; code=$?
  if [ "$code" -eq 0 ]; then
    if [ -n "$bus" ]; then echo yes; else echo no; fi
    return 0
  fi
  if [ "$code" -eq 2 ]; then
    own="$(node "$repo/scripts/project_config.mjs" busProject 2>/dev/null)" || { echo unknown; return 0; }
    if [ -n "$own" ]; then echo yes; else echo predates; fi
    return 0
  fi
  echo unknown
  return 0
}

# The bus a project's alarms go to when it has none of its own (SP-514):
# prints it, or nothing when the project has a bus of its own or none can be
# found.
relay_home_bus() {
  local repo="$1" own bus
  own="$(node "$repo/scripts/project_config.mjs" busProject 2>/dev/null)" || return 0
  [ -n "$own" ] && return 0
  bus="$(node "$repo/scripts/project_config.mjs" alarmBus 2>/dev/null)" || return 0
  printf '%s\n' "$bus"
}

# The one line a pass says for a project with no bus of its own whose alarms
# go to the tracker home project's bus (SP-514).
relay_home_bus_line() {
  echo "[relay] ${1:-this project} has no bus of its own, so its alarms go to ${2}'s bus; every watchdog runs as it does for a project with a bus."
}

# The one line a pass says when a project's release is older than the home-bus
# fallback (SP-514) and the project has no bus of its own.
relay_predates_line() {
  echo "[relay] ${1:-this project} has no bus of its own, and the release it runs (${2:-its release}) predates the home-bus fallback, so its alarms still have nowhere to go until its release moves to one that has it; the bus checks only report here until then."
}

# The one line a pass says when a project has nowhere at all to post (no bus
# of its own, and the home project's cannot be found): a failure to fix, not
# a state to expect, and the ticket watchdogs do not run (SP-514).
relay_no_bus_line() {
  echo "[relay] FAILED: ${1:-this project} has no bus (no busProject in its project config) and the tracker home project's bus could not be found, so the heartbeat, stale-ready, stale-answer, reconcile, quiet-ticket, throughput and checkout-currency checks have nowhere to post and no alarm from this project will reach anyone. The heartbeat, throughput and checkout-currency readings still print here."
}

# The daily plist-drift check (SP-499). A change to a plist in
# scripts/install_loop_runner.sh reaches the Mini only when the installer is
# run there (on 12/1 the backup's plist still ran the old command, so the log
# trim and the failure ALARM never ran). `node scripts/plist_drift.mjs check`
# compares each installed job's command with what the installer would write
# now and posts ONE plain warning on the bus naming each out-of-date job and
# the command that updates it; nothing when all match, and the same list is
# not said again on a later day.
#
# Once a day, not on every wake: <stamp-file> holds when the last run
# FINISHED (seconds since 1970); a wake less than 24 hours after it does
# nothing and prints nothing. Only a run that exited 0 writes the stamp, so a
# post that did not land is tried again on the next wake. A missing,
# unreadable or future stamp is due. A dry run runs whatever the stamp says,
# writes no stamp and posts nothing.
#
# Run only from Spirality's own relay (the installer is Spirality's). It
# covers Spirality's own jobs, and run_relay_plist_drift_sweep below covers each
# project whose relay runs Spirality's script, the installer writing their jobs
# with --project; a project still on its own wizard copy is not checked (its
# jobs run another program by design). A checkout without
# scripts/plist_drift.mjs prints nothing. It NEVER fails the relay: this returns 0, and a failure is
# one line.
RELAY_PLIST_DRIFT_EVERY=86400
relay_plist_drift_due() {
  local stamp_file="$1" now="${2:-$(date +%s)}" last
  last="$(cat "$stamp_file" 2>/dev/null || true)"
  case "$last" in ""|*[!0-9]*) return 0 ;; esac
  [ "$now" -lt "$last" ] && return 0
  [ $((now - last)) -ge "$RELAY_PLIST_DRIFT_EVERY" ] && return 0
  return 1
}

run_relay_plist_drift() {
  local repo="$1" limit="$2" stamp_file="$3" dry="${4:-}" status t
  local file="$repo/scripts/plist_drift.mjs" installer="$repo/scripts/install_loop_runner.sh"
  [ -f "$file" ] && [ -f "$installer" ] || return 0
  local args=(check --installer "$installer")
  # For a project (the sweep below) the check reads that project's jobs and
  # keeps its own memory of what it said.
  [ -n "${RELAY_PLIST_DRIFT_PROJECT:-}" ] && args+=(--project "$RELAY_PLIST_DRIFT_PROJECT" --label "$RELAY_PLIST_DRIFT_LABEL")
  if [ "$dry" = "--dry-run" ]; then
    args+=(--dry-run)
  elif ! relay_plist_drift_due "$stamp_file"; then
    return 0
  fi
  "$repo/scripts/run_with_time_limit.sh" "$limit" -- node "$file" "${args[@]}"
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "[relay] the plist drift check FAILED (exit $status; its lines above say why). The relay pass carries on and its verdict is unchanged."
    return 0
  fi
  if [ "$dry" != "--dry-run" ]; then
    t="$(date +%s)"
    { printf '%s\n' "$t" > "$stamp_file"; } 2>/dev/null
    if [ "$(cat "$stamp_file" 2>/dev/null)" != "$t" ]; then
      echo "[relay] plist drift: the time of this run could NOT be written to $stamp_file, so the next wake checks again."
    fi
  fi
  return 0
}

#   run_relay_plist_drift_sweep <repo> <limit-seconds> <log-dir> <agents-dir> [--dry-run]
# The same check for each project whose relay runs Spirality's script (found
# with scripts/lib/wizardRelays.mjs --own, the relay plists on the machine),
# each with its own stamp in <log-dir>, named for its lane name (its laneName, else its slug), so one project's
# warning is said once a day and one failing does not stop the next. It also
# returns 0.
run_relay_plist_drift_sweep() {
  local repo="$1" limit="$2" log_dir="$3" agents_dir="$4" dry="${5:-}" lines kind a b c
  [ -f "$repo/scripts/lib/wizardRelays.mjs" ] || return 0
  if ! lines="$(node "$repo/scripts/lib/wizardRelays.mjs" --own --agents "$agents_dir" --repo "$repo" 2>&1)"; then
    echo "[relay] plist drift (projects): could not list the project relays in $agents_dir, so no project's jobs were checked this wake: $(printf '%s' "$lines" | tail -1)"
    return 0
  fi
  # a = tracker slug (the label), b = checkout, c = lane name (the file names).
  while IFS=$'\t' read -r kind a b c; do
    [ "$kind" = project ] || continue
    RELAY_PLIST_DRIFT_LABEL="$a" RELAY_PLIST_DRIFT_PROJECT="$b" \
      run_relay_plist_drift "$repo" "$limit" "$log_dir/${c:-$a}-relay.plist-drift" $dry </dev/null
  done <<< "$lines"
  return 0
}
