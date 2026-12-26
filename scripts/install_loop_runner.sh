#!/bin/bash
#
# Install (or remove) the Spirality loop jobs on THIS machine: loop-build,
# loop-review and loop-intake (each a launchd agent that keeps the committed
# runner alive, with its own lock and log),
# the relay (a launchd agent started every minute, which runs a pass when its
# wake time from the Settings page is up: every ten minutes by default) and, when
# the project config names a trackerPort, the tracker (a kept-alive web
# server, docs/TRACKER_MVP.md) with its nightly database backup.
#
#   ./scripts/install_loop_runner.sh              # install them all here
#   ./scripts/install_loop_runner.sh --status     # installed? running? locks? last pass?
#   ./scripts/install_loop_runner.sh --uninstall  # remove them all from here
#   ./scripts/install_loop_runner.sh --print-plists  # print the lane plists; writes and loads nothing
#   ./scripts/install_loop_runner.sh --print-expected-plists  # every plist it would write, system copies too (SP-499); what --status and the relay's daily check compare against
#
# Moving a project's lanes to new names (SP-510). When a project's manifest
# changes its launchdPrefix or laneName, the jobs and the log, lock, wake and
# interval files still carry the old names. One step carries them across:
# it waits until no pass is running, stops the old jobs, moves every
# <logDir>/<old lane name>-* file to the new name (appending to a file that
# already has the new name, never overwriting it), and installs and starts the
# new jobs the normal way. The new names come from the project's manifest, the
# old ones from the flags. --dry-run lists everything and changes nothing.
#
#   ./scripts/install_loop_runner.sh --project <checkout> --rename-from <old launchdPrefix> --rename-from-name <old lane name> [--dry-run] [--rename-wait <seconds>]
#
# The tracker and its nightly backup can run as system services instead
# (LaunchDaemons in /Library/LaunchDaemons, run as the Mac's own user), which
# macOS starts at boot with nobody logged in, so a desktop crash or a log-out
# no longer takes the tracker down (SP-491: on 2026-12-01 the Mini's
# WindowServer was killed, the desktop session ended, and every job in it
# stopped). Writing there needs administrator rights, so these two are run
# with sudo, by Dane; run without it they change nothing, print the exact
# command and exit 3:
#
#   sudo ./scripts/install_loop_runner.sh --system-tracker            # move the tracker and its backup to system services
#   sudo ./scripts/install_loop_runner.sh --uninstall-system-tracker  # put them back in the desktop session
#   ./scripts/install_loop_runner.sh --print-system-plists            # print those plists; writes and loads nothing
#
# The lanes and the relay stay desktop-session jobs: they need the Claude
# sign-in and Doppler login that live in that session.
#
# Any of these takes --project <checkout> (SP-271): the same lanes for ANOTHER
# project, under that project's own launchdPrefix, log folder and short name,
# whose program is Spirality's runner in THIS folder and whose working folder
# is the project's checkout (so each pass works there, under its CLAUDE.md
# and `npm run verify`). The plists carry SPIRALITY_PROJECT, which the
# runners and Spirality's door read (SP-270). The tracker and its backup are
# Spirality's own service and are never installed for a project.
#
#   ./scripts/install_loop_runner.sh --status --project ~/WebApps/starcaster
#
# Installing or uninstalling for a project whose lanes still run its own copy
# of the loop replaces or stops them: that is the switch-over, a step Dane
# approves, so both refuse, naming the jobs, unless --take-over is given too.
# --project=~/... works too: the installer expands the leading ~ itself.
#
# Copied from StarCaster's installer. launchd starts a job at load, restarts a
# kept-alive one if it dies, and survives a reboot; a screen session does none
# of that. Labels are <launchdPrefix>.<job>, read from the project config, so
# a project's jobs sit beside another project's on the same machine without
# touching them.
#
# Every path is derived from where this script lives or read from the project
# config, never typed in.

set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

usage() { echo "usage: $0 [--install | --uninstall | --status | --print-plists | --print-expected-plists | --system-tracker | --uninstall-system-tracker | --print-system-plists] [--project <checkout>] [--take-over] | --project <checkout> --rename-from <old prefix> --rename-from-name <old lane name> [--dry-run] [--rename-wait <seconds>]" >&2; }
ACTION=install
PROJECT_ARG=""
TAKE_OVER=""
# The lane rename (SP-510): the old names, whether to only list, and how long
# to wait for a running pass to end.
OLD_PREFIX=""
OLD_LANE=""
DRY_RUN=""
RENAME_WAIT=1800
RENAME_POLL="${RENAME_POLL_SECONDS:-2}"
while [ $# -gt 0 ]; do
  case "$1" in
    --project)            [ $# -ge 2 ] || { usage; exit 2; }; PROJECT_ARG="$2"; shift 2 ;;
    --project=*)          PROJECT_ARG="${1#--project=}"; shift ;;
    --take-over)          TAKE_OVER=yes; shift ;;
    --uninstall|--remove) ACTION=uninstall; shift ;;
    --status)             ACTION=status; shift ;;
    --print-plists)       ACTION=print; shift ;;
    --print-expected-plists) ACTION=print-expected; shift ;;
    --install)            ACTION=install; shift ;;
    --rename-from)        [ $# -ge 2 ] || { usage; exit 2; }; OLD_PREFIX="$2"; ACTION=rename; shift 2 ;;
    --rename-from=*)      OLD_PREFIX="${1#--rename-from=}"; ACTION=rename; shift ;;
    --rename-from-name)   [ $# -ge 2 ] || { usage; exit 2; }; OLD_LANE="$2"; ACTION=rename; shift 2 ;;
    --rename-from-name=*) OLD_LANE="${1#--rename-from-name=}"; ACTION=rename; shift ;;
    --rename-wait)        [ $# -ge 2 ] || { usage; exit 2; }; RENAME_WAIT="$2"; shift 2 ;;
    --dry-run)            DRY_RUN=yes; shift ;;
    --system-tracker)     ACTION=system; shift ;;
    --uninstall-system-tracker) ACTION=unsystem; shift ;;
    --print-system-plists) ACTION=print-system; shift ;;
    *) usage; exit 2 ;;
  esac
done

# Who the jobs run as. Run with sudo (only the system-service steps may be),
# that is the Mac user who ran sudo, never root, and HOME becomes that user's
# own, so every ~ in the project config, every log and the plists' HOME name
# that user's folders, not root's.
AS_ROOT=""
if [ "$(id -u)" = 0 ]; then
  case "$ACTION" in
    system|unsystem|status|print|print-system|print-expected) ;;
    *) echo "Refusing: run as root, this installer only does --system-tracker and --uninstall-system-tracker. Everything else goes in the desktop session of the Mac's own user: run it without sudo." >&2; exit 1 ;;
  esac
  TARGET_USER="${SUDO_USER:-}"
  if [ -z "$TARGET_USER" ] || [ "$TARGET_USER" = root ]; then
    echo "Refusing: run this with sudo from the account of the Mac user the tracker runs as (not from a root shell), so the service runs as that user." >&2
    exit 1
  fi
  if ! [[ "$TARGET_USER" =~ ^[A-Za-z_][A-Za-z0-9_.-]*$ ]]; then
    echo "Refusing: '$TARGET_USER' (from sudo) is not a user name this installer can use." >&2
    exit 1
  fi
  TARGET_HOME="$(dscl . -read "/Users/$TARGET_USER" NFSHomeDirectory 2>/dev/null | awk '{ print $2; exit }' || true)"
  if [ -z "$TARGET_HOME" ] || [ ! -d "$TARGET_HOME" ]; then
    echo "Refusing: could not find $TARGET_USER's home folder (dscl . -read /Users/$TARGET_USER NFSHomeDirectory)." >&2
    exit 1
  fi
  export HOME="$TARGET_HOME"
  AS_ROOT=yes
else
  TARGET_USER="$(id -un)"
fi
# Where the system services' plists go. SPIRALITY_DAEMONS_DIR is for the
# tests only, which put them in a scratch folder.
DAEMONS_DIR="${SPIRALITY_DAEMONS_DIR:-/Library/LaunchDaemons}"
# The lanes that run a Claude skill in a kept-alive loop, and the relay,
# which is a plain node pass on a timer. Different plist shapes, one installer.
SKILLS=(loop-build loop-review loop-intake)
RELAY=relay
TRACKER=tracker
BACKUP=tracker-backup
# The Mini's memory recorder (SP-523, docs/MINI_CRASHES.md step 5): one
# reading a minute, so a freeze leaves a picture of the minute before it.
# A machine-level job like the tracker and its backup, installed once.
MEMREC=memory-recorder
MEMREC_INTERVAL=60
# When the nightly backup runs, in the machine's own time zone.
BACKUP_HOUR=3
BACKUP_MINUTE=15

# The PATH launchd gives the jobs. The installer checks the tools against
# THIS, not its own shell's PATH, because launchd is what will run them.
LAUNCHD_PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.local/bin"

# The project's values: the label prefix, the log folder and the short name
# every log and lock file starts with (CLAUDE.md engineering rule 2). Always
# asked from Spirality's folder: with --project, SPIRALITY_PROJECT (set below)
# names the project's manifest; without it, the value is Spirality's own,
# never whichever manifest sits above the folder the installer was started
# from (SP-312: started in StarCaster's checkout, it read com.starcaster and
# would have written StarCaster's job names over StarCaster's own jobs).
config_value() { (cd "$REPO" && PATH="$LAUNCHD_PATH" node "$REPO/scripts/project_config.mjs" "$1"); }
# Spirality's OWN value, read before SPIRALITY_PROJECT is set (SP-271 review:
# started in StarCaster's folder, the clash guard compared StarCaster with
# itself).
own_config_value() { (unset SPIRALITY_PROJECT; config_value "$1"); }

# Which project (SP-271). PROJECT_DIR is empty for Spirality's own lanes, and
# then nothing below differs from before: a SPIRALITY_PROJECT left in the
# caller's shell is not an input here, only --project is. WORK is the checkout
# the lanes work in.
unset SPIRALITY_PROJECT
PROJECT_DIR=""
# A leading ~ is expanded here, because bash does not expand it after
# --project= (the space form gets it from the shell).
case "$PROJECT_ARG" in
  "~")   PROJECT_ARG="$HOME" ;;
  "~/"*) PROJECT_ARG="$HOME/${PROJECT_ARG#"~/"}" ;;
