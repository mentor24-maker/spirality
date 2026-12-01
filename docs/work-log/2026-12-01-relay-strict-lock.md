## 2026-12-01 — Make the relay's stale-lock check as strict as the lanes' (#390)

The relay is the lane that merges pull requests, hands tickets back and runs
the watchdogs. So that two copies never run at once, it keeps a small "lock"
folder holding its process number. Until now it treated the lock as taken
whenever that number belonged to any running program. After the Mini
restarts, numbers get handed out again, so an unrelated program could end up
with the old number and every relay pass would stop, saying "already running".
The build, review and intake lanes had already been fixed for exactly this
after the 2026-11-26 restart; the relay had not.

Now the relay uses the very same check the lanes use: the lock records when
the machine started and when its holder started, and it only counts as taken
while it is that same program. The check lives in one shared file, so the
lanes and the relay can no longer drift apart.

It also closes a smaller gap: when two passes found the same abandoned lock at
the same moment, both could "win" and run together. Now an abandoned lock is
renamed out of the way first, which only one of them can do, and the loser
steps aside. A test that forces that race shows exactly one winner, and showed
two with the old way.
