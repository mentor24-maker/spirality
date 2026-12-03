#!/bin/bash
#
# Put the tracker on the internet over https, through Tailscale Funnel
# (SP-152): its API, so an outside site's server (StarCaster's, on Vercel) can
# call it, and its page behind sign-in (SP-162), so the team can open it.
#
#   ./scripts/install_tracker_funnel.sh            # put the route on (or check it is on)
#   ./scripts/install_tracker_funnel.sh --status   # is it on? does it answer from outside?
#   ./scripts/install_tracker_funnel.sh --off      # take the route off
#
#   sudo ./scripts/install_tracker_funnel.sh --system-tailscale            # run tailscaled as a system service
#   sudo ./scripts/install_tracker_funnel.sh --uninstall-system-tailscale  # put the desktop-session job back
#   ./scripts/install_tracker_funnel.sh --print-system-plist               # print that plist; writes nothing
#
# Everything comes from the project config (spirality.project.json):
#   trackerPublicUrl  the public address, e.g. https://mac-mini.tail7fc5c6.ts.net:8443;
#                     its port is the Funnel port (443, 8443 or 10000)
#   trackerPort       the tracker on this machine, reached as http://127.0.0.1:<port>
#   tailscaleLabel    the launchd job that keeps tailscaled running
#   tailscaleSocket   tailscaled's socket (it runs without root, so every call names it);
#                     its folder holds tailscaled's saved state (the sign-in,
#                     the machine's name and the Funnel routes)
#   logDir, projectSlug  where the system service's log goes
#
# TAILSCALED AS A SYSTEM SERVICE (SP-492). A desktop-session job stops when
# the Mac's desktop session ends: on 2026-12-01 a WindowServer hang ended
# it, tailscaled went with it, and the public address answered 502 until
# Dane logged in again. --system-tailscale (run with sudo, by Dane) writes
# tailscaleLabel to /Library/LaunchDaemons, run as the Mac's own user, so
# macOS starts it at boot with nobody logged in. It runs the same tailscaled
# with the same state folder and socket as the job it replaces, so there is
# no new sign-in, the machine keeps its Tailscale name, and every other tool
# that talks to that socket keeps working. The desktop-session job on the
# same socket (found by its plist, whatever its label) is stopped and its
# plist set aside first, because two tailscaleds on one state folder fight;
# if the system copy does not come up signed in under the public name, it is
# removed and whatever ran before is put back. --uninstall-system-tailscale
# is the undo. Without sudo, both change nothing and print the one command.
#
# WHAT IT NEVER TOUCHES. Only the one https port in trackerPublicUrl is
# written. Every other Funnel and serve route (StarCaster's on 443) is read
# before and after, and a change to any of them is reported as a failure.
# The tailnet access rules are not part of this script at all, and Funnel
# traffic does not pass through them.
#
# THE ROUTE SURVIVES A REBOOT. `funnel --bg` is saved in tailscaled's own
# state, so it comes back whenever tailscaled does; nothing here is a launchd
# job of its own.
#
# IT REFUSES TO PUBLISH OLD CODE. Before the route goes on, the running
# tracker must answer a request marked as coming through Funnel with the
# Strict-Transport-Security header, which only a tracker that knows about
# the public address sends (with the Secure cookie). A tracker still on
# older code would be published without either.
#
# Exit: 0 on (or off, for --off) and checked; 1 a step failed or a check did
# not pass; 2 bad usage or an unusable config; 3 refused (old tracker code, or
# the port already carries someone else's route), or a system step run
# without sudo (nothing changed).

set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

usage() { echo "usage: $0 [--status | --off | --system-tailscale | --uninstall-system-tailscale | --print-system-plist]" >&2; exit 2; }
[ $# -le 1 ] || usage
MODE="${1:-}"
case "$MODE" in ""|--install|--status|--off|--system-tailscale|--uninstall-system-tailscale|--print-system-plist) ;; *) usage ;; esac

