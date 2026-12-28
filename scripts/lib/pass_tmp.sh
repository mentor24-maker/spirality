# Sourced, not run: one temporary folder per loop pass (SP-810), kept in its
# own file so scripts/lib/passTmp.test.mjs can drive it against real folders
# and real programs.
#
# Why: passes named scratch folders as they liked under /tmp
# (/tmp/<id>-attachments, browser profiles, screenshots, preview copies), so
# nothing could tell who made one or when it was finished with. On 2026-12-27
# /private/tmp held 16 GB, about 8 GB of it from one day, and the Mini ran
# down to 0.7 GB free.
#
# The runner makes one folder per pass under one parent, named for the lane,
# skill and pass, hands it to the pass as TMPDIR and LOOP_PASS_TMP, and
# deletes it when the pass ends however it ended (finished, failed, time
# limit). A folder a program still uses stays, one line says which program,
# and the next pass of that lane tries again.
#
# Works in the macOS bash 3.2 (plain loops and case only). The parent
# is a short path on purpose: a Unix socket's path may not pass about 100
# characters on macOS, and the default TMPDIR (/var/folders/...) is already
# 50 of them.

# The boot and start-time helpers the lane locks use (SP-407): a recorded
# process number counts only while it is the very process that was recorded.
if ! declare -F process_started >/dev/null 2>&1; then
  # shellcheck source=lock_holder.sh
  source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lock_holder.sh"
fi

# pass_tmp_record <file> <pid>...: appends "pid boot started" lines for each
# pid, so a later pass can tell the recorded process from an unrelated one
# that was given the same number.
pass_tmp_record() {
  local f="$1" p; shift
  for p in "$@"; do
    case "$p" in ''|*[!0-9]*) continue ;; esac
    printf '%s|%s|%s\n' "$p" "$(current_boot)" "$(process_started "$p")" >> "$f" 2>/dev/null
  done
}

# pass_tmp_parent: the one folder every pass folder lives in (one per user).
pass_tmp_parent() {
  printf '%s\n' "${LOOP_PASS_TMP_PARENT:-/tmp/loop-pass-$(id -u)}"
}

# pass_tmp_make <lane> <skill>: makes this pass's folder and sets PASS_TMP.
# Returns 1 with PASS_TMP empty (and one line on stderr) when it cannot.
pass_tmp_make() {
  local parent
  PASS_TMP=""
  parent="$(pass_tmp_parent)"
  if ! mkdir -p "$parent" 2>/dev/null || ! chmod 700 "$parent" 2>/dev/null; then
    echo "pass folder: could not make $parent" >&2
    return 1
  fi
  PASS_TMP="$(mktemp -d "$parent/$1-$2.XXXXXX" 2>/dev/null)" || PASS_TMP=""
  if [ -z "$PASS_TMP" ]; then
    echo "pass folder: could not make a folder in $parent" >&2
    return 1
  fi
  # The runner that made it, so a later pass can tell a live pass from a dead one.
  pass_tmp_record "$PASS_TMP/.owner" "$$"
}

# _pass_tmp_lsof <out> <err> <lsof args...>: runs lsof into the two files with
# the time limit LOOP_PASS_TMP_LSOF_SECONDS (default 120). Returns 0 when it
# finished with nothing on stderr and an exit of 0 or 1 (1 is "found nothing"),
# 2 when it cannot tell (printed an error, exited above 1, or ran past the
# limit and was killed without being waited on, so one stuck in the kernel
# cannot hold the lane).
_pass_tmp_lsof() {
  local out="$1" err="$2" lpid waited=0 limit tenths rc
  shift 2
  lsof "$@" > "$out" 2> "$err" < /dev/null &
  lpid=$!
  limit="${LOOP_PASS_TMP_LSOF_SECONDS:-120}"
  case "$limit" in ''|*[!0-9]*) limit=120 ;; esac
  tenths=$((limit * 10))
  while kill -0 "$lpid" 2>/dev/null; do
    if [ "$waited" -ge "$tenths" ]; then
      kill -9 "$lpid" 2>/dev/null
      return 2
    fi
    sleep 0.1
    waited=$((waited + 1))
  done
  wait "$lpid" 2>/dev/null; rc=$?
  if [ -s "$err" ] || [ "$rc" -gt 1 ]; then return 2; fi
  return 0
}

