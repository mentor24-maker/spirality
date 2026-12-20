# Sourced, not run: the step both runners (loop_runner.sh, run_relay.sh) take
# right after their timid pull, kept in its own file so
# scripts/lib/trackerRestart.test.mjs can drive it against real scratch
# repositories and a stand-in launchctl.
#
# A pull only replaces files on disk. The tracker server keeps running the
# code it started with until it is restarted, so on 2026-11-06 the Mini's
# tracker had been up since Nov 4 and was missing about 16 merges (SP-150).
# So when a pull moved HEAD and the change touches a file the server loads,
# restart the tracker and check it answers again. "A file the
# server loads" is tracker/, every module it imports from outside it, the
# project config and the package files, worked out from its imports by
# scripts/lib/trackerFiles.mjs so the list cannot drift (the first cut watched
# tracker/ alone and missed merges to lib/ and scripts/).
#
# A project can run a server of its own on the Mini too (a launchd job of the
# same user, named by the manifest's "server" field). The same pull left one
# on old code after two merges on 2026-11-30 (SP-442), so the same step
# restarts it: restart_server_if_changed below, the same logic with the
# manifest's job, port and watched paths in place of the tracker's.
#
# How the tracker is restarted (SP-489): the step asks the running server to
# exit (a TERM signal to the process listening on its port, which runs as the
# same user as the lanes) and launchd's KeepAlive starts it again on the new
# code. Until then it was `launchctl kickstart -k gui/<uid>/...`, which names
# the desktop session's launchd domain: on 2026-12-01 that session crashed
# and took the tracker with it, and a job moved out of the session into the
# `system` domain can only be kickstarted by an administrator, which the
# relay is not. A signal needs neither `sudo` nor the `gui/` domain, so the
# same restart works for the job in either place. The project server keeps
# the kickstart: it is still a desktop-session job.
#
# Nothing project-specific lives here: the caller passes the launchd label
# prefix, the job, the port and the paths, all read from the project config.
# An empty port means the project runs no such server, and the step does
# nothing.

# Beside this file; the walk runs on whatever checkout the caller is in.
TRACKER_FILES_SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/trackerFiles.mjs"

# The tracker's list of files the server loads, one per line, read from the
# checkout as it is now, after the pull. Fails when the walk does.
_tracker_watched_paths() {
  node "$TRACKER_FILES_SCRIPT" "$(pwd)"
}

# A project server's list: the paths its manifest watches, one per line.
_server_watched_paths() {
  [ "${#_SERVER_WATCH[@]}" -gt 0 ] || { echo "the manifest's server field watches no paths"; return 1; }
  printf '%s\n' "${_SERVER_WATCH[@]}"
}

# lsof is in /usr/sbin, which a stripped PATH can leave out.
_lsof() {
  if command -v lsof >/dev/null 2>&1; then lsof "$@"; else /usr/sbin/lsof "$@"; fi
}

# Set by a KICK, which runs in this shell (not a subshell) so they reach the
# wait: _RESTART_WHY is why it failed; _RESTART_ADVICE, when set, is what a
# person should do about that failure, in place of the usual "restart it with
# <hand command>" (which is wrong when there is nothing to stop, or when what
# is on the port is not ours to stop); _RESTART_OLD_PID is the process it
# signalled, and the wait does not ask the port until that one is gone, so
# the old server's answer is never taken for the new one's.
_RESTART_WHY=""
_RESTART_ADVICE=""
_RESTART_OLD_PID=""

# _kick_launchd PREFIX JOB PORT: kickstart a desktop-session job.
_kick_launchd() {
  _RESTART_OLD_PID=""; _RESTART_WHY=""; _RESTART_ADVICE=""
  launchctl kickstart -k "gui/$(id -u)/$1.$2" >/dev/null 2>&1 || { _RESTART_WHY="launchctl kickstart -k gui/$(id -u)/$1.$2 did not succeed"; return 1; }
}

# _kick_tracker_by_signal PREFIX JOB PORT: send TERM to the tracker listening
# on PORT, so launchd's KeepAlive starts it again, whichever domain its job is
# in. Refuses a listener that is not a tracker server (its command line must
# name tracker/server.mjs), so a stranger on the port is never stopped.
_kick_tracker_by_signal() {
  local label="$1.$2" port="$3" pid cmd
  _RESTART_OLD_PID=""; _RESTART_WHY=""; _RESTART_ADVICE=""
  pid="$(_lsof -nP -t -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | head -n 1)"
  if [ -z "$pid" ]; then
    # The tracker is down: there is no process to signal, so a kill command
    # would do nothing. launchd's KeepAlive should be starting it already.
    _RESTART_WHY="nothing was listening on port $port to restart"
    _RESTART_ADVICE="the tracker is down; launchd should already be starting it again, so check the tracker log first. To start it by hand: launchctl kickstart gui/$(id -u)/$label if it is a desktop-session job, or sudo launchctl kickstart system/$label if it is a system service"
    return 1
  fi
  cmd="$(ps -o command= -p "$pid" 2>/dev/null)"
  case "$cmd" in
    *tracker/server.mjs*) ;;
    *)
      # Never advise stopping it: it is not ours, and the tracker cannot
      # start while it holds the port.
      _RESTART_WHY="the process on port $port (pid $pid: ${cmd:-gone}) is not the tracker server, so it was left alone"
      _RESTART_ADVICE="find out what that program is before stopping anything (lsof -nP -iTCP:$port -sTCP:LISTEN); the tracker cannot start again while it holds the port"
      return 1 ;;
  esac
  if ! kill -TERM "$pid" 2>/dev/null; then
    _RESTART_WHY="the signal to the tracker (pid $pid) was refused"
    return 1
  fi
  _RESTART_OLD_PID="$pid"
}