# Who tailscaled runs as. Under sudo (only the system steps and --status may
# be), that is the Mac user who ran sudo, never root, and HOME becomes that
# user's own, so every ~ in the project config names that user's folders.
AS_ROOT=""
if [ "$(id -u)" = 0 ]; then
  case "$MODE" in
    --system-tailscale|--uninstall-system-tailscale|--status|--print-system-plist) ;;
    *) echo "Refusing: run as root, this script only does --system-tailscale, --uninstall-system-tailscale and --status. Run it without sudo." >&2; exit 1 ;;
  esac
  TARGET_USER="${SUDO_USER:-}"
  if [ -z "$TARGET_USER" ] || [ "$TARGET_USER" = root ] || ! [[ "$TARGET_USER" =~ ^[A-Za-z_][A-Za-z0-9_.-]*$ ]]; then
    echo "Refusing: run this with sudo from the account of the Mac user tailscaled runs as (not from a root shell)." >&2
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

cfg() { node "$REPO/scripts/project_config.mjs" "$1"; }
PUBLIC_URL="$(cfg trackerPublicUrl)" || exit 2
TRACKER_PORT="$(cfg trackerPort)" || exit 2
TS_LABEL="$(cfg tailscaleLabel)" || exit 2
SOCKET="$(cfg tailscaleSocket)" || exit 2
LOG_DIR="$(cfg logDir)" || exit 2
SLUG="$(cfg projectSlug)" || exit 2
for pair in "trackerPublicUrl=$PUBLIC_URL" "trackerPort=$TRACKER_PORT" "tailscaleLabel=$TS_LABEL" "tailscaleSocket=$SOCKET"; do
  if [ -z "${pair#*=}" ]; then
    echo "The project config does not set \"${pair%%=*}\", which this script needs." >&2
    exit 2
  fi
done

