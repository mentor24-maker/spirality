#!/bin/bash
# relay_worktree_cleanup.sh — the relay's hourly worktree clean-up (SP-444, hourly since SP-662),
# sourced by scripts/run_relay.sh and by its test
# (scripts/lib/relayWorktreeCleanup.test.mjs).
#
#   run_relay_worktree_cleanup <spirality-folder> <limit-seconds> <stamp-file> <log-file> [--dry-run] [--no-bus]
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
# Once an hour, not on every wake: <stamp-file> holds when the last run
# FINISHED (seconds since 1970). A wake less than an hour after it does
# nothing and prints nothing. A run finished when the command printed its
# count line, even when it exits 1 because some removals failed: git may refuse
# the same removal every time, and retrying the whole scan every ten minutes
# under the relay lock would not change that, so that run is stamped too and
# its FAILED lines wait in <log-file> for a person. Only a run stopped at its
# limit, or one that printed no count line (it never got as far as removing),
# writes no stamp, so the next wake tries again. A stamp that could not be
# written says so, and the next wake runs again. A missing, unreadable or
# future stamp is due.
#
# What it prints in the relay log is one line: the command's count line
# (removed, kept, failed, space recovered), prefixed `[relay] worktrees:`, or for a failure the
# step and its exit code. Each worktree's own line goes to <log-file>,
# overwritten on every run, so the relay log stays short.
#
# A failed run is also counted (SP-508), in <stamp-file>.failures: a run counts
# as failed when the clean-up FAILED line is printed or its count line shows
# one or more failed worktrees, and a finished run with 0 failed resets the
# count. The second failed run in a row posts ONE message on the project's bus
# (through the door's `bus-post`, from <spirality-folder>) naming the project,
# what failed and the log file, and no more than one every six hours however
# many runs go on failing. A dry run, or a project with no bus (--no-bus), posts
# nothing and says so in the relay log. A post that does not land is one line
# saying so and is tried again on the next failed run; it never changes the
# return, which stays 0.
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
#   run_relay_worktree_sweep <repo> <limit-seconds> <log-dir> <agents-dir> <note-stamp> [--dry-run] [--no-bus]

# One hour, in seconds: the least time between two finished runs.
RELAY_WORKTREE_CLEANUP_EVERY=3600
# A project the sweep cannot clear is said once a day, not on every run.
RELAY_WORKTREE_CLEANUP_NOTE_EVERY=86400
# Failed runs in a row before the bus hears of it, and the least time between
# two messages about one project (SP-508).
RELAY_WORKTREE_CLEANUP_FAILS_BEFORE_POST=2
RELAY_WORKTREE_CLEANUP_REPOST_EVERY=21600

# Is a run due? 0 yes, 1 not yet. Due when the stamp is missing, not a
# number, in the future, or at least an hour old (or $3 seconds).
relay_worktree_cleanup_due() {
  local stamp_file="$1" now="${2:-$(date +%s)}" every="${3:-$RELAY_WORKTREE_CLEANUP_EVERY}" last
  # The heartbeat asks for a run now when the disk is low (SP-811) by writing
  # <stamp-file>.force, never by touching the stamp, which the uncleared-for-a-day
  # alarm reads. The run removes it when it starts.
  [ -e "$stamp_file.force" ] && return 0
  last="$(cat "$stamp_file" 2>/dev/null || true)"
  case "$last" in ""|*[!0-9]*) return 0 ;; esac
  [ "$now" -lt "$last" ] && return 0
  [ $((now - last)) -ge "$every" ] && return 0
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

