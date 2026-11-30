# Sourced, not run: the step both runners (loop_runner.sh, run_relay.sh) take
# right after their timid pull, kept in its own file so
# scripts/lib/trackerRestart.test.mjs can drive it against real scratch
# repositories and a stand-in launchctl.
#
# A pull only replaces files on disk. The tracker server keeps running the
# code it started with until it is restarted, so on 2026-11-06 the Mini's
# tracker had been up since Nov 4 and was missing about 16 merges (SP-150).
# So when a pull moved HEAD and the change touches a file the server loads,
# restart the tracker's launchd job and check it answers again. "A file the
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

# _restart_job_if_changed NAME OLD NEW PREFIX JOB PORT PROBE LIMIT LOADS LOG LIST
#   NAME   "tracker" or "server": the word every line starts with.
#   PROBE  the path asked on PORT to see the server is up again.
#   LIMIT  seconds to wait for that answer.
#   LOADS  what the watched paths are, for the could-not-tell lines.
#   LOG    where to look when it did not come back.
#   LIST   a function printing the watched paths, one per line.
# The one copy of the logic both steps share: old and new HEAD, "could not
# tell" is never "nothing moved", git diff's exit codes, the bounded wait.
_restart_job_if_changed() {
  local name="$1" old="$2" new="$3" prefix="$4" job="$5" port="$6" probe="$7" limit="$8" loads="$9" log="${10}" list="${11}"
  local upper range code waited=0 answer watched
  upper="$(printf '%s' "$name" | tr '[:lower:]' '[:upper:]')"
  local hand="launchctl kickstart -k gui/$(id -u)/$prefix.$job"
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
  if ! launchctl kickstart -k "gui/$(id -u)/$prefix.$job" >/dev/null 2>&1; then
    echo "$upper RESTART FAILED for $range: $hand did not succeed — the server may be down or running old code"
    return 1
  fi
  # Any HTTP answer at all means the server is up; curl prints 000 when
  # nothing answered.
  while :; do
    answer="$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$port$probe" 2>/dev/null || true)"
    if [ -n "$answer" ] && [ "$answer" != "000" ]; then
      echo "$name restarted for $range"
      return 0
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
  _restart_job_if_changed tracker "$old" "$new" "$prefix" tracker "$port" /me "${TRACKER_RESTART_WAIT:-20}" \
    "the tracker server loads" "the tracker log" _tracker_watched_paths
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
    "the project's server watches" "the server's own log" _server_watched_paths
}
