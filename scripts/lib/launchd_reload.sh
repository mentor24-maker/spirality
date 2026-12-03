# Sourced, not run: the launchd helpers install_loop_runner.sh uses, kept in
# their own file so scripts/lib/launchdReload.test.mjs can drive them against a
# fake launchctl.
#
# `launchctl bootout` returns before launchd has finished removing the old job.
# A `bootstrap` straight after it collides with the job still on its way out
# ("Bootstrap failed: 5: Input/output error"), and on 10/14 that left a lane
# stopped on the Mac Mini. So reload_job waits for the old job to be gone,
# retries the bootstrap inside the same bounded wait, and reads the load back.

# How long one job may take to leave and come back before we give up on it.
LAUNCHD_WAIT_SECONDS="${LAUNCHD_WAIT_SECONDS:-30}"

loaded_line() {
  # Read launchctl's list into a variable first. Piping it straight into
  # `grep -q` under pipefail reported a live lane as "loaded: no": grep quits
  # at the first match, launchctl dies of SIGPIPE, and the pipeline "fails".
  local listing
  listing="$(launchctl list 2>/dev/null || true)"
  awk -v l="$1" '$3 == l' <<<"$listing"
}

# reload_job <label> <plist>: stop the old job if there is one, wait until
# launchd no longer lists it, load the plist, and check launchd lists it now.
# Returns 0 only when the job is loaded. Otherwise says on stderr which job is
# NOT loaded and why, and returns 1; it never exits, so the caller can still
# try the other jobs.
reload_job() {
  local label="$1" plist="$2" domain deadline err
  domain="gui/$(id -u)"
  deadline=$(( SECONDS + LAUNCHD_WAIT_SECONDS ))

  launchctl bootout "$domain/$label" 2>/dev/null || true
  while [ -n "$(loaded_line "$label")" ]; do
    if [ "$SECONDS" -ge "$deadline" ]; then
      echo "NOT LOADED: $label — the old job was still listed by launchd after ${LAUNCHD_WAIT_SECONDS}s, so the new one was not started." >&2
      return 1
    fi
    sleep 1
  done

  until err="$(launchctl bootstrap "$domain" "$plist" 2>&1)"; do
    if [ "$SECONDS" -ge "$deadline" ]; then
      echo "NOT LOADED: $label — launchctl bootstrap kept failing for ${LAUNCHD_WAIT_SECONDS}s. Last error: $err" >&2
      return 1
    fi
    sleep 1
  done

  if [ -z "$(loaded_line "$label")" ]; then
    echo "NOT LOADED: $label — launchctl bootstrap reported success, but launchctl list does not show the job." >&2
    return 1
  fi
}

# The same steps for a job in a named launchd domain (`system`, or
# `gui/<uid>`), which the system-service install of the tracker needs
# (install_loop_runner.sh --system-tracker): run as root, `launchctl list`
# shows the system domain, never the desktop session's, so these ask
# `launchctl print <domain>/<label>`, which answers for either domain and
# for any user.

# job_listed_in DOMAIN LABEL: launchd has the job in that domain.
job_listed_in() { launchctl print "$1/$2" >/dev/null 2>&1; }

# job_line_in DOMAIN LABEL: `<pid>\t<last exit code>\t<label>` in the shape
# `launchctl list` prints ('-' for a pid or code launchd does not show), or
# nothing when the job is not there, so one --status reader reads both.
job_line_in() {
  local out pid code
  out="$(launchctl print "$1/$2" 2>/dev/null)" || return 0
  pid="$(awk -F' = ' '$1 ~ /^[[:space:]]*pid$/ { print $2; exit }' <<<"$out")"
  code="$(awk -F' = ' '$1 ~ /^[[:space:]]*last exit code$/ { print $2; exit }' <<<"$out")"
  [[ "$code" =~ ^-?[0-9]+$ ]] || code="-"
  printf '%s\t%s\t%s\n' "${pid:--}" "$code" "$2"
}

# stop_job_in DOMAIN LABEL: boot the job out and wait until launchd no
# longer has it. 0 once it is gone (or was never there); 1, said on stderr,
# when it is still there after LAUNCHD_WAIT_SECONDS.
stop_job_in() {
  local domain="$1" label="$2" deadline
  deadline=$(( SECONDS + LAUNCHD_WAIT_SECONDS ))
  launchctl bootout "$domain/$label" 2>/dev/null || true
  while job_listed_in "$domain" "$label"; do
    if [ "$SECONDS" -ge "$deadline" ]; then
      echo "NOT STOPPED: $domain/$label — launchd still had the job after ${LAUNCHD_WAIT_SECONDS}s." >&2
      return 1
    fi
    sleep 1
  done
}

# load_job_in DOMAIN LABEL PLIST: load the plist into the domain, retrying a
# failed bootstrap inside the same bounded wait, and read the load back.
# 0 only when launchd has the job; otherwise NOT LOADED on stderr and 1.
load_job_in() {
  local domain="$1" label="$2" plist="$3" deadline err
  deadline=$(( SECONDS + LAUNCHD_WAIT_SECONDS ))
  until err="$(launchctl bootstrap "$domain" "$plist" 2>&1)"; do
    if [ "$SECONDS" -ge "$deadline" ]; then
      echo "NOT LOADED: $domain/$label — launchctl bootstrap kept failing for ${LAUNCHD_WAIT_SECONDS}s. Last error: $err" >&2
      return 1
    fi
    sleep 1
  done
  if ! job_listed_in "$domain" "$label"; then
    echo "NOT LOADED: $domain/$label — launchctl bootstrap reported success, but launchctl print does not show the job." >&2
    return 1
  fi
}

# start_command DOMAIN PLIST: the command that loads PLIST into DOMAIN, for
# a line that tells Dane how to start a job again by hand (a stop that did
# not finish in time may still finish later, and leave nothing running).
# The installer prints it; it never loads a job any way but these helpers.
start_command() {
  if [ "$1" = system ]; then echo "sudo launchctl bootstrap system $2"; else echo "launchctl bootstrap $1 $2"; fi
}