# Count this run (SP-508). $1 = <stamp-file>.failures (holds "<failed in a row>
# <when the last message landed, or 0>"), $2 = "failed" or "ok", then the rest
# is the words for the message. Prints at most one relay line. Returns 0.
relay_worktree_cleanup_note_run() {
  local file="$1" result="$2" what="$3" tag="$4" repo="$5" log_file="$6" dry="$7" nobus="$8"
  local n=0 last=0 now body status label
  if [ "$result" = "ok" ]; then
    # A finished run with nothing failed: forget the streak, keep when we last spoke.
    [ -n "$dry" ] && return 0
    { read -r n last < "$file"; } 2>/dev/null || true
    case "$last" in ""|*[!0-9]*) last=0 ;; esac
    [ "${n:-0}" = "0" ] && return 0
    { printf '0 %s\n' "$last" > "$file"; } 2>/dev/null
    return 0
  fi
  { read -r n last < "$file"; } 2>/dev/null || true
  case "$n" in ""|*[!0-9]*) n=0 ;; esac
  case "$last" in ""|*[!0-9]*) last=0 ;; esac
  n=$((n + 1))
  now="$(date +%s)"
  if [ "$n" -lt "$RELAY_WORKTREE_CLEANUP_FAILS_BEFORE_POST" ]; then
    [ -z "$dry" ] && { printf '%s %s\n' "$n" "$last" > "$file"; } 2>/dev/null
    return 0
  fi
  # A last-post time in the future is as good as none.
  if [ "$now" -ge "$last" ] && [ $((now - last)) -lt "$RELAY_WORKTREE_CLEANUP_REPOST_EVERY" ]; then
    [ -z "$dry" ] && { printf '%s %s\n' "$n" "$last" > "$file"; } 2>/dev/null
    return 0
  fi
  if [ -n "$dry" ]; then
    echo "[relay] $tag: failed $n runs in a row; a dry run posts nothing to the bus."
    return 0
  fi
  if [ -n "$nobus" ]; then
    { printf '%s %s\n' "$n" "$last" > "$file"; } 2>/dev/null
    echo "[relay] $tag: failed $n runs in a row; this project has no bus, so nothing was posted."
    return 0
  fi
  label="${RELAY_WORKTREE_CLEANUP_LABEL:-$(basename "$log_file" -worktree-cleanup.log)}"
  body="$(mktemp "${TMPDIR:-/tmp}/relay-worktree-cleanup-post.XXXXXX")" || {
    echo "[relay] $tag: failed $n runs in a row, but the bus message could not be prepared (no temporary file). The next failed run tries again."
    return 0
  }
  printf '%s\n' "The worktree clean-up for $label has failed $n runs in a row: $what. Each worktree's line is in $log_file. The clean-up keeps trying; this message is said at most once every 6 hours." > "$body"
  (cd "$repo" && env ${RELAY_WORKTREE_CLEANUP_PROJECT:+SPIRALITY_PROJECT="$RELAY_WORKTREE_CLEANUP_PROJECT"} SPIRALITY_ACCEPT_UNVERSIONED_MANIFEST=1 \
    RUN_WITH_TIME_LIMIT_POLL=1 RUN_WITH_TIME_LIMIT_GRACE=5 \
    "$repo/scripts/run_with_time_limit.sh" "${RELAY_WORKTREE_CLEANUP_POST_LIMIT_SECONDS:-90}" -- \
    npm run --silent clickup -- bus-post --body-file "$body") >/dev/null 2>&1
  status=$?
  rm -f "$body"
  if [ "$status" -eq 2 ]; then
    # "Nowhere to post": retrying every wake cannot help; ask again in six hours.
    { printf '%s %s\n' "$n" "$now" > "$file"; } 2>/dev/null
    echo "[relay] $tag: failed $n runs in a row, but the door says there is nowhere to post (bus-post exit 2), so nothing was posted. Asked again in 6 hours."
    return 0
  fi
  if [ "$status" -ne 0 ]; then
    { printf '%s %s\n' "$n" "$last" > "$file"; } 2>/dev/null
    echo "[relay] $tag: failed $n runs in a row, and the bus message did NOT land (bus-post exit $status). The next failed run tries again."
    return 0
  fi
  { printf '%s %s\n' "$n" "$now" > "$file"; } 2>/dev/null
  echo "[relay] $tag: failed $n runs in a row: posted it on the bus (not again for 6 hours)."
  return 0
}

