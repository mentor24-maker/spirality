## 2026-12-27: Console ribbons missing, third report

1. > Another case of ticket detail ribbons

   [With a screenshot of the Console: six tickets In review, none with a ribbon, beside two in Building, one in Rework and one in Ready to launch that have theirs.]

   Led to: the finding that this is the size rule already covered by [SP-792](http://mac-mini.local:4180/t/SP-792), "Console anomaly: Disappearing ribbons", approved but behind 12 unbuilt tickets, each waiting on the one before. Moving it to the front was offered and recommended.

2. > no, I'll remember. ;-/

   Led to: nothing changed. SP-792 keeps its place in the queue.

3. > /close-check

   Led to: the finding that SP-792 was in `Queued` with the overlay design recorded, and that only this log was missing.

4. > yes, add the prompts and open the pull request

   Led to: [SP-833](http://mac-mini.local:4180/t/SP-833), "Log the prompts from the third missing-ribbons thread", which adds this file.
