# Sourced, not run: the step both runners (loop_runner.sh, run_relay.sh) take
# between their clean-tree check and `git pull --ff-only`, kept in its own file
# so scripts/lib/staleGitLock.test.mjs can drive it against real scratch
# repositories and both runners judge a lock by one rule (SP-515).
#
# A git process that crashes can leave <checkout>/.git/index.lock behind. On
# 12/6 one did at 7:32 AM, and every pull after it was refused ("Unable to
# create '.git/index.lock': File exists") until a person deleted the file.
#
# The lock is removed only when ALL of these hold; otherwise nothing changes
# and one line says which condition failed:
#   1. the file is empty (a running git writes nothing into it either, but a
#      non-empty one is something else's and not ours to judge);
#   2. it is older than STALE_GIT_LOCK_MINUTES (default 10);
#   3. no running git process has that checkout as its working folder;
#   4. the working tree is clean (the callers check this before the pull; it
#      is checked again here so the helper is safe alone).
# Only the checkout's own .git/index.lock is ever touched, never any other lock.

# _stale_git_lock_when: the lock's change time, in Mountain time ("7:32 AM").
_stale_git_lock_when() {
  local mtime
  # GNU stat first: BSD stat refuses -c, but GNU stat reads -f as "filesystem
  # status" and exits 0 with text, so the BSD form goes second and the result
  # must be all digits.
  mtime="$(stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null)"
  case "$mtime" in ''|*[!0-9]*) return 1 ;; esac
  TZ=America/Denver date -r "$mtime" "+%-I:%M %p" 2>/dev/null \
    || TZ=America/Denver date -d "@$mtime" "+%-I:%M %p" 2>/dev/null
}

# _stale_git_lock_running_git: prints the pid of a running git process whose
# working folder is the checkout (or a folder inside it); prints nothing if none.
_stale_git_lock_running_git() {
  local root="$1" pid cwd
  while read -r pid; do
    [ -n "$pid" ] || continue
    cwd="$(lsof -a -d cwd -p "$pid" -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1)"
    case "$cwd" in
      "$root"|"$root"/*) echo "$pid"; return 0 ;;
    esac
  done < <(ps -axo pid=,comm= 2>/dev/null | awk '{ n = $2; sub(/.*\//, "", n); if (n == "git") print $1 }')
  return 0
}

# clear_stale_index_lock <checkout>: prints one line when a lock was there
# (cleared or left, and why); prints nothing when there is no lock. Returns 0
# when no lock is left in the way, 1 when one still is. Never exits.
clear_stale_index_lock() {
  local dir lock minutes when pid
  dir="$(cd "${1:-.}" 2>/dev/null && pwd -P)" || return 0
  lock="$dir/.git/index.lock"
  [ -e "$lock" ] || return 0
  minutes="${STALE_GIT_LOCK_MINUTES:-10}"
  if [ -s "$lock" ]; then
    echo "left .git/index.lock in place: it is not empty"
    return 1
  fi
  if [ -z "$(find "$lock" -mmin "+$minutes" 2>/dev/null)" ]; then
    echo "left .git/index.lock in place: it is newer than $minutes minutes"
    return 1
  fi
  pid="$(_stale_git_lock_running_git "$dir")"
  if [ -n "$pid" ]; then
    echo "left .git/index.lock in place: a git process (pid $pid) is running here"
    return 1
  fi
  if [ -n "$(git -C "$dir" status --porcelain 2>/dev/null)" ]; then
    echo "left .git/index.lock in place: the working tree is not clean"
    return 1
  fi
  when="$(_stale_git_lock_when "$lock")"
  if rm -f "$lock" 2>/dev/null && [ ! -e "$lock" ]; then
    echo "cleared a stale .git/index.lock (empty, from ${when:-an unknown time}, no git running here) — pulling"
    return 0
  fi
  echo "left .git/index.lock in place: it could not be removed"
  return 1
}