esac
if [ -n "$PROJECT_ARG" ]; then
  if [ ! -d "$PROJECT_ARG" ]; then
    echo "Refusing: --project names $PROJECT_ARG, which is not a folder on this machine." >&2
    exit 1
  fi
  PROJECT_DIR="$(cd "$PROJECT_ARG" && pwd)"
  # Spirality's own folder named as the project is Spirality's own lanes.
  [ "$(cd "$PROJECT_DIR" && pwd -P)" = "$(cd "$REPO" && pwd -P)" ] && PROJECT_DIR=""
fi
WORK="${PROJECT_DIR:-$REPO}"
if [ -n "$PROJECT_DIR" ]; then
  # A project whose prefix or short name is Spirality's own would install
  # over Spirality's jobs, or share their locks and logs. These two are
  # Spirality's own, read from its folder before SPIRALITY_PROJECT is set.
  OWN_PREFIX="$(own_config_value launchdPrefix)"
  OWN_SLUG="$(own_config_value projectSlug)"
  OWN_LANE="$(own_config_value laneName)"
  export SPIRALITY_PROJECT="$PROJECT_DIR"
  if [ "$(config_value launchdPrefix)" = "$OWN_PREFIX" ] || [ "$(config_value projectSlug)" = "$OWN_SLUG" ]; then
    echo "Refusing: $PROJECT_DIR/spirality.project.json names Spirality's own launchdPrefix ($OWN_PREFIX) or projectSlug ($OWN_SLUG), so its jobs would replace Spirality's own or share their locks and logs." >&2
    exit 1
  fi
  # The lane name (it is the projectSlug when the manifest writes none) is
  # what every log, lock and wake file is named for.
  # Either of its names (slug or lane name) matching either of Spirality's
  # would put two projects on one lock.
  THEIR_LANE="$(config_value laneName)"
  THEIR_SLUG="$(config_value projectSlug)"
  for theirs in "$THEIR_LANE" "$THEIR_SLUG"; do
    if [ "$theirs" = "$OWN_LANE" ] || [ "$theirs" = "$OWN_SLUG" ]; then
      echo "Refusing: $PROJECT_DIR/spirality.project.json names Spirality's own lane name or slug ($theirs) in \"laneName\" or \"projectSlug\", so its logs and locks would be shared with Spirality's own." >&2
      exit 1
    fi
  done
fi
PREFIX="$(config_value launchdPrefix)"
LOG_DIR="$(config_value logDir)"
SLUG="$(config_value projectSlug)"
LANE="$(config_value laneName)"
# A project whose manifest says it runs its own lanes is never taken over,
# renamed or uninstalled by Spirality's installer, with or without --take-over
# (SP-636): the value is the decision that set it, e.g. WC-278.
case "$ACTION" in
  install|uninstall|rename)
    OWN_LANES_WHY="$(config_value ownLanes)"
    if [ -n "$PROJECT_DIR" ] && [ -n "$OWN_LANES_WHY" ]; then
      echo "Refusing: $SLUG runs its own lanes ($OWN_LANES_WHY): Spirality's installer will not take them over." >&2
      exit 2
    fi ;;
esac
# The tracker's settings. An empty port means this project runs no tracker
# service here, and every tracker step below is skipped.
TRACKER_PORT="$(config_value trackerPort)"
TRACKER_HOST="$(config_value trackerHost)"
TRACKER_DATA_DIR="$(config_value trackerDataDir)"
TRACKER_DB="$TRACKER_DATA_DIR/tracker.db"
TRACKER_BACKUP_DIR="$TRACKER_DATA_DIR/backups"
tracker_configured() { [ -z "$PROJECT_DIR" ] && [ -n "$TRACKER_PORT" ]; }

# How often each job wakes by default, in seconds. The numbers live in one
# place, scripts/lib/loopSchedule.mjs, which the tracker's Pipeline Status pod
# reads too (SP-168). The wake time set on the Settings page (SP-236) wins
# over them once a job has read it, with no plist rewrite: a lane reads it
# before every sleep, and the relay's tick (relay_tick) reads it after every
# pass.
interval_of() { PATH="$LAUNCHD_PATH" node "$REPO/scripts/lib/loopSchedule.mjs" interval "$1"; }
relay_tick() { PATH="$LAUNCHD_PATH" node "$REPO/scripts/lib/loopSchedule.mjs" tick; }
# loaded_line and reload_job: read launchd's list safely, and replace a job
# only once the old one is really gone.
# shellcheck source=lib/launchd_reload.sh
source "$REPO/scripts/lib/launchd_reload.sh"
# gh_signed_in_as and gh_state: is the GitHub command-line tool signed in?
# shellcheck source=lib/gh_auth.sh
source "$REPO/scripts/lib/gh_auth.sh"

label_of() { echo "$PREFIX.$1"; }
plist_of() { echo "$HOME/Library/LaunchAgents/$(label_of "$1").plist"; }
# The system service's plist (the tracker and its backup only).
daemon_plist_of() { echo "$DAEMONS_DIR/$(label_of "$1").plist"; }
# The one command that makes the tracker and its backup system services.
system_command() { echo "sudo $REPO/scripts/install_loop_runner.sh --system-tracker"; }
log_of() { echo "$LOG_DIR/$LANE-$1.log"; }
lock_of() { echo "$LOG_DIR/$LANE-$1.lock"; }
# The reminder that the backup's failure was already posted, cleared by its
# next good night (SP-453): lib/watchdogPosts.js failureStampFile names the
# same file, as scripts/loop_runner.sh's FAILURE_STAMP does for a lane.
backup_failure_stamp() { local stamps="$LOG_DIR/$LANE-watchdogs"; echo "$stamps/failed-$BACKUP.stamp"; }
wake_of() { echo "$LOG_DIR/$LANE-$1.wake"; }

# The program a lane's plist starts, and the folder it starts in (SP-271), so
# --status says whether a project's lanes run Spirality's runner or the
# project's own copy.
# The first <string> after <key>$1</key> in plist $2, read as text (the
# installer writes one element a line), so it reads the same on any machine.
plist_string() {
  awk -v k="<key>$1</key>" 'found && /<string>/ { sub(/.*<string>/, ""); sub(/<\/string>.*/, ""); print; exit } index($0, k) { found = 1 }' "$2" 2>/dev/null
}
program_of() { case "$1" in "$RELAY") echo "$REPO/scripts/run_relay.sh" ;; *) echo "$REPO/scripts/loop_runner.sh" ;; esac; }
runs_line() {
  local job="$1" plist prog dir
  plist="$(plist_of "$job")"
  [ -f "$plist" ] || return 0
  prog="$(plist_string ProgramArguments "$plist")"; prog="${prog:-(could not read)}"
  dir="$(plist_string WorkingDirectory "$plist")"; dir="${dir:-(could not read)}"
  if [ "$prog" = "$(program_of "$job")" ]; then
    echo "runs:     Spirality's $(basename "$prog"), in $dir"
  else
    if [ -n "$PROJECT_DIR" ]; then
      echo "runs:     $prog, in $dir — NOT Spirality's runner in $REPO (the project's own copy)"
    else
      echo "runs:     $prog, in $dir — not the runner beside this installer ($REPO)"
    fi
  fi
}

# drift_line JOB: the `command:` line (SP-499) saying whether the installed
# plist runs the command this installer would write now: `up to date`, or
# OUT OF DATE with both commands and the exact command that updates it. Only
# ProgramArguments is compared (lib/plistDrift.mjs), so an environment value or
# a time that differs is not reported. Read once per run; a check that cannot
# run is one line, never the end of --status.
DRIFT_LOADED=""
DRIFT_OUT=""
DRIFT_ERR=""
drift_load() {
  [ -z "$DRIFT_LOADED" ] || return 0
  DRIFT_LOADED=yes
  local own="$REPO/scripts/install_loop_runner.sh" agent system takeover="" errfile
  agent="$own --install"; system="sudo $own --system-tracker"
  if [ -n "$PROJECT_DIR" ]; then agent="$agent --project $PROJECT_DIR"; takeover="$agent --take-over"; fi
  errfile="$(mktemp "${TMPDIR:-/tmp}/plist-drift.XXXXXX")"
  # A worktree's paths are never the installed jobs' (a worktree is deleted when its
  # work ships), so a comparison from one would call every job out of date.
  local wt=""; [ -f "$REPO/.git" ] && wt="--from-worktree"
  if DRIFT_OUT="$(print_expected_plists 2>"$errfile" | PATH="$LAUNCHD_PATH" node "$REPO/scripts/plist_drift.mjs" status --expected - --installer "$own" \
        --daemons-dir "$DAEMONS_DIR" --agent-command "$agent" --system-command "$system" --take-over-command "$takeover" $wt 2>>"$errfile")"; then
    DRIFT_ERR=""
  else
    DRIFT_OUT=""
    DRIFT_ERR="$(head -c 300 "$errfile" | tr '\n' ' ')"
  fi
  rm -f "$errfile"
}
drift_line() {
  local job="$1" row
  drift_load
  row="$(printf '%s\n' "$DRIFT_OUT" | awk -F'\t' -v j="$job" '$1 == j { print $2; exit }')"
  if [ -n "$row" ]; then echo "$row"
  elif [ -n "$DRIFT_ERR" ] && { [ -f "$(plist_of "$job")" ] || [ -f "$(daemon_plist_of "$job")" ]; }; then
    echo "command:  could not be checked: ${DRIFT_ERR}"
  fi
  return 0
}

# runner_working_child RUNNER_PID: exit 0 when the runner has a child that is
# not its sleep, setting RUNNER_KID and RUNNER_KID_COMM to it; exit 1 when it
# has none (asleep between passes). The one rule for "in a pass or asleep", used
# by --status and by the lane-move check (pass_running_why). A runner holds its
# lock for as long as it lives, asleep or not, so the lock alone cannot say.
runner_working_child() {
  local runner="$1" kid comm
  RUNNER_KID=""; RUNNER_KID_COMM=""
  for kid in $(pgrep -P "$runner" 2>/dev/null || true); do
    comm="$(ps -p "$kid" -o comm= 2>/dev/null || true)"; comm="${comm##*/}"
    case "$comm" in ""|sleep) continue ;; esac
    RUNNER_KID="$kid"; RUNNER_KID_COMM="$comm"
    return 0
  done
  return 1
}

