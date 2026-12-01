#!/bin/bash
# run_backup.sh — the nightly tracker backup, with its failure said on the
# bus (SP-453). The backup job's launch agent (scripts/install_loop_runner.sh)
# runs this instead of tracker/backup.mjs directly.
#
#   run_backup.sh <node> <job> <log> <stamp-file>
#
# Runs `<node> tracker/backup.mjs` (its lines go to stdout and stderr, which
# launchd writes to <log>), then hands its exit to report_lane_pass
# (scripts/lib/lane_failure.sh), the same report a lane's failed pass gets:
# a non-zero exit ("backup FAILED" or "off-Mini copy FAILED") posts one
# `ALARM:` with the end of <log>, at most once every 6 hours; an exit of 0
# clears <stamp-file>, so the next failure is said at once.
#
# The job always exits with the backup's own code: the report never changes
# it, and a report that did not land is one line in <log> saying so.
#
# KNOWN RESIDUAL, BY DESIGN: the report shares the backup's own dependencies
# (node, Doppler, the network). The heartbeat's stale off-Mini copy warning
# and the outside check-in catch what this cannot.
set -u
if [ "$#" -ne 4 ]; then
  echo "usage: run_backup.sh <node> <job> <log> <stamp-file>" >&2
  exit 2
fi
# <job> is the installer's name for the backup job: the name on the bus and
# in its stamp file (lib/watchdogPosts.js failureStampFile).
NODE="$1" JOB="$2" LOG="$3" STAMP="$4"
REPO="$(cd "$(dirname "$0")/.." && pwd)"

"$NODE" --disable-warning=ExperimentalWarning "$REPO/tracker/backup.mjs"
CODE=$?

# The report signs in to the tracker as the relay, a machine seat (the relay
# owns the off-Mini watch too: heartbeat.mjs). With no TRACKER_TOKEN_NAME the
# door would fall back to the hand-run seat, and a 03:15 job's ALARM would
# read as a person's session (CLAUDE.md: only a session started by hand signs
# in as hand-run). Only the secret's NAME: the door reads its value itself.
export TRACKER_TOKEN_NAME=TRACKER_TOKEN_RELAY

# shellcheck source=lib/lane_failure.sh
if [ -f "$REPO/scripts/lib/lane_failure.sh" ] && source "$REPO/scripts/lib/lane_failure.sh"; then
  # The report runs node by name: the one that ran the backup comes first.
  PATH="$(dirname "$NODE"):$PATH" report_lane_pass "$REPO" "$STAMP" "$JOB" "$CODE" "$LOG" || true
else
  echo "[backup] $(date "+%H:%M:%S") the backup exited $CODE; no failure report in this checkout (no scripts/lib/lane_failure.sh), so the bus is not told"
fi
exit "$CODE"
