#!/bin/bash
# relay_worktree_cleanup.sh — the relay's daily worktree clean-up (SP-444),
# sourced by scripts/run_relay.sh and by its test
# (scripts/lib/relayWorktreeCleanup.test.mjs).
#
#   run_relay_worktree_cleanup <spirality-folder> <limit-seconds> <stamp-file> <log-file> [--dry-run]
#
# Every build and review pass leaves a worktree under .claude/worktrees/, and
# on 2026-11-30 they filled the Mini's disk. This runs the existing
# `npm run clickup -- stale-worktrees --remove` from <spirality-folder> (Spirality's
# own door, acting for the project named in RELAY_WORKTREE_CLEANUP_PROJECT, so it
# reads that project's worktrees) under its own
# time limit. What it removes is that command's decision alone
# (lib/staleWorktrees.js): never forced, never a worktree with edits, unpushed
# or still in use.
#
# Once a day, not on every wake: <stamp-file> holds when the last run
# FINISHED (seconds since 1970). A wake less than 24 hours after it does
# nothing and prints nothing. A run finished when the command printed its
# count line, even when it exits 1 because some removals failed: git refuses
# a locked worktree every time, and retrying the whole scan every ten minutes
# under the relay lock would not change that, so that run is stamped too and
# its FAILED lines wait in <log-file> for a person. Only a run stopped at its
# limit, or one that printed no count line (it never got as far as removing),
# writes no stamp, so the next wake tries again. A stamp that could not be
# written says so, and the next wake runs again. A missing, unreadable or
# future stamp is due.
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
#
# run_relay_worktree_sweep (SP-500) is the same clean-up for the projects whose
# relay still runs their own wizard copy of the loop and so never reaches
# this code: Spirality's own relay runs it for each, from Spirality's folder,
# with the door acting for that project's checkout. The projects come from
# scripts/lib/wizardRelays.mjs (the relay plists on the machine). Each has its
# own stamp and log file in <log-dir>, named for its slug, and its own
# `[relay] worktrees (<slug>):` line; one project failing or running past its
# limit does not stop the next, and the sweep also returns 0.
#
#   run_relay_worktree_sweep <repo> <limit-seconds> <log-dir> <agents-dir> <note-stamp> [--dry-run]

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

# Write when this run finished, and read it back. One line when that fails:
# without a stamp the next wake runs again, which is safe but slow.
relay_worktree_cleanup_stamp() {
  local stamp_file="$1" t
  t="$(date +%s)"
  { printf '%s\n' "$t" > "$stamp_file"; } 2>/dev/null
  if [ "$(cat "$stamp_file" 2>/dev/null)" != "$t" ]; then
    echo "[relay] worktrees: the time of this run could NOT be written to $stamp_file, so the next wake runs the clean-up again."
  fi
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
  # <repo> is SPIRALITY'S OWN folder, whose door has the command: never the
  # project's checkout (a wizard copy's door may lack `stale-worktrees`, SP-507)
  # and never a release checkout (it may be older than the command). The door
  # acts for the project's checkout, named in RELAY_WORKTREE_CLEANUP_PROJECT.
  # The one opt-in below lets it read a manifest written before
  # `manifestVersion` existed (lib/projectConfig.mjs ACCEPT_UNVERSIONED_ENV);
  # only this clean-up sets it, so every other command still refuses one.
  (cd "$repo" && env ${RELAY_WORKTREE_CLEANUP_PROJECT:+SPIRALITY_PROJECT="$RELAY_WORKTREE_CLEANUP_PROJECT"} SPIRALITY_ACCEPT_UNVERSIONED_MANIFEST=1 "$repo/scripts/run_with_time_limit.sh" "$limit" -- npm run --silent clickup -- "${args[@]}") > "$out" 2>&1
  status=$?
  # The command's own count line: "N removed, K kept, F failed" (or "would be
  # removed"), the last one it printed.
  count="$(grep -E '^[0-9]+ (removed|would be removed), [0-9]+ kept, [0-9]+ failed$' "$out" 2>/dev/null | tail -1)"
  # The sweep names the project it is clearing: `[relay] worktrees (<slug>):`.
  local tag="worktrees${RELAY_WORKTREE_CLEANUP_LABEL:+ ($RELAY_WORKTREE_CLEANUP_LABEL)}"
  local where="each worktree's line is in $log_file"
  [ -n "$dry" ] && where="a dry run: nothing removed, nothing written"
  if [ "$status" -ne 124 ] && [ -n "$count" ]; then
    # It finished: every worktree was looked at.
    if [ "$status" -eq 0 ]; then
      echo "[relay] $tag: $count ($where)"
    else
      echo "[relay] $tag: $count (exit $status: git refused some removals, each one a FAILED line; $where). They are tried again tomorrow."
    fi
    [ -z "$dry" ] && relay_worktree_cleanup_stamp "$stamp_file"
  else
    local why="exit $status"
    [ "$status" -eq 124 ] && why="exit 124: it ran past its ${limit}s limit and was stopped"
    [ "$status" -ne 124 ] && why="$why: it printed no count line"
    echo "[relay] $tag: the clean-up FAILED ($why${count:+; $count}; $where). The relay pass carries on and its verdict is unchanged; the next wake tries again."
  fi
  if [ -n "$dry" ] && [ "$out" != "/dev/null" ]; then
    # A dry run keeps no log file, so a failure's own words are shown here.
    [ "$status" -ne 0 ] && sed -n 's/^\(..*\)$/[relay] worktrees said: \1/p' "$out"
    rm -f "$out"
  fi
  return 0
}

run_relay_worktree_sweep() {
  local repo="$1" limit="$2" log_dir="$3" agents_dir="$4" note_stamp="$5" dry="${6:-}" lines kind a b said=""
  if ! lines="$(node "$repo/scripts/lib/wizardRelays.mjs" --agents "$agents_dir" --repo "$repo" 2>&1)"; then
    echo "[relay] worktrees (sweep): could not list the project relays in $agents_dir, so no other project's worktrees were cleared this wake: $(printf '%s' "$lines" | tail -1)"
    return 0
  fi
  while IFS=$'\t' read -r kind a b; do
    case "$kind" in
      project)
        RELAY_WORKTREE_CLEANUP_LABEL="$a" RELAY_WORKTREE_CLEANUP_PROJECT="$b" \
          run_relay_worktree_cleanup "$repo" "$limit" "$log_dir/$a-relay.worktree-cleanup" "$log_dir/$a-worktree-cleanup.log" $dry </dev/null ;;
      skipped)
        # Said once a day (or in a dry run), not on every wake.
        if [ -n "$dry" ] || relay_worktree_cleanup_due "$note_stamp"; then
          echo "[relay] worktrees (sweep): skipped $a: $b"
          said=yes
        fi ;;
    esac
  done <<< "$lines"
  if [ -z "$dry" ] && [ -n "$said" ]; then relay_worktree_cleanup_stamp "$note_stamp"; fi
  return 0
}