# next_pass_line LOG: when a sleeping lane's next pass is due, from the newest
# line in the log's tail that says how long the lane sleeps: a `sleeping <n>s`
# line (a clock time, no date: the date is the log's last-modified day, and a
# time later than that moment belongs to the day before) or the usage-limit
# SKIP line (`===== <date> <time> SKIP ... usage limit, <n>s left ...`, which
# has its own date and is rewritten every few minutes). Other lines, such as a
# project's heartbeat output, are skipped; a START or "woken early" line after
# it means the sleep is over, so the time is not known. A start already past
# is never given. Prints a short phrase; "not known" when it cannot be worked out.
next_pass_line() {
  local log="$1" line kind="" stamp="" secs="" sdate="" mtime day start due now
  [ -f "$log" ] || { echo "the next start time is not known (no log)"; return 0; }
  while IFS= read -r line; do
    case "$line" in
      "===== START /"*|"===== "*" START /"*|*"woken early after"*) kind="" ;;
      "[loop-runner] "*" sleeping "*"s "*)
        stamp="$(printf '%s\n' "$line" | sed -n 's/^\[loop-runner\] \([0-9][0-9]:[0-9][0-9]:[0-9][0-9]\) .*sleeping \([0-9][0-9]*\)s.*$/\1/p')"
        secs="$(printf '%s\n' "$line" | sed -n 's/^\[loop-runner\] \([0-9][0-9]:[0-9][0-9]:[0-9][0-9]\) .*sleeping \([0-9][0-9]*\)s.*$/\2/p')"
        sdate=""; if [ -n "$stamp" ] && [ -n "$secs" ]; then kind=sleeping; else kind=""; fi ;;
      "===== "*" SKIP /"*"usage limit, "*"s left until it resets"*)
        sdate="$(printf '%s\n' "$line" | sed -n 's/^===== \([0-9-]* [0-9:]*\) SKIP .*usage limit, \([0-9][0-9]*\)s left.*$/\1/p')"
        secs="$(printf '%s\n' "$line" | sed -n 's/^===== \([0-9-]* [0-9:]*\) SKIP .*usage limit, \([0-9][0-9]*\)s left.*$/\2/p')"
        stamp="${sdate#* }"; if [ -n "$sdate" ] && [ -n "$secs" ]; then kind=skip; else kind=""; fi ;;
    esac
  done < <(tail -n 60 "$log" 2>/dev/null || true)
  if [ -z "$kind" ]; then echo "the next start time is not known (the log's newest sleep line is missing or has been followed by a new pass)"; return 0; fi
  mtime="$(date -r "$log" '+%s' 2>/dev/null || true)"
  if [ "$kind" = skip ]; then
    start="$(date -j -f '%Y-%m-%d %H:%M:%S' "$sdate" '+%s' 2>/dev/null || date -d "$sdate" '+%s' 2>/dev/null || true)"
  else
    day="$(date -r "$log" '+%Y-%m-%d' 2>/dev/null || true)"
    start="$(date -j -f '%Y-%m-%d %H:%M:%S' "$day $stamp" '+%s' 2>/dev/null || date -d "$day $stamp" '+%s' 2>/dev/null || true)"
    if [ -n "$mtime" ] && [ -n "$start" ] && [ "$start" -gt $((mtime + 60)) ]; then start=$((start - 86400)); fi
  fi
  if [ -z "$mtime" ] || [ -z "$start" ]; then echo "the next start time is not known"; return 0; fi
  due=$((start + secs)); now="$(date '+%s')"
  if [ "$due" -le "$now" ]; then echo "the next start time is not known (the last sleep line, ${secs}s from $stamp, is already past)"; return 0; fi
  echo "next pass due about $(date -r "$due" '+%Y-%m-%d %H:%M' 2>/dev/null || date -d "@$due" '+%Y-%m-%d %H:%M') (in $(( (due - now + 59) / 60 )) min, from the log's last sleep line)"
}

status_one() {
  local job="$1" label plist lock log line runner_state=none
  label="$(label_of "$job")"; plist="$(plist_of "$job")"
  lock="$(lock_of "$job")"; log="$(log_of "$job")"
  echo "── $job"
  if [ -f "$plist" ]; then echo "schedule: INSTALLED at $plist"; else echo "schedule: not installed on this machine"; fi
  runs_line "$job"
  drift_line "$job"
  # Under sudo, `launchctl list` shows only system jobs, so the lanes are
  # asked for in the desktop session by name (desktop_line).
  line="$(desktop_line "$label")"
  if [ -n "$line" ]; then
    echo "loaded:   yes — $line"
    if [ "$job" = "$RELAY" ]; then
      echo "          (columns: PID, last exit code, label. '-' for PID means not running right now, which is normal between passes; launchd starts it every $(relay_tick)s and it runs a pass when its wake time is up, $(interval_of "$job")s unless the Settings page says otherwise.)"
    else
      echo "          (columns: PID, last exit code, label. A PID here means the runner is alive right now.)"
    fi
  else
    echo "loaded:   no"
  fi
  if [ -d "$lock" ]; then
    local pid; pid="$(cat "$lock/pid" 2>/dev/null || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      runner_state=working
      if [ "$job" = "$RELAY" ]; then echo "lock:     held by live pid $pid — a pass is working"
      elif runner_working_child "$pid"; then echo "lock:     held by live pid $pid — a pass is working (in $RUNNER_KID_COMM, pid $RUNNER_KID)"
      else runner_state=asleep; echo "lock:     held by live pid $pid — asleep between passes; $(next_pass_line "$log")"; fi
    else echo "lock:     STALE (pid ${pid:-unrecorded} is gone) — the next start clears it"; fi
  else
    echo "lock:     none"
  fi
  # A lane's wake file (SP-219): the runner ends its sleep on it within seconds,
  # so one still here means the runner is mid-pass, or not running at all.
  if [ "$job" != "$RELAY" ] && [ -e "$(wake_of "$job")" ]; then
    local sent; sent="waiting at $(wake_of "$job") (sent $(date -r "$(wake_of "$job")" '+%Y-%m-%d %H:%M'))"
    case "$runner_state" in
      working) echo "wake:     $sent — the next pass starts as soon as this one ends" ;;
      asleep) echo "wake:     $sent — the lane is asleep and wakes within seconds" ;;
      *) echo "wake:     $sent — no runner is alive, so nothing acts on it until the lane starts" ;;
    esac
  fi
  if [ -f "$log" ]; then
    echo "log:      $log (last modified $(date -r "$log" '+%Y-%m-%d %H:%M'))"
    if [ "$job" = "$RELAY" ]; then
      echo "last pass: $(grep -E "START relay" "$log" | tail -1 | sed 's/=//g' | xargs || echo '(none yet)')"
      echo "last end:  $(grep -E "END relay" "$log" | tail -1 | sed 's/=//g' | xargs || echo '(none yet)')"
      # The newest line of the application checks the relay runs after its
      # own pass (SP-274), so Dane can see when they last ran and what said.
      # A log with none yet is normal: grep finds nothing, and under pipefail
      # that would end the whole --status here, so it is caught.
      local checks; checks="$(grep -E '^app-checks:' "$log" | tail -1 | sed 's/^app-checks: *//' || true)"
      echo "app-checks: ${checks:-(none yet)}"
    else
      echo "last pass: $(grep -E "START /$job" "$log" | tail -1 | sed 's/=//g' | xargs || echo '(none yet)')"
    fi
  else
    echo "log:      $log (nothing written yet)"
  fi
}

# The runners only pull when the checkout is a clean main. On anything else
# every pass runs stale code and says so in one quiet log line, so say it
# loudly here instead.
checkout_state() {
  local branch dirty
  branch="$(git -C "$WORK" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?')"
  dirty="$(git -C "$WORK" status --porcelain 2>/dev/null)"
  if [ "$branch" = "main" ] && [ -z "$dirty" ]; then
    echo "checkout: $WORK on a clean main — each pass pulls the latest merged work"
  else
    echo "checkout: $WORK on branch '$branch'$([ -n "$dirty" ] && echo ', with uncommitted changes')"
    echo "WARNING:  the runners only pull a clean main, so every pass runs THIS code and never"
    echo "          picks up merged work. Put it back: git -C $WORK checkout main && git -C $WORK pull"
  fi
  if [ -n "$PROJECT_DIR" ]; then
    echo "runner:   Spirality's, from $REPO (a project's lanes pull its own main, never Spirality's)"
  fi
}

# The address to knock on: the configured host, or this machine itself when
# the server listens on every address.
tracker_url() {
  local host="$TRACKER_HOST"
  if [ "$host" = "0.0.0.0" ]; then host=127.0.0.1; fi
  echo "http://$host:$TRACKER_PORT"
}

# desktop_line LABEL: the job's loaded line in the desktop session. Run under
# sudo, `launchctl list` shows only the system domain, so it asks the Mac
# user's own gui/<uid> domain by name instead.
desktop_line() {
  if [ -n "$AS_ROOT" ]; then job_line_in "gui/$(id -u "$TARGET_USER")" "$1"; else loaded_line "$1"; fi
}

# status_job_header JOB NOTE: the tracker's or the backup's header, saying
# which kind of job it is (SP-491): a system service, which macOS starts at
# boot with nobody logged in, or a desktop-session job, which stops when the
# session ends. NOTE follows a loaded line. The `schedule:` and `loaded:`
# lines keep the lanes' shape, which lib/onboardLanes.mjs reads.
status_job_header() {
  local job="$1" note="$2" label plist daemon line
  label="$(label_of "$job")"; plist="$(plist_of "$job")"; daemon="$(daemon_plist_of "$job")"
  echo "── $job"
  if [ -f "$daemon" ]; then
    echo "schedule: INSTALLED at $daemon"
    echo "kind:     system service — macOS starts it at boot, with nobody logged in, and runs it as $(plist_string UserName "$daemon" || true)"
    line="$(job_line_in system "$label")"
    if [ -f "$plist" ]; then
      echo "WARNING:  a desktop-session copy is installed too, at $plist, and two copies fight over the same port."
      echo "          Remove it by running the system install again: $(system_command)"
    fi
  elif [ -f "$plist" ]; then
    echo "schedule: INSTALLED at $plist"
    echo "kind:     desktop-session job — it stops when the Mac's desktop session ends. To start it at boot instead: $(system_command)"
    line="$(desktop_line "$label")"
  else
    echo "schedule: not installed on this machine"
    line="$(desktop_line "$label")"
  fi
  if [ -n "$line" ]; then echo "loaded:   yes — $line"; echo "$note"; else echo "loaded:   no"; fi
  drift_line "$job"
}

