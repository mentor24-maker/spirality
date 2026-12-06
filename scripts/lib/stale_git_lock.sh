# Sourced, not run: the step both runners (loop_runner.sh, run_relay.sh) take
# between their clean-tree check and `git pull --ff-only`, kept in its own file
# so scripts/lib/staleGitLock.test.mjs can drive it against real scratch
# repositories and both runners judge a lock by one rule (SP-515).
#
# A git process that crashes leaves its .git/index.lock behind, and git refuses
# every later pull with "Unable to create '.git/index.lock': File exists". On
# 12/6 a lock from 7:32 AM kept Phoebe's relay on stale code for hours, until a
# person deleted the file. Nothing running will ever remove it, so when it is
# plainly abandoned the runner does.
#
# Only the main checkout's index.lock, and only when ALL of these hold:
#   1. the file is empty (a real writer's lock is empty too, but see 2 and 3);
#   2. it is older than STALE_GIT_LOCK_MINUTES (default 10);
#   3. no git process has that checkout as its working folder (found with lsof;
#      if lsof cannot tell, the lock stays);
#   4. the tree is clean: the callers check `git status --porcelain` first.
# Anything less certain changes nothing and says which condition failed.

# stale_git_lock_when EPOCH: the time in Mountain time, "7:32 AM".
stale_git_lock_when() {
  TZ=America/Denver date -r "$1" "+%-I:%M %p" 2>/dev/null \
    || TZ=America/Denver date -d "@$1" "+%-I:%M %p" 2>/dev/null \
    || echo "an unknown time"
}

# clear_stale_index_lock CHECKOUT: prints one line when it removed the lock or
# left one in place (and why); prints nothing when there is no lock. Returns 0
# when it removed the lock, 1 when a lock is still there, 2 when there was
# none. Never exits.
clear_stale_index_lock() {
  local checkout="$1" lock size mtime now minutes age holders when
  [ -n "$checkout" ] || return 2
  lock="$checkout/.git/index.lock"
  [ -e "$lock" ] || return 2
  minutes="${STALE_GIT_LOCK_MINUTES:-10}"
  case "$minutes" in ""|*[!0-9]*) minutes=10 ;; esac

  size="$(wc -c < "$lock" 2>/dev/null | tr -d ' ')"
  if [ "$size" != "0" ]; then
    echo "left .git/index.lock in place: it is not empty (${size:-unknown} bytes), so it may be in use"
    return 1
  fi

  mtime="$(stat -f %m "$lock" 2>/dev/null || stat -c %Y "$lock" 2>/dev/null)"
  case "$mtime" in ""|*[!0-9]*)
    echo "left .git/index.lock in place: its age could not be read"
    return 1 ;;
  esac
  now="$(date +%s)"
  age=$((now - mtime))
  if [ "$age" -lt $((minutes * 60)) ]; then
    echo "left .git/index.lock in place: it is only $((age / 60)) minute(s) old (clears after $minutes)"
    return 1
  fi

  if ! command -v lsof >/dev/null 2>&1; then
    echo "left .git/index.lock in place: lsof is not available to tell whether git is running here"
    return 1
  fi
  # Every process whose command starts "git" and its working folder, as
  # "p<pid>" then "n<folder>" lines. The folder is matched as the checkout or
  # anything under it.
  local real
  real="$(cd "$checkout" 2>/dev/null && pwd -P)" || real="$checkout"
  holders="$(lsof -a -d cwd -c git -Fpn 2>/dev/null | awk -v dir="$real" '
    /^p/ { pid = substr($0, 2); next }
    /^n/ { p = substr($0, 2); if (p == dir || index(p, dir "/") == 1) { print pid; exit } }
  ')"
  if [ -n "$holders" ]; then
    echo "left .git/index.lock in place: a git process (pid $holders) is running here"
    return 1
  fi

  when="$(stale_git_lock_when "$mtime")"
  if rm -f "$lock" 2>/dev/null && [ ! -e "$lock" ]; then
    echo "cleared a stale .git/index.lock (empty, from $when, no git running here) — pulling"
    return 0
  fi
  echo "left .git/index.lock in place: it could not be removed"
  return 1
}