# The public name and the Funnel port, from the address (no port written is 443).
read -r PUBLIC_NAME FUNNEL_PORT < <(node -e '
  const u = new URL(process.argv[1]);
  console.log(u.hostname, u.port || "443");
' "$PUBLIC_URL")
ROUTE_KEY="$PUBLIC_NAME:$FUNNEL_PORT"
TARGET="http://127.0.0.1:$TRACKER_PORT"
LOCAL_ME="$TARGET/me"
PUBLIC_ME="$PUBLIC_URL/me"

find_ts() {
  local c
  for c in /opt/homebrew/opt/tailscale/bin/tailscale /opt/homebrew/bin/tailscale /usr/local/bin/tailscale; do
    [ -x "$c" ] && { echo "$c"; return 0; }
  done
  return 1
}
# TAILSCALE_BIN, TAILSCALED_BIN and LAUNCHCTL_BIN stand in for the real ones
# in the tests only, as SPIRALITY_DAEMONS_DIR and SPIRALITY_AGENTS_DIR stand
# in for the two plist folders.
TS="${TAILSCALE_BIN:-}"
[ -n "$TS" ] || TS="$(find_ts)" || { echo "tailscale is not installed here (brew install tailscale)." >&2; exit 1; }
ts() { "$TS" --socket "$SOCKET" "$@"; }
launchctl() { if [ -n "${LAUNCHCTL_BIN:-}" ]; then "$LAUNCHCTL_BIN" "$@"; else command launchctl "$@"; fi; }
# The launchd helpers the tracker's own system service uses (SP-491).
source "$REPO/scripts/lib/launchd_reload.sh"
DAEMONS_DIR="${SPIRALITY_DAEMONS_DIR:-/Library/LaunchDaemons}"
AGENTS_DIR="${SPIRALITY_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
DAEMON_PLIST="$DAEMONS_DIR/$TS_LABEL.plist"
STATE_DIR="$(dirname "$SOCKET")"
TS_LOG="$LOG_DIR/$SLUG-tailscaled.log"
# Where a desktop-session job's plist waits while the system service runs.
aside_of() { echo "$LOG_DIR/$SLUG-tailscaled.set-aside.$1.plist"; }

# The serve config as JSON ({} when there is none), or a failure.
serve_json() {
  local out
  out="$(ts serve status --json 2>&1)" || { echo "could not read Tailscale's routes: $out" >&2; return 1; }
  [ -n "$out" ] || out='{}'
  printf '%s' "$out"
}

# What the config says about our port: "ours", "none", or "other: <why>".
route_state() {
  node -e '
    const cfg = JSON.parse(process.argv[1] || "{}");
    const [key, port, target] = process.argv.slice(2);
    const web = cfg.Web?.[key];
    const tcp = cfg.TCP?.[port];
    if (!web && !tcp) { console.log("none"); process.exit(0); }
    const handlers = Object.entries(web?.Handlers ?? {});
    const ours = handlers.length === 1 && handlers[0][0] === "/" && String(handlers[0][1].Proxy ?? "").replace(/\/+$/, "") === target;
    if (!ours) { console.log(`other: port ${port} carries ${JSON.stringify(web?.Handlers ?? tcp)}`); process.exit(0); }
    console.log(cfg.AllowFunnel?.[key] ? "ours" : "other: the route is there but Funnel is not on for it");
  ' "$1" "$ROUTE_KEY" "$FUNNEL_PORT" "$TARGET"
}

# Every route except ours, as one line of JSON, to compare before and after.
others_of() {
  node -e '
    const cfg = JSON.parse(process.argv[1] || "{}");
    const [key, port] = process.argv.slice(2);
    const strip = (o, k) => { const c = { ...(o ?? {}) }; delete c[k]; return c; };
    const sorted = (v) => v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
    console.log(JSON.stringify(sorted({ ...cfg, TCP: strip(cfg.TCP, port), Web: strip(cfg.Web, key), AllowFunnel: strip(cfg.AllowFunnel, key) })));
  ' "$1" "$ROUTE_KEY" "$FUNNEL_PORT"
}

# The HTTP status of a GET, or 000 when nothing answered.
status_of() { curl -s -o /dev/null -m 15 -w '%{http_code}' "$@" || true; }

# The first <string> after <key>$1</key> in plist $2, read as text.
plist_string() {
  awk -v k="<key>$1</key>" 'found && /<string>/ { sub(/.*<string>/, ""); sub(/<\/string>.*/, ""); print; exit } index($0, k) { found = 1 }' "$2" 2>/dev/null
}

# The labels of the desktop-session jobs that run tailscaled on our socket,
# one a line: the job a system service replaces, whatever it is called
# (on the Mini, StarCaster's), found by its plist naming the same socket.
desktop_jobs() {
  local f label
  for f in "$AGENTS_DIR"/*.plist; do
    [ -f "$f" ] || continue
    grep -qF -- "<string>--socket=$SOCKET</string>" "$f" || continue
    grep -q '<string>[^<]*/tailscaled</string>' "$f" || continue
    label="$(plist_string Label "$f")"
    [ -n "$label" ] && echo "$label"
  done
  return 0
}

# desktop_row LABEL: the job's loaded line in the desktop session. Under
# sudo, `launchctl list` shows only the system domain, so it asks the Mac
# user's own gui/<uid> domain by name instead.
desktop_row() {
  local listing
  if [ -n "$AS_ROOT" ]; then job_line_in "gui/$(id -u "$TARGET_USER")" "$1"; return 0; fi
  listing="$(launchctl list 2>/dev/null || true)"
  # The label column must be the label exactly: a longer label that starts
  # the same (com.x.tailscaled.other) is a different job.
  awk -F '\t' -v label="$1" '$3 == label' <<<"$listing"
}

# The command that makes tailscaled a system service.
system_command() { echo "sudo $REPO/scripts/install_tracker_funnel.sh --system-tailscale"; }

tailscaled_line() {
  local row label
  if [ -f "$DAEMON_PLIST" ]; then
    row="$(job_line_in system "$TS_LABEL")"
    if [ -n "$row" ]; then
      echo "tailscaled: system service $TS_LABEL — $row (macOS starts it at boot, with nobody logged in)"
      return 0
    fi
    echo "tailscaled: NOT loaded — the system service $TS_LABEL is installed ($DAEMON_PLIST) but launchd does not have it; start it: sudo launchctl bootstrap system $DAEMON_PLIST"
    return 1
  fi
  row="$(desktop_row "$TS_LABEL")"
  if [ -z "$row" ]; then
    while IFS= read -r label; do
      [ -n "$label" ] || continue
      row="$(desktop_row "$label")"
      [ -n "$row" ] && break
    done < <(desktop_jobs)
  fi
  if [ -n "$row" ]; then
    echo "tailscaled: desktop-session job — $row. It stops when the Mac's desktop session ends, and the public address with it; to start it at boot instead: $(system_command)"
    return 0
  fi
  echo "tailscaled: NOT loaded under $TS_LABEL — Funnel cannot carry anything until it is"
  return 1
}

show_status() {
  local ok=0 json state code
  echo "public:     $PUBLIC_URL -> $TARGET (Funnel port $FUNNEL_PORT)"
  tailscaled_line || ok=1
  if ! json="$(serve_json)"; then return 1; fi
  state="$(route_state "$json")"
  case "$state" in
    ours) echo "funnel:     on — $PUBLIC_URL proxies to $TARGET" ;;
    none) echo "funnel:     OFF — nothing is published on port $FUNNEL_PORT; put it on with $0"; ok=1 ;;
    *)    echo "funnel:     NOT OURS — $state"; ok=1 ;;
  esac
  code="$(status_of "$LOCAL_ME")"
  echo "tracker:    $LOCAL_ME answers $code (401 = up, not signed in)"
  [ "$code" = 401 ] || ok=1
  if [ "$state" = ours ]; then
    code="$(status_of "$PUBLIC_ME")"
    echo "outside:    $PUBLIC_ME answers $code (401 = reached, not signed in)"
    [ "$code" = 401 ] || ok=1
  fi
  return $ok
}