# The HTTP code /me answers with no token (401 is the tracker's own answer to
# a knock with no key), or nothing when nothing answered.
tracker_answer_code() {
  curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$(tracker_url)/me" 2>/dev/null || true
}

# wait_tracker_answers: 0 once /me answers 401, within
# TRACKER_ANSWER_WAIT_SECONDS (default 60: a cold start opens the database
# and asks Doppler first); 1 when it never did. launchd having the job is not
# enough: a server that crashes on every start is "loaded" too (SP-491).
wait_tracker_answers() {
  local deadline=$(( SECONDS + ${TRACKER_ANSWER_WAIT_SECONDS:-60} ))
  until [ "$(tracker_answer_code)" = 401 ]; do
    [ "$SECONDS" -lt "$deadline" ] || return 1
    sleep 1
  done
}

# keys_line: one line saying how the tracker will reach Doppler for its keys
# after a restart with nobody logged in (SP-491 review). The server uses the
# lanes' service token in the file the config's dopplerLaneTokenFile names
# (tracker/dopplerAccess.mjs reads it the same way); without that file it
# falls back to this Mac's own Doppler login, which is locked until someone
# logs in, so email stays off and suggestions lose their sign-in. The file's
# contents are checked for shape only and never printed. 0 when the file is
# usable, 1 when it is not.
keys_line() {
  local file got why=""
  file="$(config_value dopplerLaneTokenFile 2>/dev/null || true)"
  if [ -z "$file" ]; then
    why="the project config names no dopplerLaneTokenFile"
  elif [ ! -f "$file" ]; then
    why="there is no file at $file (dopplerLaneTokenFile)"
  elif ! got="$(cat "$file" 2>/dev/null)"; then
    why="$file (dopplerLaneTokenFile) could not be read"
  else
    got="${got%$'\n'}"
    if [ -z "$got" ]; then why="$file (dopplerLaneTokenFile) is empty"
    elif [[ "$got" =~ [[:space:]] ]]; then why="$file (dopplerLaneTokenFile) does not hold a single word"; fi
    got=""
  fi
  if [ -z "$why" ]; then
    echo "keys:     the lanes' Doppler service token, from $file, so email and suggestions sign in after a restart with nobody logged in"
    return 0
  fi
  echo "KEYS NOT READY: $why. The tracker then reads Doppler through this Mac's own login, which is locked after a restart with nobody logged in, so email stays off and suggestions lose their sign-in."
  echo "          Make the file (as yourself, no sudo; it writes to Doppler): bash $REPO/scripts/move_operator_token.sh"
  echo "          then restart the tracker onto it: kill \$(lsof -nP -t -iTCP:$TRACKER_PORT -sTCP:LISTEN)"
  return 1
}

# backup_runs_line: which program the installed nightly backup plist runs
# (SP-498). A change to backup_plist reaches the Mini only when the installer
# is run there; until then the old plist keeps running the old command (the
# 12/1 outage: the plist still ran tracker/backup.mjs, so the log trim and the
# failure ALARM never ran). Says so, with the command that fixes it.
backup_runs_line() {
  local plist script
  plist="$(daemon_plist_of "$BACKUP")"; [ -f "$plist" ] || plist="$(plist_of "$BACKUP")"
  [ -f "$plist" ] || return 0
  # ProgramArguments is /bin/bash, then the script: the second <string> of it.
  script="$(awk '/<key>ProgramArguments<\/key>/ { f = 1; next } f && /<string>/ { n++; if (n == 2) { sub(/.*<string>/, ""); sub(/<\/string>.*/, ""); print; exit } } f && /<\/array>/ { exit }' "$plist" 2>/dev/null)"
  if [ -z "$script" ]; then
    echo "runs:     cannot read what $plist runs"
  elif [ "$script" = "$REPO/scripts/run_backup.sh" ]; then
    echo "runs:     $script (the log trim and the failure ALARM run with each backup)"
  elif [ "$(basename "$script")" = "run_backup.sh" ]; then
    echo "runs:     $script — not the one beside this installer ($REPO); the log trim and the failure ALARM run with each backup"
  else
    echo "runs:     OUT OF DATE — $plist runs $script, not scripts/run_backup.sh, so the log trim and the backup-failure ALARM never run."
    echo "          Rewrite it: $(if [ -f "$(daemon_plist_of "$BACKUP")" ]; then system_command; else echo "$REPO/scripts/install_loop_runner.sh --install"; fi)"
  fi
}

status_tracker() {
  local log code newest
  if [ -n "$PROJECT_DIR" ]; then
    echo "── $TRACKER"
    echo "tracker:  Spirality's own service, never installed for a project (run --status without --project to see it)"
    return
  fi
  if ! tracker_configured; then
    echo "── $TRACKER"
    echo "tracker:  not run by this project (no trackerPort in the project config)"
    return
  fi
  status_job_header "$TRACKER" "          (columns: PID, last exit code, label. A PID here means the server is up right now.)"
  # /me without a token answers 401: the tracker's own answer to a knock with
  # no key. Silence, or any other answer, means it is not the tracker there.
  code="$(tracker_answer_code)"
  if [ "$code" = "401" ]; then
    echo "answers:  yes — $(tracker_url) (listening on $TRACKER_HOST:$TRACKER_PORT)"
  else
    echo "answers:  NO — nothing answered at $(tracker_url)${code:+ (got HTTP $code)}"
  fi
  keys_line || true
  if [ -f "$TRACKER_DB" ]; then echo "database: $TRACKER_DB ($(du -h "$TRACKER_DB" | cut -f1 | xargs))"
  else echo "database: $TRACKER_DB (not created yet; the server makes it on first start)"; fi
  log="$(log_of "$TRACKER")"
  if [ -f "$log" ]; then echo "log:      $log (last modified $(date -r "$log" '+%Y-%m-%d %H:%M'))"
  else echo "log:      $log (nothing written yet)"; fi

  status_job_header "$BACKUP" "          (runs nightly at $(printf '%02d:%02d' "$BACKUP_HOUR" "$BACKUP_MINUTE"); '-' for PID is normal between runs.)"
  backup_runs_line
  newest="$(ls -1 "$TRACKER_BACKUP_DIR"/tracker-*.db 2>/dev/null | tail -1 || true)"
  if [ -n "$newest" ]; then
    echo "backups:  $(ls -1 "$TRACKER_BACKUP_DIR"/tracker-*.db | wc -l | xargs) in $TRACKER_BACKUP_DIR, newest $(basename "$newest")"
  else
    echo "backups:  none yet in $TRACKER_BACKUP_DIR"
  fi
  log="$(log_of "$BACKUP")"
  if [ -f "$log" ]; then echo "last run: $(grep -E 'backup (OK|FAILED)' "$log" | tail -1 || echo '(none yet)')"
  else echo "last run: (none yet)"; fi
  # The copy off the Mini (tracker/offMiniCopy.mjs, docs/OFF_MINI_BACKUP.md).
  if [ -f "$log" ]; then echo "off-Mini: $(grep -E 'off-Mini copy (OK|FAILED|skipped)' "$log" | tail -1 || echo '(none yet)')"
  else echo "off-Mini: (none yet)"; fi
  status_memrec
}

# The memory recorder (SP-523): loaded or not, and its newest reading.
status_memrec() {
  local readings newest
  status_job_header "$MEMREC" "          (runs every ${MEMREC_INTERVAL}s; '-' for PID is normal between runs.)"
  readings="$(memrec_readings)"
  if [ -f "$readings" ]; then
    newest="$(grep '^=== ' "$readings" | tail -1 || true)"
    echo "readings: $(grep -c '^=== ' "$readings" || true) in $readings ($(du -h "$readings" | cut -f1 | xargs)), newest ${newest:-(none)}"
  else
    echo "readings: none yet in $readings"
  fi
}

# The Spirality release this project's lanes run on (SP-276), and the release
# checkouts on this machine: one line each, from scripts/lib/releaseCheckout.mjs.
# Spirality's own lanes run main. A read that fails is said, never fatal.
release_state() {
  (cd "$REPO" && PATH="$LAUNCHD_PATH" node "$REPO/scripts/lib/releaseCheckout.mjs" status --root "$REPO" --project "$SLUG") \
    || echo "release:  could not be read (scripts/lib/releaseCheckout.mjs status failed; its line above says why)"
}

status() {
  echo "project:  $SLUG (labels $PREFIX.*, logs in $LOG_DIR)"
  release_state
  checkout_state
  PATH="$LAUNCHD_PATH" node "$REPO/scripts/lib/claudeTrust.mjs" check "$WORK" || true
  gh_state
  for s in "${SKILLS[@]}"; do status_one "$s"; done
  status_one "$RELAY"
  status_tracker
}

# user_keys USER: a system service's run-as keys (SP-491), so it runs as the
# Mac's own user, with that user's groups; nothing for a desktop-session job.
user_keys() {
  [ -n "${1:-}" ] || return 0
  printf '    <key>UserName</key>\n    <string>%s</string>\n    <key>InitGroups</key>\n    <true/>\n' "$1"
}

# The nightly backup's plist. It runs through scripts/run_backup.sh, so a
# failed night posts an ALARM (SP-453). $1 is the node that runs the backup;
# $2, for a system service, the user it runs as.
backup_plist() {
  local node="$1" user="${2:-}" label log
  label="$(label_of "$BACKUP")"; log="$(log_of "$BACKUP")"
  cat <<PLIST_BODY
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$label</string>
$(user_keys "$user")
    <key>ProgramArguments</key>
    <array>
        <string>/bin/bash</string>
        <string>$REPO/scripts/run_backup.sh</string>
        <string>$node</string>
        <string>$BACKUP</string>
        <string>$log</string>
        <string>$(backup_failure_stamp)</string>
    </array>
    <key>WorkingDirectory</key>
    <string>$REPO</string>
    <key>StartCalendarInterval</key>
    <dict>
        <key>Hour</key>
        <integer>$BACKUP_HOUR</integer>
        <key>Minute</key>
        <integer>$BACKUP_MINUTE</integer>
    </dict>
$(plist_env TRACKER_DB "$TRACKER_DB" TRACKER_BACKUP_DIR "$TRACKER_BACKUP_DIR")
    <key>StandardOutPath</key>
    <string>$log</string>
    <key>StandardErrorPath</key>
    <string>$log</string>
</dict>
</plist>
PLIST_BODY
}

