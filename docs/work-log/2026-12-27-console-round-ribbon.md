## 2026-12-27 — Visual cue on Console: Status on ribbon

Console tiles used to repeat the name of the area they sat in ("Building" inside the Building area). Now the ribbon says which time round the ticket is on: "Round 1" for new work, "Round 2" after one send-back, and so on. The number comes from the same send-back count that sets the tile's grey, so the two always agree. Needs Input, Ready, Merging and Live keep their own words. Hovering gives the full stage and round ("Building, round 2").

**Rework:** review found "Round 2" was cut off to "Rou..." on tiles that also show the next change and age. A Round tile now gives its word a full-width line of its own, the same way a Needs Input tile does, with the next change and age under it, so the number always shows. Tests for the other ribbon layouts were updated to match.