run_relay_worktree_cleanup() {
  local repo="$1" limit="$2" stamp_file="$3" log_file="$4" dry="" nobus="" noslim="" flag status out count
  local args=(stale-worktrees --remove)
  shift 4
  for flag in "$@"; do
    case "$flag" in --dry-run) dry="--dry-run" ;; --no-bus) nobus=yes ;; --no-slim) noslim=yes ;; esac
  done
  if [ "$dry" = "--dry-run" ]; then
    args+=(--dry-run)
  elif ! relay_worktree_cleanup_due "$stamp_file"; then
    return 0
  fi
  [ -n "$noslim" ] && args+=(--no-slim)
  [ -z "$dry" ] && rm -f "$stamp_file.force"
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
  # only this clean-up sets it (here, for the bus post, and for the sweep's
  # bus check), so every other command still refuses one.
  (cd "$repo" && env ${RELAY_WORKTREE_CLEANUP_PROJECT:+SPIRALITY_PROJECT="$RELAY_WORKTREE_CLEANUP_PROJECT"} SPIRALITY_ACCEPT_UNVERSIONED_MANIFEST=1 "$repo/scripts/run_with_time_limit.sh" "$limit" -- npm run --silent clickup -- "${args[@]}") > "$out" 2>&1
  status=$?
  # The command's own count line: "N removed, K kept, F failed, <space>
  # recovered" (or "would be removed ... would be recovered"), the last one it
  # printed.
  count="$(grep -E '^[0-9]+ (removed|would be removed), [0-9]+ kept, [0-9]+ failed(, [0-9.]+ (KB|MB|GB) (recovered|would be recovered)( \([0-9]+ not measured\))?)?$' "$out" 2>/dev/null | tail -1)"
  # The sweep names the project it is clearing: `[relay] worktrees (<slug>):`.
  local tag="worktrees${RELAY_WORKTREE_CLEANUP_LABEL:+ ($RELAY_WORKTREE_CLEANUP_LABEL)}"
  # Below the disk manager's first level the same command also clears idle
  # worktrees' installed packages and build output (SP-812): its own line, which
  # the daily disk line and the log search "packages cleared" read.
  local slim_line
  slim_line="$(grep -E '^packages cleared: [0-9]+ worktrees?, ' "$out" 2>/dev/null | tail -1)"
  [ -n "$slim_line" ] && echo "[relay] $tag: $slim_line"
  # A failed slimming exits 1 while the removals' own count says 0 failed: read
  # its failed count too, so the run is reported and counted as failed.
  local slim_failed=0
  [ -n "$slim_line" ] && slim_failed="$(printf '%s\n' "$slim_line" | sed -n 's/.*, \([0-9][0-9]*\) failed.*/\1/p')"
  slim_failed="${slim_failed:-0}"
  local where="each worktree's line is in $log_file"
  [ -n "$dry" ] && where="a dry run: nothing removed, nothing written"
  if [ "$status" -ne 124 ] && [ -n "$count" ]; then
    # It finished: every worktree was looked at.
    if [ "$status" -eq 0 ]; then
      echo "[relay] $tag: $count ($where)"
    else
      if [[ "$count" == *", 0 failed"* ]] && [ "$slim_failed" -gt 0 ]; then
        echo "[relay] $tag: $count (exit $status: $slim_failed worktree(s) could not have their packages cleared, each one a FAILED line; $where). They are tried again in an hour."
      else
        echo "[relay] $tag: $count (exit $status: git refused some removals, each one a FAILED line; $where). They are tried again in an hour."
      fi
    fi
    [ -z "$dry" ] && relay_worktree_cleanup_stamp "$stamp_file"
    if [[ "$count" != *", 0 failed"* ]]; then
      relay_worktree_cleanup_note_run "$stamp_file.failures" failed "$count (exit $status: git refused some removals)" "$tag" "$repo" "$log_file" "$dry" "$nobus"
    elif [ "$slim_failed" -gt 0 ]; then
      relay_worktree_cleanup_note_run "$stamp_file.failures" failed "$count; $slim_line (exit $status: packages were not cleared)" "$tag" "$repo" "$log_file" "$dry" "$nobus"
    else
      relay_worktree_cleanup_note_run "$stamp_file.failures" ok "" "$tag" "$repo" "$log_file" "$dry" "$nobus"
    fi
  else
    local why="exit $status"
    [ "$status" -eq 124 ] && why="exit 124: it ran past its ${limit}s limit and was stopped"
    [ "$status" -ne 124 ] && why="$why: it printed no count line"
    echo "[relay] $tag: the clean-up FAILED ($why${count:+; $count}; $where). The relay pass carries on and its verdict is unchanged; the next wake tries again."
    relay_worktree_cleanup_note_run "$stamp_file.failures" failed "the clean-up FAILED ($why${count:+; $count})" "$tag" "$repo" "$log_file" "$dry" "$nobus"
  fi
  if [ -n "$dry" ] && [ "$out" != "/dev/null" ]; then
    # A dry run keeps no log file, so a failure's own words are shown here.
    [ "$status" -ne 0 ] && sed -n 's/^\(..*\)$/[relay] worktrees said: \1/p' "$out"
    rm -f "$out"
  fi
  return 0
}

