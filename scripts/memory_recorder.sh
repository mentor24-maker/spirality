#!/bin/bash
# memory_recorder.sh — one reading of the Mini's memory, appended to a log
# that keeps about the last day (SP-523, step 5 of docs/MINI_CRASHES.md).
#
#   memory_recorder.sh <readings-file>
#
# The Mini froze and restarted itself three times in ten days, and nothing
# recorded the minute before. The memory recorder's launch agent
# (scripts/install_loop_runner.sh) runs this every 60 seconds. Each run
# appends ONE block to <readings-file>:
#
#   === 2026-12-06 18:30:01 MST | up 3 days, 2:11
#   --- memory_pressure / vm_stat / sysctl vm.swapusage / kern.memorystatus_level
#   --- the 10 biggest processes by memory
#   --- processes in disk wait (state U)
#
# Read the minutes before a crash with:  tail -n 120 <readings-file>
#
# SURVIVES A CRASH. The block is appended in one write, the file is closed
# when the write ends, and `sync` asks the disk to take it before this exits,
# so a block written before a freeze is still there after the restart.
#
# NEVER FILLS THE DISK. The file is a plain-text name that is not `*.log`, so
# the nightly log trim (lib/logTrim.mjs) leaves it alone; this script keeps it
# short itself. Past MEMORY_RECORDER_MAX_BLOCKS (default 1440, one day) plus a
# small slack, the oldest blocks are dropped; past MEMORY_RECORDER_MAX_BYTES
# (default 20 MB) the oldest blocks are dropped until it fits. The slack means
# the rewrite happens once an hour, not every minute.
#
# NEVER PILES UP. A machine short of memory is the one most likely to make
# `ps` slow; a second copy running over a stuck first would add load. A run
# that finds a younger-than-5-minutes lock exits 0 having done nothing.
#
# Plain bash and the macOS tools; no Claude, no network, nothing project-
# specific (CLAUDE.md engineering rule 2): the file's path is the one argument.
set -u
if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: memory_recorder.sh <readings-file>" >&2
  exit 2
fi
OUT="$1"
MAX_BLOCKS="${MEMORY_RECORDER_MAX_BLOCKS:-1440}"
MAX_BYTES="${MEMORY_RECORDER_MAX_BYTES:-20971520}"
# A cap above 20 MB would break the rule that this log never passes it.
[ "$MAX_BYTES" -gt 20971520 ] 2>/dev/null && MAX_BYTES=20971520
SLACK=60

mkdir -p "$(dirname "$OUT")" || { echo "memory_recorder: cannot make the folder for $OUT" >&2; exit 1; }

LOCK="$OUT.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  # Held. A lock older than 5 minutes is a dead run's: take it over.
  if [ -n "$(find "$LOCK" -maxdepth 0 -mmin +5 2>/dev/null)" ]; then
    rmdir "$LOCK" 2>/dev/null
    mkdir "$LOCK" 2>/dev/null || exit 0
  else
    exit 0
  fi
fi
trap 'rmdir "$LOCK" 2>/dev/null' EXIT

# run NAME CMD...: the command's output under its own line; a missing or
# failing command is said, never fatal.
run() {
  local name="$1"; shift
  echo "--- $name"
  if command -v "$1" >/dev/null 2>&1; then
    "$@" 2>&1 || echo "(exit $?)"
  else
    echo "(no such command: $1)"
  fi
}

BLOCK="$(
  echo "=== $(TZ=America/Denver date '+%Y-%m-%d %H:%M:%S %Z') | $(uptime 2>/dev/null | sed -E 's/^.* up +//; s/, +[0-9]+ users?.*$//')"
  run "memory_pressure" memory_pressure
  run "vm_stat" vm_stat
  run "sysctl vm.swapusage" sysctl vm.swapusage
  run "sysctl kern.memorystatus_level" sysctl -n kern.memorystatus_level
  echo "--- the 10 biggest processes by memory (pid state rss-KB vsz-KB command)"
  ps -axm -o pid=,state=,rss=,vsz=,comm= 2>&1 | head -10
  echo "--- processes in disk wait (state U): pid state elapsed command"
  ps -ax -o pid=,state=,etime=,comm= 2>&1 | awk '$2 ~ /^U/' || true
)"

printf '%s\n' "$BLOCK" >> "$OUT" || { echo "memory_recorder: could not write $OUT" >&2; exit 1; }

# Keep the newest blocks: drop the oldest ones above the count, then above the size.
count="$(grep -c '^=== ' "$OUT" 2>/dev/null || echo 0)"
if [ "$count" -gt $(( MAX_BLOCKS + SLACK )) ]; then
  drop=$(( count - MAX_BLOCKS ))
  awk -v drop="$drop" '/^=== / { n++ } n > drop' "$OUT" > "$OUT.tmp" && mv "$OUT.tmp" "$OUT"
fi
size="$(wc -c < "$OUT" | tr -d ' ')"
if [ "${size:-0}" -gt "$MAX_BYTES" ]; then
  # The newest MAX_BYTES, cut forward to the first whole block.
  tail -c "$MAX_BYTES" "$OUT" | awk '/^=== / { on = 1 } on' > "$OUT.tmp" && mv "$OUT.tmp" "$OUT"
fi

sync
exit 0