# 0 when the running tracker answers as code that knows the public address does.
tracker_is_ready() {
  local headers
  headers="$(curl -s -m 10 -o /dev/null -D - -H 'X-Forwarded-Proto: https' "$LOCAL_ME" 2>/dev/null || true)"
  [ -n "$headers" ] || { echo "The tracker does not answer at $LOCAL_ME; start it first (scripts/install_loop_runner.sh --status)." >&2; return 1; }
  printf '%s' "$headers" | grep -qi '^strict-transport-security:' && return 0
  echo "The tracker at $LOCAL_ME is running code from before SP-152: it would be published with no Secure cookie and no Strict-Transport-Security." >&2
  echo "Restart it onto main first (kill \$(lsof -nP -t -iTCP:$TRACKER_PORT -sTCP:LISTEN); launchd starts it again), then run this again." >&2
  return 3
}

# On a port Funnel has not served before, Tailscale fetches its certificate
# on the first call, which can take a minute: the route is written, but the
# outside address does not answer yet. Try it for a while before the status
# says it does not answer, and say why the wait.
OUTSIDE_TRIES="${FUNNEL_OUTSIDE_TRIES:-12}"
OUTSIDE_PAUSE="${FUNNEL_OUTSIDE_PAUSE:-5}"
wait_for_outside() {
  local i code
  for ((i = 1; i <= OUTSIDE_TRIES; i++)); do
    code="$(status_of "$PUBLIC_ME")"
    [ "$code" = 401 ] && return 0
    [ "$i" = 1 ] && echo "Waiting for $PUBLIC_ME to answer (a new Funnel port's certificate can take a minute)..."
    [ "$i" -lt "$OUTSIDE_TRIES" ] && sleep "$OUTSIDE_PAUSE"
  done
  echo "The route is on, but $PUBLIC_ME has not answered 401 yet. Run $0 --status again in a minute." >&2
}

put_on() {
  local before after state rc
  tailscaled_line >/dev/null || { tailscaled_line >&2; exit 1; }
  rc=0; tracker_is_ready || rc=$?
  [ "$rc" = 0 ] || exit "$rc"
  before="$(serve_json)" || exit 1
  state="$(route_state "$before")"
  if [ "${state%%:*}" = other ]; then
    echo "Refusing: $state. This script only writes a port nobody else uses." >&2
    exit 3
  fi
  if [ "$state" = none ]; then
    echo "Putting $PUBLIC_URL on, leading to $TARGET..."
    ts funnel --bg --yes --https="$FUNNEL_PORT" "$TARGET" >/dev/null || { echo "FAILED: tailscale funnel did not take the route." >&2; exit 1; }
  else
    echo "The route was already on."
  fi
  after="$(serve_json)" || exit 1
  if [ "$(route_state "$after")" != ours ]; then
    echo "FAILED: read back, port $FUNNEL_PORT is $(route_state "$after"), not the tracker." >&2
    exit 1
  fi
  if [ "$(others_of "$before")" != "$(others_of "$after")" ]; then
    echo "FAILED: another route changed while this one went on. Before: $(others_of "$before")" >&2
    echo "        After:  $(others_of "$after")" >&2
    exit 1
  fi
  echo "Read back: port $FUNNEL_PORT leads to the tracker, and every other route is as it was."
  wait_for_outside
  echo
  show_status
}

