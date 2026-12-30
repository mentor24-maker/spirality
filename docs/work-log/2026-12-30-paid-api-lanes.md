## 2026-12-30 — Let the lanes run on a paid Claude API key

Until now, when every Claude plan account hit its limit, all the lanes paused
until the first one reset. This teaches the lanes to sign in with a
pay-per-use Anthropic key instead, but only in one narrow case: every plan
account is out, Dane has switched the key on (a new `CLAUDE_PAID_API` value in
Doppler), and the daily spend limit has room. A plan account with quota always
comes first, and anything unclear means the key is not used.

It ships switched off: with the switch absent nothing changes, even if a key is
stored. The key is never stored under the name Claude Code always obeys, and
the runner now strips that name from every ordinary pass, usage check and
audit, so a key can't be billed by accident. Running out of credit, hitting a
spend limit set in the Anthropic Console, and a refused key each pause paid
passes with their own plain log line, and none of them marks a plan account
out. A paid pass is recorded as `paid_api` so the daily-limit count sees it;
if a recording fails, no more paid passes start until one works. The button
and the daily limit itself arrive in the other two slices.

**Second round (after review).** Every failed recording now stops paid passes
(only "spent no tokens" is let through), each paid pass writes its own pending
note before it starts, so two lanes can't hide each other's spend and a pass
killed by a restart is still counted. A lane that was let through only for the
key never falls back to a plan account that is out if the key is then refused,
and the lane that hits the last plan limit now checks the key while it waits
instead of sleeping past it. Failures are read only from a pass that exited
non-zero, a stand-down shows why the key is not used, an older stand-down gains
the "every plan account is out" mark, and a failed paid pass no longer sends a
healthy heartbeat. Tests now run the real runner with a plan pass, its usage
check, a paid pass and an audit.