run_relay_worktree_sweep() {
  local repo="$1" limit="$2" log_dir="$3" agents_dir="$4" note_stamp="$5" dry="" flags=() pflags=() flag lines kind a b c said=""
  shift 5
  for flag in "$@"; do
    # --no-bus is Spirality's own bus state: not handed on, each project is asked.
    case "$flag" in --no-bus) continue ;; esac
    flags+=("$flag")
    case "$flag" in --dry-run) dry="--dry-run" ;; esac
  done
  if ! lines="$(node "$repo/scripts/lib/wizardRelays.mjs" --agents "$agents_dir" --repo "$repo" 2>&1)"; then
    echo "[relay] worktrees (sweep): could not list the project relays in $agents_dir, so no other project's worktrees were cleared this wake: $(printf '%s' "$lines" | tail -1)"
    return 0
  fi
  # project lines: a = tracker slug (the label), b = checkout, c = lane name (the file names).
  while IFS=$'\t' read -r kind a b c; do
    case "$kind" in
      project)
        # Each project has a bus or not on its own config, never Spirality's:
        # "no" only for a config that reads and names no busProject; one that
        # cannot be read posts as before (a wrong answer never silences a bus).
        # pflags is empty on an ordinary wake for a project with a bus, and bash
        # 3.2 under `set -u` ends the script on a bare "${empty[@]}": on
        # 2026-12-15 that stopped every relay pass before its END line (SP-597).
        pflags=("${flags[@]+"${flags[@]}"}")
        # The sweep is for projects on their own copy of the loop: its build skill does not
        # reinstall packages in a reused worktree, so their packages are never slimmed (SP-812).
        pflags+=(--no-slim)
        local pbus=""
        if pbus="$(cd "$repo" && SPIRALITY_PROJECT="$b" SPIRALITY_ACCEPT_UNVERSIONED_MANIFEST=1 node "$repo/scripts/project_config.mjs" busProject 2>/dev/null </dev/null)" && [ -z "$pbus" ]; then
          pflags+=(--no-bus)
        fi
        RELAY_WORKTREE_CLEANUP_LABEL="$a" RELAY_WORKTREE_CLEANUP_PROJECT="$b" \
          run_relay_worktree_cleanup "$repo" "$limit" "$log_dir/${c:-$a}-relay.worktree-cleanup" "$log_dir/${c:-$a}-worktree-cleanup.log" ${pflags[@]+"${pflags[@]}"} </dev/null ;;
      skipped)
        # Said once a day (or in a dry run), not on every wake.
        if [ -n "$dry" ] || relay_worktree_cleanup_due "$note_stamp" "" "$RELAY_WORKTREE_CLEANUP_NOTE_EVERY"; then
          echo "[relay] worktrees (sweep): skipped $a: $b"
          said=yes
        fi ;;
    esac
  done <<< "$lines"
  if [ -z "$dry" ] && [ -n "$said" ]; then relay_worktree_cleanup_stamp "$note_stamp"; fi
  return 0
}