take_off() {
  local before after state
  before="$(serve_json)" || exit 1
  state="$(route_state "$before")"
  if [ "$state" = none ]; then echo "The route is already off: nothing is published on port $FUNNEL_PORT."; return 0; fi
  if [ "$state" != ours ]; then echo "Refusing: $state. This script only takes off its own route." >&2; exit 3; fi
  ts funnel --yes --https="$FUNNEL_PORT" off >/dev/null || { echo "FAILED: tailscale did not take the route off." >&2; exit 1; }
  after="$(serve_json)" || exit 1
  if [ "$(route_state "$after")" != none ]; then echo "FAILED: read back, port $FUNNEL_PORT still carries $(route_state "$after")." >&2; exit 1; fi
  if [ "$(others_of "$before")" != "$(others_of "$after")" ]; then echo "FAILED: another route changed while this one came off." >&2; exit 1; fi
  echo "Taken off and read back: nothing is published on port $FUNNEL_PORT; every other route is as it was."
}

# ── tailscaled as a system service (SP-492) ──────────────────────────────

find_tsd() {
  local c
  for c in /opt/homebrew/opt/tailscale/bin/tailscaled /opt/homebrew/bin/tailscaled /usr/local/bin/tailscaled; do
    [ -x "$c" ] && { echo "$c"; return 0; }
  done
  return 1
}

# The system service's plist: the same tailscaled, state folder and socket
# as the desktop-session job it replaces, run as the Mac's own user.
system_plist() {
  local tsd="$1"
  cat <<PLIST_BODY
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$TS_LABEL</string>
    <key>UserName</key>
    <string>$TARGET_USER</string>
    <key>InitGroups</key>
    <true/>
    <key>ProgramArguments</key>
    <array>
        <string>$tsd</string>
        <string>--tun=userspace-networking</string>
        <string>--statedir=$STATE_DIR</string>
        <string>--socket=$SOCKET</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>HOME</key>
        <string>$HOME</string>
    </dict>
    <key>KeepAlive</key>
    <true/>
    <key>RunAtLoad</key>
    <true/>
    <key>ThrottleInterval</key>
    <integer>10</integer>
    <key>StandardOutPath</key>
    <string>$TS_LOG</string>
    <key>StandardErrorPath</key>
    <string>$TS_LOG</string>
</dict>
</plist>
PLIST_BODY
}

# Run without sudo, a system step changes nothing and says the one command.
need_root() {
  [ -n "$AS_ROOT" ] && return 0
  echo "Nothing was changed: $1 needs administrator rights, because the plist lives in $DAEMONS_DIR."
  echo "Run this one command on this Mac (it asks for the administrator password):"
  echo
  echo "  sudo $REPO/scripts/install_tracker_funnel.sh $2"
  echo
  exit 3
}

# What tailscaled says through the socket: "ok", or what is wrong. "ok" only
# when it is signed in and running under the public address's own name, so a
# copy that lost its sign-in, or came back as mac-mini-1, is never kept.
ts_state() {
  local out
  out="$(ts status --json 2>/dev/null)" || { echo "it does not answer on $SOCKET yet"; return 0; }
  node -e '
    let s; try { s = JSON.parse(process.argv[1]); } catch { console.log("its status could not be read"); process.exit(0); }
    const name = String(s.Self?.DNSName ?? "").replace(/\.$/, "");
    if (s.BackendState === "NeedsLogin") console.log("it needs a browser sign-in (NeedsLogin)");
    else if (s.BackendState !== "Running") console.log(`it is ${s.BackendState || "in no state"}, not Running`);
    else if (name !== process.argv[2]) console.log(`it runs as ${name || "no name"}, not ${process.argv[2]}, so the public address would not reach it`);
    else console.log("ok");
  ' "$out" "$PUBLIC_NAME"
}

