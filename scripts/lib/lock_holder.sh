#!/bin/bash
# lock_holder.sh — who holds a lock folder, and how a stale one is taken over.
# Sourced by scripts/loop_runner.sh (each lane's own lock and the shared sync
# lock) and scripts/run_relay.sh (the relay's lock and the same sync lock), so
# the lanes and the relay judge a lock by one rule (SP-407, SP-456).
#
# Who holds a lock (SP-407). A pid alone is not enough: when the Mini froze
# and restarted on 2026-11-26, four lanes' locks named pids that, after the
# boot, belonged to unrelated programs (remindd, AirPlayUIAgent, another
# lane's runner), so `kill -0` said "alive" and every start refused for hours.
# A lock therefore records the boot it was taken in and its holder's start
# time beside the pid, and a holder counts only while it is the very process
# that wrote the lock, or, for a lock written before these were recorded, a
# process whose command line matches one of the caller's patterns.
# LOOP_RUNNER_BOOT_ID stands in for the boot in the tests.
current_boot() {
  if [ -n "${LOOP_RUNNER_BOOT_ID:-}" ]; then echo "$LOOP_RUNNER_BOOT_ID"; return 0; fi
  local boot
  boot="$(sysctl -n kern.boottime 2>/dev/null | sed -n 's/^{ sec = \([0-9][0-9]*\),.*/\1/p')"
  [ -n "$boot" ] || boot="$(cat /proc/sys/kernel/random/boot_id 2>/dev/null || true)"
  echo "$boot"
}
process_started() { ps -p "$1" -o lstart= 2>/dev/null | sed 's/^ *//; s/ *$//'; }
process_command() { ps -p "$1" -o command= 2>/dev/null | sed 's/^ *//; s/ *$//'; }

# Write this process's ownership into the lock folder it has just made.
claim_lock() {
  echo "$$" > "$1/pid"
  current_boot > "$1/boot"
  process_started "$$" > "$1/started"
}

# The folder's identity (its inode number), so a takeover can tell the folder
# it judged from one another taker made since. Empty when it cannot be read.
lock_folder_id() { ls -di "$1" 2>/dev/null | awk '{print $1}'; }

# lock_holder_live <lock dir> <runner pattern>...: exit 0 when the lock's
# holder is real; otherwise exit 1 with why it is stale in LOCK_STALE_WHY.
# A pattern is a shell glob the holder's command line must match (only asked
# of a lock with no start time recorded). It also notes which folder it
# judged (LOCK_JUDGED_ID, LOCK_JUDGED_PID) for take_over_stale_lock.
lock_holder_live() {
  local lock="$1"; shift
  local pid boot now started cmd pattern
  LOCK_JUDGED_ID="$(lock_folder_id "$lock")"
  LOCK_HOLDER_PID="$(cat "$lock/pid" 2>/dev/null || true)"
  LOCK_JUDGED_PID="$LOCK_HOLDER_PID"
  pid="$LOCK_HOLDER_PID"
  if [ -z "$pid" ]; then LOCK_STALE_WHY="no pid recorded"; return 1; fi
  if ! kill -0 "$pid" 2>/dev/null; then LOCK_STALE_WHY="pid $pid, no such process"; return 1; fi
  boot="$(cat "$lock/boot" 2>/dev/null || true)"
  now="$(current_boot)"
  if [ -n "$boot" ] && [ -n "$now" ] && [ "$boot" != "$now" ]; then
    LOCK_STALE_WHY="pid $pid, written before the machine last started (boot $boot, now $now)"; return 1
  fi
  started="$(cat "$lock/started" 2>/dev/null || true)"
  if [ -n "$started" ]; then
    [ "$started" = "$(process_started "$pid")" ] && return 0
    LOCK_STALE_WHY="pid $pid is now a different process, started $(process_started "$pid"), not the holder started $started"; return 1
  fi
  cmd="$(process_command "$pid")"
  for pattern in "$@"; do
    # shellcheck disable=SC2053
    [[ " $cmd " == $pattern ]] && return 0
  done
  LOCK_STALE_WHY="pid $pid is ${cmd:-a process ps cannot name}, not this lane's runner"
  return 1
}

# take_over_stale_lock <lock dir>: take over the lock lock_holder_live has
# just judged stale, so that of two takers who judged the same stale lock only
# one wins (SP-456). Deleting it and then making it again let both win: each
# deleted, the first made it, the second deleted that and made its own. Here
# the stale folder is renamed aside, which only one process can do to one
# folder, and then made afresh.
#
# A taker that finds the folder it renamed is not the one it judged (another
# taker had already replaced it) puts it back and loses; so does one whose
# rename or `mkdir` fails, and one that finds a folder with no pid yet that is
# less than a minute old (its maker has not written its pid yet). Exit 0: the
# lock folder is this process's, to `claim_lock`. Exit 1: treat the lock as
# held and do not start. The renamed-aside folder is removed.
take_over_stale_lock() {
  local lock="$1" aside="$1.stale.$$" got_id got_pid
  if [ -z "${LOCK_JUDGED_PID:-}" ] && [ -n "$(find "$lock" -prune -mmin -1 2>/dev/null)" ]; then
    return 1
  fi
  mv "$lock" "$aside" 2>/dev/null || return 1
  got_id="$(lock_folder_id "$aside")"
  got_pid="$(cat "$aside/pid" 2>/dev/null || true)"
  if [ -z "$got_id" ] || [ "$got_id" != "${LOCK_JUDGED_ID:-}" ] || [ "$got_pid" != "${LOCK_JUDGED_PID:-}" ]; then
    # Someone else's fresh lock, not the stale one: hand it back untouched.
    [ -e "$lock" ] || mv "$aside" "$lock" 2>/dev/null
    return 1
  fi
  rm -rf "$aside"
  mkdir "$lock" 2>/dev/null || return 1
}
