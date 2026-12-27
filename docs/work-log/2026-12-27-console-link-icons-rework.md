## 2026-12-27 — Fix the Console link icons after review

Review found four problems with the link icons on the Console's Queued area, and this round fixes them.

- When Queued is crowded, icons sat on top of ticket numbers. The icons now steer clear of the words of every tile in the area (not only the two they join) and may sit where a gap meets the tiles' edges. Measured on 40 Queued tickets: no overlap at 1280 and 1600 pixels wide; at 1024 wide, where the tiles are 32 pixels and the icon's 16 pixel minimum is half a tile, the overlap fell from 5,020 to 2,025 square pixels in total but cannot reach zero.
- Resting on an icon whose other ticket sits in another stage now outlines that tile too.
- A reason no longer shows a stray code-block line, and a ticket with two `Waits on:` lines gets the reason written under the line that names it.
