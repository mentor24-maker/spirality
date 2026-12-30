## 2026-12-30 — Keep auto-merge on through a normal tracker restart

When the tracker restarts, it takes about four seconds to start listening
again. During those seconds every call the lanes made was refused, and on
December 29 that made a step look unverifiable and turned auto-merge off.

Now, when the tracker refuses a connection, the lane waits about a second and
tries the same call again, for up to 20 seconds in total per command. Only a
refused connection is retried, because it never reached the tracker, so a
comment can never be posted twice. A connection that was cut off or timed out
is still reported as failed, as before, and a tracker that really is down is
still reported as a failure once the 20 seconds are used. A line in the lane's
log says when it waited and when the tracker came back.