# ---------------------------------------------------------------------------
# run_relay_uncleared_check (SP-807): the alarm for a project whose finished
# worktrees have gone a day without a finished clean-up. Spirality's own relay
# runs it after the sweep, for EVERY project with a `*.relay.plist` on the
# machine (Spirality included, whichever script that relay runs), reading
# when its last clean-up finished from <log-dir>/<lane>-relay.worktree-cleanup.
# More than 24 hours ago, missing or unreadable counts as uncleared, and so
# does a project the sweep had to skip (no manifest, no usable slug, its
# folder gone).
#
#   run_relay_uncleared_check <repo> <log-dir> <agents-dir> [--dry-run] [--no-bus]
#
# An uncleared project puts ONE message starting `ALARM:` on Spirality's bus
# (the door texts those to Dane), naming the project, when it was last cleared
# and the reason when known; at most one a day per project (the time of the
# last message that landed is in <log-dir>/<lane>-relay.worktree-alarm). A post
# that did not land is said in the relay log and tried again on the next wake.
# A project whose relay is paused on purpose (the Settings page's switch, exit
# 3 of `pause-check`) raises none, and a project seen for the first time (its
# time is kept in <log-dir>/<lane>-relay.worktree-firstseen) gets 24 hours
# before a missing stamp counts. The message starts `ALARM: <slug>:` so it is
# read as another project's alarm, never as Spirality's own. A project found
# behind must still be behind 2 hours after it was first found so (its own relay
# has had time to run); a healthy project forgets those times. A dry run posts
# nothing and writes nothing.
# It NEVER fails the relay: it always returns 0.
RELAY_UNCLEARED_AFTER=86400
# A project found behind must still be behind this long after it was FIRST
# found behind, so its own relay has had time to run (the Mini just back from
# being off, a project just unpaused: its clean-up is a few minutes away).
RELAY_UNCLEARED_RECHECK=7200

# Said when, in Mountain time, for a seconds-since-1970 value ($1).
relay_uncleared_when() {
  TZ=America/Denver date -r "$1" '+%Y-%m-%d %H:%M %Z' 2>/dev/null \
    || TZ=America/Denver date -d "@$1" '+%Y-%m-%d %H:%M %Z' 2>/dev/null \
    || echo "$1 (seconds since 1970)"
}

# Writes $2 to file $1 and reads it back; 0 only when it is there (SP-807).
relay_uncleared_save() {
  local got=""
  { printf '%s\n' "$2" > "$1"; } 2>/dev/null || return 1
  got="$(cat "$1" 2>/dev/null || true)"
  [ "$got" = "$2" ]
}

# A time kept in file $1: whole seconds in the past, else empty.
relay_uncleared_read() {
  local v
  v="$(cat "$1" 2>/dev/null || true)"
  case "$v" in ""|*[!0-9]*) v="" ;; esac
  [ -n "$v" ] && [ "$v" -gt "$2" ] && v=""
  printf '%s' "$v"
}

