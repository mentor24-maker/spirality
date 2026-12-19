#!/bin/bash
# Choose which Claude account the lanes use (SP-581).
#
#   bash scripts/claude_account_switch.sh <account>
#
# Sets CLAUDE_ACCOUNT in Doppler (the project and config this folder's manifest
# names) to <account>, but only when that account's token,
# CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>, is already stored there (store it with
# scripts/claude_token_to_doppler.sh). Reads the switch back. Every lane's next
# pass reads it, so nothing needs restarting. No token value is printed or put
# on a command line; the token is only checked to be there.
# Agent sessions are refused Doppler writes, so this is the operator's step.
# Exits 0 set and read back; 1 failed or refused, saying why; 2 no account given.
set -u
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/claude_account.sh
source "$REPO/scripts/lib/claude_account.sh"
DOPPLER_BIN="${DOPPLER_BIN:-$(command -v doppler || true)}"

fail() { echo "NOT switched: $*" >&2; exit 1; }

ACCOUNT="${1:-}"
if [ -z "$ACCOUNT" ]; then
  echo "NOT switched: say which account: bash scripts/claude_account_switch.sh <account>" >&2
  exit 2
fi
KEY="$(claude_account_key "$ACCOUNT")" || fail "\"$ACCOUNT\" is not an account name: use letters, digits and _ only."
[ -n "$DOPPLER_BIN" ] && [ -x "$DOPPLER_BIN" ] || fail "there is no doppler on this machine (brew install dopplerhq/cli/doppler, then doppler login)."
PROJECT="$(cd "$REPO" && SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" dopplerProject)" || fail "could not read dopplerProject from $REPO's project config."
CONFIG="$(cd "$REPO" && SPIRALITY_PROJECT='' node "$REPO/scripts/project_config.mjs" dopplerConfig)" || fail "could not read dopplerConfig from $REPO's project config."
[ -n "$PROJECT" ] && [ -n "$CONFIG" ] || fail "$REPO's project config names no Doppler project and config."

# The token must already be there; only its presence is checked, never shown.
HAVE="$("$DOPPLER_BIN" secrets get "$KEY" --plain --project "$PROJECT" --config "$CONFIG" 2>/dev/null)"
CODE=$?
if [ "$CODE" -ne 0 ] || [ -z "$HAVE" ]; then
  HAVE=""
  fail "$KEY is not stored in Doppler $PROJECT/$CONFIG, so the lanes would have no token for \"$ACCOUNT\". Store it first: bash scripts/claude_token_to_doppler.sh"
fi
HAVE=""

if ! printf '%s' "$ACCOUNT" | "$DOPPLER_BIN" secrets set "$CLAUDE_ACCOUNT_SWITCH_KEY" --project "$PROJECT" --config "$CONFIG" --silent >/dev/null 2>&1; then
  fail "Doppler refused the write to $PROJECT/$CONFIG (is this machine signed in to Doppler, with write access? doppler login). Nothing changed."
fi
BACK="$("$DOPPLER_BIN" secrets get "$CLAUDE_ACCOUNT_SWITCH_KEY" --plain --project "$PROJECT" --config "$CONFIG" 2>/dev/null)"
CODE=$?
[ "$CODE" -eq 0 ] || fail "the write was sent, but $CLAUDE_ACCOUNT_SWITCH_KEY could not be read back from Doppler $PROJECT/$CONFIG (doppler exited $CODE). Run this again."
[ "$BACK" = "$ACCOUNT" ] || fail "$CLAUDE_ACCOUNT_SWITCH_KEY in Doppler $PROJECT/$CONFIG reads back \"$BACK\", not \"$ACCOUNT\". Run this again."

echo "Switched: $CLAUDE_ACCOUNT_SWITCH_KEY is \"$ACCOUNT\" in Doppler $PROJECT/$CONFIG (read back)."
echo "The lanes move to $KEY from their next pass; no restart. Each pass's START log line names the account."
echo "A lane paused on another account's usage limit starts again at its next check, within 15 minutes. To start the lanes now, on the Mini: node scripts/lib/wakeLane.mjs <lane> (loop-build, loop-review, loop-intake)."
