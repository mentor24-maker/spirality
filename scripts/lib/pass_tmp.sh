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
}

# pass_tmp_users <dir>: one "name(pid)" per program still using the folder
# (an open file or a working folder inside it), nothing when none. Returns 2
# when it cannot tell (no lsof), and the folder is then kept, never deleted.
pass_tmp_users() {
  local out pid="" name=""
  command -v lsof >/dev/null 2>&1 || return 2
  out="$(lsof -F pc +D "$1" 2>/dev/null < /dev/null)"
  while IFS= read -r line; do
    case "$line" in
      p*) pid="${line#p}" ;;
      c*) name="${line#c}"; [ "$pid" = "$$" ] || echo "$name($pid)" ;;
    esac
  done <<< "$out" | sort -u | tr '\n' ' ' | sed 's/ *$//'
  return 0
}

# pass_tmp_remove <dir>: deletes the folder unless a program uses it. Prints
# one line saying what happened. Returns 0 removed or already gone, 3 kept
# because in use, 1 deletion failed, 2 could not tell (kept).
pass_tmp_remove() {
  local dir="$1" users rc
  [ -n "$dir" ] && [ -d "$dir" ] || return 0
  case "$dir" in "$(pass_tmp_parent)"/?*) ;; *) echo "pass folder: refused to delete $dir, it is not under $(pass_tmp_parent)"; return 1 ;; esac
  users="$(pass_tmp_users "$dir")"; rc=$?
  if [ "$rc" -eq 2 ]; then
    echo "pass folder $dir kept: lsof is missing, so it cannot tell whether a program still uses it"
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
    pass_tmp_remove "$d" || true
  done
  return 0
}
