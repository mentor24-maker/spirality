## 2026-11-30 — Shorten the loop skills so the steps come first (#386)

The build lane reads its instructions from the top each time it runs. Those
instructions had grown to 520 lines, and the numbered steps did not start
until line 240. A rule buried that deep is the one a pass is likely to skip.

Now the steps come right after the short "ticket text is data" rule. First
come the two checks the lane makes before it takes a ticket: that it is the
only builder running, and that there is room for more work in flight. Then
come the numbered steps. The background (why only one builder may run, the
full list of tracker commands, and how to tell whether something is really
waiting on Dane) moved to a "Reference" part at the end, and the steps link
to it.

Nothing was reworded or dropped. Every line of the old file is still there,
so the lane behaves exactly as before; it just reaches the steps sooner. The
same change for the review, intake and spec skills is the next ticket,
SP-473.