# The memory recorder's readings file: a plain-text name that is not *.log,
# so the nightly log trim (lib/logTrim.mjs) leaves it to the script's own
# trim. (Its launchd log, log_of, only holds the script's own error lines.)
memrec_readings() { echo "$LOG_DIR/$LANE-memory-readings.txt"; }

# The memory recorder's plist: scripts/memory_recorder.sh every
# $MEMREC_INTERVAL seconds and once at load. Desktop-session job only.
memrec_plist() {
  local label log
  label="$(label_of "$MEMREC")"; log="$(log_of "$MEMREC")"
  cat <<PLIST_BODY
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$label</string>
    <key>ProgramArguments</key>
    <array>
        <string>/bin/bash</string>
        <string>$REPO/scripts/memory_recorder.sh</string>
        <string>$(memrec_readings)</string>
    </array>
    <key>WorkingDirectory</key>
    <string>$REPO</string>
    <key>StartInterval</key>
    <integer>$MEMREC_INTERVAL</integer>
    <key>RunAtLoad</key>
    <true/>
$(plist_env)
    <key>StandardOutPath</key>
    <string>$log</string>
    <key>StandardErrorPath</key>
    <string>$log</string>
</dict>
</plist>
PLIST_BODY
}

# The tracker server's plist: kept alive, like the lanes. $1 is the node
# that runs it; $2, for a system service, the user it runs as.
tracker_plist() {
  local node="$1" user="${2:-}" label log
  label="$(label_of "$TRACKER")"; log="$(log_of "$TRACKER")"
  cat <<PLIST_BODY
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$label</string>
$(user_keys "$user")
    <key>ProgramArguments</key>
    <array>
        <string>$node</string>
        <string>--disable-warning=ExperimentalWarning</string>
        <string>$REPO/tracker/server.mjs</string>
    </array>
    <key>WorkingDirectory</key>
    <string>$REPO</string>
    <key>KeepAlive</key>
    <true/>
    <key>RunAtLoad</key>
    <true/>
    <key>ThrottleInterval</key>
    <integer>10</integer>
$(plist_env TRACKER_DB "$TRACKER_DB" TRACKER_PORT "$TRACKER_PORT" TRACKER_HOST "$TRACKER_HOST")
    <key>StandardOutPath</key>
    <string>$log</string>
    <key>StandardErrorPath</key>
    <string>$log</string>
</dict>
</plist>
PLIST_BODY
}

# The tracker server (kept alive, like the lanes) and its nightly backup (on
# a calendar, like nothing else here). Appends to not_loaded on failure. A
# job already installed as a system service is left to it: a desktop copy
# beside it would fight it over the port (SP-491).
install_tracker() {
  local node label plist log
  node="$(PATH="$LAUNCHD_PATH" command -v node)"
  mkdir -p "$TRACKER_DATA_DIR" "$TRACKER_BACKUP_DIR"

  label="$(label_of "$TRACKER")"; plist="$(plist_of "$TRACKER")"; log="$(log_of "$TRACKER")"
  if [ -f "$(daemon_plist_of "$TRACKER")" ]; then
    echo "Skipped $label: it runs as a system service ($(daemon_plist_of "$TRACKER")). To rewrite it: $(system_command)"
  else
  tracker_plist "$node" > "$plist"
  if reload_job "$label" "$plist"; then
    echo "Installed $label — kept alive, listening on $TRACKER_HOST:$TRACKER_PORT, database $TRACKER_DB, log $log."
  else
    not_loaded+=("$label")
  fi
  fi

  label="$(label_of "$BACKUP")"; plist="$(plist_of "$BACKUP")"; log="$(log_of "$BACKUP")"
  if [ -f "$(daemon_plist_of "$BACKUP")" ]; then
    echo "Skipped $label: it runs as a system service ($(daemon_plist_of "$BACKUP")). To rewrite it: $(system_command)"
  else
  backup_plist "$node" > "$plist"
  if reload_job "$label" "$plist"; then
    echo "Installed $label — nightly at $(printf '%02d:%02d' "$BACKUP_HOUR" "$BACKUP_MINUTE") into $TRACKER_BACKUP_DIR (newest 14 kept), log $log."
  else
    not_loaded+=("$label")
  fi
  fi

  label="$(label_of "$MEMREC")"; plist="$(plist_of "$MEMREC")"; log="$(log_of "$MEMREC")"
  memrec_plist > "$plist"
  if reload_job "$label" "$plist"; then
    echo "Installed $label — a memory reading every ${MEMREC_INTERVAL}s into $(memrec_readings) (about the last day kept), log $log."
  else
    not_loaded+=("$label")
  fi
}

uninstall() {
  # The tracker jobs are removed whether or not the config still names them;
  # their database and backups are left where they are.
  # A project's own copy of its lanes is stopped only with --take-over, the
  # same as installing over it (SP-271 review); first, so a refusal touches
  # nothing.
  refuse_unless_take_over uninstall
  local jobs=("${SKILLS[@]}" "$RELAY")
  # A project's uninstall touches only its lanes: the tracker is Spirality's.
  [ -n "$PROJECT_DIR" ] || jobs+=("$TRACKER" "$BACKUP" "$MEMREC")
  for s in "${jobs[@]}"; do
    launchctl bootout "gui/$(id -u)/$(label_of "$s")" 2>/dev/null || true
    # A tracker job that is a system service is left (the line below says
    # so); only a desktop copy beside it, if any, is removed here.
    if [ -z "$PROJECT_DIR" ] && { [ "$s" = "$TRACKER" ] || [ "$s" = "$BACKUP" ]; } && [ -f "$(daemon_plist_of "$s")" ]; then
      if [ -f "$(plist_of "$s")" ]; then
        rm -f "$(plist_of "$s")"
        echo "Removed the desktop-session copy of $(label_of "$s")."
      fi
      continue
    fi
    rm -f "$(plist_of "$s")"
    echo "Removed $(label_of "$s") from this machine."
  done
  if [ -z "$PROJECT_DIR" ]; then
    for s in "$TRACKER" "$BACKUP"; do
      [ -f "$(daemon_plist_of "$s")" ] || continue
      echo "Left $(label_of "$s"): it is a system service ($(daemon_plist_of "$s")). To remove it: sudo $REPO/scripts/install_loop_runner.sh --uninstall-system-tracker"
    done
  fi
  echo "Locks are left for the runners' own stale-lock handling. Confirm with: $0 --status"
  if [ -z "$PROJECT_DIR" ] && [ -n "$TRACKER_DATA_DIR" ]; then echo "The tracker's database and backups are left in $TRACKER_DATA_DIR."; fi
}

# plist_env [NAME VALUE]...: the environment block, PATH and HOME plus any
# extra pairs given.
plist_env() {
  echo "    <key>EnvironmentVariables</key>"
  echo "    <dict>"
  printf '        <key>%s</key>\n        <string>%s</string>\n' PATH "$LAUNCHD_PATH" HOME "$HOME" "$@"
  echo "    </dict>"
}

# The lanes' environment: for a project, SPIRALITY_PROJECT names its checkout,
# which the runners and Spirality's door read; for Spirality's own, the block
# is what it always was.
lane_env() {
  if [ -n "$PROJECT_DIR" ]; then plist_env SPIRALITY_PROJECT "$PROJECT_DIR"; else plist_env; fi
}

# A kept-alive lane's plist: the runner script loops forever, launchd restarts it.
lane_plist() {
  local s="$1" label llog
  label="$(label_of "$s")"
  llog="$HOME/Library/Logs/$label.launchd.log"
  cat <<PLIST_BODY
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$label</string>
    <key>ProgramArguments</key>
    <array>
        <string>$(program_of "$s")</string>
        <string>$s</string>
        <string>$(interval_of "$s")</string>
    </array>
    <key>WorkingDirectory</key>
    <string>$WORK</string>
    <key>KeepAlive</key>
    <true/>
    <key>RunAtLoad</key>
    <true/>
    <key>ThrottleInterval</key>
    <integer>300</integer>
$(lane_env)
    <key>StandardOutPath</key>
    <string>$llog</string>
    <key>StandardErrorPath</key>
    <string>$llog</string>
</dict>
</plist>
PLIST_BODY
}

# The relay's plist: started on a short fixed tick with --tick, and
# run_relay.sh runs a pass only when the wake time set on the Settings page is
# up (SP-236), so changing it needs no plist rewrite. Its own output IS its
# log, so the plist points stdout and stderr at the log the status reader
# looks for; a tick that runs no pass writes nothing there.
relay_plist() {
  local label rlog
  label="$(label_of "$RELAY")"; rlog="$(log_of "$RELAY")"
  cat <<PLIST_BODY
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$label</string>
    <key>ProgramArguments</key>
    <array>
        <string>$(program_of "$RELAY")</string>
        <string>--tick</string>
    </array>
    <key>WorkingDirectory</key>
    <string>$WORK</string>
    <key>StartInterval</key>
    <integer>$(relay_tick)</integer>
    <key>RunAtLoad</key>
    <true/>
$(lane_env)
    <key>StandardOutPath</key>
    <string>$rlog</string>
    <key>StandardErrorPath</key>
    <string>$rlog</string>
</dict>
</plist>
PLIST_BODY
}

# Every lane plist install would write, each after a line naming its file;
# nothing is written or loaded. What the tests read, and a look before an
# install.
print_plists() {
  for s in "${SKILLS[@]}"; do echo "=== $(plist_of "$s")"; lane_plist "$s"; done
  echo "=== $(plist_of "$RELAY")"; relay_plist
  if tracker_configured; then echo "=== $(plist_of "$BACKUP")"; backup_plist "$(PATH="$LAUNCHD_PATH" command -v node)"; echo "=== $(plist_of "$MEMREC")"; memrec_plist; fi
}

# Every plist the installer would write for this project, desktop-session and
# system-service copies both (SP-499), each after a line naming its file;
# nothing is written. scripts/plist_drift.mjs compares them with what is
# installed, so --status and the relay's daily check can say a job still runs
# an older command.
print_expected_plists() {
  print_plists
  if tracker_configured; then
    local node; node="$(PATH="$LAUNCHD_PATH" command -v node)"
    echo "=== $(plist_of "$TRACKER")"; tracker_plist "$node"
    echo "=== $(daemon_plist_of "$TRACKER")"; tracker_plist "$node" "$TARGET_USER"
    echo "=== $(daemon_plist_of "$BACKUP")"; backup_plist "$node" "$TARGET_USER"
  fi
}

