## 2026-12-27: Console ribbons as an overlay

1. > Notice In review has dropped it's ribbons. Why?

   [With a screenshot of the Console: seven tickets In review, none with a ribbon, beside three in Building that have theirs.]

   Led to: the finding that it is a size rule, not a fault. Tiles shrink as a stage fills, and below size 14 the ribbon is hidden, which In review reaches at five tickets. Lowering that limit was offered.

2. > Another option is to make the ribbons an overlay on top of the bottom part of the tile, with a 75% opacity.

   Led to: three options, with his overlay on every tile that has a ribbon recommended. Only the ribbon's background is see-through, and the stage color keeps its own strength on top, because that shows how long a ticket has sat.

3. > yes

   [Answering whether to file a ticket for the overlay on every tile that has a ribbon.]

   Led to: no new ticket, because [SP-792](http://mac-mini.local:4180/t/SP-792), "Console anomaly: Disappearing ribbons", already covered the problem and had his "go". The overlay design went into its description, with a comment saying so.

4. > /close-check

   Led to: the finding that SP-792 was in `Queued` with the design recorded, and that only this log was missing.

5. > yes, add the prompts and open the pull request

   Led to: [SP-819](http://mac-mini.local:4180/t/SP-819), "Add the Console ribbon overlay thread's prompts to the prompt log", which adds this file.
