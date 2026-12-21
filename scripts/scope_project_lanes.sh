#!/bin/bash
# Give every other project's lanes a Doppler token of their own (SP-608).
#
#   bash scripts/scope_project_lanes.sh [--include <slug>]... [--setting-up] [<project folder>...]
#
# --setting-up is the setup wizard's: the project's old runner is about to be
# replaced, so the "runner ignores the field" check below is skipped and the
# token is made (SP-611). The default run over every project is unchanged.
#
# Run it once, on the machine the lanes run on, signed in to Doppler as the
# operator (agent sessions are refused Doppler writes, so this is his step).
# With no folder it takes every sibling of this checkout's main folder that
# holds a spirality.project.json, except this repository itself (its own
# lanes are scripts/move_operator_token.sh's, SP-465). For each project it:
#
#   1. reads the project's manifest: dopplerProject, dopplerConfig,
#      projectSlug, and the token file (dopplerLaneTokenFile, else
#      ~/.config/spirality/<projectSlug>-lanes.doppler-token);
#   2. checks the project's own manifest and package.json for a Doppler
#      config other than dopplerConfig (`--config prd`). A lane token reads
#      one config only, so a project whose commands name another is LEFT OUT
#      and named, never broken; `--include <projectSlug>` takes it anyway;
#   3. makes a Doppler service token that reads dopplerConfig only, writes it
#      to the token file, readable by its owner only, unless the file already
#      holds a token that reads it;
#   4. reads back that the token reads the project's config and nothing of
#      Spirality's own Doppler project (the operator's sign-in lives there).
#
# Each step is printed and read back. A project that fails is named and the
# others go on. No value is ever printed or put on a command line (`ps`
# shows those): the token goes straight from Doppler into the file.
# Running it again skips what is done. The last lines name every project and
# say scoped, or why not, and the manifest line each one still needs (a pull
# request in that project's own repository, filed through its own queue).
#
# Exits 0 when no project failed (a project left out on purpose is not a
# failure, it is named); 1 when one did.
set -u
umask 077
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DOPPLER_BIN="${DOPPLER_BIN:-$(command -v doppler || true)}"
INCLUDE=" "
SETTING_UP=0
FOLDERS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --include) [ $# -ge 2 ] || { echo "FAILED: --include needs a project slug." >&2; exit 2; }; INCLUDE="$INCLUDE$2 "; shift 2 ;;
    --setting-up) SETTING_UP=1; shift ;;
    *) FOLDERS+=("$1"); shift ;;
  esac
done

[ -n "$DOPPLER_BIN" ] && [ -x "$DOPPLER_BIN" ] || { echo "FAILED: there is no doppler on this machine (brew install dopplerhq/cli/doppler, then doppler login)." >&2; exit 1; }
# This script uses this machine's own Doppler login, never a token a lane
# was handed.
unset DOPPLER_TOKEN
doppler() { "$DOPPLER_BIN" "$@" --no-check-version; }

FIELD_ERR_FILE="$(mktemp "${TMPDIR:-/tmp}/scope-lanes-field.XXXXXX")" || exit 1
trap 'rm -f "$FIELD_ERR_FILE"' EXIT
field() { # <folder> <key>; a loader failure's own reason is left in $FIELD_ERR_FILE
  : > "$FIELD_ERR_FILE"
  (cd "$REPO" && SPIRALITY_PROJECT="$1" node "$REPO/scripts/project_config.mjs" "$2" 2>"$FIELD_ERR_FILE")
}
field_err() { grep -v '^[[:space:]]*at ' "$FIELD_ERR_FILE" | head -1; }

HOME_PROJECT="$(cd "$REPO" && SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" dopplerProject 2>/dev/null)"
HOME_CONFIG="$(cd "$REPO" && SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" dopplerConfig 2>/dev/null)"
[ -n "$HOME_PROJECT" ] && [ -n "$HOME_CONFIG" ] || { echo "FAILED: could not read dopplerProject and dopplerConfig from $REPO's project config." >&2; exit 1; }

