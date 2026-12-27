## 2026-12-27: Where the Console's link icons sit

1. > On SP-780, I was thinking the links could float on a higher Z-axis and actually sit over the intersection of the tiles. So the tile positions wouldn't have to change at all. We just lay the links on tope in between the tiles.

   Led to: a mockup of the idea on that day's 45 Queued tickets, at four window widths, beside the corner-only choice on [SP-780](http://mac-mini.local:4180/t/SP-780), "Visual cue on Console: link icons between linked tasks". The finding: the icons already floated above the tiles, and the trouble was each one searching for a clear spot, so one fixed spot each was recommended. Nothing was posted to the ticket from this thread. Dane settled it there himself, and [#696](https://github.com/mentor24-maker/spirality/pull/696), "Visual cue on Console: link icons between linked tasks", shipped icons fixed on the gap between linked neighbors, or on the waiting tile's top left corner.

2. > /close-check

   Led to: the finding that SP-780 was Live and #696 merged, and that only this log was missing.

3. > /doc-it

   Led to: [SP-818](http://mac-mini.local:4180/t/SP-818), "Add the Console link icons thread's prompts to the prompt log", which adds this file. No other doc changed: [TRACKER_MVP.md](../TRACKER_MVP.md) already says where the icons sit.
