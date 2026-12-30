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