# Wait for tailscaled to come up signed in under the public name.
wait_ts_ready() {
  local deadline state
  deadline=$(( SECONDS + ${TS_READY_WAIT_SECONDS:-60} ))
  while :; do
    state="$(ts_state)"
    [ "$state" = ok ] && return 0
    if [ "$SECONDS" -ge "$deadline" ]; then echo "$state"; return 1; fi
    sleep 2
  done
}

put_system_plist() { cp "$1" "$2" && chmod 644 "$2" && chown root:wheel "$2"; }

# Put back the desktop-session jobs set aside by an install, and load them.
# Never while the system copy runs: two tailscaleds on one state folder fight.
restore_desktop_jobs() {
  local uid="$1" f label agent n=0
  if job_listed_in system "$TS_LABEL"; then
    echo "          The desktop-session job stays set aside, because the system copy runs and two copies would fight over Tailscale's state." >&2
    return 0
  fi
  for f in "$LOG_DIR/$SLUG-tailscaled.set-aside."*.plist; do
    [ -f "$f" ] || continue
    label="${f##*/$SLUG-tailscaled.set-aside.}"; label="${label%.plist}"
    agent="$AGENTS_DIR/$label.plist"
    mv "$f" "$agent"
    [ -z "$AS_ROOT" ] || chown "$TARGET_USER" "$agent"
    n=$((n + 1))
    if load_job_in "gui/$uid" "$label" "$agent"; then
      echo "The desktop-session job $label is back in place and running ($agent)."
    else
      echo "The desktop-session job $label is back at $agent, but did not load (no one is logged in?); it starts at the next login." >&2
      return 1
    fi
  done
  [ "$n" -gt 0 ]
}

system_install() {
  local tsd tmp prev="" uid label agent state jobs=()
  need_root "making tailscaled a system service" --system-tailscale
  tsd="${TAILSCALED_BIN:-}"
  [ -n "$tsd" ] || tsd="$(find_tsd)" || { echo "tailscaled is not installed here (brew install tailscale)." >&2; exit 1; }
  uid="$(id -u "$TARGET_USER")"
  [ -d "$LOG_DIR" ] || { mkdir -p "$LOG_DIR" && chown "$TARGET_USER" "$LOG_DIR"; }
  # launchd opens the log before the job runs: made by root, the user could not trim it.
  [ -e "$TS_LOG" ] || { touch "$TS_LOG" && chown "$TARGET_USER" "$TS_LOG"; }
  tmp="$(mktemp)"
  system_plist "$tsd" > "$tmp"
  if ! plutil -lint -s "$tmp"; then
    echo "NOT INSTALLED: the plist did not pass plutil -lint, so nothing was changed." >&2
    rm -f "$tmp"; exit 1
  fi
  while IFS= read -r label; do [ -n "$label" ] && jobs+=("$label"); done < <(desktop_jobs)
  # The desktop-session jobs on the same socket stop first, and their plists
  # are set aside (kept, for the undo), so none starts again at the next login.
  for label in ${jobs[@]+"${jobs[@]}"}; do
    if ! stop_job_in "gui/$uid" "$label"; then
      echo "NOT INSTALLED: the desktop-session job $label did not stop, so the system copy was not started beside it." >&2
      echo "          The stop was already asked for and may still finish. If $label is not running a minute from now, start it again (as yourself, no sudo): $(start_command "gui/$uid" "$AGENTS_DIR/$label.plist")" >&2
      rm -f "$tmp"; restore_desktop_jobs "$uid" || true; exit 1
    fi
    mv "$AGENTS_DIR/$label.plist" "$(aside_of "$label")"
    echo "Stopped the desktop-session job $label and set its plist aside at $(aside_of "$label")."
  done
  if [ -f "$DAEMON_PLIST" ]; then prev="$(mktemp)"; cp "$DAEMON_PLIST" "$prev"; fi
  if ! stop_job_in system "$TS_LABEL"; then
    echo "NOT INSTALLED: the system copy already running did not stop, so its plist ($DAEMON_PLIST) was left as it was." >&2
    rm -f "$tmp" "$prev"; restore_desktop_jobs "$uid" || true; exit 1
  fi
  if put_system_plist "$tmp" "$DAEMON_PLIST" && load_job_in system "$TS_LABEL" "$DAEMON_PLIST"; then
    if state="$(wait_ts_ready)"; then
      rm -f "$tmp" "$prev"
      echo "Installed $TS_LABEL as a system service ($DAEMON_PLIST), run as $TARGET_USER; it answers, signed in as $PUBLIC_NAME."
      echo
      if ! show_status; then
        echo >&2
        echo "NOT DONE: Tailscale runs as a system service, but a line above did not pass; it says what to fix." >&2
        echo "Undo, if needed: sudo $REPO/scripts/install_tracker_funnel.sh --uninstall-system-tailscale" >&2
        exit 1
      fi
      echo
      echo "Done: Tailscale runs as a system service and starts at boot, with nobody logged in."
      echo "Undo, if anything is wrong: sudo $REPO/scripts/install_tracker_funnel.sh --uninstall-system-tailscale"
      return 0
    fi
    echo "NOT READY: $TS_LABEL — launchd has it, but within ${TS_READY_WAIT_SECONDS:-60}s $state. Its log: $TS_LOG" >&2
  fi
  stop_job_in system "$TS_LABEL" || true
  rm -f "$tmp" "$DAEMON_PLIST"
  echo "NOT INSTALLED: $TS_LABEL as a system service; the new plist was removed from $DAEMONS_DIR." >&2
  if [ -n "$prev" ]; then
    put_system_plist "$prev" "$DAEMON_PLIST"; rm -f "$prev"
    if load_job_in system "$TS_LABEL" "$DAEMON_PLIST"; then
      echo "          The system service as it was before is back in place and running." >&2
    else
      echo "          The system service's earlier plist is back at $DAEMON_PLIST, but did not load. Start it with: $(start_command system "$DAEMON_PLIST")" >&2
    fi
  fi
  restore_desktop_jobs "$uid" || true
  exit 1
}