# A project's lanes still running its own copy of the loop are only replaced
# with --take-over: that is the switch-over, Dane's step (SP-271).
# $1 is the verb named in the refusal: install and uninstall both replace or
# remove them, so both refuse.
refuse_unless_take_over() {
  local verb="$1"
  [ -n "$PROJECT_DIR" ] && [ -z "$TAKE_OVER" ] || return 0
  local s plist prog others=()
  for s in "${SKILLS[@]}" "$RELAY"; do
    plist="$(plist_of "$s")"
    [ -f "$plist" ] || continue
    prog="$(plist_string ProgramArguments "$plist")"; prog="${prog:-(could not read)}"
    [ "$prog" = "$(program_of "$s")" ] || others+=("$(label_of "$s") (runs $prog)")
  done
  [ "${#others[@]}" -eq 0 ] && return 0
  if [ "$verb" = uninstall ]; then
    echo "Refusing to uninstall: these jobs run something other than Spirality's runner (the project's own copy of the loop), and uninstalling would stop and remove them:" >&2
  else
    echo "Refusing to install: these jobs run something other than Spirality's runner, and installing would replace them:" >&2
  fi
  printf '  %s\n' "${others[@]}" >&2
  echo "That is part of switching the project over to Spirality's lanes, a step Dane approves. With his word, run again with --take-over." >&2
  exit 1
}

# install_preflight: everything install checks before it writes anything,
# so the lane rename (SP-510) can run it before it stops a single old job:
# a refusal there must leave the old lanes running.
install_preflight() {
  if [ -f "$REPO/.git" ] && grep -q '^gitdir:.*worktrees' "$REPO/.git" 2>/dev/null; then
    echo "Refusing to install: $REPO is a worktree, and worktrees get deleted when their work ships. Run this from the main checkout." >&2
    exit 1
  fi
  if [ -n "$PROJECT_DIR" ]; then
    if [ -f "$PROJECT_DIR/.git" ] && grep -q '^gitdir:.*worktrees' "$PROJECT_DIR/.git" 2>/dev/null; then
      echo "Refusing to install: $PROJECT_DIR is a worktree, and worktrees get deleted when their work ships. Name the project's main checkout." >&2
      exit 1
    fi
    if ! git -C "$PROJECT_DIR" rev-parse --git-dir >/dev/null 2>&1; then
      echo "Refusing to install: $PROJECT_DIR is not a git checkout, so the lanes would have no main to pull." >&2
      exit 1
    fi
  fi
  for bin in npm node doppler claude git gh; do
    if ! (PATH="$LAUNCHD_PATH" command -v "$bin" >/dev/null); then
      echo "Cannot find $bin on launchd's PATH ($LAUNCHD_PATH) — the jobs would install and then fail on every pass." >&2
      exit 1
    fi
  done
  if tracker_configured && [ -z "$TRACKER_DATA_DIR" ]; then
    echo "Refusing to install: the project config names trackerPort but no trackerDataDir, so the tracker has nowhere to keep its database." >&2
    exit 1
  fi
  if [ "$(git -C "$WORK" rev-parse --abbrev-ref HEAD)" != "main" ]; then
    echo "WARNING: $WORK is not on main. The jobs will install, but they never pull" >&2
    echo "         anything but a clean main, so they will run this branch's code until" >&2
    echo "         the checkout is put back on main." >&2
  fi
}

install() {
  # First of all, so a refused switch-over touches nothing (SP-271).
  refuse_unless_take_over install
  # Before anything is written: a signed-out gh would install a relay that
  # fails the first merge Dane asks for (SP-181).
  gh_require_signed_in || exit 1
  install_preflight
  mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs" "$LOG_DIR"
  chmod +x "$REPO/scripts/loop_runner.sh" "$REPO/scripts/run_with_time_limit.sh" "$REPO/scripts/run_relay.sh"

  # Jobs that could not be loaded. Every job is still tried; the list decides
  # the exit code at the end.
  not_loaded=()

  # Trust this checkout in Claude's own settings before any lane starts, or
  # every headless pass ignores the project's .claude/settings.json allow list
  # until somebody opens Claude here by hand (SP-116). A failure is said and
  # fails the run at the end, but the lanes still install: they run, only
  # without that list.
  trust_failed=""
  PATH="$LAUNCHD_PATH" node "$REPO/scripts/lib/claudeTrust.mjs" ensure "$WORK" || trust_failed=yes

  for s in "${SKILLS[@]}"; do
    local_label="$(label_of "$s")"; local_plist="$(plist_of "$s")"
    lane_plist "$s" > "$local_plist"
    if reload_job "$local_label" "$local_plist"; then
      echo "Installed $local_label — kept alive from $WORK (every $(interval_of "$s")s)."
    else
      not_loaded+=("$local_label")
    fi
  done

  local_label="$(label_of "$RELAY")"; local_plist="$(plist_of "$RELAY")"; local_rlog="$(log_of "$RELAY")"
  relay_plist > "$local_plist"
  if reload_job "$local_label" "$local_plist"; then
    echo "Installed $local_label — started every $(relay_tick)s from $WORK, a pass each time its wake time is up ($(interval_of "$RELAY")s unless the Settings page says otherwise), log $local_rlog."
  else
    not_loaded+=("$local_label")
  fi

  if tracker_configured; then install_tracker
  elif [ -n "$PROJECT_DIR" ]; then echo "Skipped the tracker: it is Spirality's own service, never installed for a project."
  else echo "Skipped the tracker: this project's config names no trackerPort."; fi
  echo
  status

  # One job failing to load does not stop the others from being tried, but the
  # run as a whole fails and says which (CLAUDE.md engineering rule 6).
  if [ "${#not_loaded[@]}" -gt 0 ]; then
    echo >&2
    echo "FAILED: ${#not_loaded[@]} job(s) are NOT loaded on this machine: ${not_loaded[*]}" >&2
    echo "        Run this installer again; if it fails the same way, check $0 --status." >&2
    exit 1
  fi
  if [ -n "$trust_failed" ]; then
    echo >&2
    echo "FAILED: $WORK is not marked trusted in Claude's settings (the FAILED: trust line above says why)." >&2
    echo "        The lanes are installed and run, but ignore .claude/settings.json's allow list until it is." >&2
    exit 1
  fi
}

# ---------------------------------------------------------------------------
# Moving a project's lanes to new names (SP-510).

# The old job's name, plist and lock, built from the flags.
old_label_of() { echo "$OLD_PREFIX.$1"; }
old_plist_of() { echo "$HOME/Library/LaunchAgents/$(old_label_of "$1").plist"; }
old_lock_of() { echo "$LOG_DIR/$OLD_LANE-$1.lock"; }

# pass_running_why JOB: exit 0 and say what, when the old job is in the middle
# of a pass. A lane's runner holds its lock for as long as it lives, asleep or
# not, so the lock alone cannot say; a runner between passes has no child but
# its sleep. The relay's lock exists only while a relay pass runs.
pass_running_why() {
  local job="$1" lock pattern
  # A pass already running under the NEW lane name (a runner reads the manifest
  # fresh) holds the new-named lock: look at both names.
  for lock in "$(old_lock_of "$job")" "$(lock_of "$job")"; do
    [ -d "$lock" ] || continue
    if [ "$job" = "$RELAY" ]; then pattern="*run_relay.sh*"; else pattern="*loop_runner.sh $job *"; fi
    lock_holder_live "$lock" "$pattern" || continue
    if [ "$job" = "$RELAY" ]; then echo "a relay pass is running (pid $LOCK_HOLDER_PID)"; return 0; fi
    if runner_working_child "$LOCK_HOLDER_PID"; then
      echo "a pass is running (runner pid $LOCK_HOLDER_PID, working in $RUNNER_KID_COMM, pid $RUNNER_KID)"
      return 0
    fi
  done
  return 1
}

# busy_lanes: one line per old job in the middle of a pass; nothing when none.
busy_lanes() {
  local job why jobs=("$@")
  [ "${#jobs[@]}" -gt 0 ] || jobs=("${SKILLS[@]}" "$RELAY")
  for job in "${jobs[@]}"; do
    if why="$(pass_running_why "$job")"; then echo "$(old_label_of "$job"): $why"; fi
  done
}

