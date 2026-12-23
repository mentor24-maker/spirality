## 2026-12-23 — Raise an alarm when one ticket is claimed too often

On the night of 12/22 a build lane took one Upwork Blaster ticket and handed it
back about 60 times, and nothing told Dane; he found it by reading 64 comments.
The cause is fixed separately. This adds the alarm that would have caught it,
whatever the cause next time.

Every time the relay wakes, the throughput check now also counts how many times
each recently edited ticket moved into Building in the last 24 hours. A ticket
with more than five gets one ALARM on the bus naming it, how many claims, and
the status it is in now. The same ticket is not said again for 6 hours, and is
said again at once if it drops back to five or fewer and then breaks the limit
again. If the moves cannot be read, the check says UNKNOWN (exit 2) rather than
looking healthy. The alarm only tells Dane; it never moves or comments on the
ticket. A new read-only door command, `status-moves --json`, supplies the moves.
