## 2026-12-28 — Mark Hung-Up Tickets With a Red Dot on Console and Lanes

A ticket the hang-up check calls stuck now shows a red dot with a black border
in the middle of its tile, on both the Console and the Lanes view, so Dane sees
it the moment he looks. Resting the mouse on the tile says why it is stuck,
whose move it is, and how many other tickets wait on it; a screen reader hears
the same reason at the end of the tile's label. If the check has not run, or its
last good answer is over 15 minutes old, both pages say so in one line, so an
empty board never wrongly means nothing is stuck. The demo tracker now runs the
check and carries a ticket that can never start, so the dot can be seen there.
I measured it in a real browser: the dot's middle is on the tile's middle, to
the pixel, at every Console and Lanes tile size. Pictures from the demo are in
`docs/work-log/images/hangup-dot/`. The List is the next ticket's job.

After review sent it back, three gaps were closed. An open Lanes page now says "Hangup check last ran at ..." the minute the check goes over 15 minutes old, without redrawing the board. A hung-up ticket tucked inside a "+N More" on the Console, or the "+N" on Lanes, now puts the red dot on that "+N" and says so aloud, and the Console's list marks the ticket. A sent-back ticket's spoken label now ends with the hung-up reason, as the ticket asked.
