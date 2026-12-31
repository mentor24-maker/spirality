#!/bin/bash
# The names for the lanes' per-account Claude sign-in (SP-581). Sourced by
# scripts/loop_runner.sh, scripts/claude_token_to_doppler.sh and
# scripts/claude_account_switch.sh, so the names are written once.
#
# One long-lived token per account, stored in Doppler as
# CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>, and one switch value, CLAUDE_ACCOUNT,
# naming the account the lanes use. A token cannot name its own account, so
# the name it is stored under is the only record. No account name is written
# in the repository: names live in Doppler and in the person's answers.

CLAUDE_ACCOUNT_SWITCH_KEY=CLAUDE_ACCOUNT
CLAUDE_TOKEN_KEY_PREFIX=CLAUDE_CODE_OAUTH_TOKEN_

# The paid API key (SP-891). Two more names, both optional: the key itself and
# the switch that lets the lanes use it (`on`, or absent). The key is never
# stored as ANTHROPIC_API_KEY, which Claude Code always prefers when present.
# A pass on the key is recorded under the account name `paid_api`.
CLAUDE_PAID_API_KEY_NAME=CLAUDE_PAID_API_KEY
CLAUDE_PAID_API_SWITCH_KEY=CLAUDE_PAID_API
CLAUDE_PAID_API_ACCOUNT=paid_api

# Is $1 an account name? Letters, digits and _, starting with a letter or digit.
claude_account_valid() {
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9_]*$ ]]
}

# Prints the token's key for account $1 (the name upper-cased); fails, printing
# nothing, for a malformed name.
claude_account_key() {
  claude_account_valid "$1" || return 1
  printf '%s%s\n' "$CLAUDE_TOKEN_KEY_PREFIX" "$(printf '%s' "$1" | LC_ALL=C tr 'a-z' 'A-Z')"
}
