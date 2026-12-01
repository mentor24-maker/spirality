#!/bin/bash
# Move the operator's own tracker sign-in out of the lanes' reach (SP-465).
#
#   bash scripts/move_operator_token.sh
#
# Run it once, on the machine the lanes run on, signed in to Doppler as the
# operator (agent sessions are refused Doppler writes, so this is his step).
# It reads everything from this folder's manifest: the Doppler project
# (dopplerProject), the lanes' config (dopplerConfig), the operator's own
# config (dopplerOperatorConfig) and the file the lanes' Doppler token goes
# in (dopplerLaneTokenFile). Then, each step printed and read back:
#
#   1. makes the operator's config, a branch config of the lanes' config's
#      environment, unless it is there already;
#   2. writes TRACKER_TOKEN_OPERATOR into it, from the lanes' config, as its
#      own value. Always, even when it already reads there: the operator's
#      config is a branch config, and a branch config inherits every secret
#      of its environment's root config, so a copy that only reads there
#      would go the moment step 4 removes it from the lanes' config;
#   3. makes a Doppler service token that reads the lanes' config only, and
#      writes it to the lanes' token file, readable by its owner only
#      (scripts/loop_runner.sh hands it to every pass as DOPPLER_TOKEN);
#   4. removes TRACKER_TOKEN_OPERATOR from the lanes' config;
#   5. checks the end state: the lanes' token reads the lanes' config, and
#      cannot read TRACKER_TOKEN_OPERATOR; the operator's config holds it.
#
# A step that cannot be confirmed stops the script there, saying what, and
# nothing after it runs: the sign-in is removed from the lanes' config only
# once its copy reads back the same. If the operator's copy does not read
# back the same after the removal and cannot be written back, or the run is
# stopped (Ctrl-C, a closed window) in between, the sign-in is put back in
# the lanes' config before the script ends, so it is never in neither. No value is ever printed or put on a
# command line (`ps` shows those): values go to doppler on standard input,
# and doppler's own output, which can include them, is thrown away.
# Running it again is safe: a step already done says so and is skipped.
#
# Exits 0 with a last line `TRACKER_TOKEN_OPERATOR: only in <config>`; 1 when
# a step failed, saying which.
set -u
umask 077
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"

KEY=TRACKER_TOKEN_OPERATOR
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DOPPLER_BIN="${DOPPLER_BIN:-$(command -v doppler || true)}"
VALUE=""

fail() { VALUE=""; echo "FAILED: $*" >&2; echo "Stopped there; the steps above it stand, nothing after it ran. Fix that and run this again: steps already done are skipped." >&2; exit 1; }
ok() { echo "  ok: $*"; }

[ -n "$DOPPLER_BIN" ] && [ -x "$DOPPLER_BIN" ] || fail "there is no doppler on this machine (brew install dopplerhq/cli/doppler, then doppler login)."
# This step uses this machine's own Doppler login, never a token a lane
# was handed.
unset DOPPLER_TOKEN

