#!/bin/bash
# lane_doppler_scope.sh — the lane runner's alarm that a project's lanes reach
# Doppler unscoped, sourced by scripts/loop_runner.sh and by its test
# (scripts/loopRunner.test.mjs).
#
#   report_lane_doppler_scope <repo> <stamp-file> <lane> <scope-line> [project-name]
#
# <project-name> is the project's own name (the runner passes its slug): <repo>
# is the run folder, which for another project's lanes is a Spirality release
# folder, so its basename would name the release, not the project.
#
# After the runner has read the lanes' Doppler token. <scope-line> is the
# runner's own LANE_DOPPLER_LINE: one starting `LANE DOPPLER NOT SCOPED` means
# this pass runs on the machine's own Doppler login, which can read the
# operator's sign-in. That was only a line in each lane's log, written every
# pass for over two weeks. This posts ONE ALARM to the project's bus
# (`npm run clickup -- bus-post`, from <repo>, under a short time limit) naming
# the project, why (the log line's own words, which never hold a value) and the
# fix. <stamp-file> is one per project, so the alarm is said once, not once per
# lane and not once per pass; a post that did not land leaves no stamp, so the
# next pass tries again. A later scoped pass with the stamp there posts one
# "fixed" line and removes the stamp. Any other pass posts nothing.
#
# It NEVER changes the runner's exit, the pass's code or the next pass: it
# always returns 0, and a post that did not land is one line saying so.
lane_doppler_post() {
  local repo="$1" text="$2" body status
  body="$(mktemp "${TMPDIR:-/tmp}/lane-doppler-scope.XXXXXX")" || return 1
  printf '%s\n' "$text" > "$body"
  (cd "$repo" && RUN_WITH_TIME_LIMIT_POLL=1 RUN_WITH_TIME_LIMIT_GRACE=5 \
    "$repo/scripts/run_with_time_limit.sh" "${LANE_DOPPLER_SCOPE_LIMIT_SECONDS:-90}" -- \
    npm run --silent clickup -- bus-post --body-file "$body")
  status=$?
  rm -f "$body"
  return "$status"
}

report_lane_doppler_scope() {
  local repo="$1" stamp="$2" lane="$3" line="$4" project="${5:-}" status
  if [ -z "$project" ]; then project="$(basename "$repo")"; fi
  if [ -n "${LANE_DOPPLER_SCOPE_PROJECT:-}" ]; then project="$LANE_DOPPLER_SCOPE_PROJECT"; fi
  case "$line" in
    "LANE DOPPLER NOT SCOPED"*)
      if [ -f "$stamp" ]; then return 0; fi
      lane_doppler_post "$repo" "ALARM: the lanes of $project reach Doppler unscoped (seen by the /$lane lane on $(hostname -s 2>/dev/null || echo this machine)), so a lane can read the operator's tracker sign-in. Why: ${line#LANE DOPPLER NOT SCOPED: }. Fix: docs/ONBOARDING_A_PROJECT.md in Spirality's folder, \"Gap: another project's lanes are not scoped yet\". Said once; a line says when it is fixed."
      status=$?
      if [ "$status" -ne 0 ]; then
        echo "[loop-runner] $(date "+%H:%M:%S") the alarm that $project's lanes are not scoped did NOT reach the bus (exit $status). The runner carries on."
        return 0
      fi
      mkdir -p "$(dirname "$stamp")" 2>/dev/null
      printf '%s\n' "$(date +%Y-%m-%d)" > "$stamp" 2>/dev/null
      ;;
    "")
      return 0
      ;;
    *)
      if [ ! -f "$stamp" ]; then return 0; fi
      lane_doppler_post "$repo" "Fixed: the lanes of $project now reach Doppler with the lanes' own service token (seen by the /$lane lane)."
      status=$?
      if [ "$status" -ne 0 ]; then
        echo "[loop-runner] $(date "+%H:%M:%S") the line that $project's lanes are now scoped did NOT reach the bus (exit $status). The runner carries on."
        return 0
      fi
      rm -f "$stamp" 2>/dev/null
      ;;
  esac
  return 0
}