system_uninstall() {
  local uid f n=0
  need_root "taking tailscaled out of the system services" --uninstall-system-tailscale
  uid="$(id -u "$TARGET_USER")"
  for f in "$LOG_DIR/$SLUG-tailscaled.set-aside."*.plist; do [ -f "$f" ] && n=$((n + 1)); done
  # Refuse, changing nothing, when nothing could take the system copy's place.
  if [ "$n" = 0 ]; then
    echo "Refusing: no desktop-session job was set aside ($(aside_of '<label>')), so removing the system service would leave no tailscaled at all. Nothing was changed." >&2
    exit 1
  fi
  if ! launchctl print "gui/$uid" >/dev/null 2>&1; then
    echo "Refusing: $TARGET_USER has no desktop session on this Mac right now (launchctl print gui/$uid found none), so the desktop-session job could not start and the public address would be down until the next login. Nothing was changed. Log in on the Mac (Screen Sharing works), then run this again." >&2
    exit 1
  fi
  if ! stop_job_in system "$TS_LABEL"; then
    echo "          Its plist was left in place. If $TS_LABEL is not running a minute from now, start it again: $(start_command system "$DAEMON_PLIST")" >&2
    exit 1
  fi
  rm -f "$DAEMON_PLIST"
  echo "Removed the system service $TS_LABEL."
  restore_desktop_jobs "$uid" || { echo "FAILED: the desktop-session job is not running now (the line above says where it is)." >&2; exit 1; }
  echo
  show_status
}

print_system_plist() {
  local tsd="${TAILSCALED_BIN:-}"
  [ -n "$tsd" ] || tsd="$(find_tsd)" || { echo "tailscaled is not installed here (brew install tailscale)." >&2; exit 1; }
  echo "=== $DAEMON_PLIST"
  system_plist "$tsd"
}

case "$MODE" in
  --status)       show_status ;;
  --off)          take_off ;;
  ""|--install)   put_on ;;
  --system-tailscale)           system_install ;;
  --uninstall-system-tailscale) system_uninstall ;;
  --print-system-plist)         print_system_plist ;;
esac