# _restart_job_if_changed NAME OLD NEW PREFIX JOB PORT PROBE LIMIT LOADS LOG LIST KICK HAND
#   NAME   "tracker" or "server": the word every line starts with.
#   PROBE  the path asked on PORT to see the server is up again.
#   LIMIT  seconds to wait for that answer.
#   LOADS  what the watched paths are, for the could-not-tell lines.
#   LOG    where to look when it did not come back.
#   LIST   a function printing the watched paths, one per line.
#   KICK   the function that restarts it, called with PREFIX JOB PORT.
#   HAND   the command a person runs to restart it by hand (a KICK that
#          sets _RESTART_ADVICE replaces it on its RESTART FAILED line).
# The one copy of the logic both steps share: old and new HEAD, "could not
# tell" is never "nothing moved", git diff's exit codes, the bounded wait.
_restart_job_if_changed() {
  local name="$1" old="$2" new="$3" prefix="$4" job="$5" port="$6" probe="$7" limit="$8" loads="$9" log="${10}" list="${11}" kick="${12}" hand="${13}"
  local upper range code waited=0 answer watched
  upper="$(printf '%s' "$name" | tr '[:lower:]' '[:upper:]')"
  # An empty side means git could not say where HEAD was: that is "could not
  # tell", never "nothing moved".
  if [ -z "$old" ] || [ -z "$new" ]; then
    echo "$upper NOT RESTARTED: could not tell where main was before and after the pull (before '${old}', after '${new}') — the server may be running old code; restart it with $hand"
    return 1
  fi
  [ "$old" = "$new" ] && return 0
  range="$(git rev-parse --short "$old" 2>/dev/null)..$(git rev-parse --short "$new" 2>/dev/null)"
  if ! watched="$("$list" 2>&1)" || [ -z "$watched" ]; then
    echo "$upper NOT RESTARTED: could not tell which files $loads (${watched:-no list}) — the server may be running old code; restart it with $hand"
    return 1
  fi
  local -a paths=()
  while IFS= read -r line; do [ -n "$line" ] && paths+=("$line"); done <<< "$watched"
  git diff --quiet "$old" "$new" -- "${paths[@]}" 2>/dev/null
  code=$?
  # --quiet: 0 no change to a watched file, 1 a change, anything else is git
  # failing to compare.
  case "$code" in
    0) return 0 ;;
    1) ;;
    *) echo "$upper NOT RESTARTED: could not tell whether $range touches a file $loads (git diff exit $code) — the server may be running old code; restart it with $hand"; return 1 ;;
  esac
  if [ -z "$prefix" ]; then
    echo "$upper NOT RESTARTED for $range: the project config names no launchdPrefix — the server is running old code"
    return 1
  fi
  if ! "$kick" "$prefix" "$job" "$port"; then
    echo "$upper RESTART FAILED for $range: ${_RESTART_WHY:-the restart did not succeed} — the server may be down or running old code; ${_RESTART_ADVICE:-restart it with $hand}"
    return 1
  fi
  # Any HTTP answer at all means the server is up; curl prints 000 when
  # nothing answered. While the signalled process is still alive, the answer
  # would be the old code's, so the port is not asked yet.
  while :; do
    if [ -z "$_RESTART_OLD_PID" ] || ! kill -0 "$_RESTART_OLD_PID" 2>/dev/null; then
      answer="$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$port$probe" 2>/dev/null || true)"
      if [ -n "$answer" ] && [ "$answer" != "000" ]; then
        echo "$name restarted for $range"
        return 0
      fi
    fi
    [ "$waited" -ge "$limit" ] && break
    sleep 1; waited=$((waited + 1))
  done
  echo "$upper RESTART DID NOT COME BACK for $range: nothing answered on port $port within ${limit}s of $hand — check $log"
  return 1
}