# pass_tmp_users <dir>: one "name(pid)" per program still using the folder
# (an open file, a working folder inside it, or a Unix socket whose path is in
# it), nothing when none. Returns 2 when it cannot tell (no lsof, lsof printed
# an error, or lsof ran past LOOP_PASS_TMP_LSOF_SECONDS), and the folder is
# then kept, never deleted. lsof also exits 1 when it simply finds nothing, so
# an error is read from what it prints on stderr, not from its exit code alone.
# `lsof +D` does not list a socket that is the only thing a program holds in
# the folder (macOS), so `lsof -U` is read too, for the folder's path in both
# its /tmp and /private/tmp forms (SP-810 review).
pass_tmp_users() {
  local dir="$1" parent out err pid="" name="" line list="" alt
  command -v lsof >/dev/null 2>&1 || return 2
  parent="$(pass_tmp_parent)"
  mkdir -p "$parent" 2>/dev/null
  out="$(mktemp "$parent/.lsof-out.XXXXXX" 2>/dev/null)" || return 2
  err="$(mktemp "$parent/.lsof-err.XXXXXX" 2>/dev/null)" || { rm -f "$out"; return 2; }
  if ! _pass_tmp_lsof "$out" "$err" -F pc +D "$dir"; then rm -f "$out" "$err"; return 2; fi
  while IFS= read -r line; do
    case "$line" in
      p*) pid="${line#p}" ;;
      c*) name="${line#c}"; [ "$pid" = "$$" ] || list="$list$name($pid)"$'\n' ;;
    esac
  done < "$out"
  if ! _pass_tmp_lsof "$out" "$err" -U -F pcn; then rm -f "$out" "$err"; return 2; fi
  case "$dir" in
    /private/tmp/*) alt="${dir#/private}" ;;
    /tmp/*) alt="/private$dir" ;;
    *) alt="$dir" ;;
  esac
  pid=""; name=""
  while IFS= read -r line; do
    case "$line" in
      p*) pid="${line#p}" ;;
      c*) name="${line#c}" ;;
      n"$dir"|n"$dir"/*|n"$alt"|n"$alt"/*) [ "$pid" = "$$" ] || list="$list$name($pid)"$'\n' ;;
    esac
  done < "$out"
  rm -f "$out" "$err"
  printf '%s' "$list" | sort -u | tr '\n' ' ' | sed 's/ *$//'
  return 0
}

# pass_tmp_remove <dir>: deletes the folder unless a program uses it. Prints
# one line saying what happened. Returns 0 removed or already gone, 3 kept
# because in use, 1 deletion failed, 2 could not tell (kept).
pass_tmp_remove() {
  local dir="$1" users rc
  [ -n "$dir" ] && [ -d "$dir" ] || return 0
  case "$dir" in "$(pass_tmp_parent)"/?*) ;; *) echo "pass folder: refused to delete $dir, it is not under $(pass_tmp_parent)"; return 1 ;; esac
  # A subfolder the pass made unreadable (mode 000) or read-only (mode 555)
  # would make lsof warn and rm fail on every later pass. Deleting a file needs
  # write permission on its folder, not on the file, so only FOLDERS get the
  # owner's permissions back: a file's mode is never touched, because a local
  # git clone's object files are hard links shared with the original
  # repository. One folder at a time, so a folder is opened before its
  # children are looked at.
  find "$dir" -type d ! -perm -700 -exec chmod u+rwx {} \; 2>/dev/null
  users="$(pass_tmp_users "$dir")"; rc=$?
  if [ "$rc" -eq 2 ]; then
    echo "pass folder $dir kept: lsof is missing, failed or timed out, so it cannot tell whether a program still uses it"
    return 2
  fi
  if [ -n "$users" ]; then
    echo "pass folder $dir kept: still used by $users; the next pass of this lane tries again"
    return 3
  fi
  if rm -rf "$dir" 2>/dev/null && [ ! -e "$dir" ]; then
    echo "pass folder $dir removed"
    return 0
  fi
  echo "pass folder $dir COULD NOT BE REMOVED; the next pass of this lane tries again"
  return 1
}

# pass_tmp_alive <dir>: returns 0, and sets PASS_TMP_ALIVE_PID, when a process
# the folder's pass recorded is still running: the runner that made it (.owner)
# or a pass program the runner left behind when it was stopped (.pids).
pass_tmp_alive() {
  local f line p b st now
  PASS_TMP_ALIVE_PID=""
  now="$(current_boot)"
  for f in "$1/.owner" "$1/.pids"; do
    [ -f "$f" ] || continue
    while IFS= read -r line || [ -n "$line" ]; do
      p="${line%%|*}"
      case "$p" in ''|*[!0-9]*) continue ;; esac
      [ "$p" = "$$" ] && continue
      kill -0 "$p" 2>/dev/null || continue
      b=""; st=""
      case "$line" in *"|"*) line="${line#*|}"; b="${line%%|*}"; st="${line#*|}" ;; esac
      # Written on another boot, or the number now belongs to another program.
      if [ -n "$b" ] && [ -n "$now" ] && [ "$b" != "$now" ]; then continue; fi
      if [ -n "$st" ] && [ "$st" != "$(process_started "$p")" ]; then continue; fi
      PASS_TMP_ALIVE_PID="$p"; return 0
    done < "$f"
  done
  return 1
}

# pass_tmp_exit_remove <dir>: for the runner's exit trap. A stop signal to the
# runner alone runs the trap while its pass program is still going, and that
# program must not find its folder gone. So when the runner still has child
# processes, the folder stays, their pids are written beside it (.pids) and
# the next pass's clear-up removes it once they are gone. When pgrep is
# missing it cannot tell and keeps the folder. Never fails.
pass_tmp_exit_remove() {
  local dir="$1" kids kf
  [ -n "$dir" ] && [ -d "$dir" ] || return 0
  if ! command -v pgrep >/dev/null 2>&1; then
    echo "pass folder $dir kept: pgrep is missing, so it cannot tell whether the pass is still running"
    return 0
  fi
  # pgrep writes to a file from this shell, not through a $(...) subshell:
  # Linux's pgrep lists the subshell itself as a child (SP-810 review).
  kf="$dir/.kids"
  pgrep -P "$$" > "$kf" 2>/dev/null
  kids="$(tr '\n' ' ' < "$kf" 2>/dev/null)"
  rm -f "$kf"
  if [ -n "${kids// /}" ]; then
    # shellcheck disable=SC2086
    pass_tmp_record "$dir/.pids" $kids
    echo "pass folder $dir kept: the runner stopped while its pass (pid ${kids% }) is still running; the next pass of this lane clears it once that ends"
    return 0
  fi
  pass_tmp_remove "$dir" || true
  return 0
}

# pass_tmp_clear_stale <lane> <skill> [keep-dir]: removes this lane's own
# folders a pass that died left (never another lane's, never keep-dir), one
# line each. Returns 0 always: it never fails the runner.
pass_tmp_clear_stale() {
  local parent d
  parent="$(pass_tmp_parent)"
  [ -d "$parent" ] || return 0
  for d in "$parent/$1-$2."*; do
    [ -d "$d" ] || continue
    [ "$d" = "${3:-}" ] && continue
    if pass_tmp_alive "$d"; then
      echo "pass folder $d kept: its pass (pid $PASS_TMP_ALIVE_PID) is still running"
      continue
    fi
    pass_tmp_remove "$d" || true
  done
  return 0
}
