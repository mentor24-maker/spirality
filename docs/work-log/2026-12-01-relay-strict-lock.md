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

Review sent the first version back for one real problem: the stricter check
did not know about a third program that shares the "sync" lock (the one held
while a checkout pulls), the step that fetches a release for another
project's lanes. It would have called that fetch abandoned and pulled right
over it. The shared file now lists every program allowed to hold that lock,
the release fetch included, and a test shows a live fetch is waited on.

The same round tightened the takeover itself. Takers now go through a tiny
second lock, one at a time, and each checks the lock is still the abandoned
one it looked at before touching it, so even three starts at once cannot
end with two running. A leftover from before a restart can no longer swallow
the lock, and the log now says "cleared it and took over" only after it did.
