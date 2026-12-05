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
#
# Each record is worked out first and put in place by a rename, so a reader
# never sees one empty or half-written. The runner claims a lock a takeover has
# already claimed; writing straight into the files used to empty `boot` for the
# moment `sysctl` ran, with `started` already there from the first claim.
claim_lock() {
  local lock="$1" boot started
  boot="$(current_boot)"
  started="$(process_started "$$")"
  put_record "$lock/pid" "$$"
  put_record "$lock/boot" "$boot"
  put_record "$lock/started" "$started"
}
put_record() {
  printf '%s\n' "$2" > "$1.new.$$" && mv -f "$1.new.$$" "$1"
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

# Who may hold Spirality's sync lock: any lane's runner, the relay, and a
# release fetch. scripts/lib/releaseCheckout.mjs takes the same lock around its
# git fetch and worktree add, writing its own node process's pid and no start
# time, so its command line is what names it (SP-456 review: without this the
# relay and the lanes called a live fetch STALE and pulled over it).
SYNC_LOCK_HOLDERS=("*loop_runner.sh *" "*run_relay.sh*" "*releaseCheckout.mjs*")

# take_over_stale_lock <lock dir>: take over the lock lock_holder_live has
# just judged stale, so that however many takers judged the same stale lock,
# only one wins (SP-456). Deleting it and then making it again let two win:
# each deleted, the first made it, the second deleted that and made its own.
#
# Takers go one at a time through a guard folder beside the lock
# ("<lock>.takeover", held for a moment). Inside it, a taker checks the lock is
# still the very folder it judged (same folder, same pid) and not a fresh one
# whose maker has not written its pid yet, renames it aside, makes it afresh
# and claims it before letting the guard go, so the next taker finds a
# claimed lock, not the one it judged, and loses. A start that simply finds
# no lock makes its own with `mkdir`; then this taker's `mkdir` fails and it
# loses. A guard left by a taker killed inside it is cleared once it is a
# minute old. Exit 0: the lock is this process's, claimed. Exit 1: treat the
# lock as held and do not start. Nothing is left renamed aside.
take_over_stale_lock() {
  local lock="$1" guard="$1.takeover" aside="$1.stale.$$" got_id got_pid won=1
  if ! mkdir "$guard" 2>/dev/null; then
    [ -n "$(find "$guard" -prune -mmin +1 2>/dev/null)" ] || return 1
    mv "$guard" "$guard.stale.$$" 2>/dev/null || return 1
    if [ -z "$(find "$guard.stale.$$" -prune -mmin +1 2>/dev/null)" ]; then
      # Another taker's fresh guard, not the old one: hand it back.
      [ -e "$guard" ] || mv "$guard.stale.$$" "$guard" 2>/dev/null
      return 1
    fi
    rm -rf "$guard.stale.$$"
    mkdir "$guard" 2>/dev/null || return 1
  fi
  # A folder of this name can only be a leftover of an earlier boot's pid.
  rm -rf "$aside"
  got_id="$(lock_folder_id "$lock")"
  got_pid="$(cat "$lock/pid" 2>/dev/null || true)"
  if [ -n "$got_id" ] && [ "$got_id" = "${LOCK_JUDGED_ID:-}" ] && [ "$got_pid" = "${LOCK_JUDGED_PID:-}" ] \
     && { [ -n "$got_pid" ] || [ -z "$(find "$lock" -prune -mmin -1 2>/dev/null)" ]; } \
     && mv "$lock" "$aside" 2>/dev/null; then
    rm -rf "$aside"
    if mkdir "$lock" 2>/dev/null; then claim_lock "$lock"; won=0; fi
  fi
  rm -rf "$guard"
  return "$won"
}