if [ "${#FOLDERS[@]}" -eq 0 ]; then
  MAIN="$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir 2>/dev/null | sed 's#/\.git$##')"
  [ -n "$MAIN" ] || MAIN="$REPO"
  for f in "$(dirname "$MAIN")"/*/spirality.project.json; do
    [ -f "$f" ] || continue
    d="$(dirname "$f")"
    [ "$d" = "$MAIN" ] || [ "$d" = "$REPO" ] || FOLDERS+=("$d")
  done
fi
[ "${#FOLDERS[@]}" -gt 0 ] || { echo "FAILED: no project folder given and none found next to this repository." >&2; exit 1; }

SUMMARY=()
FAILED=0
note() { SUMMARY+=("$1"); }

scope_one() { # <folder>; prints steps; sets RESULT
  local dir="$1" own_lanes project config slug file other t prefix runner plist
  RESULT=""
  [ -f "$dir/spirality.project.json" ] || { RESULT="NOT SCOPED: $dir has no spirality.project.json"; return 1; }
  project="$(field "$dir" dopplerProject)"
  [ ! -s "$FIELD_ERR_FILE" ] || { RESULT="NOT SCOPED: Spirality could not read its manifest: $(field_err)"; return 1; }
  own_lanes="$(field "$dir" ownLanes)"
  if [ -n "$own_lanes" ]; then
    RESULT="LEFT OUT: $(basename "$dir") runs its own lanes ($own_lanes), so Spirality makes no lane token for it. No token made"
    return 0
  fi
  config="$(field "$dir" dopplerConfig)"
  slug="$(field "$dir" projectSlug)"
  file="$(field "$dir" dopplerLaneTokenFile)"
  SLUG="${slug:-$(basename "$dir")}"
  [ -n "$project" ] && [ -n "$config" ] || { RESULT="NOT SCOPED: its manifest names no dopplerProject and dopplerConfig"; return 1; }
  if [ "$project" = "$HOME_PROJECT" ]; then RESULT="NOT SCOPED: it uses Doppler project $HOME_PROJECT, which is Spirality's own (scripts/move_operator_token.sh scopes that one)"; return 1; fi
  # A project whose lanes run a runner that ignores the field scopes nothing
  # unless that runner reads it (ONBOARDING gap 1): leave it out, make no
  # token. What the lanes run is what its loop-build launchd job names
  # (<launchdPrefix>.loop-build.plist); only with no plist is the project's
  # own scripts/loop_runner.sh looked at, since a stale copy there means
  # nothing when the job runs Spirality's runner.
  prefix="$(field "$dir" launchdPrefix)"
  runner=""; plist="$HOME/Library/LaunchAgents/$prefix.loop-build.plist"
  if [ -n "$prefix" ] && [ -f "$plist" ]; then
    runner="$(grep -o -E '<string>[^<]*loop_runner\.sh</string>' "$plist" | head -1 | sed -E 's#</?string>##g')"
    runner="${runner/#\~/$HOME}"
  elif [ -f "$dir/scripts/loop_runner.sh" ]; then
    runner="$dir/scripts/loop_runner.sh"
  fi
  if [ "$SETTING_UP" -eq 0 ] && [ -n "$runner" ] && { [ ! -f "$runner" ] || ! grep -q dopplerLaneTokenFile "$runner"; }; then
    RESULT="LEFT OUT: its lanes run a runner ($runner) that does not read dopplerLaneTokenFile, so a token would scope nothing (docs/ONBOARDING_A_PROJECT.md, gap 1). No token made"
    return 0
  fi
  NEEDS_LINE=""
  if [ -z "$file" ]; then
    file="$HOME/.config/spirality/$SLUG-lanes.doppler-token"
    NEEDS_LINE="add \"dopplerLaneTokenFile\": \"~/.config/spirality/$SLUG-lanes.doppler-token\" to $dir/spirality.project.json"
  fi
  case "$file" in "$dir"/*) RESULT="NOT SCOPED: $file is inside the project's repository, which can be public; it must be outside it"; return 1 ;; esac

  echo "step 1: $SLUG: Doppler $project/$config, token file $file"

  # 2. Does anything the project runs name another config?
  other="$( { cat "$dir/spirality.project.json" "$dir/package.json" 2>/dev/null; } | grep -o -E -- '--config[ =][A-Za-z0-9_-]+' | sed -E 's/--config[ =]//' | sort -u | grep -v -x -- "$config" | tr '\n' ' ')"
  other="${other% }"
  if [ -n "$other" ]; then
    case "$INCLUDE" in
      *" $SLUG "*) echo "  ok: its commands name config $other besides $config; --include $SLUG was given, so it is scoped anyway (a lane running those commands will be refused)" ;;
      *) echo "  left out: its manifest or package.json names Doppler config $other besides $config, and a lane token reads $config only."
         RESULT="LEFT OUT: its commands name Doppler config $other besides $config. Check whether a lane runs them; if none does, run again with --include $SLUG"
         return 0 ;;
    esac
  fi

  # 3. The token, in an owner-only file.
  echo "step 2: $SLUG: the lanes' Doppler token in $file"
  reads_config() { # <token> <project> <config>
    DOPPLER_TOKEN="$1" "$DOPPLER_BIN" secrets --only-names --project "$2" --config "$3" --no-check-version >/dev/null 2>&1
  }
  t="$(cat "$file" 2>/dev/null)"
  if [ -n "$t" ] && reads_config "$t" "$project" "$config"; then
    echo "  ok: $file holds a token that reads $project/$config already"
  else
    t=""
    mkdir -p "$(dirname "$file")" || { RESULT="NOT SCOPED: could not make the folder for $file"; return 1; }
    local new
    new="$(doppler configs tokens create "$SLUG-lanes-$(date +%Y%m%d)" --project "$project" --config "$config" --plain 2>/dev/null)" || { new=""; RESULT="NOT SCOPED: Doppler refused to make a service token for $project/$config"; return 1; }
    if [ -z "$new" ] || [[ "$new" =~ [[:space:]] ]]; then new=""; RESULT="NOT SCOPED: Doppler's answer to making the service token was not one token"; return 1; fi
    if ! { printf '%s\n' "$new" > "$file.new" && chmod 600 "$file.new" && mv "$file.new" "$file"; }; then new=""; RESULT="NOT SCOPED: could not write $file"; return 1; fi
    new=""
    t="$(cat "$file")"
    reads_config "$t" "$project" "$config" || { t=""; RESULT="NOT SCOPED: the new token in $file does not read $project/$config"; return 1; }
    echo "  ok: made a service token for $project/$config and wrote it to $file (owner-only); it reads that config"
  fi

  # 4. It reads this project's config and nothing of Spirality's own.
  echo "step 3: $SLUG: the token reads $project/$config and none of $HOME_PROJECT"
  if reads_config "$t" "$HOME_PROJECT" "$HOME_CONFIG"; then t=""; RESULT="NOT SCOPED: the token in $file can read $HOME_PROJECT/$HOME_CONFIG, so it is not scoped to $project/$config alone. Delete that token in the Doppler dashboard and the file, then run this again"; return 1; fi
  t=""
  echo "  ok: the token cannot read $HOME_PROJECT/$HOME_CONFIG"
  RESULT="scoped: $project/$config, token in $file"
  [ -z "$NEEDS_LINE" ] || RESULT="$RESULT; its manifest still needs a pull request in its own repository: $NEEDS_LINE"
  return 0
}

echo "Scoping the lanes of ${#FOLDERS[@]} project(s) to their own Doppler config; Spirality's own Doppler is $HOME_PROJECT/$HOME_CONFIG."
for dir in "${FOLDERS[@]}"; do
  dir="${dir%/}"
  scope_one "$dir"; rc=$?
  [ "$rc" -eq 0 ] || FAILED=$((FAILED + 1))
  note "$(basename "$dir"): $RESULT"
  [ "$rc" -eq 0 ] || echo "FAILED: $(basename "$dir"): $RESULT" >&2
done

echo ""
echo "Result, one line per project:"
for line in "${SUMMARY[@]}"; do echo "  $line"; done
echo ""
if [ "$FAILED" -gt 0 ]; then
  echo "$FAILED project(s) failed, named above; the others went on. Fix those and run this again: what is done is skipped."
  exit 1
fi
echo "No project failed. A lane reaches Doppler with its token once its manifest names the file; its log then says \"reaches Doppler with the lanes' own service token\"."
exit 0
