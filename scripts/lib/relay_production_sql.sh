#!/bin/bash
# relay_production_sql.sh — the relay's Production SQL step (SP-684), sourced
# by scripts/run_relay.sh and by its test.
#
#   run_relay_production_sql <spirality folder> <project folder> <limit-seconds> <every-seconds> [--dry-run]
#
# Runs scripts/production_sql_report.mjs from the Spirality folder under its
# own time limit: Spirality reads the project's production database and writes
# the reserved "Production SQL" health report (alarm / ok / warn). <every-seconds>
# is the relay's own gap between passes, so a stopped relay shows Cannot Tell.
# A project with no database folder has its old report removed. A dry run only prints.
#
# It NEVER fails the relay: this returns 0. A failure is one line naming the
# step and its exit code; the next pass tries again. A Spirality release older
# than this step has no script to run and says so in one line.
run_relay_production_sql() {
  local repo="$1" project="$2" limit="$3" every="$4" dry="${5:-}" status
  if [ ! -f "$repo/scripts/production_sql_report.mjs" ]; then
    echo "production-sql: not run: this Spirality release has no production_sql_report.mjs yet."
    return 0
  fi
  local args=(--project "$project" --every-seconds "$every")
  [ "$dry" = "--dry-run" ] && args+=(--dry-run)
  (cd "$repo" && "$repo/scripts/run_with_time_limit.sh" "$limit" -- node scripts/production_sql_report.mjs "${args[@]}")
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "[relay] production-sql FAILED (exit $status; its lines above say why). The relay pass carries on and its verdict is unchanged; the next pass tries again."
  fi
  return 0
}
