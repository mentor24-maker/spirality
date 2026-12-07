## 2026-12-06 — Add failed passes and Claude quota per ticket to the weekly digest (#458)

The Monday post on the bus already named slow tickets and repeat send-backs.
It now also says which lanes had passes that failed or ran out of time, and
which tickets used the most Claude tokens, with the model. That way wasted
effort shows up without anyone having to notice it.

The tracker only keeps a record of some failed passes, so the post calls its
counts minimums and never prints a 0 for something it cannot see. A quiet week
is still a single line.
