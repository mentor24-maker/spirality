## 2026-12-26 — Draw every sent-back Console tile in a true grey

Tiles on the Console darken each time a ticket is sent back for rework. They were meant to turn grey, but the darkening was mixed into the ticket's feature color, so a pink feature turned a muddy brown. It was the code, not Dane's screen or his color codes.

A sent-back tile now takes one of three fixed greys (`#e6e6e6`, `#c7c7c7`, `#a8a8a8`) whatever its feature, and the glow behind its ticket number matches. Tiles never sent back keep their feature color. Tests now check that each grey has equal red, green and blue and gets darker with each round, and that the grey rules come after the feature rule so they win.
