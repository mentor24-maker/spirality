## 2026-12-23 — Stop waking intake for tickets it already gave up on

The intake lane used to start a full Claude session about every 30 minutes for a request it had already given up on, only for the session to read the ticket's notes and print "nothing to do". Each of those passes cost about 100,000 tokens of the weekly quota.

The no-AI check the runner asks before starting a session now knows the skill's own rule. A request whose newest intake note says "GAVE UP" is left out, unless Dane has written on it since, and a "FAILED" note, a note typed by a person, or comments that cannot be read all still count as work. So a real request is never hidden. The queue command gained a `--not-given-up` flag for this, and the rule lives in one small tested module.

The check runs from Spirality's own checkout (the runner calls `$REPO/scripts/work_check.sh`), so every project's intake lane gets the fix as soon as main reaches the Mini.