# One project (or skipped relay). $1 = name, $2 = the slug the message starts
# with (`ALARM: <slug>:`, the form lib/trackerBus.js isOtherProjectAlarm reads
# as another project's alarm, so it never holds back Spirality's own releases;
# for a skipped relay only the plist's last name part is known, which matches a
# project's slug when the plist is named for it, and where it does not the
# message counts as Spirality's own, the safe side), $3 = file stem in
# <log-dir>, $4 = checkout or "" (a skipped one has none), $5 = skip reason or "".
relay_uncleared_one() {
  local name="$1" slug="$2" stem="$3" checkout="$4" skipreason="$5"
  local kept="$stem-relay.worktree-"
  [ -n "$skipreason" ] && kept="$stem-relay.worktree-skip-"
  local stamp_file="$LOG_DIR_U/$stem-relay.worktree-cleanup" first_file="$LOG_DIR_U/${kept}firstseen" behind_file="$LOG_DIR_U/${kept}behind" alarm_file="$LOG_DIR_U/$stem-relay.worktree-alarm"
  local now last first behind posted reason="" when body status n="" rest pline out
  now="$(date +%s)"
  last=""
  if [ -z "$skipreason" ]; then
    last="$(relay_uncleared_read "$stamp_file" "$now")"
    # A fresh stamp: cleared, nothing to say, and nothing to remember.
    if [ -n "$last" ] && [ $((now - last)) -le "$RELAY_UNCLEARED_AFTER" ]; then
      [ -z "$DRY_U" ] && rm -f "$first_file" "$behind_file" 2>/dev/null
      return 0
    fi
  fi
  # No usable stamp (or a skipped project): a project seen for the first time gets a day.
  if [ -z "$last" ]; then
    first="$(relay_uncleared_read "$first_file" "$now")"
    if [ -z "$first" ]; then
      if [ -z "$DRY_U" ] && ! relay_uncleared_save "$first_file" "$now"; then
        echo "[relay] worktrees ($name): could not save the time it was first seen to $first_file, so it cannot be alarmed about until that file can be written."
      fi
      return 0
    fi
    [ $((now - first)) -le "$RELAY_UNCLEARED_AFTER" ] && return 0
  fi
  # Paused on purpose (asked on EVERY wake, before the behind time is looked at or written, so a pause never leaves one behind): exit 3 of the door's pause-check for that project's relay,
  # and its line starts "paused by". Exit 3 with any other line is a setting that
  # could not be read: said every time, and the alarm goes on.
  if [ -n "$checkout" ]; then
    pline="$(cd "$REPO_U" && SPIRALITY_PROJECT="$checkout" SPIRALITY_ACCEPT_UNVERSIONED_MANIFEST=1 \
      RUN_WITH_TIME_LIMIT_POLL=1 RUN_WITH_TIME_LIMIT_GRACE=5 \
      "$REPO_U/scripts/run_with_time_limit.sh" 60 -- npm run --silent clickup -- pause-check --lane relay 2>/dev/null </dev/null)"
    if [ $? -eq 3 ]; then
      case "$pline" in
        # A certain pause restarts the 2-hour wait: forget the behind time, so the
        # first wake after the unpause only notes it again (an unreadable setting does not).
        "paused by "*) [ -z "$DRY_U" ] && rm -f "$behind_file" 2>/dev/null; return 0 ;;
        *) echo "[relay] worktrees ($name): its pause setting could not be read ($(printf '%s' "$pline" | head -n 1 | cut -c1-160)), so it is NOT treated as paused." ;;
      esac
    fi
  fi
  # Still behind on a LATER wake: the first wake that finds it behind only notes the time.
  if [ -z "$DRY_U" ]; then
    behind="$(relay_uncleared_read "$behind_file" "$now")"
    if [ -z "$behind" ]; then
      relay_uncleared_save "$behind_file" "$now" \
        || echo "[relay] worktrees ($name): behind on its clean-up, but the time could not be saved to $behind_file, so it cannot be alarmed about until that file can be written."
      return 0
    fi
    [ $((now - behind)) -lt "$RELAY_UNCLEARED_RECHECK" ] && return 0
  fi
  # At most one a day per project.
  posted="$(relay_uncleared_read "$alarm_file" "$now")"
  if [ -n "$posted" ] && [ $((now - posted)) -lt "$RELAY_UNCLEARED_AFTER" ]; then return 0; fi
  if [ -n "$skipreason" ]; then
    reason="the sweep skips it: $skipreason"
  else
    { read -r n rest < "$stamp_file.failures"; } 2>/dev/null || true
    case "$n" in ""|*[!0-9]*|0) n="" ;; esac
    if [ -n "$n" ]; then reason="its last $n clean-up run(s) failed, see $LOG_DIR_U/$stem-worktree-cleanup.log"
    elif [ -z "$last" ]; then reason="no finished clean-up has been recorded"
    else reason="no clean-up has finished since"; fi
  fi
  if [ -n "$last" ]; then when="$(relay_uncleared_when "$last")"; else when="never recorded"; fi
  if [ -n "$DRY_U" ]; then
    echo "[relay] worktrees ($name): uncleared (last cleared: $when; $reason); a dry run posts nothing to the bus."
    return 0
  fi
  if [ -n "$NOBUS_U" ]; then
    echo "[relay] worktrees ($name): uncleared (last cleared: $when; $reason); Spirality has no bus, so nothing was posted."
    return 0
  fi
  body="$(mktemp "${TMPDIR:-/tmp}/relay-worktree-cleanup-post.XXXXXX")" || {
    echo "[relay] worktrees ($name): uncleared, but the bus message could not be prepared (no temporary file). The next wake tries again."
    return 0
  }
  # The time of the message is saved BEFORE it is posted, and read back: a file
  # that cannot be written (a full disk) must not mean one text every wake.
  if ! relay_uncleared_save "$alarm_file" "$now"; then
    rm -f "$body"
    echo "[relay] worktrees ($name): uncleared (last cleared: $when), but $alarm_file could not be written, so NO ALARM was posted (it would repeat every wake)."
    return 0
  fi
  printf '%s\n' "ALARM: $slug: $name's finished worktrees have gone more than a day without a finished clean-up. Last cleared: $when. Why: $reason." > "$body"
  out="$(mktemp "${TMPDIR:-/tmp}/relay-worktree-cleanup-out.XXXXXX" 2>/dev/null)" || out=/dev/null
  (cd "$REPO_U" && env -u SPIRALITY_PROJECT SPIRALITY_ACCEPT_UNVERSIONED_MANIFEST=1 \
    RUN_WITH_TIME_LIMIT_POLL=1 RUN_WITH_TIME_LIMIT_GRACE=5 \
    "$REPO_U/scripts/run_with_time_limit.sh" "${RELAY_WORKTREE_CLEANUP_POST_LIMIT_SECONDS:-90}" -- \
    npm run --silent clickup -- bus-post --body-file "$body") >"$out" 2>&1 </dev/null
  status=$?
  rm -f "$body"
  if [ "$status" -ne 0 ]; then
    # The message may have been SAVED before the failure (the 90-second limit, or a
    # read-back that did not match): keep the alarm time then, or every wake texts again.
    if [ "$status" -eq 124 ] || { [ "$out" != /dev/null ] && grep -q "did NOT land intact" "$out" 2>/dev/null; }; then
      echo "[relay] worktrees ($name): uncleared (last cleared: $when), and the ALARM may have landed but could not be confirmed (bus-post exit $status). It is NOT sent again for a day."
    else
      rm -f "$alarm_file" 2>/dev/null
      echo "[relay] worktrees ($name): uncleared (last cleared: $when), and the ALARM did NOT land (bus-post exit $status). The next wake tries again."
    fi
    [ "$out" != /dev/null ] && rm -f "$out"
    return 0
  fi
  [ "$out" != /dev/null ] && rm -f "$out"
  echo "[relay] worktrees ($name): uncleared (last cleared: $when): posted an ALARM on the bus (not again for a day)."
  return 0
}

