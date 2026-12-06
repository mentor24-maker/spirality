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

# _stale_git_lock_running_git: prints "<pid>" of a running git process whose
# working folder is the checkout (or a folder inside it); prints nothing if
# none; prints "?<reason>" when it could not tell (ps or lsof missing or
# failing). "Could not check" is never "none found": the caller leaves the lock.
_stale_git_lock_running_git() {
  local root="$1" pids pid cwd root_lc state
  # macOS folders are not case-sensitive: a path spelled with other capitals
  # than the disk's still names the same folder, so compare in lower case.
  root_lc="$(printf '%s' "$root" | tr '[:upper:]' '[:lower:]')"
  command -v ps >/dev/null 2>&1 || { echo "?ps not found"; return 0; }
  command -v lsof >/dev/null 2>&1 || { echo "?lsof not found"; return 0; }
  # comm is the full program path on macOS and may hold spaces (a git bundled
  # in "GitHub Desktop.app"): take everything after the pid, then the last part.
  pids="$(ps -axo pid=,comm= 2>/dev/null | awk '{ p = $1; $1 = ""; sub(/^ +/, ""); n = $0; sub(/.*\//, "", n); if (n == "git") print p }'; [ "${PIPESTATUS[0]}" -eq 0 ])" \
    || { echo "?ps failed"; return 0; }
  for pid in $pids; do
    cwd="$(lsof -a -d cwd -p "$pid" -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1)"
    if [ -z "$cwd" ]; then
      # No answer for this pid: gone since ps ran (fine), or lsof cannot read it (not fine).
      # `kill -0` is no test: another user's git answers "not permitted" too.
      # ps -p tells: no such pid is gone, and so is a zombie (a dead git its
      # parent has not reaped has no working folder to read and holds no lock).
      state="$(ps -o stat= -p "$pid" 2>/dev/null)" || continue
      case "$state" in *Z*) continue ;; esac
      echo "?lsof could not read git pid $pid"; return 0
    fi
    cwd="$(printf '%s' "$cwd" | tr '[:upper:]' '[:lower:]')"
    case "$cwd" in
      "$root_lc"|"$root_lc"/*) echo "$pid"; return 0 ;;
    esac
  done
  return 0
}

# clear_stale_index_lock <checkout>: prints one line when a lock was there
# (cleared or left, and why); prints nothing when there is no lock. Returns 0
# when no lock is left in the way, 1 when one still is. Never exits.
clear_stale_index_lock() {
  local dir lock minutes when pid tree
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
  case "$pid" in
    "?"*)
      echo "left .git/index.lock in place: could not check for a running git (${pid#?})"
      return 1 ;;
  esac
  if [ -n "$pid" ]; then
    echo "left .git/index.lock in place: a git process (pid $pid) is running here"
    return 1
  fi
  # A failed status prints nothing too: only a status that ran may say "clean".
  tree="$(git -C "$dir" status --porcelain 2>/dev/null)" || {
    echo "left .git/index.lock in place: could not check the working tree"
    return 1
  }
  if [ -n "$tree" ]; then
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