field() { (cd "$REPO" && SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" "$1"); }
PROJECT="$(field dopplerProject)" || fail "could not read dopplerProject from $REPO's project config."
LANES="$(field dopplerConfig)" || fail "could not read dopplerConfig from $REPO's project config."
OPERATOR="$(field dopplerOperatorConfig)" || fail "could not read dopplerOperatorConfig from $REPO's project config."
TOKEN_FILE="$(field dopplerLaneTokenFile)" || fail "could not read dopplerLaneTokenFile from $REPO's project config."
SLUG="$(field projectSlug)" || fail "could not read projectSlug from $REPO's project config."
[ -n "$PROJECT" ] && [ -n "$LANES" ] || fail "$REPO's project config names no Doppler project and config."
[ -n "$OPERATOR" ] || fail "$REPO's project config names no dopplerOperatorConfig, the config the operator's sign-in moves to (docs/PROJECT_MANIFEST.md)."
[ -n "$TOKEN_FILE" ] || fail "$REPO's project config names no dopplerLaneTokenFile, the file the lanes' Doppler token goes in (docs/PROJECT_MANIFEST.md)."
[ "$OPERATOR" != "$LANES" ] || fail "dopplerOperatorConfig is the lanes' own config ($LANES); it must be a config of its own."
case "$TOKEN_FILE" in "$REPO"/*) fail "dopplerLaneTokenFile ($TOKEN_FILE) is inside the repository, which is public; it must be outside it." ;; esac

doppler() { "$DOPPLER_BIN" "$@" --no-check-version; }
# has <config>: exit 0 when KEY is in that config, 3 when it is not, 1 when
# Doppler could not say. Its value is never kept.
has() {
  local err code
  err="$(doppler secrets get "$KEY" --plain --project "$PROJECT" --config "$1" 2>&1 >/dev/null)"
  code=$?
  [ "$code" -eq 0 ] && return 0
  if printf '%s' "$err" | grep -qi "could not find requested secret"; then return 3; fi
  return 1
}
# same_as_value <config>: exit 0 when KEY there reads back exactly VALUE.
same_as_value() {
  local back
  back="$(doppler secrets get "$KEY" --plain --project "$PROJECT" --config "$1" 2>/dev/null)" || { back=""; return 1; }
  if [ "$back" = "$VALUE" ]; then back=""; return 0; fi
  back=""
  return 1
}

echo "Moving $KEY out of the lanes' reach: Doppler project $PROJECT, lanes' config $LANES, operator's config $OPERATOR."

# 1. The operator's config.
echo "step 1: the operator's config $OPERATOR"
ENVIRONMENT="$(doppler configs get "$LANES" --project "$PROJECT" --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);process.stdout.write(String(j.environment??""))}catch{}})')"
[ -n "$ENVIRONMENT" ] || fail "could not read which environment Doppler $PROJECT/$LANES is in (is this machine signed in to Doppler? doppler login)."
case "$OPERATOR" in
  "${ENVIRONMENT}_"?*) ;;
  *) fail "dopplerOperatorConfig \"$OPERATOR\" must start with \"${ENVIRONMENT}_\": Doppler names a branch config of the $ENVIRONMENT environment that way." ;;
esac
if doppler configs get "$OPERATOR" --project "$PROJECT" --json >/dev/null 2>&1; then
  ok "$PROJECT/$OPERATOR is there already"
else
  doppler configs create "$OPERATOR" --project "$PROJECT" --environment "$ENVIRONMENT" >/dev/null 2>&1 || fail "Doppler refused to make the config $PROJECT/$OPERATOR (does this login have write access?)."
  doppler configs get "$OPERATOR" --project "$PROJECT" --json >/dev/null 2>&1 || fail "the config $PROJECT/$OPERATOR was asked for, but does not read back."
  ok "made $PROJECT/$OPERATOR, and it reads back"
fi

# 2. The sign-in, written into it as its own value.
echo "step 2: $KEY in $OPERATOR"
has "$LANES"; IN_LANES=$?
has "$OPERATOR"; IN_OPERATOR=$?
[ "$IN_LANES" -ne 1 ] || fail "Doppler $PROJECT/$LANES could not be read."
[ "$IN_OPERATOR" -ne 1 ] || fail "Doppler $PROJECT/$OPERATOR could not be read."
if [ "$IN_LANES" -eq 0 ]; then
  VALUE="$(doppler secrets get "$KEY" --plain --project "$PROJECT" --config "$LANES" 2>/dev/null)" || fail "$KEY in $PROJECT/$LANES could not be read."
  [ -n "$VALUE" ] || fail "$KEY in $PROJECT/$LANES is empty; there is nothing to move."
  if [ "$IN_OPERATOR" -eq 0 ] && ! same_as_value "$OPERATOR"; then
    fail "$KEY is in both $LANES and $OPERATOR, with different values, so this cannot tell which is the operator's working sign-in. Nothing was changed; run npm run tracker:signins -- check to see which signs in."
  fi
  # Written even when it already reads the same: that copy may be inherited
  # from the lanes' config, and would go with it in step 4.
  printf '%s' "$VALUE" | doppler secrets set "$KEY" --project "$PROJECT" --config "$OPERATOR" --silent >/dev/null 2>&1 || fail "Doppler refused to write $KEY to $PROJECT/$OPERATOR. It is still in $LANES; nothing else changed."
  same_as_value "$OPERATOR" || fail "$KEY was written to $PROJECT/$OPERATOR but does not read back the same. It is still in $LANES; nothing else changed."
  ok "wrote $KEY to $PROJECT/$OPERATOR as its own value, and it reads back the same (the value is not shown)"
elif [ "$IN_OPERATOR" -eq 0 ]; then
  ok "$KEY is in $PROJECT/$OPERATOR already, and no longer in $LANES"
else
  fail "$KEY is in neither $PROJECT/$LANES nor $PROJECT/$OPERATOR, so there is no sign-in to move. Make one with npm run tracker:signins -- create, then run this again."
fi

# 3. The lanes' own Doppler token, reading the lanes' config only.
echo "step 3: the lanes' Doppler token in $TOKEN_FILE"
lane_token_reads_lanes() {
  local t
  t="$(cat "$TOKEN_FILE" 2>/dev/null)" || return 1
  [ -n "$t" ] || return 1
  DOPPLER_TOKEN="$t" "$DOPPLER_BIN" secrets --only-names --project "$PROJECT" --config "$LANES" --no-check-version >/dev/null 2>&1
}
if lane_token_reads_lanes; then
  ok "$TOKEN_FILE holds a token that reads $PROJECT/$LANES already"
else
  mkdir -p "$(dirname "$TOKEN_FILE")" || fail "could not make the folder for $TOKEN_FILE."
  NEW="$(doppler configs tokens create "$SLUG-lanes-$(date +%Y%m%d)" --project "$PROJECT" --config "$LANES" --plain 2>/dev/null)" || { NEW=""; fail "Doppler refused to make a service token for $PROJECT/$LANES."; }
  [ -n "$NEW" ] && [[ ! "$NEW" =~ [[:space:]] ]] || { NEW=""; fail "Doppler's answer to making the service token was not one token."; }
  printf '%s\n' "$NEW" > "$TOKEN_FILE.new" && chmod 600 "$TOKEN_FILE.new" && mv "$TOKEN_FILE.new" "$TOKEN_FILE" || { NEW=""; fail "could not write $TOKEN_FILE."; }
  NEW=""
  lane_token_reads_lanes || fail "the new service token in $TOKEN_FILE does not read $PROJECT/$LANES."
  ok "made a service token for $PROJECT/$LANES and wrote it to $TOKEN_FILE (owner-only); it reads the lanes' config"
fi

# 4. The sign-in, removed from the lanes' config.
echo "step 4: $KEY out of $LANES"
# put_back_in_lanes: writes VALUE back into the lanes' config and reads it
# back; exit 0 when it reads back the same there.
put_back_in_lanes() {
  [ -n "$VALUE" ] || return 1
  printf '%s' "$VALUE" | doppler secrets set "$KEY" --project "$PROJECT" --config "$LANES" --silent >/dev/null 2>&1 || return 1
  same_as_value "$LANES"
}
# lost_after_removal <why>: the operator's copy is not sound after the
# removal; the sign-in goes back to the lanes' config before stopping.
lost_after_removal() {
  if put_back_in_lanes; then
    fail "$1 $KEY was put back in $PROJECT/$LANES and reads back the same there, so nothing is lost; the lanes can still read it. Run this again."
  fi
  fail "$1 Putting it back in $PROJECT/$LANES was refused too. Do not close this window: run this again at once, while this machine's Doppler login works, or make a new sign-in with npm run tracker:signins -- create."
}
# Stopped in between (Ctrl-C, a closed window): put it back first.
on_stop() {
  trap - INT TERM HUP
  if [ -n "$VALUE" ] && ! same_as_value "$OPERATOR"; then
    lost_after_removal "The run was stopped after removing $KEY from $PROJECT/$LANES."
  fi
  fail "The run was stopped during step 4. $KEY reads in $PROJECT/$OPERATOR."
}
has "$LANES"; IN_LANES=$?
[ "$IN_LANES" -ne 1 ] || fail "Doppler $PROJECT/$LANES could not be read."
if [ "$IN_LANES" -eq 3 ]; then
  ok "$KEY is not in $PROJECT/$LANES"
else
  trap on_stop INT TERM HUP
  doppler secrets delete "$KEY" --project "$PROJECT" --config "$LANES" --yes >/dev/null 2>&1 || fail "Doppler refused to remove $KEY from $PROJECT/$LANES. Its copy in $OPERATOR stands."
  has "$LANES"; [ $? -eq 3 ] || fail "$KEY was removed from $PROJECT/$LANES, but it still reads there."
  ok "removed $KEY from $PROJECT/$LANES, and it no longer reads there"
  # Step 2 wrote the operator's copy as its own value, so the removal should
  # not touch it. If Doppler kept it as inherited anyway, write it back.
  if [ -n "$VALUE" ] && ! same_as_value "$OPERATOR"; then
    printf '%s' "$VALUE" | doppler secrets set "$KEY" --project "$PROJECT" --config "$OPERATOR" --silent >/dev/null 2>&1 || lost_after_removal "$KEY no longer reads the same in $PROJECT/$OPERATOR after the removal, and writing it back was refused."
    same_as_value "$OPERATOR" || lost_after_removal "$KEY no longer reads the same in $PROJECT/$OPERATOR after the removal, even after writing it back."
    ok "wrote $KEY back to $PROJECT/$OPERATOR after the removal touched it; it reads back the same"
  fi
  trap - INT TERM HUP
fi
VALUE=""

# 5. The end state, read back.
echo "step 5: the end state"
has "$OPERATOR"; [ $? -eq 0 ] || fail "$KEY does not read in $PROJECT/$OPERATOR."
ok "$KEY reads in $PROJECT/$OPERATOR with this machine's login"
has "$LANES"; [ $? -eq 3 ] || fail "$KEY still reads in $PROJECT/$LANES."
ok "$KEY is not in $PROJECT/$LANES"
lane_token_reads_lanes || fail "the lanes' token in $TOKEN_FILE does not read $PROJECT/$LANES."
LANE_T="$(cat "$TOKEN_FILE")"
for config in "$OPERATOR" "$LANES"; do
  if DOPPLER_TOKEN="$LANE_T" "$DOPPLER_BIN" secrets get "$KEY" --plain --project "$PROJECT" --config "$config" --no-check-version >/dev/null 2>&1; then
    LANE_T=""
    fail "the lanes' token can still read $KEY (asked of $config): it is not scoped to $LANES alone."
  fi
done
LANE_T=""
ok "the lanes' token reads $PROJECT/$LANES and cannot read $KEY"

echo ""
echo "Every lane's next pass reaches Doppler with that token; its log says \"reaches Doppler with the lanes' own service token\"."
echo "$KEY: only in $OPERATOR"