run_relay_uncleared_check() {
  local flag lines kind a b c stem slug seen=" " f g
  REPO_U="$1" LOG_DIR_U="$2"
  local agents_dir="$3"
  DRY_U="" NOBUS_U=""
  shift 3
  for flag in "$@"; do
    case "$flag" in --dry-run) DRY_U=yes ;; --no-bus) NOBUS_U=yes ;; esac
  done
  if ! lines="$(node "$REPO_U/scripts/lib/wizardRelays.mjs" --agents "$agents_dir" --repo "$REPO_U" --all 2>&1)"; then
    echo "[relay] worktrees (uncleared check): could not list the project relays in $agents_dir: $(printf '%s' "$lines" | tail -1)"
    return 0
  fi
  while IFS=$'\t' read -r kind a b c; do
    case "$kind" in
      project) relay_uncleared_one "$a" "$a" "${c:-$a}" "$b" "" </dev/null ;;
      skipped)
        stem="$(basename "$a" .relay.plist)"
        slug="${stem##*.}"
        seen="$seen$stem "
        relay_uncleared_one "$stem" "$slug" "$stem" "" "$b" </dev/null ;;
    esac
  done <<< "$lines"
  # A plist-named relay no longer skipped (it has its project's name now, or is
  # gone): forget its first-seen and behind times, so a later hiccup starts fresh.
  if [ -z "$DRY_U" ]; then
    for f in "$LOG_DIR_U"/*-relay.worktree-skip-firstseen "$LOG_DIR_U"/*-relay.worktree-skip-behind; do
      [ -e "$f" ] || continue
      g="${f##*/}"; g="${g%%-relay.worktree-skip-*}"
      case "$seen" in *" $g "*) ;; *) rm -f "$f" 2>/dev/null ;; esac
    done
  fi
  return 0
}