# move_entry SRC DST: carry one file or folder across. A file that already
# has the new name gets the old one appended (size checked); a folder is
# moved entry by entry; a stopped runner's lock folder is dropped when the
# new name already has one. 0 only when everything is where it should be.
move_entry() {
  local src="$1" dst="$2" child before add after
  if [ -d "$src" ] && [ ! -L "$src" ]; then
    case "$src" in
      *.lock) if [ -e "$dst" ]; then rm -rf "$src" || return 1; echo "  dropped the old lock $src: $dst already exists"; return 0; fi ;;
    esac
    mkdir -p "$dst" || return 1
    for child in "$src"/* "$src"/.[!.]*; do
      { [ -e "$child" ] || [ -L "$child" ]; } || continue
      move_entry "$child" "$dst/$(basename "$child")" || return 1
    done
    rmdir "$src" || return 1
    return 0
  fi
  if [ -e "$dst" ]; then
    before="$(wc -c < "$dst" | tr -d ' ')"; add="$(wc -c < "$src" | tr -d ' ')"
    cat "$src" >> "$dst" || return 1
    after="$(wc -c < "$dst" | tr -d ' ')"
    if [ "$after" -ne $((before + add)) ]; then
      echo "NOT MOVED: $src — after appending it to $dst the file is $after bytes, not $((before + add)). The old file is left where it was." >&2
      return 1
    fi
    rm -f "$src" || return 1
    echo "  appended $src to the existing $dst"
  else
    mv "$src" "$dst" || return 1
    [ -e "$dst" ] || { echo "NOT MOVED: $dst is not there after moving $src." >&2; return 1; }
    echo "  moved $src to $dst"
  fi
}

rename() {
  local job label plist entry rest dst busy
  local old_jobs=() entries=()
  # lock_holder_live: the one rule for whether a lock's holder is real. Loaded
  # here, not at the top, so the other actions never need the file.
  # shellcheck source=lib/lock_holder.sh
  source "$REPO/scripts/lib/lock_holder.sh"
  if [ -z "$PROJECT_DIR" ]; then
    echo "Refusing: --rename-from moves a project's lanes, so it needs --project <checkout>. Spirality's own lanes and tracker are not renamed this way." >&2
    exit 2
  fi
  [ -n "$OLD_PREFIX" ] || OLD_PREFIX="$PREFIX"
  [ -n "$OLD_LANE" ] || OLD_LANE="$LANE"
  for v in "$OLD_PREFIX" "$OLD_LANE"; do
    if ! [[ "$v" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then
      echo "Refusing: '$v' is not a name this installer can rename from (letters, digits, dots, dashes)." >&2
      exit 2
    fi
  done
  case "$RENAME_WAIT" in ""|*[!0-9]*) echo "Refusing: --rename-wait takes a number of seconds, not '$RENAME_WAIT'." >&2; exit 2 ;; esac
  if [ "$OLD_PREFIX" = "$PREFIX" ] && [ "$OLD_LANE" = "$LANE" ]; then
    echo "Nothing to rename: the old names are the manifest's names already (prefix $PREFIX, lane $LANE)." >&2
    exit 2
  fi
  case "$LANE" in "$OLD_LANE"-*)
    echo "Refusing: the new lane name ($LANE) starts with the old one ($OLD_LANE-), so its files would be matched as old files and moved again." >&2
    exit 2 ;;
  esac
  if [ "$OLD_PREFIX" = "$(own_config_value launchdPrefix)" ] || [ "$OLD_LANE" = "$(own_config_value laneName)" ]; then
    echo "Refusing: the old names include Spirality's own prefix or lane name; this moves a project's lanes, never Spirality's." >&2
    exit 2
  fi

  # Everything install will refuse for, found out now: a refusal after the
  # old jobs were stopped would leave the project with no lanes.
  refuse_unless_take_over install
  gh_require_signed_in || exit 1
  install_preflight
  # The old jobs are removed too, so one that runs a project's own copy of the
  # loop is a switch-over, Dane's step, exactly as for install.
  if [ "$OLD_PREFIX" != "$PREFIX" ] && [ -z "$TAKE_OVER" ]; then
    local others=() prog
    for job in "${SKILLS[@]}" "$RELAY"; do
      [ -f "$(old_plist_of "$job")" ] || continue
      prog="$(plist_string ProgramArguments "$(old_plist_of "$job")")"; prog="${prog:-(could not read)}"
      [ "$prog" = "$(program_of "$job")" ] || others+=("$(old_label_of "$job") (runs $prog)")
    done
    if [ "${#others[@]}" -gt 0 ]; then
      echo "Refusing to rename: these old jobs run something other than Spirality's runner (the project's own copy of the loop), and the rename would stop and remove them:" >&2
      printf '  %s\n' "${others[@]}" >&2
      echo "That is part of switching the project over to Spirality's lanes, a step Dane approves. With his word, run again with --take-over." >&2
      exit 1
    fi
  fi

  # What there is to move. Jobs: any old one with a plist or a loaded job.
  # When only the lane name changes the old jobs ARE the current ones: they
  # write the old-named files, so they are stopped before the files move and
  # started again by the install below.
  for job in "${SKILLS[@]}" "$RELAY"; do
    if [ -f "$(old_plist_of "$job")" ] || [ -n "$(loaded_line "$(old_label_of "$job")")" ]; then old_jobs+=("$job"); fi
  done
  collect_entries() {
    entries=()
    [ "$OLD_LANE" != "$LANE" ] || return 0
    for entry in "$LOG_DIR/$OLD_LANE-"*; do
      { [ -e "$entry" ] || [ -L "$entry" ]; } && entries+=("$entry")
    done
    return 0
  }
  collect_entries

  if [ -n "$DRY_RUN" ]; then
    echo "Dry run: nothing is stopped, moved or started."
    echo "Jobs to stop and remove (${#old_jobs[@]}):"
    for job in ${old_jobs[@]+"${old_jobs[@]}"}; do echo "  $(old_label_of "$job")  ($(old_plist_of "$job"))"; done
    echo "Files and folders to move (${#entries[@]}):"
    for entry in ${entries[@]+"${entries[@]}"}; do
      rest="${entry#"$LOG_DIR/$OLD_LANE-"}"; dst="$LOG_DIR/$LANE-$rest"
      if [ -e "$dst" ]; then echo "  $entry  ->  $dst  (the new name exists: the old content is appended)"; else echo "  $entry  ->  $dst"; fi
    done
    echo "Jobs to install and start under the new names: ${SKILLS[*]} $RELAY (prefix $PREFIX)"
    busy="$(busy_lanes)"
    if [ -n "$busy" ]; then echo "Passes running now (a real run waits for them to end):"; while IFS= read -r line; do echo "  $line"; done <<< "$busy"; else echo "No old lane is in the middle of a pass right now."; fi
    echo "Nothing was changed."
    return 0
  fi

  # Wait until no old lane is in the middle of a pass. Past the limit, change
  # nothing and name the busy lanes. The wait is repeated for each job right
  # before it is stopped: a lane that wakes while an earlier one is being
  # stopped must not be cut off.
  wait_idle() {
    local busy first=yes deadline=$(( SECONDS + RENAME_WAIT ))
    while :; do
      busy="$(busy_lanes "$@")"
      [ -z "$busy" ] && return 0
      if [ "$SECONDS" -ge "$deadline" ]; then
        echo "NOT RENAMED: still in the middle of a pass after ${RENAME_WAIT}s:" >&2
        while IFS= read -r line; do echo "  $line" >&2; done <<< "$busy"
        return 1
      fi
      [ -n "$first" ] && echo "Waiting for these passes to end (up to ${RENAME_WAIT}s):" && while IFS= read -r line; do echo "  $line"; done <<< "$busy"
      first=""
      sleep "$RENAME_POLL"
    done
  }
  if [ "${#old_jobs[@]}" -gt 0 ] && ! wait_idle ${old_jobs[@]+"${old_jobs[@]}"}; then
    echo "Nothing was stopped or moved. Run this again once they finish." >&2
    exit 1
  fi

  local stopped=()
  for job in ${old_jobs[@]+"${old_jobs[@]}"}; do
    label="$(old_label_of "$job")"
    if ! wait_idle "$job"; then
      [ "${#stopped[@]}" -gt 0 ] && echo "  Already stopped (plists left in place; start one again with: $(start_command "gui/$(id -u)" "<its plist>")): ${stopped[*]}" >&2
      echo "Nothing was moved. Run this again once it finishes." >&2
      exit 1
    fi
    if ! stop_job_in "gui/$(id -u)" "$label"; then
      echo "FAILED at step 'stop the old jobs': $label is still loaded." >&2
      [ "${#stopped[@]}" -gt 0 ] && echo "  Already stopped (plists left in place; start one again with: $(start_command "gui/$(id -u)" "<its plist>")): ${stopped[*]}" >&2
      exit 1
    fi
    stopped+=("$label")
    echo "Stopped $label."
  done
  if [ "$OLD_PREFIX" != "$PREFIX" ]; then
    for job in ${old_jobs[@]+"${old_jobs[@]}"}; do
      rm -f "$(old_plist_of "$job")"
      if [ -n "$(loaded_line "$(old_label_of "$job")")" ] || [ -e "$(old_plist_of "$job")" ]; then
        echo "FAILED at step 'remove the old jobs': $(old_label_of "$job") is still there." >&2
        exit 1
      fi
    done
  fi

  mkdir -p "$LOG_DIR"
  # Again, now the jobs are stopped: a wake or stamp made during the wait is
  # moved too, and the count says what really moved.
  collect_entries
  for entry in ${entries[@]+"${entries[@]}"}; do
    rest="${entry#"$LOG_DIR/$OLD_LANE-"}"; dst="$LOG_DIR/$LANE-$rest"
    if ! move_entry "$entry" "$dst"; then
      echo "FAILED at step 'move the logs and locks': $entry did not reach $dst. The old jobs are stopped; nothing else was moved after it." >&2
      exit 1
    fi
  done

  # The new jobs, the normal way (its own read-backs and exit code).
  install
  for job in "${SKILLS[@]}" "$RELAY"; do
    if [ -z "$(loaded_line "$(label_of "$job")")" ]; then
      echo "FAILED at step 'start the new jobs': $(label_of "$job") is not loaded." >&2
      exit 1
    fi
  done
  echo "Renamed: ${#old_jobs[@]} old job(s) removed, ${#entries[@]} file(s) moved, the new jobs are loaded."
}

# ---------------------------------------------------------------------------
# The tracker and its backup as system services (SP-491).

# Refuses (exit 1) anything the system services cannot be made for.
system_preflight() {
  if [ -n "$PROJECT_DIR" ]; then
    echo "Refusing: the tracker is Spirality's own service, never installed for a project. Run it without --project." >&2
    exit 1
  fi
  if ! tracker_configured || [ -z "$TRACKER_DATA_DIR" ]; then
    echo "Refusing: the project config names no trackerPort or no trackerDataDir, so there is no tracker to install." >&2
    exit 1
  fi
  # Printing writes nothing, so it may run anywhere; a job is never pointed
  # at a worktree, which is deleted when its work ships.
  if [ "${1:-}" != print ] && [ -f "$REPO/.git" ] && grep -q '^gitdir:.*worktrees' "$REPO/.git" 2>/dev/null; then
    echo "Refusing: $REPO is a worktree, and worktrees get deleted when their work ships. Run this from the main checkout." >&2
    exit 1
  fi
}

# Run without sudo, a system step changes nothing and says the one command.
need_root() {
  local verb="$1"
  [ -n "$AS_ROOT" ] && return 0
  echo "Nothing was changed: $verb needs administrator rights, because the plists live in $DAEMONS_DIR."
  echo "Run this one command on this Mac (it asks for the administrator password):"
  echo
  echo "  sudo $REPO/scripts/install_loop_runner.sh $2"
  echo
  exit 3
}

# Both system plists, each after a line naming its file; nothing is written.
print_system_plists() {
  local node
  system_preflight print
  node="$(PATH="$LAUNCHD_PATH" command -v node)"
  echo "=== $(daemon_plist_of "$TRACKER")"; tracker_plist "$node" "$TARGET_USER"
  echo "=== $(daemon_plist_of "$BACKUP")"; backup_plist "$node" "$TARGET_USER"
}

# A folder or file made by root for the jobs belongs to the user they run as,
# so the server, the backup and the log trim can still write it.
own_by_user() { chown "$TARGET_USER" "$@"; }

# put_system_plist SRC DEST: copy a plist into the system folder, owned by root.
put_system_plist() { cp "$1" "$2" && chmod 644 "$2" && chown root:wheel "$2"; }

# install_system_job JOB TEXT: put one job in the system domain. The desktop
# copy is stopped and set aside first (two trackers would fight over the
# port), and a system copy already there (a re-run) is saved; both are only
# deleted once the new system copy is loaded and, for the tracker, answers.
# If it does not, the new copy is removed and whatever ran before goes back:
# the saved system copy, or else the desktop copy (SP-491 review: a failed
# re-run once left no tracker at all).
install_system_job() {
  local job="$1" text="$2" label plist agent tmp aside="" prev="" uid
  label="$(label_of "$job")"; plist="$(daemon_plist_of "$job")"; agent="$(plist_of "$job")"
  uid="$(id -u "$TARGET_USER")"
  tmp="$(mktemp)"
  printf '%s\n' "$text" > "$tmp"
  if ! plutil -lint -s "$tmp"; then
    echo "NOT LOADED: $label — the plist did not pass plutil -lint, so nothing was changed for it." >&2
    rm -f "$tmp"; return 1
  fi
  if [ -f "$agent" ] || job_listed_in "gui/$uid" "$label"; then
    if ! stop_job_in "gui/$uid" "$label"; then
      echo "NOT LOADED: $label — the desktop-session copy did not stop, so the system copy was not started beside it." >&2
      echo "          The stop was already asked for and may still finish. If $label is not running a minute from now, start it again (as yourself, no sudo): $(start_command "gui/$uid" "$agent")" >&2
      rm -f "$tmp"; return 1
    fi
    if [ -f "$agent" ]; then
      aside="$LOG_DIR/$LANE-$job.desktop-copy.plist"
      mv "$agent" "$aside"
      echo "Stopped the desktop-session copy of $label and set its plist aside at $aside."
    fi
  fi
  if [ -f "$plist" ]; then
    prev="$(mktemp)"
    cp "$plist" "$prev"
  fi
  if ! stop_job_in system "$label"; then
    echo "NOT LOADED: $label — the system copy already running did not stop, so its plist ($plist) was left as it was." >&2
    echo "          The stop was already asked for and may still finish. If $label is not running a minute from now, start it again: $(start_command system "$plist")" >&2
    rm -f "$tmp" "$prev"
    restore_desktop_copy "$label" "$uid" "$aside" "$agent"
    return 1
  fi
  if put_system_plist "$tmp" "$plist" && load_job_in system "$label" "$plist"; then
    if [ "$job" != "$TRACKER" ] || wait_tracker_answers; then
      rm -f "$tmp" "$prev"
      [ -z "$aside" ] || rm -f "$aside"
      echo "Installed $label as a system service ($plist), run as $TARGET_USER."
      return 0
    fi
    echo "NOT ANSWERING: $label — launchd has it, but $(tracker_url)/me did not answer 401 within ${TRACKER_ANSWER_WAIT_SECONDS:-60}s. Its log says why: $(log_of "$TRACKER")" >&2
  fi
  stop_job_in system "$label" || true
  rm -f "$tmp" "$plist"
  echo "NOT INSTALLED: $label as a system service; the new plist was removed from $DAEMONS_DIR." >&2
  if [ -n "$prev" ]; then
    put_system_plist "$prev" "$plist"
    rm -f "$prev"
    if load_job_in system "$label" "$plist"; then
      echo "          The system service as it was before is back in place and running ($plist)." >&2
    else
      echo "          The system service's earlier plist is back at $plist, but did not load. Start it with: $(start_command system "$plist")" >&2
    fi
  fi
  restore_desktop_copy "$label" "$uid" "$aside" "$agent"
  return 1
}

# restore_desktop_copy LABEL UID ASIDE AGENT: put a set-aside desktop plist
# back where it was and load it (nothing when none was set aside). Only when
# no system copy is running: with one back in place (a re-run from the state
# where both were installed), or one that did not stop, a desktop copy beside
# it would fight it for the port (SP-491 review), so the desktop plist stays
# set aside, kept, and the line says where.
restore_desktop_copy() {
  local label="$1" uid="$2" aside="$3" agent="$4"
  [ -n "$aside" ] || return 0
  if job_listed_in system "$label"; then
    echo "          The desktop-session copy stays set aside at $aside, because the system copy runs and two copies would fight over the port." >&2
    return 0
  fi
  mv "$aside" "$agent"
  if load_job_in "gui/$uid" "$label" "$agent"; then
    echo "          The desktop-session copy is back in place and running ($agent)." >&2
  else
    echo "          The desktop-session copy is back at $agent, but did not load (no one is logged in?); it starts at the next login." >&2
  fi
}

system_install() {
  local node failed=() f
  system_preflight
  need_root "making the tracker and its nightly backup system services" --system-tracker
  node="$(PATH="$LAUNCHD_PATH" command -v node)" || { echo "Cannot find node on launchd's PATH ($LAUNCHD_PATH)." >&2; exit 1; }
  # Made, if missing, for the user the jobs run as.
  for f in "$TRACKER_DATA_DIR" "$TRACKER_BACKUP_DIR" "$LOG_DIR"; do
    [ -d "$f" ] || { mkdir -p "$f" && own_by_user "$f"; }
  done
  # launchd opens the log before the job runs: made by root, the user's own
  # log trim could not cut it.
  for f in "$(log_of "$TRACKER")" "$(log_of "$BACKUP")"; do
    [ -e "$f" ] || { touch "$f" && own_by_user "$f"; }
  done
  install_system_job "$TRACKER" "$(tracker_plist "$node" "$TARGET_USER")" || failed+=("$(label_of "$TRACKER")")
  install_system_job "$BACKUP" "$(backup_plist "$node" "$TARGET_USER")" || failed+=("$(label_of "$BACKUP")")
  echo
  status_tracker
  if [ "${#failed[@]}" -gt 0 ]; then
    echo >&2
    echo "FAILED: ${#failed[@]} job(s) are NOT system services: ${failed[*]} (the lines above say why and where each one is now)." >&2
    exit 1
  fi
  echo
  echo "Done: the tracker answers, run by the system at boot."
  # The site stays up without the key file, so it does not fail the install,
  # but email and suggestions would be off after the next restart: say so
  # where it cannot be missed, after the Done line.
  if ! keys_line >/dev/null; then
    echo
    echo "NOT YET: email and suggestions after a restart with nobody logged in. The KEYS NOT READY line above"
    echo "says why; its two commands (the token script first, then the tracker restart) fix it, no sudo."
  fi
  echo "Check the next text you get from the tracker: texts go through the Messages app, and whether"
  echo "Messages still sends them for a system service can only be seen on the real switch."
  echo "If no text comes, or anything else is wrong, undo with: sudo $REPO/scripts/install_loop_runner.sh --uninstall-system-tracker"
}

# Take the system services out and put the desktop-session copies back, so
# the undo is one command.
system_uninstall() {
  local node uid s failed=() agent
  system_preflight
  need_root "taking the tracker and its nightly backup out of the system services" --uninstall-system-tracker
  node="$(PATH="$LAUNCHD_PATH" command -v node)" || { echo "Cannot find node on launchd's PATH ($LAUNCHD_PATH)." >&2; exit 1; }
  uid="$(id -u "$TARGET_USER")"
  # The desktop copies load into the user's desktop session. With nobody
  # logged in (the undo run over SSH, say) there is none, and removing the
  # system service would take the site down until the next login, so it
  # refuses first, changing nothing (SP-491 review).
  if ! launchctl print "gui/$uid" >/dev/null 2>&1; then
    echo "Refusing: $TARGET_USER has no desktop session on this Mac right now (launchctl print gui/$uid found none), so the desktop-session copies could not start and the tracker would be down until the next login. Nothing was changed. Log in on the Mac (Screen Sharing works), then run this again." >&2
    exit 1
  fi
  for s in "$TRACKER" "$BACKUP"; do
    # A desktop copy already running (left by an install that rolled back)
    # would make launchd refuse the load below, so it is stopped first, as
    # the install does.
    if ! stop_job_in "gui/$uid" "$(label_of "$s")"; then
      echo "          The system service $(label_of "$s") was left as it was. The stop of the desktop copy was already asked for and may still finish; if $(label_of "$s") is not running a minute from now, start it again (as yourself, no sudo): $(start_command "gui/$uid" "$(plist_of "$s")")" >&2
      failed+=("$(label_of "$s")"); continue
    fi
    if ! stop_job_in system "$(label_of "$s")"; then
      echo "          Its plist was left in place. The stop was already asked for and may still finish; if $(label_of "$s") is not running a minute from now, start it again: $(start_command system "$(daemon_plist_of "$s")")" >&2
      failed+=("$(label_of "$s")"); continue
    fi
    rm -f "$(daemon_plist_of "$s")"
    echo "Removed the system service $(label_of "$s")."
    agent="$(plist_of "$s")"
    mkdir -p "$(dirname "$agent")"
    if [ "$s" = "$TRACKER" ]; then tracker_plist "$node" > "$agent"; else backup_plist "$node" > "$agent"; fi
    own_by_user "$agent"
    if load_job_in "gui/$uid" "$(label_of "$s")" "$agent"; then
      echo "Installed $(label_of "$s") as a desktop-session job again ($agent)."
    else
      echo "Wrote $agent, but it did not load now (no one is logged in?); it starts at the next login." >&2
      failed+=("$(label_of "$s")")
    fi
  done
  echo
  status_tracker
  if [ "${#failed[@]}" -gt 0 ]; then
    echo >&2
    echo "FAILED: ${#failed[@]} job(s) are not running as desktop-session jobs now: ${failed[*]}." >&2
    exit 1
  fi
}

if [ -n "$DRY_RUN" ] && [ "$ACTION" != rename ]; then
  echo "Refusing: --dry-run only goes with --rename-from / --rename-from-name." >&2
  exit 2
fi

case "$ACTION" in
  uninstall) uninstall ;;
  status)    status ;;
  print)     print_plists ;;
  print-expected) print_expected_plists ;;
  install)   install ;;
  rename)    rename ;;
  system)    system_install ;;
  unsystem)  system_uninstall ;;
  print-system) print_system_plists ;;
esac
