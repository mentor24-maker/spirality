#!/bin/bash
# relay_worktree_cleanup.sh — the relay's daily worktree clean-up (SP-444),
# sourced by scripts/run_relay.sh and by its test
# (scripts/lib/relayWorktreeCleanup.test.mjs).
#
#   run_relay_worktree_cleanup <repo> <limit-seconds> <stamp-file> <log-file> [--dry-run]
#
# Every build and review pass leaves a worktree under .claude/worktrees/, and
# on 2026-11-30 they filled the Mini's disk. This runs the existing
# `npm run clickup -- stale-worktrees --remove` from <repo> (the door, acting
# for the relay's project, so it reads that project's worktrees) under its own
# time limit. What it removes is that command's decision alone
# (lib/staleWorktrees.js): never forced, never a worktree with edits, unpushed
# or still in use.
#
# Once a day, not on every wake: <stamp-file> holds when the last run
# FINISHED (seconds since 1970). A wake less than 24 hours after it does
# nothing and prints nothing. A run that failed or hit its limit writes no
# stamp, so the next wake tries again. A missing, unreadable or future stamp
# is due.
#
# What it prints in the relay log is one line: the command's count line
# (removed, kept, failed), prefixed `[relay] worktrees:`, or for a failure the
# step and its exit code. Each worktree's own line goes to <log-file>,
# overwritten on every run, so the relay log stays short.
#
# A dry run passes --dry-run (prints "would be removed" and removes nothing),
# runs whatever the stamp says, and writes neither the stamp nor <log-file>.
#
# It NEVER fails the relay: whatever the clean-up does, this returns 0, so the
# relay pass carries on to its END line with its own verdict unchanged.

# One day, in seconds: the least time between two finished runs.
RELAY_WORKTREE_CLEANUP_EVERY=86400

# Is a run due? 0 yes, 1 not yet. Due when the stamp is missing, not a
# number, in the future, or at least a day old.
relay_worktree_cleanup_due() {
  local stamp_file="$1" now="${2:-$(date +%s)}" last
  last="$(cat "$stamp_file" 2>/dev/null || true)"
  case "$last" in ""|*[!0-9]*) return 0 ;; esac
  [ "$now" -lt "$last" ] && return 0
  [ $((now - last)) -ge "$RELAY_WORKTREE_CLEANUP_EVERY" ] && return 0
  return 1
}

run_relay_worktree_cleanup() {
  local repo="$1" limit="$2" stamp_file="$3" log_file="$4" dry="${5:-}" status out count
  local args=(stale-worktrees --remove)
  if [ "$dry" = "--dry-run" ]; then
    args+=(--dry-run)
  elif ! relay_worktree_cleanup_due "$stamp_file"; then
    return 0
  fi
  # Where the command's lines go: the log file, or for a dry run (which
  # writes nothing) a temporary one removed below.
  out="$log_file"
  if [ -n "$dry" ]; then
    out="$(mktemp "${TMPDIR:-/tmp}/relay-worktree-cleanup.XXXXXX")" || out="/dev/null"
  fi
  (cd "$repo" && "$repo/scripts/run_with_time_limit.sh" "$limit" -- npm run --silent clickup -- "${args[@]}") > "$out" 2>&1
  status=$?
  # The command's own count line: "N removed, K kept, F failed" (or "would be
  # removed"), the last one it printed.
  count="$(grep -E '^[0-9]+ (removed|would be removed), [0-9]+ kept, [0-9]+ failed$' "$out" 2>/dev/null | tail -1)"
  local where="each worktree's line is in $log_file"
  [ -n "$dry" ] && where="a dry run: nothing removed, nothing written"
  if [ "$status" -eq 0 ]; then
    echo "[relay] worktrees: ${count:-the clean-up finished but printed no count line} ($where)"
    [ -z "$dry" ] && date +%s > "$stamp_file"
  else
    local why="exit $status"
    [ "$status" -eq 124 ] && why="exit 124: it ran past its ${limit}s limit and was stopped"
    echo "[relay] worktrees: the clean-up FAILED ($why${count:+; $count}; $where). The relay pass carries on and its verdict is unchanged; the next wake tries again."
  fi
  if [ -n "$dry" ] && [ "$out" != "/dev/null" ]; then
    # A dry run keeps no log file, so a failure's own words are shown here.
    [ "$status" -ne 0 ] && sed -n 's/^\(..*\)$/[relay] worktrees said: \1/p' "$out"
    rm -f "$out"
  fi
  return 0
}
