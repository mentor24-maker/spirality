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

**Third round.** Built by hand, to save a wait for the build lane. More of the
ways Anthropic says no are recognised, in the words Claude Code really prints:
a billing problem, a disabled organization, a key without permission, the
monthly cap, and the short form of "credit balance too low". A lane let past
the pause for the key now starts on the key or on a plan account with quota,
and otherwise not at all, whatever could not be read. A paid pass does not
start when its pending note cannot be written, and a note left from before a
restart is no longer mistaken for a running pass. A stand-down that replaces
another keeps the "every plan account is out" mark.

**Fourth round.** A lane waiting out a limit that names one model, with no
account to mark, no longer leaves its sleep early because an old
"every plan account is out" file is still on disk: it leaves only while that
pause is still in force and the key would lift it. A lift from one turn is
cleared at the start of the next, so switching the key off cannot leave a lane
refusing every pass. The key's spend check and the recording of a paid pass now
ask Spirality's own checkout, never the release left over from the lane's last
pass. The paid-failure reader also runs when its folder is reached through a
symlink, as macOS's temporary folders are.