# restart_tracker_if_changed OLD NEW PREFIX PORT
#   OLD, NEW  HEAD before and after the pull.
#   PREFIX    the project's launchdPrefix; the job is <PREFIX>.tracker.
#   PORT      the project's trackerPort; empty = no tracker, nothing to do.
# Prints one line when it restarted (or failed to), nothing when there was
# nothing to do. Returns 0 when nothing needed doing or the restart came back,
# 1 when the restart failed, the server did not answer, or it could not tell.
# Never exits. TRACKER_RESTART_WAIT (seconds, default 20) bounds the wait.
restart_tracker_if_changed() {
  local old="$1" new="$2" prefix="$3" port="$4"
  [ -z "$port" ] && return 0
  # A project's checkout carries the lanes but not the server (it is served
  # from Spirality's): there is nothing here for a pull to make stale.
  [ -f tracker/server.mjs ] || return 0
  # Any HTTP answer at all (/me with no token answers 401) means it is up.
  # The hand command works for the job in the desktop session or the system
  # domain alike: stop the process, launchd starts it again.
  _restart_job_if_changed tracker "$old" "$new" "$prefix" tracker "$port" /me "${TRACKER_RESTART_WAIT:-20}" \
    "the tracker server loads" "the tracker log" _tracker_watched_paths \
    _kick_tracker_by_signal "kill \$(lsof -nP -t -iTCP:$port -sTCP:LISTEN)"
}

# restart_server_if_changed OLD NEW PREFIX JOB PORT [WATCH...]
#   OLD, NEW  HEAD before and after the pull.
#   PREFIX    the project's launchdPrefix; the job is <PREFIX>.<JOB>.
#   JOB, PORT the manifest's server.job and server.port; either empty = the
#             project names no server, nothing to do.
#   WATCH     the manifest's server.watch: the paths whose change needs a
#             restart. None given with a job named is "could not tell".
# The same lines, returns and promises as restart_tracker_if_changed, each
# starting "server" or "SERVER". SERVER_RESTART_WAIT (seconds, default 20)
# bounds the wait for any HTTP answer on the port.
restart_server_if_changed() {
  local old="$1" new="$2" prefix="$3" job="$4" port="$5"
  { [ -z "$job" ] || [ -z "$port" ]; } && return 0
  shift 5
  local -a _SERVER_WATCH=("$@")
  _restart_job_if_changed server "$old" "$new" "$prefix" "$job" "$port" / "${SERVER_RESTART_WAIT:-20}" \
    "the project's server watches" "the server's own log" _server_watched_paths \
    _kick_launchd "launchctl kickstart -k gui/$(id -u)/$prefix.$job"
}

# restart_server_now PREFIX JOB PORT [--dry-run]   (SP-628)
# A project's own server restarted on request, not after a pull: a new key in
# Doppler changes no file, so nothing else restarts it (CAS-262, 2026-12-17: a
# lane put the restart on Dane's card). Only the job the manifest names is
# ever restarted: the caller passes the manifest's server.job and server.port
# and there is no other way in. Proof is a new process on the port that
# answers; the line printed names when it started, in Mountain time.
# Returns 0 restarted and proven (or dry run), 1 any failure (the line says
# what), 2 the project names no server (nothing done). Never exits.
# SERVER_RESTART_WAIT (seconds, default 20) bounds the wait.
_port_pid() { _lsof -nP -t -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | head -n 1; }

# A process's start time as Mountain time, or "unknown".
_started_at() {
  local out
  out="$(TZ=America/Denver ps -o lstart= -p "$1" 2>/dev/null | sed 's/^ *//')"
  [ -n "$out" ] && printf '%s MT' "$out" || printf 'unknown'
}

restart_server_now() {
  local prefix="$1" job="$2" port="$3" mode="${4:-}" old new waited=0 limit="${SERVER_RESTART_WAIT:-20}" answer
  if [ -z "$job" ] || [ -z "$port" ]; then
    echo "server NOT RESTARTED: the project config names no server (no server job and port), so there is nothing to restart"
    return 2
  fi
  if [ -z "$prefix" ]; then
    echo "SERVER NOT RESTARTED: the project config names no launchdPrefix"
    return 1
  fi
  old="$(_port_pid "$port")"
  if [ "$mode" = "--dry-run" ]; then
    if [ -n "$old" ]; then
      echo "dry run: would restart $prefix.$job (port $port, pid $old, running since $(_started_at "$old")); nothing was restarted"
    else
      echo "dry run: would restart $prefix.$job (port $port); nothing is listening on the port now; nothing was restarted"
    fi
    return 0
  fi
  if ! _kick_launchd "$prefix" "$job" "$port"; then
    echo "SERVER RESTART FAILED: ${_RESTART_WHY}"
    return 1
  fi
  while :; do
    new="$(_port_pid "$port")"
    if [ -n "$new" ] && [ "$new" != "$old" ]; then
      answer="$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$port/" 2>/dev/null || true)"
      if [ -n "$answer" ] && [ "$answer" != "000" ]; then
        echo "server restarted: $prefix.$job is a new process (pid $new) on port $port, started $(_started_at "$new")"
        return 0
      fi
    fi
    [ "$waited" -ge "$limit" ] && break
    sleep 1; waited=$((waited + 1))
  done
  if [ -n "$new" ] && [ "$new" = "$old" ]; then
    echo "SERVER RESTART DID NOT TAKE: pid $old is still the process on port $port after ${limit}s, so it is still running the old code"
  else
    echo "SERVER RESTART DID NOT COME BACK: nothing answered on port $port within ${limit}s of the restart of $prefix.$job; check the server's own log"
  fi
  return 1
}
